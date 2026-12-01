// format.ts: turns database values into screen text. Used by every component.

import type { Cohort, Period, Signature } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function share(part: string, whole: string): number {   // part / whole as 0–100 for a bar width; 0 when whole is 0. Called by components/SplitBar.tsx
  return Number(whole) === 0 ? 0 : (100 * Number(part)) / Number(whole);
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for the timeline. Called by components/ConnectionView.tsx
  return value.toISOString().slice(0, 23).replace("T", " ");
}

export function shortId(id: string): string {   // A UUID's first 8 characters, for lists. Called by components/Sheet.tsx
  return id.slice(0, 8);
}

export function signatureTitle(signature: Signature): string {   // "ice.candidate.error — 701", or just the event when it has no code. Called by components/ErrorCategories.tsx and cohortTitle
  return signature.code === null ? signature.event : `${signature.event} — ${signature.code}`;
}

// When an error happened, in plain words (backend/queries.ts PERIODS).
export const PERIOD_LABELS: Record<Period, string> = {
  before_frame: "Before first decode",
  after_frame: "After first decode, not after last system disconnect",
  no_video: "No first decode, not after last system disconnect",
  after_disconnect: "After last system disconnect",
};

const OUTCOME_SUFFIX = { all: "", connected: " · Pipeline success recorded", not_connected: " · Pipeline success not recorded" } as const;

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a drill-down, e.g. "Errors after the final disconnect · webrtc.connection.state". Called by components/Sheet.tsx
  const base = cohort.kind === "all" ? "Client connections with telemetry"
    : cohort.kind === "errors" ? "Connections with error-level events"
    : cohort.kind === "frame" ? (cohort.recorded ? "First decode recorded" : "First decode not recorded")
    : cohort.kind === "disconnects" ? (cohort.which === "several" ? "Multiple system client disconnect events" : "System client disconnect not recorded")
    : cohort.kind === "period" ? `Errors ${PERIOD_LABELS[cohort.period].toLowerCase()}${cohort.signature ? ` · ${signatureTitle(cohort.signature)}` : ""}`
    : cohort.kind === "category" ? cohort.category
    : cohort.kind === "group" ? `${JSON.parse(cohort.key)[0]} · ${JSON.parse(cohort.key)[1]}`
    : signatureTitle(cohort.signature);
  return base + OUTCOME_SUFFIX[cohort.outcome];
}
