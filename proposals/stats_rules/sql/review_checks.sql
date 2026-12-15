-- Checks of the logic review's main claims, read only and light (no per-reading joins).
SET distsql_workmem = '32MiB';

-- R1. FPS values near 30 on the 1/16 slice: is 30 a cap that the '< 30' limit cuts through?
SELECT (s.samples->'fps'->>(i - 1))::FLOAT8 AS fps, count(*) AS readings
FROM gamearena_analytics.public.session_telemetry_stats s, generate_series(1, s.sample_count) AS i
WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%'
  AND (s.samples->'fps'->>(i - 1))::FLOAT8 BETWEEN 26 AND 34
GROUP BY 1 ORDER BY 1;

-- R4. Does the stats stream cover the end of the connection? Last bucket_end vs disconnected_at, per outcome.
WITH last AS (
    SELECT connection_id, max(bucket_end) AS last_reading
    FROM gamearena_analytics.public.session_telemetry_stats
    WHERE source::STRING = 'client' AND connection_id IS NOT NULL GROUP BY 1)
SELECT d.outcome, count(*) AS with_stats,
       count(*) FILTER (WHERE d.disconnected_at - l.last_reading > INTERVAL '60 seconds') AS stops_over_60s_before_end,
       count(*) FILTER (WHERE d.disconnected_at - l.last_reading BETWEEN INTERVAL '5 seconds' AND INTERVAL '15 seconds') AS stops_5_to_15s_before,
       count(*) FILTER (WHERE l.last_reading > d.disconnected_at) AS reading_after_disconnect
FROM gamearena_derived.public.client_connection_summary d JOIN last l USING (connection_id)
GROUP BY 1 ORDER BY 2 DESC;
