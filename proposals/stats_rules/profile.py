# The experimental analysis, read only: one CSV row per connection of the dashboard population.
# The rule numbers come from per_connection.summarize (the same function the preview table uses),
# at every candidate limit; the other columns exist only for the analysis (timestamp-based
# comparison, runs broken by missing readings, experimental metrics, means, same-second overlap).
# report.py turns the CSV into tables. The CSV holds connection ids: keep it out of git.
# Run from the repo root: python -m proposals.stats_rules.profile <output.csv>

import csv
import sys

from pipeline import db
from proposals.stats_rules.calculations import MAX_GAP_MS, bad_runs, longest_run_seconds, observed_seconds, valid_values
from proposals.stats_rules.measurements import readings_from_rows
from proposals.stats_rules.per_connection import population, stats_by_connection, summarize
from proposals.stats_rules.stats_limits import EXPERIMENTAL_RULES, RULES, bad_test, measure

# Candidate limits for the sensitivity tables. Raw values: units unconfirmed.
FPS_LIMITS = (20, 25, 30)
LATENCY_LIMITS = (50, 100, 150, 200)
DESCRIBED = ("fps", "latency", "jitter", "bitrate", "downloadSpeed", "skippedFrames", "decodeDuration", "encodeDuration", "accumulatedFrames")


# What the rule's "a missing reading ends a run" changes: the variant where a missing reading
# neither counts nor ends a run (a gap over MAX_GAP_MS still does). Returns how many times a
# missing reading split a run (bad, missing, bad) and the longest run under that variant.
def broken_by_missing(readings, is_bad):
    breaks = longest = current = 0
    missing_inside = False
    previous_ts = None
    for ts, value in readings:
        if previous_ts is not None and ts - previous_ts > MAX_GAP_MS:
            current, missing_inside = 0, False
        previous_ts = ts
        if value is None:
            missing_inside = missing_inside or current > 0
        elif is_bad(value):
            breaks += current > 0 and missing_inside
            current, missing_inside = current + 1, False
            longest = max(longest, current)
        else:
            current, missing_inside = 0, False
    return breaks, longest


def analysis(stats_rows, video_at_ms):
    client = readings_from_rows(stats_rows).get("client", {})
    out = {}
    for name, prefix in (("low_fps", "fps"), ("high_latency", "latency")):
        rule = RULES[name]
        judged = measure(rule, client, video_at_ms)["judged_readings"]
        is_bad = bad_test(rule)
        out[f"{prefix}_observed_s"] = observed_seconds(judged)
        out[f"{prefix}_run_s"] = longest_run_seconds(judged, is_bad)
        out[f"{prefix}_runs"] = len(bad_runs(judged, is_bad))
        out[f"{prefix}_breaks"], out[f"{prefix}_run_ignoring_missing"] = broken_by_missing(judged, is_bad)
    for name, rule in EXPERIMENTAL_RULES.items():
        counts = measure(rule, client, video_at_ms)
        out.update({f"{name}_valid": counts["valid"], f"{name}_bad": counts["bad"], f"{name}_run": counts["longest"], f"{name}_status": counts["status"]})
    for metric in DESCRIBED:
        valid = valid_values(client.get(metric, []))
        out[f"mean_{metric}"] = sum(valid) / len(valid) if valid else ""
        # The stream period: readings from first decode on (none without a recorded first decode).
        stream = valid_values([(ts, v) for ts, v in client.get(metric, []) if video_at_ms is not None and ts >= video_at_ms])
        out[f"stream_n_{metric}"] = len(stream)
        out[f"stream_mean_{metric}"] = sum(stream) / len(stream) if stream else ""

    # Same second, after video: FPS < 30 and latency > 100.
    latency = {ts: v for ts, v in client.get("latency", []) if v is not None}
    both = [(f, latency[ts]) for ts, f in client.get("fps", []) if f is not None and ts in latency and video_at_ms is not None and ts >= video_at_ms]
    out["both_n"] = len(both)
    out["both_low_fps"] = sum(1 for f, _ in both if f < 30)
    out["both_high_latency"] = sum(1 for _, lat in both if lat > 100)
    out["both_low_fps_high_latency"] = sum(1 for f, lat in both if f < 30 and lat > 100)
    return out


def main():
    with db.connect() as conn:
        rows = population(conn)
        for row in rows.values():
            row.update(summarize([], None, None))
        for connection_id, stats_rows in stats_by_connection(conn, rows):
            row = rows[connection_id]
            row.update(summarize(stats_rows, row["video_at_ms"], row["disconnected_ms"], FPS_LIMITS, LATENCY_LIMITS))
            if row["has_client_stats"]:
                row.update(analysis(stats_rows, row["video_at_ms"]))
    rows = list(rows.values())
    columns = sorted({key for row in rows for key in row})
    with open(sys.argv[1], "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, columns)
        writer.writeheader()
        writer.writerows(rows)
    print(f"{len(rows)} connections written to {sys.argv[1]}")


if __name__ == "__main__":
    main()
