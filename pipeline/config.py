# Settings from ANALYTICS_* environment variables, checked on import.
# Defaults are for the local Docker database. Full list: docs/configuration.md.

import os
import re
from pathlib import Path

# The derived database, where results are saved.
DB_HOST = os.environ.get("ANALYTICS_DB_HOST", "127.0.0.1")
DB_PORT = int(os.environ.get("ANALYTICS_DB_PORT", "26257"))
DB_NAME = os.environ.get("ANALYTICS_DB_NAME", "gamearena_derived")
DB_USER = os.environ.get("ANALYTICS_DB_USER", "root")

# Connection security.
DB_PASSWORD = os.environ.get("ANALYTICS_DB_PASSWORD")
DB_SSLMODE = os.environ.get("ANALYTICS_DB_SSLMODE", "disable")
DB_SSLROOTCERT = os.environ.get("ANALYTICS_DB_SSLROOTCERT", "")

# Cancel a query after this many seconds (0 = never), so a stuck round fails.
STATEMENT_TIMEOUT_SECONDS = int(
    os.environ.get("ANALYTICS_STATEMENT_TIMEOUT_SECONDS", "600")
)

# Raw events table (read only).
EVENTS_TABLE = os.environ.get(
    "ANALYTICS_EVENTS_TABLE",
    "gamearena_analytics.public.session_telemetry_events",
)

# Raw connections table, with each connection's user agent (read only).
CONNECTIONS_TABLE = os.environ.get(
    "ANALYTICS_CONNECTIONS_TABLE",
    "gamearena_source.public.session_client_connections",
)

# Sessions per transaction, and seconds between rounds in just live.
BATCH_SIZE = int(os.environ.get("ANALYTICS_BATCH_SIZE", "200"))
WAIT_SECONDS = int(os.environ.get("ANALYTICS_WAIT_SECONDS", "300"))

# A session counts as finished SETTLE_MINUTES after session_ended,
# or after INACTIVE_HOURS with no events.
SETTLE_MINUTES = int(os.environ.get("ANALYTICS_SETTLE_MINUTES", "10"))
INACTIVE_HOURS = int(os.environ.get("ANALYTICS_INACTIVE_HOURS", "2"))

# A normal round looks back LOOKBACK_HOURS from the last saved session. just live also
# checks every session every FULL_CHECK_HOURS, to catch very late events.
# ANALYTICS_RECONCILE_HOURS is the old name and still works.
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


# Stop with a clear message if a setting is invalid or unsafe.
def validate_config():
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


# Stop unless the settings point at the local Docker database.
# check_source=True: also check that check.sql uses the same raw tables.
def check_local_docker(check_source=False):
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
