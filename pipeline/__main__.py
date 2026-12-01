# __main__.py: the pipeline's start: main -> run_command -> run_one_round -> process_batch, or the status command. Run with python -m pipeline.

import argparse
import signal
import time

import psycopg

from pipeline import config, db, read, rules, status, store


def main():                                                  # Reads the command (run or status). Called when you type python -m pipeline
    parser = argparse.ArgumentParser(prog="python -m pipeline", description="Build the client-connection tables from GameArena telemetry.")
    commands = parser.add_subparsers(dest="command", required=True)
    run_parser = commands.add_parser("run", help="process new or changed sessions")
    run_parser.add_argument("--once", action="store_true", help="one round, then exit")
    run_parser.add_argument("--all", action="store_true", help="rebuild every session, then exit")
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


def run_one_round(conn, force_full=False):                   # Processes new or changed sessions (all on a full rebuild) batch by batch and records the run; writes nothing when nothing changed. Called by run_command
    since, full = store.plan(conn, force_full)
    until = read.newest_event(conn)
    snapshots = read.changed_sessions(conn, since, force_full=full)
    if not snapshots and not full:
        print("No new or changed sessions")
        return 0
    run_id = store.start_run(conn, full, until)
    conn.commit()
    done = 0
    try:
        for start in range(0, len(snapshots), config.BATCH_SIZE):
            batch = snapshots[start:start + config.BATCH_SIZE]
            process_batch(conn, batch, run_id)
            conn.commit()
            done += len(batch)
        if full:
            store.finish_full_rebuild(conn, run_id)
        store.finish_run(conn, run_id, "ok", done)
        conn.commit()
    except BaseException as error:
        conn.rollback()
        store.finish_run(conn, run_id, "failed", done, f"{type(error).__name__}: {error}")
        conn.commit()
        raise
    print(f"Done: {done} sessions{' (full rebuild)' if full else ''}")
    return done


def process_batch(conn, snapshots, run_id):                  # Reads these sessions' client events, summarizes each connection and saves the rows. Called by run_one_round
    session_ids = [row[0] for row in snapshots]
    by_connection, unlinked = read.client_events(conn, session_ids)
    connections = []
    for (session_id, connection_id), events in by_connection.items():
        row, errors = rules.summarize_connection(events)
        decided = row.pop("decided") or (None,) * 6
        row.update(session_id=session_id, connection_id=connection_id,
                   decided_group=decided[0], decided_event=decided[1], decided_code=decided[2], decided_text=decided[3], decided_level=decided[4],
                   decided_stage=decided[5])
        connections.append((row, errors))
    store.save_batch(conn, snapshots, connections, [rules.unlinked_error(event) for event in unlinked], run_id)


def status_command():                                        # Prints table counts and recent runs. Called by main
    with db.connect() as conn:
        status.show_status(conn)


if __name__ == "__main__":
    main()
