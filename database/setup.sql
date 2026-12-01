-- setup.sql (just setup): creates the pipeline's derived tables in gamearena_derived if they don't exist yet; safe to run again.
-- The raw telemetry (EVENTS_TABLE, read-only) is never changed; every row here is worked out from it by pipeline/.

-- client_connections: one row per client connection (session_id + connection_id, connection_role 'client'), from its whole history.
CREATE TABLE IF NOT EXISTS client_connections (
    session_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    -- Its first and last event (the dashboard's date filter uses first_at, UTC day) and how many events it has.
    first_at TIMESTAMPTZ NOT NULL,
    last_at TIMESTAMPTZ NOT NULL,
    events INT8 NOT NULL,
    -- connected = it recorded pipeline.connect.success; success_at = the first one. Absence of errors never counts as connected.
    connected BOOL NOT NULL,
    success_at TIMESTAMPTZ NULL,
    -- Any level = 'error' event on this connection.
    has_error BOOL NOT NULL,
    -- The connection flow (pipeline/rules.py connection_flow), from its events before its final client_disconnected:
    -- reached = how far it got: server (client sent nothing) / client (no ICE gathered) / ice (no first video frame) / video.
    reached STRING NULL,
    -- first_frame_at = its first media.first_decode (video on screen); video_end (only when reached = video), from what was logged after it:
    -- no_issues / issues (warnings or errors, no failure) / failure_recorded (WebRTC/ICE failed, pipeline failure or drop, reconnect gave up).
    first_frame_at TIMESTAMPTZ NULL,
    video_end STRING NULL,
    -- issue = the most serious thing it logged (before the first frame, or after it when it had video), from a ranked list,
    -- with that issue's last event, code, text (or message) and stage. 'Nothing logged' when there was nothing.
    issue STRING NULL,
    issue_event STRING NULL,
    issue_code STRING NULL,
    issue_text STRING NULL,
    issue_stage STRING NULL,
    -- Its final client_disconnected: the server's WebSocket closing (the client can carry on after it).
    disconnected_at TIMESTAMPTZ NULL,
    -- The pipeline_runs row that wrote it.
    run_id UUID NULL,
    PRIMARY KEY (session_id, connection_id),
    INDEX client_connections_by_first_at (first_at) STORING (last_at, events, connected, success_at, has_error, reached, video_end, issue, issue_event, issue_code, issue_text, issue_stage)
);

-- client_errors: one row per (client connection, error signature), however often it repeated. Signature = event, code, text as recorded.
CREATE TABLE IF NOT EXISTS client_errors (
    session_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    -- JSON [event, code, text]: the key, since code and text may be NULL.
    signature STRING NOT NULL,
    -- WebRTC, WebSocket, Media / decoding or Other application errors (pipeline/rules.py category); presentation only.
    category STRING NOT NULL,
    -- payload.event (else event_type); payload.errorCode or payload.code; payload.errorText, payload.reason or payload.state. NULL = not in the payload.
    event STRING NOT NULL,
    code STRING NULL,
    text STRING NULL,
    -- How many times it was recorded on this connection, first and last time.
    events INT8 NOT NULL,
    first_at TIMESTAMPTZ NOT NULL,
    last_at TIMESTAMPTZ NOT NULL,
    run_id UUID NULL,
    PRIMARY KEY (session_id, connection_id, signature),
    INDEX client_errors_category (category, event)
);

-- unlinked_errors: client-role errors with no connection ID. Kept apart and never counted as a connection.
CREATE TABLE IF NOT EXISTS unlinked_errors (
    -- The raw event's own id.
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    event STRING NOT NULL,
    code STRING NULL,
    text STRING NULL,
    run_id UUID NULL,
    INDEX unlinked_errors_recorded_at (recorded_at),
    INDEX unlinked_errors_session (session_id)
);

-- pipeline_runs: one row per round: when, running/ok/failed, how many sessions, the newest event it covered, and the error if any.
CREATE TABLE IF NOT EXISTS pipeline_runs (
    run_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    status STRING NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    -- true = every session processed again (first build or the scheduled rebuild).
    full_rebuild BOOL NOT NULL DEFAULT false,
    sessions INT8 NOT NULL DEFAULT 0,
    -- The newest raw event when the round started; the next round re-reads from here minus LATE_EVENTS_MINUTES.
    processed_until TIMESTAMPTZ NULL,
    source_table STRING NULL,
    rules_version STRING NULL,
    error STRING NULL
);

ALTER TABLE client_errors ADD COLUMN IF NOT EXISTS run_id UUID NULL;
ALTER TABLE unlinked_errors ADD COLUMN IF NOT EXISTS run_id UUID NULL;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS source_table STRING NULL;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS rules_version STRING NULL;

-- Older layouts: the breakdown columns give way to the flow columns (their index goes with them and is made again once, below).
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_group CASCADE;
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_event CASCADE;
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_code CASCADE;
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_text CASCADE;
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_level CASCADE;
ALTER TABLE client_connections DROP COLUMN IF EXISTS decided_stage CASCADE;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS reached STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS first_frame_at TIMESTAMPTZ NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS video_end STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS issue STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS issue_event STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS issue_code STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS issue_text STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS issue_stage STRING NULL;
ALTER TABLE client_connections ADD COLUMN IF NOT EXISTS disconnected_at TIMESTAMPTZ NULL;
-- The dashboard's index (first_at, storing what it counts): made once if missing; an older index from before the flow columns is dropped.
CREATE INDEX IF NOT EXISTS client_connections_by_first_at ON client_connections (first_at)
    STORING (last_at, events, connected, success_at, has_error, reached, video_end, issue, issue_event, issue_code, issue_text, issue_stage);
DROP INDEX IF EXISTS client_connections@client_connections_first_at;

CREATE TABLE IF NOT EXISTS pipeline_sessions (
    session_id UUID PRIMARY KEY,
    source_events INT8 NOT NULL,
    source_last_at TIMESTAMPTZ NOT NULL,
    run_id UUID NULL
);
