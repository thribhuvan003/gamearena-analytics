-- Recomputes stats.py's numbers in plain SQL for the connections __LO__ to __HI__ (run_verify.sh fills in the placeholders).
SET distsql_workmem = '32MiB';
WITH pop AS (
    SELECT connection_id, first_decode_at, disconnected_at
    FROM gamearena_derived.public.client_connection_summary
    WHERE connection_id BETWEEN '__LO__'::UUID AND '__HI__'::UUID
),
-- One row per (connection, ts). min() keeps the lower value of a ts in two rows and ignores nulls, but a
-- null reading stays a row, so it ends a run. has_fps: an fps value, even null, exists at that index.
readings AS (
    SELECT s.connection_id, t.ts::INT8 AS ts,
           '1970-01-01 00:00:00+00:00'::TIMESTAMPTZ + t.ts::INT8 * INTERVAL '1 millisecond' AS reading_at,
           min((s.samples->'fps'->>(t.i - 1))::FLOAT8) AS fps,
           bool_or(s.samples->'fps'->(t.i - 1) IS NOT NULL) AS has_fps,
           min((s.samples->'latency'->>(t.i - 1))::FLOAT8) AS latency,
           min((s.samples->'jitter'->>(t.i - 1))::FLOAT8) AS jitter,
           min((s.samples->'bitrate'->>(t.i - 1))::FLOAT8) AS bitrate
    FROM gamearena_analytics.public.session_telemetry_stats s,
         jsonb_array_elements_text(s.samples->'ts') WITH ORDINALITY AS t(ts, i)
    WHERE s.source::STRING = 'client' AND s.connection_id BETWEEN '__LO__'::UUID AND '__HI__'::UUID
      AND t.ts IS NOT NULL
    GROUP BY 1, 2, 3
),
-- Compared as timestamps, so a reading at the very ms of first decode or disconnect counts, as in stats.py.
played AS (
    SELECT r.*, r.ts - lag(r.ts) OVER (PARTITION BY r.connection_id ORDER BY r.ts) AS gap,
           coalesce(p.first_decode_at <= r.reading_at AND (p.disconnected_at IS NULL OR r.reading_at <= p.disconnected_at), false) AS in_window
    FROM readings r JOIN pop p USING (connection_id)
),
marked AS (
    SELECT connection_id, ts, low,
           CASE WHEN low AND NOT (coalesce(lag(low) OVER w, false) AND ts - lag(ts) OVER w <= __MAX_GAP_MS__) THEN 1 ELSE 0 END AS run_start
    FROM (SELECT connection_id, ts, coalesce(fps < __LOW_FPS__, false) AS low FROM played WHERE in_window AND has_fps) f
    WINDOW w AS (PARTITION BY connection_id ORDER BY ts)
),
-- Readings from one run start to the next: their low readings are exactly that run. A plain GROUP BY, which can
-- spill to disk: an unbounded window over the same groups ran out of memory.
runs AS (
    SELECT connection_id, count(*) FILTER (WHERE low) AS lows
    FROM (SELECT connection_id, low, sum(run_start) OVER (PARTITION BY connection_id ORDER BY ts) AS run_id FROM marked) m
    GROUP BY connection_id, run_id
),
fps_runs AS (
    SELECT connection_id, sum(lows) AS low_fps_count, max(lows) AS longest_low_fps_run FROM runs GROUP BY 1
),
per AS (
    SELECT connection_id, max(ts) AS last_ts, count(*) FILTER (WHERE gap > __MAX_GAP_MS__) AS gap_count,
           count(fps) FILTER (WHERE in_window) AS fps_count, sum(fps) FILTER (WHERE in_window) AS fps_sum,
           count(latency) FILTER (WHERE in_window) AS latency_count, sum(latency) FILTER (WHERE in_window) AS latency_sum,
           count(jitter) FILTER (WHERE in_window) AS jitter_count, sum(jitter) FILTER (WHERE in_window) AS jitter_sum,
           count(bitrate) FILTER (WHERE in_window) AS bitrate_count, sum(bitrate) FILTER (WHERE in_window) AS bitrate_sum
    FROM played GROUP BY 1
),
-- Medians by rank: the middle value, or the mean of the middle two. Not percentile_cont, which cannot spill to disk.
median_input AS (
    SELECT connection_id, 'latency' AS metric, latency AS v FROM played WHERE in_window AND latency IS NOT NULL
    UNION ALL
    SELECT connection_id, 'jitter', jitter FROM played WHERE in_window AND jitter IS NOT NULL
),
ranked AS (
    SELECT connection_id, metric, v, row_number() OVER (PARTITION BY connection_id, metric ORDER BY v) AS rn FROM median_input
),
sizes AS (SELECT connection_id, metric, count(*) AS n FROM median_input GROUP BY 1, 2),
medians AS (
    SELECT connection_id, avg(v) FILTER (WHERE metric = 'latency') AS latency_median, avg(v) FILTER (WHERE metric = 'jitter') AS jitter_median
    FROM ranked JOIN sizes USING (connection_id, metric)
    WHERE rn IN ((n + 1) // 2, (n + 2) // 2)
    GROUP BY 1
)
SELECT p.connection_id, p.last_ts, p.gap_count, p.fps_count, coalesce(p.fps_sum, 0)::FLOAT8 AS fps_sum,
       coalesce(f.low_fps_count, 0) AS low_fps_count, coalesce(f.longest_low_fps_run, 0) AS longest_low_fps_run,
       p.latency_count, coalesce(p.latency_sum, 0)::FLOAT8 AS latency_sum, m.latency_median,
       p.jitter_count, coalesce(p.jitter_sum, 0)::FLOAT8 AS jitter_sum, m.jitter_median,
       p.bitrate_count, coalesce(p.bitrate_sum, 0)::FLOAT8 AS bitrate_sum
FROM per p LEFT JOIN fps_runs f USING (connection_id) LEFT JOIN medians m USING (connection_id)
ORDER BY 1;
