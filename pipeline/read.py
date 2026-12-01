# read.py: reads raw telemetry (only reads, never changes it). Used by pipeline/__main__.py.

from pipeline import config

# The newest raw event; future-dated events are left out so one wrong clock can't push the next round's start ahead.
NEWEST_EVENT_SQL = f"SELECT max(recorded_at) FROM {config.EVENTS_TABLE} WHERE recorded_at <= now()"

# Sessions with events after a time (recorded_at index), oldest activity first; since NULL = every session (full rebuild).
SESSIONS_SQL = f"""
SELECT session_id
FROM {config.EVENTS_TABLE}
WHERE (%(since)s::TIMESTAMPTZ IS NULL OR recorded_at > %(since)s::TIMESTAMPTZ) AND recorded_at <= now()
GROUP BY session_id
ORDER BY max(recorded_at)
"""

# Every client-role event of these sessions (session index), with only the payload fields the rules use.
EVENTS_SQL = f"""
SELECT id, session_id, connection_id, source::STRING, level::STRING, recorded_at, event_type::STRING,
       payload->>'event', payload->>'category', payload->>'errorCode', payload->>'code',
       payload->>'errorText', payload->>'reason', payload->>'state'
FROM {config.EVENTS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[]) AND connection_role = 'client'
"""

COLUMNS = ("id", "session_id", "connection_id", "source", "level", "recorded_at", "event_type",
           "payload_event", "payload_category", "error_code", "code_value", "error_text", "reason", "state")


def newest_event(conn):                                      # Time of the newest raw event (None if there are none). Called by run_one_round
    return conn.execute(NEWEST_EVENT_SQL).fetchone()[0]


def changed_sessions(conn, since):                           # Sessions with events after since (all sessions when since is None). Called by run_one_round
    return [row[0] for row in conn.execute(SESSIONS_SQL, {"since": since}).fetchall()]


def client_events(conn, session_ids):                        # These sessions' client-role events as dicts: by connection, plus the ones with no connection ID. Called by process_batch
    by_connection, unlinked = {}, []
    for values in conn.execute(EVENTS_SQL, {"ids": session_ids}).fetchall():
        event = dict(zip(COLUMNS, values))
        if event["connection_id"] is None:
            if event["level"] == "error":
                unlinked.append(event)
        else:
            by_connection.setdefault((event["session_id"], event["connection_id"]), []).append(event)
    return by_connection, unlinked
