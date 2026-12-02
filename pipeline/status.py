# status.py: prints what the pipeline has done (just status). Only reads, never changes anything. Used by pipeline/__main__.py status_command.

from pipeline import config, rules

# Client connections by outcome.
OUTCOMES_SQL = "SELECT outcome, count(*) FROM client_outcomes GROUP BY 1 ORDER BY 2 DESC"

# Errors no specific rule names yet (still errors, still counted).
UNCATEGORIZED_SQL = "SELECT count(*), count(DISTINCT signature) FROM client_events WHERE kind = 'error' AND category = 'uncategorized'"

# Sessions processed; sessions whose events changed or are new since (not ready yet, or waiting for the next run); sessions on older rules.
SESSIONS_SQL = f"""
SELECT (SELECT count(*) FROM processed_sessions),
       (SELECT count(*) FROM (SELECT session_id, count(*) AS events, max(recorded_at) AS last_event_at FROM {config.EVENTS_TABLE}
                              WHERE session_id IS NOT NULL GROUP BY session_id) s
        LEFT JOIN processed_sessions p ON p.session_id = s.session_id
        WHERE p.session_id IS NULL OR s.events <> p.event_count OR s.last_event_at <> p.last_event_at),
       (SELECT count(*) FROM processed_sessions WHERE rules_version <> %(rules_version)s)
"""

# The last 5 rounds that processed something or failed, with how long each took.
LAST_ROUNDS_SQL = """
SELECT started_at, status, sessions, finished_at - started_at AS took, error
FROM pipeline_rounds
WHERE sessions > 0 OR status <> 'ok'
ORDER BY started_at DESC
LIMIT 5
"""


def show_status(conn):                                       # Prints outcomes, uncategorized errors, sessions waiting and the last 5 rounds. Called by status_command
    print("Client connections by outcome:")
    for outcome, connections in conn.execute(OUTCOMES_SQL).fetchall():
        print(f"  {outcome:<32} {connections:,}")

    events, signatures = conn.execute(UNCATEGORIZED_SQL).fetchone()
    print(f"Errors no specific rule names yet: {events:,} ({signatures:,} different signatures)")

    processed, waiting, old_rules = conn.execute(SESSIONS_SQL, {"rules_version": rules.RULES_VERSION}).fetchone()
    print(f"Sessions processed: {processed:,}; new or changed since (open, or waiting for the next run): {waiting:,}; on older rules: {old_rules:,}")

    print("Last rounds:")
    for started_at, status, sessions, took, error in conn.execute(LAST_ROUNDS_SQL).fetchall():
        seconds = f"{took.total_seconds():.1f} s" if took is not None else "? s (no finish time recorded)"
        line = f"  {started_at:%Y-%m-%d %H:%M}  {status:<7} {sessions:,} sessions in {seconds}"
        print(line + (f"  ({error})" if error else ""))
