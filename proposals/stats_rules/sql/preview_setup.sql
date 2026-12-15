-- The stats preview table, filled by hand by proposals/stats_rules/snapshot.py (local only, remove with DROP DATABASE gamearena_stats_preview CASCADE).
CREATE DATABASE IF NOT EXISTS gamearena_stats_preview;

DROP TABLE IF EXISTS gamearena_stats_preview.public.connection_stats;

-- One row per connection with client readings. last_reading_at and gap_count use every client reading,
-- the metric numbers only readings from first decode through disconnect (proposals/stats_rules/stats.py).
-- A median is NULL when the connection has no reading of that metric.
CREATE TABLE gamearena_stats_preview.public.connection_stats (
    connection_id UUID PRIMARY KEY, session_id UUID NOT NULL,
    last_reading_at TIMESTAMPTZ NOT NULL, gap_count INT8 NOT NULL,
    fps_count INT8 NOT NULL, fps_sum FLOAT8 NOT NULL,
    low_fps_count INT8 NOT NULL, longest_low_fps_run INT8 NOT NULL,
    latency_count INT8 NOT NULL, latency_sum FLOAT8 NOT NULL, latency_median FLOAT8,
    jitter_count INT8 NOT NULL, jitter_sum FLOAT8 NOT NULL, jitter_median FLOAT8,
    bitrate_count INT8 NOT NULL, bitrate_sum FLOAT8 NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL
);
