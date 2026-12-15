# Reads the population and its stats, and computes one connection's numbers. The only place
# per-connection numbers are computed: snapshot.py writes them to the preview table and
# profile.py to a CSV, so the page and the analysis cannot disagree.

from proposals.stats_rules.calculations import MAX_GAP_MS, valid_values
from proposals.stats_rules.measurements import reading_times, readings_from_rows
from proposals.stats_rules.stats_limits import RULES, measure

STATS_TABLE = "gamearena_analytics.public.session_telemetry_stats"
BATCH_SESSIONS = 200

POPULATION_SQL = """
SELECT connection_id::STRING AS connection_id, session_id::STRING AS session_id,
       started_at::DATE::STRING AS day, outcome, device_type, os_name, browser_name, reconnect_count,
       (extract(epoch FROM first_decode_at) * 1000)::INT8 AS video_at_ms,
       (extract(epoch FROM disconnected_at) * 1000)::INT8 AS disconnected_ms
FROM client_connection_summary
"""

STATS_SQL = f"""
SELECT connection_id::STRING, source::STRING, samples
FROM {STATS_TABLE}
WHERE session_id = ANY(%(ids)s::UUID[])
  AND connection_id IS NOT NULL
"""


# The population: {connection_id: row of POPULATION_SQL}.
def population(conn):
    cursor = conn.execute(POPULATION_SQL)
    names = [column.name for column in cursor.description]
    return {row[0]: dict(zip(names, row)) for row in cursor.fetchall()}


# Batch by batch, each population connection's stats rows: (connection_id, [(source, samples), ...]).
def stats_by_connection(conn, rows):
    sessions = sorted({row["session_id"] for row in rows.values()})
    for start in range(0, len(sessions), BATCH_SESSIONS):
        batch = sessions[start : start + BATCH_SESSIONS]
        by_connection = {}
        for connection_id, source, samples in conn.execute(STATS_SQL, {"ids": batch}):
            if connection_id in rows:   # else a connection outside the population (a <= 2 s blip)
                by_connection.setdefault(connection_id, []).append((source, samples))
        conn.rollback()   # end the read transaction per batch
        yield from by_connection.items()


# One connection's numbers, from its stats rows. Only client-reported readings are used.
# fps_limits / latency_limits: extra limits to count bad readings and runs for (sensitivity);
# the status columns always use the limits in stats_limits.RULES.
def summarize(stats_rows, video_at_ms, disconnected_ms, fps_limits=(), latency_limits=()):
    if not any(source == "client" for source, _ in stats_rows):
        return {"has_client_stats": False, "fps_status": "no_stats", "latency_status": "no_stats"}
    client = readings_from_rows(stats_rows).get("client", {})
    times = reading_times(stats_rows, "client")
    gaps = [b - a for a, b in zip(times, times[1:]) if b - a > MAX_GAP_MS]
    fps = measure(RULES["low_fps"], client, video_at_ms)
    latency = measure(RULES["high_latency"], client, video_at_ms)
    latency_values = valid_values(latency["judged_readings"])
    out = {
        "has_client_stats": True,
        "stats_first_ms": times[0] if times else None,
        "stats_last_ms": times[-1] if times else None,
        "end_gap_seconds": (disconnected_ms - times[-1]) / 1000 if times and disconnected_ms is not None else None,
        "internal_gaps": len(gaps),
        "internal_gap_seconds": sum(gaps) / 1000,
        "fps_readings_all": fps["all_valid"],
        "fps_readings": fps["valid"],
        "fps_bad": fps["bad"],
        "fps_longest_run": fps["longest"],
        "fps_max": fps["max"],
        "fps_status": fps["status"],
        "latency_readings": latency["valid"],
        "latency_mean": sum(latency_values) / len(latency_values) if latency_values else None,
        "latency_bad": latency["bad"],
        "latency_longest_run": latency["longest"],
        "latency_status": latency["status"],
    }
    for name, prefix, limits in (("low_fps", "fps", fps_limits), ("high_latency", "latency", latency_limits)):
        for limit in limits:
            counts = measure({**RULES[name], "limit": limit}, client, video_at_ms)
            out[f"{prefix}_{limit}_bad"] = counts["bad"]
            out[f"{prefix}_{limit}_run"] = counts["longest"]
    return out
