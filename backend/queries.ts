// queries.ts: every read-only SQL the dashboard runs. Numbers come from the pipeline's tables (database/setup.sql): client_outcomes
// (one row per client connection) and client_events (every client warn/error). Only one connection's timeline reads the raw telemetry.
// Used by frontend/ and backend/verify.ts. A number's count and its drill-down list share one WHERE (cohortWhere).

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

export type Range = { from: string | null; to: string | null };   // "YYYY-MM-DD" UTC days, both included; null = no limit
// How a connection ended (pipeline/classify.py end_reason), in the order the dashboard lists them.
export const END_REASONS = ["client_closed", "host_left", "client_vanished", "error", "network_lost", "server_closed", "no_end_recorded"] as const;
export type EndReason = (typeof END_REASONS)[number];
// When a warn/error happened in its connection's life (pipeline/classify.py window); no_connection = a client event with no connection ID.
export const PERIODS = ["before_video", "during_video", "after_end", "no_connection"] as const;
export type Period = (typeof PERIODS)[number];

// One node of the pathway tree: video started or not, then (only the keys given) how far it got, how it ended, the error group, the exact message, the last stage.
// A key given as null matches connections where that value is empty. Every connection is in exactly one leaf.
export type PathKey = { video: boolean; reached?: string; reason?: EndReason; group?: string | null; detail?: string | null; stage?: string | null };

// What a number counts; the same object picks its drill-down rows.
export type Cohort =
  | { kind: "all" }
  | { kind: "path"; path: PathKey };

export type Overview = { total: string; video: string; no_video: string };
export type PathRow = { video: boolean; reached: string; end_reason: EndReason; cause_group: string | null; end_detail: string | null; last_stage: string | null; connections: string };
export type ConnectionRow = { session_id: string; connection_id: string; started_at: Date; video: boolean; end_reason: EndReason; cause: string | null };
export type ConnectionDetail = ConnectionRow & { video_at: Date | null; ended_at: Date | null; pattern: string; rejoin_of: string | null;
  reached: string; last_stage: string | null; end_detail: string | null; cause_group: string | null };
export type ConnectionEventRow = { period: Period; category: string; signature: string; level: string; source: string; times: string };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection that started in the range (alias c), read through the started_at index, which stores these columns.
const CONNS = `(
  SELECT connection_id, session_id, started_at, video_at, end_reason, cause, reached, last_stage, end_detail, cause_group
  FROM client_outcomes
  WHERE ${IN_RANGE("started_at")}) c`;

// ---------- Cohorts: one condition per number, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…). Called by countCohort and listCohort
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
  if (cohort.kind === "all") return { where: "true", params };
  const path = cohort.path;
  const parts = [path.video ? "c.video_at IS NOT NULL" : "c.video_at IS NULL"];
  const columns = [["reached", "reached"], ["reason", "end_reason"], ["group", "cause_group"], ["detail", "end_detail"], ["stage", "last_stage"]] as const;
  for (const [key, column] of columns) {
    if (path[key] !== undefined) parts.push(`c.${column} IS NOT DISTINCT FROM ${next(path[key])}::STRING`);
  }
  return { where: parts.join(" AND "), params };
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
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.started_at, c.video_at IS NOT NULL AS video, c.end_reason, c.cause
    FROM ${CONNS}
    WHERE ${where}
    ORDER BY c.started_at DESC, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- The page ----------

export async function getOverview(range: Range): Promise<Overview> {   // Total connections, video started or not. Called by frontend Pathway.tsx and backend/verify.ts
  const rows = await query<Overview>(`
    SELECT count(*) AS total, count(c.video_at) AS video, count(*) - count(c.video_at) AS no_video
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
}

export async function getPathway(range: Range): Promise<PathRow[]> {   // Connections counted by every pathway value at once; each connection is in exactly one row, and the tree's nodes are sums of these. Called by frontend Pathway.tsx and backend/verify.ts
  return query<PathRow>(`
    SELECT c.video_at IS NOT NULL AS video, c.reached, c.end_reason, c.cause_group, c.end_detail, c.last_stage, count(*) AS connections
    FROM ${CONNS}
    GROUP BY 1, 2, 3, 4, 5, 6`, [range.from, range.to]);
}

export async function getLatestRound(): Promise<{ started_at: Date; status: string; sessions: string; error: string | null } | undefined> {   // The pipeline's latest round, so the page can say when a round failed or is still running. Called by frontend page.tsx
  const rows = await query<{ started_at: Date; status: string; sessions: string; error: string | null }>(`
    SELECT started_at, status, sessions::STRING AS sessions, error FROM pipeline_rounds ORDER BY started_at DESC LIMIT 1`);
  return rows[0];
}

export async function getDataDays(): Promise<{ first: string | null; last: string | null }> {   // First and last day (UTC) any client connection started, for the date filter. Called by frontend page.tsx
  const rows = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS last
    FROM client_outcomes`);
  return rows[0];
}

// ---------- One connection ----------

export async function getConnection(connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's outcome. Called by frontend ConnectionView.tsx
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, started_at, video_at IS NOT NULL AS video, video_at, ended_at,
           end_reason, cause, pattern, rejoin_of::STRING AS rejoin_of, reached, last_stage, end_detail, cause_group
    FROM client_outcomes
    WHERE connection_id = $1`, [connectionId]);
  return rows[0];
}

export async function getConnectionEvents(connectionId: string): Promise<ConnectionEventRow[]> {   // One connection's warn/error events by period: each signature once with how many times. Called by frontend ConnectionView.tsx
  return query<ConnectionEventRow>(`
    SELECT period, category, signature, level, source, count(*)::STRING AS times
    FROM client_events
    WHERE connection_id = $1
    GROUP BY period, category, signature, level, source
    ORDER BY CASE period WHEN 'before_video' THEN 1 WHEN 'during_video' THEN 2 ELSE 3 END, min(recorded_at)`, [connectionId]);
}

export const EVENT_PAGE_SIZE = 100;

export async function getTimeline(sessionId: string, connectionId: string, page: number): Promise<EventRow[]> {   // One page of a connection's full raw timeline, oldest first; message only when it says more than the event name. Called by frontend ConnectionView.tsx
  return query<EventRow>(`
    SELECT e.recorded_at, e.source::STRING AS source, e.level::STRING AS level,
           coalesce(e.payload->>'event', e.event_type::STRING) AS event,
           coalesce(e.payload->>'errorCode', e.payload->>'code') AS code,
           e.payload->>'errorText' AS error_text, e.payload->>'reason' AS reason, e.payload->>'state' AS state,
           nullif(e.message, coalesce(e.payload->>'event', e.event_type::STRING)) AS message,
           e.payload->>'phase' AS phase, e.payload->>'stage' AS stage
    FROM ${EVENTS_TABLE} e
    WHERE e.session_id = $1 AND e.connection_id = $2 AND e.recorded_at <= now()
    ORDER BY e.recorded_at, e.id
    LIMIT ${EVENT_PAGE_SIZE} OFFSET $3`, [sessionId, connectionId, page * EVENT_PAGE_SIZE]);
}

export async function countTimeline(sessionId: string, connectionId: string): Promise<string> {   // How many raw events the connection has, for the timeline pager. Called by frontend ConnectionView.tsx
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${EVENTS_TABLE} WHERE session_id = $1 AND connection_id = $2 AND recorded_at <= now()`, [sessionId, connectionId]);
  return rows[0].n;
}
