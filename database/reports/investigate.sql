-- investigate.sql (just investigate): questions to look into, answered in the terminal. Only reads, and has no effect on the pipeline's rules.
-- A pattern here is a hint where to look, not a proven cause. The source tables are the defaults of ANALYTICS_*_TABLE, change them here if
-- yours differ.

-- 1. When do WebRTC and ICE failures come? Many in the same second after connecting points to a timer.
SELECT floor(extract(epoch FROM error_type_at - connected_at))::INT8 AS seconds_after_connecting,
       count(*) AS connections,
       count(first_decode_at) AS of_them_with_video
FROM client_connection_summary
WHERE error_type IN ('webrtc_state_failed', 'ice_state_failed')
GROUP BY 1
ORDER BY connections DESC
LIMIT 10;

-- 2. Every error a connection logged, not only its one type by priority, as % of the group's connections.
-- Safari and iOS log a failure as ICE, the other browsers as WebRTC: compare systems by webrtc_or_ice.
WITH logged AS (
    SELECT connection_id,
           bool_or(event = 'webrtc.connection.state') AS webrtc,
           bool_or(event = 'ice.connection.state') AS ice,
           bool_or(event = 'ws_error') AS websocket
    FROM client_events
    WHERE kind = 'error'
    GROUP BY connection_id
)
SELECT o.os_name, o.browser_engine, count(*) AS connections,
       round(100.0 * count(*) FILTER (WHERE l.webrtc) / count(*), 1) AS webrtc,
       round(100.0 * count(*) FILTER (WHERE l.ice) / count(*), 1) AS ice,
       round(100.0 * count(*) FILTER (WHERE l.webrtc OR l.ice) / count(*), 1) AS webrtc_or_ice,
       round(100.0 * count(*) FILTER (WHERE l.websocket) / count(*), 1) AS websocket
FROM client_connection_summary o
LEFT JOIN logged l ON l.connection_id = o.connection_id
GROUP BY o.os_name, o.browser_engine
HAVING count(*) >= 100
ORDER BY connections DESC;

-- 3. Different errors in one connection, in the order they first came.
WITH first_of_each AS (
    SELECT connection_id,
           CASE event WHEN 'webrtc.connection.state' THEN 'WebRTC' WHEN 'ice.connection.state' THEN 'ICE' WHEN 'ws_error' THEN 'WebSocket' ELSE 'other' END AS error,
           min(recorded_at) AS first_at
    FROM client_events
    WHERE kind = 'error'
    GROUP BY 1, 2
),
orders AS (
    SELECT connection_id, string_agg(error, ' > ' ORDER BY first_at, error) AS error_order, count(*) AS different_errors
    FROM first_of_each
    GROUP BY connection_id
)
SELECT error_order, count(*) AS connections
FROM orders
WHERE different_errors > 1
GROUP BY error_order
ORDER BY connections DESC;

-- 4. After a connection with an error and no video: did the same sign-in ID open a new connection within 5 minutes, and did that one get video?
WITH connections AS (
    SELECT o.connection_id, o.started_at, o.first_decode_at, o.has_errors, coalesce(o.disconnected_at, o.first_error_at) AS ended_at, c.auth_id
    FROM client_connection_summary o
    JOIN gamearena_source.public.session_client_connections c ON c.id = o.connection_id
),
failed AS (
    SELECT f.connection_id, count(n.connection_id) AS new_connections, count(n.first_decode_at) AS with_video
    FROM connections f
    LEFT JOIN connections n ON n.auth_id = f.auth_id AND n.connection_id <> f.connection_id
                           AND n.started_at > f.started_at AND n.started_at <= f.ended_at + INTERVAL '5 minutes'
    WHERE f.has_errors AND f.first_decode_at IS NULL
    GROUP BY f.connection_id
)
SELECT count(*) AS error_and_no_video,
       count(*) FILTER (WHERE new_connections > 0) AS tried_again,
       count(*) FILTER (WHERE with_video > 0) AS then_got_video
FROM failed;

-- 5. The days with the highest share of WebRTC and ICE failures. Few hosts or sign-in IDs may point to a local problem, many to a wider one; check before concluding.
SELECT (o.started_at AT TIME ZONE 'UTC')::DATE AS day,
       count(*) AS connections,
       count(*) FILTER (WHERE failed) AS failures,
       round(100.0 * count(*) FILTER (WHERE failed) / count(*), 1) AS percent,
       count(DISTINCT CASE WHEN failed THEN s.device_id END) AS hosts_with_failures,
       count(DISTINCT CASE WHEN failed THEN c.auth_id END) AS sign_in_ids_with_failures
FROM (SELECT *, coalesce(error_type IN ('webrtc_state_failed', 'ice_state_failed'), false) AS failed FROM client_connection_summary) o
JOIN gamearena_source.public.session_client_connections c ON c.id = o.connection_id
LEFT JOIN gamearena_source.public.host_sessions s ON s.id = o.session_id
GROUP BY 1
HAVING count(*) >= 100
ORDER BY percent DESC
LIMIT 10;

-- 6. Connections by how often the WebSocket reconnected.
SELECT CASE WHEN reconnect_count = 0 THEN '0' WHEN reconnect_count <= 2 THEN '1 to 2' WHEN reconnect_count <= 10 THEN '3 to 10' ELSE 'more than 10' END AS reconnected,
       count(*) AS connections,
       round(100.0 * count(first_decode_at) / count(*), 1) AS percent_with_video,
       round(100.0 * count(*) FILTER (WHERE has_errors) / count(*), 1) AS percent_with_errors
FROM client_connection_summary
GROUP BY 1
ORDER BY min(reconnect_count);

-- 7. What is missing in the data.
SELECT count(*) AS connections,
       count(*) FILTER (WHERE connected_at IS NULL) AS no_connect,
       count(*) FILTER (WHERE disconnected_at IS NULL) AS no_final_disconnect,
       count(*) FILTER (WHERE disconnected_at < connected_at) AS ended_before_it_started,
       count(*) FILTER (WHERE NOT client_logged_events) AS client_logged_nothing,
       count(*) FILTER (WHERE device_type = 'Unknown' OR browser_name = 'Unknown') AS unknown_device_or_browser,
       (SELECT count(*) FROM gamearena_analytics.public.session_telemetry_events WHERE connection_id IS NULL AND level::TEXT = 'error') AS errors_without_connection_id
FROM client_connection_summary;
