// queries.ts: every read-only SQL the dashboard runs. Numbers come from the pipeline's tables (database/setup.sql): client_outcomes
// (one row per client connection) and client_events (its classified events). Only a connection's timeline and the pipeline errors' reasons read the raw telemetry.
// Used by frontend/ and backend/verify.ts. A number's count and its list share one WHERE (cohortWhere).

import { readFileSync } from "node:fs";
import pg from "pg";

// How to reach the database: the same ANALYTICS_DB_* settings as the pipeline (pipeline/config.py). Also used by backend/verify.ts.
const useTls = (process.env.ANALYTICS_DB_SSLMODE ?? "disable") !== "disable";
const rootCertificate = process.env.ANALYTICS_DB_SSLROOTCERT;   // a file; without it the server's certificate must be from a known authority
export const CONNECTION = {
  host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1",
  port: Number(process.env.ANALYTICS_DB_PORT ?? 26257),
  user: process.env.ANALYTICS_DB_USER ?? "root",
  password: process.env.ANALYTICS_DB_PASSWORD,
  ssl: useTls && { ca: rootCertificate ? readFileSync(rootCertificate) : undefined },
};
export const DERIVED_DATABASE = process.env.ANALYTICS_DB_NAME ?? "gamearena_derived";

const pool = new pg.Pool({
  ...CONNECTION,
  database: DERIVED_DATABASE,
  max: 5,
  connectionTimeoutMillis: 5000,
  statement_timeout: 60000,
});

// The raw telemetry, read only for timelines and pipeline errors' reasons; same setting as the pipeline's ANALYTICS_EVENTS_TABLE.
export const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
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
// The five outcomes (pipeline/classify.py decide_outcome), in page order; every connection has exactly one.
export const OUTCOMES = ["completed_without_errors", "video_with_errors", "video_incomplete_without_errors", "no_video_with_errors", "no_video_without_errors"] as const;
export type Outcome = (typeof OUTCOMES)[number];
// How far a no-video connection without errors got: ICE gathering complete, client events but no ICE gathering complete, no client events.
export const STEPS = ["ice", "client", "nothing"] as const;
export type Step = (typeof STEPS)[number];
// Error families (pipeline/rules.py FAMILIES).
export const FAMILIES = ["webrtc", "websocket", "media", "uncategorized"] as const;
// The three user-agent distributions (pipeline/useragent.py parses them once into client_outcomes).
export const AGENT_DIMS = ["device", "os", "browser"] as const;
export type AgentDim = (typeof AGENT_DIMS)[number];
// The same, and the three together, for /summary.
export const GROUP_DIMS = [...AGENT_DIMS, "combo"] as const;
export type GroupDim = (typeof GROUP_DIMS)[number];
// How long a connection lasted, from connect to final disconnect. Each starts where the one before ends, so every duration is in exactly one (DURATION_SQL).
export const DURATIONS = ["Under 10 s", "10–30 s", "30–60 s", "1–5 min", "5–30 min", "30 min or more"] as const;
type Duration = (typeof DURATIONS)[number];

// What a number counts; the same object picks its list.
export type Cohort =
  | { kind: "all" }
  | { kind: "video"; video: boolean }                                       // video started or not
  | { kind: "outcome"; outcome: Outcome }                                   // one of the five outcomes
  | { kind: "step"; step: Step }                                            // no video, no errors, by how far it got
  | { kind: "errors"; video: boolean; family?: string; signature?: string }    // connections with errors, video or not, optionally of one family and one exact error
  | { kind: "type"; type: ErrorType; group?: { dim: GroupDim; name: string }; lasted?: Duration }   // one error type of /summary, optionally only one device group or one duration
  | { kind: "when"; after: boolean }                                        // with errors and video: the first error came after video started, or before
  | { kind: "agent"; dim: AgentDim; group: string; family?: string; signature?: string };   // one device type, OS or browser, or those of its connections with one error

