// verify.ts (npm run verify): recomputes every dashboard number from the RAW telemetry (raw rows + plain JS, not the pipeline) and checks it against backend/queries.ts (the pipeline's tables),
// including every drill-down paged to the end. Prints the numbers; exits 1 on any mismatch.

import pg from "pg";
import {
  CATEGORIES, PERIODS, closePool, getUnlinkedBreakdown, countCohort, getCategories, getGroups, getOverview, getPeriodErrors, getPeriods, getSignatures, getUnlinkedErrors, listCohort, PAGE_SIZE,
  type Category, type Cohort, type Period, type Range,
} from "./queries.ts";
import { cohortView, href, readRange, readView, toCohort } from "../frontend/lib/links.ts";

// Its own connection to the SOURCE database (the raw telemetry), so nothing here goes through the pipeline or its tables.
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");
const [SOURCE_DATABASE, ...tableParts] = EVENTS_TABLE.split(".");
const SOURCE_TABLE = tableParts.join(".");
const db = new pg.Client({ host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1", port: Number(process.env.ANALYTICS_DB_PORT ?? 26257), database: SOURCE_DATABASE, user: process.env.ANALYTICS_DB_USER ?? "root", password: process.env.ANALYTICS_DB_PASSWORD, statement_timeout: 60000 });
let failures = 0;

type Ev = { id: string; source: string; message: string | null; level: string; us: string; eid: string; payload: Record<string, unknown> | null; event_type: string };
const str = (v: unknown) => (v === undefined || v === null ? null : String(v));   // A payload value as text, or null when missing (as ->> returns it)
const nameOf = (e: Ev) => str(e.payload?.event) ?? e.event_type;                 // payload.event, else event_type
const later = (x: Ev, y: Ev) => BigInt(x.us) > BigInt(y.us) || (x.us === y.us && x.eid > y.eid);   // True when x comes after y (microseconds, then id)

function check(label: string, actual: unknown, expected: unknown) {   // Records one comparison; prints only mismatches. Called by every check below
  if (String(actual) !== String(expected)) {
    failures++;
    console.log(`  FAIL ${label}: dashboard ${actual}, independent ${expected}`);
  }
}

function categoryOf(category: string | null, text: string | null): Category {   // The category rule restated in JS (same spec, separate code). Called by independent
  const t = text ?? "";
  if (category === "webrtc" || category === "ice" || /\b(webrtc|ice|stun|turn)\b/i.test(t)) return "WebRTC";
  if (category === "ws" || /\bwebsocket\b/i.test(t)) return "WebSocket";
  if (category === "media" || /decod/i.test(t)) return "Media / decoding";
  return "Other application errors";
}

type Facts = { frame: boolean; disconnects: number; errors: { period: Period; key: string }[] };   // one connection: first frame recorded, how many disconnects, each error event's period and [event, code, text]

function factsOf(all: Ev[]): Facts {   // One connection's first frame, disconnects and error periods restated in JS from its raw events (time order, same rule as pipeline/rules.py period). Called by independent
  const ordered = [...all].sort((a, b) => (later(a, b) ? 1 : later(b, a) ? -1 : 0));
  const frame = ordered.findIndex((e) => e.source === "client" && nameOf(e) === "media.first_decode");
  const end = ordered.map(e => e.source === "system" ? nameOf(e) : null).lastIndexOf("client_disconnected");
  const errors = ordered.flatMap((e, i) => {
    if (e.level !== "error") return [];
    const period: Period = end >= 0 && i > end ? "after_disconnect" : frame < 0 ? "no_video" : i < frame ? "before_frame" : "after_frame";
    const p = e.payload ?? {};
    const text = str(p.errorText) ?? str(p.reason) ?? str(p.state) ?? (e.message !== nameOf(e) ? e.message : null);
    return [{ period, key: JSON.stringify([categoryOf(str(p.category), text), nameOf(e), str(p.errorCode) ?? str(p.code), text]) }];
  });
  return { frame: frame >= 0, disconnects: ordered.filter((e) => e.source === "system" && nameOf(e) === "client_disconnected").length, errors };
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
    WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now() AND source = 'client' AND coalesce(payload->>'event', event_type::STRING) = 'pipeline.connect.success'`);
  const connected = new Set(wins.map((w) => w.id).filter((id) => scope.has(id)));

  const { rows: errs } = await db.query<{ id: string; payload: Record<string, unknown> | null; event_type: string; message: string | null }>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, payload, event_type::STRING AS event_type, message
    FROM ${SOURCE_TABLE} WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()`);
  const signatures = new Map<string, { event: string; code: string | null; text: string | null; category: Category; ids: Set<string>; events: number }>();
  const categories = new Map<string, Set<string>>();
  const groups = new Map<string, Set<string>>();   // [category, event] -> connections
  for (const e of errs) {
    if (!scope.has(e.id)) continue;
    const p = e.payload ?? {};
    const event = str(p.event) ?? e.event_type;
    const code = str(p.errorCode) ?? str(p.code);
    const text = str(p.errorText) ?? str(p.reason) ?? str(p.state) ?? (e.message !== event ? e.message : null);
    const category = categoryOf(str(p.category), text);
    const key = JSON.stringify([category, event, code, text]);
    const sig = signatures.get(key) ?? { event, code, text, category, ids: new Set<string>(), events: 0 };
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
      AND recorded_at <= now() AND ($1::DATE IS NULL OR recorded_at >= ($1::DATE::TIMESTAMP AT TIME ZONE 'UTC')) AND ($2::DATE IS NULL OR recorded_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE 'UTC'))`, [range.from, range.to]);

  // Every connection's facts from its raw events in JS.
  const { rows: evs } = await db.query<Ev>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, source::STRING AS source, message, level::STRING AS level,
           (extract(epoch FROM recorded_at) * 1000000)::DECIMAL::INT8::STRING AS us, id::STRING AS eid, payload, event_type::STRING AS event_type
    FROM ${SOURCE_TABLE} WHERE connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()`);
  const perConn = new Map<string, Ev[]>();
  for (const e of evs) if (scope.has(e.id)) {
    const existing = perConn.get(e.id);
    if (existing) existing.push(e);
    else perConn.set(e.id, [e]);
  }
  const facts = new Map<string, Facts>();
  for (const [id, all] of perConn) facts.set(id, factsOf(all));
  return { scope, connected, signatures, categories, groups, facts, unlinked: unlinked[0] };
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
  const [overview, signatures, categories, unlinked] = await Promise.all([getOverview(range), getSignatures(range), getCategories(range), getUnlinkedErrors(range)]);

  check("total", overview.total, ind.scope.size);
  check("connected", overview.connected, ind.connected.size);
  check("unlinked events", unlinked.events, ind.unlinked.events);
  check("unlinked sessions", unlinked.sessions, ind.unlinked.sessions);

  // The cards: first frame recorded or not, disconnects, and every number's drill-down
  const ids = (keep: (f: Facts) => boolean) => new Set([...ind.facts].filter(([, f]) => keep(f)).map(([id]) => id));   // connections whose facts pass a test
  const withFrame = ids((f) => f.frame);
  const withErrors = ids((f) => f.errors.length > 0);
  check("connections with error-level events", overview.with_errors, withErrors.size);
  await drillDown(range, { kind: "errors", outcome: "all" }, withErrors, "connections with error-level events");
  const unlinkedRows = await getUnlinkedBreakdown(range);
  check("unlinked breakdown occurrences", unlinkedRows.reduce((sum, row) => sum + Number(row.events), 0), ind.unlinked.events);
  const several = ids((f) => f.disconnects > 1);
  const none = ids((f) => f.disconnects === 0);
  check("first video frame recorded", overview.first_frame, withFrame.size);
  check("first video frame not recorded", overview.no_first_frame, ind.scope.size - withFrame.size);
  check("disconnected more than once", overview.several_disconnects, several.size);
  check("no disconnect recorded", overview.no_disconnect, none.size);
  await drillDown(range, { kind: "frame", recorded: true, outcome: "all" }, withFrame, "first frame recorded");
  await drillDown(range, { kind: "frame", recorded: false, outcome: "all" }, ids((f) => !f.frame), "first frame not recorded");
  await drillDown(range, { kind: "disconnects", which: "several", outcome: "all" }, several, "disconnected more than once");
  await drillDown(range, { kind: "disconnects", which: "none", outcome: "all" }, none, "no disconnect recorded");

  // Errors by period: connections and error events per period, every (event, code, text) row in it, and every drill-down
  const periods = await getPeriods(range);
  for (const period of PERIODS) {
    const inPeriod = ids((f) => f.errors.some((e) => e.period === period));
    const row = periods.find((p) => p.period === period);
    check(`${period} connections`, row?.connections ?? 0, inPeriod.size);
    check(`${period} error events`, row?.events ?? 0, [...ind.facts.values()].reduce((n, f) => n + f.errors.filter((e) => e.period === period).length, 0));
    await drillDown(range, { kind: "period", period, outcome: "all" }, inPeriod, `${period} all`);
    const bySignature = new Map<string, Set<string>>();
    for (const [id, f] of ind.facts) for (const e of f.errors) if (e.period === period) bySignature.set(e.key, (bySignature.get(e.key) ?? new Set()).add(id));
    const rows = await getPeriodErrors(range, period);
    check(`${period} rows`, rows.length, bySignature.size);
    for (const [key, sigIds] of bySignature) {
      const [category, event, code, text] = JSON.parse(key) as [Category, string, string | null, string | null];
      const shown = rows.find((r) => r.category === category && r.event === event && r.code === code && r.text === text);
      check(`${period} ${key} connections`, shown?.connections ?? 0, sigIds.size);
      check(`${period} ${key} occurrences`, shown?.events ?? 0, [...ind.facts.values()].reduce((n, f) => n + f.errors.filter(e => e.period === period && e.key === key).length, 0));
      await drillDown(range, { kind: "period", period, signature: { category, event, code, text }, outcome: "all" }, sigIds, `${period} ${key}`);
    }
    console.log(`  [${period}] ${inPeriod.size} connections, ${bySignature.size} different errors`);
  }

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
    const row = signatures.find((s) => s.category === sig.category && s.event === sig.event && s.code === sig.code && s.text === sig.text);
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
      await drillDown(range, { kind: "signature", signature: { category: sig.category, event: sig.event, code: sig.code, text: sig.text }, outcome }, split(sig.ids, ind.connected, outcome), `${sig.event} ${sig.text ?? ""} ${outcome}`);
    }
  }
  console.log(`Total ${overview.total} · every card number, period row, category, group and signature checked, drill-downs paged to the end.`);
}

