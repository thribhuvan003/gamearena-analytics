"""Write to the derived tables (database/setup.sql) and hold the pipeline lock.

Called by __main__.py: hold_lock before and during a round, start_round and
finish_round around it, save_sessions once per batch.
"""

# The database keeps this lock until the transaction or its connection ends, so a
# killed pipeline does not hold it. Needs CockroachDB 26.3 or newer.
# The number only has to be the same in every pipeline.
LOCK_SQL = "SELECT pg_try_advisory_xact_lock(20261208)"

START_ROUND_SQL = """
INSERT INTO pipeline_rounds (status)
VALUES ('running')
RETURNING round_id
"""

# The pipeline that starts a round holds the lock, so a round that is still "running"
# did not finish (killed, or its failure could not be recorded).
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

# The columns of each table and their SQL types, in the order of database/setup.sql.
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


class AnotherPipelineRunning(Exception):
    """Another pipeline holds the lock."""


def hold_lock(lock_conn):
    """Take the lock, or make sure that this connection still has it.

    Fails when another pipeline has the lock or the connection is lost.
    """
    has_lock = lock_conn.execute(LOCK_SQL).fetchone()[0]
    if not has_lock:
        raise AnotherPipelineRunning("Another pipeline is running.")


def start_round(conn):
    """Add a running round to the history and return its ID."""
    conn.execute(FAIL_UNFINISHED_ROUNDS_SQL)
    return conn.execute(START_ROUND_SQL).fetchone()[0]


def finish_round(conn, round_id, status, error=None):
    """Record whether the round was ok or failed, and how many sessions it saved."""
    parameters = {"round_id": round_id, "status": status, "error": error}
    conn.execute(FINISH_ROUND_SQL, parameters)


def save_sessions(
    conn, ready_sessions, client_events, outcomes, rules_version, round_id
):
    """Replace everything that was saved for these sessions.

    The caller commits, so readers see the old rows or the new ones, never a mix.
    """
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


def insert_rows(conn, table, columns, rows):
    """Insert all rows with one statement.

    Each column is sent as one array, and unnest turns the arrays back into rows.
    """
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
