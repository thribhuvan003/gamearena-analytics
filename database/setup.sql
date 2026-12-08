-- setup.sql (just setup): the pipeline's four tables in the derived database. Safe to run again.
-- The raw telemetry is in another database and is only read.

-- One row per client connection. A time is null when its event was not logged.
CREATE TABLE IF NOT EXISTS client_outcomes (
    connection_id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,   -- connected_at, or the first event when no connect was logged; for the date filter
    connected_at TIMESTAMPTZ NULL,   -- first client_connected
    ice_gathered_at TIMESTAMPTZ NULL,   -- first ice.gathering.complete of the client; does not prove that it could connect
    video_at TIMESTAMPTZ NULL,   -- first media.first_decode of the client
    disconnected_at TIMESTAMPTZ NULL,   -- last client_disconnected; null when the client connected again after it
    client_sent BOOL NOT NULL,   -- the client itself logged at least one event
    has_errors BOOL NOT NULL,   -- at least one error (pipeline/rules.py), also after the disconnect
    error_count INT8 NOT NULL,
    error_type STRING NULL,   -- its one type by priority (ERROR_TYPES in pipeline/rules.py)
    error_type_at TIMESTAMPTZ NULL,   -- when an error of that type was first logged
    first_error_at TIMESTAMPTZ NULL,   -- when any error was first logged
    lifecycle_complete BOOL NOT NULL,   -- connected, then video, then disconnected, all three logged
    outcome STRING NOT NULL CHECK (outcome IN ('completed_without_errors', 'video_with_errors', 'video_incomplete_without_errors',
                                               'no_video_with_errors', 'no_video_without_errors')),
    pattern STRING NOT NULL,   -- its different errors in the order they first came
    reconnects INT8 NOT NULL,   -- how often the WebSocket came back; says nothing about video
    possible_rejoin_of UUID NULL,   -- a guess: it started right after that connection ended
    round_id UUID NULL,
    user_agent STRING NULL,   -- the next six columns are read from it (pipeline/useragent.py)
    device_type STRING NULL,
    os_name STRING NULL,
    os_version STRING NULL,
    browser_name STRING NULL,
    browser_version STRING NULL,
    browser_engine STRING NULL,
    INDEX client_outcomes_session (session_id),
    -- The dashboard filters by started_at and counts these columns without reading the table rows.
    INDEX client_outcomes_dashboard (started_at) STORING (session_id, connected_at, video_at, disconnected_at, outcome, has_errors, error_type,
        error_type_at, first_error_at, client_sent, ice_gathered_at, device_type, os_name, browser_name)
);

-- For a table made by an older version: add the newer columns and the index. Changes nothing on a new table.
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS user_agent STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS device_type STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS os_name STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS os_version STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS browser_name STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS browser_version STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS browser_engine STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS error_type STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS error_type_at TIMESTAMPTZ NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS first_error_at TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS client_outcomes_dashboard ON client_outcomes (started_at)
    STORING (session_id, connected_at, video_at, disconnected_at, outcome, has_errors, error_type, error_type_at, first_error_at, client_sent,
             ice_gathered_at, device_type, os_name, browser_name);
DROP INDEX IF EXISTS client_outcomes@client_outcomes_started;
DROP INDEX IF EXISTS client_outcomes@client_outcomes_by_start;

-- One row per event of a client connection that is not plain information. Events without a connection ID are not stored.
CREATE TABLE IF NOT EXISTS client_events (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    source STRING NOT NULL,
    level STRING NOT NULL,   -- as logged
    event STRING NOT NULL,
    stage STRING NULL,   -- what the client was doing, as logged
    kind STRING NOT NULL CHECK (kind IN ('error', 'activity', 'warning')),
    event_family STRING NOT NULL,   -- webrtc (with ICE), websocket, media or uncategorized
    category STRING NOT NULL,   -- the rule that matched, or uncategorized
    signature STRING NOT NULL,   -- the error as the dashboard shows it
    round_id UUID NULL,
    INDEX client_events_session (session_id),
    INDEX client_events_connection (connection_id) STORING (kind, event_family, category, signature, stage)
);

-- One row per classified session, as it was then. When its events or the rules version differ from this, it is classified again.
CREATE TABLE IF NOT EXISTS processed_sessions (
    session_id UUID PRIMARY KEY,
    last_event_at TIMESTAMPTZ NOT NULL,
    event_count INT8 NOT NULL,
    closed_by STRING NOT NULL CHECK (closed_by IN ('session_ended', 'inactive')),
    rules_version INT8 NOT NULL,
    round_id UUID NULL,
    INDEX processed_sessions_last (last_event_at),
    INDEX processed_sessions_rules (rules_version)
);

-- One row per round of the pipeline.
CREATE TABLE IF NOT EXISTS pipeline_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    status STRING NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    sessions INT8 NOT NULL DEFAULT 0,
    error STRING NULL
);
