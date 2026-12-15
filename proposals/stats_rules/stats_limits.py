# Provisional performance rules (approved for experimental validation 2026-12-15).
# The numbers live in RULES only, so a team decision (say 25 FPS instead of 30) is a
# one-line change. Units and formulas are not confirmed by the producer code or KC;
# nothing here is a RhinoStream standard.

from proposals.stats_rules.calculations import longest_run, valid_values
from proposals.stats_rules.measurements import decode_over_frame_time

# metric: the series judged. test and limit: when one reading is bad.
# share: affected when at least this share of valid readings is bad.
# run: also affected when this many bad readings come in a row (about seconds).
# min_readings: fewer valid readings than this = insufficient_data (about 30 s).
# after_video: judge only readings from first_decode_at on; a connection with values
#   but no recorded first decode is no_video, reported apart.
# The limits are starting values from the product owner, not product targets: no target
# FPS is logged.
RULES = {
    "low_fps": dict(metric="fps", test="below", limit=30, share=0.25, run=30, min_readings=30, after_video=True),
    "high_latency": dict(metric="latency", test="above", limit=100, share=0.25, run=30, min_readings=30, after_video=False),
}

# Same shape, but their meaning is not established: profiled and described, not used to
# classify connections.
EXPERIMENTAL_RULES = {
    "high_jitter": dict(metric="jitter", test="above", limit=20, share=0.25, run=30, min_readings=30, after_video=False),
    "frame_skips": dict(metric="skippedFrames", test="above", limit=0, share=0.25, run=30, min_readings=30, after_video=False),
    "slow_decoding": dict(metric="decode_over_frame_time", test="above", limit=0, share=0.25, run=30, min_readings=30, after_video=False),
}

TESTS = {
    "below": lambda value, limit: value < limit,
    "above": lambda value, limit: value > limit,
}


# The series a rule needs, from one connection's client readings ({metric: readings}).
def series(readings, metric):
    if metric == "decode_over_frame_time":
        return decode_over_frame_time(readings.get("decodeDuration", []), readings.get("fps", []))
    return readings.get(metric, [])


def bad_test(rule):
    return lambda value: TESTS[rule["test"]](value, rule["limit"])


# The decision once a connection has values to judge. valid: valid readings; bad: bad
# readings; longest: longest run of bad readings.
def judge(rule, valid, bad, longest):
    if valid < rule["min_readings"]:
        return "insufficient_data"
    if bad >= rule["share"] * valid or longest >= rule["run"]:
        return "affected"
    return "not_affected"


# One rule on one connection that has client stats ("no_stats" is decided by the caller,
# which knows whether stats rows exist). video_at_ms: first_decode_at in epoch ms, or None.
# Returns the status and the counts behind it: all_valid (valid readings at any time), the
# judged readings (from first decode on when after_video), valid, bad, longest (run), max.
# status: metric_missing, no_video, insufficient_data, affected or not_affected.
# not_affected means the rule did not trigger in the observed readings, not that the
# stream was healthy. The one computation behind every count: used by snapshot.py,
# profile.py, explain.py and evaluate().
def measure(rule, readings, video_at_ms):
    values = series(readings, rule["metric"])
    all_valid = len(valid_values(values))
    if rule["after_video"]:
        values = [(ts, value) for ts, value in values if video_at_ms is not None and ts >= video_at_ms]
    is_bad = bad_test(rule)
    valid = valid_values(values)
    counts = {
        "all_valid": all_valid,
        "judged_readings": values,
        "valid": len(valid),
        "bad": sum(1 for value in valid if is_bad(value)),
        "longest": longest_run(values, is_bad),
        "max": max(valid, default=None),
    }
    if all_valid == 0:
        status = "metric_missing"
    elif rule["after_video"] and video_at_ms is None:
        status = "no_video"
    elif not valid:
        status = "metric_missing"
    else:
        status = judge(rule, counts["valid"], counts["bad"], counts["longest"])
    return {"status": status, **counts}


def evaluate(rule, readings, video_at_ms):
    return measure(rule, readings, video_at_ms)["status"]


# The issues one connection has, from its client readings.
def classify(readings, video_at_ms, rules=RULES):
    return {name for name, rule in rules.items() if evaluate(rule, readings, video_at_ms) == "affected"}
