# status.py: prints what the pipeline has done (just status). Only reads, never changes anything. Used by pipeline/__main__.py status_command.

from pipeline import config

# Client connections: video or not, by how they ended.
OUTCOMES_SQL = """
SELECT video_at IS NOT NULL AS video, end_reason, count(*) AS connections
FROM client_outcomes
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC
"""

# Client warn/error events the rules don't know yet (new kinds of problems).
UNCATEGORIZED_SQL = """
SELECT count(*), count(DISTINCT signature) FROM client_events WHERE category = 'uncategorized'
"""

# Sessions processed, and sessions with events that are not processed yet (not ready, or new events since).
SESSIONS_SQL = f"""
SELECT (SELECT count(*) FROM processed_sessions),
       (SELECT count(*) FROM (SELECT session_id, max(recorded_at) AS last_event_at FROM {config.EVENTS_TABLE}
                              WHERE session_id IS NOT NULL GROUP BY session_id) s
        LEFT JOIN processed_sessions p ON p.session_id = s.session_id
        WHERE p.session_id IS NULL OR s.last_event_at > p.last_event_at)
"""

# The last 5 rounds that processed something or failed, with how long each took.
LAST_ROUNDS_SQL = """
SELECT started_at, status, sessions, finished_at - started_at AS took, error
FROM pipeline_rounds
WHERE sessions > 0 OR status <> 'ok'
ORDER BY started_at DESC
LIMIT 5
"""


def show_status(conn):                                       # Prints outcomes, uncategorized events, sessions waiting and the last 5 rounds. Called by status_command
    print("Client connections (video, how it ended):")
    for video, end_reason, connections in conn.execute(OUTCOMES_SQL).fetchall():
        print(f"  {'video   ' if video else 'no video'}  {end_reason:<16} {connections:,}")

    events, signatures = conn.execute(UNCATEGORIZED_SQL).fetchone()
    print(f"Uncategorized client warn/error events: {events:,} ({signatures:,} different signatures)")

    processed, waiting = conn.execute(SESSIONS_SQL).fetchone()
    print(f"Sessions processed: {processed:,}; not processed yet (still open, or new events since): {waiting:,}")

    print("Last rounds:")
    for started_at, status, sessions, took, error in conn.execute(LAST_ROUNDS_SQL).fetchall():
        seconds = f"{took.total_seconds():.1f} s" if took is not None else "? s (no finish time recorded)"
        line = f"  {started_at:%Y-%m-%d %H:%M}  {status:<7} {sessions:,} sessions in {seconds}"
        print(line + (f"  ({error})" if error else ""))
