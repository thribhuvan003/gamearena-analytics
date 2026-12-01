// links.ts: the URL holds everything (dates, which drill-down is open, which connection). Used by app/page.tsx and every component that links.

import { CATEGORIES, STEPS, type Category, type Cohort, type Outcome, type Range, type Step } from "@backend/queries";

// What the side sheet shows: a flow step's issues (list=step), a list of connections (list + its filter + page), and/or one connection (sess + conn + epage). Empty = closed.
export type View = {
  list?: "all" | "category" | "signature" | "group" | "flow" | "step";
  out?: Outcome;
  cat?: string;
  ev?: string;
  code?: string;
  text?: string;
  key?: string;
  step?: Step;          // a flow step (list=step shows its issues; list=flow lists its connections)
  issue?: string;       // one issue inside the step
  row?: string;         // one issue row: JSON [event, code, text, stage]
  from?: "step";        // the list was opened from a step's issues, so Back returns there
  page?: number;
  sess?: string;
  conn?: string;
  epage?: number;
};

const LISTS = ["all", "category", "signature", "group", "flow", "step"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: string | undefined): value is string {   // True for a full UUID; checked before an ID from the URL reaches SQL. Called by components/Sheet.tsx
  return value !== undefined && UUID.test(value);
}

export function isStep(value: string | undefined): value is Step {   // True for a known flow step name. Called by readView
  return value !== undefined && Object.hasOwn(STEPS, value);
}

export function readRange(params: Record<string, string | string[] | undefined>): Range {   // The from/to days from the URL; anything that isn't a real day is ignored. Called by app/page.tsx
  const day = (value: unknown) => {   // A real "YYYY-MM-DD" day, else null (2026-02-31 does not read back the same). Called for from and to
    if (typeof value !== "string" || !DAY.test(value)) return null;
    const parsed = new Date(value + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
  };
  return { from: day(params.from), to: day(params.to) };
}

export function readView(params: Record<string, string | string[] | undefined>): View {   // The sheet state from the URL, keeping only single values and whole page numbers. Called by app/page.tsx
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);   // A single text value from the URL, else undefined
  const page = (key: string) => (text(key) && /^\d{1,6}$/.test(text(key)!) ? Number(text(key)) : undefined);   // A whole page number from the URL, else undefined
  const list = text("list");
  const out = text("out");
  const step = text("step");
  return {
    list: LISTS.find((name) => name === list),
    out: out === "connected" || out === "not_connected" ? out : "all",
    cat: text("cat"), ev: text("ev"), code: text("code"), text: text("text"), key: text("key"),
    step: isStep(step) ? step : undefined, issue: text("issue"), row: isRowKey(text("row")) ? text("row") : undefined,
    from: text("from") === "step" ? "step" : undefined,
    page: page("page"), sess: text("sess"), conn: text("conn"), epage: page("epage"),
  };
}

export function isGroupKey(key: string | undefined): key is string {   // True for JSON [known category, event text] (an error group key). Called by toCohort before the key reaches SQL
  try {
    const parsed: unknown = key === undefined ? null : JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 2 && (CATEGORIES as readonly unknown[]).includes(parsed[0]) && typeof parsed[1] === "string";
  } catch {
    return false;
  }
}

export function isRowKey(key: string | undefined): key is string {   // True for JSON [event, code, text, stage] (an issue row key, each text or null). Called by readView before the key reaches SQL
  try {
    const parsed: unknown = key === undefined ? null : JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 4 && parsed.every((part) => part === null || typeof part === "string");
  } catch {
    return false;
  }
}

export function toCohort(view: View): Cohort | null {   // The cohort a drill-down URL asks for, or null if the URL is incomplete. Called by components/Sheet.tsx
  const outcome = view.out ?? "all";
  if (view.list === "all") return { kind: "all", outcome };
  if (view.list === "flow") return view.step ? { kind: "flow", step: view.step, issue: view.issue, row: view.row, outcome } : null;
  if (view.list === "group") return isGroupKey(view.key) ? { kind: "group", key: view.key, outcome } : null;
  if (view.list === "category") return (CATEGORIES as readonly string[]).includes(view.cat ?? "") ? { kind: "category", category: view.cat as Category, outcome } : null;
  if (view.list === "signature" && view.ev) return { kind: "signature", signature: { event: view.ev, code: view.code ?? null, text: view.text ?? null }, outcome };
  return null;
}

export function cohortView(cohort: Cohort): View {   // The URL part that reopens a cohort's drill-down. Called by components/FlowCards.tsx, Sheet.tsx and ErrorCategories.tsx
  const out = cohort.outcome === "all" ? undefined : cohort.outcome;
  if (cohort.kind === "category") return { list: "category", cat: cohort.category, out };
  if (cohort.kind === "group") return { list: "group", key: cohort.key, out };
  if (cohort.kind === "flow") return { list: "flow", step: cohort.step, issue: cohort.issue, row: cohort.row, out };
  if (cohort.kind === "signature") return { list: "signature", ev: cohort.signature.event, code: cohort.signature.code ?? undefined, text: cohort.signature.text ?? undefined, out };
  return { list: cohort.kind, out };
}

export function href(range: Range, view: View = {}): { pathname: "/"; query: Record<string, string> } {   // A dashboard link with these dates and sheet state (unset parts and page 0 left out). Called by every link on the page
  const parts: Record<string, string | number | null | undefined> = { from: range.from, to: range.to, ...view };
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(parts)) {
    if (value === undefined || value === null) continue;
    if ((key === "page" || key === "epage") && value === 0) continue;
    if (key === "out" && value === "all") continue;
    query[key] = String(value);
  }
  return { pathname: "/", query };
}

export function hrefString(range: Range, view: View = {}): string {   // The same link as text, for the Escape key's router.push. Called by components/Sheet.tsx
  const query = new URLSearchParams(href(range, view).query).toString();
  return query ? `/?${query}` : "/";
}