export type Overview = Record<"total" | "video" | "no_video" | Outcome | Step, string>;
export type FamilyRow = { video: boolean; family: string; connections: string; occurrences: string };
export type ErrorRow = { video: boolean; family: string; signature: string; connections: string };
export type AgentRow = { dim: AgentDim; grp: string; connections: string; with_errors: string };
export type AgentErrorRow = { dim: AgentDim; grp: string; event_family: string; signature: string; connections: string };
type ConnectionRow = { session_id: string; connection_id: string; started_at: Date; video: boolean; outcome: Outcome; error_count: string; seconds: number | null };
type ConnectionDetail = ConnectionRow & { connected_at: Date | null; ice_gathered_at: Date | null; video_at: Date | null; disconnected_at: Date | null;
  client_logged_events: boolean; lifecycle_complete: boolean; reconnects: string; possible_rejoin_of: string | null };
export type ConnectionEventRow = { kind: string; family: string; signature: string; stage: string | null; level: string; source: string; first_at: Date; times: string };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };
type Round = { finished_at: Date | null; status: string; error: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection that started in the range (alias c), read through the started_at index, which stores these columns.
const CONNS = `(
  SELECT connection_id, session_id, started_at, connected_at, video_at, disconnected_at, outcome, has_errors, error_type, error_type_at, first_error_at,
         client_logged_events, ice_gathered_at, device_type, os_name, browser_name
  FROM client_outcomes
  WHERE ${IN_RANGE("started_at")}) c`;

// The linked events of those connections (alias e joined to c).
const LINKED = `${CONNS} JOIN client_events e ON e.connection_id = c.connection_id`;

// How far a no-video connection without errors got, as SQL on alias c.
const STEP_SQL: Record<Step, string> = {
  ice: "c.ice_gathered_at IS NOT NULL",
  client: "c.ice_gathered_at IS NULL AND c.client_logged_events",
  nothing: "c.ice_gathered_at IS NULL AND NOT c.client_logged_events",
};

// Each user-agent distribution's column on alias c (pipeline/useragent.py fills it, never empty; versions are stored but not shown).
const GROUP_COLUMNS: Record<GroupDim, string> = { device: "c.device_type", os: "c.os_name", browser: "c.browser_name", combo: "concat_ws(' · ', c.os_name, c.device_type, c.browser_name)" };

// The duration of a connection as one of DURATIONS, or NULL when its start or end was not logged. As SQL on alias c.
const LASTED = "(c.disconnected_at - c.connected_at)";
const DURATION_ENDS = ["10 s", "30 s", "1 min", "5 min", "30 min"];   // where each of DURATIONS ends; the last one has no end
const DURATION_SQL = `CASE WHEN ${LASTED} IS NULL OR ${LASTED} < '0 s'::INTERVAL THEN NULL
  ${DURATION_ENDS.map((end, i) => `WHEN ${LASTED} < '${end}'::INTERVAL THEN '${DURATIONS[i]}'`).join(" ")} ELSE '${DURATIONS.at(-1)}' END`;

// The connection has an error (optionally of one family and one exact error), as SQL on alias c. Called by cohortWhere for errors and agent
function errorExists(family: string | undefined, signature: string | undefined, next: (value: unknown) => string): string {
  const parts = ["e.kind = 'error'"];
  if (family !== undefined) parts.push(`e.event_family = ${next(family)}`);
  if (signature !== undefined) parts.push(`e.signature = ${next(signature)}`);
  return `EXISTS (SELECT 1 FROM client_events e WHERE e.connection_id = c.connection_id AND ${parts.join(" AND ")})`;
}

// ---------- Cohorts: one condition per number, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…). Called by countCohort and listCohort
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
  switch (cohort.kind) {
    case "all":
      return { where: "true", params };
    case "video":
      return { where: cohort.video ? "c.video_at IS NOT NULL" : "c.video_at IS NULL", params };
    case "outcome":
      return { where: `c.outcome = ${next(cohort.outcome)}`, params };
    case "step":
      return { where: `c.outcome = 'no_video_without_errors' AND ${STEP_SQL[cohort.step]}`, params };
    case "errors": {
      const video = cohort.video ? "c.video_at IS NOT NULL" : "c.video_at IS NULL";
      return { where: `${video} AND ${errorExists(cohort.family, cohort.signature, next)}`, params };
    }
    case "type": {
      const parts = [`c.error_type = ${next(cohort.type)}`];
      if (cohort.group) parts.push(`${GROUP_COLUMNS[cohort.group.dim]} = ${next(cohort.group.name)}`);
      if (cohort.lasted) parts.push(`${DURATION_SQL} = ${next(cohort.lasted)}`);
      return { where: parts.join(" AND "), params };
    }
    case "when":
      return { where: cohort.after ? AFTER_VIDEO : BEFORE_VIDEO, params };
    case "agent": {
      const parts = [`${GROUP_COLUMNS[cohort.dim]} = ${next(cohort.group)}`];
      if (cohort.signature !== undefined) parts.push(errorExists(cohort.family, cohort.signature, next));
      return { where: parts.join(" AND "), params };
    }
  }
}

