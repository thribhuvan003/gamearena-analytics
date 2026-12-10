# Authentication

Only Google accounts listed in `AUTH_ALLOWED_EMAILS` can open the dashboard. Logins are stored in their own database, separate from the telemetry.

Without `AUTH_MODE`, `just dev` runs a local preview: no sign-in, and only this machine can open it. A production build always requires sign-in.

## Settings

Put these in `frontend/.env.local`. **Never commit that file.**

| Setting | Value |
| --- | --- |
| `AUTH_MODE=better-auth` | Turns sign-in on for `just dev` |
| `APP_BASE_URL` | The dashboard's address, for example `http://localhost:3000`. Open exactly this address. Must be HTTPS unless it is this machine |
| `BETTER_AUTH_SECRET` | At least 32 random characters, for example from `openssl rand -hex 32` |
| `AUTH_DATABASE_URL` | For example `postgresql://root@127.0.0.1:26257/gamearena_auth?sslmode=disable`. Create the database first |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | An OAuth client (Web application) from the Google Cloud Console, with the redirect URI `<APP_BASE_URL>/api/auth/callback/google` |
| `AUTH_ALLOWED_EMAILS` | Allowed emails, separated by commas |
| `BETTER_AUTH_API_KEY` | Optional. Sends sign-in activity to dash.better-auth.com |

If a required setting is missing, every page answers 503 instead of opening without a login.

## Commands

```bash
npm run auth:migrate   # create the login tables (safe to run again)
npm run test:auth      # test the sign-in rules
```
