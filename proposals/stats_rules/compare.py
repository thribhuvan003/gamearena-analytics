# Compares the preview table with its plain-SQL recomputation (sql/run_verify.sh); run from the repo root: python -m proposals.stats_rules.compare

import csv
import math
import sys
from pathlib import Path

from pipeline import db
from proposals.stats_rules.snapshot import COLUMNS, TABLE

CSV = Path(__file__).parent / "results" / "verify.csv"
# verify.sql's columns after connection_id, in the same order.
COMPARED = [
    column
    for column in COLUMNS
    if column not in ("connection_id", "session_id", "computed_at")
]


# Counts and times (whole ms) exactly; sums and medians to 1e-6, as SQL adds in another order. None = no reading.
def same(column, ours, theirs):
    if ours is None or theirs is None or not column.endswith(("_sum", "_median")):
        return ours == theirs
    return math.isclose(ours, theirs, rel_tol=1e-6)


def main():
    select = ", ".join(
        f"(extract(epoch FROM {c}) * 1000)::INT8" if c.endswith("_at") else c
        for c in COMPARED
    )
    with db.connect() as conn:
        python = {
            row[0]: row[1:]
            for row in conn.execute(
                f"SELECT connection_id::STRING, {select} FROM {TABLE}"
            )
        }
    with open(CSV, encoding="utf-8") as file:
        sql = {
            row[0]: [None if value == "NULL" else float(value) for value in row[1:]]
            for row in csv.reader(file)
            if row
        }

    mismatches = [
        (connection_id, "missing from verify.csv")
        for connection_id in python.keys() - sql.keys()
    ]
    mismatches += [
        (connection_id, "missing from the table")
        for connection_id in sql.keys() - python.keys()
    ]
    for connection_id in python.keys() & sql.keys():
        for column, ours, theirs in zip(
            COMPARED, python[connection_id], sql[connection_id]
        ):
            if not same(column, ours, theirs):
                mismatches.append((connection_id, column, ours, theirs))
    print(
        f"{len(python)} connections in the preview table, {len(mismatches)} mismatches"
    )
    for mismatch in mismatches[:20]:
        print("  ", *mismatch)
    sys.exit(1 if mismatches else 0)


if __name__ == "__main__":
    main()
