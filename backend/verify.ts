// verify.ts (npm run verify): checks the dashboard two ways. (1) From the RAW telemetry, independently of the pipeline: which client
// connections exist in the classified sessions, when each started, whether video started, and whether it has an actual ordered
// connected -> decoded -> disconnected lifecycle; compared with the outcomes and their lists. (2) Every number on the page equals the list
// it opens (paged to the end, no duplicates), its link reopens the same list, the outcomes add up, on each side the union of the
// family lists is exactly the connections with errors, in each family the union of its common errors is exactly the family, and each
// device / OS / browser distribution adds up to the total, with its error counts and errors matching their lists. The error rules themselves are re-derived in SQL by database/check.sql. Exits 1 on any mismatch.

import pg from "pg";
import { AGENT_DIMS, closePool, countCohort, getAgentErrors, getAgents, getErrors, getFamilies, getOverview, listCohort, OUTCOMES, PAGE_SIZE, STEPS, type Cohort, type Range } from "./queries.ts";
import { cohortView, href, readView, toCohort } from "../frontend/lib/links.ts";

// The raw telemetry (its own connection, nothing through the pipeline) and the derived database (only for which sessions were classified).
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");
const connection = { host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1", port: Number(process.env.ANALYTICS_DB_PORT ?? 26257), user: process.env.ANALYTICS_DB_USER ?? "root" };
const raw = new pg.Client({ ...connection, database: EVENTS_TABLE.split(".")[0] });
const derived = new pg.Client({ ...connection, database: process.env.ANALYTICS_DB_NAME ?? "gamearena_derived" });
const SOURCE_TABLE = EVENTS_TABLE.split(".").slice(1).join(".");
let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches. Called by every check below
  checks++;
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, expected ${expected}`);
  }
}

async function independent(range: Range) {   // From raw rows: client connections in classified sessions that started in the range, those with video, and those with a complete lifecycle. Called by verifyRange
  const { rows: processed } = await derived.query<{ id: string }>(`SELECT session_id::STRING AS id FROM processed_sessions`);
  const { rows: all } = await raw.query<{ id: string; started: Date; video: boolean; complete: boolean; blip: boolean }>(`
    SELECT id, started, decoded IS NOT NULL AS video, coalesce(connected <= decoded AND decoded <= disconnected, false) AS complete,
           coalesce(disconnected - connected <= INTERVAL '2 seconds', false) AS blip
    FROM (SELECT connection_id::STRING AS id,
                 min(recorded_at) FILTER (WHERE event_type::STRING = 'client_connected') AS connected,
                 coalesce(min(recorded_at) FILTER (WHERE event_type::STRING = 'client_connected'), min(recorded_at)) AS started,
                 min(recorded_at) FILTER (WHERE source::STRING = 'client' AND payload->>'event' = 'media.first_decode') AS decoded,
                 max(recorded_at) FILTER (WHERE event_type::STRING = 'client_disconnected') AS disconnected
          FROM ${SOURCE_TABLE}
          WHERE connection_role::STRING = 'client' AND connection_id IS NOT NULL AND session_id = ANY($1::UUID[])
          GROUP BY connection_id) t`, [processed.map((row) => row.id)]);
  const rows = all.filter((row) => !row.blip);   // connected and finally disconnected within 2 seconds: not counted (pipeline/rules.py BLIP_SECONDS)
  const from = range.from ? Date.parse(range.from + "T00:00:00Z") : -Infinity;
  const to = range.to ? Date.parse(range.to + "T00:00:00Z") + 86_400_000 : Infinity;
  const inRange = rows.filter((row) => row.started.getTime() >= from && row.started.getTime() < to);
  const ids = (keep: (row: (typeof rows)[number]) => boolean) => new Set(inRange.filter(keep).map((row) => row.id));
  return { all: ids(() => true), video: ids((row) => row.video), complete: ids((row) => row.complete) };
}

async function drillDown(range: Range, cohort: Cohort, shown: string | number, label: string): Promise<Set<string>> {   // The number shown equals its list (paged to the end, no duplicates) and its link reopens the same list; returns the list's IDs. Called by verifyRange
  const back = toCohort(readView(href(range, cohortView(cohort)).query));
  check(`${label} link`, JSON.stringify(back), JSON.stringify(cohort));
  const count = await countCohort(range, cohort);
  const seen: string[] = [];
  for (let page = 0; ; page++) {
    const rows = await listCohort(range, cohort, page);
    seen.push(...rows.map((row) => row.connection_id));
    if (rows.length < PAGE_SIZE) break;
  }
  check(`${label} number vs count`, shown, count);
  check(`${label} list rows`, seen.length, count);
  check(`${label} list duplicates`, seen.length - new Set(seen).size, 0);
  return new Set(seen);
}

function same(label: string, actual: Set<string>, expected: Set<string>) {   // Two ID sets are equal. Called by verifyRange
  check(`${label} size`, actual.size, expected.size);
  check(`${label} IDs not expected`, [...actual].filter((id) => !expected.has(id)).length, 0);
}

async function verifyRange(range: Range) {   // Every number on the page for one date range, against raw and against its list. Called by main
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

  console.log(`Total ${overview.total} · clean ${overview.completed_without_errors} · video with errors ${overview.video_with_errors} · no video with errors ${overview.no_video_with_errors} · ${families.length} family rows, ${errors.length} error rows`);
}

async function main() {   // Runs the checks for all data, one sub-range and an empty range, then exits with the result. Called when the script starts
  await raw.connect();
  await derived.connect();
  await verifyRange({ from: null, to: null });
  await verifyRange({ from: "2026-10-01", to: "2026-10-10" });
  await verifyRange({ from: "2030-01-01", to: "2030-01-02" });
  await raw.end();
  await derived.end();
  await closePool();
  console.log(failures === 0 ? `\nPASS: ${checks} checks; every number matches its list and the raw counts.` : `\nFAIL: ${failures} of ${checks} checks.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
