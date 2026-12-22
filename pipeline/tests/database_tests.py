# Runs the whole pipeline on a small test database and checks the saved rows (just test-db).
#
# Needs the local cockroachdb container. Every run makes two new databases and a user with
# random names, and deletes only those. The real telemetry is never opened.
#
# Most tests end with database/check.sql, so the Python rules and the separate SQL rules
# must agree on their events.

import argparse
import itertools
import json
import os
import subprocess
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock
from uuid import uuid4

RUN = uuid4().hex[:12]
SOURCE, DERIVED, RESTRICTED_USER = (
    f"gamearena_test_source_{RUN}",
    f"gamearena_test_derived_{RUN}",
    f"gamearena_test_user_{RUN}",
)
EVENTS, CONNECTIONS, STATS, HOSTS, ORGS = (
    f"{SOURCE}.public.session_telemetry_events",
    f"{SOURCE}.public.session_client_connections",
    f"{SOURCE}.public.session_telemetry_stats",
    f"{SOURCE}.public.host_sessions",
    f"{SOURCE}.public.third_party_organization",
)

# Set before the pipeline is imported, because config.py reads them then.
# Other ANALYTICS_* settings must not reach these tests.
for name in [name for name in os.environ if name.startswith("ANALYTICS_")]:
    del os.environ[name]
os.environ.update(
    ANALYTICS_DB_NAME=DERIVED,
    ANALYTICS_EVENTS_TABLE=EVENTS,
    ANALYTICS_CONNECTIONS_TABLE=CONNECTIONS,
    ANALYTICS_STATS_TABLE=STATS,
    ANALYTICS_HOST_SESSIONS_TABLE=HOSTS,
    ANALYTICS_ORGS_TABLE=ORGS,
    ANALYTICS_WAIT_SECONDS="1",
)

import psycopg
from psycopg.rows import dict_row

from pipeline import __main__ as pipeline, config, db, read, rules, status, store

ROOT = Path(__file__).parents[2]
SYSTEM_EVENTS = (
    "client_connected",
    "client_reconnected",
    "client_disconnected",
    "session_ended",
    "ws_error",
)
VANISHED = "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"
SOURCE_TABLES = f"""
CREATE TABLE {EVENTS} (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL,
    connection_id UUID,
    connection_role STRING,
    source STRING NOT NULL,
    event_type STRING NOT NULL,
    level STRING NOT NULL,
    message STRING,
    payload JSONB,
    recorded_at TIMESTAMPTZ NOT NULL,
    INDEX (session_id, recorded_at),
    INDEX (recorded_at)
);
CREATE TABLE {CONNECTIONS} (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    user_agent STRING NOT NULL,
    auth_type STRING DEFAULT 'external',
    INDEX (session_id)
);
CREATE TABLE {HOSTS} (
    id UUID PRIMARY KEY,
    org_id UUID,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    end_reason STRING
);
CREATE TABLE {ORGS} (
    id UUID PRIMARY KEY,
    name STRING NOT NULL,
    deleted_at TIMESTAMPTZ
);
CREATE TABLE {STATS} (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL,
    connection_id UUID,
    source STRING NOT NULL,
    samples JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    INDEX (session_id),
    INDEX (created_at)
);
"""
test_db = None  # the connection the tests write and read with


def setUpModule():
    global test_db
    config.check_local_docker()
    with psycopg.connect(
        host=config.DB_HOST,
        port=config.DB_PORT,
        user=config.DB_USER,
        dbname="defaultdb",
        autocommit=True,
    ) as admin:
        for database in (SOURCE, DERIVED):
            admin.execute(f"CREATE DATABASE {database}")  # fails if it already exists
        admin.execute(SOURCE_TABLES)
    test_db = psycopg.connect(
        host=config.DB_HOST,
        port=config.DB_PORT,
        user=config.DB_USER,
        dbname=DERIVED,
        autocommit=True,
        row_factory=dict_row,
    )
    test_db.execute((ROOT / "database/setup.sql").read_text(encoding="utf-8"))


def tearDownModule():
    for database in (SOURCE, DERIVED):
        test_db.execute(f"DROP DATABASE {database} CASCADE")
    test_db.execute(f"DROP USER IF EXISTS {RESTRICTED_USER}")
    test_db.close()


# Return one raw event.
#
# The server logs SYSTEM_EVENTS. The client sends the others, with their name in the
# payload.
def make_event(
    session,
    connection,
    minutes_ago,
    event,
    level="info",
    message=None,
    payload=None,
    **fields,
):
    by_system = event in SYSTEM_EVENTS
    return {
        "session_id": session,
        "connection_id": connection,
        "connection_role": "client" if connection else None,
        "source": "system" if by_system else "client",
        "event_type": event if by_system else "custom",
        "level": level,
        "message": message,
        "payload": json.dumps(
            payload if by_system or payload is not None else {"event": event, **fields}
        ),
        "recorded_at": datetime.now(timezone.utc) - timedelta(minutes=minutes_ago),
    }


