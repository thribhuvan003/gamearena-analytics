"""Pipeline settings from ANALYTICS_* environment variables, checked at import.

Imported by every pipeline module; check_local_docker() is called by the justfile.
Defaults are for the local container (docs/configuration.md, docs/deployment.md).
"""

import os
import re
from pathlib import Path

# The derived database, where the pipeline saves its results (database/setup.sql).
DB_HOST = os.environ.get("ANALYTICS_DB_HOST", "127.0.0.1")
DB_PORT = int(os.environ.get("ANALYTICS_DB_PORT", "26257"))
DB_NAME = os.environ.get("ANALYTICS_DB_NAME", "gamearena_derived")
DB_USER = os.environ.get("ANALYTICS_DB_USER", "root")

# Security of the connection.
DB_PASSWORD = os.environ.get("ANALYTICS_DB_PASSWORD")
DB_SSLMODE = os.environ.get("ANALYTICS_DB_SSLMODE", "disable")
DB_SSLROOTCERT = os.environ.get("ANALYTICS_DB_SSLROOTCERT", "")

# A longer query is cancelled, so a stuck one fails the round instead of hanging it.
# 0 = no limit.
STATEMENT_TIMEOUT_SECONDS = int(
    os.environ.get("ANALYTICS_STATEMENT_TIMEOUT_SECONDS", "600")
)

# The raw telemetry, as database.schema.table. Only read.
EVENTS_TABLE = os.environ.get(
    "ANALYTICS_EVENTS_TABLE",
    "gamearena_analytics.public.session_telemetry_events",
)

# The user agent of each client connection. Its id is the connection ID. Only read.
CONNECTIONS_TABLE = os.environ.get(
    "ANALYTICS_CONNECTIONS_TABLE",
    "gamearena_source.public.session_client_connections",
)

# Sessions per transaction, and seconds between two rounds of just live. The wait
# decides how soon a session is classified after it becomes ready.
BATCH_SIZE = int(os.environ.get("ANALYTICS_BATCH_SIZE", "200"))
WAIT_SECONDS = int(os.environ.get("ANALYTICS_WAIT_SECONDS", "300"))

# A session is ready when it ended and was quiet for SETTLE_MINUTES, or when it was
# quiet for INACTIVE_HOURS without a session_ended.
SETTLE_MINUTES = int(os.environ.get("ANALYTICS_SETTLE_MINUTES", "10"))
INACTIVE_HOURS = int(os.environ.get("ANALYTICS_INACTIVE_HOURS", "2"))

# A normal round looks at sessions with events up to LOOKBACK_HOURS before the newest
# processed session. just live also does a full check of every session at startup and
# every FULL_CHECK_HOURS, so an event that arrives later than that is found too.
# ANALYTICS_RECONCILE_HOURS is the old name of the setting and still works.
LOOKBACK_HOURS = int(os.environ.get("ANALYTICS_LOOKBACK_HOURS", "24"))
FULL_CHECK_HOURS = int(
    os.environ.get(
        "ANALYTICS_FULL_CHECK_HOURS",
        os.environ.get("ANALYTICS_RECONCILE_HOURS", "24"),
    )
)

# Databases that must never hold the derived tables.
PROTECTED_DATABASES = {
    "gamearena_analytics",
    "gamearena_source",
    "defaultdb",
    "system",
    "postgres",
    EVENTS_TABLE.split(".")[0].lower(),
    CONNECTIONS_TABLE.split(".")[0].lower(),
}


def validate_config():
    """Stop with a clear message when a setting cannot work or is not safe."""
    if BATCH_SIZE < 1:
        raise SystemExit("ANALYTICS_BATCH_SIZE must be 1 or more")
    if WAIT_SECONDS < 1:
        raise SystemExit("ANALYTICS_WAIT_SECONDS must be 1 or more")
    if FULL_CHECK_HOURS < 1:
        raise SystemExit("ANALYTICS_FULL_CHECK_HOURS must be 1 or more")
    if STATEMENT_TIMEOUT_SECONDS < 0:
        raise SystemExit("ANALYTICS_STATEMENT_TIMEOUT_SECONDS must be 0 or more")
    if SETTLE_MINUTES < 0:
        raise SystemExit("ANALYTICS_SETTLE_MINUTES must be 0 or more")
    if INACTIVE_HOURS < 1:
        raise SystemExit("ANALYTICS_INACTIVE_HOURS must be 1 or more")
    if LOOKBACK_HOURS <= INACTIVE_HOURS:
        raise SystemExit(
            "ANALYTICS_LOOKBACK_HOURS must be more than ANALYTICS_INACTIVE_HOURS"
        )

    # These names are put into SQL, so only plain names are allowed.
    table_name = r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}"
    for setting, table in (
        ("ANALYTICS_EVENTS_TABLE", EVENTS_TABLE),
        ("ANALYTICS_CONNECTIONS_TABLE", CONNECTIONS_TABLE),
    ):
        if not re.fullmatch(table_name, table):
            raise SystemExit(
                f"{setting} must be database.schema.table with letters, digits "
                f"and _ only, got {table!r}"
            )

    if not re.fullmatch(r"[a-z_][a-z0-9_]*", DB_NAME):
        raise SystemExit("ANALYTICS_DB_NAME must be a lowercase SQL identifier")
    if DB_NAME in PROTECTED_DATABASES:
        raise SystemExit(
            f"ANALYTICS_DB_NAME must be a separate derived database, got {DB_NAME!r}"
        )


def check_local_docker(check_source=False):
    """Stop a command for the local container when the settings point elsewhere.

    check_source = also make sure that database/check.sql reads the same raw tables.
    """
    is_local = (
        DB_HOST in ("127.0.0.1", "localhost")
        and DB_PORT == 26257
        and DB_USER == "root"
        and DB_SSLMODE == "disable"
    )
    if not is_local:
        raise SystemExit(
            "This command only works with the local cockroachdb container. "
            "Run the SQL file with your own SQL client instead."
        )

    if check_source:
        check_sql = Path("database/check.sql").read_text(encoding="utf-8")
        if EVENTS_TABLE not in check_sql or CONNECTIONS_TABLE not in check_sql:
            raise SystemExit(
                "database/check.sql reads other source tables than your settings. "
                "Change the table names there first."
            )


validate_config()
