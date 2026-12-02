// format.ts: turns database values into screen text. Used by every component.

import type { Cohort, EndReason, Period } from "@backend/queries";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501". Called wherever a count is shown
  return Number(value).toLocaleString("en-US");
}

export function percent(part: string | number, whole: string | number): string {   // "88.2%" (one decimal), or "—" when whole is 0. Called by components
  return Number(whole) === 0 ? "—" : `${((100 * Number(part)) / Number(whole)).toFixed(1)}%`;
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for the timeline. Called by components/ConnectionView.tsx
  return value.toISOString().slice(0, 23).replace("T", " ");
}

export function shortId(id: string): string {   // A UUID's first 8 characters, for lists. Called by components/Sheet.tsx and ConnectionView.tsx
  return id.slice(0, 8);
}

// How a connection ended, in plain words (pipeline/classify.py end_reason).
export const END_REASON_LABELS: Record<EndReason, string> = {
  client_closed: "Client closed",
  host_left: "Host left",
  client_vanished: "Client vanished (socket closed abruptly)",
  error: "Ended by an error",
  network_lost: "Network lost",
  server_closed: "Server closed it",
  no_end_recorded: "No end recorded",
};

// When a warn/error happened in its connection's life (pipeline/classify.py window).
export const PERIOD_LABELS: Record<Period, string> = {
  before_video: "Before video",
  during_video: "During video",
  after_end: "After the end",
  no_connection: "No connection ID",
};

const WORDS: Record<string, string> = { webrtc: "WebRTC", ice: "ICE", ws: "WebSocket", websocket: "WebSocket", io: "I/O" };

export function categoryLabel(category: string): string {   // "webrtc_failed" -> "WebRTC failed", "ws_retry" -> "WebSocket retry". Called by every component that shows a category or cause
  const text = category.split("_").map((word) => WORDS[word] ?? word).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function patternLabel(pattern: string): string {   // "ice_disconnected > webrtc_failed" -> "ICE disconnected → WebRTC failed"; "" -> "No problem logged". Called by components/Patterns.tsx and ConnectionView.tsx
  return pattern === "" ? "No problem logged" : pattern.split(" > ").map(categoryLabel).join(" → ");
}

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a drill-down, e.g. "Video started · Host left". Called by components/Sheet.tsx
  if (cohort.kind === "video") return `${cohort.started ? "Video started" : "No video"}${cohort.reason ? ` · ${END_REASON_LABELS[cohort.reason]}` : ""}`;
  if (cohort.kind === "cause") return `Ended by an error · ${categoryLabel(cohort.cause)}${cohort.afterVideo ? " · after video" : ""}`;
  if (cohort.kind === "pattern") return `Pattern · ${patternLabel(cohort.pattern)}`;
  if (cohort.kind === "rejoin") return "Rejoins";
  if (cohort.kind === "day") return `Started on ${cohort.day}`;
  if (cohort.kind === "category") return `Logged ${categoryLabel(cohort.category)}${cohort.period ? ` · ${PERIOD_LABELS[cohort.period].toLowerCase()}` : ""}`;
  return "Client connections";
}
