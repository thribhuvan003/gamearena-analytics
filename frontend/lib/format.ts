// format.ts: turns database values into screen text. Used by every component.

import type { Cohort, Outcome, Step } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function percent(part: string | number, whole: string | number): string {   // "88.2%" (one decimal), or "—" when whole is 0. Called by components
  return Number(whole) === 0 ? "—" : `${((100 * Number(part)) / Number(whole)).toFixed(1)}%`;
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for timelines. Called by components
  return value.toISOString().slice(0, 23).replace("T", " ");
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

// Every common error and activity (pipeline/rules.py RULES categories) by its plain name.
export const CATEGORY_LABELS: Record<string, string> = {
  webrtc_failed: "WebRTC connection failed",
  ice_failed: "ICE connection failed",
  stun_lookup_failed: "STUN host lookup failed (701)",
  stun_binding_timeout: "STUN binding timed out (701)",
  ice_candidate_error: "Other ICE candidate error (701)",
  websocket_abnormal_close: "Socket closed abnormally (1006)",
  websocket_timeout: "Network timed out",
  websocket_retries_exhausted: "Reconnect retries exhausted",
  websocket_init_failed: "WebSocket could not start",
  host_not_ready: "Host not ready",
  session_ended: "Session had already ended",
  handshake_timeout: "Handshake timed out",
  join_rejected: "Join rejected",
  media_decode_error: "Video decode error (415)",
  socket_closed: "Socket closed after use",
  ws_disconnected: "WebSocket disconnected",
  ws_retry: "WebSocket reconnect attempt",
  ice_disconnected: "ICE disconnected",
  webrtc_disconnected: "WebRTC disconnected",
};

function titleCase(key: string): string {   // "some_new_error" -> "Some new error", for a category with no plain name yet. Called by errorLabel
  const text = key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function errorLabel(category: string, family: string): string {   // A common error's plain name; with no specific rule, "Other <family> error". Called by ErrorFamilies.tsx, ConnectionView.tsx, patternLabel and cohortTitle
  if (category === "uncategorized") return family === "uncategorized" ? "Other error" : `Other ${FAMILY_LABELS[family] ?? family} error`;
  return CATEGORY_LABELS[category] ?? titleCase(category);
}

export function patternLabel(pattern: string): string {   // "ice_failed > webrtc_failed" -> "ICE connection failed → WebRTC connection failed"; "" -> "No errors". Called by components/Sheet.tsx and ConnectionView.tsx
  if (pattern === "") return "No errors";
  return pattern.split(" > ").map(patternName).join(" → ");
}

function patternName(name: string): string {   // One error name in a pattern: a category, or "<family>_error" for an error with no specific rule. Called by patternLabel
  const family = name.replace(/_error$/, "");
  return !CATEGORY_LABELS[name] && name.endsWith("_error") && FAMILY_LABELS[family] ? errorLabel("uncategorized", family) : errorLabel(name, "uncategorized");
}

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a list, e.g. "No video, with errors · WebSocket errors · Network timed out". Called by components/Sheet.tsx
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
      if (cohort.family !== undefined) parts.push(`${FAMILY_LABELS[cohort.family] ?? cohort.family} errors`);
      if (cohort.family !== undefined && cohort.category !== undefined) parts.push(errorLabel(cohort.category, cohort.family));
      return parts.join(" · ");
    }
  }
}
