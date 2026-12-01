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
just test       # pipeline rule tests (no database)
just rebuild    # process every session once
just check      # derived tables vs raw telemetry: every missing / wrong count must be 0
```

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
| `just run` | Process sessions with new events once |
| `just live` | Run the pipeline continuously |
| `just rebuild` | Process every session again |
| `just status` | Table counts and the last runs |
| `just check` | Compare the derived tables with the raw telemetry |
| `just test` | Unit tests for the pipeline rules |
| `just install` | Install the locked Node dependencies |
| `just dev` | Start the dashboard |
| `just verify` | Recount every dashboard number from raw and check it |
| `just typecheck` | Type-check the backend and frontend |

Run only one pipeline at a time.

## How the pipeline works

Each round reads the newest raw event time, then every session with events after the last round's newest event minus `LATE_EVENTS_MINUTES` (events stored late). It processes them in batches of `BATCH_SIZE` sessions: all client-role events of each session are read, every client connection is summarized from its whole history, and its rows are replaced. Every `REBUILD_HOURS` it processes all sessions again. Each round is a row in `pipeline_runs`.

A new or different source is a setting: point `EVENTS_TABLE` at it.

## Settings

| Setting | Default | Used by |
| --- | --- | --- |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `26257` | pipeline, backend |
| `DB_NAME` | `gamearena_derived` (derived tables) | pipeline, backend |
| `DB_USER` / `DB_PASSWORD` | `root` / unset (local only) | pipeline, backend |
| `EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` | pipeline, backend (timeline) |
| `SOURCE_DB_NAME` | `gamearena_analytics` | `just verify` |
| `BATCH_SIZE` | `200` sessions | pipeline |
| `WAIT_SECONDS` | `30` | pipeline |
| `LATE_EVENTS_MINUTES` | `60` | pipeline |
| `REBUILD_HOURS` | `24` (0 = never) | pipeline |
| `STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

The local defaults use an insecure local cluster. Use restricted credentials and TLS anywhere else.

## Definitions

- **Client connection**: one `(session_id, connection_id)` with `connection_role = 'client'`. The date filter picks connections by their first event (UTC day); each connection's whole history is used.
- **Connected**: the connection recorded `pipeline.connect.success`. **Didn't connect**: it never did. No errors never means connected.
- **Error**: `level = 'error'` on a connection. Signature = event (`payload.event`, else `event_type`), code (`payload.errorCode`, else `payload.code`), text (`payload.errorText`, else `payload.reason`, else `payload.state`), in the original wording; missing fields stay blank.
- **Category** (presentation only): WebRTC (ICE, STUN and TURN included), WebSocket, Media / decoding, or Other application errors, from the payload's own `category` and text, never the event name alone (`pipeline/rules.py`).
- Inside each category, errors are grouped by **event**; a group opens to its code + reason rows. Category, group and overall totals count distinct connections; they are never sums of the rows under them. Total = Connected + Didn't connect on every row.
- **Didn't connect breakdown**: each not-connected connection once, under the category of its last error; if it logged none, of its last event sent by the app; if the app sent nothing, under "Client sent nothing (server events only)". Rows add up to the card. Each row is labelled error / warn / info. This is what was recorded, not a cause.
- Client errors with **no connection ID** are kept in `unlinked_errors`, shown as a note and never counted.

## Project structure

```text
pipeline/            Python: reads raw telemetry, writes the derived tables
  __main__.py          rounds and batches (python -m pipeline run | status)
  rules.py             fields, categories, one connection's summary (pure, tested)
  read.py              raw reads
  store.py             derived-table writes and run history
  config.py, db.py, status.py
  tests/test_rules.py
database/
  setup.sql            derived tables: client_connections, client_errors, unlinked_errors, pipeline_runs
  check.sql            derived vs raw
backend/
  queries.ts           every SQL the dashboard runs; a card and its drill-down share one WHERE
  verify.ts            independent recount from raw telemetry, drill-downs included
frontend/            Next.js dashboard
  app/                 page, layout, styles
  components/          summary cards, error categories, side sheet, connection timeline
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
```
