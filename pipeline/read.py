# read.py: reads raw telemetry and finds sessions whose source data changed.
from pipeline import config

NEWEST_EVENT_SQL = f"SELECT max(recorded_at) FROM {config.EVENTS_TABLE} WHERE connection_role = 'client' AND recorded_at <= now()"

SESSION_SNAPSHOTS_SQL = f"""
WITH candidates AS (
    SELECT DISTINCT session_id
    FROM {config.EVENTS_TABLE}
    WHERE (%(since)s::TIMESTAMPTZ IS NULL OR recorded_at >= %(since)s::TIMESTAMPTZ)
      AND recorded_at <= now() AND session_id IS NOT NULL AND connection_role = 'client'
)
SELECT e.session_id, count(*)::INT8, max(e.recorded_at)
FROM {config.EVENTS_TABLE} AS e
JOIN candidates AS c ON c.session_id = e.session_id
WHERE e.recorded_at <= now() AND e.connection_role = 'client'
GROUP BY e.session_id
ORDER BY max(e.recorded_at)
"""
PREVIOUS_SESSIONS_SQL = """
SELECT session_id, source_events, source_last_at
FROM pipeline_sessions
WHERE session_id = ANY(%(ids)s::UUID[])
"""
EVENTS_SQL = f"""
SELECT id, session_id, connection_id, source::STRING, level::STRING, recorded_at, event_type::STRING,
       payload->>'event', payload->>'category', payload->>'errorCode', payload->>'code',
       payload->>'errorText', payload->>'reason', payload->>'state'
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[]) AND connection_role = 'client' AND recorded_at <= now()
"""
COLUMNS = ("id", "session_id", "connection_id", "source", "level", "recorded_at", "event_type",
           "payload_event", "payload_category", "error_code", "code_value", "error_text", "reason", "state")


def newest_event(conn):
    return conn.execute(NEWEST_EVENT_SQL).fetchone()[0]


def snapshot_changed(event_count, last_event_at, previous):
    return previous is None or previous != (event_count, last_event_at)


def changed_sessions(conn, since, force_full=False):
    snapshots = conn.execute(SESSION_SNAPSHOTS_SQL, {"since": since}).fetchall()
    if force_full or not snapshots:
        return snapshots
    ids = [row[0] for row in snapshots]
    previous = {
        session_id: (event_count, last_event_at)
        for session_id, event_count, last_event_at
        in conn.execute(PREVIOUS_SESSIONS_SQL, {"ids": ids}).fetchall()
    }
    return [row for row in snapshots if snapshot_changed(row[1], row[2], previous.get(row[0]))]


def client_events(conn, session_ids):
    by_connection, unlinked = {}, []
    for values in conn.execute(EVENTS_SQL, {"ids": session_ids}).fetchall():
        event = dict(zip(COLUMNS, values))
        if event["connection_id"] is None:
            if event["level"] == "error":
                unlinked.append(event)
        else:
            by_connection.setdefault((event["session_id"], event["connection_id"]), []).append(event)
    return by_connection, unlinked
