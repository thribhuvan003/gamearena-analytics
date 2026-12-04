# config.py: every pipeline setting in one place, read from ANALYTICS_* environment variables, with local defaults. Used by every other pipeline module.
# Every name starts with ANALYTICS_, so the old gamearena-pipeline's DB_NAME, EVENTS_TABLE, BATCH_SIZE... never change this project.

import os
import re

# The database the pipeline writes to (its derived tables, database/setup.sql).
DB_HOST = os.environ.get("ANALYTICS_DB_HOST", "127.0.0.1")
DB_PORT = int(os.environ.get("ANALYTICS_DB_PORT", "26257"))
DB_NAME = os.environ.get("ANALYTICS_DB_NAME", "gamearena_derived")
DB_USER = os.environ.get("ANALYTICS_DB_USER", "root")
DB_PASSWORD = os.environ.get("ANALYTICS_DB_PASSWORD")
DB_SSLMODE = os.environ.get("ANALYTICS_DB_SSLMODE", "disable")
DB_SSLROOTCERT = os.environ.get("ANALYTICS_DB_SSLROOTCERT", "")
# A query running longer than this is cancelled, so a stuck query fails the round instead of hanging it; 0 = no limit.
STATEMENT_TIMEOUT_SECONDS = int(os.environ.get("ANALYTICS_STATEMENT_TIMEOUT_SECONDS", "600"))

# The raw telemetry the pipeline reads (only reads), as database.schema.table. A new source = a new value here.
EVENTS_TABLE = os.environ.get("ANALYTICS_EVENTS_TABLE", "gamearena_analytics.public.session_telemetry_events")

# Each client connection's user agent (only read): id = the connection ID, user_agent = the browser's string. database.schema.table.
CONNECTIONS_TABLE = os.environ.get("ANALYTICS_CONNECTIONS_TABLE", "gamearena_source.public.session_client_connections")

# Sessions per batch; seconds between rounds.
BATCH_SIZE = int(os.environ.get("ANALYTICS_BATCH_SIZE", "200"))
WAIT_SECONDS = int(os.environ.get("ANALYTICS_WAIT_SECONDS", "30"))
# When a session is ready to classify, in data time (the newest recorded event): ended and quiet for SETTLE_MINUTES,
# or quiet for INACTIVE_HOURS without ever sending session_ended. LOOKBACK_HOURS bounds how far back each round looks.
SETTLE_MINUTES = int(os.environ.get("ANALYTICS_SETTLE_MINUTES", "10"))
INACTIVE_HOURS = int(os.environ.get("ANALYTICS_INACTIVE_HOURS", "2"))
LOOKBACK_HOURS = int(os.environ.get("ANALYTICS_LOOKBACK_HOURS", "24"))

if BATCH_SIZE < 1 or WAIT_SECONDS < 1 or STATEMENT_TIMEOUT_SECONDS < 0:
    raise SystemExit("ANALYTICS_BATCH_SIZE and ANALYTICS_WAIT_SECONDS must be 1 or more; ANALYTICS_STATEMENT_TIMEOUT_SECONDS 0 or more")
if SETTLE_MINUTES < 0 or INACTIVE_HOURS < 1 or LOOKBACK_HOURS <= INACTIVE_HOURS:
    raise SystemExit("ANALYTICS_SETTLE_MINUTES must be 0 or more, ANALYTICS_INACTIVE_HOURS 1 or more, ANALYTICS_LOOKBACK_HOURS more than ANALYTICS_INACTIVE_HOURS")
for setting, table in (("ANALYTICS_EVENTS_TABLE", EVENTS_TABLE), ("ANALYTICS_CONNECTIONS_TABLE", CONNECTIONS_TABLE)):
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}", table):   # the name goes into SQL, so plain identifiers only
        raise SystemExit(f"{setting} must be database.schema.table with letters, digits and _ only, got {table!r}")
if not re.fullmatch(r"[a-z_][a-z0-9_]*", DB_NAME):
    raise SystemExit("ANALYTICS_DB_NAME must be a lowercase SQL identifier")
if DB_NAME in {EVENTS_TABLE.split(".")[0].lower(), CONNECTIONS_TABLE.split(".")[0].lower(), "gamearena_analytics", "gamearena_source", "defaultdb", "system", "postgres"}:
    raise SystemExit(f"ANALYTICS_DB_NAME must be a separate derived database, got {DB_NAME!r}")


def check_local_docker(check_source=False):                   # Refuses to run Docker SQL recipes against a different configured cluster. Called by just setup/check
    if DB_HOST not in ("127.0.0.1", "localhost") or DB_PORT != 26257 or DB_USER != "root" or DB_SSLMODE != "disable":
        raise SystemExit("Docker SQL recipes target the default local cluster; use the SQL client for your configured cluster.")
    if check_source:
        from pathlib import Path
        check_sql = Path("database/check.sql").read_text()
        if EVENTS_TABLE not in check_sql or CONNECTIONS_TABLE not in check_sql:
            raise SystemExit("Update the source tables in database/check.sql before running the check.")
