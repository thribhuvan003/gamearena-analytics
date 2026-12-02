// verify.ts (npm run verify): checks the dashboard two ways. (1) From the RAW telemetry, independently of the pipeline: which client connections
// exist in the classified sessions, when each started and whether video started; compared with the pathway's totals and their lists. (2) Every
// node of the pathway tree equals the list it opens (paged to the end, no duplicates), its link reopens the same list, and the nodes under it add
// up to it. The rules themselves (how a connection ended, how far it got, categories) are re-derived in SQL by database/check.sql. Exits 1 on any mismatch.

import pg from "pg";
import {
  closePool, countCohort, getOverview, getPathway, listCohort, PAGE_SIZE,
  type Cohort, type PathKey, type PathRow, type Range,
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

// The pathway's levels in the order the tree opens them: video connections by how they ended, no-video connections by how far they got first.
const LEVELS: Record<"video" | "none", (keyof PathKey)[]> = { video: ["reason", "group", "detail", "stage"], none: ["reached", "reason", "group", "detail", "stage"] };
const VALUE: Record<string, (row: PathRow) => string | null> = {   // a pathway row's value for one level
  reached: (row) => row.reached, reason: (row) => row.end_reason, group: (row) => row.cause_group, detail: (row) => row.end_detail, stage: (row) => row.last_stage,
};

async function verifyRange(range: Range) {   // The totals against raw, then every node of the pathway tree against its list and its children. Called by main
  console.log(`
=== Range ${range.from ?? "start"} to ${range.to ?? "end"}`);
  const ind = await independent(range);
  const [overview, rows] = await Promise.all([getOverview(range), getPathway(range)]);
  const noVideo = new Set([...ind.all].filter((id) => !ind.video.has(id)));
  check("total vs raw", overview.total, ind.all.size);
  check("video started vs raw", overview.video, ind.video.size);
  check("no video vs raw", overview.no_video, noVideo.size);
  check("pathway rows add up to total", rows.reduce((sum, row) => sum + Number(row.connections), 0), overview.total);
  await drillDown(range, { kind: "all" }, overview.total, "total", ind.all);
  await drillDown(range, { kind: "path", path: { video: true } }, overview.video, "video started", ind.video);
  await drillDown(range, { kind: "path", path: { video: false } }, overview.no_video, "no video", noVideo);

  // Every prefix of every row's levels is a node; its count is the sum of the rows under it, and its children add up to it.
  const nodes = new Map<string, { path: PathKey; count: number; children: number }>();
  for (const row of rows) {
    const levels = LEVELS[row.video ? "video" : "none"];
    let path: PathKey = { video: row.video };
    for (let depth = 0; depth < levels.length; depth++) {
      path = { ...path, [levels[depth]]: VALUE[levels[depth]](row) };
      const key = JSON.stringify(path);
      const node = nodes.get(key) ?? { path, count: 0, children: 0 };
      node.count += Number(row.connections);
      nodes.set(key, node);
    }
  }
  for (const node of nodes.values()) {
    const depthKeys = Object.keys(node.path).length;
    const children = [...nodes.values()].filter((child) => Object.keys(child.path).length === depthKeys + 1 && Object.entries(node.path).every(([k, v]) => (child.path as Record<string, unknown>)[k] === v));
    if (children.length > 0) check(`children add up ${JSON.stringify(node.path)}`, children.reduce((sum, child) => sum + child.count, 0), node.count);
    await drillDown(range, { kind: "path", path: node.path }, node.count, JSON.stringify(node.path));
  }
  console.log(`Total ${overview.total} · video ${overview.video} · no video ${overview.no_video} · ${nodes.size} pathway nodes checked`);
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
