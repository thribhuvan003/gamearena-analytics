-- just check: works the results out again from the raw telemetry in plain SQL and compares. Only reads.
-- Every *_missing, *_extra and *_wrong must be 0; just check fails otherwise. Each check builds on the ones before it.
--
-- The rules are written here a second time on purpose, separately from pipeline/rules.py and
-- pipeline/classify.py, so a mistake in one of them shows.
--
-- The three raw tables are the defaults; just check swaps in ANALYTICS_EVENTS_TABLE,
-- ANALYTICS_CONNECTIONS_TABLE and ANALYTICS_STATS_TABLE. Events with a future date do not count until that time.


-- Check 1, connections: each client connection of a processed session is stored once, with the right times.
-- Left out: connections that ended 2 seconds or less after they connected.
WITH times AS (
    SELECT
        e.connection_id,
        min(e.session_id::TEXT)::UUID AS session_id,
        min(e.recorded_at) AS first_event_at,
        min(e.recorded_at) FILTER (WHERE e.event_type::TEXT = 'client_connected') AS connected_at,
        max(e.recorded_at) FILTER (
            WHERE e.event_type::TEXT IN ('client_connected', 'client_reconnected')
        ) AS last_connect_at,
        max(e.recorded_at) FILTER (WHERE e.event_type::TEXT = 'client_disconnected') AS last_disconnect_at,
        min(e.recorded_at) FILTER (
            WHERE e.source::TEXT = 'client' AND e.payload->>'event' = 'ice.gathering.complete'
        ) AS ice_gathering_complete_at,
        min(e.recorded_at) FILTER (
            WHERE e.source::TEXT = 'client' AND e.payload->>'event' = 'media.first_decode'
        ) AS first_decode_at,
        count(*) FILTER (WHERE e.event_type::TEXT = 'client_reconnected') AS reconnect_count,
        bool_or(e.source::TEXT = 'client') AS client_logged_events
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id AND p.processed_at IS NOT NULL
    WHERE e.connection_role::TEXT = 'client'
      AND e.connection_id IS NOT NULL
      AND e.recorded_at <= now()
    GROUP BY e.connection_id
),
with_end AS (
    -- Connected again after the last disconnect: the real end was not logged.
    SELECT
        *,
        CASE WHEN last_connect_at > last_disconnect_at THEN NULL ELSE last_disconnect_at END AS disconnected_at
    FROM times
),
expected AS (
    SELECT
        *,
        coalesce(connected_at <= first_decode_at AND first_decode_at <= disconnected_at, false) AS lifecycle_complete
    FROM with_end
    WHERE NOT coalesce(disconnected_at - connected_at <= INTERVAL '2 seconds', false)
)
SELECT
    count(*) AS client_connections,
    (SELECT count(*) FROM with_end) - count(*) AS too_short_left_out,
    count(*) FILTER (WHERE o.connection_id IS NULL) AS connections_missing,
    (
        SELECT count(*)
        FROM client_connection_summary x
        WHERE NOT EXISTS (SELECT 1 FROM expected WHERE expected.connection_id = x.connection_id)
    ) AS connections_extra,
    count(*) FILTER (WHERE o.session_id IS DISTINCT FROM e.session_id) AS session_wrong,
    count(*) FILTER (
        WHERE o.started_at IS DISTINCT FROM coalesce(e.connected_at, e.first_event_at)
           OR o.connected_at IS DISTINCT FROM e.connected_at
           OR o.ice_gathering_complete_at IS DISTINCT FROM e.ice_gathering_complete_at
           OR o.first_decode_at IS DISTINCT FROM e.first_decode_at
           OR o.disconnected_at IS DISTINCT FROM e.disconnected_at
           OR o.lifecycle_complete IS DISTINCT FROM e.lifecycle_complete
    ) AS times_wrong,
    count(*) FILTER (WHERE o.reconnect_count IS DISTINCT FROM e.reconnect_count) AS reconnect_count_wrong,
    count(*) FILTER (WHERE o.client_logged_events IS DISTINCT FROM e.client_logged_events) AS client_logged_events_wrong
FROM expected e
LEFT JOIN client_connection_summary o ON o.connection_id = e.connection_id;


