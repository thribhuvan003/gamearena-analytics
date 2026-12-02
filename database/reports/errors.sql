-- errors.sql (just errors): every client warn/error signature, by category and when it happened in the connection's life.
-- period: before_video, during_video, after_end (after the final disconnect, so not a failure of that connection), no_connection.
SELECT category,
       signature,
       count(*) AS events,
       count(DISTINCT coalesce(connection_id, session_id)) AS connections_or_sessions,
       count(*) FILTER (WHERE period = 'before_video') AS before_video,
       count(*) FILTER (WHERE period = 'during_video') AS during_video,
       count(*) FILTER (WHERE period = 'after_end') AS after_end,
       count(*) FILTER (WHERE period = 'no_connection') AS no_connection
FROM client_events
GROUP BY category, signature
ORDER BY category = 'uncategorized' DESC, events DESC;
