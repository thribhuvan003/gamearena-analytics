-- Phase 2 coverage, read only. Population: client_connection_summary (9,760). "With stats" = at least one
-- client-source stats row attributed to the connection.
SET distsql_workmem = '32MiB';

-- P1. Coverage per day (started_at, as the other pages). Output goes to a file; flagged in Python.
WITH st AS (SELECT DISTINCT connection_id FROM gamearena_analytics.public.session_telemetry_stats
            WHERE source::STRING = 'client' AND connection_id IS NOT NULL)
SELECT d.started_at::DATE AS day, count(*) AS conns, count(st.connection_id) AS with_stats
FROM gamearena_derived.public.client_connection_summary d LEFT JOIN st ON st.connection_id = d.connection_id
GROUP BY 1 ORDER BY 1;

-- P2. Is coverage decided per connection or per session? Per session: k connections, s with stats.
-- Independent per-connection sampling would give many mixed sessions; per-session sampling gives none.
WITH st AS (SELECT DISTINCT connection_id FROM gamearena_analytics.public.session_telemetry_stats
            WHERE source::STRING = 'client' AND connection_id IS NOT NULL),
per_session AS (
    SELECT d.session_id, count(*) AS k, count(st.connection_id) AS s
    FROM gamearena_derived.public.client_connection_summary d LEFT JOIN st ON st.connection_id = d.connection_id
    GROUP BY 1)
SELECT least(k, 5) AS connections_in_session, count(*) AS sessions,
       count(*) FILTER (WHERE s = k) AS all_with_stats, count(*) FILTER (WHERE s = 0) AS none,
       count(*) FILTER (WHERE s > 0 AND s < k) AS mixed
FROM per_session GROUP BY 1 ORDER BY 1;

-- P3. In mixed sessions, which connections lack stats: earlier or later ones? (order by connected_at)
WITH st AS (SELECT DISTINCT connection_id FROM gamearena_analytics.public.session_telemetry_stats
            WHERE source::STRING = 'client' AND connection_id IS NOT NULL),
c AS (SELECT d.session_id, d.connection_id, st.connection_id IS NOT NULL AS has,
             row_number() OVER (PARTITION BY d.session_id ORDER BY d.connected_at) AS nth,
             count(*) OVER (PARTITION BY d.session_id) AS k,
             count(st.connection_id) OVER (PARTITION BY d.session_id) AS s,
             extract(epoch FROM d.disconnected_at - d.connected_at) AS secs
      FROM gamearena_derived.public.client_connection_summary d LEFT JOIN st ON st.connection_id = d.connection_id)
SELECT CASE WHEN nth = 1 THEN 'first' WHEN nth = k THEN 'last' ELSE 'middle' END AS position,
       count(*) AS conns_in_mixed_sessions, count(*) FILTER (WHERE has) AS with_stats,
       round(avg(secs) FILTER (WHERE has)::NUMERIC) AS avg_secs_with, round(avg(secs) FILTER (WHERE NOT has)::NUMERIC) AS avg_secs_without
FROM c WHERE s > 0 AND s < k GROUP BY 1 ORDER BY 1;
