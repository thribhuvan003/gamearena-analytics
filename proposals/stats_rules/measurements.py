# Turns stats rows (session_telemetry_stats) into readings: per source and metric, a
# list of (ts in ms, value), oldest first. value is None when the reading has no value
# (a JSON null): such a reading is not counted, but it does break a run of bad readings.
# No database. Used by rules.py and profile.py.
#
# What the data shows (2026-12-15): each row is a bucket of ~10 readings taken ~1 s
# apart; samples holds parallel arrays, one per metric, plus ts (epoch ms). Units and
# formulas are not confirmed yet.

METRICS = (
    "fps",
    "latency",
    "jitter",
    "bitrate",
    "downloadSpeed",
    "skippedFrames",
    "accumulatedFrames",
    "decodeDuration",
    "encodeDuration",
)


# rows: (source, samples) pairs of one connection, any order.
# Returns {source: {metric: [(ts, value or None), ...]}}. A ts seen twice for the same
# source and metric (overlapping buckets, 3 of 363,501) is kept once: the lower value,
# or None only when no row has a value for it.
def readings_from_rows(rows):
    seen = {}
    for source, samples in rows:
        times = samples.get("ts") or []
        for metric in METRICS:
            values = samples.get(metric)
            if values is None:
                continue
            by_ts = seen.setdefault(source, {}).setdefault(metric, {})
            # Pair by position: value i belongs to ts i.
            for ts, value in zip(times, values):
                if ts is None:
                    continue
                value = None if value is None else float(value)
                if ts not in by_ts:
                    by_ts[ts] = value
                elif value is not None and (by_ts[ts] is None or value < by_ts[ts]):
                    by_ts[ts] = value

    return {
        source: {metric: sorted(by_ts.items()) for metric, by_ts in metrics.items()}
        for source, metrics in seen.items()
    }


# Every reading time of one source, any metric, oldest first. For telemetry gaps.
def reading_times(rows, source):
    return sorted({ts for row_source, samples in rows if row_source == source for ts in samples.get("ts") or [] if ts is not None})


# EXPERIMENTAL. Decode time minus the time one frame may take at that second's FPS
# (1000 / fps). Assumes decodeDuration is ms per frame and fps is frames per second;
# neither is confirmed, and decoders can overlap frames, so a positive value does not
# prove frames were late. None when either value is missing.
def decode_over_frame_time(decode, fps):
    fps_by_ts = {ts: value for ts, value in fps if value is not None and value > 0}
    return [
        (ts, None if value is None or ts not in fps_by_ts else value - 1000 / fps_by_ts[ts])
        for ts, value in decode
    ]
