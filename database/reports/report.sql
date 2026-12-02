-- report.sql (just report): the client-level picture. One row = one client connection; a session can have several.

-- 1. Client connections: did video start, and how did they end. Rows don't overlap and add up to all connections.
SELECT CASE WHEN video_at IS NOT NULL THEN 'video' ELSE 'no video' END AS video,
       end_reason,
       count(*) AS connections,
       round(100.0 * count(*) / sum(count(*)) OVER (PARTITION BY CASE WHEN video_at IS NOT NULL THEN 'video' ELSE 'no video' END), 1) AS percent_of_group
FROM client_outcomes
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC;

-- 2. Connections that ended because of an error: which error (its category) and whether video had started.
SELECT cause, count(*) AS connections, count(*) FILTER (WHERE video_at IS NOT NULL) AS after_video
FROM client_outcomes
WHERE end_reason = 'error'
GROUP BY cause
ORDER BY connections DESC;

-- 3. The most common problem patterns (categories in first-seen order, up to the end). '' = no problem logged.
SELECT pattern, count(*) AS connections, count(*) FILTER (WHERE video_at IS NOT NULL) AS with_video
FROM client_outcomes
GROUP BY pattern
ORDER BY connections DESC
LIMIT 20;

-- 4. Rejoins: connections that started within seconds of another one in the same session ending.
SELECT count(*) AS connections,
       count(*) FILTER (WHERE rejoin_of IS NOT NULL) AS rejoins,
       count(*) FILTER (WHERE rejoin_of IS NOT NULL AND video_at IS NULL) AS rejoins_without_video
FROM client_outcomes;
