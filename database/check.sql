-- check.sql (just check): works the client-level results out again from the raw events in plain SQL, independently of the Python,
-- and compares. Every *_missing, *_extra and *_wrong must be 0. Run in the derived database. The raw table below is the default
-- ANALYTICS_EVENTS_TABLE (and gamearena_source.public.session_client_connections the default ANALYTICS_CONNECTIONS_TABLE), change them
-- here if yours differ. The error test here is written separately from pipeline/rules.py on purpose: an error is level error, a 'failed'
-- state, an event named .failure, .error, .exhausted or .failed, or the server's close 1006 / i/o timeout; except ICE candidate errors (701, a warning) and the app's '400 Session has ended'
-- (logged after the session was already over). A connection whose client_connected and final client_disconnected are at most 2 seconds
-- apart is too short: not stored, so not expected here either. The final disconnect is the last one, unless the client connected again after it.

-- Check 1, connections: one outcome per client connection in a processed session, its milestones, its errors, its error type and its outcome.
WITH logged AS (
    SELECT e.connection_id, e.session_id, e.recorded_at AS t, e.source::TEXT AS source, e.level::TEXT AS level,
           coalesce(e.payload->>'event', e.event_type::TEXT) AS event, coalesce(e.payload->>'state', '') AS state, lower(coalesce(e.message, '')) AS message,
           lower(coalesce(e.payload->>'reason', e.payload->>'errorText', e.message, '')) AS text, coalesce(e.payload->>'code', e.payload->>'errorCode', '') AS code
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id
    WHERE e.connection_role::TEXT = 'client' AND e.connection_id IS NOT NULL
),
ev AS (
    SELECT *, (level = 'error' OR state = 'failed' OR event LIKE '%.failure' OR event LIKE '%.error' OR event LIKE '%.exhausted' OR event LIKE '%.failed'
               OR (event = 'ws_error' AND (message LIKE '%close 1006%' OR message LIKE '%i/o timeout%')))
              AND event <> 'ice.candidate.error'
              AND NOT (event IN ('pipeline.connect.failure', 'pipeline.connection.dropped') AND code = '400' AND text LIKE '%session has ended%') AS bad
    FROM logged
),
times AS (
    SELECT connection_id,
           min(t) AS first_event_at,
           min(t) FILTER (WHERE event = 'client_connected') AS connected_at,
           min(t) FILTER (WHERE event = 'ice.gathering.complete' AND source = 'client') AS ice_gathered_at,
           max(t) FILTER (WHERE event IN ('client_connected', 'client_reconnected')) AS last_connect,
           min(t) FILTER (WHERE event = 'media.first_decode' AND source = 'client') AS video_at,
           max(t) FILTER (WHERE event = 'client_disconnected') AS last_disconnect,
           count(*) FILTER (WHERE bad) AS error_count,
           min(t) FILTER (WHERE bad) AS first_error_at,
           min(t) FILTER (WHERE bad AND event = 'webrtc.connection.state') AS webrtc_at,
           min(t) FILTER (WHERE bad AND event = 'ice.connection.state') AS ice_at,
           min(t) FILTER (WHERE bad AND event = 'ws_error') AS ws_at
    FROM ev
    GROUP BY connection_id
),
conn AS (
    SELECT *, error_count > 0 AS has_errors, coalesce(webrtc_at, ice_at, ws_at, first_error_at) AS error_type_at,
           CASE WHEN webrtc_at IS NOT NULL THEN 'webrtc.connection.state · failed' WHEN ice_at IS NOT NULL THEN 'ice.connection.state · failed'
                WHEN ws_at IS NOT NULL THEN 'ws_error' WHEN first_error_at IS NOT NULL THEN 'other errors' END AS error_type
    FROM (SELECT *, CASE WHEN last_connect > last_disconnect THEN NULL ELSE last_disconnect END AS disconnected_at FROM times)
    WHERE NOT coalesce(disconnected_at - connected_at <= INTERVAL '2 seconds', false)
),
expected AS (
    SELECT *, CASE WHEN video_at IS NOT NULL AND has_errors THEN 'video_with_errors'
                   WHEN video_at IS NOT NULL AND connected_at <= video_at AND video_at <= disconnected_at THEN 'completed_without_errors'
                   WHEN video_at IS NOT NULL THEN 'video_incomplete_without_errors'
                   WHEN has_errors THEN 'no_video_with_errors'
                   ELSE 'no_video_without_errors' END AS outcome
    FROM conn
)
SELECT count(*) AS client_connections,
       count(*) FILTER (WHERE o.connection_id IS NULL) AS outcomes_missing,
       (SELECT count(*) FROM client_outcomes x WHERE NOT EXISTS (SELECT 1 FROM conn WHERE conn.connection_id = x.connection_id)) AS outcomes_extra,
       count(*) FILTER (WHERE o.started_at IS DISTINCT FROM coalesce(c.connected_at, c.first_event_at) OR o.ice_gathered_at IS DISTINCT FROM c.ice_gathered_at
                          OR o.connected_at IS DISTINCT FROM c.connected_at OR o.video_at IS DISTINCT FROM c.video_at
                          OR o.disconnected_at IS DISTINCT FROM c.disconnected_at) AS milestones_wrong,
       count(*) FILTER (WHERE o.has_errors IS DISTINCT FROM c.has_errors OR o.error_count IS DISTINCT FROM c.error_count) AS errors_wrong,
       count(*) FILTER (WHERE o.error_type IS DISTINCT FROM c.error_type OR o.error_type_at IS DISTINCT FROM c.error_type_at
                          OR o.first_error_at IS DISTINCT FROM c.first_error_at) AS error_type_wrong,
       count(*) FILTER (WHERE o.outcome IS DISTINCT FROM c.outcome) AS outcome_wrong
