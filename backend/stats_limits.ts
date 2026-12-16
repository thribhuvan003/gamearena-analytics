// stats_limits.ts: every limit of the /stats preview (experimental) and the metrics it counts, in one place and with no imports so client components can read them; LOW_FPS must match proposals/stats_rules/stats.py, which counts it into the preview table.

export const LOW_FPS = 30;              // a reading below this is low
export const MIN_READINGS = 30;         // a connection is judged with this many FPS readings: about one a second, so 30 s of video
export const LOW_SHARE = 0.25;          // low FPS when this share of its readings are low...
export const LOW_RUN = 30;              // ...or this many come in a row
export const PERIOD_DAYS = 21;          // the default period: the latest 3 weeks with data

// Every metric in the raw samples, by its column prefix in the preview table (proposals/stats_rules/stats.py METRICS).
export const STATS_METRICS = ["fps", "latency", "jitter", "bitrate", "download_speed", "skipped_frames", "accumulated_frames", "decode_duration", "encode_duration"] as const;
export type StatsMetric = (typeof STATS_METRICS)[number];
