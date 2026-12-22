// npm run verify: checks the dashboard. Exits 1 on any mismatch.
// (1) From the raw telemetry, without the pipeline: the connections of the processed sessions, when each started, whether video started,
//     and whether it was connected, then decoded, then disconnected, in that order; compared with the outcomes and their lists.
// (2) Every number equals the list it opens (paged to the end, no duplicates) and its link reopens that list; the outcomes add up; on each
//     side the family lists together are exactly the connections with errors, and each family's errors together are exactly the family;
//     each device / OS / browser distribution adds up to the total. The error rules themselves are re-derived by database/check.sql.
// (3) /stats, when its table is built: every count equals its list and the splits add up.
// (4) The organization filter and /clients: sessions per organization against the raw host_sessions, every connection number against its list.

import pg from "pg";
import { AGENT_DIMS, AUTH_TYPES, closePool, CONNECTION, countCohort, countHostSessions, DERIVED_DATABASE, DURATIONS, END_REASONS, ERROR_TYPES, EVENTS_TABLE, getAgentErrors, getAgents, getClientPerformance, getClients, getDataDays, getDayCounts, getDeviceCounts, getDurations, getErrors, getFamilies, getGroups, getOverview, getSessionDataDays, getSessionDays, getStats, getTypeDetail, GROUP_DIMS, GROUP_MIN, listCohort, listHostSessions, METRICS, OUTCOMES, PAGE_SIZE, STEPS, type ClientConnections, type ClientPerformance, type ClientSessions, type Cohort, type ErrorType, type Range, type SessionCohort, type StatsCohort } from "./queries.ts";
import { cohortView, href, readView, toCohort } from "../frontend/lib/links.ts";
import { partialDays } from "../frontend/lib/weeks.ts";

