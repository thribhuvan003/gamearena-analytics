# GameArena Analytics

This project shows how GameArena's client connections are doing: how many had an error, which error, when, and on which devices.

- The **pipeline** (Python) reads the raw telemetry and saves one row per client connection: when it connected, showed video and disconnected, which errors it logged, and one of five outcomes.
- The **dashboard** (Next.js) counts those rows. `/summary` is the short overview, `/` has every detail. Every number opens the connections behind it, and every connection opens its raw timeline.

```text
raw telemetry (read-only)  ──►  pipeline/ (Python)  ──►  derived tables (database/)  ──►  backend/ (SQL)  ──►  frontend/ (Next.js)
```

## Quick start (local)

You need:

- Python 3.13, Node.js 22.18 or newer, Docker and [`just`](https://github.com/casey/just)
- a local CockroachDB container named `cockroachdb`, **version 26.3 or newer**, with the port 26257 open
- the GameArena telemetry restored in it: `gamearena_analytics` (events) and `gamearena_source` (connections, for the user agents). The repository contains no telemetry data.

Run every command from the repository root.

```bash
git clone https://github.com/rhinostream/gamearena_dashboard.git
cd gamearena_dashboard
python -m pip install -r pipeline/requirements.txt
npm ci

just setup      # create the gamearena_derived database and its tables (safe to run again)
just test       # unit tests (no database)
just test-db    # the whole pipeline on a small test database
just run        # classify every session that is ready
just status     # outcomes, errors no rule names yet, sessions waiting, last rounds
just check      # works the results out again in SQL and compares: every missing / extra / wrong must be 0
just verify     # compares every dashboard number with its list and with the raw telemetry
```

Then, in two terminals:

```bash
just live       # terminal 1: the pipeline, a round every 30 s (Ctrl+C stops it)
just dev        # terminal 2: the dashboard at http://127.0.0.1:3000 (starts Docker and the database first if they are off)
```

## Commands

Daily use and checks. None of these deletes results:

| Command | What it does |
| --- | --- |
| `just setup` | Create the derived database and tables (safe to run again) |
| `just run` | Classify the sessions that are ready (new, changed, or on older rules), once |
| `just live` | Run the pipeline continuously (it also compares every session when it starts and once a day, like `just reconcile`) |
| `just reconcile` | Compare every session with what was saved (finds late events with old timestamps), then classify the changed ones |
| `just status` | Outcomes, errors no rule names yet, sessions ready or still open, last rounds |
| `just check` | Work the results out again from the raw telemetry in SQL and compare |
| `just report` | Outcomes, errors by family and error patterns in the terminal |
| `just investigate` | Questions to look into: when failures come, errors by system, mixed errors, retries, bad days, missing data. Only reads, and has no effect on the rules |
| `just test` | Unit tests for the rules and classification |
| `just test-db` | Run the whole pipeline on two new test databases with random names, check the saved rows, delete the two databases. Takes about half a minute |
| `just install` / `just dev` | Install Node dependencies / start the dashboard (`npm run dev`; it first starts Docker Desktop and the `cockroachdb` container if they are off, and waits for the database) |
| `just verify` / `just typecheck` | Compare the dashboard's numbers with their lists and the raw telemetry / check the types |
| `npm run build` / `npm run test:auth` | Production build / tests for the sign-in rules |

Maintenance. **These delete the derived tables**, never the raw telemetry:

| Command | What it does |
| --- | --- |
| `just reset` | Drop the four derived tables. The dashboard is empty until `just setup` and `just run` |
| `just rebuild` | Drop them, create them again and classify every session |

**Only one pipeline runs at a time.** A round holds a lock in the database and checks it again before every batch. A second `just run` stops with "Another pipeline is running", a second `just live` waits. If the connection with the lock is lost, the round stops before the next batch. The lock is `pg_try_advisory_xact_lock`, which CockroachDB has since 26.3 (there it is a [preview feature](https://docs.cockroachlabs.com/docs/releases/v26.3)).

The pipeline writes only to its own database (`gamearena_derived`), reads only `ANALYTICS_*` settings, and refuses to use the source database for its tables.

## How the pipeline works

Each round (every `ANALYTICS_WAIT_SECONDS`):

1. Find sessions that are **ready** and **new or changed**. Ready = sent `session_ended` and quiet for `ANALYTICS_SETTLE_MINUTES` (10), or quiet for `ANALYTICS_INACTIVE_HOURS` (2), by the database's clock. So the last sessions are classified too when no new telemetry arrives, and in a restored backup a session that was still open counts as inactive. An event with a future date is left out until that time. Changed = its event count, newest event or rules version differs from what was saved. A round looks at sessions with events in the last `ANALYTICS_LOOKBACK_HOURS` (24) plus every session classified with older rules. `just reconcile` looks at every session, which finds a late event recorded with an old timestamp. `just live` does the same when it starts and every `ANALYTICS_RECONCILE_HOURS` (24); if you only use `just run`, run `just reconcile` about once a day.
2. Read every event of those sessions (client, host and the session itself) in time order and classify them (`pipeline/classify.py`).
3. Replace those sessions' rows in one transaction per batch, so reprocessing never duplicates. An event that arrives meanwhile makes the session differ from what was saved, so a later round classifies it again. Each round is a row in `pipeline_rounds`.

After a change of results in `pipeline/rules.py`, `pipeline/classify.py` or `pipeline/useragent.py`, raise `RULES_VERSION`: the next run classifies every session again. After pulling a version with new columns, run `just setup` first (safe on existing tables). The source has no change-tracking column, so three changes are not noticed: an edit that keeps a session's event count and newest time the same, a session deleted completely, and a user agent that arrives after its session was classified. Run `just rebuild` after such changes (it keeps only what is still in the source).

## What it works out (pipeline/rules.py, pipeline/classify.py)

**What each event means** (`rules.py`, first match wins, every rule says why):

| Meaning | Events | Why |
| --- | --- | --- |
| Error | ICE / WebRTC state `failed` (any level), server `ws_error` close 1006 and i/o timeout, pipeline connect failures and drops, decode errors, retries exhausted | Explicit failures. A recovered failure is still an error. |
| Warning | `ice.candidate.error` (701: STUN host lookup failed, STUN binding or TURN allocate timed out) | One candidate failing; the connection can still work. `ice.connection.state` failed is counted separately |
| Activity | `ws.disconnect`, `ws.reconnect.attempt`, ICE / WebRTC `disconnected`, server "use of closed network connection" | Reconnects and closes, at any level. A logged failure is counted separately |
| Activity | App report `400 · Session has ended` | Agreed as not an error. In the telemetry of 2026-10-17 all 41 came after the session had ended. `just check` counts any that come earlier |
| Fallback | No rule matches: a `failed` state, an event ending `.failure` / `.error` / `.exhausted` / `.failed`, or level error is an **error** (`uncategorized`, family from its name); any other warning is a warning; info is a fact | A new kind of failure is never hidden, and a new info event is never an error |

Every error is shown as it was logged: its `code · message` from the payload (e.g. `415 · Decode error: host might be sending different codec stream`), or `event · state` when there is no message (e.g. `webrtc.connection.state · failed`). App reports (`pipeline.connect.failure`, `pipeline.connection.dropped`) are grouped by their code alone (`500`, `400`); each one's full message is in the connection's raw timeline. Only IP addresses, IDs and numbers of 5 or more digits are masked, so the same error groups together. Families: WebRTC (including ICE, part of the same connection), WebSocket, media, taken from the event name (`webrtc.` / `ice.`, `ws`, `media.`). An app report (`pipeline.connect.failure`, `pipeline.connection.dropped`) goes to the family its message starts with (`WebSocket initialization failed: …` is WebSocket, `WebRTC connection failed` is WebRTC). A message that names neither (`System info stage failed: …`) is **Uncategorized**. Every error is in exactly one family (`just check` checks it). The rules' category names (`pipeline/rules.py`) are internal: they decide what is an error and its family, and are never shown.

**Per client connection** (`client_outcomes`):

- **Milestones**, actual events only: connected (`client_connected`), ICE gathering complete (`ice.gathering.complete`, which does not prove connectivity), first video decoded (`media.first_decode`), final disconnect (last `client_disconnected`; unknown when the client connected again after it, because then its real end was not logged).
- **Errors**: every error of the connection from any source (client, host or server), at any time, including after the disconnect, with the client's stage when it happened.
- **One error type** (`error_type`), by priority so the types add up: WebRTC failed, ICE failed, `ws_error`, other (`ERROR_TYPES` in `rules.py`). Only a `failed` state is WebRTC or ICE failed; another state logged as an error is in other. A priority, not a proven cause; every error stays stored. With it: when that type was first logged (`error_type_at`) and when any error was (`first_error_at`).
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

**Connection level only:** events with no connection ID are not stored or shown, and are never given to another connection. In the telemetry of 2026-10-17 that includes 1,079 connect failures (858 from clients, 221 from hosts).

**Very short connections are dropped:** a connection whose `client_connected` and final `client_disconnected` are 2 seconds or less apart (`SHORT_CONNECTION_SECONDS` in `rules.py`) is not stored or counted, nor are its events. In the data of 2026-10-17 that is 113 connections; none got video and 5 had an error.

**What the telemetry cannot say:** no event is logged when video stops or resumes (`media.first_decode` comes once per connection). `client_reconnected` means the WebSocket came back, not that video did.

Streaming quality statistics are not used.

**Device, OS and browser** come from the user agent in `session_client_connections` (its `id` is the connection ID). `pipeline/useragent.py` reads it once, when the session is classified. Versions are saved but not shown, because browsers no longer send most of them: Windows 10 and 11 both send `10.0`, every Mac sends `10_15_7`, Chrome on Android sends `Android 10`. Brave sends exactly what Chrome sends, so it counts as Chrome. A missing or unreadable user agent is **Unknown**.

## The Summary page (`/summary`)

| Card | What it shows |
| --- | --- |
| Overview | All connections, how many had an error, and how many of those had no video or got the error after video started |
| Error types | Connections per error type. Each connection is counted once, so they add up |
| Daily errors | Connections with an error per day, as a curve and as a calendar |
| Connection duration | How long connections with an error lasted, from connecting to the final disconnect |
| Affected devices | Error rate per operating system, device and browser. Under 100 connections a group is marked "low sample" |

The top of both pages says how new the data is. Nothing is cached: every visit reads the database. All days are UTC.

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
| `ANALYTICS_DB_SSLMODE` / `ANALYTICS_DB_SSLROOTCERT` | `disable` / unset. Elsewhere use `verify-full` and the file with the server's root certificate | pipeline, backend |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` (database.schema.table) | pipeline, backend (timeline), verify |
| `ANALYTICS_CONNECTIONS_TABLE` | `gamearena_source.public.session_client_connections` (database.schema.table; `id`, `session_id`, `user_agent`) | pipeline |
| `ANALYTICS_BATCH_SIZE` | `200` sessions | pipeline |
| `ANALYTICS_WAIT_SECONDS` | `30` | pipeline |
| `ANALYTICS_SETTLE_MINUTES` / `ANALYTICS_INACTIVE_HOURS` / `ANALYTICS_LOOKBACK_HOURS` / `ANALYTICS_RECONCILE_HOURS` | `10` / `2` / `24` / `24` | pipeline |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | pipeline |

The local defaults use an insecure local cluster. Anywhere else use TLS and a user that can only read the raw telemetry. These rights are enough for the pipeline (`just test-db` runs it with them). An administrator runs `database/setup.sql`:

```sql
GRANT SELECT ON TABLE gamearena_analytics.public.session_telemetry_events,
    gamearena_source.public.session_client_connections TO your_pipeline_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE gamearena_derived.public.* TO your_pipeline_user;
```

`database/check.sql` and the reports name the default source tables; edit them if `ANALYTICS_EVENTS_TABLE` or `ANALYTICS_CONNECTIONS_TABLE` differs.

## Project structure

```text
pipeline/            Python: reads raw telemetry, writes the derived tables
  __main__.py          rounds and batches (python -m pipeline run [--once|--full] | status)
  rules.py             what each event means: error / activity / warning, its family, and why
  classify.py          one session's events -> client_outcomes + client_events (no database)
  useragent.py         user agent -> device, operating system and browser
  read.py              which sessions are ready and new or changed, and their events
  store.py             replaces a session's rows in one transaction; round history; the lock
  status.py, config.py, db.py
  tests/               unit tests (test_*.py) and tests with a database (database_tests.py)
database/
  setup.sql            client_outcomes, client_events, processed_sessions, pipeline_rounds
  check.sql            works the results out again from the raw telemetry and compares
  reports/             report.sql (just report), investigate.sql (just investigate)
backend/
  queries.ts           every SQL the dashboard runs; a number and its list share one WHERE
  verify.ts            compares every number with its list and the raw telemetry
frontend/            Next.js dashboard
  app/                 the two pages, sign-in, styles
  components/          the Connections page and its side panel; summary/ = the cards of /summary, charts/ = the curve and tabs
  lib/                 URL state (links.ts), screen text (format.ts)
justfile             every command
.vscode/settings.json  hides node_modules, .next and __pycache__ in the editor (all git-ignored)
```

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `connection refused` on port 26257 | Start the container: `docker start cockroachdb` (`just dev` does this by itself) |
| `column ... does not exist` | The tables are from an older version: `just setup`, then `just run` |
| `relation ... does not exist` | `just setup` was not run, or `ANALYTICS_EVENTS_TABLE` / `ANALYTICS_CONNECTIONS_TABLE` name the wrong tables |
| A new session is missing | It may still be open: a session counts 10 minutes after it ended, or after 2 quiet hours. `just status` shows how many wait |
| `Another pipeline is running` | Stop the other `just run` or `just live`, or wait until it is done |
| `The database asked to try this batch again` | Normal when something else uses the tables. The batch is tried up to 5 times |
| The dashboard shows old or other data | An old server may still run on port 3000, perhaps with other `ANALYTICS_*` settings. Stop it and run `just dev` again |
| 503 on every page | A sign-in setting is missing, see [Sign-in](#sign-in-better-auth-google) |
