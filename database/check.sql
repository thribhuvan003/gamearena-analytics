-- check.sql: compare derived rows with raw telemetry. Update the source table below if EVENTS_TABLE changes.
-- Run while connected to gamearena_derived; the source table is read only.

-- 1. Client connections: missing, extra and incorrect summaries.
WITH raw AS (
    SELECT session_id, connection_id,
           bool_or(source = 'client' AND coalesce(payload->>'event', event_type::STRING) = 'pipeline.connect.success') AS connected,
           min(recorded_at) AS first_at, max(recorded_at) AS last_at,
           min(CASE WHEN source = 'client' AND coalesce(payload->>'event', event_type::STRING) = 'pipeline.connect.success' THEN recorded_at END) AS success_at,
           min(CASE WHEN source = 'client' AND coalesce(payload->>'event', event_type::STRING) = 'media.first_decode' THEN recorded_at END) AS first_frame_at,
           max(CASE WHEN source = 'system' AND coalesce(payload->>'event', event_type::STRING) = 'client_disconnected' THEN recorded_at END) AS disconnected_at,
           count(CASE WHEN source = 'system' AND coalesce(payload->>'event', event_type::STRING) = 'client_disconnected' THEN 1 END) AS disconnects,
           count(CASE WHEN level = 'warn' THEN 1 END) AS warnings,
           count(CASE WHEN coalesce(payload->>'event', event_type::STRING) = 'ws.disconnect' THEN 1 END) AS ws_disconnects,
           bool_or(level = 'error') AS has_error,
           count(*)::INT8 AS events
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()
    GROUP BY session_id, connection_id
)
SELECT
    (SELECT count(*) FROM raw) AS raw_connections,
    (SELECT count(*) FROM client_connections) AS derived_connections,
    (SELECT count(*) FROM raw r WHERE NOT EXISTS (
        SELECT 1 FROM client_connections d
        WHERE d.session_id = r.session_id AND d.connection_id = r.connection_id
    )) AS missing,
    (SELECT count(*) FROM client_connections d WHERE NOT EXISTS (
        SELECT 1 FROM raw r
        WHERE r.session_id = d.session_id AND r.connection_id = d.connection_id
    )) AS extra,
    (SELECT count(*) FROM raw r JOIN client_connections d
        ON d.session_id = r.session_id AND d.connection_id = r.connection_id
        WHERE d.connected IS DISTINCT FROM r.connected OR d.has_error IS DISTINCT FROM r.has_error OR d.events IS DISTINCT FROM r.events
           OR d.first_at IS DISTINCT FROM r.first_at OR d.last_at IS DISTINCT FROM r.last_at
           OR d.success_at IS DISTINCT FROM r.success_at OR d.first_frame_at IS DISTINCT FROM r.first_frame_at
           OR d.disconnected_at IS DISTINCT FROM r.disconnected_at OR d.disconnects IS DISTINCT FROM r.disconnects
           OR d.warnings IS DISTINCT FROM r.warnings OR d.ws_disconnects IS DISTINCT FROM r.ws_disconnects) AS wrong,
    (SELECT count(*) FROM client_connections d WHERE d.disconnects IS NULL OR (d.disconnects = 0) <> (d.disconnected_at IS NULL)) AS disconnect_mismatch,
    (SELECT count(*) FROM client_connections d WHERE d.first_frame_at IS NOT NULL AND NOT d.connected) AS first_frame_without_success,
    (SELECT count(*) FROM client_connections d WHERE d.connected AND d.first_frame_at IS NULL) AS success_without_first_frame;

