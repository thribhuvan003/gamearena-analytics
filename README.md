# GameArena Analytics

A pipeline that turns GameArena telemetry into derived client-connection tables, and a dashboard that reads them: which connection milestones and errors were recorded, and the connection records behind each count.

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
just check      # derived tables vs raw telemetry: missing / extra / wrong counts must be 0
```

The dashboard refreshes its data every 30 seconds while it is open. The dashboard skips refreshes while its browser tab is hidden and refreshes once when you return. The pipeline polls every 30 seconds by default; change `ANALYTICS_WAIT_SECONDS` if you want a 2- or 5-minute interval.

Then, in two terminals:

```bash
just live       # terminal 1: the pipeline, a round every 30 s, full rebuild every 24 h (Ctrl+C stops it)
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000
```

`just verify` recounts every dashboard number straight from the raw telemetry (not through the pipeline) and checks each card, split, category, group and drill-down against it. It also checks date/filter URL round trips.

### Existing native CockroachDB (no Docker)

The `just setup` and `just check` recipes target the local container; they are not required to run the pipeline or dashboard. If you already have a native local CockroachDB instance, use its installed SQL client instead, with the same derived database and source table settings. For the default local insecure instance:

```bash
python -c "import pipeline.config"
cockroach sql --insecure --host=127.0.0.1:26257 -e "CREATE DATABASE IF NOT EXISTS gamearena_derived"
cockroach sql --insecure --host=127.0.0.1:26257 --database=gamearena_derived --file=database/setup.sql
```

Run `just test`, `just rebuild`, and `just verify` against the configured instance. To run the SQL check, use the same SQL client with `--file=database/check.sql`; change that file's source table if the source differs. On Windows use the full path to the installed `cockroach.exe` if it is not on PATH. Do not use these insecure defaults for a remote or production cluster.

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

Run the SQL checks and verifier on a quiet source with the pipeline caught up; separate queries can see different data if ingestion continues. Run only one pipeline at a time. This project is independent of the old gamearena-pipeline: it writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find client sessions with an event in the last `ANALYTICS_LATE_EVENTS_MINUTES` before the previous round's newest event.
2. For each, compare its client-event count and newest event time with `pipeline_sessions` (an internal checkpoint, not session analytics). Unchanged sessions are skipped; when nothing changed, the round writes nothing.
3. For each changed session, read its whole client-event history, summarize every connection with the same rules (`pipeline/rules.py`), and replace that session's rows.

Run `just setup` before starting a new version of the pipeline; it adds any new derived columns. Rule changes trigger a full rebuild. Do not use the dashboard for review until the rebuild finishes.

A full rebuild runs every `ANALYTICS_REBUILD_HOURS`, after a full rebuild that did not finish, and when `ANALYTICS_EVENTS_TABLE` changes; it removes rows whose sessions are no longer in the source. A round that processes sessions is a row in `pipeline_runs`. Each round uses one recorded-time upper boundary. Finished batches are kept; the next round starts from the last good round. A running or failed full rebuild can leave a mix of older and newer derived rows until it completes.

Quiet rounds still read the candidate sessions' client-event counts and newest times. They skip unchanged sessions' detailed reads and writes. Cost depends on the lookback, session history, indexes and query plan; measure it on the target database.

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
- **Only what was recorded, no verdicts.** The pipeline reads each connection's events in time order, once, and stores facts; it never ranks errors or decides how a connection "went".
- **First decode recorded**: first `media.first_decode` from `source = 'client'`. Pipeline success is separately recorded from the client. Missing either milestone does not prove no media activity; `just check` reports differences as information, not necessarily errors.
- **System client disconnect**: `client_disconnected` from `source = 'system'`. The last such event is a timestamp boundary, not proof that activity ended. `ws.disconnect` is separate. More than one system event does not by itself prove a recovery.
- **When each error happened** (`period`, `pipeline/rules.py`), the same rule for every sender (client, server or host):
  - after the last system client disconnect: `after_disconnect`, shown apart for any sender;
  - else, with no first decode recorded: `no_video` (internal key, not a no-video verdict);
  - else before or after the first decode: `before_frame` / `after_frame`. Without a system disconnect, there is no upper boundary. Reconnection activity before the last system disconnect can fall in these periods. Equal timestamps use event ID as a deterministic tie-breaker, not proof of physical ordering.

  Each error event is in exactly one period; a connection can have errors in several, so the period counts can overlap and say so. Every error keeps its own event, code and text, e.g. a pipeline drop's "Session has ended" (400) stays apart from a 500.
- **The cards**: connections with telemetry (first decode recorded / not recorded), distinct connections with error-level events and their timing, and counts of system disconnect events. Connection detail shows warning occurrences, WebSocket disconnects, and raw JSON with sender, severity, message and timestamps. For missing system client disconnects, it also shows any parent-session end events separately. Raw detail can be newer than the derived summary.
- **Not used**: streaming statistics (`session_telemetry_stats`, e.g. FPS), or inferred viewer identities across connection IDs. Neither missing decode nor nearby joins establish a viewing outcome.
- **Pipeline success recorded / not recorded**: a client-reported `pipeline.connect.success` anywhere in a connection's history; not an overall health verdict or a claim about an individual error's outcome.
- **Error**: `level = 'error'` on a connection. Signature = event (`payload.event`, else `event_type`), code (`payload.errorCode`, else `payload.code`), text (`payload.errorText`, else `payload.reason`, else `payload.state`, else a meaningful `message` that is not just the event name), in the original wording; missing fields stay blank. Warning and error severities are never rewritten.
- **Derived category** (presentation only): WebRTC (ICE, STUN and TURN included), WebSocket, Media / decoding, or Other application errors, from the payload's own `category` and text, never the event name alone.
- Inside each category, errors are grouped by **event**; a group opens to its code + reason rows. Category, group and overall totals count distinct connections; they are never sums of the rows under them.
- Changing a rule in `pipeline/rules.py` means bumping `VERSION` there; the pipeline then rebuilds every session once by itself.
- Client-role error occurrences with **no connection ID** are kept in `unlinked_errors` and displayed separately by sender, event, code and text, filtered by UTC event day. They are not distinct clients or confirmed failed joins.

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
  components/          fact cards, error categories, side sheet, connection timeline
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
```
