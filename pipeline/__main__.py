# __main__.py: the start of the program: main -> run_command -> run_one_round -> classify_ready_sessions, or main -> status_command. Run with python -m pipeline.

import argparse
import signal
import time

import psycopg

from pipeline import classify, config, db, read, rules, status, store


def main():                                                  # Reads the command (run or status). Called when you type python -m pipeline
    parser = argparse.ArgumentParser(prog="python -m pipeline", description="Classify GameArena client connections: milestones, errors and one outcome each.")
    commands = parser.add_subparsers(dest="command", required=True)
    run_parser = commands.add_parser("run", help="classify sessions that are ready")
    run_parser.add_argument("--once", action="store_true", help="classify what is waiting, then exit")
    run_parser.add_argument("--limit", type=int, help="classify at most N sessions, then exit")
    run_parser.add_argument("--full", action="store_true", help="compare every session with what was saved (finds late events with old timestamps), then exit")
    commands.add_parser("status", help="show totals and the last rounds; changes nothing")
    args = parser.parse_args()
    if args.command == "run" and args.limit is not None and args.limit < 1:
        parser.error("--limit must be 1 or more")
    run_command(args) if args.command == "run" else status_command()


def run_command(args):                                       # Runs one round, or a round every WAIT_SECONDS until Ctrl+C. Called by main
    print(f"Pipeline started: {config.EVENTS_TABLE} -> {config.DB_NAME} on {config.DB_HOST}:{config.DB_PORT}, batch size {config.BATCH_SIZE}")
    once = args.once or args.limit is not None or args.full
    signal.signal(signal.SIGTERM, signal.default_int_handler)   # a container stop (SIGTERM) ends like Ctrl+C
    try:
        while True:
            try:
                with db.connect() as conn:
                    total = run_one_round(conn, args.limit, args.full)
                print(f"Done. {total} sessions classified this round")
            except (psycopg.OperationalError, psycopg.errors.SerializationFailure) as error:
                if once:
                    raise
                print(f"Database round failed, will try again: {error}")
            if once:
                break
            time.sleep(config.WAIT_SECONDS)
    except KeyboardInterrupt:
        print("Stopped. Saved batches are kept; an unfinished batch was not saved.")


def run_one_round(conn, limit, full=False):                              # Runs one round and records it in pipeline_rounds; returns how many sessions it classified. Called by run_command
    round_id = store.start_round(conn)
    conn.commit()
    try:
        total = classify_ready_sessions(conn, round_id, limit, full)
    except BaseException as error:
        conn.rollback()
        store.finish_round(conn, round_id, "failed", f"{type(error).__name__}: {error}")
        conn.commit()
        raise
    store.finish_round(conn, round_id, "ok")
    conn.commit()
    return total


def classify_ready_sessions(conn, round_id, limit, full=False):   # Finds the ready sessions once, then per batch: read their events, classify, save in one transaction. Returns how many sessions. Called by run_one_round
    ready = read.ready_sessions(conn, limit, full)
    for start in range(0, len(ready), config.BATCH_SIZE):
        batch = ready[start:start + config.BATCH_SIZE]
        events = read.session_events(conn, [row[0] for row in batch])
        agents = read.user_agents(conn, [row[0] for row in batch])
        client_events, outcomes = [], []
        for session_id, *_ in batch:
            session_client_events, session_outcomes = classify.classify_session(events[session_id], agents)
            client_events += session_client_events
            outcomes += session_outcomes
        store.save_sessions(conn, batch, client_events, outcomes, rules.RULES_VERSION, round_id)
        conn.commit()
        print(f"Saved {len(batch)} sessions: {len(outcomes)} client connections, {len(client_events)} classified client events "
              f"(total {start + len(batch)} of {len(ready)})")
    return len(ready)


def status_command():                                        # Prints the processing status. Called by main
    with db.connect() as conn:
        status.show_status(conn)


if __name__ == "__main__":
    main()