export const PAGE_SIZE = 50;

export async function countCohort(range: Range, cohort: Cohort): Promise<string> {   // How many connections a list holds. Called by frontend Sheet.tsx and backend/verify.ts
  const { where, params } = cohortWhere(cohort);
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${CONNS} WHERE ${where}`, [range.from, range.to, ...params]);
  return rows[0].n;
}

export async function listCohort(range: Range, cohort: Cohort, page: number): Promise<ConnectionRow[]> {   // One page of a list, newest first. Called by frontend Sheet.tsx and backend/verify.ts
  const { where, params } = cohortWhere(cohort);
  const all = [range.from, range.to, ...params];
  return query<ConnectionRow>(`
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.started_at, c.video_at IS NOT NULL AS video, c.outcome, o.error_count::STRING AS error_count,
           extract(epoch FROM o.disconnected_at - o.connected_at)::FLOAT8 AS seconds
    FROM ${CONNS}
    JOIN client_outcomes o ON o.connection_id = c.connection_id
    WHERE ${where}
    ORDER BY c.started_at DESC, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- The page ----------

export async function getOverview(range: Range): Promise<Overview> {   // Total, video or not, the five outcomes, and how far no-video connections without errors got. Called by frontend Outcomes.tsx and backend/verify.ts
  const outcomes = OUTCOMES.map((name) => `count(*) FILTER (WHERE c.outcome = '${name}') AS ${name}`).join(", ");
  const steps = STEPS.map((step) => `count(*) FILTER (WHERE c.outcome = 'no_video_without_errors' AND ${STEP_SQL[step]}) AS ${step}`).join(", ");
  const rows = await query<Overview>(`
    SELECT count(*) AS total, count(c.video_at) AS video, count(*) - count(c.video_at) AS no_video, ${outcomes}, ${steps}
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
}

export async function getFamilies(range: Range): Promise<FamilyRow[]> {   // Connections with errors per family, video or not (a connection can be in several families). Called by frontend Outcomes.tsx and backend/verify.ts
  return query<FamilyRow>(`
    SELECT c.video_at IS NOT NULL AS video, e.event_family AS family, count(DISTINCT e.connection_id) AS connections, count(*) AS occurrences
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2
    ORDER BY 3 DESC`, [range.from, range.to]);
}

export async function getErrors(range: Range): Promise<ErrorRow[]> {   // Connections per exact error (event · state · code · message, as logged) within each family, video or not. Called by frontend Outcomes.tsx and backend/verify.ts
  return query<ErrorRow>(`
    SELECT c.video_at IS NOT NULL AS video, e.event_family AS family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2, 3
    ORDER BY 4 DESC`, [range.from, range.to]);
}

export async function getAgents(range: Range): Promise<AgentRow[]> {   // Per device type, OS and browser: connections and how many had errors. Called by frontend Devices.tsx and backend/verify.ts
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, count(*) AS connections, count(*) FILTER (WHERE c.has_errors) AS with_errors
    FROM ${CONNS}
    GROUP BY 2`);
  return query<AgentRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, grp`, [range.from, range.to]);
}

export async function getAgentErrors(range: Range): Promise<AgentErrorRow[]> {   // Per device type, OS and browser: connections per exact error, most first. Called by frontend Devices.tsx and backend/verify.ts
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, e.event_family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 2, 3, 4`);
  return query<AgentErrorRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, event_family, signature`, [range.from, range.to]);
}

export async function getStepSeconds(range: Range): Promise<Partial<Record<Step, number>>> {   // Median time from connect to final disconnect for each no-video, no-error step. Called by frontend Outcomes.tsx
  const rows = await query<{ step: Step; seconds: number }>(`
    SELECT step, percentile_disc(0.5) WITHIN GROUP (ORDER BY seconds) AS seconds
    FROM (SELECT CASE WHEN ${STEP_SQL.ice} THEN 'ice' WHEN ${STEP_SQL.client} THEN 'client' ELSE 'nothing' END AS step,
                 extract(epoch FROM o.disconnected_at - o.connected_at)::FLOAT8 AS seconds
          FROM ${CONNS}
          JOIN client_outcomes o ON o.connection_id = c.connection_id
          WHERE c.outcome = 'no_video_without_errors' AND o.connected_at IS NOT NULL AND o.disconnected_at IS NOT NULL)
    GROUP BY step`, [range.from, range.to]);
  return Object.fromEntries(rows.map((row) => [row.step, Number(row.seconds)]));
}

export async function getFreshness(): Promise<{ dataUntil: Date | null; latest?: Round; lastOk?: Round }> {   // The newest classified event (a future date from a wrong clock does not count), the latest pipeline round and the last one that finished ok. Called by frontend Freshness.tsx
  const [newest, rounds] = await Promise.all([
    query<{ at: Date | null }>("SELECT max(last_event_at) AS at FROM processed_sessions WHERE last_event_at <= now()"),
    query<Round>(`
      (SELECT finished_at, status, error FROM pipeline_rounds ORDER BY started_at DESC LIMIT 1)
      UNION ALL
      (SELECT finished_at, status, error FROM pipeline_rounds WHERE status = 'ok' ORDER BY started_at DESC LIMIT 1)`),
  ]);
  return { dataUntil: newest[0].at, latest: rounds[0], lastOk: rounds.find((round) => round.status === "ok") };
}

// ---------- Summary page (/summary) ----------

// Each connection with errors has one error type, so the types add up. The pipeline picks it (pipeline/rules.py ERROR_TYPES, the same names and order).
export const ERROR_TYPES = ["webrtc_state_failed", "ice_state_failed", "ws_error", "other_error"] as const;
export type ErrorType = (typeof ERROR_TYPES)[number];
// Its first error came after, or before, video was logged as started (media.first_decode). Neither is true without an error or without video. As SQL on alias c.
const AFTER_VIDEO = "c.first_error_at >= c.video_at";
const BEFORE_VIDEO = "c.first_error_at < c.video_at";

export type DayCount = { day: string; type: ErrorType | null; connections: number; after: number; noVideo: number };
export const NEAR_END_SECONDS = 5;   // "near the end" = in the last seconds before the final disconnect; an error logged after it does not count
export type Durations = {
  counts: { duration: Duration | null; type: ErrorType | null; connections: number }[];   // null duration = not known, null type = no error
  types: { type: ErrorType; median: number; nearEnd: number }[];                          // of the connections with a known duration: the middle one in seconds, and how many had the error near the end
};
type Group = { dim: GroupDim; name: string; total: number; errors: Record<ErrorType, number> };

export async function getDayCounts(range: Range): Promise<DayCount[]> {   // Per day (UTC) and error type (null = no error): connections, how many had their first error after video started, and how many never logged a video start. Called by frontend app/summary/page.tsx
  const rows = await query<Record<"day" | "connections" | "after" | "no_video", string> & { type: ErrorType | null }>(`
    SELECT (c.started_at AT TIME ZONE 'UTC')::DATE::STRING AS day, c.error_type AS type, count(*) AS connections,
           count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.video_at IS NULL) AS no_video
    FROM ${CONNS}
    GROUP BY 1, 2
    ORDER BY 1`, [range.from, range.to]);
  return rows.map(({ day, type, ...row }) => ({ day, type, connections: Number(row.connections), after: Number(row.after), noVideo: Number(row.no_video) }));
}

export async function getDurations(range: Range): Promise<Durations> {   // Connections per duration and error type, and each type's median and errors near the end. Called by frontend app/summary/page.tsx
  const params = [range.from, range.to];
  const [counts, types] = await Promise.all([
    query<{ duration: Duration | null; type: ErrorType | null; connections: string }>(`
      SELECT ${DURATION_SQL} AS duration, c.error_type AS type, count(*) AS connections
      FROM ${CONNS}
      GROUP BY 1, 2`, params),
    query<{ type: ErrorType; median: number; near_end: string }>(`
      SELECT c.error_type AS type, extract(epoch FROM percentile_disc(0.5) WITHIN GROUP (ORDER BY ${LASTED}))::FLOAT8 AS median,
             count(*) FILTER (WHERE c.disconnected_at - c.error_type_at BETWEEN '0 s'::INTERVAL AND '${NEAR_END_SECONDS} s'::INTERVAL) AS near_end
      FROM ${CONNS}
      WHERE c.error_type IS NOT NULL AND ${DURATION_SQL} IS NOT NULL
      GROUP BY 1`, params),
  ]);
  return {
    counts: counts.map((row) => ({ ...row, connections: Number(row.connections) })),
    types: types.map(({ type, median, near_end }) => ({ type, median, nearEnd: Number(near_end) })),
  };
}

export async function getGroups(range: Range): Promise<Group[]> {   // Per OS, device, browser and the three together: connections, and how many have each error type. Called by frontend AffectedDevices.tsx
  const perType = ERROR_TYPES.map((type) => `count(*) FILTER (WHERE c.error_type = '${type}')`).join(", ");
  const rows = await query<{ dim: GroupDim; name: string; total: string; errors: string[] }>(`
    WITH base AS (SELECT c.os_name, c.device_type, c.browser_name, c.error_type FROM ${CONNS})
    ${GROUP_DIMS.map((dim) => `SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS name, count(*) AS total, ARRAY[${perType}] AS errors FROM base c GROUP BY 2`).join("\n    UNION ALL\n    ")}`,
    [range.from, range.to]);
  return rows.map(({ dim, name, total, errors }) => ({ dim, name, total: Number(total), errors: Object.fromEntries(ERROR_TYPES.map((type, i) => [type, Number(errors[i])])) as Record<ErrorType, number> }));
}

export async function getTypeDetail(range: Range, type: ErrorType): Promise<{ after: number; noVideo: number; messages: { text: string; connections: string }[] }> {   // One error type's connections: how many had their first error after video started, how many have no video, and every error they logged. Called by frontend TypeDetail.tsx
  const params = [range.from, range.to, type];
  const [counts, messages] = await Promise.all([
    query<{ after: string; no_video: string }>(`SELECT count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.video_at IS NULL) AS no_video FROM ${CONNS} WHERE c.error_type = $3`, params),
    // The signature of a pipeline error is only its code, so its reason comes from the raw event.
    query<{ text: string; connections: string }>(`
      SELECT concat_ws(' · ', CASE WHEN strpos(e.signature, e.event) <> 1 THEN e.event END, e.signature, r.payload->>'reason') AS text,
             count(DISTINCT e.connection_id) AS connections
      FROM (SELECT c.connection_id FROM ${CONNS} WHERE c.error_type = $3) t
      JOIN client_events e ON e.connection_id = t.connection_id AND e.kind = 'error'
      LEFT JOIN ${EVENTS_TABLE} r ON r.session_id = e.session_id AND r.id = e.id AND e.event LIKE 'pipeline.%'
      GROUP BY 1
      ORDER BY 2 DESC, 1`, params),
  ]);
  return { after: Number(counts[0].after), noVideo: Number(counts[0].no_video), messages };
}

export async function getDataDays(): Promise<{ first: string | null; last: string | null }> {   // First and last day (UTC) any client connection started, for the date filter. Called by frontend page.tsx
  const rows = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS last
    FROM client_outcomes`);
  return rows[0];
}

