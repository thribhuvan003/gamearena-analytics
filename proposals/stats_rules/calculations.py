# The calculations every rule uses, on one metric's readings [(ts in ms, value or None)]
# sorted by ts. No thresholds here: is_bad is passed in by rules.py.
#
# Readings are counted, not timed: sampling is regular (99.6% of gaps are 0.9-1.1 s),
# so one valid reading stands for about one second.

# A longer gap between two readings means no stats for a while. We do not assume the
# stream stayed good or bad during it, so a run of bad readings stops there.
MAX_GAP_MS = 2000


def valid_values(readings):
    return [value for _, value in readings if value is not None]


# Lengths, in readings, of the runs of consecutive bad readings. A run stops at a reading
# that is not bad, at a reading without a value, and at a gap over MAX_GAP_MS.
def bad_runs(readings, is_bad):
    runs = []
    current = 0
    previous_ts = None
    for ts, value in readings:
        if previous_ts is not None and ts - previous_ts > MAX_GAP_MS and current:
            runs.append(current)
            current = 0
        if value is not None and is_bad(value):
            current += 1
        elif current:
            runs.append(current)
            current = 0
        previous_ts = ts
    if current:
        runs.append(current)
    return runs


def longest_run(readings, is_bad):
    return max(bad_runs(readings, is_bad), default=0)


# Timestamp-based versions, kept only to measure how far the reading count is from them
# (profile.py). Each valid reading stands for the time to the next valid reading, or 1 s
# when that is more than MAX_GAP_MS away or there is none.
def _durations(times):
    spans = [b - a if b - a <= MAX_GAP_MS else 1000 for a, b in zip(times, times[1:])]
    return spans + [1000] if times else []


def observed_seconds(readings):
    times = [ts for ts, value in readings if value is not None]
    return sum(_durations(times)) / 1000


def longest_run_seconds(readings, is_bad):
    valid = [(ts, value) for ts, value in readings if value is not None]
    longest = current = 0
    previous_ts = None
    for (ts, value), span in zip(valid, _durations([ts for ts, _ in valid])):
        if previous_ts is not None and ts - previous_ts > MAX_GAP_MS:
            current = 0
        current = current + span if is_bad(value) else 0
        longest = max(longest, current)
        previous_ts = ts
    return longest / 1000
