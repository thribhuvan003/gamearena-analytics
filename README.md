# GameArena Dashboard

One pipeline and one dashboard for GameArena client connections. The pipeline records three things separately for every client connection: **milestones** (what actually happened), **errors** (what went wrong, by family and exact message) and **patterns** (error order, reconnects, possible rejoins). From those it gives each connection exactly one of five outcomes. Every number on the dashboard opens the exact connections behind it, and every connection opens its raw timeline.

```text
raw telemetry (read-only)  ──►  pipeline/ (Python)  ──►  derived tables (database/)  ──►  backend/ (SQL)  ──►  frontend/ (Next.js)
```

## Quick start (local)

Run every `just` command from the repository root. You need Python 3.13, Node.js 22.18+, Docker, [`just`](https://github.com/casey/just), and a local CockroachDB container named `cockroachdb` with the GameArena telemetry restored. The repository contains no telemetry data.

```bash
git clone https://github.com/rhinostream/gamearena_dashboard.git
cd gamearena_dashboard
python -m pip install -r pipeline/requirements.txt
npm ci

just setup      # create the gamearena_derived database and its tables (safe to run again)
just test       # rule and classification tests (no database)
just run        # classify every session that is ready
just status     # outcomes, errors no rule names yet, sessions waiting, last rounds
just check      # results vs raw telemetry, re-derived in SQL: every missing / extra / wrong must be 0
just verify     # every dashboard number vs its list, and totals vs raw telemetry
```

Then, in two terminals:

```bash
just live       # terminal 1: the pipeline, a round every 30 s (Ctrl+C stops it)
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000 (local preview: no sign-in, this machine only)
```

The first `just run` or `just live` classifies all history (about 20 s for 6,500 sessions). After that each round only classifies the sessions that are new or changed, so the dashboard keeps up as data arrives (it refreshes itself every 30 s).

## Sign-in (any server other than `just dev`)

The dashboard uses Google sign-in (Better Auth) with an email allowlist. `just dev` is a local preview without sign-in that only answers on localhost. A built server (`npm run build` then `npm run start`), or `just dev` with `AUTH_MODE=better-auth`, refuses to serve until all of these are set, for example in `.env.local` (git-ignored):

| Setting | What it is |
| --- | --- |
| `APP_BASE_URL` | The dashboard's address, e.g. `https://analytics.example.com` (HTTPS unless it is this machine) |
| `BETTER_AUTH_SECRET` | 32 or more random characters |
| `AUTH_DATABASE_URL` | A Postgres-compatible database for logins only (not the analytics data) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | The Google OAuth client |
| `AUTH_ALLOWED_EMAILS` | Comma-separated verified emails that may see the dashboard |

Run `npm run auth:migrate` once to create the login tables, and `npm run test:auth` to test the sign-in rules. A remote analytics database also needs `ANALYTICS_DB_SSLMODE=verify-full` and `ANALYTICS_DB_SSLROOTCERT` (the dashboard refuses an unencrypted remote connection).

## Deploying the pipeline

The `Dockerfile` builds the pipeline image, and `deploy/pipeline.yaml` runs it in Kubernetes (one pod, a round every 30 s). `database/grants.sql` creates its own database user, which can read the raw telemetry and write only its 4 tables. Step by step: [deploy/README.md](deploy/README.md).

## Commands

| Command | What it does |
| --- | --- |
| `just setup` | Create the derived database and tables (safe to run again) |
| `just run` | Classify the sessions that are ready (new, changed, or on older rules), once |
| `just live` | Run the pipeline continuously |
| `just reconcile` | Compare every session with what was saved (finds late events with old timestamps), then classify the changed ones |
| `just reset` / `just rebuild` | Drop the four derived tables (derived database only) / drop, create and classify everything again |
| `just status` | Outcomes, errors no rule names yet, sessions waiting, last rounds |
| `just check` | Re-derive the results from raw telemetry in SQL and compare |
| `just report` | Outcomes, errors by family and error patterns in the terminal |
| `just test` | Unit tests for the rules and classification, and for the sign-in rules |
| `just grants` | Create the pipeline's restricted database user (admin, once) |
| `just install` / `just dev` | Install Node dependencies / start the dashboard |
| `just verify` / `just typecheck` | Dashboard numbers vs lists and raw / type-check |

Run only one pipeline at a time. The pipeline writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find sessions that are **ready** and **new or changed**. Ready = sent `session_ended` and quiet for `ANALYTICS_SETTLE_MINUTES` (10), or quiet for `ANALYTICS_INACTIVE_HOURS` (2), in data time (the newest recorded event). Changed = its event count, newest event or rules version differs from what was saved. A round looks at sessions with events in the last `ANALYTICS_LOOKBACK_HOURS` (24) plus every session classified with older rules. `just reconcile` looks at every session, which finds a late event recorded with an old timestamp.
2. Read every event of those sessions (client, host and the session itself) in time order and classify them (`pipeline/classify.py`).
3. Replace those sessions' rows in one transaction per batch, so reprocessing never duplicates. Each round is a row in `pipeline_rounds`.

After changing `pipeline/rules.py`, bump `RULES_VERSION`: the next run reclassifies every session. The source has no change-tracking column, so an edit or delete that keeps a session's event count and newest time the same is not detected: run `just rebuild` after such changes.

## What it works out (pipeline/rules.py, pipeline/classify.py)

**What each event means** (`rules.py`, first match wins, every rule says why):

| Meaning | Events | Why |
| --- | --- | --- |
| Error | ICE / WebRTC state `failed` (any level), server `ws_error` close 1006 and i/o timeout, pipeline connect failures and drops, decode errors, retries exhausted | Explicit failures. A recovered failure is still an error. |
| Error (WebRTC) | `ice.candidate.error` (701: STUN host lookup failed, STUN binding timed out, other) | Logged at level error, so it is an error even when video played (user decision) |
| Activity | `ws.disconnect`, `ws.reconnect.attempt`, ICE / WebRTC `disconnected`, server "use of closed network connection" | Reconnects and normal closes; a real failure is logged separately |
| Fallback | No rule matches: a `failed` state, an event ending `.failure` / `.error` / `.exhausted` / `.failed`, or level error is an **error** (`uncategorized`, family from its name); any other warning is a warning; info is a fact | A new kind of failure is never hidden, and a new info event is never an error |

Every error gets a plain name (its category), e.g. WebRTC connection failed, STUN host lookup failed, Socket closed abnormally, Host not ready. Families: WebRTC (including ICE, part of the same connection), WebSocket, media, session / host, other. An error no rule names yet still counts, as `uncategorized`, with its exact signature kept.

**Per client connection** (`client_outcomes`):

- **Milestones**, actual events only: connected (`client_connected`), ICE gathering complete (`ice.gathering.complete`, which does not prove connectivity), first video decoded (`media.first_decode`), final disconnect (last `client_disconnected`).
- **Errors**: every error of the connection from any source (client, host or server), at any time, including after the disconnect, with the client's stage when it happened.
- **One outcome**:

| Video decoded | Errors | Connected → decoded → disconnected, in order | Outcome |
| --- | --- | --- | --- |
| Yes | Yes | any | Video with errors |
| Yes | No | complete | Completed without errors |
| Yes | No | missing or out of order | Video, incomplete lifecycle, no recorded errors |
| No | Yes | any | No video, with errors |
| No | No | any | No video, no recorded errors |

- **Patterns**: error categories in first-seen order, reconnects, and a *possible* rejoin (it started within 10 s of another connection in its session disconnecting, a guess from timing).

**Connection level only:** events with no connection ID are not stored or shown.

Streaming quality statistics are not used.

## Settings

| Setting | Default | Used by |
| --- | --- | --- |
| `ANALYTICS_DB_HOST` / `ANALYTICS_DB_PORT` | `127.0.0.1` / `26257` | pipeline, backend |
| `ANALYTICS_DB_NAME` | `gamearena_derived` (must not be the source database) | pipeline, backend, just |
| `ANALYTICS_DB_USER` / `ANALYTICS_DB_PASSWORD` | `root` / unset (local only) | pipeline, backend |
| `ANALYTICS_DB_SSLMODE` / `ANALYTICS_DB_SSLROOTCERT` | `disable` locally (`verify-full` + CA file for a remote database) | pipeline, backend |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` (database.schema.table) | pipeline, backend (timeline), verify |
| `ANALYTICS_BATCH_SIZE` | `200` sessions | pipeline |
| `ANALYTICS_WAIT_SECONDS` | `30` | pipeline |
| `ANALYTICS_SETTLE_MINUTES` / `ANALYTICS_INACTIVE_HOURS` / `ANALYTICS_LOOKBACK_HOURS` | `10` / `2` / `24` | pipeline |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

The local defaults use an insecure local cluster. Use restricted credentials and TLS anywhere else. `database/check.sql` and the reports name the default source table; edit them if `ANALYTICS_EVENTS_TABLE` differs.

## Project structure

```text
pipeline/            Python: reads raw telemetry, writes the derived tables
  __main__.py          rounds and batches (python -m pipeline run [--once|--full] | status)
  rules.py             what each event means: error / activity / warning, its family, and why
  classify.py          one session's events -> client_outcomes + client_events (pure, tested)
  read.py              which sessions are ready and new or changed, and their events
  store.py             replaces a session's rows in one transaction; round history
  status.py, config.py, db.py
  tests/test_classify.py
database/
  setup.sql            client_outcomes, client_events, processed_sessions, pipeline_rounds
  check.sql            milestones, error flags and outcomes re-derived from raw in SQL
  reports/             report.sql (just report)
backend/
  queries.ts           every SQL the dashboard runs; a number and its list share one WHERE
  verify.ts            every number vs its list; totals and lifecycles vs raw telemetry
frontend/            Next.js dashboard
  app/                 page, layout, styles, sign-in page, /api/auth
  components/          Outcomes (the tree, with ErrorFamilies inside), side sheet, connection page with its timeline, auth/ buttons
  lib/                 URL state (links.ts), screen text (format.ts), auth/ (sign-in rules and checks)
  proxy.ts             runs before every request: sign-in and the email allowlist (or the local preview)
  scripts/             auth-migrate.ts (npm run auth:migrate)
database/grants.sql  the pipeline's restricted database user
Dockerfile           the pipeline image (deploy/pipeline.yaml runs it; deploy/README.md says how)
justfile             every command
.vscode/settings.json  hides node_modules, .next and __pycache__ in the editor (all git-ignored)
```
