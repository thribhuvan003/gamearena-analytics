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
export type Signature = { category: Category; event: string; code: string | null; text: string | null };   // One error as recorded: event, code, original text/reason/state
export const CATEGORIES = ["WebRTC", "WebSocket", "Media / decoding", "Other application errors"] as const;   // same names as pipeline/rules.py
export type Category = (typeof CATEGORIES)[number];
// When an error happened (pipeline/rules.py period): each error event is in exactly one; a connection can have errors in several.
export const PERIODS = ["before_frame", "after_frame", "no_video", "after_disconnect"] as const;
export type Period = (typeof PERIODS)[number];

// What a number counts; the same object picks its drill-down rows.
export type Cohort =
  | { kind: "all"; outcome: Outcome }
  | { kind: "errors"; outcome: Outcome }
  | { kind: "frame"; recorded: boolean; outcome: Outcome }                         // first video frame recorded or not
  | { kind: "disconnects"; which: "several" | "none"; outcome: Outcome }           // disconnected more than once / no disconnect recorded
  | { kind: "period"; period: Period; signature?: Signature; outcome: Outcome }    // connections with errors in a period, optionally one signature
  | { kind: "category"; category: Category; outcome: Outcome }
  | { kind: "signature"; signature: Signature; outcome: Outcome }
  | { kind: "group"; key: string; outcome: Outcome };                              // key = JSON [category, event]: one event's codes and texts together

export type Counts = { total: string; connected: string; not_connected: string };   // Counts come back from CockroachDB as text
export type Overview = Counts & { with_errors: string; first_frame: string; no_first_frame: string; several_disconnects: string; no_disconnect: string };
export type PeriodCount = { period: Period; connections: string; events: string };
export type PeriodErrorRow = Signature & { category: Category; connections: string; events: string };
export type SignatureRow = Signature & Counts & { category: Category };
export type GroupRow = Counts & { category: Category; event: string };
export type CategoryRow = Counts & { category: Category };
export type ConnectionRow = { session_id: string; connection_id: string; first_at: Date; first_frame: boolean; disconnects: string };
export type ConnectionDetail = { session_id: string; connection_id: string; first_at: Date; last_at: Date; events: string; success_at: Date | null;
  first_frame_at: Date | null; disconnected_at: Date | null; disconnects: string; warnings: string | null; ws_disconnects: string | null };
