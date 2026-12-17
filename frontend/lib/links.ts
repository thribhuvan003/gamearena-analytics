// links.ts: the URL holds everything (dates, which list is open, which connection). Used by app/page.tsx, every component that links, and backend/verify.ts.

import { AGENT_DIMS, DURATIONS, ERROR_TYPES, FAMILIES, FPS_BANDS, GROUP_DIMS, METRICS, OUTCOMES, STEPS, type Cohort, type Range } from "../../backend/queries.ts";

const LISTS = ["all", "video", "outcome", "step", "errors", "type", "when", "agent", "stats"] as const;

// What the side sheet shows: a list (list + its filters + page) or one connection from it (sess + conn + epage). Empty = closed.
export type View = {
  list?: (typeof LISTS)[number];
  video?: "1" | "0";
  outcome?: string;
  step?: string;
  fam?: string;
  sig?: string;
  type?: string;
  after?: "1" | "0";
  dim?: string;
  grp?: string;
  lasted?: string;
  msg?: string;       // type: only the connections that logged this error, as the side panel words it
  has?: string;       // stats: "stats", "none" or a metric
  small?: "1";        // stats: only the groups without a dot of their own ("Other")
  by?: string;        // stats, with small: the groups are by "os", by "browser", or both when unset
  short?: "1";        // stats: readings of the metric span under 30 s
  band?: string;      // stats: index into FPS_BANDS (fps only)
  day?: string;       // stats: UTC start day
  week?: string;      // stats: UTC start week (the week's Monday)
  dev?: string;       // stats: device type, OS, browser
  os?: string;
  br?: string;
  page?: number;
  sess?: string;
  conn?: string;
  epage?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: string | undefined): value is string {   // True for a full UUID; checked before an ID from the URL reaches SQL
  return value !== undefined && UUID.test(value);
}

