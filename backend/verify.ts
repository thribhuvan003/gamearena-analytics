// verify.ts (npm run verify): recomputes every dashboard number from the RAW telemetry (raw rows + plain JS sets, not the pipeline) and checks it against backend/queries.ts (the pipeline's tables),
// including every drill-down paged to the end. Prints the numbers and signatures; exits 1 on any mismatch.

import pg from "pg";
import {
  CATEGORIES, SERVER_ONLY, UNCATEGORIZED, closePool, countCohort, getCategories, getBreakdown, getGroups, getOverview, getSignatures, getUnlinkedErrors, listCohort, PAGE_SIZE,
  type Cohort, type Range,
} from "./queries.ts";

// Its own connection to the SOURCE database (the raw telemetry), so nothing here goes through the pipeline or its tables.
const EVENTS_TABLE = process.env.ANALYTICS_EVENTS_TABLE ?? "gamearena_analytics.public.session_telemetry_events";
if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){2}$/.test(EVENTS_TABLE)) throw new Error("ANALYTICS_EVENTS_TABLE must be database.schema.table");
const [SOURCE_DATABASE, ...tableParts] = EVENTS_TABLE.split(".");
const SOURCE_TABLE = tableParts.join(".");
const db = new pg.Client({ host: process.env.ANALYTICS_DB_HOST ?? "127.0.0.1", port: Number(process.env.ANALYTICS_DB_PORT ?? 26257), database: SOURCE_DATABASE, user: process.env.ANALYTICS_DB_USER ?? "root" });
let failures = 0;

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

