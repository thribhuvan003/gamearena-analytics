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
export const SERVER_ONLY = "Connected → disconnected, no app events";   // breakdown group written by pipeline/rules.py when only server or host events came before the disconnect
export const UNCATEGORIZED = "Uncategorized";   // breakdown group written by pipeline/rules.py for a no-error connection whose last signal fits no category
export type Logged = "error" | "none";          // didn't-connect split: logged at least one error-level event, or none

// What a card counts; the same object picks its drill-down rows.
export type Cohort =
  | { kind: "all"; outcome: Outcome }
  | { kind: "errors"; outcome: Outcome }
  | { kind: "no_errors"; outcome: Outcome }                     // connections that logged no error-level event
  | { kind: "decided_group"; group: string; logged?: Logged; outcome: Outcome }   // didn't-connect breakdown: one group, optionally only one side of the split
  | { kind: "decided"; key: string; outcome: Outcome }          // didn't-connect breakdown: one row, JSON [group, event, code, text, level, stage]
  | { kind: "category"; category: Category; outcome: Outcome }
  | { kind: "signature"; signature: Signature; outcome: Outcome }
  | { kind: "group"; key: string; outcome: Outcome };            // key = JSON [category, event]: one event's codes and texts together

export type Counts = { total: string; connected: string; not_connected: string };   // Counts come back from CockroachDB as text
export type Overview = Counts & { with_errors: string; errors_connected: string; errors_not_connected: string; no_errors_not_connected: string };
export type SignatureRow = Signature & Counts & { category: Category };
export type GroupRow = Counts & { category: Category; event: string };
export type CategoryRow = Counts & { category: Category };
export type DecidedRow = { key: string; grp: string; total: string; group_total: string; median_seconds: string };
export type ConnectionRow = { session_id: string; connection_id: string; first_at: Date; connected: boolean };
export type ConnectionDetail = ConnectionRow & { last_at: Date; events: string; success_at: Date | null };
export type ConnectionErrorRow = Signature & { category: Category; code_field: string | null; text_field: string | null; payload_category: string | null };
export type EventRow = { recorded_at: Date; source: string; level: string; event: string; code: string | null; error_text: string | null; reason: string | null; state: string | null; message: string | null; phase: string | null; stage: string | null };

// ---------- Shared SQL pieces ----------

// The date filter on a timestamp column: $1 = first day, $2 = last day (included); each is skipped when null.
const IN_RANGE = (column: string) =>
  `($1::DATE IS NULL OR ${column} >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR ${column} < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`;

// Every client connection whose first event is in the range (alias c); its outcome and breakdown fields were worked out by the pipeline from its whole history.
const CONNS = `(
  SELECT session_id, connection_id, first_at, last_at, connected, has_error, decided_group, decided_event, decided_code, decided_text, decided_level, decided_stage
  FROM client_connections
  WHERE ${IN_RANGE("first_at")}) c`;

// Each (connection, error signature) once (alias x); the pipeline already collapsed repeats.
const CLIENT_ERRORS = `(SELECT session_id, connection_id, event, code, text, category FROM client_errors) x`;

// The event that places connection c in the didn't-connect breakdown, as JSON [group, event, code, text, level, stage] (pipeline/rules.py deciding_event).
const DECIDING = `jsonb_build_array(c.decided_group, c.decided_event, c.decided_code, c.decided_text, c.decided_level, c.decided_stage)`;

// Only one side of the didn't-connect split on alias c, or nothing.
const LOGGED = (logged: Logged | undefined) => (logged === "error" ? " AND c.has_error" : logged === "none" ? " AND NOT c.has_error" : "");

// ---------- Cohorts: one condition per card, for its count and its list ----------

