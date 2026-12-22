// Every read-only SQL the dashboard runs, for frontend/ and backend/verify.ts. Numbers come from the pipeline's tables (database/setup.sql):
// client_connection_summary (one row per client connection) and client_events (its events). Only timelines and pipeline errors' reasons read the raw telemetry.
// A number's count and its list share one WHERE (cohortWhere).

import { readFileSync } from "node:fs";
import pg from "pg";

// The same ANALYTICS_DB_* settings as the pipeline (pipeline/config.py); also used by backend/verify.ts.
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

// A table name from a setting: database.schema.table, nothing else, as it goes into SQL text.
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/;

// The raw telemetry; same setting as the pipeline's ANALYTICS_EVENTS_TABLE.
export const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!TABLE_NAME.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");

async function query<Row extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<Row[]> {
  const result = await pool.query<Row>(sql, params);
  return result.rows;
}

export async function closePool(): Promise<void> {   // so a script can exit
  await pool.end();
}

// ---------- Types ----------

export type Range = { from: string | null; to: string | null; org: string | null };   // "YYYY-MM-DD" UTC days, both included, and an organization id; null = no limit
// The five outcomes (pipeline/classify.py decide_outcome), in page order; every connection has exactly one.
export const OUTCOMES = ["completed_without_errors", "video_with_errors", "video_incomplete_without_errors", "no_video_with_errors", "no_video_without_errors"] as const;
export type Outcome = (typeof OUTCOMES)[number];
// How far a no-video connection without errors got: ICE gathering complete, client events but no ICE gathering complete, no client events.
export const STEPS = ["ice", "client", "nothing"] as const;
export type Step = (typeof STEPS)[number];
// Error families (pipeline/rules.py FAMILIES).
export const FAMILIES = ["webrtc", "websocket", "media", "uncategorized"] as const;
// The three user-agent distributions (pipeline/useragent.py parses them once into client_connection_summary).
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
  | { kind: "outcome"; outcome: Outcome }
  | { kind: "step"; step: Step }                                            // no video, no errors, by how far it got
  | { kind: "errors"; video: boolean; family?: string; signature?: string }    // connections with errors, video or not, optionally of one family and one exact error
  | { kind: "type"; type: ErrorType; group?: { dim: GroupDim; name: string }; lasted?: Duration; message?: string }   // one error type of /summary, optionally only one device group, one duration or one logged error (MESSAGE_TEXT)
  | { kind: "when"; after: boolean }                                        // with errors and video: the first error came after video started, or before
  | { kind: "ending"; closed: boolean }                                     // with errors: socket closed at the end (SOCKET_CLOSED), or a problem during use
  | { kind: "agent"; dim: AgentDim; group: string; family?: string; signature?: string }   // one device type, OS or browser, or those of its connections with one error
  | StatsCohort    // /stats
  | SessionCohort; // /clients

