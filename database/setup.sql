-- just setup: creates the pipeline's five tables in the derived database. Safe to run again.
-- Written by pipeline/store.py, read by the dashboard (backend/queries.ts) and database/check.sql.
--
--   client_connection_summary  one row per client connection: its times, errors, outcome and device
--   client_events              one row per error, warning or activity event of those connections
--   connection_stats           one row per client connection and metric: its readings and their median
--   processed_sessions         one row per session: what was saved, and which round works on it
--   pipeline_rounds            one row per round of the pipeline


-- A database of the version before (table client_outcomes) must be upgraded first, or this would make new empty tables
-- next to its history: stop here.
-- (The error reads: could not parse "client_outcomes exists: run database/upgrade_from_v15.sql first". No row, no error.)
SELECT (table_name || ' exists: run database/upgrade_from_v15.sql first')::INT8
FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'client_outcomes';

-- One row per client connection. A time is null when its event was not logged.
CREATE TABLE IF NOT EXISTS client_connection_summary (
    connection_id UUID PRIMARY KEY,
    session_id UUID NOT NULL,

    -- Times
    started_at TIMESTAMPTZ NOT NULL,     -- connected_at, or the first event without one; for the date filter
    connected_at TIMESTAMPTZ NULL,       -- first client_connected
    ice_gathering_complete_at TIMESTAMPTZ NULL,  -- first ice.gathering.complete; does not prove that it could connect
    first_decode_at TIMESTAMPTZ NULL,    -- first media.first_decode: the first video frame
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
    reconnect_count INT8 NOT NULL,       -- how often the WebSocket came back; says nothing about video

    -- Device: the user agent as logged, and what pipeline/useragent.py reads from it
    user_agent STRING NULL,
    device_type STRING NULL,
    os_name STRING NULL,
    browser_name STRING NULL,
    browser_engine STRING NULL,

    -- The pipeline replaces the rows of a session.
    INDEX client_connection_summary_session (session_id),
    -- The dashboard filters by started_at and counts these columns without reading the table rows.
    INDEX client_connection_summary_dashboard (started_at) STORING (
        session_id, connected_at, first_decode_at, disconnected_at, outcome, has_errors,
        error_type, error_type_at, first_error_at, client_logged_events, ice_gathering_complete_at,
        device_type, os_name, browser_name
    )
);


-- Tables from before a column rename stop here. Run just rebuild: it deletes the
-- derived tables and makes them again from the raw telemetry.
SELECT ice_gathering_complete_at, first_decode_at, reconnect_count FROM client_connection_summary LIMIT 0;

-- The connection's auth type from the raw connections table: regular, external, external_session or share.
ALTER TABLE client_connection_summary ADD COLUMN IF NOT EXISTS auth_type STRING NULL;


-- One row per processed session, from the raw host_sessions row with its id, saved with the session's other rows.
-- No host row: organization and times null, host_end_reason unknown. A row saved before its host session ended
-- is filled in by a later round (store.refresh_from_hosts).
CREATE TABLE IF NOT EXISTS sessions (
    session_id UUID PRIMARY KEY,
    org_id UUID NULL,                    -- the organization (organizations.org_id); null = none
    started_at TIMESTAMPTZ NULL,         -- the host session's start: /clients filters by it
    ended_at TIMESTAMPTZ NULL,           -- null = not ended (or no host row)
    host_end_reason STRING NOT NULL CHECK (   -- how the host session ended: rules.END_REASONS; never a staff name
        host_end_reason IN ('device_deleted', 'not_in_use', 'ended_by_user', 'manual', 'unknown')
    ),
    INDEX sessions_org (org_id),
    INDEX sessions_started (started_at) STORING (org_id, ended_at, host_end_reason)
);


-- Every organization in the raw table, copied each round. Deleted ones are kept, so old sessions keep their name.
CREATE TABLE IF NOT EXISTS organizations (
    org_id UUID PRIMARY KEY,
    name STRING NOT NULL,
    internal BOOL NOT NULL,              -- its name is in ANALYTICS_INTERNAL_ORGS (our own organizations)
    deleted BOOL NOT NULL                -- deleted_at is set
);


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

    -- The pipeline replaces the rows of a session. The dashboard reads the events of a connection.
    INDEX client_events_session (session_id),
    INDEX client_events_connection (connection_id) STORING (
        kind, event_family, category, signature, stage
    )
);


-- One row per session the pipeline picked up, with what it looked like when it was saved.
-- When its events or the rules version differ from this, it is classified again.
-- No row = not picked up yet.
CREATE TABLE IF NOT EXISTS processed_sessions (
    session_id UUID PRIMARY KEY,
    last_event_at TIMESTAMPTZ NOT NULL,
    event_count INT8 NOT NULL,           -- all raw events of the session, also those of the host
    end_reason STRING NOT NULL CHECK (end_reason IN ('session_ended', 'inactive')),
    rules_version INT8 NOT NULL,         -- RULES_VERSION in pipeline/rules.py
    round_id UUID NULL,                  -- the round that picked it up last; only that round may save it

    -- Which pipeline works on it. Picked up, not saved yet: processed_at is null or older
    -- than picked_up_at. Given back after a failed batch: picked_up_at is null.
    -- Until its first save, the columns above hold what the round found.
    picked_up_at TIMESTAMPTZ NULL,
    processed_at TIMESTAMPTZ NULL,       -- when its results were last saved

    -- Where a normal round starts to look, and which sessions have older rules.
    INDEX processed_sessions_last (last_event_at),
    INDEX processed_sessions_rules (rules_version)
);

-- The session's raw stats rows when saved, so stats that arrive later classify it again.
ALTER TABLE processed_sessions ADD COLUMN IF NOT EXISTS stats_count INT8 NOT NULL DEFAULT 0;
ALTER TABLE processed_sessions ADD COLUMN IF NOT EXISTS last_stats_at TIMESTAMPTZ NULL;   -- latest created_at; null = no stats rows


-- One row per client connection and metric with at least one reading. No row = no reading of that metric.
-- Readings: client-reported stats rows with this connection_id, each value paired with ts[i] at the same position,
-- up to the connection's final disconnect (all of them when there is none). Units are not confirmed.
CREATE TABLE IF NOT EXISTS connection_stats (
    connection_id UUID NOT NULL,
    session_id UUID NOT NULL,
    metric STRING NOT NULL CHECK (metric IN ('fps', 'latency', 'jitter', 'bitrate')),
    readings INT8 NOT NULL,
    median FLOAT8 NOT NULL,              -- Python statistics.median; check_stats.sql recounts it with percentile_cont(0.5)
    first_ts TIMESTAMPTZ NOT NULL,       -- first and last reading: the Stats page counts connections measured under 30 s
    last_ts TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (connection_id, metric),
    INDEX connection_stats_session (session_id)
);


-- One row per round of the pipeline.
CREATE TABLE IF NOT EXISTS pipeline_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    status STRING NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    sessions INT8 NOT NULL DEFAULT 0,    -- how many sessions it saved
    error STRING NULL                    -- why it failed
);
