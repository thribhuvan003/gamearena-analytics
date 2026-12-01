# status.py: prints what the derived tables hold and the last runs; changes nothing. Used by pipeline/__main__.py status_command.

COUNTS_SQL = """
SELECT (SELECT count(*) FROM client_connections),
       (SELECT count(*) FROM client_connections WHERE connected),
       (SELECT count(*) FROM client_errors),
       (SELECT count(*) FROM unlinked_errors)
"""
RUNS_SQL = "SELECT started_at, finished_at, status, full_rebuild, sessions, processed_until, error FROM pipeline_runs ORDER BY started_at DESC LIMIT 5"


def show_status(conn):                                       # Table counts, then the five latest runs. Called by status_command
    connections, connected, errors, unlinked = conn.execute(COUNTS_SQL).fetchone()
    print(f"client_connections: {connections} ({connected} connected) | client_errors: {errors} | unlinked_errors: {unlinked}")
    for started, finished, state, full, sessions, until, error in conn.execute(RUNS_SQL).fetchall():
        kind = "full" if full else "incremental"
        print(f"{started:%Y-%m-%d %H:%M:%S} {state:7} {kind:11} {sessions} sessions, up to {until}" + (f" | {error}" if error else ""))
