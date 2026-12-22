# Deployment

## Database

- Connect with `ANALYTICS_DB_SSLMODE=verify-full` and the root certificate in `ANALYTICS_DB_SSLROOTCERT`.
- `just setup` works only with the local container. On a server, create the derived database and run `database/setup.sql` in it with your own SQL client.
- Never `just rebuild` or drop the derived tables on a server with history: the raw telemetry is kept for a limited time (about
  60 days, to be confirmed), so a session whose raw data expired can never be processed again.

### Upgrading a database with history (RULES_VERSION 15, table `client_outcomes`)

1. Check that it is that version: `SHOW CREATE TABLE client_outcomes` has `video_at`, `ice_gathered_at` and `reconnects`, and
   `SHOW CREATE TABLE processed_sessions` has `closed_by` and no `processed_at`. If not, stop: the upgrade is for that schema only.
2. Stop every pipeline.
3. Back up the derived database, for example `BACKUP DATABASE gamearena_derived INTO '<your backup location>';`. To go back:
   `DROP DATABASE gamearena_derived CASCADE; RESTORE DATABASE gamearena_derived FROM LATEST IN '<your backup location>';`, then
   run the previous version of the pipeline.
4. Run `database/upgrade_from_v15.sql`, then `database/setup.sql`. The upgrade renames, adds and keeps every row; it is one transaction,
   and run again it changes nothing. `setup.sql` refuses to run while `client_outcomes` exists.
5. Start the pipeline. Every session still complete in the raw telemetry is processed again with the new rules over a few rounds.
   A session with fewer raw events or stats rows than were saved (its oldest expired) keeps its saved rows; `just status` counts
   them as "skipped: raw data expired".

- Give the pipeline a user that can only read the raw telemetry:

```sql
GRANT SELECT ON TABLE gamearena_analytics.public.session_telemetry_events,
    gamearena_analytics.public.session_telemetry_stats,
    gamearena_source.public.session_client_connections,
    gamearena_source.public.host_sessions,
    gamearena_source.public.third_party_organization TO your_pipeline_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE gamearena_derived.public.* TO your_pipeline_user;
```

`just test-db` checks that these grants are enough.

## Pipeline

Run `python -m pipeline run` (what `just live` runs) as one long-running process. It does a full check at startup and every 24 hours. Stopping the process or its container ends it like Ctrl+C: saved batches stay, the unfinished batch is not saved.

If you schedule `python -m pipeline run --once` instead, also schedule `python -m pipeline run --full` once a day.

You can run more than one pipeline. Each picks up its own sessions. Stop all of them before `just reset` or `just rebuild` (local only).

## Dashboard

Configure sign-in first ([authentication.md](authentication.md)), then:

```bash
npm run build   # production build
npm start       # start it on 127.0.0.1:3000
```

`npm start` listens on this machine only (`-H 127.0.0.1`), so put an HTTPS reverse proxy in front of it. `APP_BASE_URL` must be the exact HTTPS address users open; other host names get 403.
