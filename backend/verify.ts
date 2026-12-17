// verify.ts (npm run verify): checks the dashboard two ways. (1) From the RAW telemetry, independently of the pipeline: which client
// connections exist in the classified sessions, when each started, whether video started, and whether it has an actual ordered
// connected -> decoded -> disconnected lifecycle; compared with the outcomes and their lists. (2) Every number on the page equals the list
// it opens (paged to the end, no duplicates), its link reopens the same list, the outcomes add up, on each side the union of the
// family lists is exactly the connections with errors, in each family the union of its common errors is exactly the family, and each
// device / OS / browser distribution adds up to the total, with its error counts and errors matching their lists. The error rules themselves are re-derived in SQL by database/check.sql.
// (3) /stats, when its table is built: every count equals its list and the splits add up. (4) The organization filter, and /clients:
// sessions per organization against the raw host_sessions, every connection number against its list. Exits 1 on any mismatch.

import pg from "pg";
import { AGENT_DIMS, closePool, CONNECTION, countCohort, DERIVED_DATABASE, DURATIONS, ERROR_TYPES, EVENTS_TABLE, getAgentErrors, getAgents, getClients, getDataDays, getDayCounts, getDeviceCounts, getDurations, getErrors, getFamilies, getGroups, getOverview, getStats, getTypeDetail, GROUP_DIMS, GROUP_MIN, listCohort, METRICS, OUTCOMES, PAGE_SIZE, STEPS, type Cohort, type ErrorType, type Range, type StatsCohort } from "./queries.ts";
import { cohortView, href, readView, toCohort } from "../frontend/lib/links.ts";
import { partialDays } from "../frontend/lib/weeks.ts";

// The raw telemetry (its own connection, nothing through the pipeline) and the derived database (only for which sessions were classified).
const raw = new pg.Client({ ...CONNECTION, database: EVENTS_TABLE.split(".")[0] });
const derived = new pg.Client({ ...CONNECTION, database: DERIVED_DATABASE });
const SOURCE_TABLE = EVENTS_TABLE.split(".").slice(1).join(".");
const HOST_SESSIONS_TABLE = process.env.ANALYTICS_HOST_SESSIONS_TABLE ?? "gamearena_source.public.host_sessions";
let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches
  checks++;
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, expected ${expected}`);
  }
}

async function classifiedSessions(org: string | null): Promise<string[]> {   // Classified session ids; with an organization, only its sessions by the raw host_sessions
  const { rows: processed } = await derived.query<{ id: string }>(`SELECT session_id::STRING AS id FROM processed_sessions WHERE processed_at IS NOT NULL`);
  if (!org) return processed.map((row) => row.id);
  const { rows } = await raw.query<{ id: string }>(`SELECT id::STRING AS id FROM ${HOST_SESSIONS_TABLE} WHERE org_id = $1`, [org]);
  const ofOrg = new Set(rows.map((row) => row.id));
  return processed.map((row) => row.id).filter((id) => ofOrg.has(id));
}

async function independent(range: Range) {   // From raw rows: client connections in classified sessions (of the organization) that started in the range, those with video, and those with a complete lifecycle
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
          GROUP BY connection_id) t`, [await classifiedSessions(range.org)]);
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
  check("outcomes add up to total", OUTCOMES.reduce((sum, outcome) => sum + Number(overview[outcome]), 0), overview.total);
  check("clean have a raw complete lifecycle", [...lists.completed_without_errors].filter((id) => !ind.complete.has(id)).length, 0);
  check("incomplete have no raw complete lifecycle", [...lists.video_incomplete_without_errors].filter((id) => ind.complete.has(id)).length, 0);
  check("steps add up", STEPS.reduce((sum, step) => sum + Number(overview[step]), 0), overview.no_video_without_errors);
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
    check(`${dim} adds up to total`, groups.reduce((sum, row) => sum + Number(row.connections), 0), overview.total);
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

