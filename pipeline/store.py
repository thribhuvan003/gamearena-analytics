# store.py: writes the derived tables (database/setup.sql), the session checkpoints and the run history. Used by pipeline/__main__.py.

from datetime import timedelta

from pipeline import config, rules

# Runs still marked running were stopped hard (only one pipeline runs at a time).
CLOSE_STALE_RUNS_SQL = "UPDATE pipeline_runs SET status = 'failed', finished_at = now(), error = 'Stopped before finishing' WHERE status = 'running'"
# Where the last good round stopped (with its source and rules version), the latest round's outcome, and the last good full rebuild of this source.
LATEST_OK_SQL = "SELECT processed_until, source_table, rules_version FROM pipeline_runs WHERE status = 'ok' ORDER BY started_at DESC LIMIT 1"
LATEST_RUN_SQL = "SELECT status, full_rebuild, source_table FROM pipeline_runs ORDER BY started_at DESC LIMIT 1"
LAST_FULL_SQL = "SELECT max(started_at) FROM pipeline_runs WHERE status = 'ok' AND full_rebuild AND source_table = %(source)s"
START_RUN_SQL = """
INSERT INTO pipeline_runs (status, full_rebuild, processed_until, source_table, rules_version)
VALUES ('running', %(full)s, %(until)s, %(source)s, %(rules)s) RETURNING run_id
"""
FINISH_RUN_SQL = "UPDATE pipeline_runs SET status = %(status)s, finished_at = now(), sessions = %(sessions)s, error = %(error)s WHERE run_id = %(run_id)s"

# A changed session's rows are removed and written again from its whole history.
DELETE_CONNECTIONS_SQL = "DELETE FROM client_connections WHERE session_id = ANY(%(ids)s::UUID[])"
DELETE_ERRORS_SQL = "DELETE FROM client_errors WHERE session_id = ANY(%(ids)s::UUID[])"
DELETE_UNLINKED_SQL = "DELETE FROM unlinked_errors WHERE session_id = ANY(%(ids)s::UUID[])"

UPSERT_CONNECTION_SQL = """
UPSERT INTO client_connections (session_id, connection_id, first_at, last_at, events, connected, success_at, has_error,
                                reached, first_frame_at, video_end, issue, issue_event, issue_code, issue_text, issue_stage, disconnected_at, run_id)
VALUES (%(session_id)s, %(connection_id)s, %(first_at)s, %(last_at)s, %(events)s, %(connected)s, %(success_at)s, %(has_error)s,
        %(reached)s, %(first_frame_at)s, %(video_end)s, %(issue)s, %(issue_event)s, %(issue_code)s, %(issue_text)s, %(issue_stage)s, %(disconnected_at)s, %(run_id)s)
"""
INSERT_ERROR_SQL = """
INSERT INTO client_errors (session_id, connection_id, signature, category, event, code, text, events, first_at, last_at, run_id)
VALUES (%(session_id)s, %(connection_id)s, %(signature)s, %(category)s, %(event)s, %(code)s, %(text)s, %(events)s, %(first_at)s, %(last_at)s, %(run_id)s)
"""
INSERT_UNLINKED_SQL = """
INSERT INTO unlinked_errors (id, session_id, recorded_at, event, code, text, run_id)
VALUES (%(id)s, %(session_id)s, %(recorded_at)s, %(event)s, %(code)s, %(text)s, %(run_id)s)
"""
UPSERT_SESSION_SQL = """
UPSERT INTO pipeline_sessions (session_id, source_events, source_last_at, run_id)
VALUES (%(session_id)s, %(source_events)s, %(source_last_at)s, %(run_id)s)
"""


def start_run(conn, full, until):                            # Adds a 'running' row and returns its run_id (plan already closed stale runs). Called by run_one_round
    return conn.execute(START_RUN_SQL, {"full": full, "until": until, "source": config.EVENTS_TABLE, "rules": rules.VERSION}).fetchone()[0]


def finish_run(conn, run_id, status, sessions, error=None):  # Marks a run ok or failed with how many sessions it processed. Called by run_one_round
    conn.execute(FINISH_RUN_SQL, {"run_id": run_id, "status": status, "sessions": sessions, "error": error})


def plan(conn, force_full):                                  # Closes stale runs, then (since, full): where this round starts reading, and whether it is a full rebuild. Called by run_one_round
    conn.execute(CLOSE_STALE_RUNS_SQL)
    conn.commit()
    latest_run = conn.execute(LATEST_RUN_SQL).fetchone()
    if latest_run and latest_run[1] and latest_run[2] == config.EVENTS_TABLE and latest_run[0] != "ok":
        return None, True                                    # an unfinished full rebuild of this source starts again
    latest_ok = conn.execute(LATEST_OK_SQL).fetchone()
    if force_full or latest_ok is None or latest_ok[1] != config.EVENTS_TABLE or latest_ok[2] != rules.VERSION:
        return None, True                                    # first run, --all, a new source, or changed rules
    processed_until = latest_ok[0]
    last_full = conn.execute(LAST_FULL_SQL, {"source": config.EVENTS_TABLE}).fetchone()[0]
    if config.REBUILD_HOURS > 0 and last_full is not None:
        age = conn.execute("SELECT now() - %(t)s::TIMESTAMPTZ", {"t": last_full}).fetchone()[0]
        if age >= timedelta(hours=config.REBUILD_HOURS):
            return None, True
    since = processed_until - timedelta(minutes=config.LATE_EVENTS_MINUTES) if processed_until else None
    return since, False


def save_batch(conn, snapshots, connections, unlinked, run_id):   # Replaces these sessions' derived rows and saves their checkpoints. Called by process_batch
    session_ids = [row[0] for row in snapshots]
    if not session_ids:
        return
    params = {"ids": session_ids}
    conn.execute(DELETE_CONNECTIONS_SQL, params)
    conn.execute(DELETE_ERRORS_SQL, params)
    conn.execute(DELETE_UNLINKED_SQL, params)
    rows = [{**row, "run_id": run_id} for row, _ in connections]
    errors = [{**error, "session_id": row["session_id"], "connection_id": row["connection_id"], "run_id": run_id}
              for row, items in connections for error in items]
    unlinked_rows = [{**row, "run_id": run_id} for row in unlinked]
    session_rows = [{"session_id": session_id, "source_events": event_count, "source_last_at": last_event_at, "run_id": run_id}
                    for session_id, event_count, last_event_at in snapshots]
    with conn.cursor() as cursor:
        for sql, values in ((UPSERT_CONNECTION_SQL, rows), (INSERT_ERROR_SQL, errors),
                            (INSERT_UNLINKED_SQL, unlinked_rows), (UPSERT_SESSION_SQL, session_rows)):
            if values:
                cursor.executemany(sql, values)


def finish_full_rebuild(conn, run_id):                       # After a full rebuild, removes every row it did not write (sessions gone from the source). Called by run_one_round
    for table in ("client_connections", "client_errors", "unlinked_errors", "pipeline_sessions"):
        conn.execute(f"DELETE FROM {table} WHERE run_id IS DISTINCT FROM %(run_id)s", {"run_id": run_id})