type Overview = Record<"total" | "video" | "no_video" | Outcome | Step, string>;
export type FamilyRow = { video: boolean; family: string; connections: string; occurrences: string };
export type ErrorRow = { video: boolean; family: string; signature: string; connections: string };
export type AgentRow = { dim: AgentDim; grp: string; connections: string; with_errors: string };
export type AgentErrorRow = { dim: AgentDim; grp: string; event_family: string; signature: string; connections: string };
type ConnectionRow = { session_id: string; connection_id: string; started_at: Date; video: boolean; outcome: Outcome; error_count: string; seconds: number | null };
type ConnectionDetail = ConnectionRow & { connected_at: Date | null; ice_gathering_complete_at: Date | null; first_decode_at: Date | null; disconnected_at: Date | null; first_error_at: Date | null; reconnect_count: string };
export type ConnectionEventRow = { family: string; signature: string; stage: string | null; level: string; source: string; first_at: Date; times: string };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };
type Round = { finished_at: Date | null; status: string; error: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_DAYS = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;
// The range on client_connection_summary (alias prefix p): started in the days, and $3 = the session's organization (skipped when null).
const IN_RANGE = (p = "") =>
  `${IN_DAYS(p + "started_at")} AND ($3::UUID IS NULL OR ${p}session_id IN (SELECT session_id FROM sessions WHERE org_id = $3::UUID))`;
// The parameters $1–$3 of every range query.
const args = (range: Range) => [range.from, range.to, range.org];

// Every client connection that started in the range (alias c), read through the started_at index, which stores these columns.
const CONNS = `(
  SELECT connection_id, session_id, started_at, connected_at, first_decode_at, disconnected_at, outcome, has_errors, error_type, error_type_at, first_error_at,
         client_logged_events, ice_gathering_complete_at, device_type, os_name, browser_name
  FROM client_connection_summary
  WHERE ${IN_RANGE()}) c`;

// Their events (alias e).
const LINKED = `${CONNS} JOIN client_events e ON e.connection_id = c.connection_id`;

// STEPS as SQL on alias c.
const STEP_SQL: Record<Step, string> = {
  ice: "c.ice_gathering_complete_at IS NOT NULL",
  client: "c.ice_gathering_complete_at IS NULL AND c.client_logged_events",
  nothing: "c.ice_gathering_complete_at IS NULL AND NOT c.client_logged_events",
};

// Each user-agent distribution's column on alias c (pipeline/useragent.py fills it, never empty; versions are stored but not shown).
const GROUP_COLUMNS: Record<GroupDim, string> = { device: "coalesce(c.device_type, 'Unknown')", os: "c.os_name", browser: "c.browser_name", combo: "concat_ws(' · ', c.os_name, c.device_type, c.browser_name)" };

// A connection's duration as one of DURATIONS, or NULL when its start or end was not logged (alias c).
const LASTED = "(c.disconnected_at - c.connected_at)";
const DURATION_ENDS = ["10 s", "30 s", "1 min", "5 min", "30 min"];   // where each of DURATIONS ends; the last one has no end
const DURATION_SQL = `CASE WHEN ${LASTED} IS NULL OR ${LASTED} < '0 s'::INTERVAL THEN NULL
  ${DURATION_ENDS.map((end, i) => `WHEN ${LASTED} < '${end}'::INTERVAL THEN '${DURATIONS[i]}'`).join(" ")} ELSE '${DURATIONS.at(-1)}' END`;

// The connection (alias c) has an error, optionally of one family and one exact error.
function errorExists(family: string | undefined, signature: string | undefined, next: (value: unknown) => string): string {
  const parts = ["e.kind = 'error'"];
  if (family !== undefined) parts.push(`e.event_family = ${next(family)}`);
  if (signature !== undefined) parts.push(`e.signature = ${next(signature)}`);
  return `EXISTS (SELECT 1 FROM client_events e WHERE e.connection_id = c.connection_id AND ${parts.join(" AND ")})`;
}

// An error as the side panel lists it (alias e on client_events, r on the raw event): the event name when the signature does not start with
// it, the signature, and for a pipeline error (whose signature is only its code) the raw reason. The panel's count and its list use both.
const MESSAGE_EVENTS = `client_events e LEFT JOIN ${EVENTS_TABLE} r ON r.session_id = e.session_id AND r.id = e.id AND e.event LIKE 'pipeline.%'`;
const MESSAGE_TEXT = "concat_ws(' · ', CASE WHEN strpos(e.signature, e.event) <> 1 THEN e.event END, e.signature, r.payload->>'reason')";

// ---------- Cohorts: one condition per number, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($4…)
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 3}`;   // after the range's $1–$3
  switch (cohort.kind) {
    case "all":
      return { where: "true", params };
    case "video":
      return { where: cohort.video ? "c.first_decode_at IS NOT NULL" : "c.first_decode_at IS NULL", params };
    case "outcome":
      return { where: `c.outcome = ${next(cohort.outcome)}`, params };
    case "step":
      return { where: `c.outcome = 'no_video_without_errors' AND ${STEP_SQL[cohort.step]}`, params };
    case "errors": {
      const video = cohort.video ? "c.first_decode_at IS NOT NULL" : "c.first_decode_at IS NULL";
      return { where: `${video} AND ${errorExists(cohort.family, cohort.signature, next)}`, params };
    }
    case "type": {
      const parts = [`c.error_type = ${next(cohort.type)}`];
      if (cohort.group) parts.push(`${GROUP_COLUMNS[cohort.group.dim]} = ${next(cohort.group.name)}`);
      if (cohort.lasted) parts.push(`${DURATION_SQL} = ${next(cohort.lasted)}`);
      if (cohort.message !== undefined) parts.push(`EXISTS (SELECT 1 FROM ${MESSAGE_EVENTS} WHERE e.connection_id = c.connection_id AND e.kind = 'error' AND ${MESSAGE_TEXT} = ${next(cohort.message)})`);
      return { where: parts.join(" AND "), params };
    }
    case "when":
      return { where: cohort.after ? AFTER_VIDEO : BEFORE_VIDEO, params };
    case "ending":
      return { where: cohort.closed ? SOCKET_CLOSED : DURING_USE, params };
    case "agent": {
      const parts = [`${GROUP_COLUMNS[cohort.dim]} = ${next(cohort.group)}`];
      if (cohort.signature !== undefined) parts.push(errorExists(cohort.family, cohort.signature, next));
      return { where: parts.join(" AND "), params };
    }
    case "stats":
      return { where: statsWhere(cohort, next), params };
    case "session":
      return { where: sessionWhere(cohort, next), params };
  }
}

// The connections a list counts: started in the range, or (/clients) of the sessions started in the range.
const connsOf = (cohort: Cohort) => (cohort.kind === "session" ? SESSION_CONNS : CONNS);

export const PAGE_SIZE = 50;

export async function countCohort(range: Range, cohort: Cohort): Promise<string> {   // How many connections a list holds
  const { where, params } = cohortWhere(cohort);
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${connsOf(cohort)} WHERE ${where}`, [...args(range), ...params]);
  return rows[0].n;
}