FROM expected c
LEFT JOIN client_outcomes o ON o.connection_id = c.connection_id;

-- Check 2, a clean connection has no linked error, and every outcome's error flag agrees with its stored error events.
SELECT count(*) FILTER (WHERE o.outcome = 'completed_without_errors' AND e.connection_id IS NOT NULL) AS clean_with_errors_wrong,
       count(*) FILTER (WHERE o.has_errors <> (e.connection_id IS NOT NULL)) AS error_flag_vs_events_wrong
FROM client_outcomes o
LEFT JOIN (SELECT DISTINCT connection_id FROM client_events WHERE kind = 'error' AND connection_id IS NOT NULL) e ON e.connection_id = o.connection_id;

-- Check 3, events: every warn / error / failed event of a client connection is stored once (and nothing else but activity).
WITH raw AS (
    SELECT e.id
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id
    WHERE e.connection_id IS NOT NULL AND e.connection_role::TEXT = 'client' 
      AND (e.level::TEXT IN ('warn', 'error') OR e.payload->>'state' = 'failed' OR e.payload->>'event' LIKE '%.failure' OR e.payload->>'event' LIKE '%.error'
           OR e.payload->>'event' LIKE '%.exhausted' OR e.payload->>'event' LIKE '%.failed')
      AND e.connection_id NOT IN (   -- too short (connected and finally disconnected within 2 seconds): not stored
          SELECT b.connection_id FROM gamearena_analytics.public.session_telemetry_events b
          JOIN processed_sessions bp ON bp.session_id = b.session_id
          WHERE b.connection_role::TEXT = 'client' AND b.connection_id IS NOT NULL
          GROUP BY b.connection_id
          HAVING max(b.recorded_at) FILTER (WHERE b.event_type::TEXT = 'client_disconnected')
                 >= max(b.recorded_at) FILTER (WHERE b.event_type::TEXT IN ('client_connected', 'client_reconnected'))
             AND max(b.recorded_at) FILTER (WHERE b.event_type::TEXT = 'client_disconnected')
                 - min(b.recorded_at) FILTER (WHERE b.event_type::TEXT = 'client_connected') <= INTERVAL '2 seconds')
)
SELECT count(*) AS raw_events,
       count(*) FILTER (WHERE s.id IS NULL) AS events_missing,
       (SELECT count(*) FROM client_events x WHERE x.kind <> 'activity' AND NOT EXISTS (SELECT 1 FROM raw WHERE raw.id = x.id)) AS events_extra
FROM raw r
LEFT JOIN client_events s ON s.id = r.id;

-- Check 3b, the same logged error (event and message, as in the raw table) is always in one family, so it never shows up in two places.
-- (Compared on the raw message: an app report is shown by its code alone, and one code can belong to different errors.)
SELECT count(*) AS errors_in_two_families_wrong
FROM (SELECT coalesce(r.payload->>'event', r.event_type::TEXT) AS event,
             coalesce(r.payload->>'reason', r.payload->>'errorText', r.message, '') AS message
      FROM client_events e
      JOIN gamearena_analytics.public.session_telemetry_events r ON r.id = e.id
      WHERE e.kind = 'error'
      GROUP BY 1, 2
      HAVING count(DISTINCT e.event_family) > 1);

-- Check 3c, devices: every connection carries its own user agent from the connection table, and every parsed field is filled.
SELECT count(*) AS connections,
       count(*) FILTER (WHERE o.user_agent IS DISTINCT FROM s.user_agent) AS user_agent_wrong,
       count(*) FILTER (WHERE o.device_type IS NULL OR o.os_name IS NULL OR o.os_version IS NULL OR o.browser_name IS NULL
                          OR o.browser_version IS NULL OR o.browser_engine IS NULL) AS device_fields_missing,
       count(*) FILTER (WHERE s.id IS NULL) AS no_connection_row_info
FROM client_outcomes o
LEFT JOIN gamearena_source.public.session_client_connections s ON s.id = o.connection_id;

-- Check 4, processing: sessions whose events changed since they were classified (picked up by the next run once ready).
SELECT count(*) AS processed_sessions,
       count(*) FILTER (WHERE r.events <> p.event_count OR r.last_event_at <> p.last_event_at) AS changed_since
FROM processed_sessions p
JOIN (SELECT session_id, count(*) AS events, max(recorded_at) AS last_event_at
      FROM gamearena_analytics.public.session_telemetry_events GROUP BY session_id) r ON r.session_id = p.session_id;

-- Check 5, rules coverage (information, not a failure): errors and warnings no specific rule names yet.
SELECT kind, event_family, signature, count(*) AS events, count(DISTINCT connection_id) AS connections
FROM client_events
WHERE category = 'uncategorized'
GROUP BY kind, event_family, signature
ORDER BY events DESC
LIMIT 20;