-- Check 2, events: each event of a stored connection that is not plain information is stored once,
-- as logged, with the right kind, family and category.
-- too_short_with_errors = how many of the connections left out in check 1 logged an error.
WITH logged AS (
    SELECT
        e.id,
        o.connection_id IS NOT NULL AS is_stored,
        e.session_id,
        e.connection_id,
        e.recorded_at,
        e.source::TEXT AS source,
        e.level::TEXT AS level,
        coalesce(nullif(e.payload->>'event', ''), e.event_type::TEXT) AS event,
        coalesce(e.payload->>'state', '') AS state,
        e.payload->>'stage' AS stage,
        coalesce(e.payload->>'code', e.payload->>'errorCode', '') AS code,
        ltrim(
            lower(coalesce(e.payload->>'reason', e.payload->>'errorText', e.message, '')),
            E' \t\r\n'
        ) AS message
    FROM gamearena_analytics.public.session_telemetry_events e
    JOIN processed_sessions p ON p.session_id = e.session_id AND p.processed_at IS NOT NULL
    LEFT JOIN client_connection_summary o ON o.connection_id = e.connection_id
    WHERE e.connection_role::TEXT = 'client'
      AND e.connection_id IS NOT NULL
      AND e.recorded_at <= now()
),
marked AS (
    SELECT
        *,
        event IN ('pipeline.connect.failure', 'pipeline.connection.dropped') AS app_report,
        (
            level = 'error'
            OR state = 'failed'
            OR event LIKE '%.failure'
            OR event LIKE '%.error'
            OR event LIKE '%.exhausted'
            OR event LIKE '%.failed'
        ) AS looks_failed
    FROM logged
),
named AS (
    -- The first line that fits gives the category.
    SELECT
        *,
        CASE
            WHEN event = 'webrtc.connection.state' AND state = 'failed' THEN 'webrtc_failed'
            WHEN event = 'webrtc.connection.state' AND state = 'disconnected' THEN 'webrtc_disconnected'
            WHEN event = 'ice.connection.state' AND state = 'failed' THEN 'ice_failed'
            WHEN event = 'ice.connection.state' AND state = 'disconnected' THEN 'ice_disconnected'
            WHEN event = 'ice.candidate.error' THEN 'ice_candidate_error'
            WHEN event = 'ws_error' AND message LIKE '%close 1006%' THEN 'websocket_abnormal_close'
            WHEN event = 'ws_error' AND message LIKE '%i/o timeout%' THEN 'websocket_timeout'
            WHEN event = 'ws_error' AND message LIKE '%use of closed network connection%' THEN 'websocket_already_closed'
            WHEN event = 'ws.disconnect' THEN 'websocket_disconnected'
            WHEN event = 'ws.reconnect.attempt' THEN 'websocket_retry'
            WHEN event = 'ws.reconnect.exhausted' THEN 'websocket_retries_exhausted'
            WHEN event = 'media.decode.error' THEN 'media_decode_error'
            WHEN app_report AND message LIKE '%webrtc connection failed%' THEN 'webrtc_failed'
            WHEN app_report AND message LIKE '%max retries exceeded%' THEN 'websocket_retries_exhausted'
            WHEN app_report AND message LIKE '%host not ready%' THEN 'host_not_ready'
            WHEN app_report AND message LIKE '%system info request timeout%' THEN 'host_not_ready'
            WHEN app_report AND code = '400' AND message LIKE '%session has ended%' THEN 'session_ended'
            WHEN app_report AND message LIKE '%handshake timeout%' THEN 'handshake_timeout'
            WHEN app_report AND message LIKE '%join rejected%' THEN 'join_rejected'
            WHEN app_report AND message LIKE '%websocket initialization failed%' THEN 'websocket_init_failed'
            WHEN looks_failed OR level = 'warn' THEN 'uncategorized'
        END AS category
    FROM marked
),
expected AS (
    SELECT
        *,
        CASE
            WHEN category IN ('webrtc_disconnected', 'ice_disconnected', 'websocket_already_closed',
                              'websocket_disconnected', 'websocket_retry', 'session_ended') THEN 'activity'
            WHEN category = 'ice_candidate_error' THEN 'warning'
            WHEN category = 'uncategorized' AND NOT looks_failed THEN 'warning'
            ELSE 'error'
        END AS kind,
        CASE
            WHEN event LIKE 'webrtc.%' OR event LIKE 'ice.%' THEN 'webrtc'
            WHEN event LIKE 'ws%' THEN 'websocket'
            WHEN event LIKE 'media.%' THEN 'media'
            WHEN event LIKE 'pipeline.%' AND message LIKE 'websocket%' THEN 'websocket'
            WHEN event LIKE 'pipeline.%' AND (message LIKE 'webrtc%' OR message LIKE 'ice%') THEN 'webrtc'
            WHEN event LIKE 'pipeline.%' AND message LIKE 'media%' THEN 'media'
            ELSE 'uncategorized'
        END AS event_family
    FROM named
    WHERE category IS NOT NULL
)
SELECT
    count(*) AS events,
    count(*) FILTER (WHERE s.id IS NULL) AS events_missing,
    (
        SELECT count(*)
        FROM client_events x
        WHERE NOT EXISTS (SELECT 1 FROM expected WHERE expected.id = x.id AND expected.is_stored)
    ) AS events_extra,
    count(*) FILTER (
        WHERE s.session_id <> e.session_id
           OR s.connection_id <> e.connection_id
           OR s.recorded_at <> e.recorded_at
           OR s.source <> e.source
           OR s.level <> e.level
           OR s.event <> e.event
           OR s.stage IS DISTINCT FROM e.stage
    ) AS logged_fields_wrong,
    count(*) FILTER (WHERE s.kind <> e.kind) AS kind_wrong,
    count(*) FILTER (WHERE s.event_family <> e.event_family) AS family_wrong,
    count(*) FILTER (WHERE s.category <> e.category) AS category_wrong,
    count(*) FILTER (WHERE s.signature = '') AS empty_signature_wrong,
    (
        SELECT count(DISTINCT connection_id)
        FROM expected
        WHERE kind = 'error' AND NOT is_stored
    ) AS too_short_with_errors
