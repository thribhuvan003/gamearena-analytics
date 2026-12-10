# Troubleshooting

| Problem | Fix |
| --- | --- |
| `connection refused` on port 26257 | `docker start cockroachdb` |
| `just setup` stops at `ice_gathering_complete_at`, `first_decode_at`, `reconnect_count`, `client_logged_events` or `error_sequence` | The tables are from before a column rename. Stop the pipelines, then run `just rebuild` |
| `column ... does not exist` | The tables are from an older version. Run `just setup`, then `just run` |
| `relation ... does not exist` | Run `just setup`, and check `ANALYTICS_EVENTS_TABLE` and `ANALYTICS_CONNECTIONS_TABLE` |
| A new session is missing | It may still be open. `just status` shows how many sessions wait |
| A session waits although it is ready | Another pipeline picked it up and stopped. It is taken over after `ANALYTICS_CLAIM_TIMEOUT_MINUTES` |
| `The database asked to try again` | Normal when something else uses the tables. A transaction is tried up to 5 times |
| The dashboard shows old data | An old server may still run on port 3000. Stop it and run `just dev` again |
| 503 on every page | A sign-in setting is missing, see [authentication.md](authentication.md) |
| 403 on every page | You opened another address than `APP_BASE_URL` |
| A `missing`, `extra` or `wrong` count in `just check` is not 0 | The results may be out of date: run `just full`, then check again. If it stays, `pipeline/rules.py` and `database/check.sql` disagree |