export type ConnectionErrorRow = Signature & { period: Period; times: string };
export type EventRow = { id: string; time_utc: string; raw_event_type: string; payload: unknown; first_frame: boolean; last_disconnect: boolean; after_disconnect: boolean; total: string; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection whose first event is in the range (alias c), with what the pipeline stored about it (read through the first_at index).
const CONNS = `(
  SELECT session_id, connection_id, first_at, last_at, connected, has_error, first_frame_at, disconnects
  FROM client_connections
  WHERE ${IN_RANGE("first_at")}) c`;

// Each (connection, error signature) once (alias x), whatever periods it was recorded in.
const CLIENT_ERRORS = `(SELECT DISTINCT session_id, connection_id, event, code, text, category FROM client_errors) x`;

// One signature's match on client_errors alias e, with its parameters added through next.
const SIGNATURE_MATCH = (signature: Signature, next: (value: unknown) => string) =>
  `e.category = ${next(signature.category)} AND e.event = ${next(signature.event)} AND e.code IS NOT DISTINCT FROM ${next(signature.code)}::STRING AND e.text IS NOT DISTINCT FROM ${next(signature.text)}::STRING`;

// ---------- Cohorts: one condition per number, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…). Called by countCohort and listCohort
  const parts: string[] = [];
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
  const hasError = (match: string) => `EXISTS (SELECT 1 FROM client_errors e WHERE e.session_id = c.session_id AND e.connection_id = c.connection_id AND ${match})`;   // the connection has an error row matching
  if (cohort.outcome === "connected") parts.push("c.connected");
  if (cohort.outcome === "not_connected") parts.push("NOT c.connected");
  if (cohort.kind === "errors") parts.push("c.has_error");
  if (cohort.kind === "frame") parts.push(cohort.recorded ? "c.first_frame_at IS NOT NULL" : "c.first_frame_at IS NULL");
  if (cohort.kind === "disconnects") parts.push(cohort.which === "several" ? "c.disconnects > 1" : "c.disconnects = 0");
  if (cohort.kind === "period") parts.push(hasError(`e.period = ${next(cohort.period)}${cohort.signature ? ` AND ${SIGNATURE_MATCH(cohort.signature, next)}` : ""}`));
  if (cohort.kind === "category") parts.push(hasError(`e.category = ${next(cohort.category)}`));
  if (cohort.kind === "group") {
    const [category, event] = JSON.parse(cohort.key) as string[];
    parts.push(hasError(`e.category = ${next(category)} AND e.event = ${next(event)}`));
  }
  if (cohort.kind === "signature") parts.push(hasError(SIGNATURE_MATCH(cohort.signature, next)));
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
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.first_at, c.first_frame_at IS NOT NULL AS first_frame, c.disconnects::STRING AS disconnects
    FROM ${CONNS}
    WHERE ${where}
    ORDER BY c.first_at DESC, c.session_id, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- The cards ----------

export async function getOverview(range: Range): Promise<Overview> {   // Total, first frame recorded or not, disconnects, and connected / not connected, counted on their own. Called by frontend FactCards.tsx and backend/verify.ts
  const rows = await query<Overview>(`
    SELECT count(*) AS total,
           count(CASE WHEN c.has_error THEN 1 END) AS with_errors,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected,
           count(CASE WHEN c.first_frame_at IS NOT NULL THEN 1 END) AS first_frame,
           count(CASE WHEN c.first_frame_at IS NULL THEN 1 END) AS no_first_frame,
           count(CASE WHEN c.disconnects > 1 THEN 1 END) AS several_disconnects,
           count(CASE WHEN c.disconnects = 0 THEN 1 END) AS no_disconnect
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
}

export async function getPeriods(range: Range): Promise<PeriodCount[]> {   // For each period, the connections with at least one error in it and how many error events (a connection can be in several periods). Called by frontend FactCards.tsx
  return query<PeriodCount>(`
    SELECT e.period, count(DISTINCT (e.session_id, e.connection_id)) AS connections, sum(e.events)::STRING AS events
    FROM ${CONNS}
    JOIN client_errors e ON e.session_id = c.session_id AND e.connection_id = c.connection_id
    GROUP BY e.period`, [range.from, range.to]);
}

export async function getPeriodErrors(range: Range, period: Period): Promise<PeriodErrorRow[]> {   // One period's errors as recorded (event, code, text), each with its connections and error events. Called by frontend Sheet.tsx
  return query<PeriodErrorRow>(`
    SELECT e.category, e.event, e.code, e.text, count(*) AS connections, sum(e.events)::STRING AS events
    FROM ${CONNS}
    JOIN client_errors e ON e.session_id = c.session_id AND e.connection_id = c.connection_id
    WHERE e.period = $3
    GROUP BY e.category, e.event, e.code, e.text
    ORDER BY connections DESC, e.event, e.code, e.text`, [range.from, range.to, period]);
}

// ---------- The error catalog ("Client errors") ----------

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

export async function getUnlinkedBreakdown(range: Range): Promise<{ source: string | null; event: string; code: string | null; text: string | null; events: string }[]> {   // Unlinked error occurrences by sender and original signature. Called by page.tsx
  return query<{ source: string | null; event: string; code: string | null; text: string | null; events: string }>(`
    SELECT source, event, code, text, count(*) AS events FROM unlinked_errors
    WHERE ${IN_RANGE("recorded_at")}
    GROUP BY source, event, code, text ORDER BY events DESC, source, event, code, text`, [range.from, range.to]);
}

export async function getLatestRun(): Promise<{ status: string; full_rebuild: boolean; source_matches: boolean; cutoff: string | null } | undefined> {   // Last run's state, to flag incomplete rebuilds. Called by page.tsx
  const rows = await query<{ status: string; full_rebuild: boolean; source_matches: boolean; cutoff: string | null }>(`
    SELECT status, full_rebuild, coalesce(source_table = $1, false) AS source_matches,
           (processed_until AT TIME ZONE 'UTC')::STRING AS cutoff
    FROM pipeline_runs ORDER BY started_at DESC, run_id DESC LIMIT 1`, [EVENTS_TABLE]);
  return rows[0];
}

export async function getSessionEndEvents(sessionId: string): Promise<{ id: string; time_utc: string; payload: unknown; message: string | null }[]> {   // Parent-session end evidence, never substituted for client disconnect. Called by ConnectionView for missing system disconnect
  return query<{ id: string; time_utc: string; payload: unknown; message: string | null }>(`
    SELECT id::STRING AS id, (recorded_at AT TIME ZONE 'UTC')::STRING AS time_utc, payload, message
    FROM ${EVENTS_TABLE}
    WHERE session_id = $1 AND source = 'system' AND coalesce(payload->>'event', event_type::STRING) = 'session_ended'
      AND recorded_at <= now()
    ORDER BY recorded_at, id`, [sessionId]);
}

export async function getDataDays(): Promise<{ first: string | null; last: string | null }> {   // First and last day (UTC) any client connection started, for the date filter. Called by frontend page.tsx
  const rows = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(first_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(first_at) AT TIME ZONE 'UTC')::DATE::STRING AS last
    FROM client_connections`);
  return rows[0];
}

// ---------- One connection ----------

export async function getConnection(sessionId: string, connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's span, event count, first success, first video frame, final disconnect and disconnect count. Called by frontend ConnectionView.tsx
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, first_at, last_at, events::STRING AS events, success_at,
           first_frame_at, disconnected_at, disconnects::STRING AS disconnects, warnings::STRING AS warnings, ws_disconnects::STRING AS ws_disconnects
    FROM client_connections
    WHERE session_id = $1 AND connection_id = $2`, [sessionId, connectionId]);
  return rows[0];
}

export async function getConnectionErrors(sessionId: string, connectionId: string): Promise<ConnectionErrorRow[]> {   // One connection's errors by period, each derived signature with its occurrence count. Raw field names are in the timeline. Called by frontend ConnectionView.tsx
  return query<ConnectionErrorRow>(`
    SELECT period, category, event, code, text, events::STRING AS times
    FROM client_errors
    WHERE session_id = $1 AND connection_id = $2
    ORDER BY CASE period WHEN 'before_frame' THEN 1 WHEN 'no_video' THEN 2 WHEN 'after_frame' THEN 3 ELSE 4 END, first_at, signature`, [sessionId, connectionId]);
}

export const EVENT_PAGE_SIZE = 100;

export async function getConnectionEvents(sessionId: string, connectionId: string, page: number): Promise<EventRow[]> {   // One page of a connection's full raw timeline, oldest first; raw payload and message, with exact ordering and milestone markers. Called by frontend ConnectionView.tsx
  return query<EventRow>(`
    WITH ordered AS (
      SELECT e.id, e.recorded_at, e.source::STRING AS source, e.level::STRING AS level,
             e.event_type::STRING AS raw_event_type, e.payload, e.message,
             coalesce(e.payload->>'event', e.event_type::STRING) AS event,
             row_number() OVER (ORDER BY e.recorded_at, e.id) AS position
      FROM ${EVENTS_TABLE} e
      WHERE e.session_id = $1 AND e.connection_id = $2 AND e.connection_role = 'client' AND e.recorded_at <= now()
    ), marked AS (
      SELECT *,
             min(CASE WHEN source = 'client' AND event = 'media.first_decode' THEN position END) OVER () AS frame_position,
             max(CASE WHEN source = 'system' AND event = 'client_disconnected' THEN position END) OVER () AS disconnect_position,
             count(*) OVER () AS total
      FROM ordered
    )
    SELECT id::STRING AS id, (recorded_at AT TIME ZONE 'UTC')::STRING AS time_utc,
           source, level, raw_event_type, payload, event, total::STRING AS total,
           coalesce(position = frame_position, false) AS first_frame,
           coalesce(position = disconnect_position, false) AS last_disconnect,
           coalesce(position > disconnect_position, false) AS after_disconnect,
           coalesce(payload->>'errorCode', payload->>'code') AS code,
           payload->>'errorText' AS error_text, payload->>'reason' AS reason, payload->>'state' AS state,
           message, payload->>'phase' AS phase, payload->>'stage' AS stage
    FROM marked
    ORDER BY position
    LIMIT ${EVENT_PAGE_SIZE} OFFSET $3`, [sessionId, connectionId, page * EVENT_PAGE_SIZE]);
}
