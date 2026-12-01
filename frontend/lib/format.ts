// format.ts: turns database values into screen text. Used by every component.

import type { Cohort, Signature, Step } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function share(part: string, whole: string): number {   // part / whole as 0–100 for a bar width; 0 when whole is 0. Called by components/SplitBar.tsx
  return Number(whole) === 0 ? 0 : (100 * Number(part)) / Number(whole);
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

// The flow steps in plain words (backend/queries.ts STEPS).
export const STEP_LABELS: Record<Step, string> = {
  no_video: "No video",
  server: "Client sent nothing",
  client: "Client spoke, ICE never gathered",
  ice: "ICE gathered, no video frame",
  video: "Video started",
  "video/no_issues": "No error or warning after",
  "video/issues": "Warnings or errors, no failure",
  "video/failure_recorded": "Failure recorded after video",
};

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a drill-down, e.g. "Video started · Failure recorded after video · WebRTC/ICE failed". Called by components/Sheet.tsx
  const base = cohort.kind === "all" ? "Client connections"
    : cohort.kind === "flow" ? flowTitle(cohort.step, cohort.issue, cohort.row)
    : cohort.kind === "category" ? cohort.category
    : cohort.kind === "group" ? `${JSON.parse(cohort.key)[0]} · ${JSON.parse(cohort.key)[1]}`
    : signatureTitle(cohort.signature);
  return base + OUTCOME_SUFFIX[cohort.outcome];
}

export function flowTitle(step: Step, issue?: string, row?: string): string {   // "Video started · Failure recorded after video · WebRTC/ICE failed · webrtc.connection.state". Called by cohortTitle and components/Sheet.tsx
  const parent = step.startsWith("video/") ? `${STEP_LABELS.video} · ` : ["server", "client", "ice"].includes(step) ? `${STEP_LABELS.no_video} · ` : "";
  const event = row ? (JSON.parse(row) as (string | null)[])[0] : null;
  return parent + STEP_LABELS[step] + (issue ? ` · ${issue}` : "") + (event ? ` · ${event}` : "");
}
