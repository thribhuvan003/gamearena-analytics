# store.py: writes the pipeline's tables (database/setup.sql): client_outcomes, client_events, processed_sessions and the round
# history pipeline_rounds. Used by pipeline/__main__.py.

# Add a 'running' row to the round history and return its ID.
START_ROUND_SQL = """
INSERT INTO pipeline_rounds (status)
VALUES ('running')
RETURNING round_id
"""

# Rounds still marked running were stopped hard (only one pipeline runs at a time).
CLOSE_STALE_ROUNDS_SQL = "UPDATE pipeline_rounds SET status = 'failed', finished_at = now(), error = 'Stopped before finishing' WHERE status = 'running'"

# Replace these sessions' results: drop what an earlier round wrote for them, then insert the new rows (same transaction, so never duplicated).
DELETE_SQL = [
    "DELETE FROM client_events WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM client_outcomes WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM processed_sessions WHERE session_id = ANY(%(ids)s::UUID[])",
]

# Each table's columns and their SQL types, in insert order.
EVENT_COLUMNS = {"id": "UUID", "session_id": "UUID", "connection_id": "UUID", "recorded_at": "TIMESTAMPTZ", "source": "TEXT", "level": "TEXT",
                 "event": "TEXT", "stage": "TEXT", "kind": "TEXT", "event_family": "TEXT", "category": "TEXT", "signature": "TEXT"}
OUTCOME_COLUMNS = {"connection_id": "UUID", "session_id": "UUID", "started_at": "TIMESTAMPTZ", "connected_at": "TIMESTAMPTZ",
                   "ice_gathered_at": "TIMESTAMPTZ", "video_at": "TIMESTAMPTZ", "disconnected_at": "TIMESTAMPTZ", "client_sent": "BOOL",
                   "has_errors": "BOOL", "error_count": "INT8", "lifecycle_complete": "BOOL", "outcome": "TEXT", "pattern": "TEXT",
                   "reconnects": "INT8", "possible_rejoin_of": "UUID", "user_agent": "TEXT", "device_type": "TEXT", "os_name": "TEXT",
                   "os_version": "TEXT", "browser_name": "TEXT", "browser_version": "TEXT", "browser_engine": "TEXT"}
PROCESSED_COLUMNS = {"session_id": "UUID", "last_event_at": "TIMESTAMPTZ", "event_count": "INT8", "closed_by": "TEXT", "rules_version": "INT8"}


def insert_sql(table, column_types):                         # INSERT ... SELECT FROM unnest(one array per column), plus the round ID. Called once per table below
    names = ", ".join(column_types)
    arrays = ", ".join(f"%({name})s::{kind}[]" for name, kind in column_types.items())
    return f"INSERT INTO {table} ({names}, round_id) SELECT {names}, %(round_id)s::UUID FROM unnest({arrays}) AS t({names})"


INSERT_EVENTS_SQL = insert_sql("client_events", EVENT_COLUMNS)
INSERT_OUTCOMES_SQL = insert_sql("client_outcomes", OUTCOME_COLUMNS)
INSERT_PROCESSED_SQL = insert_sql("processed_sessions", PROCESSED_COLUMNS)

# Close the round: finish time, status, sessions saved and error.
FINISH_ROUND_SQL = """
UPDATE pipeline_rounds
SET finished_at = now(),
    status = %(status)s,
    sessions = (SELECT count(*) FROM processed_sessions WHERE round_id = %(round_id)s),
    error = %(error)s
WHERE round_id = %(round_id)s
"""


def start_round(conn):                                       # Closes rounds left running, adds a 'running' row and returns its round_id. Called by run_one_round
    conn.execute(CLOSE_STALE_ROUNDS_SQL)
    return conn.execute(START_ROUND_SQL).fetchone()[0]


def columns(rows, names):                                    # [{...}, {...}] -> {name: [value, value]} for an unnest insert. Called by save_sessions
    return {name: [row[name] for row in rows] for name in names}


def save_sessions(conn, ready, client_events, outcomes, rules_version, round_id):   # Replaces these sessions' rows; the caller commits once per batch. ready = [(session_id, last_event_at, event_count, closed_by)]. Called by classify_ready_sessions
    ids = [row[0] for row in ready]
    for sql in DELETE_SQL:
        conn.execute(sql, {"ids": ids})
    if client_events:
        conn.execute(INSERT_EVENTS_SQL, {**columns(client_events, EVENT_COLUMNS), "round_id": round_id})
    if outcomes:
        conn.execute(INSERT_OUTCOMES_SQL, {**columns(outcomes, OUTCOME_COLUMNS), "round_id": round_id})
    processed = [{"session_id": s, "last_event_at": t, "event_count": n, "closed_by": c, "rules_version": rules_version} for s, t, n, c in ready]
    conn.execute(INSERT_PROCESSED_SQL, {**columns(processed, PROCESSED_COLUMNS), "round_id": round_id})


def finish_round(conn, round_id, status, error=None):        # Marks the round ok or failed, with how many sessions it saved and its error. Called by run_one_round
    conn.execute(FINISH_ROUND_SQL, {"round_id": round_id, "status": status, "error": error})
