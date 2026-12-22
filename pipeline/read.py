# Reads the raw telemetry: finds finished sessions, then reads their events, stats and user agents.
# Called by __main__.py every round and by status.py. Never writes.
# "Now" is the database clock. Events dated in the future are ignored until that time.

from collections import namedtuple
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.rows import dict_row

from pipeline import config, rules

BEGINNING = datetime(1970, 1, 1, tzinfo=timezone.utc)

ReadySession = namedtuple(
    "ReadySession",
    "session_id last_event_at event_count end_reason stats_count last_stats_at",
)

LAST_PROCESSED_SQL = """
SELECT max(last_event_at) FROM processed_sessions WHERE processed_at IS NOT NULL
"""

# Finished sessions this pipeline can pick up, oldest first. The same rules as PICK_SQL in store.py:
# - new: no row yet,
# - not saved since its last pickup, and given back or not saved within
#   CLAIM_TIMEOUT_MINUTES (its pipeline stopped),
# - saved, and changed since: different event count, last event time, stats rows, or older rules.
# Never a session saved with newer rules than this pipeline has.
# Finished: 10 min after session_ended (late events can still arrive), or 2 h with no events.
READY_SESSIONS_SQL = f"""
WITH candidates AS (
    SELECT DISTINCT session_id
    FROM {config.EVENTS_TABLE}
    WHERE recorded_at > %(since)s
      AND recorded_at <= now()
    UNION
    -- Stats that arrived late, after the session's events (only the rows STATS_SQL reads).
    SELECT DISTINCT session_id
    FROM {config.STATS_TABLE}
    WHERE created_at > %(since)s
      AND created_at <= now()
      AND source::TEXT = 'client'
      AND connection_id IS NOT NULL
    UNION
    -- Not saved since the last pickup: found whatever the lookback.
    SELECT session_id
    FROM processed_sessions
    WHERE rules_version < %(rules_version)s
       OR picked_up_at IS NULL
       OR processed_at IS NULL
       OR processed_at < picked_up_at
),
summary AS (
    SELECT
        session_id,
        max(recorded_at) AS last_event_at,
        count(*) AS event_count,
        bool_or(event_type::TEXT = 'session_ended') AS ended
    FROM {config.EVENTS_TABLE}
    WHERE session_id IN (SELECT session_id FROM candidates)
      AND recorded_at <= now()
    GROUP BY session_id
),
-- LOOKUP JOIN: read only the candidate sessions' rows through the raw table's session_id index.
-- Without the hint the planner scanned the whole raw stats table every round.
stats AS (
    SELECT su.session_id, count(*) AS stats_count, max(st.created_at) AS last_stats_at
    FROM summary su
    INNER LOOKUP JOIN {config.STATS_TABLE} st ON st.session_id = su.session_id
    WHERE st.created_at <= now()
      AND st.source::TEXT = 'client'
      AND st.connection_id IS NOT NULL
    GROUP BY su.session_id
)
SELECT
    s.session_id,
    s.last_event_at,
    s.event_count,
    CASE WHEN s.ended THEN 'session_ended' ELSE 'inactive' END AS end_reason,
    coalesce(st.stats_count, 0) AS stats_count,
    st.last_stats_at
FROM summary s
LEFT JOIN stats st ON st.session_id = s.session_id
LEFT JOIN processed_sessions p ON p.session_id = s.session_id
WHERE (p.session_id IS NULL OR p.rules_version <= %(rules_version)s)
  -- Raw data expired: fewer raw events or stats rows than were saved. Redoing it would replace the
  -- saved rows with a truncated session, so its rows stay as they are (just status counts it).
  AND (p.processed_at IS NULL
       OR (s.event_count >= p.event_count AND coalesce(st.stats_count, 0) >= p.stats_count))
  AND CASE
        WHEN p.session_id IS NULL THEN true
        WHEN p.picked_up_at IS NULL OR p.processed_at IS NULL
            OR p.processed_at < p.picked_up_at
            THEN p.picked_up_at IS NULL OR p.picked_up_at < now() - %(claim_timeout)s
        ELSE (p.last_event_at, p.event_count, p.rules_version, p.stats_count)
            <> (s.last_event_at, s.event_count, %(rules_version)s, coalesce(st.stats_count, 0))
            OR p.last_stats_at IS DISTINCT FROM st.last_stats_at
      END
  AND (
        (s.ended AND s.last_event_at <= now() - %(settle_time)s)
        OR s.last_event_at <= now() - %(inactive_time)s
    )
ORDER BY s.last_event_at, s.session_id
"""

# All events of these sessions, oldest first, with only the fields the rules need.
EVENTS_SQL = f"""
SELECT
    id,
    session_id,
    connection_id,
    connection_role::TEXT AS role,
    source::TEXT AS source,
    level::TEXT AS level,
    coalesce(nullif(payload->>'event', ''), event_type::TEXT) AS event,
    payload->>'state' AS state,
    payload->>'stage' AS stage,
    coalesce(payload->>'code', payload->>'errorCode') AS code,
    coalesce(
        payload->>'reason',
        payload->>'errorText',
        nullif(message, coalesce(payload->>'event', event_type::TEXT))
    ) AS message,
    recorded_at
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
  AND recorded_at <= now()
ORDER BY session_id, recorded_at, id
"""

