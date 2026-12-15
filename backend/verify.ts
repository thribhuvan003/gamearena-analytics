// verify.ts (npm run verify): checks the dashboard two ways. (1) From the RAW telemetry, independently of the pipeline: which client
// connections exist in the classified sessions, when each started, whether video started, and whether it has an actual ordered
// connected -> decoded -> disconnected lifecycle; compared with the outcomes and their lists. (2) Every number on the page equals the list
// it opens (paged to the end, no duplicates), its link reopens the same list, the outcomes add up, on each side the union of the
// family lists is exactly the connections with errors, in each family the union of its common errors is exactly the family, and each
// device / OS / browser distribution adds up to the total, with its error counts and errors matching their lists. The error rules themselves are re-derived in SQL by database/check.sql.
// (3) /stats (local preview): every number equals its list, the tags and splits add up, and "with stats" matches the raw stats table. Exits 1 on any mismatch.

import pg from "pg";
import { AGENT_DIMS, closePool, CONNECTION, countCohort, DERIVED_DATABASE, DURATIONS, ERROR_TYPES, EVENTS_TABLE, getAgentErrors, getAgents, getDataDays, getDayCounts, getDurations, getErrors, getFamilies, getGroups, getOverview, getStats, getTypeDetail, GROUP_DIMS, listCohort, OUTCOMES, PAGE_SIZE, POOL_SIZE, STATS_FACTS, STATS_TAGS, STEPS, WEEKLY_FACTS, WEEKLY_METRICS, type Cohort, type ErrorType, type Range } from "./queries.ts";
import { FPS_RANGES } from "./stats_limits.ts";
import { cohortView, href, readView, toCohort } from "../frontend/lib/links.ts";

// The raw telemetry (its own connection, nothing through the pipeline) and the derived database (only for which sessions were classified).
const raw = new pg.Client({ ...CONNECTION, database: EVENTS_TABLE.split(".")[0] });
const derived = new pg.Client({ ...CONNECTION, database: DERIVED_DATABASE });
const SOURCE_TABLE = EVENTS_TABLE.split(".").slice(1).join(".");
let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches
  checks++;
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, expected ${expected}`);
  }
}

async function independent(range: Range) {   // From raw rows: client connections in classified sessions that started in the range, those with video, and those with a complete lifecycle
  const { rows: processed } = await derived.query<{ id: string }>(`SELECT session_id::STRING AS id FROM processed_sessions WHERE processed_at IS NOT NULL`);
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
          GROUP BY connection_id) t`, [processed.map((row) => row.id)]);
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

async function verifyRange(range: Range, rawStats: Set<string>) {   // Every number on the page for one date range, against raw and against its list
  console.log(`\n=== Range ${range.from ?? "start"} to ${range.to ?? "end"}`);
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
  await verifyStats(range, lists, rawStats);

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
    typed.push(...ids);
  }
  check("connections with two types", typed.length - new Set(typed).size, 0);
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

async function inBatches(tasks: (() => Promise<unknown>)[]) {   // Runs the tasks POOL_SIZE at a time: more would wait for a pool connection and could time out
  for (let i = 0; i < tasks.length; i += POOL_SIZE) await Promise.all(tasks.slice(i, i + POOL_SIZE).map((task) => task()));
}

async function verifyStats(range: Range, outcomes: Record<string, Set<string>>, rawStats: Set<string>) {   // The numbers of /stats: each equals its list, the splits add up, and "with stats" matches the raw stats table
  const stats = await getStats(range);
  if (!stats) return console.log("  (no stats preview table: /stats not checked)");
  const { total, facts: f, groups, weeks } = stats;
  const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
  const all = new Set(OUTCOMES.flatMap((outcome) => [...outcomes[outcome]]));   // every connection in the range, from the outcome lists already read
  check("stats: total vs all connections", total, all.size);
  check("stats: tags add up to all connections", sum(STATS_TAGS.map((fact) => f[fact])), total);
  check("stats: FPS ranges add up to measured", sum(FPS_RANGES.map(({ fact }) => f[fact])), f.measured);
  check("stats: low FPS within measured", f.low_fps <= f.measured, true);
  const counts = STATS_FACTS.filter((fact) => fact !== "with_stats").map((fact) => () => sameCount(range, { kind: "stats", fact }, f[fact], `stats ${fact}`));

  for (const dim of AGENT_DIMS) {
    const rows = groups.filter((row) => row.dim === dim);
    check(`stats ${dim} connections add up`, sum(rows.map((row) => row.connections)), total);
    for (const fact of ["measured", "low_fps"] as const) {
      check(`stats ${dim} ${fact} add up`, sum(rows.map((row) => row[fact])), f[fact]);
      for (const row of rows) counts.push(() => sameCount(range, { kind: "stats", fact, dim, group: row.grp }, row[fact], `stats ${dim} ${row.grp} ${fact}`));
    }
  }
  check("stats weeks: connections add up", sum(weeks.map((week) => week.connections)), total);
  check("stats weeks: low_fps add up", sum(weeks.map((week) => week.low_fps)), f.low_fps);
  for (const week of weeks) counts.push(() => sameCount(range, { kind: "stats", fact: "low_fps", week: week.week }, week.low_fps, `stats week ${week.week} low_fps`));
  for (const metric of WEEKLY_METRICS) {
    const fact = WEEKLY_FACTS[metric];
    check(`stats weeks: ${fact} add up`, sum(weeks.map((week) => week[metric].count)), f[fact]);
    for (const week of weeks) counts.push(() => sameCount(range, { kind: "stats", fact, week: week.week }, week[metric].count, `stats week ${week.week} ${fact}`));
  }
  await inBatches(counts);

  const withStats = await drillDown(range, { kind: "stats", fact: "with_stats" }, f.with_stats, "stats with_stats");
  same("stats: with stats vs raw", withStats, new Set([...all].filter((id) => rawStats.has(id))));
  console.log(`Stats: ${f.with_stats} with stats, ${f.measured} with enough FPS data, ${f.low_fps} low FPS`);
}

async function main() {   // Runs the checks for all data, its last ten days and an empty range, then exits with the result
  await raw.connect();
  await derived.connect();
  // The connections with client stats, straight from the raw stats table (in the same database as the raw events).
  const { rows } = await raw.query<{ id: string }>(`SELECT DISTINCT connection_id::STRING AS id FROM public.session_telemetry_stats WHERE source::STRING = 'client' AND connection_id IS NOT NULL`);
  const rawStats = new Set(rows.map((row) => row.id));
  await verifyRange({ from: null, to: null }, rawStats);
  const { last } = await getDataDays();
  if (last) await verifyRange({ from: new Date(Date.parse(last) - 9 * 86_400_000).toISOString().slice(0, 10), to: last }, rawStats);
  await verifyRange({ from: "2030-01-01", to: "2030-01-02" }, rawStats);
  await raw.end();
  await derived.end();
  await closePool();
  console.log(failures === 0 ? `\nPASS: ${checks} checks; every number matches its list and the raw counts.` : `\nFAIL: ${failures} of ${checks} checks.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
