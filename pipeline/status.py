# just status: outcomes, sessions waiting and recent rounds. just check: database/check.sql.
# Both only read.

from datetime import timedelta
from pathlib import Path

from psycopg.rows import tuple_row

from pipeline import config, read, rules

# Raw stats rows per run of database/check_stats.sql: one run never holds more readings than this.
CHECK_STATS_ROWS = 3000

OUTCOMES_SQL = """
SELECT outcome, count(*)
FROM client_connection_summary
GROUP BY outcome
ORDER BY count(*) DESC
"""

# Errors no rule names yet (still counted as errors).
UNCATEGORIZED_SQL = """
SELECT count(*), count(DISTINCT signature)
FROM client_events
WHERE kind = 'error' AND category = 'uncategorized'
"""

PROCESSED_SQL = """
SELECT count(*), count(*) FILTER (WHERE rules_version <> %(rules_version)s)
FROM processed_sessions
WHERE processed_at IS NOT NULL
"""

# Picked up and not saved yet, and not past CLAIM_TIMEOUT_MINUTES.
PICKED_UP_SQL = """
SELECT count(*)
FROM processed_sessions
WHERE (processed_at IS NULL OR processed_at < picked_up_at)
  AND picked_up_at >= now() - %(claim_timeout)s
"""

# Sessions that are new or have new events since saved, finished or not.
NEW_OR_CHANGED_SQL = f"""
WITH raw_sessions AS (
    SELECT
        session_id,
        count(*) AS event_count,
        max(recorded_at) AS last_event_at
    FROM {config.EVENTS_TABLE}
    WHERE recorded_at <= now()
    GROUP BY session_id
)
SELECT r.session_id
FROM raw_sessions r
LEFT JOIN processed_sessions p
    ON p.session_id = r.session_id AND p.processed_at IS NOT NULL
WHERE p.session_id IS NULL
   OR (r.event_count >= p.event_count
       AND (r.event_count <> p.event_count OR r.last_event_at <> p.last_event_at))
"""

# Saved sessions the pipeline skips because their raw data expired: fewer raw events or stats rows
# than were saved (also when none are left). Their saved rows are kept as they are.
EXPIRED_SQL = f"""
WITH events AS (
    SELECT session_id, count(*) AS n
    FROM {config.EVENTS_TABLE}
    WHERE recorded_at <= now()
    GROUP BY session_id
),
stats AS (
    SELECT session_id, count(*) AS n
    FROM {config.STATS_TABLE}
    WHERE created_at <= now() AND source::TEXT = 'client' AND connection_id IS NOT NULL
    GROUP BY session_id
)
SELECT count(*)
FROM processed_sessions p
LEFT JOIN events e ON e.session_id = p.session_id
LEFT JOIN stats s ON s.session_id = p.session_id
WHERE p.processed_at IS NOT NULL
  AND (coalesce(e.n, 0) < p.event_count OR coalesce(s.n, 0) < p.stats_count)
"""

# The last 5 rounds that processed something or did not succeed.
LAST_ROUNDS_SQL = """
SELECT started_at, status, sessions, finished_at - started_at AS took, error
FROM pipeline_rounds
WHERE sessions > 0 OR status <> 'ok'
ORDER BY started_at DESC
LIMIT 5
"""


