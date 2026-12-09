# GameArena Analytics

Shows how GameArena's client connections are doing: how many had an error, which error, when, and on which devices.

- The **pipeline** (Python) reads the raw telemetry and saves one row per client connection.
- The **dashboard** (Next.js) counts those rows. `/summary` is the overview, `/` has the details. Every number opens the connections behind it.

```text
raw telemetry (read-only) -> pipeline/ -> derived tables -> backend/ (SQL) -> frontend/
```

## Quick start (local)

You need:

- Python 3.13, Node.js 22.18 or newer, Docker and [`just`](https://github.com/casey/just)
- a CockroachDB container named `cockroachdb`, **version 26.3 or newer**, on port 26257
- the telemetry restored in it as `gamearena_analytics` (events) and `gamearena_source` (connections). It is not part of this repository.

Clone this repository, then in its folder:

```bash
python -m pip install -r pipeline/requirements.txt
npm ci

just setup      # create the derived database and its tables
just run        # classify every session that is ready
just check      # every missing, extra and wrong must be 0
```

Then, in two terminals:

```bash
just live       # the pipeline, a round every 5 minutes
just dev        # the dashboard at http://127.0.0.1:3000
```

## Commands

None of these deletes results:

| Command | What it does |
| --- | --- |
| `just setup` | Create the derived database and its tables. Safe to run again |
| `just run` | Classify new and changed sessions once |
| `just live` | Do that every 5 minutes until Ctrl+C |
| `just reconcile` | Compare every session with its saved result and classify the changed ones |
| `just status` | Show the outcomes, the sessions that wait and the last rounds |
| `just check` | Work out the results again in SQL and compare. Also shows how many short connections were left out, and how many of them had an error |
| `just report` | Show the outcomes, errors by family and error patterns |
| `just investigate` | Show queries for looking into errors |
| `just test` | Run the unit tests |
| `just test-db` | Run the whole pipeline on new test databases and delete them |
| `just install` | Install the Node dependencies |
| `just dev` | Start the dashboard, and Docker and the database if they are off |
| `just verify` | Compare every dashboard number with its list and the raw telemetry |
| `just typecheck` | Check the TypeScript types |

**These delete the derived tables**, never the raw telemetry:

| Command | What it does |
| --- | --- |
| `just reset` | Delete the four derived tables. Run `just setup` and `just run` after it |
| `just rebuild` | Delete them, create them again and classify every session |

## How the pipeline works

1. **Find sessions that are ready.** A session is ready 10 minutes after its last event if it sent `session_ended`, otherwise after 2 quiet hours. The database's clock decides. Events with a future date are left out until that time.
2. **Classify them.** Each client connection is judged by its own events.
3. **Save them.** A batch replaces the old rows of its sessions in one transaction, so running it again never makes duplicates.

A session is classified again when its event count, its newest event or `RULES_VERSION` changed. A normal round looks at the last 24 hours. `just reconcile` looks at every session, and `just live` does that when it starts and once a day. If you only use `just run`, run `just reconcile` about once a day.

**One pipeline at a time.** A round holds a database lock and checks it before every batch. The lock needs CockroachDB 26.3, where it is a [preview feature](https://docs.cockroachlabs.com/docs/releases/v26.3).

**Changing a rule.** Edit `pipeline/rules.py`, make the same change in `database/check.sql`, and raise `RULES_VERSION`. The next run classifies every session again. The rules are written twice on purpose, so that a mistake in one of them shows.

**Tables from an older version.** `just setup` stops on a table made before `client_sent` and `pattern` were renamed to `client_logged_events` and `error_sequence`. Run `just rebuild` once.

**Not noticed automatically:** an edit that keeps a session's event count and newest time, a deleted session, and a user agent that arrives after its session was classified. `just rebuild` fixes these.

## Rules

The first rule in `pipeline/rules.py` that matches decides what an event means:

| Meaning | Events |
| --- | --- |
| Error | ICE or WebRTC state `failed`, `ws_error` with close 1006 or i/o timeout, app reports of a failure, decode errors, no reconnect attempts left. It stays an error when the client recovers |
| Warning | `ice.candidate.error`, because other candidates can still work |
| Activity | Reconnects, `disconnected` states, sockets that were already closed, and the app report `400` "Session has ended" |
| No rule matches | An error if it looks like a failure (state `failed`, level error, or a name like `*.failed`), a warning at level warn, otherwise not stored |

**Family.** Every error is in one family: WebRTC (with ICE), WebSocket, media or uncategorized. It comes from the event name, or for app reports from how the message starts.

**Text.** Errors are shown as they were logged, with IP addresses, IDs and long numbers masked. App reports are grouped by their code. Their full message is in the raw timeline.

**Error type.** Each connection with errors has one type, so the types add up: WebRTC failed, ICE failed, `ws_error`, other. The first type in this list that the connection logged counts. This is a reporting priority, not a proven cause, and every error is kept.

**Outcome.** Each connection has one of five:

| Video | Errors | Connect, video and disconnect logged in order | Outcome |
| --- | --- | --- | --- |
| Yes | Yes | any | Video with errors |
| Yes | No | Yes | Completed without errors |
| Yes | No | No | Video, incomplete lifecycle, no recorded errors |
| No | Yes | any | No video, with errors |
| No | No | any | No video, no recorded errors |

**Left out:**

- connections that ended 2 seconds or less after they connected, and their events
- events without a connection ID

**What the telemetry cannot say.** Only the first video is logged, not when video stops or comes back. `client_reconnected` means that the WebSocket came back, not the video. A possible rejoin is a guess from timing.

**Devices** come from the user agent. Versions are saved but not shown, because browsers no longer send most of them correctly. Brave looks the same as Chrome.

## Sign-in

Only Google accounts on `AUTH_ALLOWED_EMAILS` can open the dashboard. Logins are in their own database, apart from the telemetry.

Put these in `frontend/.env.local`. Never commit that file.

| Setting | What it is |
| --- | --- |
| `AUTH_MODE=better-auth` | Turns sign-in on for `just dev`. A production build always needs sign-in |
| `APP_BASE_URL` | The dashboard's address, for example `http://localhost:3000`. Open exactly this address. It must be HTTPS unless it is this machine |
| `BETTER_AUTH_SECRET` | At least 32 random characters, for example from `openssl rand -hex 32` |
| `AUTH_DATABASE_URL` | For example `postgresql://root@127.0.0.1:26257/gamearena_auth?sslmode=disable`. Create the database first |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | An OAuth client (Web application) from the Google Cloud Console, with the redirect URI `<APP_BASE_URL>/api/auth/callback/google` |
| `AUTH_ALLOWED_EMAILS` | The allowed emails, separated by commas |
| `BETTER_AUTH_API_KEY` | Optional. Sends sign-in activity to dash.better-auth.com |

```bash
npm run auth:migrate   # create the login tables, safe to run again
npm run test:auth      # test the sign-in rules
npm run build          # production build
npm start              # start it, on this machine only
```

If a setting is missing, every page answers 503 instead of opening without a login. Without `AUTH_MODE`, `just dev` needs no login and only this machine can open it.

## Settings

| Setting | Default |
| --- | --- |
| `ANALYTICS_DB_HOST`, `ANALYTICS_DB_PORT` | `127.0.0.1`, `26257` |
| `ANALYTICS_DB_NAME` | `gamearena_derived`. Must not be the source database |
| `ANALYTICS_DB_USER`, `ANALYTICS_DB_PASSWORD` | `root`, not set |
| `ANALYTICS_DB_SSLMODE`, `ANALYTICS_DB_SSLROOTCERT` | `disable`, not set |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` |
| `ANALYTICS_CONNECTIONS_TABLE` | `gamearena_source.public.session_client_connections` |
| `ANALYTICS_BATCH_SIZE` | `200` sessions |
| `ANALYTICS_WAIT_SECONDS` | `300` |
| `ANALYTICS_SETTLE_MINUTES` | `10` |
| `ANALYTICS_INACTIVE_HOURS` | `2` |
| `ANALYTICS_LOOKBACK_HOURS` | `24` |
| `ANALYTICS_RECONCILE_HOURS` | `24` |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` |

`database/check.sql` and the reports use the default table names. Edit them if yours differ.

To try a change without touching the saved results, set `ANALYTICS_DB_NAME` to a new name and run `just setup` and `just run`.

**On a server**, use `ANALYTICS_DB_SSLMODE=verify-full` with the root certificate, and a user that can only read the raw telemetry. `just setup` only works with the local container, so create the database and run `database/setup.sql` in it yourself. Then give the pipeline's user these rights:

```sql
GRANT SELECT ON TABLE gamearena_analytics.public.session_telemetry_events,
    gamearena_source.public.session_client_connections TO your_pipeline_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE gamearena_derived.public.* TO your_pipeline_user;
```

## Project structure

```text
pipeline/
  __main__.py     rounds and batches
  read.py         finds the sessions that are ready and reads their events
  rules.py        what each event means
  classify.py     the result of each connection (no database)
  useragent.py    device, operating system and browser
  store.py        saves the results, the round history and the lock
  status.py       just status
  config.py       the settings
  db.py           the database connection
  tests/          unit tests and database tests
database/
  setup.sql       the four derived tables
  check.sql       works out the results again and compares
  reports/        just report and just investigate
backend/
  queries.ts      every query of the dashboard
  verify.ts       just verify
frontend/
  app/            the pages and the sign-in
  components/     the parts of the pages
  lib/            links and texts
```

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `connection refused` on port 26257 | `docker start cockroachdb` |
| `column ... does not exist` | The tables are from an older version. Run `just setup`, then `just run` |
| `relation ... does not exist` | Run `just setup`, and check the two table settings |
| A new session is missing | It may still be open. `just status` shows how many wait |
| `Another pipeline is running` | Stop the other `just run` or `just live`, or wait until it is done |
| `The database asked to try this batch again` | Normal when something else uses the tables. It tries up to 5 times |
| The dashboard shows old data | An old server may still run on port 3000. Stop it and run `just dev` again |
| 503 on every page | A sign-in setting is missing, see [Sign-in](#sign-in) |