// The raw telemetry (its own connection, nothing through the pipeline) and the derived database.
const raw = new pg.Client({ ...CONNECTION, database: EVENTS_TABLE.split(".")[0] });
const derived = new pg.Client({ ...CONNECTION, database: DERIVED_DATABASE });
const SOURCE_TABLE = EVENTS_TABLE.split(".").slice(1).join(".");
const HOST_SESSIONS_TABLE = process.env.ANALYTICS_HOST_SESSIONS_TABLE ?? "gamearena_source.public.host_sessions";
const CONNECTIONS_TABLE = process.env.ANALYTICS_CONNECTIONS_TABLE ?? "gamearena_source.public.session_client_connections";
const HOST_DATE_FILTER = "h.started_at IS NOT NULL AND ($1::DATE IS NULL OR h.started_at >= $1::DATE::TIMESTAMP AT TIME ZONE 'UTC') AND ($2::DATE IS NULL OR h.started_at < ($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC')";
let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown) {   // prints only mismatches
  checks++;
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, expected ${expected}`);
  }
}

const sum = (values: (string | number)[]) => values.reduce<number>((all, value) => all + Number(value), 0);

async function processedSessions(org: string | null): Promise<string[]> {   // With an organization, only its sessions by the raw host_sessions
  const { rows: processed } = await derived.query<{ id: string }>(`SELECT session_id::STRING AS id FROM processed_sessions WHERE processed_at IS NOT NULL`);
  const ids = processed.map((row) => row.id);
  if (!org) return ids;
  const { rows } = await raw.query<{ id: string }>(`SELECT id::STRING AS id FROM ${HOST_SESSIONS_TABLE} WHERE org_id = $1`, [org]);
  const ofOrg = new Set(rows.map((row) => row.id));
  return ids.filter((id) => ofOrg.has(id));
}

async function independent(range: Range) {   // From raw rows: connections of the processed sessions (of the organization) that started in the range, those with video, and those with a complete lifecycle
  const { rows: all } = await raw.query<{ id: string; started: Date; video: boolean; complete: boolean; short: boolean }>(`
    SELECT id, started, decoded IS NOT NULL AS video, coalesce(connected <= decoded AND decoded <= disconnected, false) AS complete,
           coalesce(disconnected - connected <= INTERVAL '2 seconds', false) AS short
    FROM (SELECT connection_id::STRING AS id,
                 min(recorded_at) FILTER (WHERE event_type::STRING = 'client_connected') AS connected,
                 coalesce(min(recorded_at) FILTER (WHERE event_type::STRING = 'client_connected'), min(recorded_at)) AS started,
                 min(recorded_at) FILTER (WHERE source::STRING = 'client' AND payload->>'event' = 'media.first_decode') AS decoded,
                 CASE WHEN max(recorded_at) FILTER (WHERE event_type::STRING IN ('client_connected', 'client_reconnected'))   -- connected again after its last disconnect: the end was not logged
                           > max(recorded_at) FILTER (WHERE event_type::STRING = 'client_disconnected') THEN NULL
                      ELSE max(recorded_at) FILTER (WHERE event_type::STRING = 'client_disconnected') END AS disconnected
          FROM ${SOURCE_TABLE}
          WHERE connection_role::STRING = 'client' AND connection_id IS NOT NULL AND session_id = ANY($1::UUID[]) AND recorded_at <= now()
          GROUP BY connection_id) t`, [await processedSessions(range.org)]);
  const rows = all.filter((row) => !row.short);   // connected and finally disconnected within 2 seconds: not counted (pipeline/rules.py SHORT_CONNECTION_SECONDS)
  const from = range.from ? Date.parse(range.from + "T00:00:00Z") : -Infinity;
  const to = range.to ? Date.parse(range.to + "T00:00:00Z") + 86_400_000 : Infinity;
  const inRange = rows.filter((row) => row.started.getTime() >= from && row.started.getTime() < to);
  const ids = (keep: (row: (typeof rows)[number]) => boolean) => new Set(inRange.filter(keep).map((row) => row.id));
  return { all: ids(() => true), video: ids((row) => row.video), complete: ids((row) => row.complete) };
}

async function sameCount(range: Range, cohort: Cohort, shown: string | number, label: string): Promise<string> {   // The number shown equals its list's count, and its link reopens the same list; returns the count
  const back = toCohort(readView(href(range, cohortView(cohort)).query));
  check(`${label} link`, JSON.stringify(back), JSON.stringify(cohort));
  const count = await countCohort(range, cohort);
  check(`${label} number vs count`, shown, count);
  return count;
}

async function drillDown(range: Range, cohort: Cohort, shown: string | number, label: string): Promise<Set<string>> {   // The number shown equals its list (paged to the end, no duplicates) and its link reopens the same list; returns the list's IDs
  const count = await sameCount(range, cohort, shown, label);
  const seen: string[] = [];
  for (let page = 0; ; page++) {
    const rows = await listCohort(range, cohort, page);
    seen.push(...rows.map((row) => row.connection_id));
    if (rows.length < PAGE_SIZE) break;
  }
  check(`${label} list rows`, seen.length, count);
  check(`${label} list duplicates`, seen.length - new Set(seen).size, 0);
  return new Set(seen);
}

function same(label: string, actual: Set<string>, expected: Set<string>) {   // Two ID sets are equal
  check(`${label} size`, actual.size, expected.size);
  check(`${label} IDs not expected`, [...actual].filter((id) => !expected.has(id)).length, 0);
}

async function verifyRange(range: Range) {   // Every number on the page for one date range, against raw and against its list
  console.log(`\n=== Range ${range.from ?? "start"} to ${range.to ?? "end"}${range.org ? `, organization ${range.org}` : ""}`);
  const ind = await independent(range);
  const [overview, families, errors] = await Promise.all([getOverview(range), getFamilies(range), getErrors(range)]);

  // Totals and lifecycle against raw
  same("all vs raw", await drillDown(range, { kind: "all" }, overview.total, "total"), ind.all);
  same("video vs raw", await drillDown(range, { kind: "video", video: true }, overview.video, "video started"), ind.video);
  same("no video vs raw", await drillDown(range, { kind: "video", video: false }, overview.no_video, "no video"), new Set([...ind.all].filter((id) => !ind.video.has(id))));

  // The five outcomes: each equals its list, they add up, and clean / incomplete agree with the raw lifecycle
  const lists: Record<string, Set<string>> = {};
  for (const outcome of OUTCOMES) lists[outcome] = await drillDown(range, { kind: "outcome", outcome }, overview[outcome], outcome);
  check("outcomes add up to total", sum(OUTCOMES.map((outcome) => overview[outcome])), overview.total);
  check("clean have a raw complete lifecycle", [...lists.completed_without_errors].filter((id) => !ind.complete.has(id)).length, 0);
  check("incomplete have no raw complete lifecycle", [...lists.video_incomplete_without_errors].filter((id) => ind.complete.has(id)).length, 0);
  check("steps add up", sum(STEPS.map((step) => overview[step])), overview.no_video_without_errors);
  for (const step of STEPS) await drillDown(range, { kind: "step", step }, overview[step], `step ${step}`);

  // Errors: on each side the error list is the outcome's list, the union of its families is exactly that list,
  // and within each family the union of its exact errors is exactly the family's list
  for (const video of [true, false]) {
    const side = video ? "video" : "no video";
    const withErrors = await drillDown(range, { kind: "errors", video }, video ? overview.video_with_errors : overview.no_video_with_errors, `${side} with errors`);
    same(`${side} with errors vs outcome`, withErrors, lists[video ? "video_with_errors" : "no_video_with_errors"]);
    const familyUnion = new Set<string>();
    for (const row of families.filter((family) => family.video === video)) {
      const family = await drillDown(range, { kind: "errors", video, family: row.family }, row.connections, `${side} ${row.family}`);
      family.forEach((id) => familyUnion.add(id));
      const errorUnion = new Set<string>();
      for (const error of errors.filter((one) => one.video === video && one.family === row.family)) {
        const ids = await drillDown(range, { kind: "errors", video, family: row.family, signature: error.signature }, error.connections, `${side} ${row.family} ${error.signature}`);
        ids.forEach((id) => errorUnion.add(id));
      }
      same(`${side} ${row.family} errors union vs family`, errorUnion, family);
    }
    same(`${side} family union vs with errors`, familyUnion, withErrors);
  }
  // Devices: each distribution adds up to the total; each name equals its list and its "had errors" matches the outcome lists;
  // each of its errors equals its list, inside the name and inside the errors lists
  const [agents, agentErrors] = await Promise.all([getAgents(range), getAgentErrors(range)]);
  const anyErrors = new Set([...lists.video_with_errors, ...lists.no_video_with_errors]);
  for (const dim of AGENT_DIMS) {
    const groups = agents.filter((row) => row.dim === dim);
    check(`${dim} adds up to total`, sum(groups.map((row) => row.connections)), overview.total);
    for (const group of groups) {
      const label = `${dim} ${group.grp}`;
      const ids = await drillDown(range, { kind: "agent", dim, group: group.grp }, group.connections, label);
      check(`${label} with errors`, [...ids].filter((id) => anyErrors.has(id)).length, group.with_errors);
      for (const error of agentErrors.filter((row) => row.dim === dim && row.grp === group.grp)) {
        const errorIds = await drillDown(range, { kind: "agent", dim, group: group.grp, family: error.event_family, signature: error.signature }, error.connections, `${label} ${error.signature}`);
        check(`${label} ${error.signature} inside name and errors`, [...errorIds].filter((id) => !ids.has(id) || !anyErrors.has(id)).length, 0);
      }
    }
  }

  await verifySummary(range, overview.total, anyErrors, ind);
  await verifyStats(range, overview.total);

  console.log(`Total ${overview.total} · clean ${overview.completed_without_errors} · video with errors ${overview.video_with_errors} · no video with errors ${overview.no_video_with_errors} · ${families.length} family rows, ${errors.length} error rows`);
}

async function verifySummary(range: Range, total: string, anyErrors: Set<string>, ind: Awaited<ReturnType<typeof independent>>) {   // /summary: every type equals its list, no connection has two types, no video, before video and after video add up, and days, durations and groups add up
  const days = await getDayCounts(range);
  const count = (type: ErrorType) => sum(days.filter((row) => row.type === type).map((row) => row.connections));
  check("days add up to total", sum(days.map((row) => row.connections)), total);

  const typed: string[] = [];
  for (const type of ERROR_TYPES) {
    const ids = await drillDown(range, { kind: "type", type }, count(type), `type ${type}`);
    const detail = await getTypeDetail(range, type);
    check(`type ${type} after video`, detail.after, sum(days.filter((row) => row.type === type).map((row) => row.after)));
    check(`type ${type} no video`, detail.noVideo, sum(days.filter((row) => row.type === type).map((row) => row.noVideo)));
    check(`type ${type} messages over its total`, detail.messages.filter((message) => Number(message.connections) > ids.size).length, 0);
    for (const { text, connections } of detail.messages) await sameCount(range, { kind: "type", type, message: text }, connections, `type ${type} message ${text.slice(0, 40)}`);
    typed.push(...ids);
  }
  check("connections with two types", typed.length - new Set(typed).size, 0);
  const devices = await getDeviceCounts(range);
  check("devices add up to total", sum(devices.map((row) => row.connections)), total);
  for (const { device, connections } of devices) await sameCount(range, { kind: "agent", dim: "device", group: device }, connections, `device ${device}`);
  same("all types vs any error", new Set(typed), anyErrors);

  const after = sum(days.map((row) => row.after));
  const later = await drillDown(range, { kind: "when", after: true }, after, "error after video started");
  const noVideo = sum(days.filter((row) => row.type !== null).map((row) => row.noVideo));
  const without = await drillDown(range, { kind: "outcome", outcome: "no_video_with_errors" }, noVideo, "error and no video");
  const before = await drillDown(range, { kind: "when", after: false }, anyErrors.size - after - noVideo, "error before video started");
  check("errors after video without raw video", [...later].filter((id) => !ind.video.has(id)).length, 0);
  same("no video, before and after vs any error", new Set([...without, ...before, ...later]), anyErrors);

  // The two groups of connections with errors: lists match, no overlap, together all with errors, and each ID meets its rule (written here again).
  const closed = sum(days.filter((row) => row.type !== null).map((row) => row.closed));
  const atEnd = await drillDown(range, { kind: "ending", closed: true }, closed, "socket closed at the end");
  const during = await drillDown(range, { kind: "ending", closed: false }, anyErrors.size - closed, "problem during use");
  check("problem during use and socket closed at the end overlap", [...atEnd].filter((id) => during.has(id)).length, 0);
  same("problem during use and socket closed at the end vs any error", new Set([...atEnd, ...during]), anyErrors);
  const { rows: [rule] } = await derived.query<{ wrong_closed: string; wrong_during: string }>(`
    SELECT count(*) FILTER (WHERE connection_id = ANY($1::UUID[]) AND NOT coalesce(closed, false)) AS wrong_closed,
           count(*) FILTER (WHERE connection_id = ANY($2::UUID[]) AND coalesce(closed, false)) AS wrong_during
    FROM (SELECT connection_id, first_decode_at IS NOT NULL AND error_type = 'ws_error' AND first_error_at >= disconnected_at - INTERVAL '5 seconds' AS closed
          FROM client_connection_summary WHERE connection_id = ANY($1::UUID[]) OR connection_id = ANY($2::UUID[]))`, [[...atEnd], [...during]]);
  check("socket closed at the end: every one meets the rule", Number(rule.wrong_closed), 0);
  check("problem during use: none meets the closed rule", Number(rule.wrong_during), 0);

  check("errors without a video start vs raw", noVideo, [...anyErrors].filter((id) => !ind.video.has(id)).length);

  const durations = await getDurations(range);
  check("durations total", sum(durations.counts.map((row) => row.connections)), total);
  for (const type of ERROR_TYPES) {
    const rows = durations.counts.filter((row) => row.type === type);
    check(`durations of ${type}`, sum(rows.map((row) => row.connections)), count(type));
    for (const lasted of DURATIONS) await sameCount(range, { kind: "type", type, lasted }, sum(rows.filter((row) => row.duration === lasted).map((row) => row.connections)), `${type} lasted ${lasted}`);
  }

  const groups = await getGroups(range);
  for (const dim of GROUP_DIMS) {
    const rows = groups.filter((group) => group.dim === dim);
    check(`${dim} total`, sum(rows.map((group) => group.total)), total);
    for (const type of ERROR_TYPES) {
      check(`${type} ${dim} errors`, sum(rows.map((group) => group.errors[type])), count(type));
      for (const { name, errors } of rows) await sameCount(range, { kind: "type", type, group: { dim, name } }, errors[type], `${type} ${dim} ${name}`);
    }
  }
}

async function verifyStats(range: Range, total: string) {   // /stats: each count equals its list; days, weeks and heatmap cells add up per metric
  const stats = await getStats(range, partialDays(await getDataDays()));
  if (!stats) return console.log("  (no stats table: /stats not checked)");
  const { coverage, period, days, weeks, environments } = stats;
  // The parser's own key order, so the link check compares like with like.
  const cohort = (c: Omit<StatsCohort, "kind">): StatsCohort => ({ kind: "stats", has: c.has, small: c.small, short: c.short, band: c.band, day: c.day, week: c.week, device: c.device, os: c.os, browser: c.browser });
  check("stats: total", coverage.total, total);
  await sameCount(range, cohort({ has: "stats" }), coverage.withStats, "stats with stats");
  await sameCount(range, cohort({ has: "none" }), coverage.total - coverage.withStats, "stats none");
  for (const metric of METRICS) {
    const row0 = period.find((row) => row.metric === metric);
    const n = row0?.n ?? 0;
    await sameCount(range, cohort({ has: metric }), n, `stats ${metric}`);
    await sameCount(range, cohort({ has: metric, short: true }), row0?.short ?? 0, `stats ${metric} under 30 s`);
    const metricDays = days.filter((row) => row.metric === metric);
    check(`stats ${metric}: days add up`, sum(metricDays.map((row) => row.n)), n);
    for (const row of metricDays) await sameCount(range, cohort({ has: metric, day: row.day }), row.n, `stats ${metric} ${row.day}`);
    const metricWeeks = weeks.filter((row) => row.metric === metric);
    check(`stats ${metric}: weeks add up`, sum(metricWeeks.map((row) => row.n)), n);
    for (const row of metricWeeks) await sameCount(range, cohort({ has: metric, week: row.week }), row.n, `stats ${metric} week ${row.week}`);
    const cells = environments.filter((row) => row.metric === metric);
    check(`stats ${metric}: heatmap cells add up`, sum(cells.filter((row) => row.device === null).map((row) => row.n)), n);
    check(`stats ${metric}: device heatmaps add up`, sum(cells.filter((row) => row.device !== null).map((row) => row.n)), n);
    for (const device of [null, ...new Set(cells.flatMap((row) => (row.device === null ? [] : [row.device])))]) {
      const other = sum(cells.filter((row) => row.device === device && row.n < GROUP_MIN).map((row) => row.n));
      if (other > 0) await sameCount(range, cohort({ has: metric, small: true, device: device ?? undefined }), other, `stats ${metric} ${device ?? "all"} Other`);
    }
    for (const row of cells.filter((row) => row.os !== null && row.browser !== null && row.n >= GROUP_MIN)) {
      await sameCount(range, cohort({ has: metric, device: row.device ?? undefined, os: row.os ?? undefined, browser: row.browser ?? undefined }), row.n, `stats ${metric} ${row.device ?? "all"} ${row.os} · ${row.browser}`);
    }
  }
  const fps = period.find((row) => row.metric === "fps");
  check("stats fps: ranges add up", sum(fps?.bands ?? []), fps?.n ?? 0);
  for (const [band, n] of (fps?.bands ?? []).entries()) await sameCount(range, cohort({ has: "fps", band }), n, `stats fps range ${band}`);
  console.log(`Stats: ${coverage.withStats} of ${coverage.total} with stats; ${period.map((row) => `${row.metric} ${row.n}`).join(", ")}`);
}

async function verifyHostList(range: Range, cohort: SessionCohort, ids: string[], connections: number, label: string) {
  const seen: string[] = [];
  let listedConnections = 0;
  const view = readView(href(range, { ...cohortView(cohort), host: "1" }).query);
  check(`${label} host link`, view.host, "1");
  check(`${label} host cohort`, JSON.stringify(toCohort(view)), JSON.stringify(cohort));
  check(`${label} session count`, await countHostSessions(range, cohort), ids.length);
  for (let page = 0; ; page++) {
    const rows = await listHostSessions(range, cohort, page);
    seen.push(...rows.map((row) => row.session_id));
    listedConnections += sum(rows.map((row) => row.connections));
    if (page === 0) for (const row of [rows.find((one) => one.connections === "0"), rows.find((one) => Number(one.connections) > 0)]) {
      if (row) await sameCount(range, { ...cohort, sessionId: row.session_id }, row.connections, `${label} single session`);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  check(`${label} session rows`, seen.length, ids.length);
  same(`${label} session IDs`, new Set(seen), new Set(ids));
  check(`${label} connections in host list`, listedConnections, connections);
}

function medianOf(values: number[]): number | null {
  values.sort((a, b) => a - b);
  return values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null;
}

async function verifyClientPerformance(range: Range, cohort: SessionCohort, performance: ClientPerformance[], label: string) {
  const { rows } = await derived.query<{ metric: string; median: number }>(`
    SELECT s.metric, s.median FROM connection_stats s JOIN ${HOST_SESSIONS_TABLE} h ON h.id = s.session_id
    WHERE ${HOST_DATE_FILTER} AND h.org_id IS NOT DISTINCT FROM $3::UUID`, [range.from, range.to, range.org]);
  for (const metric of METRICS) {
    const values = rows.filter((row) => row.metric === metric).map((row) => Number(row.median));
    const p = performance.find((row) => row.metric === metric);
    check(`${label} ${metric} measured`, p?.n ?? 0, values.length);
    check(`${label} ${metric} typical`, p?.typical.toFixed(9) ?? null, medianOf(values)?.toFixed(9) ?? null);
    await sameCount(range, { ...cohort, metric }, p?.n ?? 0, `${label} ${metric} coverage`);
    if (metric === "fps") {
      check(`${label} low fps`, p?.low_fps ?? 0, values.filter((value) => value < 30).length);
      await sameCount(range, { ...cohort, fps: true }, p?.low_fps ?? 0, `${label} under 30 fps`);
    }
  }
}

async function verifyClientConnections(range: Range, cohort: SessionCohort, rows: ClientConnections[], performance: ClientPerformance[], name: string) {
  await sameCount(range, cohort, sum(rows.map((one) => one.connections)), `${name} connections`);
  await sameCount(range, { ...cohort, errors: "any" }, sum(rows.map((one) => one.errors)), `${name} with errors`);
  const closed = sum(rows.map((one) => one.closed));
  await sameCount(range, { ...cohort, errors: "closed" }, closed, `${name} socket closed at the end`);
  await sameCount(range, { ...cohort, errors: "during" }, sum(rows.map((one) => one.errors)) - closed, `${name} problem during use`);
  await verifyClientPerformance(range, cohort, performance, name);
  const { rows: auth } = await derived.query<{ auth: string; n: string }>(`
    SELECT coalesce(r.auth_type::STRING, 'unknown') AS auth, count(*) AS n FROM client_connection_summary c
    JOIN ${HOST_SESSIONS_TABLE} h ON h.id = c.session_id LEFT JOIN ${CONNECTIONS_TABLE} r ON r.id = c.connection_id
    WHERE ${HOST_DATE_FILTER} AND h.org_id IS NOT DISTINCT FROM $3::UUID GROUP BY 1`, [range.from, range.to, range.org]);
  for (const type of AUTH_TYPES) {
    const n = sum(rows.filter((one) => one.auth === type).map((one) => one.connections));
    check(`${name} ${type} vs raw`, n, auth.find((one) => one.auth === type)?.n ?? 0);
    await sameCount(range, { ...cohort, auth: type }, n, `${name} ${type}`);
  }
  for (const device of new Set(rows.map((one) => one.device))) await sameCount(range, { ...cohort, device }, sum(rows.filter((one) => one.device === device).map((one) => one.connections)), `${name} ${device}`);
  for (const type of ERROR_TYPES) await sameCount(range, { ...cohort, errors: type }, sum(rows.filter((one) => one.type === type).map((one) => one.connections)), `${name} ${type}`);
}

async function verifySessionHealth(range: Range, cohort: SessionCohort, row: ClientSessions, ids: string[], name: string) {
  const { rows: connections } = await derived.query<{ session_id: string; has_errors: boolean }>(`
    SELECT c.session_id::STRING AS session_id, c.has_errors FROM client_connection_summary c JOIN ${HOST_SESSIONS_TABLE} h ON h.id = c.session_id
    WHERE ${HOST_DATE_FILTER} AND h.org_id IS NOT DISTINCT FROM $3::UUID`, [range.from, range.to, range.org]);
  const withConnections = new Set(connections.map((c) => c.session_id)), withErrors = new Set(connections.filter((c) => c.has_errors).map((c) => c.session_id));
  check(`${name} sessions with connections`, row.observed, withConnections.size);
  check(`${name} sessions with errors`, row.affected, withErrors.size);
  const groups = {   // keyed by SESSION_HEALTH
    affected: [...withErrors], observed: [...withConnections], without_errors: [...withConnections].filter((id) => !withErrors.has(id)), no_connections: ids.filter((id) => !withConnections.has(id)),
  };
  for (const [health, members] of Object.entries(groups)) {
    const memberIds = new Set(members);
    const n = connections.filter((c) => memberIds.has(c.session_id)).length;
    await verifyHostList(range, { ...cohort, health: health as SessionCohort["health"] }, members, n, `${name} ${health}`);
  }
}

async function verifyClients(range: Range) {   // /clients: sessions from raw, connection counts and performance by the same session cohort
  const { rows: expected } = await raw.query<{ org: string | null; id: string; seconds: number | null; day: string }>(`
    SELECT h.org_id::STRING AS org, h.id::STRING AS id, extract(epoch FROM h.ended_at - h.started_at)::FLOAT8 AS seconds, (h.started_at AT TIME ZONE 'UTC')::DATE::STRING AS day
    FROM ${HOST_SESSIONS_TABLE} h JOIN ${DERIVED_DATABASE}.public.processed_sessions p ON p.session_id = h.id AND p.processed_at IS NOT NULL
    WHERE ${HOST_DATE_FILTER} AND ($3::UUID IS NULL OR h.org_id = $3::UUID)`, [range.from, range.to, range.org]);
  const [clients, performance, sessionDays] = await Promise.all([getClients(range), getClientPerformance(range), getSessionDays(range, true)]);
  check("clients: organizations vs raw", clients.sessions.length, new Set(expected.map((row) => row.org)).size);
  check("clients: daily sessions", sum(sessionDays.map((row) => row.sessions)), expected.length);
  for (const day of sessionDays) check(`clients: ${day.day} sessions`, day.sessions, expected.filter((row) => row.day === day.day).length);
  for (const row of clients.sessions) {
    const name = `clients ${row.org ?? "none"}`, want = expected.filter((one) => one.org === row.org);
    const durations = want.flatMap((one) => one.seconds === null ? [] : [one.seconds]);
    check(`${name} sessions vs raw`, row.sessions, want.length);
    check(`${name} not ended vs raw`, row.open, want.length - durations.length);
    check(`${name} hours vs raw`, row.hours?.toFixed(6) ?? null, durations.length ? (sum(durations) / 3600).toFixed(6) : null);
    check(`${name} median vs raw`, row.median?.toFixed(6) ?? null, medianOf(durations)?.toFixed(6) ?? null);
    const long = durations.filter((seconds) => seconds > 24 * 3600);
    check(`${name} sessions over 24 h vs raw`, row.long, long.length);
    check(`${name} hours over 24 h vs raw`, row.long_hours?.toFixed(6) ?? null, long.length ? (sum(long) / 3600).toFixed(6) : null);
    check(`${name} completed session end reasons add up`, sum(row.ends), row.sessions - row.open);
    const at: Range = { ...range, org: row.org };
    const rows = clients.connections.filter((one) => one.org === row.org);
    const cohort: SessionCohort = row.org ? { kind: "session" } : { kind: "session", none: true };
    const ids = want.map((one) => one.id);
    const { rows: [timed] } = await derived.query<{ seconds: number; n: string }>(`
      SELECT coalesce(sum(extract(epoch FROM disconnected_at - connected_at)), 0)::FLOAT8 AS seconds, count(*) AS n
      FROM client_connection_summary WHERE session_id = ANY($1::UUID[]) AND disconnected_at > connected_at`, [ids]);
    check(`${name} recorded connection time vs its sessions`, sum(rows.map((one) => one.seconds)).toFixed(3), timed.seconds.toFixed(3));
    check(`${name} connections with a connect and disconnect`, sum(rows.map((one) => one.timed)), Number(timed.n));
    await verifyHostList(at, cohort, ids, sum(rows.map((one) => one.connections)), name);
    check(`${name} open host list`, await countHostSessions(at, { ...cohort, open: true }), row.open);
    check(`${name} ended host list`, await countHostSessions(at, { ...cohort, open: false }), row.sessions - row.open);
    check(`${name} over 24 h host list`, await countHostSessions(at, { ...cohort, long: true }), row.long);
    for (const [i, end] of END_REASONS.entries()) check(`${name} completed ${end} host list`, await countHostSessions(at, { ...cohort, end, open: false }), row.ends[i]);
    await verifySessionHealth(at, cohort, row, ids, name);
    await verifyClientConnections(at, cohort, rows, performance.filter((p) => p.org === row.org), name);
  }
  console.log(`Clients: ${clients.sessions.map((row) => `${row.org?.slice(0, 8) ?? "none"} ${row.sessions} sessions`).join(", ")}`);
}

async function main() {   // All data, its last ten days, an empty range and the largest organization; then the session bounds
  await raw.connect();
  await derived.connect();
  const { last } = await getDataDays();
  const ranges: Range[] = [{ from: null, to: null, org: null }, { from: "2030-01-01", to: "2030-01-02", org: null }];
  if (last) ranges.splice(1, 0, { from: new Date(Date.parse(last) - 9 * 86_400_000).toISOString().slice(0, 10), to: last, org: null });
  for (const range of ranges) {
    await verifyClients(range);
    await verifyRange(range);
  }
  const { rows: [largest] } = await derived.query<{ org: string }>("SELECT org_id::STRING AS org FROM sessions WHERE org_id IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1");
  if (largest) {
    const range = { from: null, to: null, org: largest.org };
    await verifyRange(range);
    await verifyClients(range);
  }
  const { rows: [bounds] } = await raw.query<{ first: string | null; last: string | null }>(`SELECT min(h.started_at AT TIME ZONE 'UTC')::DATE::STRING AS first, max(h.started_at AT TIME ZONE 'UTC')::DATE::STRING AS last FROM ${HOST_SESSIONS_TABLE} h JOIN ${DERIVED_DATABASE}.public.processed_sessions p ON p.session_id = h.id AND p.processed_at IS NOT NULL`);
  const sessionBounds = await getSessionDataDays();
  check("session bounds first", sessionBounds.first, bounds.first);
  check("session bounds last", sessionBounds.last, bounds.last);
  await raw.end();
  await derived.end();
  await closePool();
  console.log(failures === 0 ? `\nPASS: ${checks} checks; every number matches its list and the raw counts.` : `\nFAIL: ${failures} of ${checks} checks.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
