// format.ts: turns database values into screen text. Used by every component.

import type { Cohort, Signature } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function share(part: string, whole: string): number {   // part / whole as 0–100 for a bar width; 0 when whole is 0. Called by components/SplitBar.tsx
  return Number(whole) === 0 ? 0 : (100 * Number(part)) / Number(whole);
}

export function formatTime(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31 UTC". Called by components/Sheet.tsx and ConnectionView.tsx
  return value.toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for the timeline. Called by components/ConnectionView.tsx
  return value.toISOString().slice(0, 23).replace("T", " ");
}

export function shortId(id: string): string {   // A UUID's first 8 characters, for lists. Called by components/Sheet.tsx and ConnectionView.tsx
  return id.slice(0, 8);
}

export function signatureTitle(signature: Signature): string {   // "ice.candidate.error — 701", or just the event when it has no code. Called by components/ErrorCategories.tsx and cohortTitle
  return signature.code === null ? signature.event : `${signature.event} — ${signature.code}`;
}

const OUTCOME_SUFFIX = { all: "", connected: " · Connected", not_connected: " · Didn't connect" } as const;
const LOGGED_SUFFIX = { error: " · logged an error", none: " · no error logged" } as const;

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a drill-down, e.g. "WebRTC · Didn't connect". Called by components/Sheet.tsx
  const base = cohort.kind === "all" ? "Client connections"
    : cohort.kind === "errors" ? "Client connections with errors"
    : cohort.kind === "no_errors" ? "Client connections with no error logged"
    : cohort.kind === "decided_group" ? cohort.group + (cohort.logged ? LOGGED_SUFFIX[cohort.logged] : "")
    : cohort.kind === "decided" ? decidedTitle(cohort.key)
    : cohort.kind === "category" ? cohort.category
    : cohort.kind === "group" ? `${JSON.parse(cohort.key)[0]} · ${JSON.parse(cohort.key)[1]}`
    : signatureTitle(cohort.signature);
  return base + OUTCOME_SUFFIX[cohort.outcome];
}

export function decidedTitle(key: string): string {   // A breakdown row key -> "WebRTC · ice.gathering.complete · Scream" (code and stage when present), for the sheet title. Called by cohortTitle
  const [group, event, code, , , stage] = JSON.parse(key) as (string | null)[];
  return `${group} · ${event}${code !== null ? ` — ${code}` : ""}${stage ? ` · ${stage}` : ""}`;
}
