-- grants.sql (just grants): the pipeline's own database user. Run once by an admin, after just setup.
-- It reads the raw telemetry and writes only its 4 tables in its own database (gamearena_derived). The names below are this laptop's;
-- in production replace them with the real ones (ANALYTICS_EVENTS_TABLE and ANALYTICS_DB_NAME in the pipeline's settings must match).
-- Set the password separately:  ALTER USER gamearena_pipeline WITH PASSWORD '...'   (never in this file)

CREATE USER IF NOT EXISTS gamearena_pipeline;

-- The raw telemetry: read only.
GRANT CONNECT ON DATABASE gamearena_analytics TO gamearena_pipeline;
GRANT SELECT ON TABLE gamearena_analytics.public.session_telemetry_events TO gamearena_pipeline;

-- The pipeline's tables: read and write rows. Each round deletes a batch of sessions' rows and inserts them again; rounds are updated when they finish.
GRANT CONNECT ON DATABASE gamearena_derived TO gamearena_pipeline;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    gamearena_derived.public.client_outcomes,
    gamearena_derived.public.client_events,
    gamearena_derived.public.processed_sessions,
    gamearena_derived.public.pipeline_rounds
TO gamearena_pipeline;

-- Check what it can do, including grants it inherits through roles.
SHOW GRANTS FOR gamearena_pipeline;
