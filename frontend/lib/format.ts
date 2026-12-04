// format.ts: turns database values into screen text. Used by every component.

import type { AgentDim, Cohort, Outcome, Step } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function percent(part: string | number, whole: string | number): string {   // "88.2%" (one decimal), or "—" when whole is 0. Called by components
  return Number(whole) === 0 ? "—" : `${((100 * Number(part)) / Number(whole)).toFixed(1)}%`;
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for timelines. Called by components
  return value.toISOString().slice(0, 23).replace("T", " ");
}

export function formatSeconds(seconds: number | null): string {   // 4.2 -> "4.2 s", 75 -> "1 min 15 s", 7456 -> "2 h 4 min"; null -> "not recorded". Called by components
  if (seconds === null || Number.isNaN(seconds)) return "not recorded";
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
}

export function shortId(id: string): string {   // A UUID's first 8 characters, for lists. Called by components
  return id.slice(0, 8);
}

// The five outcomes (pipeline/classify.py outcome_of).
export const OUTCOME_LABELS: Record<Outcome, string> = {
  completed_without_errors: "Completed without errors",
  video_with_errors: "Video with errors",
  video_incomplete_without_errors: "Video, incomplete lifecycle, no recorded errors",
  no_video_with_errors: "No video, with errors",
  no_video_without_errors: "No video, no recorded errors",
};

// How far a no-video connection without errors got.
export const STEP_LABELS: Record<Step, string> = {
  ice: "ICE gathering complete, no video decoded",
  client: "Client events, no ICE gathering complete",
  nothing: "No client events recorded",
};

// Error families (pipeline/rules.py FAMILIES); ICE is part of WebRTC.
export const FAMILY_LABELS: Record<string, string> = {
  webrtc: "WebRTC (incl. ICE)", websocket: "WebSocket", media: "Media decoding", uncategorized: "Uncategorized",
};

// The three user-agent distributions.
export const AGENT_TITLES: Record<AgentDim, string> = { device: "Device type", os: "Operating system", browser: "Browser" };

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a list, e.g. "No video, with errors · WebSocket · ws_error · client websocket read failed: …". Called by components/Sheet.tsx
  switch (cohort.kind) {
    case "all":
      return "Client connections";
    case "video":
      return cohort.video ? "Video started" : "No video";
    case "outcome":
      return OUTCOME_LABELS[cohort.outcome];
    case "step":
      return `No video, no recorded errors · ${STEP_LABELS[cohort.step]}`;
    case "errors": {
      const parts = [cohort.video ? "Video with errors" : "No video, with errors"];
      if (cohort.family !== undefined) parts.push(FAMILY_LABELS[cohort.family] ?? cohort.family);
      if (cohort.signature !== undefined) parts.push(cohort.signature);
      return parts.join(" · ");
    }
    case "agent": {
      const parts = [AGENT_TITLES[cohort.dim], cohort.group];
      if (cohort.signature !== undefined) parts.push(FAMILY_LABELS[cohort.family!] ?? cohort.family!, cohort.signature);
      return parts.join(" · ");
    }
  }
}
