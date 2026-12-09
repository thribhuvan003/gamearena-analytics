"""Run the telemetry pipeline: python -m pipeline run | status

One round does this:
  1. take the lock, so that only one pipeline runs (store.py)
  2. find the sessions that are ready to classify (read.py)
  3. in batches: read their events (read.py), classify them (classify.py, rules.py)
     and replace their saved results in one transaction (store.py)
  4. record in pipeline_rounds whether the round succeeded (store.py)
"""

import argparse
import signal
import time

import psycopg

from pipeline import classify, config, db, read, rules, status, store

# How often one batch is tried when the database asks us to try again.
BATCH_TRIES = 5
BATCH_RETRY_SECONDS = 1

# How long to wait after a failed comparison of every session.
FULL_COMPARE_RETRY_SECONDS = 3600


def main():
    """Read the command line and start the command."""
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
        help="compare every session with its saved result, then exit",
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
    """Run one round, or a round every WAIT_SECONDS until Ctrl+C.

    The continuous run also compares every session with its saved result when it
    starts and every RECONCILE_HOURS. It tries again after a database problem. Any
    other error, like a bug or a missing table, stops it so that somebody sees it.
    """
    print(
        f"Pipeline started: {config.EVENTS_TABLE} -> {config.DB_NAME} "
        f"on {config.DB_HOST}:{config.DB_PORT}, batch size {config.BATCH_SIZE}"
    )
    run_once = args.once or args.full or args.limit is not None
    next_full_compare = time.monotonic()

    # Stopping a container then ends like Ctrl+C.
    signal.signal(signal.SIGTERM, signal.default_int_handler)

    try:
        while True:
            compare_is_due = not run_once and time.monotonic() >= next_full_compare
            full = args.full or compare_is_due

            try:
                # The lock has its own connection, so it stays held while the other
                # one commits batch after batch.
                with db.connect() as lock_conn, db.connect() as conn:
                    store.hold_lock(lock_conn)
                    total = run_one_round(conn, lock_conn, args.limit, full)

                if full:
                    next_full_compare = time.monotonic() + config.RECONCILE_HOURS * 3600
                print(f"Done. {total} sessions classified this round")

            except store.AnotherPipelineRunning as error:
                if run_once:
                    raise SystemExit(f"{error} Try again when it is done.")
                print(f"{error} Next try in {config.WAIT_SECONDS} s")

            except psycopg.OperationalError as error:
                if run_once:
                    raise
                # A full compare that keeps failing must not stop the normal rounds.
                if full:
                    next_full_compare = time.monotonic() + FULL_COMPARE_RETRY_SECONDS
                print(f"Round failed, next try in {config.WAIT_SECONDS} s: {error}")

            if run_once:
                break
            time.sleep(config.WAIT_SECONDS)

    except KeyboardInterrupt:
        print("Stopped. Saved batches are kept; an unfinished batch was not saved.")


def run_one_round(conn, lock_conn, limit, full):
    """Classify what is ready and record the round as ok or failed.

    Returns the number of sessions.
    """
    round_id = store.start_round(conn)
    conn.commit()

    try:
        total = classify_ready_sessions(conn, lock_conn, round_id, limit, full)
    except BaseException as error:
        # Also after Ctrl+C, so that a stopped round does not stay "running".
        record_failed_round(conn, round_id, error)
        raise

    store.finish_round(conn, round_id, "ok")
    conn.commit()
    return total


def record_failed_round(conn, round_id, error):
    """Mark the round as failed.

    When the database cannot do that either, this is only printed. The caller then
    still raises the first error, and the next round closes this one.
    """
    try:
        conn.rollback()
        message = f"{type(error).__name__}: {error}"
        store.finish_round(conn, round_id, "failed", message)
        conn.commit()
    except psycopg.Error as second_error:
        print(f"Could not record the failed round: {second_error}")


def classify_ready_sessions(conn, lock_conn, round_id, limit, full):
    """Classify and save the ready sessions in batches.

    Returns the number of sessions.
    """
    ready = read.find_ready_sessions(conn, limit, full)
    # Ends this long read. If it stayed open, the first batch would conflict with
    # other users of the tables.
    conn.commit()

    if ready:
        print(f"{len(ready)} sessions are ready to classify")

    for start in range(0, len(ready), config.BATCH_SIZE):
        # Stops the round here when the lock was lost.
        store.hold_lock(lock_conn)

        batch = ready[start : start + config.BATCH_SIZE]
        connection_count, event_count = classify_batch(conn, batch, round_id)
        print(
            f"Saved {start + len(batch)} of {len(ready)} sessions (this batch: "
            f"{connection_count} client connections, {event_count} events)"
        )

    return len(ready)


def classify_batch(conn, batch, round_id):
    """Read, classify and save these sessions in one transaction.

    Returns the number of connections and events.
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
            # Another transaction used the same rows. Nothing of this batch was saved,
            # and CockroachDB asks us to try again.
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
