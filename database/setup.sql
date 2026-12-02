-- setup.sql (just setup): creates the pipeline's tables in the derived database (gamearena_derived) if they don't exist yet; safe to run again.
-- The raw telemetry (ANALYTICS_EVENTS_TABLE) is only read, never changed; every row here is worked out from it by pipeline/.

-- Tables from this project's earlier pipelines: derived only (rebuilt from raw), names never reused, so dropping them is harmless.
DROP TABLE IF EXISTS client_connections;
DROP TABLE IF EXISTS client_errors;
DROP TABLE IF EXISTS unlinked_errors;
DROP TABLE IF EXISTS pipeline_sessions;
DROP TABLE IF EXISTS pipeline_runs;

-- client_outcomes: one row per client connection. video_at = the client's media.first_decode (NULL = no video); ended_at = its last client_disconnected.
-- end_reason (first that applies, pipeline/classify.py end_reason): no_end_recorded, host_left, error (cause = that error's category), network_lost,
-- client_vanished, server_closed, client_closed. pattern = its problem categories in first-seen order up to its end ('' = none). rejoin_of = the connection it replaced.
-- reached = how far it got: video / ice (gathered ICE candidates) / client (sent something) / server (only the server recorded it); last_stage = the last stage the client
-- reported up to its end; end_detail = the signature of the event that decided a problem ending; cause_group = the group of cause (pipeline/rules.py GROUPS).
CREATE TABLE IF NOT EXISTS client_outcomes (
    connection_id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    video_at TIMESTAMPTZ NULL,
    ended_at TIMESTAMPTZ NULL,
    end_reason STRING NOT NULL CHECK (end_reason IN ('no_end_recorded', 'host_left', 'error', 'network_lost',
                                                     'client_vanished', 'server_closed', 'client_closed')),
    cause STRING NULL,
    pattern STRING NOT NULL,
    rejoin_of UUID NULL,
    reached STRING NULL,
    last_stage STRING NULL,
    end_detail STRING NULL,
    cause_group STRING NULL,
    round_id UUID NULL,
    INDEX client_outcomes_session (session_id),
    -- The dashboard filters by started_at and counts these columns without reading the table rows.
    INDEX client_outcomes_by_start (started_at) STORING (session_id, video_at, end_reason, reached, last_stage, end_detail, cause_group)
);
-- Columns and index added after the first version (safe to run again; run just reclassify and just run once to fill them).
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS reached STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS last_stage STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS end_detail STRING NULL;
ALTER TABLE client_outcomes ADD COLUMN IF NOT EXISTS cause_group STRING NULL;
CREATE INDEX IF NOT EXISTS client_outcomes_by_start ON client_outcomes (started_at)
    STORING (session_id, video_at, end_reason, reached, last_stage, end_detail, cause_group);
DROP INDEX IF EXISTS client_outcomes@client_outcomes_started;

-- client_events: every warn/error event on the client side (a client connection's events, or client events with no connection ID), with what the pipeline made of it.
-- signature = event · state · code · normalized text; category = the first rule in pipeline/rules.py that matches, else 'uncategorized'.
-- period = when it happened in its connection's life: before_video, during_video, after_end (after the final disconnect), or no_connection.
CREATE TABLE IF NOT EXISTS client_events (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    connection_id UUID NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    source STRING NOT NULL,
    level STRING NOT NULL,
    event STRING NOT NULL,
    signature STRING NOT NULL,
    category STRING NOT NULL,
    period STRING NOT NULL CHECK (period IN ('before_video', 'during_video', 'after_end', 'no_connection')),
    round_id UUID NULL,
    INDEX client_events_session (session_id),
    INDEX client_events_connection (connection_id),
    INDEX client_events_category (category, recorded_at)
);

-- processed_sessions: which sessions the pipeline has classified, up to which event. A session is processed again when newer events arrive.
CREATE TABLE IF NOT EXISTS processed_sessions (
    session_id UUID PRIMARY KEY,
    last_event_at TIMESTAMPTZ NOT NULL,
    closed_by STRING NOT NULL CHECK (closed_by IN ('session_ended', 'inactive')),
    round_id UUID NULL,
    INDEX processed_sessions_last (last_event_at)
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
