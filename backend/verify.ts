// verify.ts (npm run verify): checks the dashboard two ways. (1) From the RAW telemetry, independently of the pipeline: which client connections
// exist in the classified sessions, when each started and whether video started; compared with the cards and their lists. (2) Every number on the
// page equals the drill-down list it opens (paged to the end, no duplicates) and its link reopens the same list. The rules themselves
// (how a connection ended, categories, periods) are re-derived in SQL by database/check.sql. Exits 1 on any mismatch.

import pg from "pg";
import {
  END_REASONS, closePool, countCohort, getCategories, getCauses, getDays, getEndings, getOverview, getPatterns, getSignatures, listCohort, PAGE_SIZE,
  type Cohort, type Range,
} from "./queries.ts";
import { cohortView, href, readView, toCohort } from "../frontend/lib/links.ts";

// The raw telemetry (its own connection, nothing through the pipeline) and the derived database (only for which sessions were classified).
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");
const connection = { host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1", port: Number(process.env.ANALYTICS_DB_PORT ?? 26257), user: process.env.ANALYTICS_DB_USER ?? "root" };
const raw = new pg.Client({ ...connection, database: EVENTS_TABLE.split(".")[0] });
const derived = new pg.Client({ ...connection, database: process.env.ANALYTICS_DB_NAME ?? "gamearena_derived" });
const SOURCE_TABLE = EVENTS_TABLE.split(".").slice(1).join(".");
let failures = 0;

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches. Called by every check below
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, expected ${expected}`);
  }
}

async function independent(range: Range) {   // From raw rows: every client connection in a classified session that started in the range, and those with video. Called by verifyRange
  const { rows: processed } = await derived.query<{ id: string }>(`SELECT session_id::STRING AS id FROM processed_sessions`);
  const sessions = processed.map((row) => row.id);
  const { rows } = await raw.query<{ id: string; started: Date; video: boolean }>(`
    SELECT connection_id::STRING AS id,
           coalesce(min(recorded_at) FILTER (WHERE event_type::STRING = 'client_connected'), min(recorded_at)) AS started,
           bool_or(source::STRING = 'client' AND payload->>'event' = 'media.first_decode') AS video
    FROM ${SOURCE_TABLE}
    WHERE connection_role::STRING = 'client' AND connection_id IS NOT NULL AND session_id = ANY($1::UUID[])
    GROUP BY connection_id`, [sessions]);
  const from = range.from ? Date.parse(range.from + "T00:00:00Z") : -Infinity;
  const to = range.to ? Date.parse(range.to + "T00:00:00Z") + 86_400_000 : Infinity;
  const inRange = rows.filter((row) => row.started.getTime() >= from && row.started.getTime() < to);
  return { all: new Set(inRange.map((row) => row.id)), video: new Set(inRange.filter((row) => row.video).map((row) => row.id)) };
}

async function drillDown(range: Range, cohort: Cohort, shown: string | number, label: string, expected?: Set<string>) {   // The number shown equals its list (paged to the end, no duplicates), its link reopens the same list, and (when given) the list is exactly the expected IDs. Called by verifyRange
  const back = toCohort(readView(href(range, cohortView(cohort)).query));
  check(`${label} link`, JSON.stringify(back), JSON.stringify(cohort));
  const count = await countCohort(range, cohort);
  const seen: string[] = [];
  for (let page = 0; ; page++) {
    const rows = await listCohort(range, cohort, page);
    seen.push(...rows.map((row) => row.connection_id));
    if (rows.length < PAGE_SIZE) break;
  }
  check(`${label} number vs list count`, shown, count);
  check(`${label} list rows`, seen.length, count);
  check(`${label} list duplicates`, seen.length - new Set(seen).size, 0);
  if (expected) {
    check(`${label} list vs raw`, seen.length, expected.size);
    check(`${label} IDs not in raw`, seen.filter((id) => !expected.has(id)).length, 0);
  }
}

async function verifyRange(range: Range) {   // Every number on the page for one date range, and every drill-down. Called by main
  console.log(`\n=== Range ${range.from ?? "start"} to ${range.to ?? "end"}`);
  const ind = await independent(range);
  const [overview, endings, causes, patterns, categories, signatures, days] = await Promise.all([
    getOverview(range), getEndings(range), getCauses(range), getPatterns(range), getCategories(range), getSignatures(range), getDays(range)]);

  // Cards: totals from raw, and the ending lines add up to their card
  const noVideo = new Set([...ind.all].filter((id) => !ind.video.has(id)));
  check("total vs raw", overview.total, ind.all.size);
  check("video started vs raw", overview.video, ind.video.size);
  check("no video vs raw", overview.no_video, noVideo.size);
  await drillDown(range, { kind: "all" }, overview.total, "total", ind.all);
  await drillDown(range, { kind: "video", started: true }, overview.video, "video started", ind.video);
  await drillDown(range, { kind: "video", started: false }, overview.no_video, "no video", noVideo);
  await drillDown(range, { kind: "rejoin" }, overview.rejoins, "rejoins");
  for (const started of [true, false]) {
    const side = endings.filter((row) => row.video === started);
    check(`${started ? "video" : "no video"} endings add up`, side.reduce((sum, row) => sum + Number(row.connections), 0), started ? overview.video : overview.no_video);
    for (const row of side) {
      check(`ending ${row.end_reason} is known`, END_REASONS.includes(row.end_reason), true);
      await drillDown(range, { kind: "video", started, reason: row.end_reason }, row.connections, `${started ? "video" : "no video"} · ${row.end_reason}`);
    }
  }

  // Ended by an error, patterns, categories, signatures, days: each number equals its list
  for (const row of causes) {
    await drillDown(range, { kind: "cause", cause: row.cause }, row.connections, `cause ${row.cause}`);
    if (row.after_video !== "0") await drillDown(range, { kind: "cause", cause: row.cause, afterVideo: true }, row.after_video, `cause ${row.cause} after video`);
  }
  check("causes add up to ended by an error", causes.reduce((sum, row) => sum + Number(row.connections), 0), endings.filter((row) => row.end_reason === "error").reduce((sum, row) => sum + Number(row.connections), 0));
  for (const row of patterns) await drillDown(range, { kind: "pattern", pattern: row.pattern }, row.connections, `pattern ${row.pattern || "(none)"}`);
  for (const row of categories) await drillDown(range, { kind: "category", category: row.category }, row.connections, `category ${row.category}`);
  for (const row of signatures) await drillDown(range, { kind: "category", category: row.category, signature: row.signature }, row.connections, `signature ${row.signature}`);
  check("days add up to total", days.reduce((sum, row) => sum + Number(row.connections), 0), overview.total);
  for (const row of days) await drillDown(range, { kind: "day", day: row.day }, row.connections, `day ${row.day}`);
  console.log(`Total ${overview.total} · video ${overview.video} · no video ${overview.no_video} · ${causes.length} causes, ${patterns.length} patterns, ${categories.length} categories, ${signatures.length} signatures, ${days.length} days checked`);
}

async function main() {   // Runs the checks for all data and for one sub-range, then exits with the result. Called when the script starts
  await raw.connect();
  await derived.connect();
  await verifyRange({ from: null, to: null });
  await verifyRange({ from: "2026-10-01", to: "2026-10-10" });
  await raw.end();
  await derived.end();
  await closePool();
  console.log(failures === 0 ? "\nPASS: every number matches its list and the raw counts." : `\nFAIL: ${failures} mismatches.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
