# GameArena Analytics

A pipeline that turns GameArena telemetry into derived client-connection tables, and a dashboard that reads them: how many client connections connected, which errors they recorded, and the exact connections behind every number.

```text
raw telemetry (read-only)  ──►  pipeline/ (Python)  ──►  derived tables (database/)  ──►  backend/ (SQL)  ──►  frontend/ (Next.js)
```

## Quick start (local)

Run every `just` command from the repository root. You need Python 3.13, Node.js 22.18+, Docker, [`just`](https://github.com/casey/just), and a local CockroachDB container named `cockroachdb` with the GameArena telemetry restored. The repository contains no telemetry data.

```bash
git clone https://github.com/thribhuvan003/gamearena-analytics.git
cd gamearena-analytics
python -m pip install -r pipeline/requirements.txt
npm ci

just setup      # create the gamearena_derived database and its tables
just test       # pipeline unit tests (no database)
just rebuild    # process every session once
just check      # derived tables vs raw telemetry: every missing / extra / wrong count must be 0
```

The dashboard refreshes its data every 30 seconds while it is open. The dashboard skips refreshes while its browser tab is hidden and refreshes once when you return. The pipeline polls every 30 seconds by default; change `ANALYTICS_WAIT_SECONDS` if you want a 2- or 5-minute interval.

Then, in two terminals:

```bash
just live       # terminal 1: the pipeline, a round every 30 s, full rebuild every 24 h (Ctrl+C stops it)
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000
```

`just verify` recounts every dashboard number straight from the raw telemetry (not through the pipeline) and checks each card, split, category, group and drill-down against it.

## Commands

| Command | What it does |
| --- | --- |
| `just setup` | Create the derived database and tables (safe to run again) |
| `just run` | Process new or changed sessions once |
| `just live` | Run the pipeline continuously |
| `just rebuild` | Process every session again |
| `just status` | Table counts and the last runs |
| `just check` | Compare the derived tables with the raw telemetry |
| `just test` | Unit tests for the pipeline |
| `just install` | Install the locked Node dependencies |
| `just dev` | Start the dashboard |
| `just verify` | Recount every dashboard number from raw and check it |
| `just typecheck` | Type-check the backend and frontend |

Run only one pipeline at a time. This project is independent of the old gamearena-pipeline: it writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find client sessions with an event in the last `ANALYTICS_LATE_EVENTS_MINUTES` before the previous round's newest event.
2. For each, compare its client-event count and newest event time with `pipeline_sessions` (an internal checkpoint, not session analytics). Unchanged sessions are skipped; when nothing changed, the round writes nothing.
3. For each changed session, read its whole client-event history, summarize every connection with the same rules (`pipeline/rules.py`), and replace that session's rows.

A full rebuild runs every `ANALYTICS_REBUILD_HOURS`, after a full rebuild that did not finish, and when `ANALYTICS_EVENTS_TABLE` changes; it removes rows whose sessions are no longer in the source. Each round is a row in `pipeline_runs`. A stopped pipeline loses nothing: finished batches are kept and the next round picks up from the last good round.

A quiet round reads about 1,200 raw rows on the current data (178,590 rows): the whole history of the 19 sessions active in the last hour, through the session index. The cost grows with sessions active in the lookback window, not with table size.

### Known limitation: late events

The raw table has no "stored at" time, only `recorded_at`. An event stored late but stamped more than `ANALYTICS_LATE_EVENTS_MINUTES` before the newest event, in a session with no recent events, is missed by the regular rounds and appears after the next full rebuild (at most `ANALYTICS_REBUILD_HOURS`, 24 h by default). Run `just rebuild` to pick it up at once, and after restoring a different backup into the same source table. `database/check.sql` names the default source table; edit it if `ANALYTICS_EVENTS_TABLE` changes.

## Settings

| Setting | Default | Used by |
| --- | --- | --- |
| `ANALYTICS_DB_HOST` / `ANALYTICS_DB_PORT` | `127.0.0.1` / `26257` | pipeline, backend |
| `ANALYTICS_DB_NAME` | `gamearena_derived` (derived tables; must not be the source database) | pipeline, backend, just setup / check |
| `ANALYTICS_DB_USER` / `ANALYTICS_DB_PASSWORD` | `root` / unset (local only) | pipeline, backend |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` (database.schema.table) | pipeline, backend (timeline), verify |
| `ANALYTICS_BATCH_SIZE` | `200` sessions | pipeline |
| `ANALYTICS_WAIT_SECONDS` | `30` | pipeline |
| `ANALYTICS_LATE_EVENTS_MINUTES` | `60` | pipeline |
| `ANALYTICS_REBUILD_HOURS` | `24` (0 = never) | pipeline |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

Every setting starts with `ANALYTICS_`, so the old gamearena-pipeline's `DB_NAME`, `EVENTS_TABLE` and other settings never affect this project.
The local defaults use an insecure local cluster. Use restricted credentials and TLS anywhere else.

## Definitions

- **Client connection**: one `(session_id, connection_id)` with `connection_role = 'client'` (events from the client, the server and the host can all belong to it; `source` says who sent each). The date filter picks connections by their first event (UTC day); each connection's whole history is used.
- **The connection flow** (`pipeline/rules.py` `connection_flow`). The pipeline reads each connection's events in time order, once, and stores what happened:
  - **How far it got** (`reached`): `server` (the client sent nothing), `client` (the client spoke, ICE never gathered), `ice` (ICE gathered, no video frame), or `video` (the client decoded its first video frame, `media.first_decode`). Each connection is in exactly one.
  - **Video started** means a decoded frame, not just `pipeline.connect.success` (which follows it about 28 ms later on the same connections). `just check` reports any connection where the two disagree.
  - **After the first frame** (`video_end`): `no_issues` (no error or warning), `issues` (warnings or errors, no failure recorded), or `failure_recorded` (WebRTC/ICE state `failed`, a pipeline failure or drop, or reconnect gave up). This is what was recorded, not a cause; a pipeline drop keeps its own reason, e.g. "Session has ended".
  - **Issue**: the most serious thing it logged (before any video, or after the first frame when it had video), from one ranked list. Highest first: WebRTC/ICE failed, pipeline failure or drop, reconnect gave up, decode error, ICE candidate errors, any other error, the server's `ws_error` (its message, IP:port shown as `<addr>`), warnings only, nothing logged. It is stored with that event's code, text and stage. A new error type lands in "Other error", never lost.
  - **Final disconnect**: `client_disconnected` is the server losing the WebSocket; the client (and its video) can carry on. After the final one, the client's own events still count, and server and host events are ignored as aftermath (they still show in the timeline).
- **The cards**: Total = Video started + No video. Video started = No error or warning after + Warnings or errors, no failure + Failure recorded after video. No video = Client sent nothing + Client spoke, ICE never gathered + ICE gathered, no video frame. Every number opens its issues (each connection once, so they add up), and every issue and row opens its connections.
- **Connected** (`pipeline.connect.success`) is still kept per connection and used by the "Client errors" section's Connected / Didn't connect columns.
- **Error**: `level = 'error'` on a connection. Signature = event (`payload.event`, else `event_type`), code (`payload.errorCode`, else `payload.code`), text (`payload.errorText`, else `payload.reason`, else `payload.state`), in the original wording; missing fields stay blank.
- **Category** (presentation only, "Client errors" section): WebRTC (ICE, STUN and TURN included), WebSocket, Media / decoding, or Other application errors, from the payload's own `category` and text, never the event name alone.
- Inside each category, errors are grouped by **event**; a group opens to its code + reason rows. Category, group and overall totals count distinct connections; they are never sums of the rows under them.
- Changing a rule in `pipeline/rules.py` means bumping `VERSION` there; the pipeline then rebuilds every session once by itself.
- Client errors with **no connection ID** are kept in `unlinked_errors`, shown as a note and never counted.

## Project structure

```text
pipeline/            Python: reads raw telemetry, writes the derived tables
  __main__.py          rounds and batches (python -m pipeline run | status)
  rules.py             fields, categories, one connection's summary (pure, tested)
  read.py              raw reads
  store.py             derived-table writes and run history
  config.py, db.py, status.py
  tests/test_rules.py, test_read.py
database/
  setup.sql            derived tables: client_connections, client_errors, unlinked_errors, pipeline_runs, pipeline_sessions
  check.sql            derived vs raw
backend/
  queries.ts           every SQL the dashboard runs; a card and its drill-down share one WHERE
  verify.ts            independent recount from raw telemetry, drill-downs included
frontend/            Next.js dashboard
  app/                 page, layout, styles
  components/          flow cards, error categories, side sheet, connection timeline
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
```