// ---------- One connection ----------

export async function getConnection(connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's milestones and outcome. Called by frontend ConnectionView.tsx
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, started_at, video_at IS NOT NULL AS video, outcome, error_count::STRING AS error_count,
           extract(epoch FROM disconnected_at - connected_at)::FLOAT8 AS seconds, connected_at, ice_gathered_at, video_at, disconnected_at, client_logged_events, lifecycle_complete,
           reconnects::STRING AS reconnects, possible_rejoin_of::STRING AS possible_rejoin_of
    FROM client_outcomes
    WHERE connection_id = $1`, [connectionId]);
  return rows[0];
}

export async function getConnectionEvents(connectionId: string): Promise<ConnectionEventRow[]> {   // One connection's errors: each once per stage, with when it was first logged and how many times. Called by frontend ConnectionView.tsx
  return query<ConnectionEventRow>(`
    SELECT kind, event_family AS family, signature, stage, level, source, min(recorded_at) AS first_at, count(*)::STRING AS times
    FROM client_events
    WHERE connection_id = $1 AND kind = 'error'
    GROUP BY kind, event_family, signature, stage, level, source
    ORDER BY min(recorded_at)`, [connectionId]);
}

export const EVENT_PAGE_SIZE = 100;

// One connection's raw events (its session first, so the lookup stays within that session's rows).
const TIMELINE_WHERE = "e.session_id = $1 AND e.connection_id = $2::UUID AND e.recorded_at <= now()";

export async function getTimeline(sessionId: string, connectionId: string, page: number): Promise<EventRow[]> {   // One page of a connection's raw timeline, oldest first; message only when it says more than the event name. Called by frontend ConnectionView.tsx
  return query<EventRow>(`
    SELECT e.recorded_at, e.source::STRING AS source, e.level::STRING AS level,
           coalesce(e.payload->>'event', e.event_type::STRING) AS event,
           coalesce(e.payload->>'errorCode', e.payload->>'code') AS code,
           e.payload->>'errorText' AS error_text, e.payload->>'reason' AS reason, e.payload->>'state' AS state,
           nullif(e.message, coalesce(e.payload->>'event', e.event_type::STRING)) AS message,
           e.payload->>'phase' AS phase, e.payload->>'stage' AS stage
    FROM ${EVENTS_TABLE} e
    WHERE ${TIMELINE_WHERE}
    ORDER BY e.recorded_at, e.id
    LIMIT ${EVENT_PAGE_SIZE} OFFSET $3`, [sessionId, connectionId, page * EVENT_PAGE_SIZE]);
}

export async function countTimeline(sessionId: string, connectionId: string): Promise<string> {   // How many raw events the timeline has, for its pager. Called by frontend ConnectionView.tsx
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${EVENTS_TABLE} e WHERE ${TIMELINE_WHERE}`, [sessionId, connectionId]);
  return rows[0].n;
}
