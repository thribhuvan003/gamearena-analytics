// queries.ts: every read-only SQL the dashboard runs. Numbers come from the pipeline's tables (database/setup.sql): client_connection_summary
// (one row per client connection) and client_events (its classified events). Only a connection's timeline and the pipeline errors' reasons read the raw telemetry.
// Used by frontend/ and backend/verify.ts. A number's count and its list share one WHERE (cohortWhere).

import { readFileSync } from "node:fs";
import pg from "pg";
import { FPS_RANGES, LOW_RUN, LOW_SHARE, MIN_READINGS, WORST, type FpsRange } from "./stats_limits.ts";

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

export const POOL_SIZE = 5;   // backend/verify.ts runs at most this many queries at once: a query waiting for a free connection gives up after connectionTimeoutMillis
const pool = new pg.Pool({
  ...CONNECTION,
  database: DERIVED_DATABASE,
  max: POOL_SIZE,
  connectionTimeoutMillis: 5000,
  statement_timeout: 60000,
});

// The raw telemetry, read only for timelines and pipeline errors' reasons; same setting as the pipeline's ANALYTICS_EVENTS_TABLE.
export const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");

async function query<Row extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<Row[]> {   // Runs one SELECT and returns its rows
  const result = await pool.query<Row>(sql, params);
  return result.rows;
}

export async function closePool(): Promise<void> {   // Closes the pool so a script can exit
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
  | { kind: "outcome"; outcome: Outcome }                                   // one of the five outcomes
  | { kind: "step"; step: Step }                                            // no video, no errors, by how far it got
  | { kind: "errors"; video: boolean; family?: string; signature?: string }    // connections with errors, video or not, optionally of one family and one exact error
  | { kind: "type"; type: ErrorType; group?: { dim: GroupDim; name: string }; lasted?: Duration }   // one error type of /summary, optionally only one device group or one duration
  | { kind: "when"; after: boolean }                                        // with errors and video: the first error came after video started, or before
  | { kind: "agent"; dim: AgentDim; group: string; family?: string; signature?: string }   // one device type, OS or browser, or those of its connections with one error
  | { kind: "stats"; fact: StatsFact; day?: string; device?: string; os?: string; browser?: string };   // /stats: one number of the stats preview, optionally on one day (UTC) and in one device type, OS and browser

export type Overview = Record<"total" | "video" | "no_video" | Outcome | Step, string>;
export type FamilyRow = { video: boolean; family: string; connections: string; occurrences: string };
export type ErrorRow = { video: boolean; family: string; signature: string; connections: string };
export type AgentRow = { dim: AgentDim; grp: string; connections: string; with_errors: string };
export type AgentErrorRow = { dim: AgentDim; grp: string; event_family: string; signature: string; connections: string };
type ConnectionRow = { session_id: string; connection_id: string; started_at: Date; video: boolean; outcome: Outcome; error_count: string; seconds: number | null };
type ConnectionDetail = ConnectionRow & { connected_at: Date | null; ice_gathering_complete_at: Date | null; first_decode_at: Date | null; disconnected_at: Date | null; reconnect_count: string };
export type ConnectionEventRow = { family: string; signature: string; stage: string | null; level: string; source: string; first_at: Date; times: string };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };
type Round = { finished_at: Date | null; status: string; error: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection that started in the range (alias c), read through the started_at index, which stores these columns.
const CONNS = `(
  SELECT connection_id, session_id, started_at, connected_at, first_decode_at, disconnected_at, outcome, has_errors, error_type, error_type_at, first_error_at,
         client_logged_events, ice_gathering_complete_at, device_type, os_name, browser_name
  FROM client_connection_summary
  WHERE ${IN_RANGE("started_at")}) c`;

// The linked events of those connections (alias e joined to c).
const LINKED = `${CONNS} JOIN client_events e ON e.connection_id = c.connection_id`;

// How far a no-video connection without errors got, as SQL on alias c.
const STEP_SQL: Record<Step, string> = {
  ice: "c.ice_gathering_complete_at IS NOT NULL",
  client: "c.ice_gathering_complete_at IS NULL AND c.client_logged_events",
  nothing: "c.ice_gathering_complete_at IS NULL AND NOT c.client_logged_events",
};

// Each user-agent distribution's column on alias c (pipeline/useragent.py fills it, never empty; versions are stored but not shown).
const GROUP_COLUMNS: Record<GroupDim, string> = { device: "c.device_type", os: "c.os_name", browser: "c.browser_name", combo: "concat_ws(' · ', c.os_name, c.device_type, c.browser_name)" };

// The duration of a connection as one of DURATIONS, or NULL when its start or end was not logged. As SQL on alias c.
const LASTED = "(c.disconnected_at - c.connected_at)";
const DURATION_ENDS = ["10 s", "30 s", "1 min", "5 min", "30 min"];   // where each of DURATIONS ends; the last one has no end
const DURATION_SQL = `CASE WHEN ${LASTED} IS NULL OR ${LASTED} < '0 s'::INTERVAL THEN NULL
  ${DURATION_ENDS.map((end, i) => `WHEN ${LASTED} < '${end}'::INTERVAL THEN '${DURATIONS[i]}'`).join(" ")} ELSE '${DURATIONS.at(-1)}' END`;

// The connection has an error (optionally of one family and one exact error), as SQL on alias c. Shown for errors and agent
function errorExists(family: string | undefined, signature: string | undefined, next: (value: unknown) => string): string {
  const parts = ["e.kind = 'error'"];
  if (family !== undefined) parts.push(`e.event_family = ${next(family)}`);
  if (signature !== undefined) parts.push(`e.signature = ${next(signature)}`);
  return `EXISTS (SELECT 1 FROM client_events e WHERE e.connection_id = c.connection_id AND ${parts.join(" AND ")})`;
}

// ---------- Cohorts: one condition per number, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…)
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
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
      return { where: parts.join(" AND "), params };
    }
    case "when":
      return { where: cohort.after ? AFTER_VIDEO : BEFORE_VIDEO, params };
    case "agent": {
      const parts = [`${GROUP_COLUMNS[cohort.dim]} = ${next(cohort.group)}`];
      if (cohort.signature !== undefined) parts.push(errorExists(cohort.family, cohort.signature, next));
      return { where: parts.join(" AND "), params };
    }
    case "stats":
      return { where: statsWhere(cohort, next), params };
  }
}

