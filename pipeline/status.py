"""Show what the pipeline has done and what is waiting (just status). Only reads."""

from pipeline import config, read, rules

OUTCOMES_SQL = """
SELECT outcome, count(*)
FROM client_outcomes
GROUP BY outcome
ORDER BY count(*) DESC
"""

# Errors that no rule names yet. They are counted as errors all the same.
UNCATEGORIZED_SQL = """
SELECT count(*), count(DISTINCT signature)
FROM client_events
WHERE kind = 'error' AND category = 'uncategorized'
"""

PROCESSED_SQL = """
SELECT count(*), count(*) FILTER (WHERE rules_version <> %(rules_version)s)
FROM processed_sessions
"""

# Sessions that are new or got events since they were classified, ready or not.
NEW_OR_CHANGED_SQL = f"""
WITH raw_sessions AS (
    SELECT
        session_id,
        count(*) AS event_count,
        max(recorded_at) AS last_event_at
    FROM {config.EVENTS_TABLE}
    WHERE recorded_at <= now()
    GROUP BY session_id
)
SELECT r.session_id
FROM raw_sessions r
LEFT JOIN processed_sessions p ON p.session_id = r.session_id
WHERE p.session_id IS NULL
   OR r.event_count <> p.event_count
   OR r.last_event_at <> p.last_event_at
"""

# The last 5 rounds that processed something or did not succeed.
LAST_ROUNDS_SQL = """
SELECT started_at, status, sessions, finished_at - started_at AS took, error
FROM pipeline_rounds
WHERE sessions > 0 OR status <> 'ok'
ORDER BY started_at DESC
LIMIT 5
"""


def show_status(conn):
    """Print the outcomes, the sessions that wait and the last rounds."""
    print("Client connections by outcome:")
    for outcome, connections in conn.execute(OUTCOMES_SQL).fetchall():
        print(f"  {outcome:<32} {connections:,}")

    events, signatures = conn.execute(UNCATEGORIZED_SQL).fetchone()
    print(
        f"Errors no specific rule names yet: {events:,} "
        f"({signatures:,} different signatures)"
    )

    parameters = {"rules_version": rules.RULES_VERSION}
    processed, old_rules = conn.execute(PROCESSED_SQL, parameters).fetchone()
    print(f"Sessions processed: {processed:,} ({old_rules:,} with older rules)")

    ready_sessions = read.find_ready_sessions(conn, full=True)
    ready = {session.session_id for session in ready_sessions}
    new_or_changed = {row[0] for row in conn.execute(NEW_OR_CHANGED_SQL)}
    print(f"Sessions ready to classify: {len(ready):,}")
    print(f"Sessions still open or just ended: {len(new_or_changed - ready):,}")

    print("Last rounds:")
    rounds = conn.execute(LAST_ROUNDS_SQL).fetchall()
    for started_at, status, sessions, took, error in rounds:
        if took is None:
            seconds = "? s (no finish time recorded)"
        else:
            seconds = f"{took.total_seconds():.1f} s"

        line = f"  {started_at:%Y-%m-%d %H:%M}  {status:<7} "
        line += f"{sessions:,} sessions in {seconds}"
        if error:
            line += f"  ({error})"
        print(line)
