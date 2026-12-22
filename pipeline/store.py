# Picks up sessions and writes their results to the derived tables. Called by __main__.py.
#
# Several pipelines can run at once. Each picks up its own sessions in processed_sessions:
# round_id says which round has a session, picked_up_at when it took it. Only that round
# may save the session, and saving sets processed_at in the same transaction.

from datetime import timedelta

from pipeline import classify, config, read, rules

START_ROUND_SQL = """
INSERT INTO pipeline_rounds (status)
VALUES ('running')
RETURNING round_id
"""

FINISH_ROUND_SQL = """
UPDATE pipeline_rounds
SET status = %(status)s,
    finished_at = now(),
    error = %(error)s
WHERE round_id = %(round_id)s
"""

# Saved in the same transaction as the batch, so the count is exact.
COUNT_SAVED_SQL = """
UPDATE pipeline_rounds
SET sessions = sessions + %(saved)s
WHERE round_id = %(round_id)s
"""

# One statement, so two pipelines never get the same session. A session with no row is
# new: it is added with what this round found. A session that has a row is taken when:
# - it is not saved since its last pickup, and was given back (picked_up_at null) or its
#   pipeline did not save it within CLAIM_TIMEOUT_MINUTES (it stopped), or
# - it was saved, and differs from what this round found (not saved by another pipeline
#   in the meantime).
# Never a session saved with newer rules than this pipeline has.
PICK_SQL = """
INSERT INTO processed_sessions AS p (
    session_id, last_event_at, event_count, end_reason, stats_count, last_stats_at,
    rules_version, round_id, picked_up_at
)
SELECT
    session_id, last_event_at, event_count, end_reason, stats_count, last_stats_at,
    %(rules_version)s, %(round_id)s, now()
FROM unnest(
    %(session_id)s::UUID[],
    %(last_event_at)s::TIMESTAMPTZ[],
    %(event_count)s::INT8[],
    %(end_reason)s::TEXT[],
    %(stats_count)s::INT8[],
    %(last_stats_at)s::TIMESTAMPTZ[]
) AS found(session_id, last_event_at, event_count, end_reason, stats_count, last_stats_at)
ON CONFLICT (session_id) DO UPDATE
SET round_id = excluded.round_id,
    picked_up_at = excluded.picked_up_at
WHERE p.rules_version <= excluded.rules_version
  -- Never a saved session whose raw data expired (see READY_SESSIONS_SQL).
  AND (p.processed_at IS NULL
       OR (excluded.event_count >= p.event_count AND excluded.stats_count >= p.stats_count))
  AND CASE
        WHEN p.picked_up_at IS NULL OR p.processed_at IS NULL
            OR p.processed_at < p.picked_up_at
            THEN p.picked_up_at IS NULL OR p.picked_up_at < now() - %(claim_timeout)s
        ELSE (p.last_event_at, p.event_count, p.rules_version, p.stats_count)
            <> (excluded.last_event_at, excluded.event_count, excluded.rules_version, excluded.stats_count)
            OR p.last_stats_at IS DISTINCT FROM excluded.last_stats_at
      END
RETURNING session_id
"""

# Keep only the sessions this round still has, and mark them saved.
MARK_SAVED_SQL = """
UPDATE processed_sessions AS p
SET last_event_at = saved.last_event_at,
    event_count = saved.event_count,
    end_reason = saved.end_reason,
    stats_count = saved.stats_count,
    last_stats_at = saved.last_stats_at,
    rules_version = %(rules_version)s,
    processed_at = now()
FROM unnest(
    %(session_id)s::UUID[],
    %(last_event_at)s::TIMESTAMPTZ[],
    %(event_count)s::INT8[],
    %(end_reason)s::TEXT[],
    %(stats_count)s::INT8[],
    %(last_stats_at)s::TIMESTAMPTZ[]
) AS saved(session_id, last_event_at, event_count, end_reason, stats_count, last_stats_at)
WHERE p.session_id = saved.session_id
  AND p.round_id = %(round_id)s
  AND p.rules_version <= %(rules_version)s
RETURNING p.session_id
"""