export async function listCohort(range: Range, cohort: Cohort, page: number): Promise<ConnectionRow[]> {   // One page of a list, newest first
  const { where, params } = cohortWhere(cohort);
  const all = [...args(range), ...params];
  return query<ConnectionRow>(`
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.started_at, c.first_decode_at IS NOT NULL AS video, c.outcome, o.error_count::STRING AS error_count,
           extract(epoch FROM c.disconnected_at - c.connected_at)::FLOAT8 AS seconds
    FROM ${connsOf(cohort)}
    JOIN client_connection_summary o ON o.connection_id = c.connection_id   -- for error_count, not stored in the started_at index
    WHERE ${where}
    ORDER BY c.started_at DESC, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- The page ----------

export async function getOverview(range: Range): Promise<Overview> {   // Total, video or not, the five outcomes, and how far no-video connections without errors got
  const outcomes = OUTCOMES.map((name) => `count(*) FILTER (WHERE c.outcome = '${name}') AS ${name}`).join(", ");
  const steps = STEPS.map((step) => `count(*) FILTER (WHERE c.outcome = 'no_video_without_errors' AND ${STEP_SQL[step]}) AS ${step}`).join(", ");
  const rows = await query<Overview>(`
    SELECT count(*) AS total, count(c.first_decode_at) AS video, count(*) - count(c.first_decode_at) AS no_video, ${outcomes}, ${steps}
    FROM ${CONNS}`, args(range));
  return rows[0];
}

export async function getFamilies(range: Range): Promise<FamilyRow[]> {   // Connections with errors per family, video or not (a connection can be in several families)
  return query<FamilyRow>(`
    SELECT c.first_decode_at IS NOT NULL AS video, e.event_family AS family, count(DISTINCT e.connection_id) AS connections, count(*) AS occurrences
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2
    ORDER BY 3 DESC`, args(range));
}

export async function getErrors(range: Range): Promise<ErrorRow[]> {   // Connections per exact error (event · state · code · message, as logged) within each family, video or not
  return query<ErrorRow>(`
    SELECT c.first_decode_at IS NOT NULL AS video, e.event_family AS family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2, 3
    ORDER BY 4 DESC`, args(range));
}

export async function getAgents(range: Range): Promise<AgentRow[]> {   // Per device type, OS and browser: connections and how many had errors
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, count(*) AS connections, count(*) FILTER (WHERE c.has_errors) AS with_errors
    FROM ${CONNS}
    GROUP BY 2`);
  return query<AgentRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, grp`, args(range));
}

export async function getAgentErrors(range: Range): Promise<AgentErrorRow[]> {   // Per device type, OS and browser: connections per exact error, most first
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, e.event_family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 2, 3, 4`);
  return query<AgentErrorRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, event_family, signature`, args(range));
}

export async function getStepSeconds(range: Range): Promise<Partial<Record<Step, number>>> {   // Median time from connect to final disconnect for each no-video, no-error step
  const rows = await query<{ step: Step; seconds: number }>(`
    SELECT step, percentile_disc(0.5) WITHIN GROUP (ORDER BY seconds) AS seconds
    FROM (SELECT CASE WHEN ${STEP_SQL.ice} THEN 'ice' WHEN ${STEP_SQL.client} THEN 'client' ELSE 'nothing' END AS step,
                 extract(epoch FROM c.disconnected_at - c.connected_at)::FLOAT8 AS seconds
          FROM ${CONNS}
          WHERE c.outcome = 'no_video_without_errors' AND c.connected_at IS NOT NULL AND c.disconnected_at IS NOT NULL)
    GROUP BY step`, args(range));
  return Object.fromEntries(rows.map((row) => [row.step, Number(row.seconds)]));
}

export async function getFreshness(): Promise<{ dataUntil: Date | null; latest?: Round; lastOk?: Round }> {   // The newest processed event (a future date from a wrong clock does not count), the latest pipeline round and the last one that finished ok
  const [newest, rounds] = await Promise.all([
    query<{ at: Date | null }>("SELECT max(last_event_at) AS at FROM processed_sessions WHERE processed_at IS NOT NULL AND last_event_at <= now()"),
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
const AFTER_VIDEO = "c.first_error_at >= c.first_decode_at";
const BEFORE_VIDEO = "c.first_error_at < c.first_decode_at";

export type DayCount = { day: string; type: ErrorType | null; connections: number; after: number; noVideo: number; closed: number };   // closed: socket closed at the end
export const NEAR_END_SECONDS = 5;   // "near the end" = in the last seconds before the final disconnect; an error logged after it does not count
// Connections with errors, in two groups. "Socket closed at the end": video started, its error type is ws_error, and the first error
// came no earlier than NEAR_END_SECONDS before the final disconnect. "Problem during use": every other connection with errors.
const SOCKET_CLOSED = `(c.first_decode_at IS NOT NULL AND c.error_type = 'ws_error' AND c.first_error_at >= c.disconnected_at - INTERVAL '${NEAR_END_SECONDS} seconds')`;
const DURING_USE = `(c.has_errors AND NOT coalesce(${SOCKET_CLOSED}, false))`;
export type Durations = {
  counts: { duration: Duration | null; type: ErrorType | null; connections: number }[];   // null duration = not known, null type = no error
  types: { type: ErrorType; median: number; nearEnd: number }[];                          // of the connections with a known duration: the middle one in seconds, and how many had the error near the end
};
type Group = { dim: GroupDim; name: string; total: number; errors: Record<ErrorType, number> };

export async function getDayCounts(range: Range): Promise<DayCount[]> {   // Per day (UTC) and error type (null = no error): connections, how many had their first error after video started, and how many never logged a video start
  const rows = await query<Record<"day" | "connections" | "after" | "no_video" | "closed", string> & { type: ErrorType | null }>(`
    SELECT (c.started_at AT TIME ZONE 'UTC')::DATE::STRING AS day, c.error_type AS type, count(*) AS connections,
           count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.first_decode_at IS NULL) AS no_video,
           count(*) FILTER (WHERE ${SOCKET_CLOSED}) AS closed
    FROM ${CONNS}
    GROUP BY 1, 2
    ORDER BY 1`, args(range));
  return rows.map(({ day, type, ...row }) => ({ day, type, connections: Number(row.connections), after: Number(row.after), noVideo: Number(row.no_video), closed: Number(row.closed) }));
}

export async function getDurations(range: Range): Promise<Durations> {   // Connections per duration and error type, and each type's median and errors near the end
  const params = args(range);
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

export async function getGroups(range: Range): Promise<Group[]> {   // Per OS, device, browser and the three together: connections, and how many have each error type
  const perType = ERROR_TYPES.map((type) => `count(*) FILTER (WHERE c.error_type = '${type}')`).join(", ");
  const rows = await query<{ dim: GroupDim; name: string; total: string; errors: string[] }>(`
    WITH base AS (SELECT c.os_name, c.device_type, c.browser_name, c.error_type FROM ${CONNS})
    ${GROUP_DIMS.map((dim) => `SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS name, count(*) AS total, ARRAY[${perType}] AS errors FROM base c GROUP BY 2`).join("\n    UNION ALL\n    ")}`,
    args(range));
  return rows.map(({ dim, name, total, errors }) => ({ dim, name, total: Number(total), errors: Object.fromEntries(ERROR_TYPES.map((type, i) => [type, Number(errors[i])])) as Record<ErrorType, number> }));
}

export async function getTypeDetail(range: Range, type: ErrorType): Promise<{ after: number; noVideo: number; messages: { text: string; connections: string }[] }> {   // One error type's connections: how many had their first error after video started, how many have no video, and every error they logged
  const params = [...args(range), type];
  const [counts, messages] = await Promise.all([
    query<{ after: string; no_video: string }>(`SELECT count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.first_decode_at IS NULL) AS no_video FROM ${CONNS} WHERE c.error_type = $4`, params),
    query<{ text: string; connections: string }>(`
      SELECT ${MESSAGE_TEXT} AS text, count(DISTINCT e.connection_id) AS connections
      FROM (SELECT c.connection_id FROM ${CONNS} WHERE c.error_type = $4) t
      JOIN ${MESSAGE_EVENTS} ON e.connection_id = t.connection_id
      WHERE e.kind = 'error'
      GROUP BY 1
      ORDER BY 2 DESC, 1`, params),
  ]);
  return { after: Number(counts[0].after), noVideo: Number(counts[0].no_video), messages };
}

// Connections per device type (Unknown included). Grain: connection; denominator: every connection that started in the range.
export async function getDeviceCounts(range: Range): Promise<{ device: string; connections: number }[]> {
  const rows = await query<{ device: string; connections: string }>(`SELECT ${GROUP_COLUMNS.device} AS device, count(*) AS connections FROM ${CONNS} GROUP BY 1 ORDER BY 2 DESC, 1`, args(range));
  return rows.map(({ device, connections }) => ({ device, connections: Number(connections) }));
}

export async function getDataDays(): Promise<{ first: string | null; last: string | null }> {   // First and last day (UTC) any client connection started, for the date filter
  const rows = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS last
    FROM client_connection_summary`);
  return rows[0];
}