function verifyLinks() {   // Date/filter round trips and the category-aware signature links. Called by main before database checks
  const range = { from: "2026-10-01", to: "2026-10-10" };
  const cohort: Cohort = { kind: "period", period: "after_frame", signature: { category: "WebRTC", event: "ice.candidate.error", code: "701", text: "STUN binding request timed out." }, outcome: "all" };
  const link = href(range, { ...cohortView(cohort), origin: "period", page: 2 }).query;
  const view = readView(link);
  check("link start date", readRange(link).from, range.from);
  check("link end date", readRange(link).to, range.to);
  check("link back origin", view.origin, "period");
  check("link page", view.page, 2);
  const roundTrip = toCohort(view);
  check("link signature category", roundTrip?.kind === "period" ? roundTrip.signature?.category : null, "WebRTC");
  check("link signature code", roundTrip?.kind === "period" ? roundTrip.signature?.code : null, "701");
  check("link signature text", roundTrip?.kind === "period" ? roundTrip.signature?.text : null, "STUN binding request timed out.");
  check("link missing signature category rejected", toCohort(readView({ list: "signature", ev: "ice.candidate.error" })), null);
  check("link invalid date rejected", readRange({ from: "2026-02-31" }).from, null);
}

async function main() {   // Runs the checks for all data and for one sub-range, then exits with the result. Called when the script starts
  verifyLinks();
  await db.connect();
  await verifyRange({ from: null, to: null });
  await verifyRange({ from: "2026-10-01", to: "2026-10-10" });
  await db.end();
  await closePool();
  console.log(failures === 0 ? "\nPASS: every number matches its independent count." : `\nFAIL: ${failures} mismatches.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
