# __main__.py: the pipeline's start: main -> run_command -> run_one_round -> process_batch, or the status command. Run with python -m pipeline.

import argparse
import signal
import time

import psycopg

from pipeline import config
from pipeline import db
from pipeline import read
from pipeline import rules
from pipeline import status
from pipeline import store


def main():                                                  # Reads the command (run or status). Called when you type python -m pipeline
    parser = argparse.ArgumentParser(prog="python -m pipeline", description="Build the client-connection tables from GameArena telemetry.")
    commands = parser.add_subparsers(dest="command", required=True)
    run_parser = commands.add_parser("run", help="process sessions with new events")
    run_parser.add_argument("--once", action="store_true", help="one round, then exit")
    run_parser.add_argument("--all", action="store_true", help="process every session again (full rebuild), then exit")
    commands.add_parser("status", help="show table counts and the last runs; changes nothing")
    args = parser.parse_args()
    run_command(args) if args.command == "run" else status_command()


def run_command(args):                                       # Runs one round, or a round every WAIT_SECONDS until stopped. Called by main
    print(f"Pipeline started: {config.EVENTS_TABLE} -> {config.DB_NAME} on {config.DB_HOST}:{config.DB_PORT}")
    once = args.once or args.all
    signal.signal(signal.SIGTERM, signal.default_int_handler)   # a container stop (SIGTERM) ends like Ctrl+C
    try:
        while True:
            try:
                with db.connect() as conn:
                    run_one_round(conn, force_full=args.all)
            except psycopg.OperationalError as error:
                if once:
                    raise
                print(f"Database not reachable, will try again: {error}")
            if once:
                break
            time.sleep(config.WAIT_SECONDS)
    except KeyboardInterrupt:
        print("Stopped. Finished batches are kept; an unfinished batch was not saved.")


def run_one_round(conn, force_full=False):                   # Processes every session with new events (all on a full rebuild) batch by batch and records the run. Called by run_command
    since, full = store.plan(conn, force_full)
    until = read.newest_event(conn)
    session_ids = read.changed_sessions(conn, since)
    if not session_ids:
        print("No new events")
        return 0

    run_id = store.start_run(conn, full, until)
    conn.commit()
    done = 0
    try:
        for start in range(0, len(session_ids), config.BATCH_SIZE):
            batch = session_ids[start:start + config.BATCH_SIZE]
            process_batch(conn, batch, run_id)
            conn.commit()
            done += len(batch)
    except BaseException as error:
        conn.rollback()
        store.finish_run(conn, run_id, "failed", done, f"{type(error).__name__}: {error}")
        conn.commit()
        raise
    store.finish_run(conn, run_id, "ok", done)
    conn.commit()
    print(f"Done: {done} sessions{' (full rebuild)' if full else ''}")
    return done


def process_batch(conn, session_ids, run_id):                # Reads these sessions' client events, summarizes each connection and saves the rows. Called by run_one_round
    by_connection, unlinked = read.client_events(conn, session_ids)
    connections = []
    for (session_id, connection_id), events in by_connection.items():
        row, errors = rules.summarize_connection(events)
        decided = row.pop("decided") or (None,) * 5
        row.update(session_id=session_id, connection_id=connection_id,
                   decided_group=decided[0], decided_event=decided[1], decided_code=decided[2], decided_text=decided[3], decided_level=decided[4])
        connections.append((row, [{**error, "session_id": session_id, "connection_id": connection_id} for error in errors]))
    store.save_batch(conn, session_ids, connections, [rules.unlinked_error(e) for e in unlinked], run_id)


def status_command():                                        # Prints table counts and recent runs. Called by main
    with db.connect() as conn:
        status.show_status(conn)


if __name__ == "__main__":
    main()
