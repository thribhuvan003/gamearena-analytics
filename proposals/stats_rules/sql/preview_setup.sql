-- The stats preview: one experimental table in its own database, so gamearena_derived (the pipeline's)
-- stays untouched and the whole experiment goes with: DROP DATABASE gamearena_stats_preview CASCADE;
-- Filled only by proposals/stats_rules/snapshot.py (run by hand); read by the dashboard's /stats page.
-- Local only (stats-preview branch): not part of database/setup.sql, not deployed.

CREATE DATABASE IF NOT EXISTS gamearena_stats_preview;

-- One row per client connection of client_connection_summary when the snapshot was taken.
-- Counts are of client-reported readings (~1 per second); a reading with no value is not counted.
CREATE TABLE IF NOT EXISTS gamearena_stats_preview.public.connection_stats (
    connection_id         UUID PRIMARY KEY,
    has_client_stats      BOOL NOT NULL,          -- at least one client stats row attributed to it
    stats_first_at        TIMESTAMPTZ NULL,       -- first and last client reading (any metric)
    stats_last_at         TIMESTAMPTZ NULL,
    end_gap_seconds       FLOAT8 NULL,            -- disconnected_at minus the last reading; negative = readings after it
    internal_gaps         INT8 NULL,              -- gaps over max_gap_ms between consecutive readings
    internal_gap_seconds  FLOAT8 NULL,            -- their total length
    fps_readings_all      INT8 NULL,              -- valid FPS readings, any time
    fps_readings          INT8 NULL,              -- valid FPS readings at or after first_decode_at
    fps_bad               INT8 NULL,              -- of those, below fps_limit
    fps_longest_run       INT8 NULL,              -- most bad readings in a row (a missing value or a gap ends a run)
    fps_max               FLOAT8 NULL,            -- highest FPS reading after first decode
    fps_status            STRING NOT NULL,        -- no_stats / metric_missing / no_video / insufficient_data / affected / not_affected
    latency_readings      INT8 NULL,              -- valid latency readings (raw values, unit unconfirmed)
    latency_mean          FLOAT8 NULL,
    -- The parameters this row was computed with (proposals/stats_rules/rules.py and calculations.py).
    fps_limit             FLOAT8 NOT NULL,
    share                 FLOAT8 NOT NULL,
    run_readings          INT8 NOT NULL,
    min_readings          INT8 NOT NULL,
    max_gap_ms            INT8 NOT NULL,
    data_from             TIMESTAMPTZ NOT NULL,   -- the stats the snapshot read: earliest and latest client reading
    data_to               TIMESTAMPTZ NOT NULL,
    computed_at           TIMESTAMPTZ NOT NULL
);
