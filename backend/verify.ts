// verify.ts (npm run verify): recomputes every dashboard number from the RAW telemetry (raw rows + plain JS, not the pipeline) and checks it against backend/queries.ts (the pipeline's tables),
// including every drill-down paged to the end. Prints the numbers; exits 1 on any mismatch.

import pg from "pg";
import {
  CATEGORIES, STEPS, closePool, countCohort, getCategories, getFlow, getGroups, getOverview, getSignatures, getUnlinkedErrors, listCohort, PAGE_SIZE,
  type Cohort, type Range, type Step,
} from "./queries.ts";

// Its own connection to the SOURCE database (the raw telemetry), so nothing here goes through the pipeline or its tables.
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");
const [SOURCE_DATABASE, ...tableParts] = EVENTS_TABLE.split(".");
const SOURCE_TABLE = tableParts.join(".");
const db = new pg.Client({ host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1", port: Number(process.env.ANALYTICS_DB_PORT ?? 26257), database: SOURCE_DATABASE, user: process.env.ANALYTICS_DB_USER ?? "root" });
let failures = 0;

type Ev = { id: string; source: string; level: string; us: string; eid: string; payload: Record<string, unknown> | null; event_type: string; message: string | null };
const str = (v: unknown) => (v === undefined || v === null ? null : String(v));   // A payload value as text, or null when missing (as ->> returns it)
const nameOf = (e: Ev) => str(e.payload?.event) ?? e.event_type;                 // payload.event, else event_type
const later = (x: Ev, y: Ev) => BigInt(x.us) > BigInt(y.us) || (x.us === y.us && x.eid > y.eid);   // True when x comes after y (microseconds, then id)

// The issue ranking restated in JS (same spec as pipeline/rules.py ISSUES, separate code): the first that matches is the connection's issue.
const ISSUES: [string, (e: Ev) => boolean][] = [
  ["WebRTC/ICE failed", (e) => ["webrtc.connection.state", "ice.connection.state"].includes(nameOf(e)) && str(e.payload?.state) === "failed"],
  ["Pipeline failure or drop", (e) => ["pipeline.connect.failure", "pipeline.connection.dropped"].includes(nameOf(e))],
  ["Reconnect gave up", (e) => nameOf(e) === "ws.reconnect.exhausted"],
  ["Decode error", (e) => nameOf(e) === "media.decode.error"],
  ["ICE candidate errors", (e) => nameOf(e) === "ice.candidate.error"],
  ["Other error", (e) => e.level === "error"],
  ["WebSocket error (server)", (e) => nameOf(e) === "ws_error"],
  ["Warnings only", (e) => e.level === "warn"],
];
const FAILURES = new Set(["WebRTC/ICE failed", "Pipeline failure or drop", "Reconnect gave up"]);

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches. Called by every check below
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, independent ${expected}`);
  }
}

function categoryOf(category: string | null, text: string | null): string {   // The category rule restated in JS (same spec, separate code). Called by independent
  const t = text ?? "";
  if (category === "webrtc" || category === "ice" || /\b(webrtc|ice|stun|turn)\b/i.test(t)) return "WebRTC";
  if (category === "ws" || /\bwebsocket\b/i.test(t)) return "WebSocket";
  if (category === "media" || /decod/i.test(t)) return "Media / decoding";
  return "Other application errors";
}

function flowOf(all: Ev[]): string[] {   // One connection's flow restated in JS from its raw events (time order): [reached, video_end, issue, event, code, text, stage]. Called by independent
  const ordered = [...all].sort((a, b) => (later(a, b) ? 1 : later(b, a) ? -1 : 0));
  const end = ordered.map(nameOf).lastIndexOf("client_disconnected");
  const lived = ordered.filter((e, i) => end < 0 || i < end || e.source === "client");   // after the final disconnect only the client's own events count
  const frame = lived.findIndex((e) => nameOf(e) === "media.first_decode");
  const reached = frame >= 0 ? "video"
    : lived.some((e) => nameOf(e) === "ice.gathering.complete" && e.source === "client") ? "ice"
    : lived.some((e) => e.source === "client") ? "client" : "server";
  const looked = frame >= 0 ? lived.slice(frame + 1) : lived;
  let issue = "Nothing logged";
  let pick: Ev | null = null;
  for (const [name, matches] of ISSUES) {
    const found = looked.filter(matches);
    if (found.length > 0) { issue = name; pick = found[found.length - 1]; break; }
  }
  const videoEnd = frame < 0 ? null : FAILURES.has(issue) ? "failure_recorded" : issue === "Nothing logged" ? "no_issues" : "issues";
  if (!pick) return [reached, videoEnd, issue, null, null, null, null].map(String);
  const p = pick.payload ?? {};
  const own = str(p.errorText) ?? str(p.reason) ?? str(p.state);
  const said = pick.message !== null && pick.message !== nameOf(pick) ? pick.message.replace(/\d{1,3}(?:\.\d{1,3}){3}:\d+/g, "<addr>") : null;
  return [reached, videoEnd, issue, nameOf(pick), str(p.errorCode) ?? str(p.code), own ?? said, str(p.stage)].map(String);
}

function stepOf(flow: string[], step: Step): boolean {   // Whether a connection's flow is in a step, restated in JS (same meaning as STEPS). Called by verifyRange
  const [reached, videoEnd] = flow;
  if (step === "no_video") return reached !== "video";
  if (step.startsWith("video/")) return videoEnd === step.slice("video/".length);
  return reached === step;
}

async function independent(range: Range) {   // Builds every number's set of connection IDs from raw rows in JS. Called by verifyRange
  const { rows: conns } = await db.query<{ id: string; first: Date }>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, min(recorded_at) AS first
    FROM ${SOURCE_TABLE} WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now() GROUP BY session_id, connection_id`);
  const from = range.from ? Date.parse(range.from + "T00:00:00Z") : -Infinity;
  const to = range.to ? Date.parse(range.to + "T00:00:00Z") + 86_400_000 : Infinity;
  const scope = new Set(conns.filter((c) => c.first.getTime() >= from && c.first.getTime() < to).map((c) => c.id));

  const { rows: wins } = await db.query<{ id: string }>(`
    SELECT DISTINCT session_id::STRING || '/' || connection_id::STRING AS id FROM ${SOURCE_TABLE}
    WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now() AND coalesce(payload->>'event', event_type::STRING) = 'pipeline.connect.success'`);
  const connected = new Set(wins.map((w) => w.id).filter((id) => scope.has(id)));

  const { rows: errs } = await db.query<{ id: string; payload: Record<string, unknown> | null; event_type: string }>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, payload, event_type::STRING AS event_type
    FROM ${SOURCE_TABLE} WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()`);
  const signatures = new Map<string, { event: string; code: string | null; text: string | null; category: string; ids: Set<string>; events: number }>();
  const categories = new Map<string, Set<string>>();
  const groups = new Map<string, Set<string>>();   // [category, event] -> connections
  for (const e of errs) {
    if (!scope.has(e.id)) continue;
    const p = e.payload ?? {};
    const event = str(p.event) ?? e.event_type;
    const code = str(p.errorCode) ?? str(p.code);
    const text = str(p.errorText) ?? str(p.reason) ?? str(p.state);
    if (code === "" || text === "") { failures++; console.log(`  FAIL empty code/text on ${event}`); }
    const category = categoryOf(str(p.category), text);
    const key = JSON.stringify([event, code, text]);
    const sig = signatures.get(key) ?? { event, code, text, category, ids: new Set<string>(), events: 0 };
    if (sig.category !== category) { failures++; console.log(`  FAIL signature in two categories: ${key}`); }
    sig.ids.add(e.id);
    sig.events++;
    signatures.set(key, sig);
    categories.set(category, (categories.get(category) ?? new Set()).add(e.id));
    const groupKey = JSON.stringify([category, event]);
    groups.set(groupKey, (groups.get(groupKey) ?? new Set()).add(e.id));
  }

  const { rows: unlinked } = await db.query<{ events: string; sessions: string }>(`
    SELECT count(*) AS events, count(DISTINCT session_id) AS sessions FROM ${SOURCE_TABLE}
    WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NULL
      AND recorded_at <= now() AND ($1::DATE IS NULL OR recorded_at >= $1::DATE::TIMESTAMPTZ) AND ($2::DATE IS NULL OR recorded_at < ($2::DATE + 1)::TIMESTAMPTZ)`, [range.from, range.to]);

  // Every connection's flow from its raw events in JS.
  const { rows: evs } = await db.query<Ev>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, source::STRING AS source, level::STRING AS level,
           (extract(epoch FROM recorded_at) * 1000000)::DECIMAL::INT8::STRING AS us, id::STRING AS eid, payload, event_type::STRING AS event_type, message
    FROM ${SOURCE_TABLE} WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()`);
  const perConn = new Map<string, Ev[]>();
  for (const e of evs) if (scope.has(e.id)) perConn.set(e.id, [...(perConn.get(e.id) ?? []), e]);
  const flows = new Map<string, string[]>();   // connection -> [reached, video_end, issue, event, code, text, stage]
  for (const [id, all] of perConn) flows.set(id, flowOf(all));
  return { scope, connected, signatures, categories, groups, flows, unlinked: unlinked[0] };
}

