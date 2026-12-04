# GameArena Analytics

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
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000 (starts Docker and the database first if they are off)
```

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
| `just test` | Unit tests for the rules and classification |
| `just install` / `just dev` | Install Node dependencies / start the dashboard (`npm run dev`; it first starts Docker Desktop and the `cockroachdb` container if they are off, and waits for the database) |
| `just verify` / `just typecheck` | Dashboard numbers vs lists and raw / type-check |

Run only one pipeline at a time. The pipeline writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find sessions that are **ready** and **new or changed**. Ready = sent `session_ended` and quiet for `ANALYTICS_SETTLE_MINUTES` (10), or quiet for `ANALYTICS_INACTIVE_HOURS` (2), in data time (the newest recorded event). Changed = its event count, newest event or rules version differs from what was saved. A round looks at sessions with events in the last `ANALYTICS_LOOKBACK_HOURS` (24) plus every session classified with older rules. `just reconcile` looks at every session, which finds a late event recorded with an old timestamp.
2. Read every event of those sessions (client, host and the session itself) in time order and classify them (`pipeline/classify.py`).
3. Replace those sessions' rows in one transaction per batch, so reprocessing never duplicates. Each round is a row in `pipeline_rounds`.

After changing `pipeline/rules.py` or `pipeline/useragent.py`, bump `RULES_VERSION`: the next run reclassifies every session. The source has no change-tracking column, so an edit or delete that keeps a session's event count and newest time the same is not detected: run `just rebuild` after such changes.

## What it works out (pipeline/rules.py, pipeline/classify.py)

**What each event means** (`rules.py`, first match wins, every rule says why):

| Meaning | Events | Why |
| --- | --- | --- |
| Error | ICE / WebRTC state `failed` (any level), server `ws_error` close 1006 and i/o timeout, pipeline connect failures and drops, decode errors, retries exhausted | Explicit failures. A recovered failure is still an error. |
| Warning | `ice.candidate.error` (701: STUN host lookup failed, STUN binding or TURN allocate timed out) | One candidate failing; the connection can still work. A real ICE failure is logged as `ice.connection.state` failed (KC) |
| Activity | `ws.disconnect`, `ws.reconnect.attempt`, ICE / WebRTC `disconnected`, server "use of closed network connection" | Reconnects and normal closes; a real failure is logged separately |
| Activity | App report `400 · Session has ended` | Checked against the data: always logged after the host had ended the session (Not in use / Device deleted) and after the connection's own disconnect; never a kick |
| Fallback | No rule matches: a `failed` state, an event ending `.failure` / `.error` / `.exhausted` / `.failed`, or level error is an **error** (`uncategorized`, family from its name); any other warning is a warning; info is a fact | A new kind of failure is never hidden, and a new info event is never an error |

Every error is shown as it was logged: its `code · message` from the payload (e.g. `415 · Decode error: host might be sending different codec stream`), or `event · state` when there is no message (e.g. `webrtc.connection.state · failed`). App reports (`pipeline.connect.failure`, `pipeline.connection.dropped`) are grouped by their code alone (`500`, `400`); each one's full message is in the connection's raw timeline. Only IP addresses and IDs are masked, so the same error groups together. Families: WebRTC (including ICE, part of the same connection), WebSocket, media, taken from the event name (`webrtc.` / `ice.`, `ws`, `media.`). An app report (`pipeline.connect.failure`, `pipeline.connection.dropped`) goes to the family its message starts with (`WebSocket initialization failed: …` is WebSocket, `WebRTC connection failed` is WebRTC). A message that names neither (`System info stage failed: …`) is **Uncategorized**. Every error is in exactly one family (`just check` checks it). The rules' category names (`pipeline/rules.py`) are internal: they decide what is an error and its family, and are never shown.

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

- **How long it lasted**: connect to final disconnect, shown for every connection in the lists and on its page, and as a median for each no-video, no-error step (e.g. connections with no client events at all typically last about 11 s).
- **Patterns**: error categories in first-seen order, reconnects, and a *possible* rejoin (it started within 10 s of another connection in its session disconnecting, a guess from timing).

**Connection level only:** events with no connection ID are not stored or shown.

**Blips are dropped:** a connection whose `client_connected` and final `client_disconnected` are 2 seconds or less apart (`BLIP_SECONDS` in `rules.py`) is not stored or counted, nor are its events. In the data of 2026-10-17 that is 113 connections, none of which got video.

Streaming quality statistics are not used.

**Errors by device, OS and browser** (`pipeline/useragent.py`, stored on `client_outcomes`): each connection's user agent comes from `session_client_connections` (its `id` is the connection ID) and is parsed once, when its session is classified, into `device_type`, `os_name`, `os_version`, `browser_name`, `browser_version` (major) and `browser_engine`. The dashboard card has three closed dropdowns (device type, operating system, browser). Each opens to every name found, most connections first, Unknown last: its connections, how many of them had errors, and its most common errors (each with how many of its connections had it). Every number opens its connections. Versions are stored but not shown: browsers freeze most of them (Windows 10 and 11 both send `10.0`, every Mac sends `10_15_7`, Chrome on Android sends `Android 10`). Brave sends Chrome's exact string, so it is counted as Chrome. A missing or unreadable user agent is **Unknown**.

## Sign-in (Better Auth, Google)

The dashboard is only for signed-in Google accounts whose verified email is on `AUTH_ALLOWED_EMAILS`. `frontend/proxy.ts` checks every request (host, session, allowlist) and the page checks again before it reads the database; any other account gets "Access denied" with a link to pick another Google account. Logins live in their own database (`AUTH_DATABASE_URL`), apart from the telemetry.

Put the settings in `frontend/.env.local` (git-ignored, never commit it):

| Setting | What it is |
| --- | --- |
| `AUTH_MODE=better-auth` | Turns sign-in on for `npm run dev`. A built server (`npm run build` + `npm start`) always requires sign-in |
| `APP_BASE_URL` | The dashboard's address, e.g. `http://localhost:3000`; only this host is served, and it must be HTTPS unless it is this machine |
| `BETTER_AUTH_SECRET` | At least 32 random characters (e.g. `openssl rand -hex 32`) |
| `AUTH_DATABASE_URL` | e.g. `postgresql://root@127.0.0.1:26257/gamearena_auth?sslmode=disable` (create the database first) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application), with redirect URI `<APP_BASE_URL>/api/auth/callback/google` |
| `AUTH_ALLOWED_EMAILS` | Comma-separated Google emails allowed in |
| `BETTER_AUTH_API_KEY` | Optional. Turns on Better Auth Infrastructure (`dash()` plugin, `@better-auth/infra`): sign-in activity and audit logs at dash.better-auth.com. Without it, no sign-in data leaves the server |

