// queries.ts: every read-only SQL the dashboard runs. Numbers come from the pipeline's derived tables (database/setup.sql);
// only one connection's event timeline reads the raw telemetry. Used by frontend/ (pages and components) and backend/verify.ts.
// One connection = one (session_id, connection_id). A card's count and its drill-down list share one WHERE (cohortWhere).

import pg from "pg";

// One small pool to the derived database; settings can be overridden with ANALYTICS_DB_* environment variables (same as the pipeline).
const pool = new pg.Pool({
  host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1",
  port: Number(process.env.ANALYTICS_DB_PORT ?? 26257),
  database: process.env.ANALYTICS_DB_NAME ?? "gamearena_derived",
  user: process.env.ANALYTICS_DB_USER ?? "root",
  password: process.env.ANALYTICS_DB_PASSWORD,
  ssl: false,
  max: 5,
  connectionTimeoutMillis: 5000,
  statement_timeout: 60000,
});

// The raw telemetry, read only for one connection's timeline; same setting as the pipeline's ANALYTICS_EVENTS_TABLE.
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");

async function query<Row extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<Row[]> {   // Runs one SELECT and returns its rows. Called by every function below
  const result = await pool.query<Row>(sql, params);
  return result.rows;
}

export async function closePool(): Promise<void> {   // Closes the pool so a script can exit. Called by backend/verify.ts
  await pool.end();
}

// ---------- Types ----------

export type Range = { from: string | null; to: string | null };                       // "YYYY-MM-DD" UTC days, both included; null = no limit
export type Outcome = "all" | "connected" | "not_connected";
export type Signature = { event: string; code: string | null; text: string | null };   // One error as recorded: event, code, original text/reason/state
export const CATEGORIES = ["WebRTC", "WebSocket", "Media / decoding", "Other application errors"] as const;   // same names as pipeline/rules.py
export type Category = (typeof CATEGORIES)[number];

// The connection flow written by pipeline/rules.py connection_flow: each step is one WHERE on alias c. Every connection is in exactly one of
// server / client / ice (how far a no-video connection got) and video/no_issues / video/issues / video/failure_recorded; no_video and video are their sums.
export const STEPS = {
  no_video: "c.reached <> 'video'",
  server: "c.reached = 'server'",       // the client sent nothing
  client: "c.reached = 'client'",       // the client spoke, ICE never gathered
  ice: "c.reached = 'ice'",             // ICE gathered, no first video frame
  video: "c.reached = 'video'",         // first video frame decoded
  "video/no_issues": "c.video_end = 'no_issues'",                 // no error or warning after the first frame
  "video/issues": "c.video_end = 'issues'",                       // warnings or errors after it, no failure recorded
  "video/failure_recorded": "c.video_end = 'failure_recorded'",   // WebRTC/ICE failed, pipeline failure or drop, or reconnect gave up after it
} as const;
export type Step = keyof typeof STEPS;

// What a card counts; the same object picks its drill-down rows.
export type Cohort =
  | { kind: "all"; outcome: Outcome }
  | { kind: "flow"; step: Step; issue?: string; row?: string; outcome: Outcome }   // a flow step, optionally one issue in it, optionally one row: JSON [event, code, text, stage]
  | { kind: "category"; category: Category; outcome: Outcome }
  | { kind: "signature"; signature: Signature; outcome: Outcome }
  | { kind: "group"; key: string; outcome: Outcome };            // key = JSON [category, event]: one event's codes and texts together

export type Counts = { total: string; connected: string; not_connected: string };   // Counts come back from CockroachDB as text
export type Overview = Counts;
export type SignatureRow = Signature & Counts & { category: Category };
export type GroupRow = Counts & { category: Category; event: string };
export type CategoryRow = Counts & { category: Category };
export type FlowRow = { reached: string; video_end: string | null; issue: string; issue_event: string | null; issue_code: string | null; issue_text: string | null; issue_stage: string | null; total: string };
export type ConnectionRow = { session_id: string; connection_id: string; first_at: Date; connected: boolean; reached: string; video_end: string | null; issue: string; issue_event: string | null };
export type ConnectionDetail = ConnectionRow & { last_at: Date; events: string; success_at: Date | null; first_frame_at: Date | null; disconnected_at: Date | null;
  reached: string; video_end: string | null; issue: string; issue_event: string | null; issue_code: string | null; issue_text: string | null; issue_stage: string | null };
