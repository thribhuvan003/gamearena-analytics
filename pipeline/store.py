# store.py: writes the derived tables (database/setup.sql) and the run history. Used by pipeline/__main__.py.

from datetime import timedelta

from pipeline import config

# Runs still marked running were stopped hard (only one pipeline runs at a time).
CLOSE_STALE_RUNS_SQL = "UPDATE pipeline_runs SET status = 'failed', finished_at = now(), error = 'Stopped before finishing' WHERE status = 'running'"
START_RUN_SQL = "INSERT INTO pipeline_runs (status, full_rebuild, processed_until) VALUES ('running', %(full)s, %(until)s) RETURNING run_id"
FINISH_RUN_SQL = "UPDATE pipeline_runs SET status = %(status)s, finished_at = now(), sessions = %(sessions)s, error = %(error)s WHERE run_id = %(run_id)s"
LAST_OK_SQL = "SELECT max(processed_until), max(started_at) FILTER (WHERE full_rebuild) FROM pipeline_runs WHERE status = 'ok'"

UPSERT_CONNECTION_SQL = """
UPSERT INTO client_connections (session_id, connection_id, first_at, last_at, events, connected, success_at, has_error,
                                decided_group, decided_event, decided_code, decided_text, decided_level, run_id)
VALUES (%(session_id)s, %(connection_id)s, %(first_at)s, %(last_at)s, %(events)s, %(connected)s, %(success_at)s, %(has_error)s,
        %(decided_group)s, %(decided_event)s, %(decided_code)s, %(decided_text)s, %(decided_level)s, %(run_id)s)
"""
INSERT_ERROR_SQL = """
INSERT INTO client_errors (session_id, connection_id, signature, category, event, code, text, events, first_at, last_at)
VALUES (%(session_id)s, %(connection_id)s, %(signature)s, %(category)s, %(event)s, %(code)s, %(text)s, %(events)s, %(first_at)s, %(last_at)s)
"""
INSERT_UNLINKED_SQL = """
INSERT INTO unlinked_errors (id, session_id, recorded_at, event, code, text)
VALUES (%(id)s, %(session_id)s, %(recorded_at)s, %(event)s, %(code)s, %(text)s)
"""


def start_run(conn, full, until):                            # Closes runs left running and adds a 'running' row; returns its run_id. Called by run_one_round
    conn.execute(CLOSE_STALE_RUNS_SQL)
    return conn.execute(START_RUN_SQL, {"full": full, "until": until}).fetchone()[0]


def finish_run(conn, run_id, status, sessions, error=None):  # Marks a run ok or failed with how many sessions it processed. Called by run_one_round
    conn.execute(FINISH_RUN_SQL, {"run_id": run_id, "status": status, "sessions": sessions, "error": error})


def plan(conn, force_full):                                  # (since, full): where this round starts reading, and whether it is a full rebuild. Called by run_one_round
    processed_until, last_full = conn.execute(LAST_OK_SQL).fetchone()
    if force_full or processed_until is None:
        return None, True
    if config.REBUILD_HOURS > 0 and last_full is not None:
        age = conn.execute("SELECT now() - %(t)s::TIMESTAMPTZ", {"t": last_full}).fetchone()[0]
        if age >= timedelta(hours=config.REBUILD_HOURS):
            return None, True
    return processed_until - timedelta(minutes=config.LATE_EVENTS_MINUTES), False


def save_batch(conn, session_ids, connections, unlinked, run_id):   # Replaces these sessions' derived rows: connections upserted, errors and unlinked errors rewritten. Called by process_batch
    conn.execute("DELETE FROM client_errors WHERE session_id = ANY(%(ids)s::UUID[])", {"ids": session_ids})
    conn.execute("DELETE FROM unlinked_errors WHERE session_id = ANY(%(ids)s::UUID[])", {"ids": session_ids})
    rows = [{**row, "run_id": run_id} for row, _ in connections]
    errors = [error for _, errors in connections for error in errors]
    with conn.cursor() as cursor:
        for sql, params in ((UPSERT_CONNECTION_SQL, rows), (INSERT_ERROR_SQL, errors), (INSERT_UNLINKED_SQL, unlinked)):
            if params:
                cursor.executemany(sql, params)
