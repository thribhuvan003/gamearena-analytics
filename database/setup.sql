-- setup.sql (just setup): the pipeline's tables in the derived database. Safe to run again (IF NOT EXISTS). To start over after a schema
-- change, run just reset first (drops these four tables only). The raw telemetry lives in another database and is only ever read.

-- client_outcomes: one row per client connection. Milestones are actual events: connected_at = its first client_connected, ice_gathered_at =
-- the client's first ice.gathering.complete (gathering finished, it does not prove connectivity), video_at = the client's first
-- media.first_decode, disconnected_at = its last client_disconnected. started_at = connected_at, or its first event when client_connected is
-- missing, it is only used for the date filter. has_errors = at least one linked error (pipeline/rules.py, any time, even after the
-- disconnect). lifecycle_complete = connected <= decoded <= disconnected, all three present. outcome = exactly one of the five below.
-- pattern = its error categories in first-seen order. possible_rejoin_of = a guess from timing (it started right after that connection ended).
CREATE TABLE IF NOT EXISTS client_outcomes (
    connection_id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    connected_at TIMESTAMPTZ NULL,
    ice_gathered_at TIMESTAMPTZ NULL,
    video_at TIMESTAMPTZ NULL,
    disconnected_at TIMESTAMPTZ NULL,
    client_sent BOOL NOT NULL,
    has_errors BOOL NOT NULL,
    error_count INT8 NOT NULL,
    lifecycle_complete BOOL NOT NULL,
    outcome STRING NOT NULL CHECK (outcome IN ('completed_without_errors', 'video_with_errors', 'video_incomplete_without_errors',
                                               'no_video_with_errors', 'no_video_without_errors')),
    pattern STRING NOT NULL,
    reconnects INT8 NOT NULL,
    possible_rejoin_of UUID NULL,
    round_id UUID NULL,
    INDEX client_outcomes_session (session_id),
    -- The dashboard filters by started_at and counts these columns without reading the table rows.
    INDEX client_outcomes_started (started_at) STORING (session_id, video_at, outcome, has_errors, client_sent, ice_gathered_at)
);

-- client_events: every event of a client connection that is not plain info, from any source (client, host or the server about that
-- connection), with what it means. Events with no connection ID are not stored (connection level only). level = the original severity, stage = the client's stage when it happened (payload.stage), kind = what it means (error, activity, warning), event_family = webrtc, ice, websocket,
-- media, session or other, category = the rule that named it, else 'uncategorized', signature = the error as shown: an app report (pipeline.*) by its code alone, else code · message as logged (IPs and IDs masked), or event · state when there is no message.
CREATE TABLE IF NOT EXISTS client_events (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    source STRING NOT NULL,
    level STRING NOT NULL,
    event STRING NOT NULL,
    stage STRING NULL,
    kind STRING NOT NULL CHECK (kind IN ('error', 'activity', 'warning')),
    event_family STRING NOT NULL,
    category STRING NOT NULL,
    signature STRING NOT NULL,
    round_id UUID NULL,
    INDEX client_events_session (session_id),
    INDEX client_events_connection (connection_id) STORING (kind, event_family, category, signature, stage)
);

-- processed_sessions: which sessions are classified, as they were then (newest event, how many events, which rules version). A session is
-- classified again when any of these differs, so late events and rule changes are picked up.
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

-- pipeline_rounds: one row per round: when it started and finished, running/ok/failed, how many sessions it saved, and the error if any.
CREATE TABLE IF NOT EXISTS pipeline_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    status STRING NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    sessions INT8 NOT NULL DEFAULT 0,
    error STRING NULL
);
