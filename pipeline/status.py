# status.py: prints what the derived tables hold and the last runs; changes nothing. Used by pipeline/__main__.py status_command.

COUNTS_SQL = """
SELECT (SELECT count(*) FROM client_connections),
       (SELECT count(*) FROM client_connections WHERE connected),
       (SELECT count(*) FROM client_errors),
       (SELECT count(*) FROM unlinked_errors),
       (SELECT count(*) FROM pipeline_sessions)
"""
RUNS_SQL = """
SELECT started_at, finished_at, status, full_rebuild, sessions, processed_until, source_table, error
FROM pipeline_runs ORDER BY started_at DESC LIMIT 5
"""


def show_status(conn):                                       # Table counts, then the five latest runs. Called by status_command
    connections, connected, errors, unlinked, sessions = conn.execute(COUNTS_SQL).fetchone()
    print(f"client_connections: {connections} ({connected} pipeline success recorded) | client_errors (period/signature rows): {errors} | unlinked_errors: {unlinked} | pipeline_sessions: {sessions}")
    for started, finished, state, full, count, until, source, error in conn.execute(RUNS_SQL).fetchall():
        kind = "full" if full else "incremental"
        print(f"{started:%Y-%m-%d %H:%M:%S} {state:7} {kind:11} {count} sessions, up to {until}, source {source}" + (f" | {error}" if error else ""))
