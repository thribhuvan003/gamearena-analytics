# Recomputes the stats preview table (sql/preview_setup.sql) from the raw stats in one run:
# one row per client connection (per_connection.summarize), replaced in one transaction.
# Run by hand, never scheduled. Run from the repo root: python -m proposals.stats_rules.snapshot

from datetime import datetime, timezone
from pathlib import Path

from pipeline import db
from proposals.stats_rules.calculations import MAX_GAP_MS
from proposals.stats_rules.per_connection import population, stats_by_connection, summarize
from proposals.stats_rules.stats_limits import RULES

TABLE = "gamearena_stats_preview.public.connection_stats"
SETUP = Path(__file__).parent / "sql" / "preview_setup.sql"
COLUMNS = (
    "connection_id", "has_client_stats", "stats_first_at", "stats_last_at", "end_gap_seconds", "internal_gaps",
    "internal_gap_seconds", "fps_readings_all", "fps_readings", "fps_bad", "fps_longest_run", "fps_max", "fps_status",
    "latency_readings", "latency_mean", "fps_limit", "share", "run_readings", "min_readings", "max_gap_ms",
    "data_from", "data_to", "computed_at",
)


def moment(ms):
    return None if ms is None else datetime.fromtimestamp(ms / 1000, timezone.utc)


def main():
    rule = RULES["low_fps"]
    with db.connect() as conn:
        conn.execute(SETUP.read_text())
        conn.commit()
        rows = population(conn)
        summaries = {connection_id: summarize([], None, None) for connection_id in rows}   # no stats rows at all
        for connection_id, stats_rows in stats_by_connection(conn, rows):
            row = rows[connection_id]
            summaries[connection_id] = summarize(stats_rows, row["video_at_ms"], row["disconnected_ms"])
        firsts = [s["stats_first_ms"] for s in summaries.values() if s.get("stats_first_ms") is not None]
        lasts = [s["stats_last_ms"] for s in summaries.values() if s.get("stats_last_ms") is not None]
        shared = {
            "fps_limit": rule["limit"], "share": rule["share"], "run_readings": rule["run"], "min_readings": rule["min_readings"],
            "max_gap_ms": MAX_GAP_MS, "data_from": moment(min(firsts)), "data_to": moment(max(lasts)),
            "computed_at": datetime.now(timezone.utc),
        }
        values = []
        for connection_id, summary in summaries.items():
            row = {
                **summary, **shared, "connection_id": connection_id,
                "stats_first_at": moment(summary.get("stats_first_ms")), "stats_last_at": moment(summary.get("stats_last_ms")),
            }
            values.append(tuple(row.get(column) for column in COLUMNS))

        # Replace every row at once, so the page never sees half a snapshot.
        with conn.transaction():
            conn.execute(f"DELETE FROM {TABLE}")
            with conn.cursor() as cursor:
                cursor.executemany(
                    f"INSERT INTO {TABLE} ({', '.join(COLUMNS)}) VALUES ({', '.join(['%s'] * len(COLUMNS))})", values
                )
    print(f"{len(values)} connections written to {TABLE}, computed_at {shared['computed_at']:%Y-%m-%d %H:%M} UTC")


if __name__ == "__main__":
    main()
