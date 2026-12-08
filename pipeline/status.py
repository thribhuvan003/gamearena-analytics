"""Prints what the pipeline has done (just status). Only reads."""

from pipeline import config, read, rules

OUTCOMES_SQL = "SELECT outcome, count(*) FROM client_outcomes GROUP BY 1 ORDER BY 2 DESC"

# Errors that no rule names yet. They are counted as errors all the same.
UNCATEGORIZED_SQL = "SELECT count(*), count(DISTINCT signature) FROM client_events WHERE kind = 'error' AND category = 'uncategorized'"

PROCESSED_SQL = "SELECT count(*), count(*) FILTER (WHERE rules_version <> %(rules_version)s) FROM processed_sessions"

# Sessions that are new or got events since they were classified, ready or not.
NEW_OR_CHANGED_SQL = f"""
SELECT s.session_id
FROM (SELECT session_id, count(*) AS event_count, max(recorded_at) AS last_event_at
      FROM {config.EVENTS_TABLE}
      WHERE recorded_at <= now()
      GROUP BY session_id) s
LEFT JOIN processed_sessions p ON p.session_id = s.session_id
WHERE p.session_id IS NULL OR s.event_count <> p.event_count OR s.last_event_at <> p.last_event_at
"""

# The last 5 rounds that processed something or failed, with how long each took.
LAST_ROUNDS_SQL = """
SELECT started_at, status, sessions, finished_at - started_at AS took, error
FROM pipeline_rounds
WHERE sessions > 0 OR status <> 'ok'
ORDER BY started_at DESC
LIMIT 5
"""


def show_status(conn):
    print("Client connections by outcome:")
    for outcome, connections in conn.execute(OUTCOMES_SQL).fetchall():
        print(f"  {outcome:<32} {connections:,}")

    events, signatures = conn.execute(UNCATEGORIZED_SQL).fetchone()
    print(f"Errors no specific rule names yet: {events:,} ({signatures:,} different signatures)")

    processed, old_rules = conn.execute(PROCESSED_SQL, {"rules_version": rules.RULES_VERSION}).fetchone()
    ready = {session.session_id for session in read.find_ready_sessions(conn, full=True)}
    new_or_changed = {session_id for (session_id,) in conn.execute(NEW_OR_CHANGED_SQL)}
    print(f"Sessions processed: {processed:,} ({old_rules:,} with older rules)")
    print(f"Sessions ready to classify: {len(ready):,}; still open or just ended: {len(new_or_changed - ready):,}")

    print("Last rounds:")
    for started_at, status, sessions, took, error in conn.execute(LAST_ROUNDS_SQL).fetchall():
        seconds = f"{took.total_seconds():.1f} s" if took is not None else "? s (no finish time recorded)"
        line = f"  {started_at:%Y-%m-%d %H:%M}  {status:<7} {sessions:,} sessions in {seconds}"
        print(line + (f"  ({error})" if error else ""))
