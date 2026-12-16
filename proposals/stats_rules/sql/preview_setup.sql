-- The stats preview table, filled by hand by proposals/stats_rules/snapshot.py (local only, remove with DROP DATABASE gamearena_stats_preview CASCADE).
CREATE DATABASE IF NOT EXISTS gamearena_stats_preview;

DROP TABLE IF EXISTS gamearena_stats_preview.public.connection_stats;

-- One row per connection with client readings, counting only readings from first decode through disconnect
-- (proposals/stats_rules/stats.py). A *_count is how many readings of that metric had a value. A *_median is NULL
-- when there was no reading of it.
CREATE TABLE gamearena_stats_preview.public.connection_stats (
    connection_id UUID PRIMARY KEY, session_id UUID NOT NULL,
    fps_count INT8 NOT NULL, latency_count INT8 NOT NULL, jitter_count INT8 NOT NULL, bitrate_count INT8 NOT NULL,
    download_speed_count INT8 NOT NULL, skipped_frames_count INT8 NOT NULL, accumulated_frames_count INT8 NOT NULL,
    decode_duration_count INT8 NOT NULL, encode_duration_count INT8 NOT NULL,
    fps_sum FLOAT8 NOT NULL, low_fps_count INT8 NOT NULL, longest_low_fps_run INT8 NOT NULL,
    latency_median FLOAT8, jitter_median FLOAT8, bitrate_median FLOAT8,
    computed_at TIMESTAMPTZ NOT NULL
);