function realDay(value: unknown): string | null {   // A real "YYYY-MM-DD" day, else null (2026-02-31 does not read back the same)
  if (typeof value !== "string" || !DAY.test(value)) return null;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function readRange(params: Record<string, string | string[] | undefined>): Range {   // The from/to days from the URL; anything that isn't a real day is ignored
  return { from: realDay(params.from), to: realDay(params.to) };
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {   // The value if it is one of the allowed ones, else undefined
  return allowed.includes(value as T) ? (value as T) : undefined;
}

export function readView(params: Record<string, string | string[] | undefined>): View {   // The sheet state from the URL, keeping only single values, known lists and whole page numbers
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);   // A single text value from the URL, else undefined
  const page = (key: string) => (text(key) && /^\d{1,6}$/.test(text(key)!) ? Number(text(key)) : undefined);   // A whole page number from the URL, else undefined
  return {
    list: oneOf(text("list"), LISTS), video: oneOf(text("video"), ["1", "0"] as const), outcome: text("outcome"), step: text("step"),
    fam: text("fam"), sig: text("sig"), type: text("type"), after: oneOf(text("after"), ["1", "0"] as const), dim: text("dim"), grp: text("grp"), lasted: text("lasted"), msg: text("msg"),
    has: text("has"), small: oneOf(text("small"), ["1"] as const), by: text("by"), short: oneOf(text("short"), ["1"] as const), band: text("band"), day: text("day"), week: text("week"), dev: text("dev"), os: text("os"), br: text("br"), page: page("page"), sess: text("sess"), conn: text("conn"), epage: page("epage"),
  };
}

export function toCohort(view: View): Cohort | null {   // The connection list a URL asks for, or null if the URL is incomplete or unknown
  const video = view.video === undefined ? undefined : view.video === "1";
  switch (view.list) {
    case "all":
      return { kind: "all" };
    case "video":
      return video === undefined ? null : { kind: "video", video };
    case "outcome": {
      const outcome = oneOf(view.outcome, OUTCOMES);
      return outcome ? { kind: "outcome", outcome } : null;
    }
    case "step": {
      const step = oneOf(view.step, STEPS);
      return step ? { kind: "step", step } : null;
    }
    case "errors":
      return errorsCohort(video, view.fam, view.sig);
    case "type":
      return typeCohort(view);
    case "when":
      return view.after === undefined ? null : { kind: "when", after: view.after === "1" };
    case "agent":
      return agentCohort(view);
    case "stats":
      return statsCohort(view);
    default:
      return null;
  }
}

function errorsCohort(video: boolean | undefined, fam: string | undefined, sig: string | undefined): Cohort | null {   // The errors list (video or not, optional family, optional exact error within it), or null if a part is invalid
  if (video === undefined) return null;
  if (fam === undefined) return sig === undefined ? { kind: "errors", video } : null;
  const family = oneOf(fam, FAMILIES);
  if (!family) return null;
  if (sig === undefined) return { kind: "errors", video, family };
  return sig.length > 0 && sig.length <= 1000 ? { kind: "errors", video, family, signature: sig } : null;   // reaches SQL only as a parameter
}

function typeCohort(view: View): Cohort | null {   // One error type, optionally only one device group or one duration, or null if a part is invalid
  const type = oneOf(view.type, ERROR_TYPES), dim = oneOf(view.dim, GROUP_DIMS), lasted = oneOf(view.lasted, DURATIONS);
  if (!type || (view.lasted !== undefined && !lasted)) return null;
  if (view.msg !== undefined && (view.msg.length === 0 || view.msg.length > 2000)) return null;   // reaches SQL only as a parameter
  if (view.dim === undefined && view.grp === undefined) return { kind: "type", type, lasted, message: view.msg };
  return dim && view.grp && view.grp.length <= 600 ? { kind: "type", type, group: { dim, name: view.grp }, lasted, message: view.msg } : null;   // reaches SQL only as a parameter
}

function agentCohort(view: View): Cohort | null {   // A device type, OS or browser (optionally one exact error in it), or null if a part is invalid
  const dim = oneOf(view.dim, AGENT_DIMS);
  const fits = (value: string | undefined, max: number) => value !== undefined && value.length > 0 && value.length <= max;   // reaches SQL only as a parameter
  if (!dim || !fits(view.grp, 200)) return null;
  const cohort: Cohort = { kind: "agent", dim, group: view.grp! };
  if (view.fam === undefined && view.sig === undefined) return cohort;
  const family = oneOf(view.fam, FAMILIES);
  return family && fits(view.sig, 1000) ? { ...cohort, family, signature: view.sig } : null;
}

function statsCohort(view: View): Cohort | null {   // A /stats list, or null if a part is invalid
  const has = oneOf(view.has, ["stats", "none", ...METRICS] as const);
  const fits = (value: string | undefined) => value === undefined || (value.length > 0 && value.length <= 200);   // reaches SQL only as a parameter
  if ((view.has !== undefined && !has) || ((view.small || view.short) && !METRICS.some((metric) => metric === has))) return null;
  const by = oneOf(view.by, ["os", "browser"] as const);
  if ((view.by !== undefined && !by) || (by && !view.small)) return null;
  if (view.day !== undefined && !realDay(view.day)) return null;
  if (view.week !== undefined && !realDay(view.week)) return null;
  const band = view.band === undefined ? undefined : FPS_BANDS.findIndex((_, index) => String(index) === view.band);
  if (band === -1 || (band !== undefined && has !== "fps")) return null;
  if (!fits(view.dev) || !fits(view.os) || !fits(view.br)) return null;
  return {
    kind: "stats", has, small: view.small ? true : undefined, by, short: view.short ? true : undefined, band, day: view.day, week: view.week, device: view.dev, os: view.os, browser: view.br,
  };
}

export function cohortView(cohort: Cohort): View {   // The URL part that opens a cohort's list
  switch (cohort.kind) {
    case "all":
      return { list: "all" };
    case "video":
      return { list: "video", video: cohort.video ? "1" : "0" };
    case "outcome":
      return { list: "outcome", outcome: cohort.outcome };
    case "step":
      return { list: "step", step: cohort.step };
    case "errors":
      return { list: "errors", video: cohort.video ? "1" : "0", fam: cohort.family, sig: cohort.signature };
    case "type":
      return { list: "type", type: cohort.type, dim: cohort.group?.dim, grp: cohort.group?.name, lasted: cohort.lasted, msg: cohort.message };
    case "when":
      return { list: "when", after: cohort.after ? "1" : "0" };
    case "agent":
      return { list: "agent", dim: cohort.dim, grp: cohort.group, fam: cohort.family, sig: cohort.signature };
    case "stats":
      return {
        list: "stats", has: cohort.has, small: cohort.small ? "1" : undefined, by: cohort.by, short: cohort.short ? "1" : undefined, band: cohort.band?.toString(), day: cohort.day, week: cohort.week, dev: cohort.device, os: cohort.os, br: cohort.browser,
      };
  }
}

export function href(range: Range, view: View = {}): { pathname: "/"; query: Record<string, string> } {   // A dashboard link with these dates and sheet state (unset parts and page 0 left out)
  const parts: Record<string, string | number | null | undefined> = { from: range.from, to: range.to, ...view };
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(parts)) {
    if (value === undefined || value === null) continue;
    if ((key === "page" || key === "epage") && value === 0) continue;
    query[key] = String(value);
  }
  return { pathname: "/", query };
}

export function hrefString(range: Range, view: View = {}): string {   // The same link as text
  const query = new URLSearchParams(href(range, view).query).toString();
  return query ? `/?${query}` : "/";
}