export const PAGE_SIZE = 50;

export async function countCohort(range: Range, cohort: Cohort): Promise<string> {   // How many connections a list holds
  const { where, params } = cohortWhere(cohort);
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${CONNS} WHERE ${where}`, [range.from, range.to, ...params]);
  return rows[0].n;
}

export async function listCohort(range: Range, cohort: Cohort, page: number): Promise<ConnectionRow[]> {   // One page of a list, newest first
  const { where, params } = cohortWhere(cohort);
  const all = [range.from, range.to, ...params];
  return query<ConnectionRow>(`
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.started_at, c.first_decode_at IS NOT NULL AS video, c.outcome, o.error_count::STRING AS error_count,
           extract(epoch FROM o.disconnected_at - o.connected_at)::FLOAT8 AS seconds
    FROM ${CONNS}
    JOIN client_connection_summary o ON o.connection_id = c.connection_id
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
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
}

export async function getFamilies(range: Range): Promise<FamilyRow[]> {   // Connections with errors per family, video or not (a connection can be in several families)
  return query<FamilyRow>(`
    SELECT c.first_decode_at IS NOT NULL AS video, e.event_family AS family, count(DISTINCT e.connection_id) AS connections, count(*) AS occurrences
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2
    ORDER BY 3 DESC`, [range.from, range.to]);
}

export async function getErrors(range: Range): Promise<ErrorRow[]> {   // Connections per exact error (event · state · code · message, as logged) within each family, video or not
  return query<ErrorRow>(`
    SELECT c.first_decode_at IS NOT NULL AS video, e.event_family AS family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 1, 2, 3
    ORDER BY 4 DESC`, [range.from, range.to]);
}

export async function getAgents(range: Range): Promise<AgentRow[]> {   // Per device type, OS and browser: connections and how many had errors
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, count(*) AS connections, count(*) FILTER (WHERE c.has_errors) AS with_errors
    FROM ${CONNS}
    GROUP BY 2`);
  return query<AgentRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, grp`, [range.from, range.to]);
}

export async function getAgentErrors(range: Range): Promise<AgentErrorRow[]> {   // Per device type, OS and browser: connections per exact error, most first
  const parts = AGENT_DIMS.map((dim) => `
    SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS grp, e.event_family, e.signature, count(DISTINCT e.connection_id) AS connections
    FROM ${LINKED}
    WHERE e.kind = 'error'
    GROUP BY 2, 3, 4`);
  return query<AgentErrorRow>(`${parts.join(" UNION ALL ")} ORDER BY connections DESC, event_family, signature`, [range.from, range.to]);
}

