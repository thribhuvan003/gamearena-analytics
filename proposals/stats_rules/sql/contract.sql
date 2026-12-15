-- Phase 1 measurement checks, read only. Readings are paired by array position i within one stats row.
SET distsql_workmem = '32MiB';

-- C1. Per browser: what decodeDuration and skippedFrames look like next to the FPS of the same reading.
-- If decodeDuration were ms per frame, decode > 1000 / fps would be rare at high fps; if it were a total
-- per second, decode / fps would be the per-frame time.
WITH r AS (
    SELECT d.browser_name AS browser,
           (s.samples->'fps'->>(i - 1))::FLOAT8 AS fps,
           (s.samples->'decodeDuration'->>(i - 1))::FLOAT8 AS dec,
           (s.samples->'skippedFrames'->>(i - 1))::FLOAT8 AS skip
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN gamearena_derived.public.client_connection_summary d ON d.connection_id = s.connection_id,
         generate_series(1, s.sample_count) AS i
    WHERE s.source::STRING = 'client'
)
SELECT browser, count(*) FILTER (WHERE fps > 0 AND dec IS NOT NULL) AS readings,
       round(avg(fps) FILTER (WHERE fps > 0 AND dec IS NOT NULL)::NUMERIC, 1) AS avg_fps,
       round(avg(dec) FILTER (WHERE fps > 0)::NUMERIC, 2) AS avg_decode,
       round((100 * avg((dec < 1)::INT) FILTER (WHERE fps > 0))::NUMERIC, 1) AS pct_decode_under_1,
       round((100 * avg((dec > 1000 / fps)::INT) FILTER (WHERE fps > 0))::NUMERIC, 1) AS pct_decode_over_frame_time,
       round(avg(skip) FILTER (WHERE fps > 0)::NUMERIC, 2) AS avg_skipped,
       round((100 * avg((skip > fps)::INT) FILTER (WHERE fps > 0))::NUMERIC, 1) AS pct_skipped_over_fps
FROM r GROUP BY 1 HAVING count(*) FILTER (WHERE fps > 0 AND dec IS NOT NULL) >= 10000 ORDER BY 2 DESC;

-- C2. Counter test on a 1/16 slice: does the next reading go up, stay or go down?
-- A running counter almost never goes down; an instantaneous or per-interval value goes both ways.
WITH r AS (
    SELECT m, (s.samples->m->>(i - 1))::FLOAT8 - (s.samples->m->>(i - 2))::FLOAT8 AS diff
    FROM gamearena_analytics.public.session_telemetry_stats s,
         unnest(ARRAY['decodeDuration', 'encodeDuration', 'latency', 'jitter']) AS m,
         generate_series(2, s.sample_count) AS i
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%'
)
SELECT m AS metric, count(diff) AS pairs, count(*) FILTER (WHERE diff > 0) AS up,
       count(*) FILTER (WHERE diff = 0) AS same, count(*) FILTER (WHERE diff < 0) AS down
FROM r GROUP BY 1 ORDER BY 1;

-- C3. Is jitter computed from latency? Compare jitter with the latency change from the previous reading.
WITH r AS (
    SELECT (s.samples->'jitter'->>(i - 1))::FLOAT8 AS jit,
           (s.samples->'latency'->>(i - 1))::FLOAT8 AS lat,
           abs((s.samples->'latency'->>(i - 1))::FLOAT8 - (s.samples->'latency'->>(i - 2))::FLOAT8) AS lat_change
    FROM gamearena_analytics.public.session_telemetry_stats s, generate_series(2, s.sample_count) AS i
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%'
)
SELECT count(*) AS readings,
       round(corr(jit, lat_change)::NUMERIC, 3) AS corr_with_latency_change,
       round(corr(jit, lat)::NUMERIC, 3) AS corr_with_latency,
       round((100 * avg((jit = lat_change)::INT))::NUMERIC, 1) AS pct_equal_change,
       round(avg(jit)::NUMERIC, 1) AS avg_jitter, round(avg(lat_change)::NUMERIC, 1) AS avg_latency_change
FROM r WHERE jit IS NOT NULL AND lat_change IS NOT NULL AND lat < 10000;

-- C4. When are FPS readings null or zero? Reading time against the connection's first decoded frame (1/16 slice).
WITH r AS (
    SELECT CASE WHEN d.first_decode_at IS NULL THEN 'no first decode'
                WHEN (s.samples->'ts'->>(i - 1))::INT8 < (extract(epoch FROM d.first_decode_at) * 1000)::INT8 THEN 'before first decode'
                ELSE 'after first decode' END AS phase,
           s.samples->'fps'->>(i - 1) AS fps
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN gamearena_derived.public.client_connection_summary d ON d.connection_id = s.connection_id,
         generate_series(1, s.sample_count) AS i
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%'
)
SELECT phase, count(*) AS readings, count(*) FILTER (WHERE fps IS NULL) AS null_fps,
       count(*) FILTER (WHERE fps::FLOAT8 = 0) AS zero_fps, count(*) FILTER (WHERE fps::FLOAT8 > 0) AS positive_fps
FROM r GROUP BY 1 ORDER BY 1;