FROM expected e
LEFT JOIN client_events s ON s.id = e.id
WHERE e.is_stored;


-- Check 3, errors and outcome: worked out from the events that check 2 compared.
WITH errors AS (
    SELECT
        connection_id,
        count(*) AS error_count,
        min(recorded_at) AS first_error_at,
        min(recorded_at) FILTER (
            WHERE event = 'webrtc.connection.state' AND category = 'webrtc_failed'
        ) AS webrtc_at,
        min(recorded_at) FILTER (WHERE event = 'ice.connection.state' AND category = 'ice_failed') AS ice_at,
        min(recorded_at) FILTER (WHERE event = 'ws_error') AS websocket_at
    FROM client_events
    WHERE kind = 'error'
    GROUP BY connection_id
),
expected AS (
    SELECT
        o.connection_id,
        coalesce(e.error_count, 0) AS error_count,
        e.first_error_at,
        coalesce(e.webrtc_at, e.ice_at, e.websocket_at, e.first_error_at) AS error_type_at,
        CASE
            WHEN e.webrtc_at IS NOT NULL THEN 'webrtc_state_failed'
            WHEN e.ice_at IS NOT NULL THEN 'ice_state_failed'
            WHEN e.websocket_at IS NOT NULL THEN 'ws_error'
            WHEN e.first_error_at IS NOT NULL THEN 'other_error'
        END AS error_type,
        CASE
            WHEN o.first_decode_at IS NULL AND e.error_count > 0 THEN 'no_video_with_errors'
            WHEN o.first_decode_at IS NULL THEN 'no_video_without_errors'
            WHEN e.error_count > 0 THEN 'video_with_errors'
            WHEN o.lifecycle_complete THEN 'completed_without_errors'
            ELSE 'video_incomplete_without_errors'
        END AS outcome
    FROM client_connection_summary o
    LEFT JOIN errors e ON e.connection_id = o.connection_id
)
SELECT
    count(*) FILTER (WHERE e.error_count > 0) AS connections_with_errors,
    count(*) FILTER (WHERE o.error_count <> e.error_count) AS error_count_wrong,
    count(*) FILTER (WHERE o.has_errors <> (e.error_count > 0)) AS has_errors_wrong,
    count(*) FILTER (WHERE o.first_error_at IS DISTINCT FROM e.first_error_at) AS first_error_wrong,
    count(*) FILTER (
        WHERE o.error_type IS DISTINCT FROM e.error_type
           OR o.error_type_at IS DISTINCT FROM e.error_type_at
    ) AS error_type_wrong,
    count(*) FILTER (WHERE o.outcome <> e.outcome) AS outcome_wrong
FROM expected e
JOIN client_connection_summary o ON o.connection_id = e.connection_id;


-- Check 4, families: the same logged error (event and message) is always in one family,
-- so it never shows up in two places.
SELECT count(*) AS errors_in_two_families_wrong
FROM (
    SELECT
        e.event,
        coalesce(r.payload->>'reason', r.payload->>'errorText', r.message, '') AS message
    FROM client_events e
    JOIN gamearena_analytics.public.session_telemetry_events r ON r.id = e.id
    WHERE e.kind = 'error'
    GROUP BY 1, 2
    HAVING count(DISTINCT e.event_family) > 1
);