async function independent(range: Range) {   // Builds every cohort's set of connection IDs from raw rows in JS. Called by verifyRange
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

  const { rows: errs } = await db.query<{ id: string; payload: Record<string, unknown> | null; event_type: string; us: string; eid: string }>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, payload, event_type::STRING AS event_type,
           (extract(epoch FROM recorded_at) * 1000000)::DECIMAL::INT8::STRING AS us, id::STRING AS eid
    FROM ${SOURCE_TABLE} WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NOT NULL AND recorded_at <= now()`);
  const str = (v: unknown) => (v === undefined || v === null ? null : String(v));   // A payload value as text, or null when missing (as ->> returns it)
  const signatures = new Map<string, { event: string; code: string | null; text: string | null; category: string; ids: Set<string>; events: number }>();
  const categories = new Map<string, Set<string>>();
  const groups = new Map<string, Set<string>>();   // [category, event] -> connections
  const withErrors = new Set<string>();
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
    withErrors.add(e.id);
  }

  const { rows: unlinked } = await db.query<{ events: string; sessions: string }>(`
    SELECT count(*) AS events, count(DISTINCT session_id) AS sessions FROM ${SOURCE_TABLE}
    WHERE level = 'error' AND connection_role = 'client' AND connection_id IS NULL
      AND recorded_at <= now() AND ($1::DATE IS NULL OR recorded_at >= $1::DATE::TIMESTAMPTZ) AND ($2::DATE IS NULL OR recorded_at < ($2::DATE + 1)::TIMESTAMPTZ)`, [range.from, range.to]);
  // Didn't connect: each connection's deciding event from raw rows in JS: its last error; else, before its last client_disconnected,
  // its last warning, else the last event the client sent; else the no-app-events group. Plus each connection's first-to-last seconds.
  // recorded_at as whole microseconds: a JS Date keeps only milliseconds, and events 40 µs apart must not tie.
  const notConnected = [...scope].filter((id) => !connected.has(id));
  const { rows: evs } = await db.query<{ id: string; source: string; level: string; us: string; eid: string; payload: Record<string, unknown> | null; event_type: string; message: string | null }>(`
    SELECT session_id::STRING || '/' || connection_id::STRING AS id, source::STRING AS source, level::STRING AS level,
           (extract(epoch FROM recorded_at) * 1000000)::DECIMAL::INT8::STRING AS us, id::STRING AS eid, payload, event_type::STRING AS event_type, message
    FROM ${SOURCE_TABLE} WHERE connection_role = 'client' AND connection_id = ANY($1::UUID[]) AND recorded_at <= now()`, [notConnected.map((id) => id.split("/")[1])]);
  const later = (x: (typeof evs)[number], y: (typeof evs)[number]) => BigInt(x.us) > BigInt(y.us) || (x.us === y.us && x.eid > y.eid);   // True when x comes after y (time, then id)
  const perConn = new Map<string, (typeof evs)[number][]>();
  for (const e of evs) perConn.set(e.id, [...(perConn.get(e.id) ?? []), e]);
  const decided = new Map<string, Set<string>>();         // [group, event, code, text, level, stage] -> connections
  const decidedGroups = new Map<string, Set<string>>();   // group -> connections
  const seconds = new Map<string, number>();              // connection -> first-to-last-event seconds
  type Ev = (typeof evs)[number];
  const nameOf = (e: Ev) => str(e.payload?.event) ?? e.event_type;   // payload.event, else event_type
  const last = (list: Ev[]) => list.reduce((best, e) => (later(e, best) ? e : best));   // the latest event of a non-empty list
  for (const id of notConnected) {
    const all = perConn.get(id) ?? [];
    const first = all.reduce((best, e) => (later(best, e) ? e : best));
    seconds.set(id, Number(BigInt(last(all).us) - BigInt(first.us)) / 1e6);
    const errors = all.filter((e) => e.level === "error");
    const ends = all.filter((e) => nameOf(e) === "client_disconnected");
    const end = ends.length > 0 ? last(ends) : null;
    const before = end ? all.filter((e) => later(end, e)) : all;
    const warnings = before.filter((e) => e.level === "warn");
    const client = before.filter((e) => e.source === "client");
    const pool = errors.length > 0 ? errors : warnings.length > 0 ? warnings : client;
    const pick = pool.length > 0 ? last(pool) : end ?? last(all);
    const p = pick.payload ?? {};
    const own = str(p.errorText) ?? str(p.reason) ?? str(p.state);
    const said = pick.message !== null && pick.message !== nameOf(pick) ? pick.message.replace(/\d{1,3}(?:\.\d{1,3}){3}:\d+/g, "<addr>") : null;
    const text = errors.length > 0 ? own : own ?? said;
    const category = categoryOf(str(p.category), text);
    const group = pool.length === 0 ? SERVER_ONLY : errors.length === 0 && category === "Other application errors" ? UNCATEGORIZED : category;
    const key = JSON.stringify([group, nameOf(pick), str(p.errorCode) ?? str(p.code), text, pick.level, str(p.stage)]);
    decided.set(key, (decided.get(key) ?? new Set()).add(id));
    decidedGroups.set(group, (decidedGroups.get(group) ?? new Set()).add(id));
  }
  // Every connection with errors, under its last error (time, then id): the breakdown behind With errors / Connected despite errors / Didn't connect, with errors.
  const lastError = new Map<string, (typeof errs)[number]>();
  for (const e of errs) {
    const best = lastError.get(e.id);
    if (scope.has(e.id) && (!best || BigInt(e.us) > BigInt(best.us) || (e.us === best.us && e.eid > best.eid))) lastError.set(e.id, e);
  }
  const errorKeys = new Map<string, string>();   // connection -> [category, event, code, text, "error", stage]
  for (const [id, e] of lastError) {
    const p = e.payload ?? {};
    const text = str(p.errorText) ?? str(p.reason) ?? str(p.state);
    errorKeys.set(id, JSON.stringify([categoryOf(str(p.category), text), str(p.event) ?? e.event_type, str(p.errorCode) ?? str(p.code), text, "error", str(p.stage)]));
  }
  return { scope, connected, withErrors, signatures, categories, groups, notConnected: new Set(notConnected), decided, decidedGroups, seconds, errorKeys, unlinked: unlinked[0] };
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
  const notConnected = split(ind.scope, ind.connected, "not_connected");

  // Summary cards
  check("total", overview.total, ind.scope.size);
  check("connected", overview.connected, ind.connected.size);
  check("didn't connect", overview.not_connected, notConnected.size);
  check("with errors", overview.with_errors, ind.withErrors.size);
  check("errors connected", overview.errors_connected, split(ind.withErrors, ind.connected, "connected").size);
  check("errors didn't connect", overview.errors_not_connected, split(ind.withErrors, ind.connected, "not_connected").size);
  check("didn't connect, no error logged", overview.no_errors_not_connected, [...notConnected].filter((id) => !ind.withErrors.has(id)).length);
  check("didn't connect = logged an error + no error logged", Number(overview.errors_not_connected) + Number(overview.no_errors_not_connected), notConnected.size);
  check("total = connected + didn't connect", Number(overview.connected) + Number(overview.not_connected), overview.total);
  check("errors = connected + didn't connect", Number(overview.errors_connected) + Number(overview.errors_not_connected), overview.with_errors);
  console.log(`Summary: total ${overview.total} · connected ${overview.connected} · didn't connect ${overview.not_connected} · with errors ${overview.with_errors} (connected ${overview.errors_connected}, didn't connect ${overview.errors_not_connected})`);
  check("unlinked events", unlinked.events, ind.unlinked.events);
  check("unlinked sessions", unlinked.sessions, ind.unlinked.sessions);
  console.log(`Not counted (no connection ID): ${unlinked.events} error events in ${unlinked.sessions} sessions`);

  // Categories: distinct connections, never the sum of children
  for (const name of CATEGORIES) {
    const ids = ind.categories.get(name) ?? new Set<string>();
    const row = categories.find((c) => c.category === name);
    check(`${name} total`, row?.total ?? 0, ids.size);
    check(`${name} connected`, row?.connected ?? 0, split(ids, ind.connected, "connected").size);
    check(`${name} didn't connect`, row?.not_connected ?? 0, split(ids, ind.connected, "not_connected").size);
    const childSum = signatures.filter((s) => s.category === name).reduce((sum, s) => sum + Number(s.total), 0);
    if (ids.size > 0) console.log(`${name}: ${row?.total} distinct (${row?.connected} connected, ${row?.not_connected} didn't) · sum of its signatures would be ${childSum}`);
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
    console.log(`  [${sig.category}] ${sig.event} | ${sig.code ?? "-"} | ${sig.text ?? "-"} → total ${row.total}, connected ${row.connected}, didn't connect ${row.not_connected} (${sig.events} events)`);
  }

  // Event groups (e.g. pipeline.connect.failure): distinct connections across their code/text rows, never the sum
  const groups = await getGroups(range);
  check("group count", groups.length, ind.groups.size);
  for (const [key, ids] of ind.groups) {
    const [category, event] = JSON.parse(key);
    const row = groups.find((g) => g.category === category && g.event === event);
    check(`group ${key} total`, row?.total ?? 0, ids.size);
    check(`group ${key} connected`, row?.connected ?? 0, split(ids, ind.connected, "connected").size);
    check(`group ${key} didn't connect`, row?.not_connected ?? 0, split(ids, ind.connected, "not_connected").size);
    const texts = [...ind.signatures.values()].filter((sig) => sig.category === category && sig.event === event);
    console.log(`  [group] ${key} → total ${row?.total}, connected ${row?.connected}, didn't connect ${row?.not_connected} · ${texts.length} texts, their sum ${texts.reduce((n, t) => n + t.ids.size, 0)}`);
    for (const outcome of ["all", "connected", "not_connected"] as const) await drillDown(range, { kind: "group", key, outcome }, split(ids, ind.connected, outcome), `group ${key} ${outcome}`);
  }

  // Didn't-connect breakdown: every connection in exactly one row; rows and categories add up to the card
  const breakdown = await getBreakdown(range);
  const norm = (key: string) => JSON.stringify(JSON.parse(key));   // the database prints JSON with spaces; compare values, not spacing
  check("breakdown: rows add up to didn't connect", breakdown.reduce((sum, row) => sum + Number(row.total), 0), overview.not_connected);
  check("breakdown: row count", breakdown.length, ind.decided.size);
  for (const [key, ids] of ind.decided) {
    const row = breakdown.find((r) => norm(r.key) === key);
    check(`breakdown row ${key}`, row?.total ?? 0, ids.size);
    if (row) await drillDown(range, { kind: "decided", key: row.key, outcome: "not_connected" }, ids, `breakdown row ${key}`);
  }
  for (const [group, ids] of ind.decidedGroups) {
    const total = breakdown.find((r) => r.grp === group)?.group_total ?? 0;
    check(`breakdown ${group} total`, total, ids.size);
    console.log(`  [didn't connect] ${group}: ${total}`);
    await drillDown(range, { kind: "decided_group", group, outcome: "not_connected" }, ids, `breakdown ${group}`);
  }
  console.log(`Didn't connect ${overview.not_connected} = ${[...ind.decidedGroups].map(([g, ids]) => `${g} ${ids.size}`).join(" + ")}`);

  // The split: each side's breakdown adds up to its card line, every row matches, its median matches, and each group opens to exactly its connections
  const median = (values: number[]) => {   // The middle value, or the mean of the two middle ones (as percentile_cont). Called for each breakdown row
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  // With errors (all / connected / didn't connect): each connection once under its last error; rows and groups add up to the card and open to exactly their connections
  for (const outcome of ["all", "connected", "not_connected"] as const) {
    const side = split(ind.withErrors, ind.connected, outcome);
    const rows = await getBreakdown(range, "error", outcome);
    check(`with errors ${outcome}: rows add up`, rows.reduce((sum, row) => sum + Number(row.total), 0), side.size);
    const byKey = new Map<string, Set<string>>();
    for (const id of side) byKey.set(ind.errorKeys.get(id)!, (byKey.get(ind.errorKeys.get(id)!) ?? new Set()).add(id));
    check(`with errors ${outcome}: row count`, rows.length, byKey.size);
    const byGroup = new Map<string, Set<string>>();
    for (const [key, ids] of byKey) {
      const row = rows.find((r) => norm(r.key) === key);
      check(`with errors ${outcome} row ${key}`, row?.total ?? 0, ids.size);
      if (row) await drillDown(range, { kind: "decided", key: row.key, outcome }, ids, `with errors ${outcome} row ${key}`);
      const group = JSON.parse(key)[0] as string;
      byGroup.set(group, new Set([...(byGroup.get(group) ?? []), ...ids]));
    }
    for (const [group, ids] of byGroup) {
      check(`with errors ${outcome} ${group} total`, rows.find((r) => r.grp === group)?.group_total ?? 0, ids.size);
      await drillDown(range, { kind: "decided_group", group, logged: "error", outcome }, ids, `with errors ${outcome} ${group}`);
    }
    console.log(`  [with errors] ${outcome} ${side.size} = ${[...byGroup].map(([g, ids]) => `${g} ${ids.size}`).join(" + ")}`);
  }

  // Didn't connect, no error logged: its breakdown adds up to the card line, every row and its median match, and each group opens to exactly its connections
  const quiet = new Set([...notConnected].filter((id) => !ind.withErrors.has(id)));
  const quietRows = await getBreakdown(range, "none");
  check("no error logged: rows add up", quietRows.reduce((sum, row) => sum + Number(row.total), 0), quiet.size);
  const quietGroups = new Map<string, Set<string>>();
  for (const [key, ids] of ind.decided) {
    const mine = new Set([...ids].filter((id) => quiet.has(id)));
    if (mine.size === 0) continue;
    const row = quietRows.find((r) => norm(r.key) === key);
    check(`no error logged row ${key}`, row?.total ?? 0, mine.size);
    check(`no error logged row ${key} median`, Math.abs(Number(row?.median_seconds) - median([...mine].map((id) => ind.seconds.get(id)!))) < 0.051, true);
    const group = JSON.parse(key)[0] as string;
    quietGroups.set(group, new Set([...(quietGroups.get(group) ?? []), ...mine]));
  }
  for (const [group, ids] of quietGroups) {
    check(`no error logged ${group} total`, quietRows.find((r) => r.grp === group)?.group_total ?? 0, ids.size);
    await drillDown(range, { kind: "decided_group", group, logged: "none", outcome: "not_connected" }, ids, `no error logged ${group}`);
  }
  await drillDown(range, { kind: "no_errors", outcome: "not_connected" }, quiet, "no error logged, all");
  console.log(`  [no error logged] ${quiet.size} = ${[...quietGroups].map(([g, ids]) => `${g} ${ids.size}`).join(" + ")}`);

  // Drill-downs: every clickable number
  const outcomes: Cohort["outcome"][] = ["all", "connected", "not_connected"];
  for (const outcome of outcomes) {
    await drillDown(range, { kind: "all", outcome }, split(ind.scope, ind.connected, outcome), `summary ${outcome}`);
    await drillDown(range, { kind: "errors", outcome }, split(ind.withErrors, ind.connected, outcome), `errors ${outcome}`);
    for (const name of CATEGORIES) {
      if (ind.categories.has(name)) await drillDown(range, { kind: "category", category: name, outcome }, split(ind.categories.get(name)!, ind.connected, outcome), `${name} ${outcome}`);
    }
    for (const sig of ind.signatures.values()) {
      await drillDown(range, { kind: "signature", signature: { event: sig.event, code: sig.code, text: sig.text }, outcome }, split(sig.ids, ind.connected, outcome), `${sig.event} ${sig.text ?? ""} ${outcome}`);
    }
  }
  console.log("Drill-downs checked: every summary, category and signature number, all three outcomes, paged to the end.");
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
