# config.py: every pipeline setting in one place, read from the environment, with local defaults. Used by every other pipeline module.

import os
import re

# The database the pipeline writes to (its derived tables, database/setup.sql).
DB_HOST = os.environ.get("DB_HOST", "127.0.0.1")
DB_PORT = int(os.environ.get("DB_PORT", "26257"))
DB_NAME = os.environ.get("DB_NAME", "gamearena_derived")
DB_USER = os.environ.get("DB_USER", "root")
DB_PASSWORD = os.environ.get("DB_PASSWORD")
DB_SSLMODE = os.environ.get("DB_SSLMODE", "disable")
DB_SSLROOTCERT = os.environ.get("DB_SSLROOTCERT", "")
# A query running longer than this is cancelled, so a stuck query fails the round instead of hanging it; 0 = no limit.
STATEMENT_TIMEOUT_SECONDS = int(os.environ.get("STATEMENT_TIMEOUT_SECONDS", "600"))

# The raw telemetry the pipeline reads (only reads), as [database.][schema.]table. A new source = a new value here.
EVENTS_TABLE = os.environ.get("EVENTS_TABLE", "gamearena_analytics.public.session_telemetry_events")

# Sessions per batch; seconds between rounds; how far back each round looks again for late-stored events; full rebuild interval (0 = never).
BATCH_SIZE = int(os.environ.get("BATCH_SIZE", "200"))
WAIT_SECONDS = int(os.environ.get("WAIT_SECONDS", "30"))
LATE_EVENTS_MINUTES = int(os.environ.get("LATE_EVENTS_MINUTES", "60"))
REBUILD_HOURS = float(os.environ.get("REBUILD_HOURS", "24"))

if BATCH_SIZE < 1 or WAIT_SECONDS < 1 or LATE_EVENTS_MINUTES < 0 or REBUILD_HOURS < 0 or STATEMENT_TIMEOUT_SECONDS < 0:
    raise SystemExit("BATCH_SIZE and WAIT_SECONDS must be 1 or more; LATE_EVENTS_MINUTES, REBUILD_HOURS and STATEMENT_TIMEOUT_SECONDS 0 or more")
if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,2}", EVENTS_TABLE):   # the name goes into SQL, so plain identifiers only
    raise SystemExit(f"EVENTS_TABLE must be [database.][schema.]table with letters, digits and _ only, got {EVENTS_TABLE!r}")