// ---------- One connection ----------

export async function getConnection(connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's milestones and outcome
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, started_at, first_decode_at IS NOT NULL AS video, outcome, error_count::STRING AS error_count,
           extract(epoch FROM disconnected_at - connected_at)::FLOAT8 AS seconds, connected_at, ice_gathering_complete_at, first_decode_at, disconnected_at,
           first_error_at, reconnect_count::STRING AS reconnect_count
    FROM client_connection_summary
    WHERE connection_id = $1`, [connectionId]);
  return rows[0];
}

export async function getConnectionEvents(connectionId: string): Promise<ConnectionEventRow[]> {   // One connection's errors: each once per stage, with when it was first logged and how many times
  return query<ConnectionEventRow>(`
    SELECT event_family AS family, signature, stage, level, source, min(recorded_at) AS first_at, count(*)::STRING AS times
    FROM client_events
    WHERE connection_id = $1 AND kind = 'error'
    GROUP BY event_family, signature, stage, level, source
    ORDER BY min(recorded_at)`, [connectionId]);
}

export const EVENT_PAGE_SIZE = 100;

// One connection's raw events (its session first, so the lookup stays within that session's rows).
const TIMELINE_WHERE = "e.session_id = $1 AND e.connection_id = $2::UUID AND e.recorded_at <= now()";

export async function getTimeline(sessionId: string, connectionId: string, page: number): Promise<EventRow[]> {   // One page of a connection's raw timeline, oldest first; message only when it says more than the event name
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

// The timeline page holding the first event at or after this time (the connection's first error): events before it, by page size.
export async function timelinePageAt(sessionId: string, connectionId: string, at: Date): Promise<number> {
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${EVENTS_TABLE} e WHERE ${TIMELINE_WHERE} AND e.recorded_at < $3`, [sessionId, connectionId, at]);
  return Math.floor(Number(rows[0].n) / EVENT_PAGE_SIZE);
}

// One connection's median per metric (connection_stats); none = no readings.
export async function getConnectionStats(connectionId: string): Promise<{ metric: Metric; median: number; readings: number }[]> {
  const rows = await query<{ metric: Metric; median: number; readings: string }>(`SELECT metric, median, readings FROM connection_stats WHERE connection_id = $1`, [connectionId]);
  return rows.map((row) => ({ ...row, readings: Number(row.readings) }));
}

