-- just setup: creates the pipeline's four tables in the derived database. Safe to run again.
-- The raw telemetry is in another database and is only read.
--
--   client_outcomes     one row per client connection: its times, errors, outcome and device
--   client_events       one row per error, warning or activity event of those connections
--   processed_sessions  one row per classified session, to see later whether it changed
--   pipeline_rounds     one row per round of the pipeline


-- One row per client connection. A time is null when its event was not logged.
CREATE TABLE IF NOT EXISTS client_outcomes (
    connection_id UUID PRIMARY KEY,
    session_id UUID NOT NULL,

    -- Times
    started_at TIMESTAMPTZ NOT NULL,     -- connected_at, or the first event without one; for the date filter
    connected_at TIMESTAMPTZ NULL,       -- first client_connected
    ice_gathered_at TIMESTAMPTZ NULL,    -- first ice.gathering.complete; does not prove that it could connect
    video_at TIMESTAMPTZ NULL,           -- first media.first_decode
    disconnected_at TIMESTAMPTZ NULL,    -- last client_disconnected; null when it connected again after it
    client_logged_events BOOL NOT NULL,  -- the client itself logged at least one event

    -- Errors, also those logged after the disconnect
    has_errors BOOL NOT NULL,
    error_count INT8 NOT NULL,           -- its rows in client_events with kind error
    error_type STRING NULL,              -- its one type by priority, not a cause (ERROR_TYPES in rules.py)
    error_type_at TIMESTAMPTZ NULL,      -- when an error of that type was first logged
    first_error_at TIMESTAMPTZ NULL,     -- when any error was first logged

    -- Result
    lifecycle_complete BOOL NOT NULL,    -- connected, then video, then disconnected, all three logged
    outcome STRING NOT NULL CHECK (
        outcome IN (
            'completed_without_errors',
            'video_with_errors',
            'video_incomplete_without_errors',
            'no_video_with_errors',
            'no_video_without_errors'
        )
    ),
    error_sequence STRING NOT NULL,      -- its error categories in the order they first came; empty without errors
    reconnects INT8 NOT NULL,            -- how often the WebSocket came back; says nothing about video
    possible_rejoin_of UUID NULL,        -- a guess from timing: it started right after that connection ended
    round_id UUID NULL,                  -- the round that saved this row

    -- Device: the user agent as logged, and what pipeline/useragent.py reads from it
    user_agent STRING NULL,
    device_type STRING NULL,
    os_name STRING NULL,
    os_version STRING NULL,
    browser_name STRING NULL,
    browser_version STRING NULL,
    browser_engine STRING NULL,

    -- The pipeline replaces the rows of a session.
    INDEX client_outcomes_session (session_id),
    -- The dashboard filters by started_at and counts these columns without reading the table rows.
    INDEX client_outcomes_dashboard (started_at) STORING (
        session_id, connected_at, video_at, disconnected_at, outcome, has_errors,
        error_type, error_type_at, first_error_at, client_logged_events, ice_gathered_at,
        device_type, os_name, browser_name
    )
);


-- For a table made by an older version: add the newer columns and the index.
-- Changes nothing on a new table.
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
CREATE INDEX IF NOT EXISTS client_outcomes_dashboard ON client_outcomes (started_at) STORING (
    session_id, connected_at, video_at, disconnected_at, outcome, has_errors,
    error_type, error_type_at, first_error_at, client_logged_events, ice_gathered_at,
    device_type, os_name, browser_name
);
DROP INDEX IF EXISTS client_outcomes@client_outcomes_started;
DROP INDEX IF EXISTS client_outcomes@client_outcomes_by_start;

-- A table from before client_sent and pattern were renamed stops here. Run just rebuild:
-- it deletes the derived tables and makes them again from the raw telemetry.
SELECT client_logged_events, error_sequence FROM client_outcomes LIMIT 0;


-- One row per event of a client connection that is not plain information.
-- Events without a connection ID are not stored.
CREATE TABLE IF NOT EXISTS client_events (
    -- As logged
    id UUID PRIMARY KEY,                 -- the ID of the raw event
    session_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    source STRING NOT NULL,              -- who logged it: client, host or system
    level STRING NOT NULL,               -- info, warn or error; kind can differ from it
    event STRING NOT NULL,               -- the event name
    stage STRING NULL,                   -- what the client was doing

    -- Decided by pipeline/rules.py
    kind STRING NOT NULL CHECK (kind IN ('error', 'activity', 'warning')),
    event_family STRING NOT NULL,        -- webrtc (with ICE), websocket, media or uncategorized
    category STRING NOT NULL,            -- the rule that matched, or uncategorized
    signature STRING NOT NULL,           -- the label that groups the same errors on the dashboard
    round_id UUID NULL,                  -- the round that saved this row

    -- The pipeline replaces the rows of a session. The dashboard reads the events of a connection.
    INDEX client_events_session (session_id),
    INDEX client_events_connection (connection_id) STORING (
        kind, event_family, category, signature, stage
    )
);


-- One row per classified session, as it was then.
-- When its events or the rules version differ from this, it is classified again.
CREATE TABLE IF NOT EXISTS processed_sessions (
    session_id UUID PRIMARY KEY,
    last_event_at TIMESTAMPTZ NOT NULL,
    event_count INT8 NOT NULL,           -- all raw events of the session, also those of the host
    closed_by STRING NOT NULL CHECK (closed_by IN ('session_ended', 'inactive')),
    rules_version INT8 NOT NULL,         -- RULES_VERSION in pipeline/rules.py
    round_id UUID NULL,                  -- the round that classified it last

    -- Where a normal round starts to look, which sessions have older rules, and how
    -- many sessions a round saved.
    INDEX processed_sessions_last (last_event_at),
    INDEX processed_sessions_rules (rules_version),
    INDEX processed_sessions_round (round_id)
);
CREATE INDEX IF NOT EXISTS processed_sessions_round ON processed_sessions (round_id);


-- One row per round of the pipeline.
CREATE TABLE IF NOT EXISTS pipeline_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    status STRING NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    sessions INT8 NOT NULL DEFAULT 0,    -- how many sessions it saved
    error STRING NULL,                   -- why it failed

    -- Each round looks for rounds that were killed while running.
    INDEX pipeline_rounds_running (status) WHERE status = 'running'
);
CREATE INDEX IF NOT EXISTS pipeline_rounds_running ON pipeline_rounds (status)
    WHERE status = 'running';
