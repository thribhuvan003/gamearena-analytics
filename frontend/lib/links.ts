// links.ts: the URL holds everything (dates, which pathway node's list is open, which connection). Used by app/page.tsx, every component that links, and backend/verify.ts.

import { END_REASONS, type Cohort, type PathKey, type Range } from "../../backend/queries.ts";

// What the side sheet shows: a list of connections (list + its pathway node + page) and/or one connection (sess + conn + epage). Empty = closed.
export type View = {
  list?: Cohort["kind"];
  path?: string;               // list=path: the pathway node as JSON (PathKey)
  page?: number;
  sess?: string;
  conn?: string;
  epage?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: string | undefined): value is string {   // True for a full UUID; checked before an ID from the URL reaches SQL. Called by components/Sheet.tsx
  return value !== undefined && UUID.test(value);
}

function realDay(value: unknown): string | null {   // A real "YYYY-MM-DD" day, else null (2026-02-31 does not read back the same). Called by readRange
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
  const list = text("list");
  return {
    list: list === "all" || list === "path" ? list : undefined,
    path: text("path"),
    page: page("page"), sess: text("sess"), conn: text("conn"), epage: page("epage"),
  };
}

export function readPath(text: string | undefined): PathKey | null {   // A pathway node from the URL, or null unless it is exactly {video: boolean, and only known keys with text or null}. Called by toCohort before it reaches SQL
  try {
    const parsed: unknown = text === undefined ? null : JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const node = parsed as Record<string, unknown>;
    if (typeof node.video !== "boolean") return null;
    for (const [key, value] of Object.entries(node)) {
      if (key === "video") continue;
      if (!["reached", "reason", "group", "detail", "stage"].includes(key) || (value !== null && typeof value !== "string")) return null;
    }
    if (node.reason !== undefined && !(END_REASONS as readonly unknown[]).includes(node.reason)) return null;
    return node as PathKey;
  } catch {
    return null;
  }
}

export function toCohort(view: View): Cohort | null {   // The cohort a drill-down URL asks for, or null if the URL is incomplete. Called by components/Sheet.tsx and backend/verify.ts
  if (view.list === "all") return { kind: "all" };
  const path = view.list === "path" ? readPath(view.path) : null;
  return path ? { kind: "path", path } : null;
}

export function cohortView(cohort: Cohort): View {   // The URL part that opens a cohort's drill-down. Called by components/Pathway.tsx and backend/verify.ts
  return cohort.kind === "path" ? { list: "path", path: JSON.stringify(cohort.path) } : { list: "all" };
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
