# Settings from ANALYTICS_* environment variables, checked on import.
# Defaults are for the local Docker database. Full list: docs/configuration.md.

import os
import re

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

# Raw stats table: rows of readings (arrays paired by position with ts) (read only).
STATS_TABLE = os.environ.get(
    "ANALYTICS_STATS_TABLE",
    "gamearena_analytics.public.session_telemetry_stats",
)

# Raw connections table, with each connection's user agent (read only).
CONNECTIONS_TABLE = os.environ.get(
    "ANALYTICS_CONNECTIONS_TABLE",
    "gamearena_source.public.session_client_connections",
)

# Raw host sessions (id = the telemetry session_id: its organization, start and end) and
# organizations (read only).
HOST_SESSIONS_TABLE = os.environ.get(
    "ANALYTICS_HOST_SESSIONS_TABLE",
    "gamearena_source.public.host_sessions",
)
ORGS_TABLE = os.environ.get(
    "ANALYTICS_ORGS_TABLE",
    "gamearena_source.public.third_party_organization",
)

# Names of our own organizations; /clients hides them unless asked.
INTERNAL_ORGS = [
    name.strip()
    for name in os.environ.get(
        "ANALYTICS_INTERNAL_ORGS", "Gamearena,Gamearena Dev"
    ).split(",")
    if name.strip()
]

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

# A claim older than this is from a pipeline that stopped, and another one takes the
# sessions over. Must be longer than one batch takes.
CLAIM_TIMEOUT_MINUTES = int(os.environ.get("ANALYTICS_CLAIM_TIMEOUT_MINUTES", "30"))

# Databases that must never hold the derived tables.
PROTECTED_DATABASES = {
    "gamearena_analytics",
    "gamearena_source",
    "defaultdb",
    "system",
    "postgres",
    EVENTS_TABLE.split(".")[0].lower(),
    STATS_TABLE.split(".")[0].lower(),
    CONNECTIONS_TABLE.split(".")[0].lower(),
    HOST_SESSIONS_TABLE.split(".")[0].lower(),
    ORGS_TABLE.split(".")[0].lower(),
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
    if CLAIM_TIMEOUT_MINUTES < 1:
        raise SystemExit("ANALYTICS_CLAIM_TIMEOUT_MINUTES must be 1 or more")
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
        ("ANALYTICS_STATS_TABLE", STATS_TABLE),
        ("ANALYTICS_CONNECTIONS_TABLE", CONNECTIONS_TABLE),
        ("ANALYTICS_HOST_SESSIONS_TABLE", HOST_SESSIONS_TABLE),
        ("ANALYTICS_ORGS_TABLE", ORGS_TABLE),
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
def check_local_docker():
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


validate_config()
