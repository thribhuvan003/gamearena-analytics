#!/bin/sh
# Recomputes the preview table in plain SQL (verify.sql, 16 batches by first hex digit, one at a time) into results/verify.csv, for compare.py.
cd "$(dirname "$0")/../../.." || exit 1
out=proposals/stats_rules/results/verify.csv
limits=$(python -c "from proposals.stats_rules.stats import LOW_FPS, MAX_GAP_MS; print(LOW_FPS, MAX_GAP_MS, end='')") || exit 1
low_fps=${limits% *} max_gap_ms=${limits#* }
mkdir -p "$(dirname "$out")" && : > "$out"   # appending to an old run would mix two snapshots
# Through a file, not a pipe: a pipe would hide a failed batch (out of memory) behind grep's exit status.
sql() { docker exec -i cockroachdb ./cockroach sql --insecure --format=csv > "$out.part" && grep -v -e '^SET$' -e '^connection_id' "$out.part"; }
for p in 0 1 2 3 4 5 6 7 8 9 a b c d e f; do
  sed -e "s/__LO__/${p}0000000-0000-0000-0000-000000000000/g" -e "s/__HI__/${p}fffffff-ffff-ffff-ffff-ffffffffffff/g" \
      -e "s/__LOW_FPS__/$low_fps/g" -e "s/__MAX_GAP_MS__/$max_gap_ms/g" proposals/stats_rules/sql/verify.sql | sql >> "$out" || exit 1
  echo "batch $p done $(date +%T)"
done
rm -f "$out.part"
