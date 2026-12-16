// format.ts: turns database values into screen text. Used by every component.

import type { AgentDim, Cohort, ErrorType, Outcome, StatsFact, Step } from "@backend/queries";
import { MIN_READINGS, STATS_METRICS, type StatsMetric } from "@backend/stats_limits";

export function formatNumber(value: string | number): string {   // "6501" -> "6,501"
  return Number(value).toLocaleString("en-US");
}

export function formatReading(value: number | null): string {   // A stats value with one decimal, "47.3" or "1,204.0"; "—" when there is none
  return value === null ? "—" : value.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function percent(part: string | number, whole: string | number): string {   // "88.2%" (one decimal), "<0.1%" or ">99.9%" when rounding would say none or all, "—" when whole is 0
  if (Number(whole) === 0) return "—";
  const text = ((100 * Number(part)) / Number(whole)).toFixed(1);
  if (text === "0.0" && Number(part) > 0) return "<0.1%";
  if (text === "100.0" && Number(part) < Number(whole)) return ">99.9%";
  return `${text}%`;
}

export function formatDay(day: string | null): string {   // "2026-08-03" -> "Aug 3, 2026" (UTC)
  if (!day) return "—";
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function formatShortDay(day: string): string {   // "2026-08-03" -> "Aug 3" (UTC)
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function formatClock(value: Date): string {   // A timestamp -> "2026-10-17 08:27:31.123" (UTC, milliseconds), for timelines
  return value.toISOString().slice(0, 23).replace("T", " ");
}

export function formatSeconds(seconds: number | null): string {   // 4.2 -> "4.2 s", 75 -> "1 min 15 s", 419.7 -> "7 min", 7456 -> "2 h 4 min"; null -> "not recorded"
  if (seconds === null || Number.isNaN(seconds)) return "not recorded";
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);   // rounded before it is split, so 419.7 is not "6 min 60 s"
  if (whole < 60) return `${whole} s`;
  const minutes = Math.round(whole / 60);
  const [big, small] = whole < 3600 ? [`${Math.floor(whole / 60)} min`, whole % 60 && `${whole % 60} s`] : [`${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`];
  return small ? `${big} ${small}` : big;
}

export function shortId(id: string): string {   // A UUID's first 8 characters, for lists
  return id.slice(0, 8);
}

// The five outcomes (pipeline/classify.py decide_outcome).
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

// The error types of /summary in plain words.
export const ERROR_NAMES: Record<ErrorType, string> = {
  webrtc_state_failed: "WebRTC connection failure",
  ice_state_failed: "ICE connection failure",
  ws_error: "WebSocket error",
  other_error: "Other errors",
};

// What was logged for each error type.
export const ERROR_LOGGED: Record<ErrorType, string> = {
  webrtc_state_failed: "webrtc.connection.state · failed",
  ice_state_failed: "ice.connection.state · failed",
  ws_error: "ws_error",
  other_error: "all other logged errors",
};

// The three user-agent distributions.
export const AGENT_TITLES: Record<AgentDim, string> = { device: "Device type", os: "Operating system", browser: "Browser" };

// The numbers of /stats (FACT_SQL in backend/queries.ts).
// Each metric as the client names it in samples.
export const STATS_METRIC_NAMES: Record<StatsMetric, string> = {
  fps: "fps", latency: "latency", jitter: "jitter", bitrate: "bitrate", download_speed: "downloadSpeed", skipped_frames: "skippedFrames",
  accumulated_frames: "accumulatedFrames", decode_duration: "decodeDuration", encode_duration: "encodeDuration",
};

export const STATS_FACT_LABELS: Record<StatsFact, string> = {
  with_stats: "With stats",
  no_stats: "No stats",
  not_judged: `Stats, not measured (under ${MIN_READINGS} fps readings)`,
  no_video: "Stats, video never started",
  measured: `Measured (video started, ${MIN_READINGS}+ fps readings)`,
  low_fps: "Low fps (provisional)",
  ...(Object.fromEntries(STATS_METRICS.map((metric) => [`${metric}_recorded`, `${STATS_METRIC_NAMES[metric]} recorded`])) as Record<`${StatsMetric}_recorded`, string>),
};

export function cohortTitle(cohort: Cohort): string {   // The sheet title for a list, e.g. "No video, with errors · WebSocket · ws_error · client websocket read failed: …"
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
    case "type":
      return [ERROR_NAMES[cohort.type], cohort.group?.name, cohort.lasted && `lasted ${cohort.lasted.toLowerCase()}`].filter(Boolean).join(" · ");
    case "when":
      return cohort.after ? "Error after video started" : "Error before video started";
    case "agent": {
      const parts = [AGENT_TITLES[cohort.dim], cohort.group];
      if (cohort.signature !== undefined) parts.push(FAMILY_LABELS[cohort.family!] ?? cohort.family!, cohort.signature);
      return parts.join(" · ");
    }
    case "stats":
      return [STATS_FACT_LABELS[cohort.fact], cohort.device, cohort.os && cohort.browser ? `${cohort.os} · ${cohort.browser}` : cohort.os ?? cohort.browser, cohort.day && formatDay(cohort.day)].filter(Boolean).join(" · ");
  }
}
