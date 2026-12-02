-- check.sql (just check): works the client-level results out again from the raw events in plain SQL, independently of the Python,
-- and compares. Every *_missing, *_extra and *_wrong must be 0. stale_sessions is 0 when no session has events newer than its last processing.
-- Run in the derived database. The raw table below is the default ANALYTICS_EVENTS_TABLE; change it here if yours differs.

-- Check 1, client connections: one outcome per client connection in a processed session; its video time, end time, host_left reason and how far it got.
WITH conn AS (
    SELECT e.connection_id,
           e.session_id,
           min(e.recorded_at) FILTER (WHERE e.source::TEXT = 'client' AND e.payload->>'event' = 'media.first_decode') AS video_at,
           max(e.recorded_at) FILTER (WHERE e.event_type::TEXT = 'client_disconnected') AS ended_at,
           CASE WHEN bool_or(e.source::TEXT = 'client' AND e.payload->>'event' = 'media.first_decode') THEN 'video'
                WHEN bool_or(e.source::TEXT = 'client' AND e.payload->>'event' = 'ice.gathering.complete') THEN 'ice'
                WHEN bool_or(e.source::TEXT = 'client') THEN 'client' ELSE 'server' END AS reached
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id
    WHERE e.connection_role::TEXT = 'client' AND e.connection_id IS NOT NULL
    GROUP BY e.connection_id, e.session_id
),
host_end AS (
    SELECT DISTINCT c.connection_id
    FROM conn c
    JOIN gamearena_analytics.public.session_telemetry_events h ON h.session_id = c.session_id
     AND h.event_type::TEXT IN ('host_disconnected', 'session_ended')
     AND h.recorded_at BETWEEN c.ended_at - INTERVAL '5 seconds' AND c.ended_at + INTERVAL '5 seconds'
)
SELECT count(*) AS client_connections,
       count(*) FILTER (WHERE o.connection_id IS NULL) AS outcomes_missing,
       (SELECT count(*) FROM client_outcomes x WHERE NOT EXISTS (SELECT 1 FROM conn WHERE conn.connection_id = x.connection_id)) AS outcomes_extra,
       count(*) FILTER (WHERE o.video_at IS DISTINCT FROM c.video_at) AS video_wrong,
       count(*) FILTER (WHERE o.ended_at IS DISTINCT FROM c.ended_at) AS ended_wrong,
       count(*) FILTER (WHERE (c.ended_at IS NULL) <> (o.end_reason = 'no_end_recorded')) AS no_end_wrong,
       count(*) FILTER (WHERE c.ended_at IS NOT NULL AND (h.connection_id IS NOT NULL) <> (o.end_reason = 'host_left')) AS host_left_wrong,
       count(*) FILTER (WHERE o.reached IS DISTINCT FROM c.reached) AS reached_wrong
FROM conn c
LEFT JOIN client_outcomes o ON o.connection_id = c.connection_id
LEFT JOIN host_end h ON h.connection_id = c.connection_id;

-- Check 2, client warn/error events: every one in a processed session is stored once, and after_end means after its connection's final disconnect.
WITH raw AS (
    SELECT e.id, e.recorded_at, e.connection_id
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id
    WHERE e.level::TEXT IN ('warn', 'error')
      AND ((e.connection_id IS NOT NULL AND e.connection_role::TEXT = 'client')
           OR (e.connection_id IS NULL AND e.source::TEXT = 'client'))
)
SELECT count(*) AS client_problem_events,
       count(*) FILTER (WHERE s.id IS NULL) AS events_missing,
       (SELECT count(*) FROM client_events x WHERE NOT EXISTS (SELECT 1 FROM raw WHERE raw.id = x.id)) AS events_extra,
       count(*) FILTER (WHERE s.id IS NOT NULL AND r.connection_id IS NOT NULL
                          AND (s.period = 'after_end') <> (o.ended_at IS NOT NULL AND r.recorded_at > o.ended_at)) AS after_end_wrong,
       count(*) FILTER (WHERE s.id IS NOT NULL AND (r.connection_id IS NULL) <> (s.period = 'no_connection')) AS no_connection_wrong
FROM raw r
LEFT JOIN client_events s ON s.id = r.id
LEFT JOIN client_outcomes o ON o.connection_id = r.connection_id;

-- Check 3, processing: sessions with events newer than their last processing (they are picked up when ready again).
SELECT count(*) AS processed_sessions,
       count(*) FILTER (WHERE r.last_event_at > p.last_event_at) AS stale_sessions
FROM processed_sessions p
JOIN (SELECT session_id, max(recorded_at) AS last_event_at FROM gamearena_analytics.public.session_telemetry_events GROUP BY session_id) r
  ON r.session_id = p.session_id;

-- Check 4, rules coverage (information, not an error): client warn/error events no rule in pipeline/rules.py matches yet.
SELECT signature, count(*) AS events, min(recorded_at) AS first_seen, max(recorded_at) AS last_seen
FROM client_events
WHERE category = 'uncategorized'
GROUP BY signature
ORDER BY events DESC
LIMIT 20;
