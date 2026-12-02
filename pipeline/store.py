# store.py: writes the pipeline's tables (database/setup.sql): the client-level results (client_events, client_outcomes, processed_sessions)
# and the round history (pipeline_rounds). Used by pipeline/__main__.py.

# Add a 'running' row to the round history and return its ID.
START_ROUND_SQL = """
INSERT INTO pipeline_rounds (status)
VALUES ('running')
RETURNING round_id
"""

# Rounds still marked running were stopped hard (only one pipeline runs at a time).
CLOSE_STALE_ROUNDS_SQL = "UPDATE pipeline_rounds SET status = 'failed', finished_at = now(), error = 'Stopped before finishing' WHERE status = 'running'"

# Replace these sessions' results: drop what an earlier round wrote for them, then insert the new rows (so reprocessing never duplicates).
DELETE_SQL = [
    "DELETE FROM client_events WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM client_outcomes WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM processed_sessions WHERE session_id = ANY(%(ids)s::UUID[])",
]

INSERT_EVENTS_SQL = """
INSERT INTO client_events (id, session_id, connection_id, recorded_at, source, level, event, signature, category, period, round_id)
SELECT id, session_id, connection_id, recorded_at, source, level, event, signature, category, period, %(round_id)s::UUID
FROM unnest(%(id)s::UUID[], %(session_id)s::UUID[], %(connection_id)s::UUID[], %(recorded_at)s::TIMESTAMPTZ[],
            %(source)s::TEXT[], %(level)s::TEXT[], %(event)s::TEXT[], %(signature)s::TEXT[], %(category)s::TEXT[], %(period)s::TEXT[])
     AS t(id, session_id, connection_id, recorded_at, source, level, event, signature, category, period)
"""

INSERT_OUTCOMES_SQL = """
INSERT INTO client_outcomes (connection_id, session_id, started_at, video_at, ended_at, end_reason, cause, pattern, rejoin_of,
                             reached, last_stage, end_detail, cause_group, round_id)
SELECT connection_id, session_id, started_at, video_at, ended_at, end_reason, cause, pattern, rejoin_of,
       reached, last_stage, end_detail, cause_group, %(round_id)s::UUID
FROM unnest(%(connection_id)s::UUID[], %(session_id)s::UUID[], %(started_at)s::TIMESTAMPTZ[], %(video_at)s::TIMESTAMPTZ[],
            %(ended_at)s::TIMESTAMPTZ[], %(end_reason)s::TEXT[], %(cause)s::TEXT[], %(pattern)s::TEXT[], %(rejoin_of)s::UUID[],
            %(reached)s::TEXT[], %(last_stage)s::TEXT[], %(end_detail)s::TEXT[], %(cause_group)s::TEXT[])
     AS t(connection_id, session_id, started_at, video_at, ended_at, end_reason, cause, pattern, rejoin_of, reached, last_stage, end_detail, cause_group)
"""

INSERT_PROCESSED_SQL = """
INSERT INTO processed_sessions (session_id, last_event_at, closed_by, round_id)
SELECT session_id, last_event_at, closed_by, %(round_id)s::UUID
FROM unnest(%(session_id)s::UUID[], %(last_event_at)s::TIMESTAMPTZ[], %(closed_by)s::TEXT[]) AS t(session_id, last_event_at, closed_by)
"""

# Close the round: finish time, status, sessions saved and error.
FINISH_ROUND_SQL = """
UPDATE pipeline_rounds
SET finished_at = now(),
    status = %(status)s,
    sessions = (SELECT count(*) FROM processed_sessions WHERE round_id = %(round_id)s),
    error = %(error)s
WHERE round_id = %(round_id)s
"""

EVENT_COLUMNS = ("id", "session_id", "connection_id", "recorded_at", "source", "level", "event", "signature", "category", "period")
OUTCOME_COLUMNS = ("connection_id", "session_id", "started_at", "video_at", "ended_at", "end_reason", "cause", "pattern", "rejoin_of",
                   "reached", "last_stage", "end_detail", "cause_group")


def start_round(conn):                                       # Closes rounds left running, adds a 'running' row and returns its round_id. Called by run_one_round
    conn.execute(CLOSE_STALE_ROUNDS_SQL)
    return conn.execute(START_ROUND_SQL).fetchone()[0]


def columns(rows, names):                                    # [{...}, {...}] -> {name: [value, value]} for an unnest insert. Called by save_sessions
    return {name: [row[name] for row in rows] for name in names}


def save_sessions(conn, ready, client_events, outcomes, round_id):   # Replaces the results of these sessions in one go; ready = [(session_id, last_event_at, closed_by)]. Called by classify_ready_sessions
    ids = [session_id for session_id, _, _ in ready]
    for sql in DELETE_SQL:
        conn.execute(sql, {"ids": ids})
    if client_events:
        conn.execute(INSERT_EVENTS_SQL, {**columns(client_events, EVENT_COLUMNS), "round_id": round_id})
    if outcomes:
        conn.execute(INSERT_OUTCOMES_SQL, {**columns(outcomes, OUTCOME_COLUMNS), "round_id": round_id})
    conn.execute(INSERT_PROCESSED_SQL, {
        "session_id": ids,
        "last_event_at": [last_event_at for _, last_event_at, _ in ready],
        "closed_by": [closed_by for _, _, closed_by in ready],
        "round_id": round_id,
    })


def finish_round(conn, round_id, status, error=None):        # Marks the round ok or failed, with how many sessions it saved and its error. Called by run_one_round
    conn.execute(FINISH_ROUND_SQL, {"round_id": round_id, "status": status, "error": error})
