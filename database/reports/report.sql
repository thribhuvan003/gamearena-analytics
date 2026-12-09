-- report.sql (just report): the client-level picture in the terminal. One row = one client connection, a session can have several.

-- 1. The five outcomes. They don't overlap and add up to all connections.
SELECT outcome, count(*) AS connections, round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS percent
FROM client_outcomes
GROUP BY outcome
ORDER BY connections DESC;

-- 2. Connections with errors by family, video or not. A connection can have errors in several families, so these overlap.
SELECT CASE WHEN o.video_at IS NOT NULL THEN 'video' ELSE 'no video' END AS video, e.event_family,
       count(DISTINCT e.connection_id) AS connections, count(*) AS errors
FROM client_events e
JOIN client_outcomes o ON o.connection_id = e.connection_id
WHERE e.kind = 'error'
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC;

-- 3. The most common error sequences (error categories in first-seen order).
SELECT error_sequence, count(*) AS connections
FROM client_outcomes
WHERE has_errors
GROUP BY error_sequence
ORDER BY connections DESC
LIMIT 15;
