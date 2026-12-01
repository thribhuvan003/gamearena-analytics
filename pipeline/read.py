# read.py: reads raw telemetry (only reads, never changes it) and finds the sessions whose events changed. Used by pipeline/__main__.py.

from pipeline import config

# The newest client event; future-dated events are left out so one wrong clock can't push the next round's start ahead.
NEWEST_EVENT_SQL = f"SELECT max(recorded_at) FROM {config.EVENTS_TABLE} WHERE connection_role = 'client' AND recorded_at <= now()"

# Sessions with a client event at or after since (recorded_at index), each with its client-event count and newest time
# (session index), oldest activity first; since NULL = every session (full rebuild).
SESSION_SNAPSHOTS_SQL = f"""
WITH candidates AS (
    SELECT DISTINCT session_id
    FROM {config.EVENTS_TABLE}
    WHERE (%(since)s::TIMESTAMPTZ IS NULL OR recorded_at >= %(since)s::TIMESTAMPTZ)
      AND recorded_at <= %(until)s AND session_id IS NOT NULL AND connection_role = 'client'
)
SELECT e.session_id, count(*)::INT8, max(e.recorded_at)
FROM {config.EVENTS_TABLE} AS e
JOIN candidates AS c ON c.session_id = e.session_id
WHERE e.recorded_at <= %(until)s AND e.connection_role = 'client'
GROUP BY e.session_id
ORDER BY max(e.recorded_at)
"""
# The count and newest time saved when these sessions were last processed (pipeline_sessions, derived database).
PREVIOUS_SESSIONS_SQL = """
SELECT session_id, source_events, source_last_at
FROM pipeline_sessions
WHERE session_id = ANY(%(ids)s::UUID[])
"""
# Every client-role event of these sessions (session index), with only the fields the rules use.
EVENTS_SQL = f"""
SELECT id, session_id, connection_id, source::STRING, level::STRING, recorded_at, event_type::STRING,
       payload->>'event', payload->>'category', payload->>'errorCode', payload->>'code',
       payload->>'errorText', payload->>'reason', payload->>'state', message
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[]) AND connection_role = 'client' AND recorded_at <= %(until)s
"""
COLUMNS = ("id", "session_id", "connection_id", "source", "level", "recorded_at", "event_type",
           "payload_event", "payload_category", "error_code", "code_value", "error_text", "reason", "state", "message")


def newest_event(conn):                                      # Time of the newest client event (None if there are none). Called by run_one_round
    return conn.execute(NEWEST_EVENT_SQL).fetchone()[0]


def snapshot_changed(event_count, last_event_at, previous):  # True when a session is new or its event count / newest time moved. Called by changed_sessions
    return previous is None or previous != (event_count, last_event_at)


def changed_sessions(conn, since, until, force_full=False):         # (session_id, count, newest) of sessions to process: all on a full rebuild, else only changed ones. Called by run_one_round
    snapshots = conn.execute(SESSION_SNAPSHOTS_SQL, {"since": since, "until": until}).fetchall()
    if force_full or not snapshots:
        return snapshots
    ids = [row[0] for row in snapshots]
    previous = {session_id: (event_count, last_event_at)
                for session_id, event_count, last_event_at in conn.execute(PREVIOUS_SESSIONS_SQL, {"ids": ids}).fetchall()}
    return [row for row in snapshots if snapshot_changed(row[1], row[2], previous.get(row[0]))]


def client_events(conn, session_ids, until):                        # These sessions' client-role events as dicts: by connection, plus the errors with no connection ID. Called by process_batch
    by_connection, unlinked = {}, []
    for values in conn.execute(EVENTS_SQL, {"ids": session_ids, "until": until}).fetchall():
        event = dict(zip(COLUMNS, values))
        if event["connection_id"] is None:
            if event["level"] == "error":
                unlinked.append(event)
        else:
            by_connection.setdefault((event["session_id"], event["connection_id"]), []).append(event)
    return by_connection, unlinked
