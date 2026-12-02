-- trends.sql (just trends): client connections per day (UTC, by the day they started): video or not, and the ends that are problems.
SELECT CAST(started_at AT TIME ZONE 'UTC' AS DATE) AS day,
       count(*) AS connections,
       count(*) FILTER (WHERE video_at IS NOT NULL) AS video,
       count(*) FILTER (WHERE end_reason = 'error') AS ended_by_error,
       count(*) FILTER (WHERE end_reason = 'network_lost') AS network_lost,
       count(*) FILTER (WHERE end_reason = 'server_closed') AS server_closed,
       round(100.0 * count(*) FILTER (WHERE video_at IS NOT NULL) / count(*), 1) AS video_percent
FROM client_outcomes
GROUP BY day
ORDER BY day;