export type ErrorPart = "before_video" | "after_video" | "aftermath";   // before the first video frame / after it / server or host after the final disconnect
export type ConnectionErrorRow = Signature & { part: ErrorPart; times: string; category: Category | null; code_field: string | null; text_field: string | null; payload_category: string | null };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection whose first event is in the range (alias c); its outcome and flow were worked out once by the pipeline (only stored columns, read through the first_at index).
const CONNS = `(
  SELECT session_id, connection_id, first_at, last_at, connected, has_error, reached, video_end, issue, issue_event, issue_code, issue_text, issue_stage
  FROM client_connections
  WHERE ${IN_RANGE("first_at")}) c`;

// Each (connection, error signature) once (alias x); the pipeline already collapsed repeats.
const CLIENT_ERRORS = `(SELECT session_id, connection_id, event, code, text, category FROM client_errors) x`;

// A connection's issue row as JSON [event, code, text, stage], the key of one flow row.
const ISSUE_ROW = `jsonb_build_array(c.issue_event, c.issue_code, c.issue_text, c.issue_stage)`;

// ---------- Cohorts: one condition per card, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…). Called by countCohort and listCohort
  const parts: string[] = [];
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
  if (cohort.outcome === "connected") parts.push("c.connected");
  if (cohort.outcome === "not_connected") parts.push("NOT c.connected");
  if (cohort.kind === "flow") {
    parts.push(STEPS[cohort.step]);
    if (cohort.issue !== undefined) parts.push(`c.issue = ${next(cohort.issue)}`);
    if (cohort.row !== undefined) parts.push(`${ISSUE_ROW} = ${next(cohort.row)}::JSONB`);
  }
  if (cohort.kind === "category" || cohort.kind === "signature" || cohort.kind === "group") {
    let match: string;
    if (cohort.kind === "category") match = `e.category = ${next(cohort.category)}`;
    else if (cohort.kind === "group") {
      const [category, event] = JSON.parse(cohort.key) as string[];
      match = `e.category = ${next(category)} AND e.event = ${next(event)}`;
    } else {
      match = `e.event = ${next(cohort.signature.event)} AND e.code IS NOT DISTINCT FROM ${next(cohort.signature.code)}::STRING AND e.text IS NOT DISTINCT FROM ${next(cohort.signature.text)}::STRING`;
    }
    parts.push(`EXISTS (SELECT 1 FROM client_errors e WHERE e.session_id = c.session_id AND e.connection_id = c.connection_id AND ${match})`);
  }
  return { where: parts.length > 0 ? parts.join(" AND ") : "true", params };
}

export const PAGE_SIZE = 50;

