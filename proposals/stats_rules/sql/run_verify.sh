#!/bin/sh
# Runs the independent SQL checks over the whole population, one bounded batch at a time.
# Usage: sh run_verify.sh <output folder>
out="$1"; here="$(dirname "$0")"
sql() { docker exec -i cockroachdb ./cockroach sql --insecure --format=csv; }
for p in 0 1 2 3 4 5 6 7 8 9 a b c d e f; do   # 16 bounded batches, one query at a time
  sed -e "s/__P__/$p/g" -e "s/__METRIC__/fps/g" -e "s/__TEST__/< 30/g" -e "s/__VIDEO__/true/g" "$here/verify_metric.sql" | sql | grep -v '^SET$' | grep -v '^connection_id' >> "$out/verify_low_fps.csv" || exit 1
  sed -e "s/__P__/$p/g" -e "s/__METRIC__/latency/g" -e "s/__TEST__/> 100/g" -e "s/__VIDEO__/false/g" "$here/verify_metric.sql" | sql | grep -v '^SET$' | grep -v '^connection_id' >> "$out/verify_high_latency.csv" || exit 1
  sed -e "s/__P__/$p/g" "$here/verify_gaps.sql" | sql | grep -v '^SET$' | grep -v '^connection_id' >> "$out/verify_gaps.csv" || exit 1
  echo "batch $p done $(date +%T)"
done
