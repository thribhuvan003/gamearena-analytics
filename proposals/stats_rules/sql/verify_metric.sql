-- Independent check of one rule, plain SQL, for the connections whose id starts with __P__
-- (run once per hex digit 0-f: the whole population in 16 bounded batches; one batch at a time).
-- One output row per connection: status plus the counts behind it, to compare with profile.py.
--
-- Rule (__METRIC__): a reading is bad when its value __TEST__. Readings with no value are kept:
-- they are not counted but they end a run. A run also ends at a reading that is not bad and at a
-- gap over 2 s between readings. __VIDEO__ = true: only readings at or after first_decode_at count,
-- and a connection with values but no first_decode_at is no_video.
-- Status: no_stats / metric_missing / no_video / insufficient_data (< 30 valid) /
-- affected (bad >= 25% of valid OR 30 bad in a row) / not_affected.
SET distsql_workmem = '32MiB';
WITH pop AS (
    SELECT connection_id, (extract(epoch FROM first_decode_at) * 1000)::INT8 AS video_at_ms
    FROM gamearena_derived.public.client_connection_summary
    WHERE connection_id::STRING LIKE '__P__%'
),
-- One reading per (connection, ts); a ts in two rows keeps the lower value (min ignores nulls).
readings AS (
    SELECT s.connection_id, (s.samples->'ts'->>(i - 1))::INT8 AS ts,
           min((s.samples->'__METRIC__'->>(i - 1))::FLOAT8) AS v
    FROM gamearena_analytics.public.session_telemetry_stats s, generate_series(1, s.sample_count) AS i
    WHERE s.source::STRING = 'client' AND s.connection_id::STRING LIKE '__P__%'
      AND jsonb_typeof(s.samples->'__METRIC__') = 'array'
      AND s.samples->'ts'->>(i - 1) IS NOT NULL
    GROUP BY 1, 2
),
any_valid AS (SELECT connection_id, count(v) AS n_all FROM readings GROUP BY 1),
judged_readings AS (
    SELECT r.connection_id, r.ts, r.v, coalesce(r.v __TEST__, false) AS bad
    FROM readings r JOIN pop p USING (connection_id)
    WHERE NOT __VIDEO__ OR r.ts >= p.video_at_ms
),
marked AS (
    SELECT connection_id, ts, v, bad,
           CASE WHEN bad AND NOT (coalesce(lag(bad) OVER w, false) AND ts - lag(ts) OVER w <= 2000) THEN 1 ELSE 0 END AS run_start
    FROM judged_readings WINDOW w AS (PARTITION BY connection_id ORDER BY ts)
),
runs AS (
    SELECT connection_id, bad, v, sum(run_start) OVER (PARTITION BY connection_id ORDER BY ts) AS run_id FROM marked
),
-- Readings from one run start to the next: its bad readings are exactly that run (a plain GROUP BY, which
-- can spill to disk; a window over the same groups cannot).
groups AS (
    SELECT connection_id, run_id, count(v) AS n, sum(v) AS total, count(*) FILTER (WHERE bad) AS bad FROM runs GROUP BY 1, 2
),
per AS (
    SELECT connection_id, sum(n) AS n, sum(bad) AS bad, max(bad) AS longest, sum(total) / nullif(sum(n), 0)::FLOAT8 AS mean
    FROM groups GROUP BY 1
),
client AS (
    SELECT DISTINCT connection_id FROM gamearena_analytics.public.session_telemetry_stats
    WHERE source::STRING = 'client' AND connection_id::STRING LIKE '__P__%'
)
SELECT p.connection_id,
       CASE WHEN c.connection_id IS NULL THEN 'no_stats'
            WHEN coalesce(a.n_all, 0) = 0 THEN 'metric_missing'
            WHEN __VIDEO__ AND p.video_at_ms IS NULL THEN 'no_video'
            WHEN coalesce(x.n, 0) = 0 THEN 'metric_missing'
            WHEN x.n < 30 THEN 'insufficient_data'
            WHEN x.bad >= 0.25 * x.n OR x.longest >= 30 THEN 'affected'
            ELSE 'not_affected' END AS status,
       coalesce(x.n, 0) AS n, coalesce(x.bad, 0) AS bad, coalesce(x.longest, 0) AS longest, x.mean
FROM pop p
LEFT JOIN client c ON c.connection_id = p.connection_id
LEFT JOIN any_valid a ON a.connection_id = p.connection_id
LEFT JOIN per x ON x.connection_id = p.connection_id
ORDER BY 1;
