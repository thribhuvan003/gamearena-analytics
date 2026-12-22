# Configuration

The pipeline and the dashboard read the same `ANALYTICS_*` environment variables (`pipeline/config.py`, `backend/queries.ts`). Invalid values stop the pipeline at startup with a message.

## Database

| Variable | Default | Notes |
| --- | --- | --- |
| `ANALYTICS_DB_HOST`, `ANALYTICS_DB_PORT` | `127.0.0.1`, `26257` | |
| `ANALYTICS_DB_NAME` | `gamearena_derived` | Lowercase name. Must not be a source database |
| `ANALYTICS_DB_USER`, `ANALYTICS_DB_PASSWORD` | `root`, not set | |
| `ANALYTICS_DB_SSLMODE`, `ANALYTICS_DB_SSLROOTCERT` | `disable`, not set | Use `verify-full` on a server |
| `ANALYTICS_EVENTS_TABLE` | `gamearena_analytics.public.session_telemetry_events` | `database.schema.table` |
| `ANALYTICS_CONNECTIONS_TABLE` | `gamearena_source.public.session_client_connections` | `database.schema.table` |
| `ANALYTICS_HOST_SESSIONS_TABLE` | `gamearena_source.public.host_sessions` | `database.schema.table` |
| `ANALYTICS_ORGS_TABLE` | `gamearena_source.public.third_party_organization` | `database.schema.table` |
| `ANALYTICS_INTERNAL_ORGS` | `Gamearena,Gamearena Dev` | our own organizations' names, comma-separated; hidden on /clients unless shown |
| `ANALYTICS_STATS_TABLE` | `gamearena_analytics.public.session_telemetry_stats` | `database.schema.table` |
| `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` | `600` | A longer query fails the round. `0` = no limit |

`database/reports/` uses the default table names. Edit them if yours differ. `just check` uses the tables in the settings.

## Pipeline

| Variable | Default | Notes |
| --- | --- | --- |
| `ANALYTICS_BATCH_SIZE` | `200` | Sessions a pipeline picks up and saves at a time |
| `ANALYTICS_WAIT_SECONDS` | `300` | Seconds between rounds of `just live` |
| `ANALYTICS_SETTLE_MINUTES` | `10` | Wait after `session_ended` before a session is ready |
| `ANALYTICS_INACTIVE_HOURS` | `2` | Without `session_ended`, a session is ready after this many quiet hours |
| `ANALYTICS_LOOKBACK_HOURS` | `24` | How far a normal round looks back from the newest processed session. Must be more than `ANALYTICS_INACTIVE_HOURS` |
| `ANALYTICS_CLAIM_TIMEOUT_MINUTES` | `30` | After this, another pipeline takes over the sessions of a pipeline that stopped. Must be longer than one batch takes |
| `ANALYTICS_FULL_CHECK_HOURS` | `24` | Hours between full checks in `just live` (the same check as `just full`). The old name `ANALYTICS_RECONCILE_HOURS` still works |

## Fixed in code

| Name | Value | File |
| --- | --- | --- |
| `RULES_VERSION` | `15` | `pipeline/rules.py`. Raise it after any change of results |
| `SHORT_CONNECTION_SECONDS` | `2` | `pipeline/rules.py` |
| `BATCH_TRIES`, `BATCH_RETRY_SECONDS` | `5`, `1` | `pipeline/__main__.py` |
| `FULL_CHECK_RETRY_SECONDS` | `3600` | `pipeline/__main__.py`. Wait after a failed full check |

To change a rule, edit `pipeline/rules.py`, make the same change in `database/check.sql`, and raise `RULES_VERSION`.

## Trying a change safely

Set `ANALYTICS_DB_NAME` to a new name, then run `just setup` and `just run`. The saved results stay untouched.