Then `npm run auth:migrate` creates the login tables (safe to run again) and `npm run test:auth` tests the rules. Without `AUTH_MODE=better-auth`, `npm run dev` is a local preview with no login, served to this machine only. If any setting is missing, the dashboard refuses to serve (503) instead of opening up. With sign-in on, open the dashboard at the `APP_BASE_URL` address exactly (e.g. `http://localhost:3000`, not `127.0.0.1`).

## Settings

| Setting | Default | Used by |
| --- | --- | --- |
| `ANALYTICS_DB_HOST` / `ANALYTICS_DB_PORT` | `127.0.0.1` / `26257` | pipeline, backend |
| `ANALYTICS_DB_NAME` | `gamearena_derived` (must not be the source database) | pipeline, backend, just |
| `ANALYTICS_DB_USER` / `ANALYTICS_DB_PASSWORD` | `root` / unset (local only) | pipeline, backend |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` (database.schema.table) | pipeline, backend (timeline), verify |
| `ANALYTICS_CONNECTIONS_TABLE` | `gamearena_source.public.session_client_connections` (database.schema.table; `id`, `session_id`, `user_agent`) | pipeline |
| `ANALYTICS_BATCH_SIZE` | `200` sessions | pipeline |
| `ANALYTICS_WAIT_SECONDS` | `30` | pipeline |
| `ANALYTICS_SETTLE_MINUTES` / `ANALYTICS_INACTIVE_HOURS` / `ANALYTICS_LOOKBACK_HOURS` | `10` / `2` / `24` | pipeline |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

The local defaults use an insecure local cluster. Use restricted credentials and TLS anywhere else. `database/check.sql` and the reports name the default source tables; edit them if `ANALYTICS_EVENTS_TABLE` or `ANALYTICS_CONNECTIONS_TABLE` differs.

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
  app/                 page, layout, styles
  components/          Outcomes (the tree, with ErrorFamilies inside), side sheet, connection page with its timeline
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
.vscode/settings.json  hides node_modules, .next and __pycache__ in the editor (all git-ignored)
```

The pipeline's classification (rules, classify, check and reports) was written in the former `gamearena-pipeline` repository's `outcome-pipeline` branch, which is now archived.
