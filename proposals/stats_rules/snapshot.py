# Recomputes the stats preview table (sql/preview_setup.sql); run from the repo root: python -m proposals.stats_rules.snapshot

from datetime import datetime, timezone
from pathlib import Path

from pipeline import db
from pipeline.store import insert_rows
from proposals.stats_rules.stats import (
    METRICS,
    population,
    stats_by_connection,
    summarize_stats,
)

TABLE = "gamearena_stats_preview.public.connection_stats"
SETUP = Path(__file__).parent / "sql" / "preview_setup.sql"
# In the order sql/verify.sql returns them.
COLUMNS = {
    "connection_id": "UUID",
    "session_id": "UUID",
    **{f"{metric}_count": "INT8" for metric in METRICS},
    "fps_sum": "FLOAT8",
    "low_fps_count": "INT8",
    "longest_low_fps_run": "INT8",
    "latency_median": "FLOAT8",
    "jitter_median": "FLOAT8",
    "bitrate_median": "FLOAT8",
    "computed_at": "TIMESTAMPTZ",
}


def main():
    computed_at = datetime.now(timezone.utc)
    rows = []
    with db.connect() as conn:
        # One statement per transaction: CockroachDB may refuse to drop and recreate a table in one. (So no ";" in its comments.)
        for statement in SETUP.read_text().split(";"):
            if statement.strip():
                conn.execute(statement)
                conn.commit()
        connections = population(conn)
        for connection_id, stats_rows in stats_by_connection(conn, connections):
            connection = connections[connection_id]
            summary = summarize_stats(stats_rows, connection)
            if summary is not None:
                rows.append(
                    {
                        **summary,
                        "connection_id": connection_id,
                        "session_id": connection["session_id"],
                        "computed_at": computed_at,
                    }
                )

        # Replace every row at once, so the page never sees half a snapshot.
        with conn.transaction():
            conn.execute(f"DELETE FROM {TABLE}")
            insert_rows(conn, TABLE, COLUMNS, rows)
    print(
        f"{len(rows)} connections written to {TABLE}, computed_at {computed_at:%Y-%m-%d %H:%M} UTC"
    )


if __name__ == "__main__":
    main()
