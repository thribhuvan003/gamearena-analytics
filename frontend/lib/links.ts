// links.ts: the URL holds everything (dates, which list is open, which connection). backend/verify.ts checks the round trip.

import { AGENT_DIMS, AUTH_TYPES, DURATIONS, END_REASONS, ERROR_TYPES, FAMILIES, FPS_BANDS, GROUP_DIMS, METRICS, OUTCOMES, SESSION_ERRORS, SESSION_HEALTH, STEPS, type Cohort, type Range } from "../../backend/queries.ts";

const LISTS = ["all", "video", "outcome", "step", "errors", "type", "when", "ending", "agent", "stats", "session"] as const;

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
  short?: "1";        // stats: readings of the metric span under 30 s
  small?: "1";        // stats: only OS · browser groups with under GROUP_MIN connections measuring the metric ("Other")
  band?: string;      // stats: index into FPS_BANDS (fps only)
  day?: string;       // stats: UTC start day; session: UTC start day of the session
  week?: string;      // stats: UTC start week (the week's Monday)
  dev?: string;       // stats and session: device type; stats: OS, browser
  os?: string;
  br?: string;
  none?: "1";         // session: sessions without an organization
  ext?: "1";          // session: not of an internal organization
  end?: string;       // session: end reason
  open?: "1" | "0";   // session: not ended, or ended
  long?: "1";         // session: ended, over LONG_SESSION_HOURS
  closed?: "1" | "0"; // ending: socket closed at the end, or a problem during use
  err?: string;       // session: SESSION_ERRORS
  fps?: "1";          // session: median fps under 30
  auth?: string;      // session: connection auth type
  metric?: string;    // session: connections with a metric
  health?: string;    // session: session health and connection coverage
  host?: "1";         // session: list host sessions instead of connections
  sid?: string;       // session: connections of a single host session
  hostPage?: number;  // session: page to return to from a single session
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

export function readRange(params: Record<string, string | string[] | undefined>): Range {   // The from/to days and organization from the URL; anything that isn't a real day or id is ignored
  const org = typeof params.org === "string" && isUuid(params.org) ? params.org : null;
  return { from: realDay(params.from), to: realDay(params.to), org };
}

export function isReversed(range: Range): boolean {   // From is after To: the pages show a message instead of numbers
  return range.from !== null && range.to !== null && range.from > range.to;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

export function readView(params: Record<string, string | string[] | undefined>): View {   // The sheet state from the URL, keeping only single values, known lists and whole page numbers
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const flag = (key: string) => oneOf(text(key), ["1"] as const);
  const yesNo = (key: string) => oneOf(text(key), ["1", "0"] as const);
  const page = (key: string) => {
    const value = text(key);
    return value && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
  };
  return {
    list: oneOf(text("list"), LISTS), video: yesNo("video"), outcome: text("outcome"), step: text("step"),
    fam: text("fam"), sig: text("sig"), type: text("type"), after: yesNo("after"), dim: text("dim"), grp: text("grp"), lasted: text("lasted"), msg: text("msg"),
    has: text("has"), short: flag("short"), small: flag("small"), band: text("band"), day: text("day"), week: text("week"), dev: text("dev"), os: text("os"), br: text("br"),
    none: flag("none"), ext: flag("ext"), end: text("end"), open: yesNo("open"), long: flag("long"), closed: yesNo("closed"), err: text("err"), fps: flag("fps"), page: page("page"), sess: text("sess"), conn: text("conn"), epage: page("epage"),
    auth: text("auth"), metric: text("metric"), health: text("health"), host: flag("host"), sid: text("sid"), hostPage: page("hostPage"),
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
    case "ending":
      return view.closed === undefined ? null : { kind: "ending", closed: view.closed === "1" };
    case "agent":
      return agentCohort(view);
    case "stats":
      return statsCohort(view);
    case "session":
      return sessionCohort(view);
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
  if ((view.has !== undefined && !has) || ((view.short || view.small) && !METRICS.some((metric) => metric === has))) return null;
  if (view.day !== undefined && !realDay(view.day)) return null;
  if (view.week !== undefined && !realDay(view.week)) return null;
  const band = view.band === undefined ? undefined : FPS_BANDS.findIndex((_, index) => String(index) === view.band);
  if (band === -1 || (band !== undefined && has !== "fps")) return null;
  if (!fits(view.dev) || !fits(view.os) || !fits(view.br)) return null;
  return {
    kind: "stats", has, short: view.short ? true : undefined, small: view.small ? true : undefined, band, day: view.day, week: view.week, device: view.dev, os: view.os, browser: view.br,
  };
}

function sessionCohort(view: View): Cohort | null {   // A /clients list, or null if a part is invalid
  const end = oneOf(view.end, END_REASONS), err = oneOf(view.err, SESSION_ERRORS);
  const auth = oneOf(view.auth, AUTH_TYPES), metric = oneOf(view.metric, METRICS), health = oneOf(view.health, SESSION_HEALTH);
  if ((view.end !== undefined && !end) || (view.err !== undefined && !err)) return null;
  if ((view.auth !== undefined && !auth) || (view.metric !== undefined && !metric) || (view.sid !== undefined && !isUuid(view.sid))) return null;
  if (view.health !== undefined && !health) return null;
  if (view.host && (view.err || view.fps || view.dev || view.auth || view.metric || view.sid)) return null;
  if ((view.day !== undefined && !realDay(view.day)) || (view.dev !== undefined && (view.dev.length === 0 || view.dev.length > 200))) return null;   // reaches SQL only as a parameter
  return {
    kind: "session", none: view.none ? true : undefined, external: view.ext ? true : undefined, day: view.day, end, open: view.open === undefined ? undefined : view.open === "1", long: view.long ? true : undefined, errors: err, fps: view.fps ? true : undefined, device: view.dev, auth, metric, health, sessionId: view.sid,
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
    case "ending":
      return { list: "ending", closed: cohort.closed ? "1" : "0" };
    case "agent":
      return { list: "agent", dim: cohort.dim, grp: cohort.group, fam: cohort.family, sig: cohort.signature };
    case "stats":
      return {
        list: "stats", has: cohort.has, short: cohort.short ? "1" : undefined, small: cohort.small ? "1" : undefined, band: cohort.band?.toString(), day: cohort.day, week: cohort.week, dev: cohort.device, os: cohort.os, br: cohort.browser,
      };
    case "session":
      return {
        list: "session", none: cohort.none ? "1" : undefined, ext: cohort.external ? "1" : undefined, day: cohort.day, end: cohort.end, open: cohort.open === undefined ? undefined : cohort.open ? "1" : "0", long: cohort.long ? "1" : undefined, err: cohort.errors, fps: cohort.fps ? "1" : undefined, dev: cohort.device, auth: cohort.auth, metric: cohort.metric, health: cohort.health, sid: cohort.sessionId,
      };
  }
}

export type Href = { pathname: "/"; query: Record<string, string> };

export function href(range: Range, view: View = {}): Href {   // A dashboard link with these dates and sheet state (unset parts and page 0 left out)
  const parts: Record<string, string | number | null | undefined> = { from: range.from, to: range.to, org: range.org, ...view };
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
