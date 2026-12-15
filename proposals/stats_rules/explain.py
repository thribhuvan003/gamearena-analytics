# Shows how one connection is classified: its facts, a few raw stats rows, a numerical
# summary per metric and each rule's decision with the numbers behind it. Read only.
# Run from the repo root: python -m proposals.stats_rules.explain <connection_id> [raw rows to show]

import json
import sys

from pipeline import db
from proposals.stats_rules.calculations import MAX_GAP_MS, bad_runs, valid_values
from proposals.stats_rules.measurements import reading_times, readings_from_rows
from proposals.stats_rules.stats_limits import EXPERIMENTAL_RULES, RULES, bad_test, measure

CONNECTION_SQL = """
SELECT connection_id::STRING, session_id::STRING, outcome, os_name, browser_name, device_type,
       connected_at, first_decode_at, disconnected_at, error_count, reconnect_count,
       (extract(epoch FROM first_decode_at) * 1000)::INT8, (extract(epoch FROM disconnected_at) * 1000)::INT8
FROM client_connection_summary WHERE connection_id = %(id)s
"""

STATS_SQL = """
SELECT source::STRING, bucket_start, bucket_end, sample_count, created_at, samples
FROM gamearena_analytics.public.session_telemetry_stats
WHERE connection_id = %(id)s ORDER BY source, bucket_start
"""


def percentile(values, q):
    values = sorted(values)
    return values[min(len(values) - 1, int(q * len(values)))]


def main():
    connection_id = sys.argv[1]
    show = int(sys.argv[2]) if len(sys.argv) > 2 else 2
    with db.connect() as conn:
        facts = conn.execute(CONNECTION_SQL, {"id": connection_id}).fetchone()
        stats = conn.execute(STATS_SQL, {"id": connection_id}).fetchall()
    (cid, session, outcome, os_name, browser, device, connected, video, disconnected, errors, reconnects,
     video_at_ms, disconnected_ms) = facts

    print(f"connection {cid} (session {session})")
    print(f"  {os_name} {browser} {device}, outcome {outcome}, errors {errors}, reconnects {reconnects}")
    print(f"  connected {connected}, first decode {video}, disconnected {disconnected}")
    client_rows = [r for r in stats if r[0] == "client"]
    print(f"  stats rows: {len(client_rows)} client, {len(stats) - len(client_rows)} host")

    print(f"\nraw client rows (first {show} and last {show} of {len(client_rows)}):")
    for source, start, end, count, created, samples in client_rows[:show] + client_rows[-show:]:
        print(f"  {start} .. {end}, {count} readings, stored {created}")
        print("   ", json.dumps(samples, separators=(",", ":")))

    rows = [(r[0], r[5]) for r in stats]
    client = readings_from_rows(rows).get("client", {})
    print("\nsummary per metric (client, all valid readings): n / min / p05 / p50 / p95 / max / mean")
    for metric in ("fps", "latency", "jitter", "bitrate", "downloadSpeed", "skippedFrames", "decodeDuration", "encodeDuration"):
        values = valid_values(client.get(metric, []))
        if values:
            cuts = " / ".join(f"{percentile(values, q):g}" for q in (0.05, 0.5, 0.95))
            print(f"  {metric}: {len(values)} / {min(values):g} / {cuts} / {max(values):g} / {sum(values) / len(values):.1f}")

    times = reading_times(rows, "client")
    gaps = [b - a for a, b in zip(times, times[1:]) if b - a > MAX_GAP_MS]
    print(f"\ntelemetry: {len(times)} readings, {len(gaps)} gaps over 2 s, "
          f"stats end {(disconnected_ms - times[-1]) / 1000:.1f} s before disconnect")

    print("\nrules (EXPERIMENTAL ones are not used to classify):")
    for name, rule in {**RULES, **EXPERIMENTAL_RULES}.items():
        counts = measure(rule, client, video_at_ms)
        runs = bad_runs(counts["judged_readings"], bad_test(rule))
        label = "" if name in RULES else " (EXPERIMENTAL)"
        print(f"  {name}{label}: bad when {rule['metric']} {rule['test']} {rule['limit']}")
        print(f"    valid readings {counts['valid']} (needs >= {rule['min_readings']} readings)"
              + (f" (from first decode on; {counts['all_valid'] - counts['valid']} before)" if rule["after_video"] else ""))
        if counts["valid"]:
            print(f"    bad {counts['bad']} = {counts['bad'] / counts['valid']:.1%} (needs >= {rule['share']:.0%}); "
                  f"longest run {counts['longest']} (needs >= {rule['run']}); runs {len(runs)}, of 10+: {sum(1 for r in runs if r >= 10)}")
        print(f"    -> {counts['status']}")


if __name__ == "__main__":
    main()
