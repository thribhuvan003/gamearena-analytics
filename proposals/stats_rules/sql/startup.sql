-- Is low FPS concentrated at the start of the stream? Seconds since the connection's first FPS reading
-- (1/16 slice), share of readings under 30 FPS per period.
SET distsql_workmem = '32MiB';
WITH r AS (
    SELECT s.connection_id, (s.samples->'ts'->>(i - 1))::INT8 AS ts, (s.samples->'fps'->>(i - 1))::FLOAT8 AS fps
    FROM gamearena_analytics.public.session_telemetry_stats s, generate_series(1, s.sample_count) AS i
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%' AND s.samples->'fps'->>(i - 1) IS NOT NULL
),
t AS (SELECT fps, (ts - min(ts) OVER (PARTITION BY connection_id)) / 1000 AS sec FROM r)
SELECT CASE WHEN sec < 5 THEN '0-5 s' WHEN sec < 10 THEN '5-10 s' WHEN sec < 30 THEN '10-30 s' WHEN sec < 120 THEN '30-120 s' ELSE '120 s +' END AS since_first_reading,
       count(*) AS readings, round((100 * avg((fps < 30)::INT))::NUMERIC, 1) AS pct_below_30
FROM t GROUP BY 1 ORDER BY min(sec);
