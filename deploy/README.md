# Deploying the pipeline

The pipeline runs as **one pod** in the existing cluster. It reads the raw telemetry and writes only its own 4 tables in its own database (`gamearena_derived`). It checks for ready sessions every 30 seconds. The dashboard is deployed separately.

## What it touches

| | Tables | Access |
|---|---|---|
| Reads | `session_telemetry_events` (`ANALYTICS_EVENTS_TABLE`) | `SELECT` only |
| Writes | `client_outcomes`, `client_events`, `processed_sessions`, `pipeline_rounds` in `ANALYTICS_DB_NAME` | rows only, no schema changes |

Each batch of sessions is replaced in one transaction: their old rows are deleted, then the new rows inserted. A restart or a repeated run never duplicates anything.

## Steps

1. **Database and tables** (admin, once): `CREATE DATABASE IF NOT EXISTS gamearena_derived`, then run `database/setup.sql` in it. It's safe to run again.
2. **User** (admin, once): edit the database names in `database/grants.sql` and run it. Then set the password with `ALTER USER gamearena_pipeline WITH PASSWORD '...'`. Its last line, `SHOW GRANTS FOR gamearena_pipeline`, lists what the user can do.
3. **Image**: from the repo root, `docker build -t <registry>/gamearena-pipeline:<tag> .`, then push it.
4. **Secret**: `kubectl -n <namespace> create secret generic gamearena-pipeline-db --from-literal=ANALYTICS_DB_PASSWORD='...' --from-file=ca.crt=<cluster CA>`
5. **Deploy**: edit the lines marked `CHANGE` in `deploy/pipeline.yaml`, then `kubectl apply -f deploy/pipeline.yaml`.
6. **Watch**: `kubectl -n <namespace> logs -f deploy/gamearena-pipeline`. The first round classifies all history. After that each round prints `Done. N sessions classified this round`.

## How it behaves

- **One copy only:** `replicas: 1` and `strategy: Recreate`.
- **Stopping:** on SIGTERM it stops like Ctrl+C. An unfinished batch is rolled back and the round is marked failed in `pipeline_rounds`. If the pod is killed before that, the next start marks the leftover `running` round as failed.
- **Database down:** it logs the error and tries again next round.
- **New data (bookmarks):** `processed_sessions` keeps each session's newest event time, event count and rules version. Each round compares the sessions with events in the last `ANALYTICS_LOOKBACK_HOURS`. Only sessions that are new or changed, and ready, are classified again.
- **When a session is ready:** it ended and stayed quiet for `ANALYTICS_SETTLE_MINUTES`, or it stayed quiet for `ANALYTICS_INACTIVE_HOURS`. This is measured in data time.
- **Late events with old timestamps:** `python -m pipeline run --full` (`just reconcile`) compares every session. Run it from a CronJob or by hand if late rows are expected.
- **Rule changes:** change `pipeline/rules.py` and bump `RULES_VERSION`. The next round classifies every session again.
- **Stuck queries** are cancelled after `ANALYTICS_STATEMENT_TIMEOUT_SECONDS` (10 minutes).

## Checking it

`database/check.sql` works out every result again in plain SQL from the raw telemetry. Every `*_missing`, `*_extra` and `*_wrong` must be 0. It names this laptop's source table, so replace it with `ANALYTICS_EVENTS_TABLE` before running it elsewhere. `npm run verify` recounts every dashboard number and its drill-down list.

## Questions for the cluster owner

- Which database holds `session_telemetry_events`? Can the pipeline have its own database (`gamearena_derived`)?
- The internal service name for CockroachDB (`ANALYTICS_DB_HOST`), the namespace and the image registry.
- Does `session_telemetry_events` have indexes on `recorded_at` and `session_id`? Each round reads by both.
- Is there an insert-time column on the events? It would let each round find late rows without a full compare.
