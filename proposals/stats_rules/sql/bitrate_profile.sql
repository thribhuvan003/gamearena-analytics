-- Bitrate and downloadSpeed per reading, on the 1/16 slice of connections whose id starts with 0.
-- Raw values (unit not confirmed). "stream" = readings at or after first_decode_at.
SET distsql_workmem = '32MiB';
WITH r AS (
  SELECT s.connection_id, c.browser_name AS browser,
         (s.samples->'ts'->>i)::INT8 AS ts, (s.samples->'bitrate'->>i)::FLOAT8 AS b,
         (s.samples->'downloadSpeed'->>i)::FLOAT8 AS d, (s.samples->'fps'->>i)::FLOAT8 AS f,
         ((s.samples->'ts'->>i)::INT8 >= (extract(epoch FROM c.first_decode_at) * 1000)::INT8) AS stream
  FROM gamearena_analytics.public.session_telemetry_stats s
  JOIN gamearena_derived.public.client_connection_summary c ON c.connection_id = s.connection_id,
       generate_series(0, jsonb_array_length(s.samples->'ts') - 1) AS i
  WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '0%'
)
SELECT coalesce(stream::STRING, 'no video') AS part, count(*) AS readings,
       count(*) FILTER (WHERE b IS NULL) AS b_null, count(*) FILTER (WHERE b = 0) AS b_zero,
       percentile_cont(0.05) WITHIN GROUP (ORDER BY b) AS b_p05, percentile_cont(0.5) WITHIN GROUP (ORDER BY b) AS b_p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY b) AS b_p95, max(b) AS b_max,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY d) AS d_p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY d) AS d_p95,
       count(*) FILTER (WHERE d IS NULL) AS d_null, count(*) FILTER (WHERE d = 0) AS d_zero,
       corr(b, f) AS corr_b_fps, corr(b, d) AS corr_b_d,
       count(*) FILTER (WHERE b IS NOT NULL AND b = floor(b)) AS b_whole
FROM r GROUP BY 1 ORDER BY 1;
