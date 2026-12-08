"""Finds the sessions that are ready to classify and reads their events. Only reads, never changes the raw telemetry.

"Now" is the database's clock, so the last sessions are classified too when no new telemetry arrives.
An event with a later date (a wrong clock) is left out until that time. It cannot keep a session open or become its end.
"""

from collections import namedtuple
from datetime import datetime, timedelta, timezone

from pipeline import config, rules

BEGINNING = datetime(1970, 1, 1, tzinfo=timezone.utc)

ReadySession = namedtuple("ReadySession", "session_id last_event_at event_count closed_by")

NEWEST_PROCESSED_SQL = "SELECT max(last_event_at) FROM processed_sessions"

# Sessions that are ready, and new or changed. Oldest first.
#   candidates: sessions with events after %(since)s, and sessions classified with other rules
#   changed:    another event count, newest event or rules version than when the session was saved
#   ready:      ended and quiet for SETTLE_MINUTES, or quiet for INACTIVE_HOURS without a session_ended
# The count and the newest event are saved as they are here. An event that arrives after this query makes them differ,
# so the next round classifies the session again.
READY_SESSIONS_SQL = f"""
WITH candidates AS (
    SELECT DISTINCT session_id FROM {config.EVENTS_TABLE} WHERE recorded_at > %(since)s AND recorded_at <= now()
    UNION
    SELECT session_id FROM processed_sessions WHERE rules_version <> %(rules_version)s
),
summary AS (
    SELECT session_id,
           max(recorded_at) AS last_event_at,
           count(*) AS event_count,
           bool_or(event_type::TEXT = 'session_ended') AS ended
    FROM {config.EVENTS_TABLE}
    WHERE session_id IN (SELECT session_id FROM candidates) AND recorded_at <= now()
    GROUP BY session_id
)
SELECT s.session_id,
       s.last_event_at,
       s.event_count,
       CASE WHEN s.ended THEN 'session_ended' ELSE 'inactive' END AS closed_by
FROM summary s
LEFT JOIN processed_sessions p ON p.session_id = s.session_id
WHERE (p.session_id IS NULL OR s.event_count <> p.event_count OR s.last_event_at <> p.last_event_at OR p.rules_version <> %(rules_version)s)
  AND ((s.ended AND s.last_event_at <= now() - %(settle_time)s) OR s.last_event_at <= now() - %(inactive_time)s)
ORDER BY s.last_event_at, s.session_id
"""

# Every event of these sessions in time order, with only the fields that the rules use.
EVENTS_SQL = f"""
SELECT id,
       session_id,
       connection_id,
       connection_role::TEXT,
       source::TEXT,
       level::TEXT,
       coalesce(nullif(payload->>'event', ''), event_type::TEXT) AS event,
       payload->>'state' AS state,
       payload->>'stage' AS stage,
       coalesce(payload->>'code', payload->>'errorCode') AS code,
       coalesce(payload->>'reason', payload->>'errorText',
                nullif(message, coalesce(payload->>'event', event_type::TEXT))) AS text,
       recorded_at
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[]) AND recorded_at <= now()
ORDER BY session_id, recorded_at, id
"""

EVENT_FIELDS = ("id", "session_id", "connection_id", "role", "source", "level", "event", "state", "stage", "code", "text", "at")

# The id in this table is the connection_id in the telemetry.
USER_AGENTS_SQL = f"""
SELECT id, user_agent
FROM {config.CONNECTIONS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
"""


def find_ready_sessions(conn, limit=None, full=False):
    """Return the ReadySessions, oldest first. full = look at every session, not only at the recent ones."""
    newest_processed = conn.execute(NEWEST_PROCESSED_SQL).fetchone()[0]
    if full or newest_processed is None:
        since = BEGINNING
    else:
        since = newest_processed - timedelta(hours=config.LOOKBACK_HOURS)
    parameters = {
        "since": since,
        "rules_version": rules.RULES_VERSION,
        "settle_time": timedelta(minutes=config.SETTLE_MINUTES),
        "inactive_time": timedelta(hours=config.INACTIVE_HOURS),
    }
    sql = READY_SESSIONS_SQL
    if limit is not None:
        sql += " LIMIT %(limit)s"
        parameters["limit"] = limit
    return [ReadySession(*row) for row in conn.execute(sql, parameters)]


def read_events(conn, session_ids):
    """Return {session_id: its events in time order}."""
    events_by_session = {session_id: [] for session_id in session_ids}
    for row in conn.execute(EVENTS_SQL, {"ids": session_ids}):
        event = dict(zip(EVENT_FIELDS, row))
        events_by_session[event["session_id"]].append(event)
    return events_by_session


def read_user_agents(conn, session_ids):
    """Return {connection_id: user agent} for the client connections of these sessions."""
    return dict(conn.execute(USER_AGENTS_SQL, {"ids": session_ids}).fetchall())