export async function countCohort(range: Range, cohort: Cohort): Promise<string> {   // How many connections a drill-down holds. Called by frontend Sheet.tsx and backend/verify.ts
  const { where, params } = cohortWhere(cohort);
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${CONNS} WHERE ${where}`, [range.from, range.to, ...params]);
  return rows[0].n;
}

export async function listCohort(range: Range, cohort: Cohort, page: number): Promise<ConnectionRow[]> {   // One page of a drill-down, newest first. Called by frontend Sheet.tsx and backend/verify.ts
  const { where, params } = cohortWhere(cohort);
  const all = [range.from, range.to, ...params];
  return query<ConnectionRow>(`
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.first_at, c.connected, c.reached, c.video_end, c.issue, c.issue_event
    FROM ${CONNS}
    WHERE ${where}
    ORDER BY c.first_at DESC, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- Overview ----------

export async function getOverview(range: Range): Promise<Overview> {   // Total, connected and not connected, counted on their own. Called by backend/verify.ts
  const rows = await query<Overview>(`
    SELECT count(*) AS total,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
}

export async function getFlow(range: Range): Promise<FlowRow[]> {   // Connections counted by (how far they got, how the video ended, issue row): each connection in exactly one row; steps and issues are sums of these. Called by frontend FlowCards.tsx and Sheet.tsx
  return query<FlowRow>(`
    SELECT c.reached, c.video_end, c.issue, c.issue_event, c.issue_code, c.issue_text, c.issue_stage, count(*) AS total
    FROM ${CONNS}
    GROUP BY c.reached, c.video_end, c.issue, c.issue_event, c.issue_code, c.issue_text, c.issue_stage
    ORDER BY total DESC`, [range.from, range.to]);
}

export async function getGroups(range: Range): Promise<GroupRow[]> {   // Each event's codes and texts together (e.g. pipeline.connect.failure), per category, by distinct connection. Called by frontend ErrorCategories.tsx
  return query<GroupRow>(`
    SELECT x.category, x.event,
           count(*) AS total,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected
    FROM ${CONNS}
    JOIN (SELECT DISTINCT session_id, connection_id, category, event FROM ${CLIENT_ERRORS}) x
      ON x.session_id = c.session_id AND x.connection_id = c.connection_id
    GROUP BY x.category, x.event
    ORDER BY total DESC, x.event`, [range.from, range.to]);
}

export async function getSignatures(range: Range): Promise<SignatureRow[]> {   // Each error signature with its distinct connections, connected and not. Called by frontend ErrorCategories.tsx
  return query<SignatureRow>(`
    SELECT x.category, x.event, x.code, x.text,
           count(*) AS total,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected
    FROM ${CONNS}
    JOIN ${CLIENT_ERRORS} ON x.session_id = c.session_id AND x.connection_id = c.connection_id
    GROUP BY x.category, x.event, x.code, x.text
    ORDER BY total DESC, x.event, x.code, x.text`, [range.from, range.to]);
}

export async function getCategories(range: Range): Promise<CategoryRow[]> {   // Each category's distinct connections across all its errors (never a sum of children). Called by frontend ErrorCategories.tsx
  return query<CategoryRow>(`
    SELECT x.category,
           count(*) AS total,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected
    FROM ${CONNS}
    JOIN (SELECT DISTINCT session_id, connection_id, category FROM ${CLIENT_ERRORS}) x ON x.session_id = c.session_id AND x.connection_id = c.connection_id
    GROUP BY x.category`, [range.from, range.to]);
}

export async function getUnlinkedErrors(range: Range): Promise<{ events: string; sessions: string }> {   // Client-role errors with no connection ID (by event day); shown as a note, never counted. Called by frontend page.tsx
  const rows = await query<{ events: string; sessions: string }>(`
    SELECT count(*) AS events, count(DISTINCT session_id) AS sessions
    FROM unlinked_errors
    WHERE ${IN_RANGE("recorded_at")}`, [range.from, range.to]);
  return rows[0];
}

export async function getDataDays(): Promise<{ first: string | null; last: string | null }> {   // First and last day (UTC) any client connection started, for the date filter. Called by frontend page.tsx
  const rows = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(first_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(first_at) AT TIME ZONE 'UTC')::DATE::STRING AS last
    FROM client_connections`);
  return rows[0];
}

// ---------- One connection ----------

export async function getConnection(sessionId: string, connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's span, event count, first success, first video frame, final disconnect and its flow. Called by frontend ConnectionView.tsx
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, first_at, last_at, events::STRING AS events, connected, success_at,
           first_frame_at, disconnected_at, reached, video_end, issue, issue_event, issue_code, issue_text, issue_stage
    FROM client_connections
    WHERE session_id = $1 AND connection_id = $2`, [sessionId, connectionId]);
  return rows[0];
}

export async function getConnectionErrors(sessionId: string, connectionId: string): Promise<ConnectionErrorRow[]> {   // One connection's errors by when they happened (before the first video frame / after it / server or host after the final disconnect), each signature with how many times it repeated and the payload fields its code and text came from. Called by frontend ConnectionView.tsx
  return query<ConnectionErrorRow>(`
    WITH conn AS (SELECT first_frame_at, disconnected_at FROM client_connections WHERE session_id = $1 AND connection_id = $2),
    raw AS (
      SELECT CASE WHEN e.source::STRING <> 'client' AND e.recorded_at > (SELECT disconnected_at FROM conn) THEN 'aftermath'
                  WHEN e.recorded_at > (SELECT first_frame_at FROM conn) THEN 'after_video'
                  ELSE 'before_video' END AS part,
             e.recorded_at,
             coalesce(e.payload->>'event', e.event_type::STRING) AS event,
             coalesce(e.payload->>'errorCode', e.payload->>'code') AS code,
             coalesce(e.payload->>'errorText', e.payload->>'reason', e.payload->>'state') AS text,
             CASE WHEN e.payload->>'errorCode' IS NOT NULL THEN 'errorCode' WHEN e.payload->>'code' IS NOT NULL THEN 'code' END AS code_field,
             CASE WHEN e.payload->>'errorText' IS NOT NULL THEN 'errorText' WHEN e.payload->>'reason' IS NOT NULL THEN 'reason'
                  WHEN e.payload->>'state' IS NOT NULL THEN 'state' END AS text_field,
             e.payload->>'category' AS payload_category
      FROM ${EVENTS_TABLE} e
      WHERE e.session_id = $1 AND e.connection_id = $2 AND e.connection_role = 'client' AND e.level = 'error' AND e.recorded_at <= now()
    )
    SELECT r.part, x.category, r.event, r.code, r.text, count(*)::STRING AS times,
           string_agg(DISTINCT r.code_field, ', ') AS code_field,
           string_agg(DISTINCT r.text_field, ', ') AS text_field,
           string_agg(DISTINCT r.payload_category, ', ') AS payload_category
    FROM raw r
    LEFT JOIN client_errors x ON x.session_id = $1 AND x.connection_id = $2 AND x.event = r.event AND x.code IS NOT DISTINCT FROM r.code AND x.text IS NOT DISTINCT FROM r.text
    GROUP BY r.part, x.category, r.event, r.code, r.text
    ORDER BY CASE r.part WHEN 'before_video' THEN 1 WHEN 'after_video' THEN 2 ELSE 3 END, min(r.recorded_at)`, [sessionId, connectionId]);
}

export const EVENT_PAGE_SIZE = 100;

export async function getConnectionEvents(sessionId: string, connectionId: string, page: number): Promise<EventRow[]> {   // One page of a connection's full raw timeline, oldest first; message only when it says more than the event name (e.g. ws_error's close reason). Called by frontend ConnectionView.tsx
  return query<EventRow>(`
    SELECT e.recorded_at, e.source::STRING AS source, e.level::STRING AS level,
           coalesce(e.payload->>'event', e.event_type::STRING) AS event,
           coalesce(e.payload->>'errorCode', e.payload->>'code') AS code,
           e.payload->>'errorText' AS error_text, e.payload->>'reason' AS reason, e.payload->>'state' AS state,
           nullif(e.message, coalesce(e.payload->>'event', e.event_type::STRING)) AS message,
           e.payload->>'phase' AS phase, e.payload->>'stage' AS stage
    FROM ${EVENTS_TABLE} e
    WHERE e.session_id = $1 AND e.connection_id = $2 AND e.connection_role = 'client' AND e.recorded_at <= now()
    ORDER BY e.recorded_at, e.id
    LIMIT ${EVENT_PAGE_SIZE} OFFSET $3`, [sessionId, connectionId, page * EVENT_PAGE_SIZE]);
}