-- 2. Error signatures: per (connection, event, code, text), the derived rows summed over their periods match raw; every period is a known one.
WITH raw AS (
    SELECT session_id, connection_id,
           coalesce(payload->>'event', event_type::STRING) AS event,
           coalesce(payload->>'errorCode', payload->>'code') AS code,
           coalesce(payload->>'errorText', payload->>'reason', payload->>'state', nullif(message, coalesce(payload->>'event', event_type::STRING))) AS text,
           count(*)::INT8 AS events
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE level = 'error' AND connection_role = 'client'
      AND connection_id IS NOT NULL AND recorded_at <= now()
    GROUP BY session_id, connection_id, 3, 4, 5
),
derived AS (
    SELECT session_id, connection_id, event, code, text, sum(events)::INT8 AS events
    FROM client_errors GROUP BY session_id, connection_id, event, code, text
)
SELECT
    (SELECT count(*) FROM raw) AS raw_signatures,
    (SELECT count(*) FROM derived) AS derived_signatures,
    (SELECT count(*) FROM raw r WHERE NOT EXISTS (
        SELECT 1 FROM derived d
        WHERE d.session_id = r.session_id AND d.connection_id = r.connection_id
          AND d.event = r.event AND d.code IS NOT DISTINCT FROM r.code
          AND d.text IS NOT DISTINCT FROM r.text
    )) AS missing,
    (SELECT count(*) FROM derived d WHERE NOT EXISTS (
        SELECT 1 FROM raw r
        WHERE r.session_id = d.session_id AND r.connection_id = d.connection_id
          AND r.event = d.event AND r.code IS NOT DISTINCT FROM d.code
          AND r.text IS NOT DISTINCT FROM d.text
    )) AS extra,
    (SELECT count(*) FROM raw r JOIN derived d
        ON d.session_id = r.session_id AND d.connection_id = r.connection_id
       AND d.event = r.event AND d.code IS NOT DISTINCT FROM r.code
       AND d.text IS NOT DISTINCT FROM r.text
        WHERE d.events <> r.events) AS wrong_events,
    (SELECT count(*) FROM client_errors WHERE period IS NULL OR period NOT IN ('before_frame', 'after_frame', 'no_video', 'after_disconnect')) AS bad_period;

-- 3. Client-role errors without a connection ID.
WITH raw AS (
    SELECT id, session_id, recorded_at, source::STRING AS source,
           coalesce(payload->>'event', event_type::STRING) AS event,
           coalesce(payload->>'errorCode', payload->>'code') AS code,
           coalesce(payload->>'errorText', payload->>'reason', payload->>'state', nullif(message, coalesce(payload->>'event', event_type::STRING))) AS text
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE level = 'error' AND connection_role = 'client'
      AND connection_id IS NULL AND recorded_at <= now()
)
SELECT
    (SELECT count(*) FROM raw) AS raw_unlinked,
    (SELECT count(*) FROM unlinked_errors) AS derived_unlinked,
    (SELECT count(*) FROM raw r WHERE NOT EXISTS (
        SELECT 1 FROM unlinked_errors d WHERE d.id = r.id
    )) AS missing,
    (SELECT count(*) FROM unlinked_errors d WHERE NOT EXISTS (
        SELECT 1 FROM raw r WHERE r.id = d.id
    )) AS extra,
    (SELECT count(*) FROM raw r JOIN unlinked_errors d ON r.id = d.id
        WHERE d.session_id IS DISTINCT FROM r.session_id OR d.recorded_at IS DISTINCT FROM r.recorded_at
           OR d.source IS DISTINCT FROM r.source OR d.event IS DISTINCT FROM r.event
           OR d.code IS DISTINCT FROM r.code OR d.text IS DISTINCT FROM r.text) AS wrong;

-- 4. Session snapshots used to skip unchanged sessions.
WITH raw AS (
    SELECT session_id, count(*)::INT8 AS source_events, max(recorded_at) AS source_last_at
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE recorded_at <= now() AND session_id IS NOT NULL AND connection_role = 'client'
    GROUP BY session_id
)
SELECT
    (SELECT count(*) FROM raw) AS raw_sessions,
    (SELECT count(*) FROM pipeline_sessions) AS processed_sessions,
    (SELECT count(*) FROM raw r WHERE NOT EXISTS (
        SELECT 1 FROM pipeline_sessions p WHERE p.session_id = r.session_id
    )) AS missing,
    (SELECT count(*) FROM pipeline_sessions p WHERE NOT EXISTS (
        SELECT 1 FROM raw r WHERE r.session_id = p.session_id
    )) AS extra,
    (SELECT count(*) FROM raw r JOIN pipeline_sessions p ON p.session_id = r.session_id
        WHERE p.source_events <> r.source_events OR p.source_last_at <> r.source_last_at) AS changed;