async function verifySummary(range: Range, total: string, anyErrors: Set<string>, ind: Awaited<ReturnType<typeof independent>>) {   // The numbers of /summary: every type equals its list, no connection has two types, no video, before video and after video add up, and days, durations and groups add up
  const sum = (values: (string | number)[]) => values.reduce<number>((all, value) => all + Number(value), 0);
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
  const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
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

async function verifyClients(range: Range) {   // /clients: sessions and not ended against raw host_sessions; each connection number equals its list
  const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
  const from = range.from && `${range.from}T00:00:00Z`, to = range.to && new Date(Date.parse(range.to) + 86_400_000).toISOString();
  const { rows: expected } = await raw.query<{ org: string | null; sessions: string; open: string }>(`
    SELECT org_id::STRING AS org, count(*) AS sessions, count(*) FILTER (WHERE ended_at IS NULL) AS open FROM ${HOST_SESSIONS_TABLE}
    WHERE id = ANY($1::UUID[]) AND ($2::TIMESTAMPTZ IS NULL OR started_at >= $2) AND ($3::TIMESTAMPTZ IS NULL OR started_at < $3) GROUP BY 1`, [await classifiedSessions(null), from, to]);
  const clients = await getClients(range);
  check("clients: organizations vs raw", clients.sessions.length, expected.length);
  for (const row of clients.sessions) {
    const name = `clients ${row.org ?? "none"}`, want = expected.find((one) => one.org === row.org);
    check(`${name} sessions vs raw`, row.sessions, want?.sessions ?? 0);
    check(`${name} not ended vs raw`, row.open, want?.open ?? 0);
    check(`${name} end reasons add up`, sum(row.ends), row.sessions);
    const at: Range = { ...range, org: row.org }, base = row.org ? {} : { none: true };
    const rows = clients.connections.filter((one) => one.org === row.org);
    await sameCount(at, { kind: "session", ...base }, sum(rows.map((one) => one.connections)), `${name} connections`);
    await sameCount(at, { kind: "session", ...base, errors: "any" }, sum(rows.map((one) => one.errors)), `${name} with errors`);
    await sameCount(at, { kind: "session", ...base, fps: true }, sum(rows.map((one) => one.low_fps)), `${name} under 30 fps`);
    for (const device of new Set(rows.map((one) => one.device))) await sameCount(at, { kind: "session", ...base, device }, sum(rows.filter((one) => one.device === device).map((one) => one.connections)), `${name} ${device}`);
    for (const type of ERROR_TYPES) await sameCount(at, { kind: "session", ...base, errors: type }, sum(rows.filter((one) => one.type === type).map((one) => one.connections)), `${name} ${type}`);
  }
  console.log(`Clients: ${clients.sessions.map((row) => `${row.org?.slice(0, 8) ?? "none"} ${row.sessions} sessions`).join(", ")}`);
}

async function main() {   // Runs the checks for all data, its last ten days and an empty range, then exits with the result
  await raw.connect();
  await derived.connect();
  const { last } = await getDataDays();
  const ranges: Range[] = [{ from: null, to: null, org: null }, { from: "2030-01-01", to: "2030-01-02", org: null }];
  if (last) ranges.splice(1, 0, { from: new Date(Date.parse(last) - 9 * 86_400_000).toISOString().slice(0, 10), to: last, org: null });
  for (const range of ranges) {
    await verifyRange(range);
    await verifyClients(range);
  }
  const { rows: [largest] } = await derived.query<{ org: string }>("SELECT org_id::STRING AS org FROM sessions WHERE org_id IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1");
  if (largest) await verifyRange({ from: null, to: null, org: largest.org });
  await raw.end();
  await derived.end();
  await closePool();
  console.log(failures === 0 ? `\nPASS: ${checks} checks; every number matches its list and the raw counts.` : `\nFAIL: ${failures} of ${checks} checks.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