function split(ids: Set<string>, connected: Set<string>, outcome: Cohort["outcome"]): Set<string> {   // The connected / didn't connect part of a set. Called by verifyRange
  return outcome === "all" ? ids : new Set([...ids].filter((id) => connected.has(id) === (outcome === "connected")));
}

async function drillDown(range: Range, cohort: Cohort, expected: Set<string>, label: string) {   // Pages a drill-down to the end and checks count, duplicates and the exact IDs. Called by verifyRange
  const count = await countCohort(range, cohort);
  const seen: string[] = [];
  for (let page = 0; ; page++) {
    const rows = await listCohort(range, cohort, page);
    seen.push(...rows.map((r) => `${r.session_id}/${r.connection_id}`));
    if (rows.length < PAGE_SIZE) break;
  }
  const unique = new Set(seen);
  check(`${label} drill-down count`, count, expected.size);
  check(`${label} drill-down rows`, seen.length, expected.size);
  check(`${label} drill-down duplicates`, seen.length - unique.size, 0);
  check(`${label} drill-down IDs not expected`, [...unique].filter((id) => !expected.has(id)).length, 0);
}

async function verifyRange(range: Range) {   // Every number on the page for one date range, then every drill-down. Called by main
  console.log(`\n=== Range ${range.from ?? "start"} to ${range.to ?? "end"}`);
  const ind = await independent(range);
  const [overview, signatures, categories, unlinked, flow] = await Promise.all([getOverview(range), getSignatures(range), getCategories(range), getUnlinkedErrors(range), getFlow(range)]);

  check("total", overview.total, ind.scope.size);
  check("connected", overview.connected, ind.connected.size);
  check("unlinked events", unlinked.events, ind.unlinked.events);
  check("unlinked sessions", unlinked.sessions, ind.unlinked.sessions);

  // The flow: every (step, issue, row) count, every step and issue total, the sums, and every drill-down
  const key = (parts: unknown[]) => JSON.stringify(parts.map(String));
  const byRow = new Map<string, Set<string>>();
  for (const [id, f] of ind.flows) byRow.set(key(f), (byRow.get(key(f)) ?? new Set()).add(id));
  check("flow: rows", flow.length, byRow.size);
  check("flow: rows add up to total", flow.reduce((sum, row) => sum + Number(row.total), 0), ind.scope.size);
  for (const row of flow) {
    const parts = [row.reached, row.video_end, row.issue, row.issue_event, row.issue_code, row.issue_text, row.issue_stage];
    check(`flow row ${key(parts)}`, row.total, (byRow.get(key(parts)) ?? new Set<string>()).size);
  }
  // Every issue row as the page opens it: a step (how far it got, or how its video went), an issue and its [event, code, text, stage]
  const opened = new Map<string, Set<string>>();
  for (const [id, f] of ind.flows) {
    const step = f[0] === "video" ? `video/${f[1]}` : f[0];
    const rowKey = JSON.stringify([step, f[2], f.slice(3)]);
    opened.set(rowKey, (opened.get(rowKey) ?? new Set()).add(id));
  }
  for (const [rowKey, ids] of opened) {
    const [step, issue, rowParts] = JSON.parse(rowKey) as [Step, string, string[]];
    const row = JSON.stringify(rowParts.map((part) => (part === "null" ? null : part)));
    await drillDown(range, { kind: "flow", step, issue, row, outcome: "all" }, ids, `flow row ${rowKey}`);
  }
  const stepIds = (step: Step) => new Set([...ind.flows].filter(([, f]) => stepOf(f, step)).map(([id]) => id));
  for (const step of Object.keys(STEPS) as Step[]) {
    const ids = stepIds(step);
    await drillDown(range, { kind: "flow", step, outcome: "all" }, ids, `step ${step}`);
    const issues = new Map<string, Set<string>>();
    for (const id of ids) issues.set(ind.flows.get(id)![2], (issues.get(ind.flows.get(id)![2]) ?? new Set()).add(id));
    for (const [issue, issueIds] of issues) await drillDown(range, { kind: "flow", step, issue, outcome: "all" }, issueIds, `step ${step} · ${issue}`);
    console.log(`  [flow] ${step} ${ids.size} = ${[...issues].map(([issue, s]) => `${issue} ${s.size}`).join(" + ")}`);
  }
  check("server + client + ice + video = total", ["server", "client", "ice", "video"].reduce((n, s) => n + stepIds(s as Step).size, 0), ind.scope.size);
  check("video = no issues + issues + failure recorded", ["video/no_issues", "video/issues", "video/failure_recorded"].reduce((n, s) => n + stepIds(s as Step).size, 0), stepIds("video").size);

  // Categories: distinct connections, never the sum of children
  for (const name of CATEGORIES) {
    const ids = ind.categories.get(name) ?? new Set<string>();
    const row = categories.find((c) => c.category === name);
    check(`${name} total`, row?.total ?? 0, ids.size);
    check(`${name} connected`, row?.connected ?? 0, split(ids, ind.connected, "connected").size);
    check(`${name} didn't connect`, row?.not_connected ?? 0, split(ids, ind.connected, "not_connected").size);
  }
  check("category count", categories.length, ind.categories.size);

  // Signatures: every one present, counts equal, repeats collapsed
  check("signature count", signatures.length, ind.signatures.size);
  for (const sig of ind.signatures.values()) {
    const row = signatures.find((s) => s.event === sig.event && s.code === sig.code && s.text === sig.text);
    const label = `${sig.event} ${sig.code ?? ""} ${sig.text ?? ""}`.trim();
    if (!row) { failures++; console.log(`  FAIL missing signature ${label}`); continue; }
    check(`${label} category`, row.category, sig.category);
    check(`${label} total`, row.total, sig.ids.size);
    check(`${label} connected`, row.connected, split(sig.ids, ind.connected, "connected").size);
    check(`${label} didn't connect`, row.not_connected, split(sig.ids, ind.connected, "not_connected").size);
  }

  // Event groups (e.g. pipeline.connect.failure): distinct connections across their code/text rows, never the sum
  const groups = await getGroups(range);
  check("group count", groups.length, ind.groups.size);
  for (const [groupKey, ids] of ind.groups) {
    const [category, event] = JSON.parse(groupKey);
    const row = groups.find((g) => g.category === category && g.event === event);
    check(`group ${groupKey} total`, row?.total ?? 0, ids.size);
    for (const outcome of ["all", "connected", "not_connected"] as const) await drillDown(range, { kind: "group", key: groupKey, outcome }, split(ids, ind.connected, outcome), `group ${groupKey} ${outcome}`);
  }

  // Drill-downs: the total, every category and every signature, all three outcomes
  for (const outcome of ["all", "connected", "not_connected"] as const) {
    await drillDown(range, { kind: "all", outcome }, split(ind.scope, ind.connected, outcome), `total ${outcome}`);
    for (const name of CATEGORIES) {
      if (ind.categories.has(name)) await drillDown(range, { kind: "category", category: name, outcome }, split(ind.categories.get(name)!, ind.connected, outcome), `${name} ${outcome}`);
    }
    for (const sig of ind.signatures.values()) {
      await drillDown(range, { kind: "signature", signature: { event: sig.event, code: sig.code, text: sig.text }, outcome }, split(sig.ids, ind.connected, outcome), `${sig.event} ${sig.text ?? ""} ${outcome}`);
    }
  }
  console.log(`Total ${overview.total} · ${flow.length} flow rows, every step, issue, row, category, group and signature checked, drill-downs paged to the end.`);
}

async function main() {   // Runs the checks for all data and for one sub-range, then exits with the result. Called when the script starts
  await db.connect();
  await verifyRange({ from: null, to: null });
  await verifyRange({ from: "2026-10-01", to: "2026-10-10" });
  await db.end();
  await closePool();
  console.log(failures === 0 ? "\nPASS: every number matches its independent count." : `\nFAIL: ${failures} mismatches.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