function cohortWhere(cohort: Cohort): { where: string; params: unknown[] } {   // The WHERE on alias c and its extra parameters ($3…). Called by countCohort and listCohort
  const parts: string[] = [];
  const params: unknown[] = [];
  const next = (value: unknown) => `$${params.push(value) + 2}`;   // adds a parameter and returns its placeholder
  if (cohort.outcome === "connected") parts.push("c.connected");
  if (cohort.outcome === "not_connected") parts.push("NOT c.connected");
  if (cohort.kind === "errors") parts.push("c.has_error");
  if (cohort.kind === "no_errors") parts.push("NOT c.has_error");
  if (cohort.kind === "decided_group") parts.push(`c.decided_group = ${next(cohort.group)}${LOGGED(cohort.logged)}`);
  if (cohort.kind === "decided") parts.push(`${DECIDING} = ${next(cohort.key)}::JSONB`);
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
    SELECT c.session_id::STRING AS session_id, c.connection_id::STRING AS connection_id, c.first_at, c.connected
    FROM ${CONNS}
    WHERE ${where}
    ORDER BY c.first_at DESC, c.connection_id
    LIMIT ${PAGE_SIZE} OFFSET $${all.length + 1}`, [...all, page * PAGE_SIZE]);
}

// ---------- Overview ----------

export async function getOverview(range: Range): Promise<Overview> {   // The four summary cards and the errors split, counted on their own. Called by frontend SummaryCards.tsx and Sheet.tsx
  const rows = await query<Overview>(`
    SELECT count(*) AS total,
           count(CASE WHEN c.connected THEN 1 END) AS connected,
           count(CASE WHEN NOT c.connected THEN 1 END) AS not_connected,
           count(CASE WHEN c.has_error THEN 1 END) AS with_errors,
           count(CASE WHEN c.has_error AND c.connected THEN 1 END) AS errors_connected,
           count(CASE WHEN c.has_error AND NOT c.connected THEN 1 END) AS errors_not_connected,
           count(CASE WHEN NOT c.has_error AND NOT c.connected THEN 1 END) AS no_errors_not_connected
    FROM ${CONNS}`, [range.from, range.to]);
  return rows[0];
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

export async function getBreakdown(range: Range, logged?: Logged, outcome: Outcome = "not_connected"): Promise<DecidedRow[]> {   // Connections each once by their deciding event (didn't connect: all or one side of the split; with errors: any outcome, by last error), with each group's total and the row's median first-to-last-event seconds. Called by frontend Sheet.tsx (breakdown)
  const where = outcome === "connected" ? "c.connected" : outcome === "not_connected" ? "NOT c.connected" : "TRUE";
  if (outcome !== "not_connected" && logged !== "error") throw new Error("only connections with errors have a breakdown when connected");
  return query<DecidedRow>(`
    SELECT k AS key, k::JSONB->>0 AS grp, count(*) AS total, (sum(count(*)) OVER (PARTITION BY k::JSONB->>0))::INT8 AS group_total,
           round(percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds)::DECIMAL, 1)::STRING AS median_seconds
    FROM (SELECT ${DECIDING}::STRING AS k, extract(epoch FROM c.last_at - c.first_at) AS seconds FROM ${CONNS} WHERE ${where}${LOGGED(logged)}) t
    GROUP BY k
    ORDER BY group_total DESC, grp, total DESC, key`, [range.from, range.to]);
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

export async function getConnection(sessionId: string, connectionId: string): Promise<ConnectionDetail | undefined> {   // One connection's span, event count and first success. Called by frontend ConnectionView.tsx
  const rows = await query<ConnectionDetail>(`
    SELECT session_id::STRING AS session_id, connection_id::STRING AS connection_id, first_at, last_at, events::STRING AS events, connected, success_at
    FROM client_connections
    WHERE session_id = $1 AND connection_id = $2`, [sessionId, connectionId]);
  return rows[0];
}

export async function getConnectionErrors(sessionId: string, connectionId: string): Promise<ConnectionErrorRow[]> {   // One connection's error signatures, each with the payload fields its code and text came from and the payload's own category. Called by frontend ConnectionView.tsx
  return query<ConnectionErrorRow>(`
    WITH raw AS (
      SELECT coalesce(e.payload->>'event', e.event_type::STRING) AS event,
             coalesce(e.payload->>'errorCode', e.payload->>'code') AS code,
             coalesce(e.payload->>'errorText', e.payload->>'reason', e.payload->>'state') AS text,
             CASE WHEN e.payload->>'errorCode' IS NOT NULL THEN 'errorCode' WHEN e.payload->>'code' IS NOT NULL THEN 'code' END AS code_field,
             CASE WHEN e.payload->>'errorText' IS NOT NULL THEN 'errorText' WHEN e.payload->>'reason' IS NOT NULL THEN 'reason'
                  WHEN e.payload->>'state' IS NOT NULL THEN 'state' END AS text_field,
             e.payload->>'category' AS payload_category
      FROM ${EVENTS_TABLE} e
      WHERE e.session_id = $1 AND e.connection_id = $2 AND e.connection_role = 'client' AND e.level = 'error' AND e.recorded_at <= now()
    )
    SELECT c.category, c.event, c.code, c.text,
           string_agg(DISTINCT r.code_field, ', ') AS code_field,
           string_agg(DISTINCT r.text_field, ', ') AS text_field,
           string_agg(DISTINCT r.payload_category, ', ') AS payload_category
    FROM client_errors c
    LEFT JOIN raw r ON r.event = c.event AND r.code IS NOT DISTINCT FROM c.code AND r.text IS NOT DISTINCT FROM c.text
    WHERE c.session_id = $1 AND c.connection_id = $2
    GROUP BY c.category, c.event, c.code, c.text, c.first_at
    ORDER BY c.first_at`, [sessionId, connectionId]);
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