# Print the status.
def show_status(conn):
    print("Client connections by outcome:")
    for outcome, connections in conn.execute(OUTCOMES_SQL).fetchall():
        print(f"  {outcome:<32} {connections:,}")

    events, signatures = conn.execute(UNCATEGORIZED_SQL).fetchone()
    print(
        f"Errors no specific rule names yet: {events:,} "
        f"({signatures:,} different signatures)"
    )

    parameters = {"rules_version": rules.RULES_VERSION}
    processed, old_rules = conn.execute(PROCESSED_SQL, parameters).fetchone()
    print(f"Sessions processed: {processed:,} ({old_rules:,} with older rules)")

    timeout = {"claim_timeout": timedelta(minutes=config.CLAIM_TIMEOUT_MINUTES)}
    picked_up = conn.execute(PICKED_UP_SQL, timeout).fetchone()[0]
    print(f"Sessions a pipeline is working on now: {picked_up:,}")

    ready_sessions = read.find_ready_sessions(conn, full=True)
    ready = {session.session_id for session in ready_sessions}
    new_or_changed = {row[0] for row in conn.execute(NEW_OR_CHANGED_SQL)}
    print(f"Sessions ready to classify: {len(ready):,}")
    print(f"Sessions still open or just ended: {len(new_or_changed - ready):,}")
    expired = conn.execute(EXPIRED_SQL).fetchone()[0]
    print(
        f"Sessions skipped: raw data expired: {expired:,} (their saved rows are kept)"
    )

    print("Last rounds:")
    rounds = conn.execute(LAST_ROUNDS_SQL).fetchall()
    for started_at, status, sessions, took, error in rounds:
        line = f"  {started_at:%Y-%m-%d %H:%M}  "
        if status == "running":
            # No finish recorded: still running, or killed / lost its connection.
            line += (
                f"not finished (still running, or stopped)  {sessions:,} sessions saved"
            )
        else:
            line += f"{status:<7} {sessions:,} sessions in {took.total_seconds():.1f} s"
        if error:
            line += f"  ({error})"
        print(line)


# Run database/check.sql on the tables in the settings and print every number.
# Stops with exit code 1 when a *_missing, *_extra or *_wrong number is not 0.
def run_check(conn):
    sql = Path("database/check.sql").read_text(encoding="utf-8")
    sql = (
        sql.replace(
            "gamearena_analytics.public.session_telemetry_events", config.EVENTS_TABLE
        )
        .replace(
            "gamearena_source.public.session_client_connections",
            config.CONNECTIONS_TABLE,
        )
        .replace(
            "gamearena_analytics.public.session_telemetry_stats", config.STATS_TABLE
        )
        .replace("gamearena_source.public.host_sessions", config.HOST_SESSIONS_TABLE)
        .replace("gamearena_source.public.third_party_organization", config.ORGS_TABLE)
    )

    failed = []
    cursor = conn.execute(sql)
    while True:
        names = [column.name for column in cursor.description or []]
        for row in cursor.fetchall():
            print("  ".join(f"{name}={value}" for name, value in zip(names, row)))
            failed += [
                name
                for name, value in zip(names, row)
                if name.endswith(("_missing", "_extra", "_wrong")) and value != 0
            ]
        if names:
            print()
        if not cursor.nextset():
            break

    numbers = check_stats(conn, config.STATS_TABLE)
    print("  ".join(f"{name}={value}" for name, value in numbers.items()))
    failed += [
        name
        for name, value in numbers.items()
        if name.endswith(("_missing", "_extra", "_wrong")) and value != 0
    ]

    if failed:
        raise SystemExit(f"Check failed: {', '.join(failed)}")
    print("Check passed: every missing, extra and wrong number is 0")


# Run database/check_stats.sql for every saved session and add up its numbers. Sessions go in batches of about
# CHECK_STATS_ROWS raw stats rows (processed_sessions.stats_count), so no run holds more readings than that.
def check_stats(conn, stats_table):
    sql = Path("database/check_stats.sql").read_text(encoding="utf-8")
    sql = sql.replace("gamearena_analytics.public.session_telemetry_stats", stats_table)
    with conn.cursor(row_factory=tuple_row) as cursor:
        sessions = cursor.execute(
            "SELECT session_id, stats_count FROM processed_sessions"
            " WHERE processed_at IS NOT NULL ORDER BY session_id"
        ).fetchall()
        batches, batch, rows = [], [], 0
        for session_id, stats_count in sessions:
            if batch and rows + stats_count > CHECK_STATS_ROWS:
                batches.append(batch)
                batch, rows = [], 0
            batch.append(session_id)
            rows += stats_count
        batches.append(batch)

        totals = {}
        for ids in batches:
            cursor.execute(sql, {"ids": ids})
            names = [column.name for column in cursor.description]
            for name, value in zip(names, cursor.fetchone()):
                totals[name] = totals.get(name, 0) + value
    return totals