# Give back sessions after a failed batch: picked_up_at = null, so any round takes them
# at once. Only this round's own, unsaved sessions.
RELEASE_SQL = """
UPDATE processed_sessions
SET picked_up_at = NULL
WHERE session_id = ANY(%(ids)s::UUID[])
  AND round_id = %(round_id)s
  AND (processed_at IS NULL OR processed_at < picked_up_at)
"""

DELETE_SQL = (
    "DELETE FROM client_events WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM client_connection_summary WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM connection_stats WHERE session_id = ANY(%(ids)s::UUID[])",
    "DELETE FROM sessions WHERE session_id = ANY(%(ids)s::UUID[])",
)

# Every organization, deleted ones too, so old sessions keep their name.
ORGANIZATIONS_SQL = f"""
UPSERT INTO organizations (org_id, name, internal, deleted)
SELECT id, name, name = ANY(%(internal)s::STRING[]), deleted_at IS NOT NULL
FROM {config.ORGS_TABLE}
"""

# Saved sessions with no sessions row (saved by older rules, raw events since expired) or not ended when saved.
SESSIONS_TO_REFRESH_SQL = """
SELECT p.session_id, x.session_id IS NULL AS missing, x.started_at
FROM processed_sessions p
LEFT JOIN sessions x ON x.session_id = p.session_id
WHERE p.processed_at IS NOT NULL AND (x.session_id IS NULL OR x.ended_at IS NULL)
"""

# Fills auth_type for connections saved before that column existed.
AUTH_TYPES_SQL = f"""
UPDATE client_connection_summary AS o
SET auth_type = r.auth_type::STRING
FROM {config.CONNECTIONS_TABLE} AS r
WHERE o.session_id = ANY(%(ids)s::UUID[]) AND r.id = o.connection_id
"""

