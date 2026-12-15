# Stats findings (2026-12-15, 9,760 client connections, data Aug 3 – Oct 17 2026)

What the investigation established, so the one-off queries could be deleted. Raw tables are
`gamearena_analytics.session_telemetry_stats` (client rows only) joined to `client_connection_summary`.

## The data
- **Coverage:** 4,687 of 9,760 connections (48.0%) have client stats. On every day with 30+ connections it's 44–58%. Sessions with two connections match independent per-connection sampling (215/279/473 observed, 223/261/483 expected). So the missing half looks random, not worse.
- **Sampling:** `samples` holds parallel arrays, one reading per ~1 s (99.6% of gaps are 0.9–1.1 s), in buckets of ~10. 3 of 363,501 buckets overlap. A repeated reading time keeps the lower value.
- **FPS:**
  - Whole numbers, never 0. Values are null before the first decoded frame, so only readings from `first_decode_at` on are used.
  - The share of readings below 30 falls from 40% in the first 5 s after the first reading to 9% after 2 min.
- **FPS target is not logged:**
  - 27% of iOS connections never go above 32 FPS (Windows 5%). Some platforms stream at 30 by design.
  - Average FPS is therefore not comparable across platforms; compare the low-FPS share instead.
  - A steady 60 FPS stream averages about 59.7.
- **Latency:** values come in steps of 0.5. The unit isn't confirmed. Over the stream period vs all readings, the per-connection mean differs by a median of 0.
- **Jitter:**
  - Its median connection mean (33) is above latency's (30), so it probably isn't in ms.
  - 69% of consecutive readings are unchanged, and it correlates 0.60 with latency.
- **Bitrate:**
  - Stream-period readings: median 3.1, 95th percentile 4.6, never above 6.6 (unit not confirmed, probably Mbps).
  - It tracks FPS (correlation 0.62), so a higher value isn't automatically better.
  - downloadSpeed (median 19) is a different quantity.
- **decodeDuration is not comparable across browsers:** Chrome averages 116 with 30% of readings under 1; Safari and WebView have none under 1. skippedFrames' meaning isn't confirmed. Both are held until KC explains them.
- **Telemetry gaps** (of connections with readings):
  - stats end over 15 s before disconnect: 7.6%; over 60 s: 4.4%;
  - at least one gap over 2 s: 9.5%;
  - last reading after `disconnected_at`: 10.6%.

## The provisional low-FPS rule (before the disconnect cutoff)
- **Rule:** a reading is low below 30 FPS. A connection is low when at least 25% of its readings are low, or 30 low readings come in a row. A missing value or a gap over 2 s ends a run. A connection needs 30+ readings.
- **Results:**
  - 659 of 2,636 connections with enough FPS data (25.0%).
  - 30–119 readings: 38.9%; 120+: 20.7%.
  - Counting readings or seconds changes 13 statuses.
- **Independent checks:**
  - A plain-SQL recomputation matched Python on all 9,760 connections (0 mismatches).
  - `npm run verify` passed 3,075 checks.

## Operations
- **Database restart:** the CockroachDB container restarted once (2026-12-15 09:52 UTC) during a heavy review query. OOMKilled was false, and the Docker VM has 1.86 GiB. This is probably the VM's OOM killer (inferred, not confirmed).
- **Rules to keep:** use `SET distsql_workmem='32MiB'`, run one query at a time, and batch by connection.
- **pipeline_rounds:** one ok round, 6,546 sessions, nothing unprocessed. A full rebuild reproduced client_connection_summary and client_events byte for byte.