export async function countTimeline(sessionId: string, connectionId: string): Promise<string> {   // How many raw events the timeline has, for its pager
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${EVENTS_TABLE} e WHERE ${TIMELINE_WHERE}`, [sessionId, connectionId]);
  return rows[0].n;
}

// ---------- Stats (/stats; docs/DESIGN.md) ----------
// connection_stats (pipeline/classify.py summarize_stats): one row per client connection and metric with at least one reading, holding
// how many readings, their median and the first and last reading's time. Values as reported: units of latency, jitter and bitrate are not confirmed.
// "Typical" everywhere = the median of the connections' own medians, so each connection counts once whatever its number of readings.

export const METRICS = ["fps", "latency", "jitter", "bitrate"] as const;
export type Metric = (typeof METRICS)[number];
export const DAY_MIN = 30;     // a start day is plotted, and counts toward the steady run, from this many connections measuring the metric (tentative, for KC)
export const GROUP_MIN = 50;   // an OS · browser gets a row of its own from this many connections measuring the metric; the rest is "Other" (tentative, for KC)

// FPS ranges of the connections' own median fps: [from, to), a description, not good or bad (the target fps is not confirmed).
export const FPS_BANDS = [[null, 30], [30, 45], [45, 55], [55, null]] as const;

// A list of /stats: connections started in the range (alias c); has = with any stats row, with none, or with that metric;
// short = measured under 30 s; small = its OS · browser group (within the device, when set) has under GROUP_MIN connections
// measuring the metric in the range ("Other"); band = an FPS_BANDS index; day / week = UTC start day / start week; plus device, OS, browser.
export type StatsCohort = { kind: "stats"; has?: "stats" | "none" | Metric; short?: boolean; small?: boolean; band?: number; day?: string; week?: string; device?: string; os?: string; browser?: string };

function statsWhere(cohort: StatsCohort, next: (value: unknown) => string): string {   // A stats list as SQL on alias c
  const parts: string[] = [];
  const row = (condition: string) => `EXISTS (SELECT 1 FROM connection_stats s WHERE s.connection_id = c.connection_id AND ${condition})`;
  if (cohort.has === "stats") parts.push(row("true"));
  else if (cohort.has === "none") parts.push(`NOT ${row("true")}`);
  else if (cohort.has) {
    const metric = next(cohort.has);
    const [low, high] = cohort.band === undefined ? [null, null] : FPS_BANDS[cohort.band];
    const band = (low === null ? "" : ` AND s.median >= ${next(low)}`) + (high === null ? "" : ` AND s.median < ${next(high)}`);
    parts.push(row(`s.metric = ${metric}${cohort.short ? " AND s.last_ts - s.first_ts < '30 s'::INTERVAL" : ""}${band}`));
    if (cohort.small) {
      const device = cohort.device ? `AND g.device_type = ${next(cohort.device)}` : "";
      parts.push(`EXISTS (SELECT 1 FROM (
          SELECT g.os_name, g.browser_name FROM client_connection_summary g JOIN connection_stats gs ON gs.connection_id = g.connection_id AND gs.metric = ${metric}
          WHERE ${IN_RANGE("g.")} ${device} GROUP BY 1, 2 HAVING count(*) < ${GROUP_MIN}) few
        WHERE few.os_name IS NOT DISTINCT FROM c.os_name AND few.browser_name IS NOT DISTINCT FROM c.browser_name)`);
    }
  }
  if (cohort.day) parts.push(`${START_DAY} = ${next(cohort.day)}::DATE`);
  if (cohort.week) parts.push(`${START_WEEK} = ${next(cohort.week)}::DATE`);
  if (cohort.device) parts.push(`c.device_type = ${next(cohort.device)}`);
  if (cohort.os) parts.push(`c.os_name = ${next(cohort.os)}`);
  if (cohort.browser) parts.push(`c.browser_name = ${next(cohort.browser)}`);
  return parts.length ? parts.join(" AND ") : "true";
}

// Grain of the queries below: one row of connection_stats per connection and metric, joined to its connection on the primary key (no fan-out);
// n = connections measuring that metric, typical = the median of their medians.
const TYPICAL = "count(*) AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY s.median) AS typical";
// fps connections per FPS_BANDS range of their median (zeros for the other metrics).
const BANDS = `ARRAY[${FPS_BANDS.map(([low, high]) => `count(*) FILTER (WHERE s.metric = 'fps'${low === null ? "" : ` AND s.median >= ${low}`}${high === null ? "" : ` AND s.median < ${high}`})`).join(", ")}] AS bands`;
// Connections whose readings of the metric span under 30 s (first to last): kept, but shown.
const SHORT = "count(*) FILTER (WHERE s.last_ts - s.first_ts < '30 s'::INTERVAL) AS short";
const MEASURED = `${CONNS} JOIN connection_stats s ON s.connection_id = c.connection_id`;
const START_DAY = "(c.started_at AT TIME ZONE 'UTC')::DATE";
// The Monday of the UTC week the connection started in (ISO week).
const START_WEEK = "(date_trunc('week', c.started_at AT TIME ZONE 'UTC'))::DATE";

// reference = typical without the partial start days (the whole-period line); bands = fps connections per FPS_BANDS range.
type Typical = { metric: Metric; n: number; typical: number; short: number; reference: number | null; bands: number[] };
const typical = (row: Record<string, unknown>): Typical => ({
  metric: row.metric as Metric, n: Number(row.n), typical: Number(row.typical), short: Number(row.short ?? 0),
  reference: row.reference === null || row.reference === undefined ? null : Number(row.reference), bands: ((row.bands as string[]) ?? []).map(Number),
});

const TABLE_MISSING = ["3D000", "42P01"];   // the database or table is not made yet (just after setup)

// The default range of /stats: the latest unbroken run of UTC start days on which every metric has DAY_MIN+ connections measuring it.
// Grain: start day, over all data. Null when no day qualifies.
export async function getSteadyRange(org: string | null = null): Promise<Range | null> {   // org: the run of that organization's data
  try {
    const rows = await query<{ day: string }>(`
      SELECT day::STRING AS day FROM (
        SELECT ${START_DAY} AS day, s.metric, count(*) AS n FROM ${MEASURED} GROUP BY 1, 2
      ) GROUP BY day HAVING count(*) FILTER (WHERE n >= ${DAY_MIN}) = ${METRICS.length} ORDER BY day DESC`, [null, null, org]);
    if (!rows.length) return null;
    let from = rows[0].day;
    for (const { day } of rows.slice(1)) {
      if (Date.parse(from) - Date.parse(day) !== 86_400_000) break;
      from = day;
    }
    return { from, to: rows[0].day, org };
  } catch (error) {
    if (TABLE_MISSING.includes((error as { code?: string }).code ?? "")) return null;
    throw error;
  }
}

// Grain: connection; denominator: every connection that started in the range.
type Coverage = { total: number; withStats: number };
async function getCoverage(range: Range): Promise<Coverage> {
  const [row] = await query<Record<string, string>>(`
    SELECT count(*) AS total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM connection_stats s WHERE s.connection_id = c.connection_id)) AS with_stats
    FROM ${CONNS}`, args(range));
  return { total: Number(row.total), withStats: Number(row.with_stats) };
}

// Per metric over the range, and per metric and UTC start day. partial = start days that are not whole (first and last day of the data, today).
async function getPeriod(range: Range, partial: string[]): Promise<Typical[]> {
  const reference = `percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN ${START_DAY} <> ALL($4::DATE[]) THEN s.median END) AS reference`;
  return (await query<Record<string, unknown>>(`SELECT s.metric, ${TYPICAL}, ${SHORT}, ${reference}, ${BANDS} FROM ${MEASURED} GROUP BY 1`, [...args(range), partial])).map(typical);
}

type StatsDay = Typical & { day: string };
async function getStatsDays(range: Range): Promise<StatsDay[]> {
  const rows = await query<Record<string, unknown>>(`SELECT s.metric, ${START_DAY}::STRING AS day, ${TYPICAL} FROM ${MEASURED} GROUP BY 1, 2 ORDER BY 2`, args(range));
  return rows.map((row) => ({ ...typical(row), day: String(row.day) }));
}

// Per metric and UTC start week (the week's Monday); used by the /stats Weekly view.
type StatsWeek = Typical & { week: string };
async function getStatsWeeks(range: Range): Promise<StatsWeek[]> {
  const rows = await query<Record<string, unknown>>(`SELECT s.metric, ${START_WEEK}::STRING AS week, ${TYPICAL} FROM ${MEASURED} GROUP BY 1, 2 ORDER BY 2`, args(range));
  return rows.map((row) => ({ ...typical(row), week: String(row.week) }));
}

// Per metric, device (null = all devices), OS and browser (null = unknown): the /stats heatmap.
export type Environment = Typical & { device: string | null; os: string | null; browser: string | null };
async function getEnvironments(range: Range): Promise<Environment[]> {
  const selects = ["NULL::STRING", "c.device_type"].map((device) =>
    `SELECT s.metric, ${device} AS device, c.os_name AS os, c.browser_name AS browser, ${TYPICAL} FROM ${MEASURED} GROUP BY 1, 2, 3, 4`);
  const rows = await query<Record<string, unknown>>(selects.join("\n    UNION ALL\n    "), args(range));
  return rows.map((row) => ({ ...typical(row), device: row.device as string | null, os: row.os as string | null, browser: row.browser as string | null }));
}

export type Stats = { coverage: Coverage; period: Typical[]; days: StatsDay[]; weeks: StatsWeek[]; environments: Environment[] };

export async function getStats(range: Range, partial: string[]): Promise<Stats | null> {   // Every /stats number, or null when the table was not built
  try {
    const [coverage, period, days, weeks, environments] = await Promise.all([getCoverage(range), getPeriod(range, partial), getStatsDays(range), getStatsWeeks(range), getEnvironments(range)]);
    return { coverage, period, days, weeks, environments };
  } catch (error) {
    if (TABLE_MISSING.includes((error as { code?: string }).code ?? "")) return null;
    throw error;
  }
}

// ---------- /clients: organizations ----------

// sessions.host_end_reason (pipeline/rules.py END_REASONS, then manual and unknown).
export const END_REASONS = ["device_deleted", "not_in_use", "ended_by_user", "manual", "unknown"] as const;
export type EndReason = (typeof END_REASONS)[number];
export type Organization = { id: string; name: string; internal: boolean; deleted: boolean };

// Sessions started in the range (alias x, by the host session's start) of the organization $3 (all when null).
// A session without a host row has no start and is not on /clients.
const SESSIONS_IN_RANGE = `x.started_at IS NOT NULL AND ${IN_DAYS("x.started_at")} AND ($3::UUID IS NULL OR x.org_id = $3::UUID)`;
// Every connection of those sessions (alias c), whenever it started.
const SESSION_CONNS = `client_connection_summary c JOIN sessions x ON x.session_id = c.session_id AND ${SESSIONS_IN_RANGE}`;
// Recorded connection time of one connection; only connections with a connect and a later disconnect have one.
const TIMED = "c.disconnected_at > c.connected_at";
const CONNECTED = "extract(epoch FROM c.disconnected_at - c.connected_at)";
const INTERNAL = "EXISTS (SELECT 1 FROM organizations o WHERE o.org_id = x.org_id AND o.internal)";
const LOW_FPS = FPS_BANDS[0][1];   // "under 30 fps": the first fps band of /stats
export const AUTH_TYPES = ["regular", "external", "external_session", "share", "unknown"] as const;
export type AuthType = (typeof AUTH_TYPES)[number];
// Session filters (URL values): with errors, with connections, with connections but no errors, without connections.
export const SESSION_HEALTH = ["affected", "observed", "without_errors", "no_connections"] as const;
type SessionHealth = (typeof SESSION_HEALTH)[number];
const AUTH_TYPE = "coalesce(c.auth_type, 'unknown')";

// A /clients list: connections of the sessions in the range; none = without an organization, external = not of an internal one.
export const LONG_SESSION_HOURS = 24;   // "sessions over 24 h": ended, with host runtime over this
// Connection error filters of /clients: any, one of the two groups of SOCKET_CLOSED, or one error type.
export const SESSION_ERRORS = ["any", "during", "closed", ...ERROR_TYPES] as const;
type SessionErrors = (typeof SESSION_ERRORS)[number];
export type SessionCohort = { kind: "session"; none?: boolean; external?: boolean; day?: string; end?: EndReason; open?: boolean; long?: boolean; errors?: SessionErrors; fps?: boolean; device?: string; auth?: AuthType; metric?: Metric; health?: SessionHealth; sessionId?: string };

function hostSessionWhere(cohort: SessionCohort, next: (value: unknown) => string): string {
  const parts = ["true"];
  if (cohort.none) parts.push("x.org_id IS NULL");
  if (cohort.external) parts.push(`NOT ${INTERNAL}`);
  if (cohort.day) parts.push(`(x.started_at AT TIME ZONE 'UTC')::DATE = ${next(cohort.day)}::DATE`);
  if (cohort.long) parts.push(`x.ended_at - x.started_at > INTERVAL '${LONG_SESSION_HOURS} hours'`);
  if (cohort.end) parts.push(`x.host_end_reason = ${next(cohort.end)}`);
  if (cohort.open !== undefined) parts.push(cohort.open ? "x.ended_at IS NULL" : "x.ended_at IS NOT NULL");
  const withConnections = "EXISTS (SELECT 1 FROM client_connection_summary hc WHERE hc.session_id = x.session_id)";
  const withErrors = "EXISTS (SELECT 1 FROM client_connection_summary hc WHERE hc.session_id = x.session_id AND hc.has_errors)";
  if (cohort.health === "affected") parts.push(withErrors);
  if (cohort.health === "observed" || cohort.health === "without_errors") parts.push(withConnections);
  if (cohort.health === "without_errors") parts.push(`NOT ${withErrors}`);
  if (cohort.health === "no_connections") parts.push(`NOT ${withConnections}`);
  if (cohort.sessionId) parts.push(`x.session_id = ${next(cohort.sessionId)}::UUID`);
  return parts.join(" AND ");
}

function sessionWhere(cohort: SessionCohort, next: (value: unknown) => string): string {
  const parts = [hostSessionWhere(cohort, next)];
  if (cohort.errors === "any") parts.push("c.has_errors");
  else if (cohort.errors === "during") parts.push(DURING_USE);
  else if (cohort.errors === "closed") parts.push(SOCKET_CLOSED);
  else if (cohort.errors) parts.push(`c.error_type = ${next(cohort.errors)}`);
  if (cohort.fps) parts.push(`EXISTS (SELECT 1 FROM connection_stats s WHERE s.connection_id = c.connection_id AND s.metric = 'fps' AND s.median < ${LOW_FPS})`);
  if (cohort.device) parts.push(`${GROUP_COLUMNS.device} = ${next(cohort.device)}`);
  if (cohort.auth) parts.push(`${AUTH_TYPE} = ${next(cohort.auth)}`);
  if (cohort.metric) parts.push(`EXISTS (SELECT 1 FROM connection_stats s WHERE s.connection_id = c.connection_id AND s.metric = ${next(cohort.metric)})`);
  return parts.join(" AND ");
}

export async function getOrganizations(): Promise<Organization[]> {   // Every organization, for the filter and the /clients names
  return query<Organization>("SELECT org_id::STRING AS id, name, internal, deleted FROM organizations ORDER BY name");
}

// Grain: organization (null = none). Sessions: denominator = sessions started in the range; hours and median = ended ones only.
// Connections: every connection of those sessions, per device, error type and auth type.
export type ClientSessions = { org: string | null; sessions: number; open: number; observed: number; affected: number; hours: number | null; median: number | null; ends: number[]; long: number; long_hours: number | null };
// seconds: recorded connection time, first connect to last disconnect, of the `timed` connections that have both.
export type ClientConnections = { org: string | null; device: string; type: ErrorType | null; auth: AuthType; connections: number; errors: number; closed: number; seconds: number; timed: number };   // closed: socket closed at the end
export async function getClients(range: Range): Promise<{ sessions: ClientSessions[]; connections: ClientConnections[]; noStart: number }> {
  const length = "extract(epoch FROM x.ended_at - x.started_at)";
  const ends = END_REASONS.map((reason) => `count(*) FILTER (WHERE x.ended_at IS NOT NULL AND x.host_end_reason = '${reason}')`).join(", ");
  const [sessions, connections, [noStart]] = await Promise.all([
    query<{ org: string | null; sessions: string; open: string; observed: string; affected: string; hours: number | null; median: number | null; ends: string[]; long: string; long_hours: number | null }>(`
      SELECT x.org_id::STRING AS org, count(*) AS sessions, count(*) FILTER (WHERE x.ended_at IS NULL) AS open,
             count(h.session_id) AS observed, count(*) FILTER (WHERE h.with_errors) AS affected,
             sum(${length})::FLOAT8 / 3600 AS hours, percentile_cont(0.5) WITHIN GROUP (ORDER BY ${length})::FLOAT8 AS median, ARRAY[${ends}] AS ends,
             count(*) FILTER (WHERE ${length} > ${LONG_SESSION_HOURS * 3600}) AS long, sum(${length}) FILTER (WHERE ${length} > ${LONG_SESSION_HOURS * 3600})::FLOAT8 / 3600 AS long_hours
      FROM sessions x LEFT JOIN (SELECT session_id, bool_or(has_errors) AS with_errors FROM client_connection_summary GROUP BY session_id) h
        ON h.session_id = x.session_id WHERE ${SESSIONS_IN_RANGE} GROUP BY 1`, args(range)),
    query<{ org: string | null; device: string; type: ErrorType | null; auth: AuthType; connections: string; errors: string; closed: string; seconds: number; timed: string }>(`
      SELECT x.org_id::STRING AS org, ${GROUP_COLUMNS.device} AS device, c.error_type AS type, ${AUTH_TYPE} AS auth,
             count(*) AS connections, count(*) FILTER (WHERE c.has_errors) AS errors, count(*) FILTER (WHERE ${SOCKET_CLOSED}) AS closed,
             coalesce(sum(${CONNECTED}) FILTER (WHERE ${TIMED}), 0)::FLOAT8 AS seconds, count(*) FILTER (WHERE ${TIMED}) AS timed
      FROM ${SESSION_CONNS} GROUP BY 1, 2, 3, 4`, args(range)),
    query<{ n: string }>("SELECT count(*) AS n FROM sessions WHERE started_at IS NULL"),
  ]);
  return {
    sessions: sessions.map((row) => ({ ...row, sessions: Number(row.sessions), open: Number(row.open), observed: Number(row.observed), affected: Number(row.affected), ends: row.ends.map(Number), long: Number(row.long) })),
    connections: connections.map((row) => ({ ...row, connections: Number(row.connections), errors: Number(row.errors), closed: Number(row.closed), timed: Number(row.timed) })),
    noStart: Number(noStart.n),
  };
}

export type ClientPerformance = { org: string | null; metric: Metric; n: number; typical: number; low_fps: number };
export async function getClientPerformance(range: Range): Promise<ClientPerformance[]> {
  const rows = await query<{ org: string | null; metric: Metric; n: string; typical: number; low_fps: string }>(`
    SELECT x.org_id::STRING AS org, s.metric, ${TYPICAL}, count(*) FILTER (WHERE s.metric = 'fps' AND s.median < ${LOW_FPS}) AS low_fps
    FROM ${SESSION_CONNS} JOIN connection_stats s ON s.connection_id = c.connection_id GROUP BY 1, 2`, args(range));
  return rows.map((row) => ({ ...row, n: Number(row.n), typical: Number(row.typical), low_fps: Number(row.low_fps) }));
}

export async function getSessionDataDays(): Promise<{ first: string | null; last: string | null }> {
  const [row] = await query<{ first: string | null; last: string | null }>(`
    SELECT (min(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS first, (max(started_at) AT TIME ZONE 'UTC')::DATE::STRING AS last FROM sessions`);
  return row;
}

export async function countHostSessions(range: Range, cohort: SessionCohort): Promise<string> {
  const params: unknown[] = args(range);
  const where = hostSessionWhere(cohort, (value) => { params.push(value); return `$${params.length}`; });
  const [row] = await query<{ n: string }>(`SELECT count(*) AS n FROM sessions x WHERE ${SESSIONS_IN_RANGE} AND ${where}`, params);
  return row.n;
}

export async function listHostSessions(range: Range, cohort: SessionCohort, page: number) {
  const params: unknown[] = args(range);
  const where = hostSessionWhere(cohort, (value) => { params.push(value); return `$${params.length}`; });
  return query<{ session_id: string; started_at: Date; ended_at: Date | null; seconds: number | null; host_end_reason: EndReason; connections: string }>(`
    SELECT x.session_id::STRING AS session_id, x.started_at, x.ended_at,
           extract(epoch FROM x.ended_at - x.started_at)::FLOAT8 AS seconds, x.host_end_reason,
           (SELECT count(*) FROM client_connection_summary c WHERE c.session_id = x.session_id) AS connections
    FROM sessions x WHERE ${SESSIONS_IN_RANGE} AND ${where}
    ORDER BY x.started_at DESC, x.session_id LIMIT ${PAGE_SIZE} OFFSET $${params.length + 1}`, [...params, page * PAGE_SIZE]);
}

// Grain: UTC start day of the sessions in the range; internal organizations left out unless shown.
export async function getSessionDays(range: Range, internal: boolean): Promise<{ day: string; sessions: number }[]> {
  const rows = await query<{ day: string; sessions: string }>(`
    SELECT (x.started_at AT TIME ZONE 'UTC')::DATE::STRING AS day, count(*) AS sessions
    FROM sessions x WHERE ${SESSIONS_IN_RANGE} AND ($4 OR NOT ${INTERNAL}) GROUP BY 1 ORDER BY 1`, [...args(range), internal]);
  return rows.map(({ day, sessions }) => ({ day, sessions: Number(sessions) }));
}