# Each client-reported stats row with a connection_id, with only the arrays the Stats page uses.
# Rows without a connection_id stay out: they are never assigned to a connection.
STATS_SQL = f"""
SELECT
    session_id,
    connection_id,
    samples->'ts' AS ts,
    samples->'fps' AS fps,
    samples->'latency' AS latency,
    samples->'jitter' AS jitter,
    samples->'bitrate' AS bitrate
FROM {config.STATS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
  AND source::TEXT = 'client'
  AND connection_id IS NOT NULL
  AND created_at <= now()
"""

# User agent and auth type of each connection. id here = connection_id in the events.
USER_AGENTS_SQL = f"""
SELECT id, user_agent, auth_type::STRING
FROM {config.CONNECTIONS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
"""

# Host session of each session (primary key lookup). id here = session_id.
HOST_SESSIONS_SQL = f"""
SELECT id, org_id, started_at, ended_at, end_reason
FROM {config.HOST_SESSIONS_TABLE}
WHERE id = ANY(%(ids)s::UUID[])
"""

# Fails unless every derived table exists with the columns setup.sql added later (just setup).
SETUP_CHECK_SQL = """
SELECT c.auth_type, p.stats_count, p.last_stats_at, x.host_end_reason
FROM client_connection_summary c, processed_sessions p, client_events, connection_stats,
     sessions x, organizations, pipeline_rounds
LIMIT 0
"""


# Return the finished sessions that need classifying, oldest first.
# Normal round: sessions with events in the 24 h before the last saved one, and sessions
# picked up but never saved (their pipeline failed or stopped).
# full=True: every session, to catch events that arrived very late.
def find_ready_sessions(conn, limit=None, full=False):
    last_processed_at = conn.execute(LAST_PROCESSED_SQL).fetchone()[0]
    if full or last_processed_at is None:
        since = BEGINNING
    else:
        since = last_processed_at - timedelta(hours=config.LOOKBACK_HOURS)

    sql = READY_SESSIONS_SQL
    parameters = {
        "since": since,
        "rules_version": rules.RULES_VERSION,
        "settle_time": timedelta(minutes=config.SETTLE_MINUTES),
        "inactive_time": timedelta(hours=config.INACTIVE_HOURS),
        "claim_timeout": timedelta(minutes=config.CLAIM_TIMEOUT_MINUTES),
    }
    if limit is not None:
        sql += " LIMIT %(limit)s"
        parameters["limit"] = limit

    return [ReadySession(*row) for row in conn.execute(sql, parameters)]


# Return {session_id: its events, oldest first}.
def read_events(conn, session_ids):
    events_by_session = {session_id: [] for session_id in session_ids}

    with conn.cursor(row_factory=dict_row) as cursor:
        for event in cursor.execute(EVENTS_SQL, {"ids": session_ids}):
            events_by_session[event["session_id"]].append(event)

    return events_by_session


# Return {(session_id, connection_id): its stats rows}.
def read_stats(conn, session_ids):
    stats_by_connection = {}

    with conn.cursor(row_factory=dict_row) as cursor:
        for row in cursor.execute(STATS_SQL, {"ids": session_ids}):
            key = (row["session_id"], row["connection_id"])
            stats_by_connection.setdefault(key, []).append(row)

    return stats_by_connection


# Return ({connection_id: user agent}, {connection_id: auth type}).
def read_user_agents(conn, session_ids):
    rows = conn.execute(USER_AGENTS_SQL, {"ids": session_ids}).fetchall()
    return {id: agent for id, agent, _ in rows}, {id: auth for id, _, auth in rows}


# Return {session_id: its host_sessions row}; a session without one is left out.
def read_host_sessions(conn, session_ids):
    with conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(HOST_SESSIONS_SQL, {"ids": session_ids}).fetchall()
    return {row["id"]: row for row in rows}


# Stop with one plain line when a table the pipeline needs is missing, instead of a SQL traceback.
def check_tables(conn):
    for setting, table in config.RAW_TABLES.items():
        try:
            conn.execute(f"SELECT 1 FROM {table} LIMIT 0")
        except (psycopg.errors.UndefinedTable, psycopg.errors.InvalidCatalogName):
            raise SystemExit(
                f"Raw table {table} not found. Set {setting} to the right table "
                "(docs/configuration.md)."
            )

    try:
        conn.execute(SETUP_CHECK_SQL)
    except (
        psycopg.errors.UndefinedTable,
        psycopg.errors.UndefinedColumn,
        psycopg.errors.InvalidCatalogName,
    ):
        raise SystemExit(
            f"Derived tables missing or out of date in {config.DB_NAME}: "
            "run `just setup` (safe to run again)."
        )
