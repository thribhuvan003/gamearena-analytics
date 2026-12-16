-- check_stats.sql: part of just check. Recounts connection_stats for one batch of sessions (the ids parameter), about
-- 3,000 raw stats rows, so the recount never holds every reading at once. pipeline/status.py runs it per batch and adds the numbers up.
-- Only reads. The raw stats table is the default; just check swaps in ANALYTICS_STATS_TABLE.
--
-- connection_stats, recounted by a different route: SQL array expansion and percentile_cont(0.5) instead of
-- Python's statistics.median (both interpolate the middle two of an even count). The same rules as classify.py:
-- client-reported rows with this session and connection, each value paired with ts at the same position, both JSON
-- numbers, ts (epoch ms) up to the final disconnect; a ts or metric that is not an array has no readings. Only stats rows
-- that existed when the session was saved. Also compares the session and the first and last reading's time (to 1 ms).
-- Grain: raw = one row per reading; recount = one row per connection and metric. The join to the summary is one row
-- per connection, so it cannot multiply readings.
WITH batch AS (
    SELECT s.id, c.connection_id, c.session_id, c.disconnected_at, s.samples
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN client_connection_summary c ON c.connection_id = s.connection_id AND c.session_id = s.session_id
    JOIN processed_sessions p ON p.session_id = s.session_id AND s.created_at <= p.processed_at
    WHERE s.session_id = ANY(%(ids)s::UUID[])
      AND s.source::TEXT = 'client'
),
-- One row per array position: set-returning functions in the SELECT list step through the arrays together, position by
-- position (a shorter array gives NULL), like Python's zip. Expanding them in FROM, or reading each value with ->(i),
-- runs a step per raw row and was 3-5 times slower.
positions AS (
    SELECT b.id,
        jsonb_array_elements(CASE WHEN jsonb_typeof(b.samples->'ts') = 'array' THEN b.samples->'ts' ELSE '[]' END) AS ts,
        jsonb_array_elements(CASE WHEN jsonb_typeof(b.samples->'fps') = 'array' THEN b.samples->'fps' ELSE '[]' END) AS fps,
        jsonb_array_elements(CASE WHEN jsonb_typeof(b.samples->'latency') = 'array' THEN b.samples->'latency' ELSE '[]' END) AS latency,
        jsonb_array_elements(CASE WHEN jsonb_typeof(b.samples->'jitter') = 'array' THEN b.samples->'jitter' ELSE '[]' END) AS jitter,
        jsonb_array_elements(CASE WHEN jsonb_typeof(b.samples->'bitrate') = 'array' THEN b.samples->'bitrate' ELSE '[]' END) AS bitrate
    FROM batch b
),
readings AS (
    SELECT id, 'fps' AS metric, (fps #>> '{}')::FLOAT8 AS value, (ts #>> '{}')::FLOAT8 AS ts_ms
    FROM positions WHERE jsonb_typeof(ts) = 'number' AND jsonb_typeof(fps) = 'number'
    UNION ALL
    SELECT id, 'latency' AS metric, (latency #>> '{}')::FLOAT8 AS value, (ts #>> '{}')::FLOAT8 AS ts_ms
    FROM positions WHERE jsonb_typeof(ts) = 'number' AND jsonb_typeof(latency) = 'number'
    UNION ALL
    SELECT id, 'jitter' AS metric, (jitter #>> '{}')::FLOAT8 AS value, (ts #>> '{}')::FLOAT8 AS ts_ms
    FROM positions WHERE jsonb_typeof(ts) = 'number' AND jsonb_typeof(jitter) = 'number'
    UNION ALL
    SELECT id, 'bitrate' AS metric, (bitrate #>> '{}')::FLOAT8 AS value, (ts #>> '{}')::FLOAT8 AS ts_ms
    FROM positions WHERE jsonb_typeof(ts) = 'number' AND jsonb_typeof(bitrate) = 'number'
),
raw AS (
    SELECT b.connection_id, b.session_id, r.metric, r.value, r.ts_ms,
        b.disconnected_at IS NOT NULL AND r.ts_ms > extract(epoch FROM b.disconnected_at) * 1000 AS after_disconnect
    FROM readings r
    JOIN batch b ON b.id = r.id
),
recount AS (
    SELECT connection_id, session_id, metric, count(*) AS readings,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS median,
        min(ts_ms) AS first_ms, max(ts_ms) AS last_ms
    FROM raw
    WHERE NOT after_disconnect
    GROUP BY connection_id, session_id, metric
)
SELECT
    count(*) AS connection_stats_rows,
    count(*) FILTER (WHERE x.connection_id IS NULL) AS stats_missing,
    count(*) FILTER (WHERE r.connection_id IS NULL) AS stats_extra,
    count(*) FILTER (
        WHERE r.session_id <> x.session_id
           OR r.readings <> x.readings
           OR abs(r.median - x.median) > 1e-9 * greatest(1, abs(r.median))
           OR abs(extract(epoch FROM x.first_ts)::FLOAT8 * 1000 - r.first_ms) > 1
           OR abs(extract(epoch FROM x.last_ts)::FLOAT8 * 1000 - r.last_ms) > 1
    ) AS stats_wrong,
    -- Information: readings left out because they came after the final disconnect (pending KC).
    (SELECT count(*) FROM raw WHERE after_disconnect) AS readings_after_disconnect
FROM recount r
FULL JOIN (SELECT * FROM connection_stats WHERE session_id = ANY(%(ids)s::UUID[])) x
    ON x.connection_id = r.connection_id AND x.metric = r.metric
