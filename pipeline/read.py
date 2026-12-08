# read.py: picks the sessions that are ready to classify and reads their events. It only reads the raw telemetry, never changes it. Used by pipeline/__main__.py.
# Time here is data time (the newest recorded event), not the clock, so a restored backup is processed the same way as live data.

from datetime import datetime, timedelta, timezone

from pipeline import config, rules

BEGINNING = datetime(1970, 1, 1, tzinfo=timezone.utc)

# The newest event in the telemetry, and the newest event the pipeline has already processed.
WATERMARKS_SQL = f"""
SELECT (SELECT max(recorded_at) FROM {config.EVENTS_TABLE}),
       (SELECT max(last_event_at) FROM processed_sessions)
"""

# Sessions that are ready and new or changed. Looked at: sessions with events after %(since)s (the last processed point minus
# LOOKBACK_HOURS, or the beginning for a --full run) and sessions classified with older rules. Changed = a different event count,
# newest event or rules version than when it was saved, so a late event is found even when its timestamp is old. Ready = ended and
# quiet for SETTLE_MINUTES, or quiet for INACTIVE_HOURS (it never sent session_ended). Oldest first.
READY_SQL = f"""
WITH candidates AS (
    SELECT DISTINCT session_id FROM {config.EVENTS_TABLE} WHERE recorded_at > %(since)s AND session_id IS NOT NULL
    UNION
    SELECT session_id FROM processed_sessions WHERE rules_version <> %(rules_version)s
),
summary AS (
    SELECT session_id,
           max(recorded_at) AS last_event_at,
           count(*) AS event_count,
           bool_or(event_type::TEXT = 'session_ended') AS ended
    FROM {config.EVENTS_TABLE}
    WHERE session_id IN (SELECT session_id FROM candidates)
    GROUP BY session_id
)
SELECT s.session_id,
       s.last_event_at,
       s.event_count,
       CASE WHEN s.ended THEN 'session_ended' ELSE 'inactive' END AS closed_by
FROM summary s
LEFT JOIN processed_sessions p ON p.session_id = s.session_id
WHERE (p.session_id IS NULL OR s.event_count <> p.event_count OR s.last_event_at <> p.last_event_at OR p.rules_version <> %(rules_version)s)
  AND ((s.ended AND s.last_event_at <= %(settled_before)s) OR s.last_event_at <= %(inactive_before)s)
ORDER BY s.last_event_at, s.session_id
"""

# Every event of these sessions (every role: client, host and the session itself), in time order, with only the fields the rules use.
EVENTS_SQL = f"""
SELECT id,
       session_id,
       connection_id,
       connection_role::TEXT,
       source::TEXT,
       level::TEXT,
       coalesce(payload->>'event', event_type::TEXT) AS event,
       payload->>'state' AS state,
       payload->>'stage' AS stage,
       coalesce(payload->>'code', payload->>'errorCode') AS code,
       coalesce(payload->>'reason', payload->>'errorText',
                nullif(message, coalesce(payload->>'event', event_type::TEXT))) AS text,
       recorded_at
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
ORDER BY session_id, recorded_at, id
"""

EVENT_FIELDS = ("id", "session_id", "connection_id", "role", "source", "level", "event", "state", "stage", "code", "text", "at")

# The user agent of every client connection of these sessions (the connection table's id is the telemetry's connection_id).
USER_AGENTS_SQL = f"""
SELECT id, user_agent
FROM {config.CONNECTIONS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
"""


def ready_sessions(conn, limit=None, full=False):           # [(session_id, last_event_at, event_count, closed_by)] ready to classify, oldest first; full = compare every session. Called by classify_ready_sessions
    data_now, processed_up_to = conn.execute(WATERMARKS_SQL).fetchone()
    if data_now is None:
        return []
    since = processed_up_to - timedelta(hours=config.LOOKBACK_HOURS) if processed_up_to and not full else BEGINNING
    parameters = {
        "since": since,
        "rules_version": rules.RULES_VERSION,
        "settled_before": data_now - timedelta(minutes=config.SETTLE_MINUTES),
        "inactive_before": data_now - timedelta(hours=config.INACTIVE_HOURS),
    }
    sql = READY_SQL if limit is None else READY_SQL + " LIMIT %(limit)s"
    return conn.execute(sql, {**parameters, "limit": limit}).fetchall()


def session_events(conn, session_ids):                       # {session_id: [event dict, ...]} in time order. Called by classify_ready_sessions
    sessions = {session_id: [] for session_id in session_ids}
    for row in conn.execute(EVENTS_SQL, {"ids": list(session_ids)}).fetchall():
        event = dict(zip(EVENT_FIELDS, row))
        sessions[event["session_id"]].append(event)
    return sessions


def user_agents(conn, session_ids):                          # {connection_id: user agent} for these sessions' client connections. Called by classify_ready_sessions
    return dict(conn.execute(USER_AGENTS_SQL, {"ids": list(session_ids)}).fetchall())