-- Check 5, devices: each connection has its own user agent from the connection table,
-- and every field read from it is filled.
SELECT
    count(*) AS connections,
    count(*) FILTER (WHERE s.id IS NULL) AS not_in_connection_table,
    count(*) FILTER (WHERE o.user_agent IS DISTINCT FROM s.user_agent) AS user_agent_wrong,
    count(*) FILTER (
        WHERE o.device_type IS NULL
           OR o.os_name IS NULL
           OR o.browser_name IS NULL
           OR o.browser_engine IS NULL
    ) AS device_fields_missing
FROM client_connection_summary o
LEFT JOIN gamearena_source.public.session_client_connections s ON s.id = o.connection_id;


-- Check 6, sessions: what was saved about each processed session (picked up and never saved: left out).
-- changed_since = it got events after that. The next run classifies it again once it is ready.
WITH raw_sessions AS (
    SELECT
        session_id,
        count(*) AS event_count,
        max(recorded_at) AS last_event_at,
        bool_or(event_type::TEXT = 'session_ended') AS ended
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE recorded_at <= now()
    GROUP BY session_id
)
SELECT
    count(*) AS processed_sessions,
    count(*) FILTER (WHERE r.session_id IS NULL) AS not_in_raw_telemetry_wrong,
    count(*) FILTER (
        WHERE r.event_count <> p.event_count OR r.last_event_at <> p.last_event_at
    ) AS changed_since,
    count(*) FILTER (
        WHERE r.event_count = p.event_count AND (p.end_reason = 'session_ended') <> r.ended
    ) AS end_reason_wrong
FROM processed_sessions p
LEFT JOIN raw_sessions r ON r.session_id = p.session_id
WHERE p.processed_at IS NOT NULL;


-- connection_stats, recounted by a different route: SQL array expansion and percentile_cont(0.5) instead of
-- Python's statistics.median (both interpolate the middle two of an even count). The same rules as classify.py:
-- client-reported rows with this session and connection, each value paired with ts at the same position, both JSON
-- numbers, ts (epoch ms) up to the final disconnect; a ts or metric that is not an array has no readings. Only stats rows
-- that existed when the session was saved. Also compares the session and the first and last reading's time (to 1 ms).
-- Grain: raw = one row per reading; recount = one row per connection and metric. The join to the summary is one row
-- per connection, so it cannot multiply readings.
WITH raw AS (
    SELECT
        c.connection_id,
        m.metric,
        (m.value #>> '{}')::FLOAT8 AS value,
        (t.ts #>> '{}')::FLOAT8 AS ts_ms,
        c.session_id,
        c.disconnected_at IS NOT NULL
            AND (t.ts #>> '{}')::FLOAT8 > extract(epoch FROM c.disconnected_at) * 1000 AS after_disconnect
    FROM gamearena_analytics.public.session_telemetry_stats s
    JOIN client_connection_summary c ON c.connection_id = s.connection_id AND c.session_id = s.session_id
    JOIN processed_sessions p ON p.session_id = s.session_id AND s.created_at <= p.processed_at,
        jsonb_array_elements(
            CASE WHEN jsonb_typeof(s.samples->'ts') = 'array' THEN s.samples->'ts' ELSE '[]' END
        ) WITH ORDINALITY AS t(ts, i),
        LATERAL (VALUES
            ('fps', s.samples->'fps'->(t.i::INT8 - 1)),
            ('latency', s.samples->'latency'->(t.i::INT8 - 1)),
            ('jitter', s.samples->'jitter'->(t.i::INT8 - 1)),
            ('bitrate', s.samples->'bitrate'->(t.i::INT8 - 1))
        ) AS m(metric, value)
    WHERE s.source::TEXT = 'client'
      AND jsonb_typeof(t.ts) = 'number'
      AND jsonb_typeof(m.value) = 'number'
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
FULL JOIN connection_stats x ON x.connection_id = r.connection_id AND x.metric = r.metric;


-- Information, not a failure: "400 Session has ended" counts as activity, because so far it was only
-- logged after the session had ended. If before_session_ended is above 0, look at that rule again.
SELECT
    count(*) AS session_has_ended_reports,
    count(*) FILTER (WHERE s.ended_at IS NULL OR e.recorded_at < s.ended_at) AS before_session_ended
FROM client_events e
LEFT JOIN (
    SELECT session_id, min(recorded_at) AS ended_at
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE event_type::TEXT = 'session_ended'
    GROUP BY session_id
) s ON s.session_id = e.session_id
WHERE e.category = 'session_ended';


-- Information, not a failure: errors and warnings that no specific rule names yet.
SELECT
    kind,
    event_family,
    signature,
    count(*) AS events,
    count(DISTINCT connection_id) AS connections
FROM client_events
WHERE category = 'uncategorized'
GROUP BY kind, event_family, signature
ORDER BY events DESC
LIMIT 20;
