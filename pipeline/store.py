# Writes the results to the derived tables and holds the pipeline lock.
# Called by __main__.py.

# Only one pipeline at a time. The lock ends with its connection, so a killed
# pipeline frees it. Needs CockroachDB 26.3+. The number is just a shared key.
LOCK_SQL = "SELECT pg_try_advisory_xact_lock(20261208)"

START_ROUND_SQL = """
INSERT INTO pipeline_rounds (status)
VALUES ('running')
RETURNING round_id
"""

# We hold the lock, so any round still "running" never finished: mark it failed.
FAIL_UNFINISHED_ROUNDS_SQL = """
UPDATE pipeline_rounds
SET status = 'failed',
    finished_at = now(),
    error = 'Stopped before finishing'
WHERE status = 'running'
"""

FINISH_ROUND_SQL = """
UPDATE pipeline_rounds
SET status = %(status)s,
    finished_at = now(),
    sessions = (SELECT count(*) FROM processed_sessions WHERE round_id = %(round_id)s),
    error = %(error)s
WHERE round_id = %(round_id)s
"""

DELETE_SQL = (
    "DELETE FROM client_events WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM client_outcomes WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM processed_sessions WHERE session_id = ANY(%(ids)s::UUID[])",
)

# Columns and SQL types of each table, as in database/setup.sql.
OUTCOME_COLUMNS = {
    "connection_id": "UUID",
    "session_id": "UUID",
    "started_at": "TIMESTAMPTZ",
    "connected_at": "TIMESTAMPTZ",
    "ice_gathered_at": "TIMESTAMPTZ",
    "video_at": "TIMESTAMPTZ",
    "disconnected_at": "TIMESTAMPTZ",
    "client_logged_events": "BOOL",
    "has_errors": "BOOL",
    "error_count": "INT8",
    "error_type": "TEXT",
    "error_type_at": "TIMESTAMPTZ",
    "first_error_at": "TIMESTAMPTZ",
    "lifecycle_complete": "BOOL",
    "outcome": "TEXT",
    "error_sequence": "TEXT",
    "reconnects": "INT8",
    "user_agent": "TEXT",
    "device_type": "TEXT",
    "os_name": "TEXT",
    "browser_name": "TEXT",
    "browser_engine": "TEXT",
}
EVENT_COLUMNS = {
    "id": "UUID",
    "session_id": "UUID",
    "connection_id": "UUID",
    "recorded_at": "TIMESTAMPTZ",
    "source": "TEXT",
    "level": "TEXT",
    "event": "TEXT",
    "stage": "TEXT",
    "kind": "TEXT",
    "event_family": "TEXT",
    "category": "TEXT",
    "signature": "TEXT",
}
PROCESSED_COLUMNS = {
    "session_id": "UUID",
    "last_event_at": "TIMESTAMPTZ",
    "event_count": "INT8",
    "closed_by": "TEXT",
    "rules_version": "INT8",
    "round_id": "UUID",
}


# Another pipeline holds the lock.
class AnotherPipelineRunning(Exception):
    pass


# Take the lock, or check we still have it. Fails if another pipeline has it.
def hold_lock(lock_conn):
    has_lock = lock_conn.execute(LOCK_SQL).fetchone()[0]
    if not has_lock:
        raise AnotherPipelineRunning("Another pipeline is running.")


# Add a "running" round and return its ID.
def start_round(conn):
    conn.execute(FAIL_UNFINISHED_ROUNDS_SQL)
    return conn.execute(START_ROUND_SQL).fetchone()[0]


# Save the round's result (ok or failed) and how many sessions it saved.
def finish_round(conn, round_id, status, error=None):
    parameters = {"round_id": round_id, "status": status, "error": error}
    conn.execute(FINISH_ROUND_SQL, parameters)


# Replace these sessions' saved rows. The caller commits, so readers never see a mix.
def save_sessions(
    conn, ready_sessions, client_events, outcomes, rules_version, round_id
):
    session_ids = [session.session_id for session in ready_sessions]
    for sql in DELETE_SQL:
        conn.execute(sql, {"ids": session_ids})

    processed = [
        {**session._asdict(), "rules_version": rules_version, "round_id": round_id}
        for session in ready_sessions
    ]
    insert_rows(conn, "client_events", EVENT_COLUMNS, client_events)
    insert_rows(conn, "client_outcomes", OUTCOME_COLUMNS, outcomes)
    insert_rows(conn, "processed_sessions", PROCESSED_COLUMNS, processed)


# Insert all rows in one statement: one array per column, unnest turns them into rows.
def insert_rows(conn, table, columns, rows):
    if not rows:
        return

    names = ", ".join(columns)
    arrays = ", ".join(
        f"%({name})s::{sql_type}[]" for name, sql_type in columns.items()
    )
    sql = f"""
        INSERT INTO {table} ({names})
        SELECT {names}
        FROM unnest({arrays}) AS new_rows({names})
    """

    parameters = {name: [row[name] for row in rows] for name in columns}
    conn.execute(sql, parameters)
