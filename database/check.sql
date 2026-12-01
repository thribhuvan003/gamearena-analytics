-- check.sql (just check): compares the derived tables with the raw telemetry; every missing / wrong / extra count must be 0.
-- Reads the default source gamearena_analytics.public.session_telemetry_events; change the name here if EVENTS_TABLE differs.

-- 1. Client connections: one derived row per raw (session_id, connection_id), with the same outcome, error flag and event count.
WITH raw AS (
    SELECT session_id, connection_id,
           bool_or(coalesce(payload->>'event', event_type::STRING) = 'pipeline.connect.success') AS connected,
           bool_or(level = 'error') AS has_error,
           count(*) AS events
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE connection_role = 'client' AND connection_id IS NOT NULL
    GROUP BY session_id, connection_id
)
SELECT (SELECT count(*) FROM raw) AS raw_connections,
       (SELECT count(*) FROM client_connections) AS derived_connections,
       (SELECT count(*) FROM raw r WHERE NOT EXISTS (
            SELECT 1 FROM client_connections d WHERE d.session_id = r.session_id AND d.connection_id = r.connection_id)) AS missing,
       (SELECT count(*) FROM raw r JOIN client_connections d ON d.session_id = r.session_id AND d.connection_id = r.connection_id
         WHERE d.connected <> r.connected OR d.has_error <> r.has_error OR d.events <> r.events) AS wrong,
       (SELECT count(*) FROM client_connections d WHERE NOT d.connected AND d.decided_group IS NULL) AS not_connected_without_group;

-- 2. Error signatures: one derived row per raw (connection, event, code, text), and none extra.
WITH raw AS (
    SELECT DISTINCT session_id, connection_id,
           coalesce(payload->>'event', event_type::STRING) AS event,
           coalesce(payload->>'errorCode', payload->>'code') AS code,
           coalesce(payload->>'errorText', payload->>'reason', payload->>'state') AS text
    FROM gamearena_analytics.public.session_telemetry_events
    WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NOT NULL
)
SELECT (SELECT count(*) FROM raw) AS raw_error_rows,
       (SELECT count(*) FROM client_errors) AS derived_error_rows,
       (SELECT count(*) FROM raw r WHERE NOT EXISTS (
            SELECT 1 FROM client_errors d WHERE d.session_id = r.session_id AND d.connection_id = r.connection_id
              AND d.event = r.event AND d.code IS NOT DISTINCT FROM r.code AND d.text IS NOT DISTINCT FROM r.text)) AS missing_error_rows;

-- 3. Client-role errors with no connection ID: same number of events.
SELECT (SELECT count(*) FROM gamearena_analytics.public.session_telemetry_events
         WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NULL) AS raw_unlinked,
       (SELECT count(*) FROM unlinked_errors) AS derived_unlinked;