# Columns and SQL types of each table, as in database/setup.sql.
CONNECTION_COLUMNS = {
    "connection_id": "UUID",
    "session_id": "UUID",
    "started_at": "TIMESTAMPTZ",
    "connected_at": "TIMESTAMPTZ",
    "ice_gathering_complete_at": "TIMESTAMPTZ",
    "first_decode_at": "TIMESTAMPTZ",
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
    "reconnect_count": "INT8",
    "user_agent": "TEXT",
    "device_type": "TEXT",
    "os_name": "TEXT",
    "browser_name": "TEXT",
    "browser_engine": "TEXT",
    "auth_type": "TEXT",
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

SESSION_COLUMNS = {
    "session_id": "UUID",
    "org_id": "UUID",
    "started_at": "TIMESTAMPTZ",
    "ended_at": "TIMESTAMPTZ",
    "host_end_reason": "TEXT",
}

STATS_COLUMNS = {
    "connection_id": "UUID",
    "session_id": "UUID",
    "metric": "TEXT",
    "readings": "INT8",
    "median": "FLOAT8",
    "first_ts": "TIMESTAMPTZ",
    "last_ts": "TIMESTAMPTZ",
}

# What the round found about each session (read.ReadySession).
FOUND_COLUMNS = read.ReadySession._fields


def start_round(conn):
    return conn.execute(START_ROUND_SQL).fetchone()[0]


def finish_round(conn, round_id, status, error=None):
    parameters = {"round_id": round_id, "status": status, "error": error}
    conn.execute(FINISH_ROUND_SQL, parameters)


# Pick up the ready sessions no other pipeline has. Returns the ones this round got.
# The caller commits at once, so the other pipelines see them as taken.
def pick_sessions(conn, ready_sessions, round_id):
    parameters = session_parameters(ready_sessions, round_id)
    parameters["claim_timeout"] = timedelta(minutes=config.CLAIM_TIMEOUT_MINUTES)
    picked = {row[0] for row in conn.execute(PICK_SQL, parameters)}
    return [session for session in ready_sessions if session.session_id in picked]


# Replace the results of the sessions this round still has, and mark them saved.
# A session another round took over (after CLAIM_TIMEOUT_MINUTES) is left alone.
# The caller commits, so readers never see a mix. Returns (sessions, connections, events) saved.
def save_sessions(conn, batch, client_events, outcomes, stats, sessions, round_id):
    parameters = session_parameters(batch, round_id)
    saved = {row[0] for row in conn.execute(MARK_SAVED_SQL, parameters)}

    for sql in DELETE_SQL:
        conn.execute(sql, {"ids": list(saved)})
    client_events = [row for row in client_events if row["session_id"] in saved]
    outcomes = [row for row in outcomes if row["session_id"] in saved]
    stats = [row for row in stats if row["session_id"] in saved]
    sessions = [row for row in sessions if row["session_id"] in saved]
    insert_rows(conn, "client_events", EVENT_COLUMNS, client_events)
    insert_rows(conn, "client_connection_summary", CONNECTION_COLUMNS, outcomes)
    insert_rows(conn, "connection_stats", STATS_COLUMNS, stats)
    insert_rows(conn, "sessions", SESSION_COLUMNS, sessions)

    conn.execute(COUNT_SAVED_SQL, {"saved": len(saved), "round_id": round_id})
    return len(saved), len(outcomes), len(client_events)


# Copy the organizations. Add the missing sessions rows of saved sessions (and fill their connections'
# auth_type), and update those whose host session ended (or appeared) since. The caller commits.
# Returns how many sessions rows changed.
# Renames sessions.end_reason to host_end_reason in a database made before; keeps every row.
# Run by just setup, because CockroachDB allows no ALTER TABLE inside a DO block of setup.sql.
def rename_old_columns(conn):
    old = conn.execute(
        "SELECT 1 FROM information_schema.columns WHERE table_catalog = current_database()"
        " AND table_name = 'sessions' AND column_name = 'end_reason'"
    ).fetchone()
    if old:
        conn.execute("ALTER TABLE sessions RENAME COLUMN end_reason TO host_end_reason")
    conn.commit()


def refresh_from_hosts(conn):
    conn.execute(ORGANIZATIONS_SQL, {"internal": config.INTERNAL_ORGS})
    saved = conn.execute(SESSIONS_TO_REFRESH_SQL).fetchall()
    hosts = read.read_host_sessions(conn, [session_id for session_id, _, _ in saved])
    missing = [session_id for session_id, is_missing, _ in saved if is_missing]
    rows = [
        classify.session_row(session_id, hosts.get(session_id))
        for session_id, is_missing, started_at in saved
        if is_missing
        or (session_id in hosts and (hosts[session_id]["ended_at"] or not started_at))
    ]
    insert_rows(conn, "sessions", SESSION_COLUMNS, rows, "UPSERT")
    if missing:
        conn.execute(AUTH_TYPES_SQL, {"ids": missing})
    return len(rows)


# Give back the sessions of a batch that failed.
def release_sessions(conn, batch, round_id):
    parameters = {
        "ids": [session.session_id for session in batch],
        "round_id": round_id,
    }
    conn.execute(RELEASE_SQL, parameters)


# What the round found about each session, as SQL parameters: one list per column.
def session_parameters(sessions, round_id):
    parameters = {
        name: [getattr(session, name) for session in sessions] for name in FOUND_COLUMNS
    }
    parameters["round_id"] = round_id
    parameters["rules_version"] = rules.RULES_VERSION
    return parameters


# Insert all rows in one statement: one array per column, unnest turns them into rows.
def insert_rows(conn, table, columns, rows, verb="INSERT"):
    if not rows:
        return

    names = ", ".join(columns)
    arrays = ", ".join(
        f"%({name})s::{sql_type}[]" for name, sql_type in columns.items()
    )
    sql = f"""
        {verb} INTO {table} ({names})
        SELECT {names}
        FROM unnest({arrays}) AS new_rows({names})
    """

    parameters = {name: [row[name] for row in rows] for name in columns}
    conn.execute(sql, parameters)
