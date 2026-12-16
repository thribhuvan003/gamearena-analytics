# Deployment

## Database

- Connect with `ANALYTICS_DB_SSLMODE=verify-full` and the root certificate in `ANALYTICS_DB_SSLROOTCERT`.
- `just setup` works only with the local container. On a server, create the derived database and run `database/setup.sql` in it with your own SQL client.
- Give the pipeline a user that can only read the raw telemetry:

```sql
GRANT SELECT ON TABLE gamearena_analytics.public.session_telemetry_events,
    gamearena_analytics.public.session_telemetry_stats,
    gamearena_source.public.session_client_connections TO your_pipeline_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE gamearena_derived.public.* TO your_pipeline_user;
```

`just test-db` checks that these grants are enough.

## Pipeline

Run `python -m pipeline run` (what `just live` runs) as one long-running process. It does a full check at startup and every 24 hours. Stopping the process or its container ends it like Ctrl+C: saved batches stay, the unfinished batch is not saved.

If you schedule `python -m pipeline run --once` instead, also schedule `python -m pipeline run --full` once a day.

You can run more than one pipeline. Each picks up its own sessions. Stop all of them before `just reset` or `just rebuild`.

## Dashboard

Configure sign-in first ([authentication.md](authentication.md)), then:

```bash
npm run build   # production build
npm start       # start it on 127.0.0.1:3000
```

`npm start` listens on this machine only (`-H 127.0.0.1`), so put an HTTPS reverse proxy in front of it. `APP_BASE_URL` must be the exact HTTPS address users open; other host names get 403.
