# GameArena Analytics

A telemetry pipeline and dashboard for GameArena client connections: how many failed, with which errors, and on which devices.

## Architecture

```text
raw telemetry (read-only) -> pipeline/ (Python) -> derived tables -> backend/ (SQL) -> frontend/ (Next.js)
```

The pipeline classifies each client connection on its own events and saves one row per connection. The raw telemetry is never changed. The dashboard only reads the derived tables: `/summary` is the overview, `/` has the details, and every number opens the connections behind it.

## Setup

Requirements:

- Python 3.13, Node.js 22.18+, Docker, [`just`](https://github.com/casey/just)
- A CockroachDB **26.3+** container named `cockroachdb` on port 26257, with the telemetry restored as `gamearena_analytics` (events) and `gamearena_source` (connections). The telemetry is not in this repository.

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
| `just setup` | Create the derived database and tables (safe to run again) |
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
| `just install` | Install the Node dependencies |
| `just typecheck` | Check the TypeScript types |
| `just dev` | Start the dashboard (starts Docker and the database if needed) |
| `just reset` | **Delete** the derived tables |
| `just rebuild` | **Delete** the derived tables, create them again and process every session |

`just reset` and `just rebuild` touch only the derived tables, never the raw telemetry. Stop `just live` before using them.

## Database

Source tables (read-only):

| Table | Purpose |
| --- | --- |
| `session_telemetry_events` | Raw telemetry events |
| `session_client_connections` | User agent of each client connection |

Derived tables (`gamearena_derived`, defined in `database/setup.sql`):

| Table | Purpose |
| --- | --- |
| `client_outcomes` | One row per client connection: times, errors, outcome, device |
| `client_events` | Its error, warning and activity events, as classified |
| `processed_sessions` | Each session as it was when processed; a change makes it ready again |
| `pipeline_rounds` | One row per pipeline round: status, sessions saved, error |

## Pipeline

1. Find sessions that are ready: 10 minutes after `session_ended`, or after 2 hours without events. New sessions, changed sessions and sessions processed with an older `RULES_VERSION` are ready.
2. Read their events and user agents, 200 sessions per batch.
3. Classify each client connection.
4. Replace the batch's saved rows in one transaction. A conflict is retried up to 5 times.
5. Record the round as `ok` or `failed` in `pipeline_rounds`.

A normal round looks at sessions with events in the last 24 hours. A full check (`just full`) looks at every session; `just live` runs one at startup and every 24 hours. If you only use `just run`, run `just full` once a day.

Only one pipeline runs at a time: a round holds a database lock, which needs CockroachDB 26.3+ (a [preview feature](https://docs.cockroachlabs.com/docs/releases/v26.3)).

## Default settings

| Setting | Value |
| --- | --- |
| Batch size | 200 sessions |
| Round interval | 5 minutes |
| Settle time after `session_ended` | 10 minutes |
| Inactivity threshold | 2 hours |
| Lookback window | 24 hours |
| Full check | At `just live` startup and every 24 hours |
| Attempts per batch | 5 |

All settings and their environment variables: [docs/configuration.md](docs/configuration.md).

## Classification

The first matching rule in `pipeline/rules.py` decides whether an event is an error, a warning, activity or plain information. Plain information is not stored.

Each connection with errors gets one error type, the first it logged in this order: WebRTC failed → ICE failed → WebSocket error → other. This is a reporting priority, not a root cause; every error is kept.

Each connection gets one of five outcomes from three facts: video started, errors logged, and connect → video → disconnect logged in order.

Excluded: connections of 2 seconds or less (with their events) and events without a connection ID.

No recorded error does not prove a connection was fine. See [docs/limitations.md](docs/limitations.md).

**Changing a rule:** edit `pipeline/rules.py`, make the same change in `database/check.sql`, and raise `RULES_VERSION`. The next round processes every session again.

**Tables from an older version:** if `just setup` stops at `client_logged_events` or `error_sequence`, run `just rebuild` once.

## Project structure

```text
pipeline/     Python processing and classification, with tests
database/     Schema (setup.sql), validation (check.sql) and reports
backend/      Dashboard SQL queries and verify.ts
frontend/     Next.js dashboard and sign-in
docs/         Configuration, authentication, deployment, troubleshooting, limitations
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

Every missing, extra and wrong count in `just check` must be 0.

## More documentation

- [Configuration](docs/configuration.md): every setting
- [Authentication](docs/authentication.md): Google sign-in and the allowlist
- [Deployment](docs/deployment.md): running on a server
- [Troubleshooting](docs/troubleshooting.md): common errors
- [Limitations](docs/limitations.md): what the telemetry cannot show
