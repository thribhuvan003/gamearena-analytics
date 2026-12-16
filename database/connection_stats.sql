-- connection_stats.sql: builds the stats table of docs/stats-design.md from the raw client stats, in plain SQL. A prototype for review:
-- it fills a local preview database, so the design can be checked on real data before the pipeline (save_sessions) writes the same rows.
-- Later it stays as the independent check of the pipeline's rows, as check.sql is for the events.
--
-- Run: docker exec -i cockroachdb ./cockroach sql --insecure < database/connection_stats.sql

SET distsql_workmem = '32MiB';

DROP DATABASE IF EXISTS gamearena_stats_preview CASCADE;
CREATE DATABASE gamearena_stats_preview;

-- One row per connection and metric that has at least one reading. No row: no reading of that metric.
CREATE TABLE gamearena_stats_preview.public.connection_stats (
    connection_id UUID NOT NULL,
    session_id UUID NOT NULL,
    metric STRING NOT NULL CHECK (metric IN ('fps', 'latency', 'jitter', 'bitrate')),   -- a new metric means changing this list
    readings INT8 NOT NULL,             -- readings with a value, counted by the rules below
    median FLOAT8 NOT NULL,             -- of those readings, as reported (units not confirmed)
    first_ts TIMESTAMPTZ NOT NULL,      -- the first and last of those readings: how long the connection was measured
    last_ts TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (connection_id, metric)
);

-- Every client reading with its time, one per connection and time, marked when it comes after the final disconnect.
-- Grain: one row per (connection, ts). A scratch table, dropped at the end, so the two statements below read the same rules
-- (a view cannot read another database).
--   Attributed by the stats row's own connection_id; rows without one stay out (they are reported by the page, never guessed).
--   Only connections of processed sessions (the join to client_connection_summary, one row per connection: no fan-out).
--   Each array value is paired with ts by its position (WITH ORDINALITY), never by a cross join.
--   A ts in two places keeps the reading of the earliest bucket by (created_at, id), then the lowest position.
CREATE TABLE gamearena_stats_preview.public.client_readings AS
SELECT connection_id, session_id, at, after_disconnect, fps, latency, jitter, bitrate
FROM (
    SELECT s.connection_id, c.session_id,
           '1970-01-01 00:00:00+00'::TIMESTAMPTZ + t.ts::INT8 * INTERVAL '1 millisecond' AS at,
           c.disconnected_at IS NOT NULL
               AND '1970-01-01 00:00:00+00'::TIMESTAMPTZ + t.ts::INT8 * INTERVAL '1 millisecond' > c.disconnected_at AS after_disconnect,
           (s.samples->'fps'->>(t.i - 1))::FLOAT8 AS fps,
           (s.samples->'latency'->>(t.i - 1))::FLOAT8 AS latency,
           (s.samples->'jitter'->>(t.i - 1))::FLOAT8 AS jitter,
           (s.samples->'bitrate'->>(t.i - 1))::FLOAT8 AS bitrate,
           row_number() OVER (PARTITION BY s.connection_id, t.ts::INT8 ORDER BY s.created_at, s.id, t.i) AS copy
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN gamearena_derived.public.client_connection_summary c ON c.connection_id = s.connection_id,
         jsonb_array_elements_text(s.samples->'ts') WITH ORDINALITY AS t(ts, i)
    WHERE s.source::STRING = 'client' AND t.ts IS NOT NULL
) AS r
WHERE copy = 1;

-- The table: per connection and metric, the readings up to the final disconnect (all of them when there is none).
-- The median by rank: the middle value, or the mean of the middle two (percentile_cont cannot spill to disk).
INSERT INTO gamearena_stats_preview.public.connection_stats
WITH metric_values AS (
    SELECT connection_id, session_id, at, m.metric, m.value
    FROM gamearena_stats_preview.public.client_readings,
         LATERAL (VALUES ('fps', fps), ('latency', latency), ('jitter', jitter), ('bitrate', bitrate)) AS m(metric, value)
    WHERE NOT after_disconnect AND m.value IS NOT NULL
),
sizes AS (
    SELECT connection_id, session_id, metric, count(*) AS readings, min(at) AS first_ts, max(at) AS last_ts
    FROM metric_values GROUP BY 1, 2, 3
),
ranked AS (
    SELECT connection_id, metric, value, row_number() OVER (PARTITION BY connection_id, metric ORDER BY value) AS rn FROM metric_values
)
SELECT z.connection_id, z.session_id, z.metric, z.readings, avg(r.value) AS median, z.first_ts, z.last_ts
FROM sizes z JOIN ranked r USING (connection_id, metric)
WHERE r.rn IN ((z.readings + 1) // 2, (z.readings + 2) // 2)
GROUP BY z.connection_id, z.session_id, z.metric, z.readings, z.first_ts, z.last_ts;

-- Left out after the final disconnect (printed, not stored; pending KC's explanation of these readings).
SELECT count(*) AS readings_after_disconnect, count(DISTINCT connection_id) AS connections
FROM gamearena_stats_preview.public.client_readings WHERE after_disconnect;

SELECT metric, count(*) AS connections, sum(readings) AS readings FROM gamearena_stats_preview.public.connection_stats GROUP BY 1 ORDER BY 1;

DROP TABLE gamearena_stats_preview.public.client_readings;

-- Check, by a different route: for 50 connections (a fixed spread by hash, so reruns compare the same ones), recount each metric's
-- readings and median straight from the raw rows with percentile_cont, not from the scratch table or the rank method.
-- No dedup here: a duplicate ts would show up as a mismatch. Expect mismatches = 0.
WITH sample AS (
    SELECT connection_id FROM (SELECT DISTINCT connection_id FROM gamearena_stats_preview.public.connection_stats)
    ORDER BY fnv32(connection_id::STRING) LIMIT 50
),
raw AS (
    SELECT s.connection_id, m.metric, m.value::FLOAT8 AS value
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN gamearena_derived.public.client_connection_summary c ON c.connection_id = s.connection_id,
         jsonb_array_elements_text(s.samples->'ts') WITH ORDINALITY AS t(ts, i),
         LATERAL (VALUES ('fps', s.samples->'fps'->>(t.i - 1)), ('latency', s.samples->'latency'->>(t.i - 1)),
                         ('jitter', s.samples->'jitter'->>(t.i - 1)), ('bitrate', s.samples->'bitrate'->>(t.i - 1))) AS m(metric, value)
    WHERE s.source::STRING = 'client' AND s.connection_id IN (SELECT connection_id FROM sample) AND t.ts IS NOT NULL AND m.value IS NOT NULL
      AND (c.disconnected_at IS NULL OR '1970-01-01 00:00:00+00'::TIMESTAMPTZ + t.ts::INT8 * INTERVAL '1 millisecond' <= c.disconnected_at)
),
recount AS (
    SELECT connection_id, metric, count(*) AS readings, percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS median FROM raw GROUP BY 1, 2
),
stored AS (
    SELECT connection_id, metric, readings, median FROM gamearena_stats_preview.public.connection_stats WHERE connection_id IN (SELECT connection_id FROM sample)
)
SELECT count(*) AS rows_checked,
       count(*) FILTER (WHERE r.readings IS DISTINCT FROM x.readings OR r.median IS NULL OR x.median IS NULL OR abs(r.median - x.median) > 1e-9) AS mismatches
FROM recount r FULL JOIN stored x USING (connection_id, metric);
