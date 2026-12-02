# read.py: picks the sessions that are ready to classify and reads their events. It only reads the raw telemetry, never changes it. Used by pipeline/__main__.py.
# Time here is data time (the newest recorded event), not the clock, so a restored backup is processed the same way as live data.

from datetime import datetime, timedelta, timezone

from pipeline import config

BEGINNING = datetime(1970, 1, 1, tzinfo=timezone.utc)

# The newest event in the telemetry, and the newest event the pipeline has already processed.
WATERMARKS_SQL = f"""
SELECT (SELECT max(recorded_at) FROM {config.EVENTS_TABLE}),
       (SELECT max(last_event_at) FROM processed_sessions)
"""

# Sessions that are ready and new or changed: ended and quiet for SETTLE_MINUTES, or quiet for INACTIVE_HOURS (they never sent
# session_ended). Only sessions with events since the last processed point minus LOOKBACK_HOURS are looked at, so a round
# never scans the whole table. Oldest first.
READY_SQL = f"""
WITH recent AS (
    SELECT session_id,
           max(recorded_at) AS last_event_at,
           bool_or(event_type::TEXT = 'session_ended') AS ended
    FROM {config.EVENTS_TABLE}
    WHERE session_id IN (SELECT DISTINCT session_id FROM {config.EVENTS_TABLE}
                         WHERE recorded_at > %(since)s AND session_id IS NOT NULL)
    GROUP BY session_id
)
SELECT r.session_id,
       r.last_event_at,
       CASE WHEN r.ended THEN 'session_ended' ELSE 'inactive' END AS closed_by
FROM recent r
LEFT JOIN processed_sessions p ON p.session_id = r.session_id
WHERE (p.session_id IS NULL OR r.last_event_at > p.last_event_at)
  AND ((r.ended AND r.last_event_at <= %(settled_before)s) OR r.last_event_at <= %(inactive_before)s)
ORDER BY r.last_event_at, r.session_id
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


def ready_sessions(conn, limit=None):                        # [(session_id, last_event_at, closed_by)] ready to classify, oldest first, at most limit. Called by classify_ready_sessions
    data_now, processed_up_to = conn.execute(WATERMARKS_SQL).fetchone()
    if data_now is None:
        return []
    since = processed_up_to - timedelta(hours=config.LOOKBACK_HOURS) if processed_up_to else BEGINNING
    parameters = {
        "since": since,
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
