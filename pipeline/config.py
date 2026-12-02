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

# Sessions per batch; seconds between rounds; how far back each round looks again for late-stored events; full rebuild interval (0 = never).
BATCH_SIZE = int(os.environ.get("ANALYTICS_BATCH_SIZE", "200"))
WAIT_SECONDS = int(os.environ.get("ANALYTICS_WAIT_SECONDS", "30"))
LATE_EVENTS_MINUTES = int(os.environ.get("ANALYTICS_LATE_EVENTS_MINUTES", "60"))
REBUILD_HOURS = float(os.environ.get("ANALYTICS_REBUILD_HOURS", "24"))

if BATCH_SIZE < 1 or WAIT_SECONDS < 1 or LATE_EVENTS_MINUTES < 0 or REBUILD_HOURS < 0 or STATEMENT_TIMEOUT_SECONDS < 0:
    raise SystemExit("ANALYTICS_BATCH_SIZE and ANALYTICS_WAIT_SECONDS must be 1 or more; the other numbers 0 or more")
if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}", EVENTS_TABLE):   # the name goes into SQL, so plain identifiers only
    raise SystemExit(f"ANALYTICS_EVENTS_TABLE must be database.schema.table with letters, digits and _ only, got {EVENTS_TABLE!r}")
if not re.fullmatch(r"[a-z_][a-z0-9_]*", DB_NAME):
    raise SystemExit("ANALYTICS_DB_NAME must be a lowercase SQL identifier")
if DB_NAME in {EVENTS_TABLE.split(".")[0].lower(), "gamearena_analytics", "gamearena_source", "defaultdb", "system", "postgres"}:
    raise SystemExit(f"ANALYTICS_DB_NAME must be a separate derived database, got {DB_NAME!r}")


def check_local_docker(check_source=False):                   # Refuses to run Docker SQL recipes against a different configured cluster. Called by just setup/check
    if DB_HOST not in ("127.0.0.1", "localhost") or DB_PORT != 26257 or DB_USER != "root" or DB_SSLMODE != "disable":
        raise SystemExit("Docker SQL recipes target the default local cluster; use the SQL client for your configured cluster.")
    if check_source:
        from pathlib import Path
        if EVENTS_TABLE not in Path("database/check.sql").read_text():
            raise SystemExit("Update the source table in database/check.sql before running the check.")
