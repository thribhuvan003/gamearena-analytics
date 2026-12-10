"""Entry point: python -m pipeline run | status (called by the just recipes).

Flow of one round: hold_lock -> find_ready_sessions -> per batch of 200: read_events,
classify_session, save_sessions -> finish_round.
"""

import argparse
import signal
import time

import psycopg

from pipeline import classify, config, db, read, rules, status, store

# How often one batch is tried when CockroachDB asks for a retry.
BATCH_TRIES = 5
BATCH_RETRY_SECONDS = 1

# Wait after a failed full check before the next one.
FULL_CHECK_RETRY_SECONDS = 3600


def main():
    """Parse the command line and run the requested command."""
    parser = argparse.ArgumentParser(
        prog="python -m pipeline",
        description="Classify GameArena client connections.",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    run_parser = commands.add_parser(
        "run",
        help="classify the sessions that are ready",
    )
    run_parser.add_argument(
        "--once",
        action="store_true",
        help="classify what is ready, then exit",
    )
    run_parser.add_argument(
        "--limit",
        type=int,
        help="classify at most N sessions, then exit",
    )
    run_parser.add_argument(
        "--full",
        action="store_true",
        help="full check: check every session against its saved result, then exit",
    )
    commands.add_parser(
        "status",
        help="show totals and the last rounds; changes nothing",
    )

    args = parser.parse_args()
    if args.command == "status":
        with db.connect() as conn:
            status.show_status(conn)
        return

    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be 1 or more")
    run(args)


def run(args):
    """Run one round, or a round every WAIT_SECONDS until stopped.

    The continuous run does a full check at startup and every FULL_CHECK_HOURS. It
    retries after a database problem. Any other error, like a bug or a missing table,
    stops it so that somebody sees it.
    """
    print(
        f"Pipeline started: {config.EVENTS_TABLE} -> {config.DB_NAME} "
        f"on {config.DB_HOST}:{config.DB_PORT}, batch size {config.BATCH_SIZE}"
    )
    run_once = args.once or args.full or args.limit is not None
    # Monotonic time, so a clock change cannot skip or repeat a full check.
    next_full_check = time.monotonic()

    # Stopping a container then ends like Ctrl+C.
    signal.signal(signal.SIGTERM, signal.default_int_handler)

    try:
        while True:
            full_check_due = not run_once and time.monotonic() >= next_full_check
            full = args.full or full_check_due

            try:
                # The lock has its own connection, so it stays held while the other
                # one commits batch after batch.
                with db.connect() as lock_conn, db.connect() as conn:
                    store.hold_lock(lock_conn)
                    sessions_processed = run_one_round(
                        conn, lock_conn, args.limit, full
                    )

                if full:
                    next_full_check = time.monotonic() + config.FULL_CHECK_HOURS * 3600
                print(f"Done. {sessions_processed} sessions classified this round")

            except store.AnotherPipelineRunning as error:
                if run_once:
                    raise SystemExit(f"{error} Try again when it is done.")
                print(f"{error} Next try in {config.WAIT_SECONDS} s")

            except psycopg.OperationalError as error:
                if run_once:
                    raise
                # A full check that keeps failing must not stop the normal rounds.
                if full:
                    next_full_check = time.monotonic() + FULL_CHECK_RETRY_SECONDS
                print(f"Round failed, next try in {config.WAIT_SECONDS} s: {error}")

            if run_once:
                break
            time.sleep(config.WAIT_SECONDS)

    except KeyboardInterrupt:
        print("Stopped. Saved batches are kept; an unfinished batch was not saved.")


def run_one_round(conn, lock_conn, limit, full):
    """Classify what is ready and record the round as ok or failed.

    Returns the number of sessions processed.
    """
    round_id = store.start_round(conn)
    conn.commit()

    try:
        sessions_processed = classify_ready_sessions(
            conn, lock_conn, round_id, limit, full
        )
    except BaseException as error:
        # Also after Ctrl+C, so that a stopped round does not stay "running".
        record_failed_round(conn, round_id, error)
        raise

    store.finish_round(conn, round_id, "ok")
    conn.commit()
    return sessions_processed


def record_failed_round(conn, round_id, error):
    """Mark the round as failed.

    If the database fails here too, this only prints, so the caller still raises the
    first error. The next round then marks this one as failed.
    """
    try:
        conn.rollback()
        message = f"{type(error).__name__}: {error}"
        store.finish_round(conn, round_id, "failed", message)
        conn.commit()
    except psycopg.Error as second_error:
        print(f"Could not record the failed round: {second_error}")


def classify_ready_sessions(conn, lock_conn, round_id, limit, full):
    """Classify and save the ready sessions in batches of BATCH_SIZE.

    Returns the number of sessions processed.
    """
    ready_sessions = read.find_ready_sessions(conn, limit, full)
    # Ends this long read. If it stayed open, the first batch would conflict with
    # other users of the tables.
    conn.commit()

    if ready_sessions:
        print(f"{len(ready_sessions)} sessions are ready to classify")

    for start in range(0, len(ready_sessions), config.BATCH_SIZE):
        # Stops the round here when the lock was lost.
        store.hold_lock(lock_conn)

        batch = ready_sessions[start : start + config.BATCH_SIZE]
        connection_count, event_count = classify_batch(conn, batch, round_id)
        print(
            f"Saved {start + len(batch)} of {len(ready_sessions)} sessions "
            f"(this batch: {connection_count} client connections, "
            f"{event_count} events)"
        )

    return len(ready_sessions)


def classify_batch(conn, batch, round_id):
    """Read, classify and save these sessions in one transaction.

    Returns the number of connections and events saved.
    """
    session_ids = [session.session_id for session in batch]

    for attempt in range(1, BATCH_TRIES + 1):
        try:
            events_by_session = read.read_events(conn, session_ids)
            user_agents = read.read_user_agents(conn, session_ids)

            client_events = []
            outcomes = []
            for events in events_by_session.values():
                new_events, new_outcomes = classify.classify_session(
                    events, user_agents
                )
                client_events += new_events
                outcomes += new_outcomes

            store.save_sessions(
                conn, batch, client_events, outcomes, rules.RULES_VERSION, round_id
            )
            conn.commit()
            return len(outcomes), len(client_events)

        except psycopg.errors.SerializationFailure:
            # CockroachDB could not order this transaction with a concurrent one and
            # asks for a retry. Nothing of this batch was saved.
            conn.rollback()
            if attempt == BATCH_TRIES:
                raise
            print(
                "The database asked to try this batch again "
                f"(try {attempt} of {BATCH_TRIES} failed)"
            )
            time.sleep(BATCH_RETRY_SECONDS)


if __name__ == "__main__":
    main()
