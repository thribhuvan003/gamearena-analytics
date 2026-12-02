# GameArena Analytics

One pipeline and one dashboard for GameArena client connections, shown as one tree where every connection is in exactly one place: video started or not, how far it got (client sent nothing / client spoke / ICE gathered), how it ended (normal ends green, problem ends red), and for problem ends the group (WebRTC, WebSocket / network, Host / session, Media) and the exact message. Every number opens the exact connections behind it.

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

just setup      # create the gamearena_derived database and its tables (safe to run again)
just test       # rule and classification tests (no database)
just run        # classify every session that is ready
just status     # how connections ended, uncategorized events, sessions waiting, last rounds
just check      # results vs raw telemetry, re-derived in SQL: every missing / extra / wrong must be 0
just verify     # every dashboard number vs its list, and totals vs raw telemetry
```

Then, in two terminals:

```bash
just live       # terminal 1: the pipeline, a round every 30 s (Ctrl+C stops it)
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000
```

## Commands

| Command | What it does |
| --- | --- |
| `just setup` | Create the derived database and tables (safe to run again; removes this project's older derived tables) |
| `just run` | Classify the sessions that are ready, once |
| `just live` | Run the pipeline continuously |
| `just reclassify` | Forget which sessions were classified, so the next `just run` redoes all of them (after changing a rule) |
| `just status` | How connections ended, uncategorized events, sessions waiting, last rounds |
| `just check` | Re-derive the results from raw telemetry in SQL and compare |
| `just report` | The outcome summary in the terminal |
| `just test` | Unit tests for the rules and classification |
| `just install` / `just dev` | Install Node dependencies / start the dashboard |
| `just verify` / `just typecheck` | Dashboard numbers vs lists and raw / type-check |

Run only one pipeline at a time. The pipeline writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find sessions that are **ready**: they sent `session_ended` and have been quiet for `ANALYTICS_SETTLE_MINUTES` (10), or have been quiet for `ANALYTICS_INACTIVE_HOURS` (2). Time is data time (the newest recorded event), so a restored backup is processed like live data. Only sessions with events since the last processed point minus `ANALYTICS_LOOKBACK_HOURS` (24) are looked at, so a round never scans the whole table.
2. Read every event of those sessions (client, host and the session itself) in time order and classify them (`pipeline/classify.py`).
3. Replace those sessions' rows in one go, so a session that gets new events is simply classified again, never duplicated. Each round is a row in `pipeline_rounds`.

## What it works out (pipeline/classify.py, pipeline/rules.py)

- **One rule table** (`rules.py`) gives every client warning and error a category: first match on event name and text wins; anything no rule matches is `uncategorized`, so a new kind of problem shows up on its own. Pipeline failures are grouped by cause (host not ready, session ended, join rejected, handshake timeout…). Noise categories (ICE candidate errors, the server's socket-closed messages) are never treated as a problem. To teach it something new, add one line, then `just reclassify` and `just run`.
- **Per client connection** (`client_outcomes`):
  - **Video started** = the client logged `media.first_decode`.
  - **How it ended**, read at its final `client_disconnected`, first that applies: no end recorded → host left (host disconnected or the session ended within 5 s) → ended by an error (a client error in the last 60 s; its category is the **cause**) → network lost → client vanished (socket closed abruptly) → server closed it → client closed.
  - **Pattern**: its problem categories in first-seen order, up to its end (shown on the connection page).
  - **How far it got** (`reached`): video, ice (the client gathered ICE candidates), client (the client sent something) or server (only the server recorded it); **last stage**: the last stage the client reported before its end.
  - **What ended it** (`end_detail`): the signature of the error, or of the server's socket message, that decided a problem ending; `cause_group` = its group in `rules.py` GROUPS.
  - **Rejoin of**: a connection that started within 10 s of another one in its session ending.
- **Every client warning and error** (`client_events`) with its signature (event · state · code · normalized text), category and when it happened: before video, during video, after the end (never counted as a failure), or no connection ID.

Streaming statistics (`session_telemetry_stats`) are not used.

## Settings

| Setting | Default | Used by |
| --- | --- | --- |
| `ANALYTICS_DB_HOST` / `ANALYTICS_DB_PORT` | `127.0.0.1` / `26257` | pipeline, backend |
| `ANALYTICS_DB_NAME` | `gamearena_derived` (must not be the source database) | pipeline, backend, just |
| `ANALYTICS_DB_USER` / `ANALYTICS_DB_PASSWORD` | `root` / unset (local only) | pipeline, backend |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` (database.schema.table) | pipeline, backend (timeline), verify |
| `ANALYTICS_BATCH_SIZE` | `200` sessions | pipeline |
| `ANALYTICS_WAIT_SECONDS` | `30` | pipeline |
| `ANALYTICS_SETTLE_MINUTES` / `ANALYTICS_INACTIVE_HOURS` / `ANALYTICS_LOOKBACK_HOURS` | `10` / `2` / `24` | pipeline |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

The local defaults use an insecure local cluster. Use restricted credentials and TLS anywhere else. `database/check.sql` and the reports name the default source table; edit them if `ANALYTICS_EVENTS_TABLE` differs.

## Project structure

```text
pipeline/            Python: reads raw telemetry, writes the derived tables
  __main__.py          rounds and batches (python -m pipeline run | status)
  rules.py             the rule table: every warn/error -> a category
  classify.py          one session's events -> client_outcomes + client_events (pure, tested)
  read.py              which sessions are ready, and their events
  store.py             replaces a session's rows; round history
  status.py, config.py, db.py
  tests/test_classify.py
database/
  setup.sql            client_outcomes, client_events, processed_sessions, pipeline_rounds
  check.sql            results re-derived from raw in SQL
  reports/             report.sql (just report)
backend/
  queries.ts           every SQL the dashboard runs; a number and its list share one WHERE
  verify.ts            every number vs its list; totals vs raw telemetry
frontend/            Next.js dashboard
  app/                 page, layout, styles
  components/          Pathway (the tree), side sheet, connection page
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
```

The pipeline's classification (rules, classify, check and reports) was written in the former `gamearena-pipeline` repository's `outcome-pipeline` branch, which is now archived.
