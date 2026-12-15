# Compares the preview table (snapshot.py, Python) with the independent SQL check
# (sql/run_verify.sh), connection by connection. Prints the mismatches; exits 1 if any.
# Run from the repo root: python -m proposals.stats_rules.compare proposals/results

import csv
import sys
from pathlib import Path

from pipeline import db

TABLE = "gamearena_stats_preview.public.connection_stats"
COLUMNS = (
    "connection_id", "has_client_stats", "fps_status", "fps_readings", "fps_bad", "fps_longest_run",
    "latency_readings", "latency_mean", "stats_first_at", "stats_last_at", "internal_gaps", "internal_gap_seconds",
)


def number(text):
    return None if text in ("", "NULL") else float(text)


def same(a, b):
    if a is None or b is None:
        return a == b
    return abs(a - b) <= 1e-6 * max(1.0, abs(a), abs(b))


def sql_rows(folder, name):
    return {row[0]: row[1:] for row in csv.reader(open(Path(folder) / f"verify_{name}.csv", encoding="utf-8"))}


def main():
    folder = sys.argv[1]
    fps, latency, gaps = (sql_rows(folder, name) for name in ("low_fps", "high_latency", "gaps"))
    with db.connect() as conn:
        epoch_ms = lambda column: f"(extract(epoch FROM {column}) * 1000)::INT8"
        select = ", ".join(epoch_ms(c) if c.endswith("_at") else f"{c}::STRING" if c == "connection_id" else c for c in COLUMNS)
        python = {row[0]: dict(zip(COLUMNS, row)) for row in conn.execute(f"SELECT {select} FROM {TABLE}")}

    mismatches = []
    def check(connection_id, field, ours, theirs):
        if not (same(ours, theirs) if isinstance(ours, (int, float)) or ours is None else ours == theirs):
            mismatches.append((connection_id, field, ours, theirs))

    for connection_id, p in python.items():
        f, l = fps.get(connection_id), latency.get(connection_id)
        if f is None or l is None:
            mismatches.append((connection_id, "missing from the SQL check", None, None))
            continue
        status, n, bad, longest, _ = f
        check(connection_id, "fps_status", p["fps_status"], status)
        if p["has_client_stats"]:
            check(connection_id, "fps_readings", p["fps_readings"], number(n))
            check(connection_id, "fps_bad", p["fps_bad"], number(bad))
            check(connection_id, "fps_longest_run", p["fps_longest_run"], number(longest))
            check(connection_id, "latency_readings", p["latency_readings"], number(l[1]))
            check(connection_id, "latency_mean", None if p["latency_mean"] is None else float(p["latency_mean"]), number(l[4]))
            g = gaps.get(connection_id)
            if p["stats_first_at"] is not None or g is not None:
                g = g or ("", "", "", "")
                check(connection_id, "stats_first_at", p["stats_first_at"], number(g[0]))
                check(connection_id, "stats_last_at", p["stats_last_at"], number(g[1]))
                check(connection_id, "internal_gaps", p["internal_gaps"], number(g[2]))
                check(connection_id, "internal_gap_seconds", float(p["internal_gap_seconds"]), number(g[3]))
    extra = set(fps) - set(python)
    print(f"{len(python)} connections in the preview table, {len(fps)} in the SQL check, {len(extra)} only in the SQL check")
    print(f"{len(mismatches)} mismatches")
    for mismatch in mismatches[:20]:
        print("  ", *mismatch)
    sys.exit(1 if mismatches or extra else 0)


if __name__ == "__main__":
    main()