export async function getStepSeconds(range: Range): Promise<Partial<Record<Step, number>>> {   // Median time from connect to final disconnect for each no-video, no-error step
  const rows = await query<{ step: Step; seconds: number }>(`
    SELECT step, percentile_disc(0.5) WITHIN GROUP (ORDER BY seconds) AS seconds
    FROM (SELECT CASE WHEN ${STEP_SQL.ice} THEN 'ice' WHEN ${STEP_SQL.client} THEN 'client' ELSE 'nothing' END AS step,
                 extract(epoch FROM o.disconnected_at - o.connected_at)::FLOAT8 AS seconds
          FROM ${CONNS}
          JOIN client_connection_summary o ON o.connection_id = c.connection_id
          WHERE c.outcome = 'no_video_without_errors' AND o.connected_at IS NOT NULL AND o.disconnected_at IS NOT NULL)
    GROUP BY step`, [range.from, range.to]);
  return Object.fromEntries(rows.map((row) => [row.step, Number(row.seconds)]));
}

export async function getFreshness(): Promise<{ dataUntil: Date | null; latest?: Round; lastOk?: Round }> {   // The newest classified event (a future date from a wrong clock does not count), the latest pipeline round and the last one that finished ok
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

export type DayCount = { day: string; type: ErrorType | null; connections: number; after: number; noVideo: number };
export const NEAR_END_SECONDS = 5;   // "near the end" = in the last seconds before the final disconnect; an error logged after it does not count
export type Durations = {
  counts: { duration: Duration | null; type: ErrorType | null; connections: number }[];   // null duration = not known, null type = no error
  types: { type: ErrorType; median: number; nearEnd: number }[];                          // of the connections with a known duration: the middle one in seconds, and how many had the error near the end
};
type Group = { dim: GroupDim; name: string; total: number; errors: Record<ErrorType, number> };

export async function getDayCounts(range: Range): Promise<DayCount[]> {   // Per day (UTC) and error type (null = no error): connections, how many had their first error after video started, and how many never logged a video start
  const rows = await query<Record<"day" | "connections" | "after" | "no_video", string> & { type: ErrorType | null }>(`
    SELECT (c.started_at AT TIME ZONE 'UTC')::DATE::STRING AS day, c.error_type AS type, count(*) AS connections,
           count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.first_decode_at IS NULL) AS no_video
    FROM ${CONNS}
    GROUP BY 1, 2
    ORDER BY 1`, [range.from, range.to]);
  return rows.map(({ day, type, ...row }) => ({ day, type, connections: Number(row.connections), after: Number(row.after), noVideo: Number(row.no_video) }));
}

export async function getDurations(range: Range): Promise<Durations> {   // Connections per duration and error type, and each type's median and errors near the end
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

export async function getGroups(range: Range): Promise<Group[]> {   // Per OS, device, browser and the three together: connections, and how many have each error type
  const perType = ERROR_TYPES.map((type) => `count(*) FILTER (WHERE c.error_type = '${type}')`).join(", ");
  const rows = await query<{ dim: GroupDim; name: string; total: string; errors: string[] }>(`
    WITH base AS (SELECT c.os_name, c.device_type, c.browser_name, c.error_type FROM ${CONNS})
    ${GROUP_DIMS.map((dim) => `SELECT '${dim}' AS dim, ${GROUP_COLUMNS[dim]} AS name, count(*) AS total, ARRAY[${perType}] AS errors FROM base c GROUP BY 2`).join("\n    UNION ALL\n    ")}`,
    [range.from, range.to]);
  return rows.map(({ dim, name, total, errors }) => ({ dim, name, total: Number(total), errors: Object.fromEntries(ERROR_TYPES.map((type, i) => [type, Number(errors[i])])) as Record<ErrorType, number> }));
}

export async function getTypeDetail(range: Range, type: ErrorType): Promise<{ after: number; noVideo: number; messages: { text: string; connections: string }[] }> {   // One error type's connections: how many had their first error after video started, how many have no video, and every error they logged
  const params = [range.from, range.to, type];
  const [counts, messages] = await Promise.all([
    query<{ after: string; no_video: string }>(`SELECT count(*) FILTER (WHERE ${AFTER_VIDEO}) AS after, count(*) FILTER (WHERE c.first_decode_at IS NULL) AS no_video FROM ${CONNS} WHERE c.error_type = $3`, params),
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
           reconnect_count::STRING AS reconnect_count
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

export async function countTimeline(sessionId: string, connectionId: string): Promise<string> {   // How many raw events the timeline has, for its pager
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM ${EVENTS_TABLE} e WHERE ${TIMELINE_WHERE}`, [sessionId, connectionId]);
  return rows[0].n;
}

// ---------- Stats preview (/stats; local only, not reviewed) ----------
// One experimental table, filled by hand by proposals/stats_rules: one row per client connection with client stats (no row = no stats), its
// readings counted and summed, and its latency median, from the first decoded frame to the final disconnect. Units are not confirmed.
// Every number is worked out per connection first (its mean FPS, its median latency), then across connections.

export const STATS_PREVIEW_TABLE = process.env.STATS_PREVIEW_TABLE ?? "gamearena_stats_preview.public.connection_stats";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(STATS_PREVIEW_TABLE)) throw new Error("STATS_PREVIEW_TABLE must be database.schema.table");

// The connection (alias c) has a stats row (alias s) where the condition holds: one primary-key lookup per connection.
const HAS_STATS = (condition = "true") => `EXISTS (SELECT 1 FROM ${STATS_PREVIEW_TABLE} s WHERE s.connection_id = c.connection_id AND ${condition})`;
const FPS_MEAN = "(s.fps_sum::FLOAT8 / nullif(s.fps_count, 0)::FLOAT8)";   // nullif because SQL may divide before it filters
// Judged: video started and enough FPS readings to judge it. As SQL on c with its stats row s.
const JUDGED = `c.first_decode_at IS NOT NULL AND s.fps_count >= ${MIN_READINGS}`;
const LOW = `${JUDGED} AND (s.low_fps_count >= ${LOW_SHARE} * s.fps_count OR s.longest_low_fps_run >= ${LOW_RUN})`;

// What a stats number counts, as SQL on alias c. STATS_TAGS split all connections; the FPS ranges (by mean FPS) split the judged ones.
const FACT_SQL = {
  with_stats: HAS_STATS(),
  no_stats: `NOT ${HAS_STATS()}`,
  not_judged: HAS_STATS(`NOT (${JUDGED})`),
  no_video: HAS_STATS("c.first_decode_at IS NULL"),
  measured: HAS_STATS(JUDGED),
  low_fps: HAS_STATS(LOW),
};
export type StatsFact = keyof typeof FACT_SQL | FpsRange;
const STATS_FACT_SQL: Record<StatsFact, string> = {
  ...FACT_SQL,
  ...Object.fromEntries(FPS_RANGES.map(({ fact, low, high }) =>
    [fact, HAS_STATS([JUDGED, low !== undefined && `${FPS_MEAN} >= ${low}`, high !== undefined && `${FPS_MEAN} < ${high}`].filter(Boolean).join(" AND "))])),
};
export const STATS_FACTS = Object.keys(STATS_FACT_SQL) as StatsFact[];
export const STATS_TAGS = ["no_stats", "not_judged", "measured"] as const satisfies readonly StatsFact[];

// The numbers of a period, day or pair: judged connections, those with low FPS, and percentiles across connections (null when none is judged).
// percentile_cont ignores nulls, so the CASE keeps it to judged connections; a judged connection without latency readings adds nothing to latency.
const judgedPercentile = (fraction: number, value: string) => `percentile_cont(${fraction}) WITHIN GROUP (ORDER BY CASE WHEN ${JUDGED} THEN ${value} END)`;
const HEALTH_SQL = `count(*) FILTER (WHERE ${JUDGED}) AS judged, count(*) FILTER (WHERE ${LOW}) AS low_fps,
  ${judgedPercentile(0.5, FPS_MEAN)} AS fps, ${judgedPercentile(0.5, "s.latency_median")} AS latency, ${judgedPercentile(1 - WORST, "s.latency_median")} AS worst_latency`;
const WITH_STATS_ROW = `${CONNS} LEFT JOIN ${STATS_PREVIEW_TABLE} s ON s.connection_id = c.connection_id`;
const DAY_SQL = "(c.started_at AT TIME ZONE 'UTC')::DATE";

export type Health = { judged: number; low_fps: number; fps: number | null; latency: number | null; worst_latency: number | null };
export type StatsDay = Health & { day: string };
export type StatsPair = Health & { device: string | null; os: string; browser: string };   // device null = all device types
type Period = { range: Range; health: Health };
export type Stats = {
  total: number; facts: Record<StatsFact, number>; computedAt: Date | null;
  current: Health; previous: Period | null; earlier: Period | null; days: StatsDay[]; pairs: StatsPair[];
};

function health(row: Record<string, unknown>): Health {   // A row of HEALTH_SQL as numbers
  const value = (key: string) => (row[key] === null ? null : Number(row[key]));
  return { judged: Number(row.judged), low_fps: Number(row.low_fps), fps: value("fps"), latency: value("latency"), worst_latency: value("worst_latency") };
}

export function shiftDay(day: string, days: number): string {   // "2026-10-17" moved by whole days
  return new Date(Date.parse(day + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}

function statsWhere(cohort: Extract<Cohort, { kind: "stats" }>, next: (value: unknown) => string): string {   // A stats cohort as SQL on alias c
  const parts: string[] = [STATS_FACT_SQL[cohort.fact]];
  if (cohort.day) parts.push(`${DAY_SQL} = ${next(cohort.day)}::DATE`);
  if (cohort.device) parts.push(`c.device_type = ${next(cohort.device)}`);
  if (cohort.os) parts.push(`c.os_name = ${next(cohort.os)}`);
  if (cohort.browser) parts.push(`c.browser_name = ${next(cohort.browser)}`);
  return parts.join(" AND ");
}

async function getHealth(range: Range): Promise<Health> {   // One period's numbers
  const [row] = await query<Record<string, unknown>>(`SELECT ${HEALTH_SQL} FROM ${WITH_STATS_ROW}`, [range.from, range.to]);
  return health(row);
}

async function getStatsFacts(range: Range): Promise<Pick<Stats, "total" | "facts" | "computedAt">> {   // All connections, every stats number, and when the table was filled
  const facts = STATS_FACTS.map((fact) => `count(*) FILTER (WHERE ${STATS_FACT_SQL[fact]}) AS ${fact}`).join(", ");
  const [row] = await query<Record<string, string | Date | null>>(`
    SELECT count(*) AS total, ${facts}, (SELECT computed_at FROM ${STATS_PREVIEW_TABLE} LIMIT 1) AS computed_at
    FROM ${CONNS}`, [range.from, range.to]);
  return { total: Number(row.total), facts: Object.fromEntries(STATS_FACTS.map((fact) => [fact, Number(row[fact])])) as Record<StatsFact, number>, computedAt: row.computed_at as Date | null };
}

async function getStatsDays(range: Range): Promise<StatsDay[]> {   // Per day (UTC) a connection started: its numbers
  const rows = await query<Record<string, unknown>>(`SELECT ${DAY_SQL}::STRING AS day, ${HEALTH_SQL} FROM ${WITH_STATS_ROW} GROUP BY 1 ORDER BY 1`, [range.from, range.to]);
  return rows.map((row) => ({ day: String(row.day), ...health(row) }));
}

async function getStatsPairs(range: Range): Promise<StatsPair[]> {   // Per OS · browser pair with a judged connection, over all device types and per device type
  const rows = await query<Record<string, unknown>>(`
    SELECT NULL::STRING AS device, c.os_name AS os, c.browser_name AS browser, ${HEALTH_SQL} FROM ${WITH_STATS_ROW} GROUP BY 2, 3 HAVING count(*) FILTER (WHERE ${JUDGED}) > 0
    UNION ALL
    SELECT c.device_type, c.os_name, c.browser_name, ${HEALTH_SQL} FROM ${WITH_STATS_ROW} GROUP BY 1, 2, 3 HAVING count(*) FILTER (WHERE ${JUDGED}) > 0`, [range.from, range.to]);
  return rows.map((row) => ({ device: row.device as string | null, os: String(row.os), browser: String(row.browser), ...health(row) }));
}

// Database, table or column does not exist: the local preview table was not filled, or was filled by an older version.
const NOT_READY = ["3D000", "42P01", "42703"];

// Every /stats number, or null when the preview is not ready: /stats says so and verify skips it. With a first and last day, also the period
// of the same length just before; with a first day, everything before it.
export async function getStats(range: Range): Promise<Stats | null> {
  const length = range.from && range.to ? (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1 : null;
  const previous: Range | null = length && range.from ? { from: shiftDay(range.from, -length), to: shiftDay(range.from, -1) } : null;
  const earlier: Range | null = range.from ? { from: null, to: shiftDay(range.from, -1) } : null;
  const period = async (r: Range | null) => (r ? { range: r, health: await getHealth(r) } : null);
  try {
    const [facts, current, before, earliest, days, pairs] = await Promise.all([
      getStatsFacts(range), getHealth(range), period(previous), period(earlier), getStatsDays(range), getStatsPairs(range),
    ]);
    return { ...facts, current, previous: before, earlier: earliest, days, pairs };
  } catch (error) {
    if (NOT_READY.includes((error as { code?: string }).code ?? "")) return null;
    throw error;
  }
}
