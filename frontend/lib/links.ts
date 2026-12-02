// links.ts: the URL holds everything (dates, which drill-down is open, which connection). Used by app/page.tsx, every component that links, and backend/verify.ts.

import { END_REASONS, PERIODS, type Cohort, type EndReason, type Period, type Range } from "../../backend/queries.ts";

// What the side sheet shows: a list of connections (list + its filter + page) and/or one connection (sess + conn + epage). Empty = closed.
export type View = {
  list?: Cohort["kind"];
  video?: "yes" | "no";        // list=video: video started or not
  reason?: EndReason;          // list=video: how it ended
  cause?: string;              // list=cause: the error category that ended it
  after?: "video";             // list=cause: only after video started
  pattern?: string;            // list=pattern
  cat?: string;                // list=category
  sig?: string;                // list=category: one signature
  period?: Period;             // list=category: one period
  day?: string;                // list=day: "YYYY-MM-DD"
  page?: number;
  sess?: string;
  conn?: string;
  epage?: number;
};

const LISTS: readonly Cohort["kind"][] = ["all", "video", "cause", "pattern", "rejoin", "category", "day"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: string | undefined): value is string {   // True for a full UUID; checked before an ID from the URL reaches SQL. Called by components/Sheet.tsx
  return value !== undefined && UUID.test(value);
}

function realDay(value: unknown): string | null {   // A real "YYYY-MM-DD" day, else null (2026-02-31 does not read back the same). Called by readRange and readView
  if (typeof value !== "string" || !DAY.test(value)) return null;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function readRange(params: Record<string, string | string[] | undefined>): Range {   // The from/to days from the URL; anything that isn't a real day is ignored. Called by app/page.tsx
  return { from: realDay(params.from), to: realDay(params.to) };
}

export function readView(params: Record<string, string | string[] | undefined>): View {   // The sheet state from the URL, keeping only known values, single values and whole page numbers. Called by app/page.tsx
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);   // A single text value from the URL, else undefined
  const page = (key: string) => (text(key) && /^\d{1,6}$/.test(text(key)!) ? Number(text(key)) : undefined);   // A whole page number from the URL, else undefined
  const video = text("video");
  return {
    list: LISTS.find((name) => name === text("list")),
    video: video === "yes" || video === "no" ? video : undefined,
    reason: END_REASONS.find((name) => name === text("reason")),
    cause: text("cause"), after: text("after") === "video" ? "video" : undefined,
    pattern: text("pattern"), cat: text("cat"), sig: text("sig"),
    period: PERIODS.find((name) => name === text("period")),
    day: realDay(text("day")) ?? undefined,
    page: page("page"), sess: text("sess"), conn: text("conn"), epage: page("epage"),
  };
}

export function toCohort(view: View): Cohort | null {   // The cohort a drill-down URL asks for, or null if the URL is incomplete. Called by components/Sheet.tsx
  if (view.list === "all") return { kind: "all" };
  if (view.list === "video" && view.video) return { kind: "video", started: view.video === "yes", reason: view.reason };
  if (view.list === "cause" && view.cause) return { kind: "cause", cause: view.cause, afterVideo: view.after === "video" || undefined };
  if (view.list === "pattern" && view.pattern !== undefined) return { kind: "pattern", pattern: view.pattern };
  if (view.list === "rejoin") return { kind: "rejoin" };
  if (view.list === "category" && view.cat) return { kind: "category", category: view.cat, signature: view.sig, period: view.period };
  if (view.list === "day" && view.day) return { kind: "day", day: view.day };
  return null;
}

export function cohortView(cohort: Cohort): View {   // The URL part that opens a cohort's drill-down. Called by every component that links to connections
  if (cohort.kind === "video") return { list: "video", video: cohort.started ? "yes" : "no", reason: cohort.reason };
  if (cohort.kind === "cause") return { list: "cause", cause: cohort.cause, after: cohort.afterVideo ? "video" : undefined };
  if (cohort.kind === "pattern") return { list: "pattern", pattern: cohort.pattern };
  if (cohort.kind === "category") return { list: "category", cat: cohort.category, sig: cohort.signature, period: cohort.period };
  if (cohort.kind === "day") return { list: "day", day: cohort.day };
  return { list: cohort.kind };
}

export function href(range: Range, view: View = {}): { pathname: "/"; query: Record<string, string> } {   // A dashboard link with these dates and sheet state (unset parts and page 0 left out). Called by every link on the page
  const parts: Record<string, string | number | null | undefined> = { from: range.from, to: range.to, ...view };
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(parts)) {
    if (value === undefined || value === null) continue;
    if ((key === "page" || key === "epage") && value === 0) continue;
    query[key] = String(value);
  }
  return { pathname: "/", query };
}

export function hrefString(range: Range, view: View = {}): string {   // The same link as text, for the Escape key's router.push. Called by components/Sheet.tsx
  const query = new URLSearchParams(href(range, view).query).toString();
  return query ? `/?${query}` : "/";
}