def add_events(events):
    rows = json.dumps(events, default=str)
    test_db.execute(
        f"""
        INSERT INTO {EVENTS} (
            session_id, connection_id, connection_role, source, event_type,
            level, message, payload, recorded_at
        )
        SELECT
            (e->>'session_id')::UUID,
            (e->>'connection_id')::UUID,
            e->>'connection_role',
            e->>'source',
            e->>'event_type',
            e->>'level',
            e->>'message',
            (e->>'payload')::JSONB,
            (e->>'recorded_at')::TIMESTAMPTZ
        FROM jsonb_array_elements(%s::JSONB) AS e
        """,
        [rows],
    )


# Save the host session of a session: its organization, start an hour ago, end (None = not ended).
def add_host(session, org, end_reason, ended=True):
    test_db.execute(
        f"INSERT INTO {HOSTS} VALUES (%s, %s, now() - INTERVAL '1 hour', %s, %s)",
        [session, org, datetime.now(timezone.utc) if ended else None, end_reason],
    )


# The saved sessions rows, by session.
def sessions_rows():
    rows = test_db.execute("SELECT * FROM sessions").fetchall()
    return {row["session_id"]: row for row in rows}


# Save a session of one client and return its (session, connection).
#
# It lasts 10 minutes, has video, and has these errors 5 minutes before its end.
def add_session(ended_minutes_ago=60, errors=()):
    session, connection = uuid4(), uuid4()
    end = ended_minutes_ago
    add_events(
        [
            make_event(session, connection, end + 10, "client_connected"),
            make_event(session, connection, end + 9, "media.first_decode"),
            *[make_event(session, connection, end + 5, **error) for error in errors],
            make_event(session, connection, end, "client_disconnected"),
            make_event(session, None, end, "session_ended"),
        ]
    )
    test_db.execute(
        f"INSERT INTO {CONNECTIONS} VALUES (%s, %s, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0.0.0 Safari/537.36')",
        [connection, session],
    )
    return session, connection


# Add one raw stats row: readings `seconds` apart starting `minutes_ago`, e.g. fps=[60, 30].
def add_stats(session, connection, minutes_ago, source="client", **metrics):
    start = (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).timestamp()
    size = max(len(values) for values in metrics.values())
    samples = {"ts": [(start + second) * 1000 for second in range(size)], **metrics}
    test_db.execute(
        f"INSERT INTO {STATS} (session_id, connection_id, source, samples) VALUES (%s, %s, %s, %s)",
        [session, connection, source, json.dumps(samples)],
    )


def stats_of(connection):
    rows = test_db.execute(
        "SELECT metric, readings, median FROM connection_stats WHERE connection_id = %s",
        [connection],
    )
    return {row["metric"]: (row["readings"], row["median"]) for row in rows}


WEBRTC_FAILED = {
    "event": "webrtc.connection.state",
    "state": "failed",
    "level": "error",
}
WEBSOCKET_LOST = {"event": "ws_error", "level": "warn", "message": VANISHED}


# One round of the pipeline in this process. Returns the number of sessions it classified.
def run_round(full=False):
    with db.connect() as conn:
        return pipeline.run_one_round(conn, None, full)


# Make every unsaved pickup older than the claim timeout, as if its pipeline stopped long ago.
def let_pickups_run_out():
    test_db.execute("""
        UPDATE processed_sessions
        SET picked_up_at = picked_up_at - INTERVAL '1 day'
        WHERE processed_at IS NULL OR processed_at < picked_up_at
        """)


def round_statuses():
    return [
        row["status"]
        for row in test_db.execute(
            "SELECT status FROM pipeline_rounds ORDER BY started_at"
        )
    ]


# Start the real command in its own process.
def start_pipeline(*arguments, **settings):
    return subprocess.Popen(
        [sys.executable, "-u", "-m", "pipeline", "run", *arguments],
        cwd=ROOT,
        text=True,
        encoding="utf-8",
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env={**os.environ, "PYTHONIOENCODING": "utf-8", **settings},
    )


def outcome_of(connection):
    return test_db.execute(
        "SELECT * FROM client_connection_summary WHERE connection_id = %s", [connection]
    ).fetchone()


def count(table):
    return test_db.execute(f"SELECT count(*) AS rows FROM {table}").fetchone()["rows"]


def wait_until(is_true, seconds=30):
    deadline = time.monotonic() + seconds
    while not is_true():
        if time.monotonic() > deadline:
            raise AssertionError(f"Did not happen within {seconds} seconds")
        time.sleep(0.2)


