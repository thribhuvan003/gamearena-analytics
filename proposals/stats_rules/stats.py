# Each connection's stats numbers from its client readings, written by snapshot.py: how many readings of each metric it
# recorded, the fps numbers the low-FPS rule needs, and its latency, jitter and bitrate medians.

import statistics
from datetime import datetime, timedelta, timezone

from psycopg.rows import dict_row

from pipeline.config import BATCH_SIZE

LOW_FPS = 30
# A longer gap between readings means no stats for a while, so a run of low FPS stops there.
MAX_GAP_MS = 2000
# Every metric in samples: its column prefix here and its name in the raw arrays.
METRICS = {
    "fps": "fps",
    "latency": "latency",
    "jitter": "jitter",
    "bitrate": "bitrate",
    "download_speed": "downloadSpeed",
    "skipped_frames": "skippedFrames",
    "accumulated_frames": "accumulatedFrames",
    "decode_duration": "decodeDuration",
    "encode_duration": "encodeDuration",
}
# A median, because a few readings in the hundred thousands would swamp a connection's mean.
MEDIANS = ("latency", "jitter", "bitrate")
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

POPULATION_SQL = """
SELECT connection_id, session_id, first_decode_at, disconnected_at
FROM client_connection_summary
"""

# samples holds parallel arrays: value i of each metric belongs to ts i (epoch ms).
STATS_SQL = f"""
SELECT connection_id, samples->'ts' AS ts, {", ".join(f"samples->'{name}' AS {metric}" for metric, name in METRICS.items())}
FROM gamearena_analytics.public.session_telemetry_stats
WHERE session_id = ANY(%(ids)s::UUID[])
  AND source::STRING = 'client'
  AND connection_id IS NOT NULL
"""


# {connection_id: row of POPULATION_SQL}.
def population(conn):
    with conn.cursor(row_factory=dict_row) as cursor:
        return {row["connection_id"]: row for row in cursor.execute(POPULATION_SQL)}


# Batch by batch, each population connection's stats rows: (connection_id, [row, ...]).
def stats_by_connection(conn, connections):
    sessions = sorted({row["session_id"] for row in connections.values()})
    for start in range(0, len(sessions), BATCH_SIZE):
        by_connection = {}
        with conn.cursor(row_factory=dict_row) as cursor:
            for row in cursor.execute(
                STATS_SQL, {"ids": sessions[start : start + BATCH_SIZE]}
            ):
                if (
                    row["connection_id"] in connections
                ):  # else a connection outside the population (a <= 2 s blip)
                    by_connection.setdefault(row["connection_id"], []).append(row)
        conn.rollback()  # end the read transaction per batch
        yield from by_connection.items()


# Exact, not rounded, so a reading at the very ms of first decode or disconnect is in the window.
def epoch_ms(moment):
    return None if moment is None else (moment - EPOCH) / timedelta(milliseconds=1)


# Every reading time, sorted, and {metric: {ts: value or None}}. A JSON null stays None: not counted,
# but it ends a low run. A ts in two rows (overlapping buckets, 3 of 363,501) keeps the lower value,
# or None only when no row has one.
def client_readings(stats_rows):
    times, readings = set(), {metric: {} for metric in METRICS}
    for row in stats_rows:
        row_times = row["ts"] or []
        times.update(ts for ts in row_times if ts is not None)
        for metric, by_ts in readings.items():
            for ts, value in zip(row_times, row[metric] or []):
                value = None if value is None else float(value)
                if ts is not None and (
                    ts not in by_ts
                    or value is not None
                    and (by_ts[ts] is None or value < by_ts[ts])
                ):
                    by_ts[ts] = value
    return sorted(times), readings


# One connection's numbers, or None when it has no client readings. Only readings from first decode through the final
# disconnect count (a bucket uploaded after disconnect still counts up to it). No first decode, no readings.
def summarize_stats(stats_rows, connection):
    times, readings = client_readings(stats_rows)
    if not times:
        return None
    start, end = epoch_ms(connection["first_decode_at"]), epoch_ms(
        connection["disconnected_at"]
    )
    window = [
        ts
        for ts in times
        if start is not None and start <= ts and (end is None or ts <= end)
    ]
    summary = {
        f"{metric}_count": sum(1 for ts in window if by_ts.get(ts) is not None)
        for metric, by_ts in readings.items()
    }

    # Readings are counted, not timed: 99.6% of gaps are 0.9-1.1 s, so one reading is about a second.
    fps, total, low, run, longest, previous_ts = readings["fps"], 0.0, 0, 0, 0, None
    for ts in window:
        if ts not in fps:
            continue
        value = fps[ts]
        total += value or 0
        if value is not None and value < LOW_FPS:
            low += 1
            run = run + 1 if run and ts - previous_ts <= MAX_GAP_MS else 1
            longest = max(longest, run)
        else:
            run = 0
        previous_ts = ts
    summary.update(fps_sum=total, low_fps_count=low, longest_low_fps_run=longest)
    for metric in MEDIANS:
        values = [
            readings[metric][ts]
            for ts in window
            if readings[metric].get(ts) is not None
        ]
        summary[f"{metric}_median"] = statistics.median(values) if values else None
    return summary
