# GameArena Analytics

A telemetry pipeline and dashboard for GameArena client connections: how many failed, with which errors, on which devices, and for which client organization.

## Architecture

```text
raw telemetry (read-only) -> pipeline/ (Python) -> derived tables -> backend/ (SQL) -> frontend/ (Next.js)
```

The pipeline classifies each client connection on its own events and saves one row per connection. The raw telemetry is never changed. The dashboard reads the derived tables, and the raw telemetry only for a connection's timeline: `/summary` is the overview, `/` has the details, `/stats` the stream stats, `/clients` each organization's sessions, hours and errors. Every number opens the connections behind it.

## Setup

Requirements:

- Python 3.13, Node.js 22.18+, Docker, [`just`](https://github.com/casey/just)
- A CockroachDB container named `cockroachdb` on port 26257, with the telemetry restored as `gamearena_analytics` (events) and `gamearena_source` (connections). The telemetry is not in this repository.

```bash
python -m pip install -r pipeline/requirements.txt
npm ci
just setup
just run
just check
```

Then run the pipeline and the dashboard in two terminals:

```bash
just live
just dev
```

Dashboard: http://127.0.0.1:3000. Sign-in is off locally; see [docs/authentication.md](docs/authentication.md).

## Commands

| Command | Description |
| --- | --- |
| `just setup` | Create the derived database and tables, local Docker only (safe to run again; `dev` runs it first) |
| `just run` | Process the ready sessions once |
| `just live` | Run the pipeline continuously, a round every 5 minutes |
| `just full` | Check every session against its saved result and process the changed ones |
| `just status` | Show outcomes, waiting sessions and the last rounds |
| `just check` | Recompute the results in SQL and compare with the saved ones |
| `just verify` | Check every dashboard number against its list and the raw telemetry |
| `just test` | Run the unit tests |
| `just test-db` | Run the pipeline on temporary test databases |
| `just report` | Show outcomes, errors by family and error sequences |
| `just investigate` | Show queries for looking into errors |
| `just typecheck` | Check the TypeScript types |
| `just dev` | Start the dashboard (starts Docker and the database if needed) |
| `just reset` | **Delete** the derived tables |
| `just rebuild` | **Delete** the derived tables, create them again and process every session |

`just reset` and `just rebuild` touch only the derived tables, never the raw telemetry. Stop every pipeline first: they do not check. Local only: on a server, upgrade instead (docs/deployment.md), because raw data expires.

## Database

Source tables (read-only):

| Table | Purpose |
| --- | --- |
| `session_telemetry_events` | Raw telemetry events |
| `session_client_connections` | User agent and auth type of each client connection |
| `host_sessions` | Each session's organization, start, end and end reason |
| `third_party_organization` | Organization names |

Derived tables (`gamearena_derived`, defined in `database/setup.sql`):

| Table | Purpose |
| --- | --- |
| `client_connection_summary` | One row per client connection: times, errors, outcome, device |
| `client_events` | Its error, warning and activity events, each with its family and type |
| `connection_stats` | Per connection and metric: readings and median |
| `sessions` | One row per session: organization, start, end, end reason |
| `organizations` | Organization names, internal or not, deleted or not |
| `processed_sessions` | Each session as it was when saved, and which round has picked it up |
| `pipeline_rounds` | One row per pipeline round: status, sessions saved, error |

## Pipeline

1. Copy the organizations, and fill in saved sessions whose host session ended since (or that have no `sessions` row yet).
2. Find the sessions that are ready: 10 minutes after `session_ended`, or after 2 hours without events. New sessions, changed sessions and sessions processed with an older `RULES_VERSION` are ready.
3. Split them into batches of up to 200. Pick up each batch before processing it: one statement sets `round_id` and `picked_up_at` in `processed_sessions`, so another pipeline skips those sessions.
4. Read their events, stats, user agents and host sessions, and classify each client connection.
5. Save in one transaction: replace the sessions' rows and set `processed_at`, only for sessions this round still has.
6. After the last batch, record the round as `ok` or `failed` in `pipeline_rounds`.

A transaction the database asks to retry is tried up to 5 times. If a batch fails, its sessions are given back when the database can still be reached; if not, another pipeline takes them over after the timeout below. Ctrl+C or `docker stop` marks the round `failed`. A round still `running` has no finish recorded: it is running, or its process was killed or lost the database.

A normal round looks at sessions with events in the last 24 hours. A full check (`just full`) looks at every session; `just live` runs one at startup and every 24 hours. If you only use `just run`, run `just full` once a day.

Several pipelines can run at once. Each session has one owner at a time: the round that picked it up. If the owner has not saved it after `ANALYTICS_CLAIM_TIMEOUT_MINUTES` (30), another pipeline can take it over, and the previous owner can no longer save it. Keep the timeout longer than the slowest batch, or that batch's work is done twice. A pipeline never picks up or replaces a session saved with a newer `RULES_VERSION` than its own.

## Project structure

```text
pipeline/     Python processing and classification, with tests
database/     Schema (setup.sql), validation (check.sql) and reports
backend/      Dashboard SQL queries and verify.ts
frontend/     Next.js dashboard and sign-in
docs/         Design, configuration, authentication, deployment, troubleshooting
justfile      Project commands
```

## Validation

```bash
just test
just test-db
just check
just verify
just typecheck
```

`just check` fails unless every missing, extra and wrong count is 0.

## More documentation

- [Configuration](docs/configuration.md): every setting
- [Authentication](docs/authentication.md): Google sign-in and the allowlist
- [Deployment](docs/deployment.md): running on a server
- [Troubleshooting](docs/troubleshooting.md): common errors
- [Design](docs/DESIGN.md): how telemetry becomes the tables and the dashboard, the rules, and the limits
