-- Independent check of the telemetry-gap facts, plain SQL, connections whose id starts with __P__.
-- Reading times: every ts of every client stats row (any metric). One output row per connection
-- with client stats: first and last reading time, gaps over 2 s between consecutive readings.
SET distsql_workmem = '32MiB';
WITH t AS (
    SELECT DISTINCT s.connection_id, x::INT8 AS ts
    FROM gamearena_analytics.public.session_telemetry_stats s, jsonb_array_elements_text(s.samples->'ts') AS x
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '__P__%'
),
g AS (SELECT connection_id, ts, ts - lag(ts) OVER (PARTITION BY connection_id ORDER BY ts) AS gap FROM t)
SELECT g.connection_id, min(ts) AS first_ts, max(ts) AS last_ts,
       count(*) FILTER (WHERE gap > 2000) AS gaps_over_2s,
       coalesce(sum(gap) FILTER (WHERE gap > 2000), 0) / 1000.0 AS gap_seconds
FROM g JOIN gamearena_derived.public.client_connection_summary d ON d.connection_id = g.connection_id
GROUP BY 1 ORDER BY 1;