class PipelineOnADatabase(unittest.TestCase):
    def setUp(self):
        for table in (
            "client_events",
            "client_connection_summary",
            "connection_stats",
            "sessions",
            "organizations",
            "processed_sessions",
            "pipeline_rounds",
            EVENTS,
            CONNECTIONS,
            STATS,
            HOSTS,
            ORGS,
        ):
            test_db.execute(f"DELETE FROM {table} WHERE true")

    # Run database/check.sql and check_stats.sql and return their numbers.
    def assert_check_sql_finds_nothing(self):
        numbers = {}
        sql = (ROOT / "database/check.sql").read_text(encoding="utf-8")
        sql = (
            sql.replace("gamearena_analytics.public.session_telemetry_events", EVENTS)
            .replace("gamearena_source.public.session_client_connections", CONNECTIONS)
            .replace("gamearena_analytics.public.session_telemetry_stats", STATS)
            .replace("gamearena_source.public.host_sessions", HOSTS)
            .replace("gamearena_source.public.third_party_organization", ORGS)
        )
        cursor = test_db.execute(sql)
        while True:
            numbers.update(cursor.fetchone() or {})
            if not cursor.nextset():
                break
        numbers.update(status.check_stats(test_db))
        for name, value in numbers.items():
            if name.endswith(("_missing", "_extra", "_wrong", "changed_since")):
                self.assertEqual(
                    value, 0, f"{name} in database/check.sql or check_stats.sql"
                )
        return numbers

    # Which sessions are ready

    def test_the_last_session_is_classified_when_telemetry_stops(self):
        _, connection = add_session(
            ended_minutes_ago=15
        )  # nothing at all is logged after it
        self.assertEqual(run_round(), 1)
        self.assertEqual(outcome_of(connection)["outcome"], "completed_without_errors")
        self.assert_check_sql_finds_nothing()

    def test_an_open_session_waits_until_it_ended_or_was_quiet_for_two_hours(self):
        session, connection, quiet = uuid4(), uuid4(), uuid4()
        add_session(ended_minutes_ago=5)  # ended, but not yet quiet for 10 minutes
        add_events(
            [
                make_event(session, connection, 90, "client_connected"),
                make_event(quiet, uuid4(), 130, "client_connected"),
            ]
        )
        self.assertEqual(run_round(), 1)
        self.assertEqual(
            test_db.execute(
                "SELECT session_id, end_reason FROM processed_sessions"
            ).fetchall(),
            [{"session_id": quiet, "end_reason": "inactive"}],
        )
        add_events(
            [
                make_event(session, connection, 20, "client_disconnected"),
                make_event(session, None, 20, "session_ended"),
            ]
        )
        self.assertEqual(run_round(), 1)
        self.assertIsNotNone(outcome_of(connection)["disconnected_at"])
        self.assert_check_sql_finds_nothing()

    def test_future_dates_change_nothing(self):
        session, connection = add_session()
        a_year = 60 * 24 * 365
        add_events(
            [
                make_event(session, connection, -a_year, **event)
                for event in (
                    {"event": "client_reconnected"},
                    {"event": "client_disconnected"},
                    {"event": "media.first_decode"},
                    WEBRTC_FAILED,
                )
            ]
        )
        open_session = uuid4()
        add_events([make_event(open_session, uuid4(), 1, "client_connected")])
        self.assertEqual(run_round(), 1)
        outcome = outcome_of(connection)
        self.assertEqual(
            (outcome["outcome"], outcome["reconnect_count"], outcome["error_count"]),
            ("completed_without_errors", 0, 0),
        )
        self.assertAlmostEqual(
            (outcome["disconnected_at"] - outcome["connected_at"]).total_seconds(),
            600,
            delta=1,
        )
        _, later = add_session(ended_minutes_ago=30)
        self.assertEqual(run_round(), 1)
        self.assertIsNotNone(outcome_of(later))
        self.assert_check_sql_finds_nothing()

    # Late events and classifying again

    def test_a_late_error_replaces_the_result_and_can_change_the_type(self):
        session, connection = add_session(errors=[WEBSOCKET_LOST])
        run_round()
        before = outcome_of(connection)
        self.assertEqual((before["error_type"], before["error_count"]), ("ws_error", 1))
        add_events([make_event(session, connection, 62, **WEBRTC_FAILED)])
        self.assertEqual(run_round(), 1)
        after = outcome_of(connection)
        self.assertEqual(
            (after["error_type"], after["error_count"]),
            ("webrtc_state_failed", 2),
        )
        self.assertEqual(after["first_error_at"], before["first_error_at"])
        self.assertEqual(
            (
                count("client_connection_summary"),
                count("client_events"),
                count("processed_sessions"),
            ),
            (1, 2, 1),
        )  # both errors are kept
        self.assert_check_sql_finds_nothing()

    def test_a_very_late_event_is_found_by_the_full_compare(self):
        old_session, old_connection = add_session(ended_minutes_ago=60 * 72)
        add_session()
        run_round()
        add_events(
            [make_event(old_session, old_connection, 60 * 72 + 5, **WEBRTC_FAILED)]
        )
        self.assertEqual(
            run_round(), 0
        )  # older than the 24 hours a normal round looks at
        self.assertEqual(run_round(full=True), 1)
        self.assertEqual(outcome_of(old_connection)["error_count"], 1)
        self.assert_check_sql_finds_nothing()

    def test_an_event_that_arrives_between_finding_and_reading_is_not_lost(self):
        session, connection = add_session()
        read_events = read.read_events

        def read_after_a_new_event(conn, session_ids):
            add_events([make_event(session, connection, 65, **WEBRTC_FAILED)])
            return read_events(conn, session_ids)

        with mock.patch.object(read, "read_events", read_after_a_new_event):
            run_round()
        self.assertEqual(
            run_round(), 1
        )  # the saved count is the one from before, so the session is seen as changed
        self.assertEqual(run_round(), 0)
        self.assertEqual(
            (outcome_of(connection)["error_count"], count("client_events")), (1, 1)
        )
        self.assert_check_sql_finds_nothing()

    def test_new_rules_classify_everything_again_without_doubles(self):
        add_session(errors=[WEBRTC_FAILED])
        add_session(ended_minutes_ago=60 * 72)
        self.assertEqual((run_round(), run_round()), (2, 0))
        with mock.patch.object(rules, "RULES_VERSION", rules.RULES_VERSION + 1):
            self.assertEqual((run_round(), run_round()), (2, 0))
        self.assertEqual(
            (
                count("client_connection_summary"),
                count("client_events"),
                count("processed_sessions"),
            ),
            (2, 1, 2),
        )
        self.assert_check_sql_finds_nothing()

    def test_a_session_whose_oldest_raw_events_expired_keeps_its_rows(self):
        session, connection = add_session(errors=[WEBRTC_FAILED])
        self.assertEqual(run_round(), 1)
        saved = outcome_of(connection), count("client_events")
        test_db.execute(
            f"DELETE FROM {EVENTS} WHERE session_id = %s AND recorded_at = "
            f"(SELECT min(recorded_at) FROM {EVENTS} WHERE session_id = %s)",
            [session, session],
        )
        with mock.patch.object(rules, "RULES_VERSION", rules.RULES_VERSION + 1):
            self.assertEqual((run_round(), run_round(full=True)), (0, 0))
        self.assertEqual((outcome_of(connection), count("client_events")), saved)
        self.assertEqual(test_db.execute(status.EXPIRED_SQL).fetchone()["count"], 1)

    # Organizations and host sessions

    def test_sessions_and_organizations_come_from_the_host_tables(self):
        client, own = uuid4(), uuid4()
        test_db.execute(
            f"INSERT INTO {ORGS} VALUES (%s, 'Org A', NULL), (%s, 'Gamearena', now())",
            [client, own],
        )
        with_org, internal, without_org, still_open, no_host = (
            add_session()[0] for _ in range(5)
        )
        add_host(with_org, client, "Manually by - Someone")
        add_host(internal, own, "Ended by user")
        add_host(without_org, None, "Not in use")
        add_host(still_open, client, None, ended=False)
        self.assertEqual(run_round(), 5)

        rows = sessions_rows()
        self.assertEqual(
            [
                (rows[s]["org_id"], rows[s]["host_end_reason"])
                for s in (with_org, internal, without_org, still_open, no_host)
            ],
            [
                (client, "manual"),
                (own, "ended_by_user"),
                (None, "not_in_use"),
                (client, "unknown"),
                (None, "unknown"),
            ],
        )
        self.assertIsNone(rows[still_open]["ended_at"])
        self.assertIsNone(rows[no_host]["started_at"])
        organizations = test_db.execute(
            "SELECT name, internal, deleted FROM organizations ORDER BY name"
        ).fetchall()
        self.assertEqual(
            [tuple(row.values()) for row in organizations],
            [("Gamearena", True, True), ("Org A", False, False)],
        )
        self.assert_check_sql_finds_nothing()

    def test_a_session_saved_before_its_host_ended_gets_its_end(self):
        session, _ = add_session()
        add_host(session, None, None, ended=False)
        self.assertEqual(run_round(), 1)
        test_db.execute(
            f"UPDATE {HOSTS} SET ended_at = now(), end_reason = 'Device deleted' WHERE id = %s",
            [session],
        )
        self.assertEqual(run_round(), 0)
        row = sessions_rows()[session]
        self.assertIsNotNone(row["ended_at"])
        self.assertEqual(row["host_end_reason"], "device_deleted")
        self.assert_check_sql_finds_nothing()

        # Saved by older rules, raw events expired since: the round still gives it its row and auth type.
        test_db.execute("DELETE FROM sessions WHERE true")
        test_db.execute(
            "UPDATE client_connection_summary SET auth_type = NULL WHERE true"
        )
        self.assertEqual(run_round(), 0)
        self.assertEqual(sessions_rows()[session]["host_end_reason"], "device_deleted")
        self.assert_check_sql_finds_nothing()

    # Failures, restarts and a second pipeline

    def test_a_failure_in_the_middle_of_saving_keeps_the_old_rows(self):
        session, connection = add_session()
        run_round()
        add_events([make_event(session, connection, 65, **WEBRTC_FAILED)])
        insert_rows = store.insert_rows

        def fail_at_the_last_table(conn, table, *rest):
            if table == "client_connection_summary":
                raise RuntimeError("test failure")
            insert_rows(conn, table, *rest)

        with (
            mock.patch.object(store, "insert_rows", fail_at_the_last_table),
            self.assertRaises(RuntimeError),
        ):
            run_round()
        self.assertEqual(
            (outcome_of(connection)["error_count"], count("client_events")), (0, 0)
        )
        last_round = test_db.execute(
            "SELECT status, error FROM pipeline_rounds ORDER BY started_at DESC LIMIT 1"
        ).fetchone()
        self.assertEqual(
            last_round, {"status": "failed", "error": "RuntimeError: test failure"}
        )
        self.assertEqual(run_round(), 1)
        self.assertEqual(outcome_of(connection)["error_count"], 1)
        self.assert_check_sql_finds_nothing()

    def test_two_pipelines_share_the_work_without_doubles(self):
        connections = [add_session(ended_minutes_ago=60 + n)[1] for n in range(12)]
        workers = [start_pipeline("--once", ANALYTICS_BATCH_SIZE="1") for _ in range(2)]
        outputs = [worker.communicate(timeout=120)[0] for worker in workers]
        for worker, output in zip(workers, outputs):
            self.assertEqual(worker.returncode, 0, output)

        rounds = test_db.execute(
            "SELECT status, sessions FROM pipeline_rounds"
        ).fetchall()
        self.assertEqual([row["status"] for row in rounds], ["ok", "ok"])
        self.assertEqual(sum(row["sessions"] for row in rounds), 12)  # none twice
        self.assertTrue(all(outcome_of(connection) for connection in connections))
        self.assert_check_sql_finds_nothing()

    def test_a_picked_up_session_is_left_to_its_pipeline(self):
        add_session(ended_minutes_ago=70)
        add_session(ended_minutes_ago=60)
        with db.connect() as first:
            round_id = store.start_round(first)
            ready = read.find_ready_sessions(first, limit=1)
            batch = store.pick_sessions(first, ready, round_id)
            first.commit()
            self.assertEqual(len(batch), 1)

            self.assertEqual(run_round(), 1)  # the other session only
            self.assertEqual(run_round(), 0)
            self.assertEqual(count("client_connection_summary"), 1)

            self.assertEqual(pipeline.classify_batch(first, batch, round_id)[0], 1)
            first.commit()
        self.assertEqual(count("client_connection_summary"), 2)
        self.assert_check_sql_finds_nothing()

    def test_a_killed_pipeline_s_sessions_are_taken_over_after_the_timeout(self):
        session, connection = add_session()
        run_round()
        saved = test_db.execute(
            "SELECT event_count, processed_at FROM processed_sessions"
        ).fetchone()
        add_events([make_event(session, connection, 65, **WEBRTC_FAILED)])
        with psycopg.connect(
            host=config.DB_HOST,
            port=config.DB_PORT,
            user=config.DB_USER,
            dbname=DERIVED,
        ) as blocker:
            # The pipeline picks the session up, then has to wait when it reads the user agents.
            blocker.execute(f"UPDATE {CONNECTIONS} SET user_agent = user_agent")
            killed = start_pipeline("--once")
            try:
                wait_until(
                    lambda: test_db.execute(
                        "SELECT processed_at < picked_up_at AS picked FROM processed_sessions"
                    ).fetchone()["picked"]
                )
            finally:
                killed.kill()
                killed.communicate()
            blocker.rollback()

        # Picked up, not saved: the earlier save is still there.
        self.assertEqual(
            test_db.execute(
                "SELECT event_count, processed_at FROM processed_sessions"
            ).fetchone(),
            saved,
        )
        self.assertEqual(run_round(), 0)  # still picked up by the killed one
        self.assertEqual(outcome_of(connection)["error_count"], 0)
        let_pickups_run_out()
        self.assertEqual(run_round(), 1)
        self.assertEqual(round_statuses(), ["ok", "running", "ok", "ok"])
        self.assertEqual(outcome_of(connection)["error_count"], 1)
        self.assert_check_sql_finds_nothing()

    # Also what happens when a batch takes longer than ANALYTICS_CLAIM_TIMEOUT_MINUTES.
    def test_a_pipeline_that_lost_its_sessions_saves_nothing(self):
        _, connection = add_session()
        with db.connect() as slow:
            round_id = store.start_round(slow)
            batch = store.pick_sessions(slow, read.find_ready_sessions(slow), round_id)
            slow.commit()

            let_pickups_run_out()
            self.assertEqual(run_round(), 1)  # another pipeline took it over
            test_db.execute("DELETE FROM client_connection_summary WHERE true")

            self.assertEqual(pipeline.classify_batch(slow, batch, round_id), (0, 0, 0))
            slow.commit()
            store.release_sessions(slow, batch, round_id)  # nor can it give them back
            slow.commit()
        self.assertIsNone(outcome_of(connection))  # the slow one wrote nothing
        row = test_db.execute(
            "SELECT round_id, picked_up_at, processed_at FROM processed_sessions"
        ).fetchone()
        self.assertNotEqual(row["round_id"], round_id)
        self.assertGreater(row["processed_at"], row["picked_up_at"])

    def test_older_rules_never_replace_results_of_newer_rules(self):
        session, connection = add_session()
        with mock.patch.object(rules, "RULES_VERSION", rules.RULES_VERSION + 1):
            self.assertEqual(run_round(), 1)
        add_events([make_event(session, connection, 65, **WEBRTC_FAILED)])

        self.assertEqual(run_round(full=True), 0)
        with db.connect() as conn:
            round_id = store.start_round(conn)
            found = read.ReadySession(
                session, datetime.now(timezone.utc), 99, "inactive", 0, None
            )
            self.assertEqual(store.pick_sessions(conn, [found], round_id), [])
        self.assertEqual(outcome_of(connection)["error_count"], 0)

    def test_a_failed_batch_gives_its_new_sessions_back(self):
        add_session()

        def fail(*arguments):
            raise RuntimeError("test failure")

        with (
            mock.patch.object(pipeline, "classify_batch", fail),
            self.assertRaises(RuntimeError),
        ):
            run_round()
        row = test_db.execute(
            "SELECT picked_up_at, processed_at FROM processed_sessions"
        ).fetchone()
        self.assertEqual(
            row, {"picked_up_at": None, "processed_at": None}
        )  # given back
        self.assertEqual(run_round(), 1)
        self.assert_check_sql_finds_nothing()

    def test_a_given_back_session_is_found_even_behind_the_lookback(self):
        _, old_connection = add_session(ended_minutes_ago=60 * 72)
        with db.connect() as failed:
            round_id = store.start_round(failed)
            batch = store.pick_sessions(
                failed, read.find_ready_sessions(failed, limit=1), round_id
            )
            failed.commit()
            add_session()
            self.assertEqual(run_round(), 1)  # the newer session moves the lookback
            store.release_sessions(failed, batch, round_id)
            failed.commit()

        self.assertEqual(run_round(), 1)  # a normal round, not a full check
        self.assertIsNotNone(outcome_of(old_connection))
        self.assert_check_sql_finds_nothing()

    def test_just_check_fails_when_a_result_is_wrong(self):
        add_session()
        run_round()
        with db.connect() as conn:
            status.run_check(conn)
        test_db.execute("UPDATE client_connection_summary SET reconnect_count = 7")
        with db.connect() as conn, self.assertRaisesRegex(
            SystemExit, "reconnect_count_wrong"
        ):
            status.run_check(conn)

    def test_the_first_error_is_kept_when_the_connection_is_lost_too(self):
        add_session()

        def lose_the_connection_and_fail(conn, *rest):
            conn.close()
            raise RuntimeError("the real problem")

        with (
            mock.patch.object(pipeline, "classify_batch", lose_the_connection_and_fail),
            self.assertRaisesRegex(RuntimeError, "the real problem"),
        ):
            run_round()
        self.assertEqual(run_round(), 0)  # could not give the session back
        let_pickups_run_out()
        self.assertEqual(run_round(), 1)
        # The lost connection could not mark its round failed, so it stays "running".
        self.assertEqual(round_statuses(), ["running", "ok", "ok"])

    def test_ctrl_c_stops_the_continuous_run_when_the_connection_is_lost_too(self):
        add_session()

        def lose_the_connection_and_stop(conn, *rest):
            conn.close()
            raise KeyboardInterrupt

        arguments = argparse.Namespace(once=False, limit=None, full=False)
        with (
            mock.patch.object(pipeline, "classify_batch", lose_the_connection_and_stop),
            mock.patch.object(
                pipeline.time, "sleep", side_effect=AssertionError("It tries again")
            ),
        ):
            pipeline.run(arguments)

    def test_the_continuous_run_finds_new_sessions_and_very_late_events_after_a_restart(
        self,
    ):
        old_session, old_connection = add_session(ended_minutes_ago=60 * 72)
        live = start_pipeline()
        try:
            wait_until(lambda: outcome_of(old_connection))
            _, connection = add_session(errors=[WEBSOCKET_LOST])
            wait_until(lambda: outcome_of(connection))
        finally:
            live.kill()
            live.communicate()
        add_events(
            [make_event(old_session, old_connection, 60 * 72 + 5, **WEBRTC_FAILED)]
        )
        live = start_pipeline()  # it compares every session when it starts
        try:
            wait_until(lambda: outcome_of(old_connection)["error_count"] == 1)
        finally:
            live.kill()
            live.communicate()
        self.assert_check_sql_finds_nothing()

    # The grants are the ones in docs/deployment.md.
    def test_read_access_to_the_raw_telemetry_is_enough(self):
        _, connection = add_session()
        test_db.execute(f"CREATE USER {RESTRICTED_USER}")
        test_db.execute(
            f"GRANT SELECT ON TABLE {EVENTS}, {CONNECTIONS}, {STATS}, {HOSTS}, {ORGS} TO {RESTRICTED_USER}"
        )
        test_db.execute(
            f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {DERIVED}.public.* TO {RESTRICTED_USER}"
        )
        restricted = start_pipeline("--once", ANALYTICS_DB_USER=RESTRICTED_USER)
        output = restricted.communicate(timeout=60)[0]
        self.assertEqual(restricted.returncode, 0, output)
        self.assertIsNotNone(outcome_of(connection))
        with psycopg.connect(
            host=config.DB_HOST,
            port=config.DB_PORT,
            user=RESTRICTED_USER,
            dbname=DERIVED,
            autocommit=True,
        ) as conn:
            for sql in (
                f"DELETE FROM {EVENTS} WHERE true",
                f"UPDATE {EVENTS} SET level = 'info' WHERE true",
                f"DELETE FROM {CONNECTIONS} WHERE true",
            ):
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    conn.execute(sql)
        test_db.execute(f"DROP OWNED BY {RESTRICTED_USER}")

    # What is saved

    def test_players_in_one_session_do_not_mix(self):
        session, errors = uuid4(), (WEBRTC_FAILED, WEBSOCKET_LOST, None)
        players = [uuid4() for _ in errors]
        add_events(
            [
                event
                for player, error in zip(players, errors)
                for event in (
                    make_event(session, player, 70, "client_connected"),
                    make_event(session, player, 69, "media.first_decode"),
                    *([make_event(session, player, 65, **error)] if error else []),
                    make_event(session, player, 60, "client_disconnected"),
                )
            ]
        )
        add_events([make_event(session, None, 60, "session_ended")])
        for player in players:
            test_db.execute(
                f"INSERT INTO {CONNECTIONS} VALUES (%s, %s, %s)",
                [player, session, "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0"],
            )
        run_round()
        self.assertEqual(
            [outcome_of(player)["error_type"] for player in players],
            ["webrtc_state_failed", "ws_error", None],
        )
        self.assertEqual(
            {outcome_of(player)["os_name"] for player in players}, {"Linux"}
        )
        self.assert_check_sql_finds_nothing()

    def test_short_connections_are_left_out_and_counted(self):
        session, connection = add_session(errors=[WEBRTC_FAILED])
        for error in (WEBRTC_FAILED, WEBSOCKET_LOST, None):
            short = uuid4()
            add_events(
                [
                    make_event(session, short, 65, "client_connected"),
                    *([make_event(session, short, 65, **error)] if error else []),
                    make_event(session, short, 65, "client_disconnected"),
                ]
            )
        run_round()
        self.assertEqual(
            (count("client_connection_summary"), count("client_events")), (1, 1)
        )
        numbers = self.assert_check_sql_finds_nothing()
        self.assertEqual(
            (numbers["too_short_left_out"], numbers["too_short_with_errors"]), (3, 2)
        )

    # Stats

    def test_stats_are_saved_per_connection_and_metric(self):
        session, connection = add_session(ended_minutes_ago=60)
        add_stats(session, connection, 68, fps=[60, 30, 62], latency=[20, None, 24])
        add_stats(session, connection, 59.9, fps=[50, 50, 50])  # after the disconnect
        add_stats(session, None, 65, fps=[1])  # no connection_id: never assigned
        add_stats(
            session, connection, 65, source="host", fps=[1]
        )  # reported by the host
        run_round()
        self.assertEqual(stats_of(connection), {"fps": (3, 60), "latency": (2, 22)})
        numbers = self.assert_check_sql_finds_nothing()
        self.assertEqual(numbers["readings_after_disconnect"], 3)

    def test_odd_stats_payloads_do_not_stop_the_pipeline(self):
        session, connection = add_session(ended_minutes_ago=60)
        for samples in (
            {"ts": None, "fps": [60]},
            {"ts": 5, "fps": 5},
            {"fps": [60]},
            {},
        ):
            test_db.execute(
                f"INSERT INTO {STATS} (session_id, connection_id, source, samples) VALUES (%s, %s, 'client', %s)",
                [session, connection, json.dumps(samples)],
            )
        add_stats(session, connection, 65, fps=[40, "60", True])
        run_round()
        self.assertEqual(stats_of(connection), {"fps": (1, 40)})
        self.assert_check_sql_finds_nothing()

    def test_stats_that_arrive_later_classify_the_session_again(self):
        session, connection = add_session(ended_minutes_ago=60)
        self.assertEqual(run_round(), 1)
        self.assertEqual(stats_of(connection), {})
        add_stats(session, connection, 65, jitter=[3, 5])
        self.assertEqual(run_round(), 1)
        self.assertEqual(stats_of(connection), {"jitter": (2, 4)})
        self.assertEqual(run_round(), 0)
        self.assert_check_sql_finds_nothing()

    def test_odd_payloads_do_not_stop_the_pipeline(self):
        session, connection = add_session()
        for payload in (
            [],
            [1, 2],
            "text",
            5,
            {},
            {"event": None},
            {"event": ""},
            {"event": 7, "state": {"a": 1}, "code": [4]},
            {"event": "new.failure", "reason": None},
        ):
            add_events(
                [
                    make_event(
                        session,
                        connection,
                        64,
                        "custom",
                        level="error",
                        payload=payload,
                    )
                ]
            )
        self.assertEqual(run_round(), 1)
        self.assertEqual(outcome_of(connection)["error_count"], 9)
        self.assert_check_sql_finds_nothing()

    # One connection for each mix of event, state, level, code and message.
    #
    # Also mixes that were never logged so far.
    def test_python_and_check_sql_agree_on_every_combination(self):
        names = (
            "webrtc.connection.state",
            "ice.connection.state",
            "ice.candidate.error",
            "ws_error",
            "ws.disconnect",
            "ws.reconnect.attempt",
            "ws.reconnect.exhausted",
            "pipeline.connect.failure",
            "pipeline.connection.dropped",
            "media.decode.error",
            "something.new",
            "something.failed",
        )
        texts = (
            None,
            VANISHED,
            "read tcp4 10.1.3.68:8080->10.1.4.5:60562: i/o timeout",
            "read tcp4: use of closed network connection",
            "Session has ended",
            "WebRTC connection failed",
            "WebSocket initialization failed: Host not ready",
            "WebSocket initialization failed: Session has ended",
            "\n\tWebSocket  handshake\ntimeout",
        )
        session, events = uuid4(), []
        for name, state, level, code, text in itertools.product(
            names,
            (None, "connected", "disconnected", "failed", "400"),
            ("info", "warn", "error"),
            (None, "400", "500"),
            texts,
        ):
            connection = uuid4()
            payload = {
                key: value
                for key, value in (("event", name), ("state", state), ("code", code))
                if value
            }
            in_message = (
                name == "ws_error"
            )  # the server logs its text as the message, the client as the reason
            if text and not in_message:
                payload["reason"] = text
            events += [
                make_event(session, connection, 70, "client_connected"),
                make_event(
                    session,
                    connection,
                    65,
                    name,
                    level=level,
                    message=text if in_message else None,
                    payload=payload,
                ),
                make_event(session, connection, 60, "client_disconnected"),
            ]
        for start in range(0, len(events), 3000):
            add_events(events[start : start + 3000])
        add_events([make_event(session, None, 60, "session_ended")])
        run_round()
        self.assertEqual(count("client_connection_summary"), len(events) // 3)
        self.assert_check_sql_finds_nothing()

    # 20,000 events in one session. The largest real one so far has 9,271.
    def test_a_very_large_session(self):
        session, connection = add_session()
        for _ in range(4):
            add_events(
                [
                    make_event(session, connection, 65, **WEBSOCKET_LOST)
                    for _ in range(5000)
                ]
            )
        started = time.monotonic()
        run_round()
        print(f"\n20,000 events in one session: {time.monotonic() - started:.1f} s")
        self.assertEqual(
            (outcome_of(connection)["error_count"], count("client_events")),
            (20000, 20000),
        )


if __name__ == "__main__":
    unittest.main()
