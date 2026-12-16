# Stats: data model and processing (design, for review)


## Why
The Stats page answers four questions:
1. **Are we receiving stats?** How many connections send them, how many don't.
2. **How is streaming performing over time?** fps, latency, jitter and bitrate per day.
3. **Where is it better or worse?** By device type, OS and browser.
4. **Which connections should we look at?** Every number and chart point opens its connections, which open the existing connection timeline.

**Users:**
- Sravya: daily trend, is it improving or getting worse.
- KC: finds the affected connections and inspects them.

## Rules
- **Each metric stands alone.** No metric depends on another; latency doesn't need fps readings.
- **Days are when readings were measured** (UTC, from `ts`), not when the connection started. A connection over midnight appears on both days but counts once in a period.
- **Missing is not zero.** No readings means a gap in charts, and "no stats" for a connection.
- **No invented units, thresholds or classifications.** Latency, jitter and bitrate show raw values marked "unit not confirmed" until confirmed. No low-fps rule.
- **Attribution:** stats are attributed by the verified `connection_id`, client source only. Host stats come later, once their roles are checked.

## What the data showed (read-only checks on the local copy)
- **Raw stats row** (`session_telemetry_stats`): one bucket per row (connection_id, source, bucket_start/end, sample_count, samples JSONB of parallel arrays ts, fps, latency, …, created_at). Arrays are paired with ts by position.
- **The first-decode cut drops real data.** In a sample of 297k client readings:
  - 329 connections with no first decode had 23,193 readings;
  - there were 5,936 readings before first decode and 3,479 after disconnect;
  - not one fps reading was zero.
- **fps readings are whole numbers**, most commonly 62, 61, 60, 30 and 63, so a mode is meaningful.
- **The other metrics are mostly fractional.** About half of latency and jitter readings are fractional, and almost all bitrate readings are. A mode would need bins, and bins imply a unit we don't know, so mode is for fps only.
- **Late stats:** 231 of 3,875 sessions (6%) get stats after their last event. The 99th-percentile lag is 5 min, inside the pipeline's 10-minute settle time.

## Approaches considered
| | How | Trade-off |
|---|---|---|
| **A. Inside the pipeline round (chosen)** | The round that saves a session's events also saves its stats rows, in the same transaction | One lifecycle, one claim and retry path, no parallel system. Touches KC's pipeline and adds a table. |
| B. A separate stats job | Its own schedule and processed-state table | Duplicates claim, retry and state logic: a parallel pipeline, which the handoff rules out. |
| C. Keep the hand-run preview table | snapshot.py rebuilds it | No pipeline change, but data goes stale and there's a second lifecycle. Preview only. |

## Table: `connection_stats_daily`
One row per **connection, UTC day and metric**. Name to be agreed.

| Column | Type | Meaning |
|---|---|---|
| connection_id | UUID | The client connection |
| session_id | UUID | Its session, for the timeline link |
| day | DATE | UTC day of the readings |
| metric | STRING | `fps`, `latency`, `jitter` or `bitrate`, CHECK constrained |
| readings | INT8 | Non-null readings that day |
| mean, median, sd | FLOAT8 | Of those readings; sd is NULL for one reading |
| minimum, maximum | FLOAT8 | Range |
| mode | FLOAT8 NULL | fps only: the most common reading, the lower one on a tie |

- PK (connection_id, day, metric). INDEX (day, metric) for the date filter, to be checked with EXPLAIN.
- **Why rows per metric, not wide columns:** the same columns and SQL for each metric, no NULL meaning "not this metric", and a new metric later (such as skippedFrames, once defined) is new rows, not a migration.
- **Size now:** about 4,700 connections × about 1.1 days × 4 metrics, roughly 20k rows.
- **No row** for a connection, day and metric means no readings. `no_stats` (no rows at all) is worked out in the query, not stored.

## Processing (pipeline changes)
1. **Finding work** (`pipeline/read.py` `READY_SESSIONS_SQL`): candidates also include sessions with stats `created_at > since`. `processed_sessions` gains `stats_count` and `last_stats_at`, compared like `event_count` and `last_event_at`, so new stats reprocess a session even with no new events.
2. **Per batch:**
   - read the batch's client stats rows by session id (one query, as the events read does);
   - pair arrays by position;
   - a duplicate ts keeps one reading;
   - group by connection, UTC day and metric;
   - compute the columns in Python, unit-tested.
3. **Saving** (`pipeline/store.py` `save_sessions`): delete the saved sessions' rows from `connection_stats_daily` and insert the new ones in the same transaction as events and summaries (`DELETE_SQL` and `insert_rows`). Readers never see a mix.
4. **History:** bump `RULES_VERSION` once and the existing mechanism reprocesses every session.

## Dashboard queries
**Every figure describes connection-days: each connection's own value for a day counts once.** That keeps the cards, histogram and tables consistent.

- **Period card for a metric** (rows with that metric in the date range):

| Figure | How |
|---|---|
| Connections | count(DISTINCT connection_id) |
| Mean | avg(mean) |
| Median | percentile_cont(0.5) over mean |
| SD | stddev(mean) |
| Mode, fps only | the most common daily mode |

- **Daily trend:** the same figures GROUP BY day. Days without rows are gaps.
- **Distribution:** a histogram of each connection-day's mean (`width_bucket`): 5-fps bins for fps, 20 equal bins over the observed range for the others, labelled with raw values. A bar opens its connections.
- **By environment:** join `client_connection_summary` on connection_id (one summary row per connection, so no fan-out). Tabs for device type, OS and browser, sortable, with connections and the same figures. Counts open their connections.
- **Totals:** connections, with stats, no stats, from `client_connection_summary` LEFT JOIN the new table.
- **Drill-down:** reuse the existing connection lists (Cohort + `frontend/lib/links.ts`) and the connection timeline. Each count and its list share one WHERE.

## Page
```
Streaming stats · Sep 27 – Oct 17 (UTC)
[ Connections 9,334 ]  [ With stats 4,469 · 47.9% ]  [ No stats 4,865 · 52.1% ]
fps | latency | jitter | bitrate          (the last three: "unit not confirmed")
  Daily trend (gaps on missing days)       Distribution
  Mean · Median · Mode (fps) · SD · from N connections
  By device type | OS | browser  (sortable, counts open connections)
```
**Missing-data states:**
- no connections that day;
- connections but no stats;
- this metric not recorded;
- stats not processed yet (session not saved).

## Removed from stats-preview
- the low-fps rule and its limits (LOW_FPS, LOW_SHARE, LOW_RUN, MIN_READINGS, the JUDGED gate);
- run counting in stats.py and verify.sql;
- the first-decode window;
- Recorded.tsx and its unsupported notes;
- the per-number explanations;
- the combined device · OS · browser table;
- snapshot.py and the preview database.

## Kept and adapted
- reading and pairing the arrays (`client_readings`);
- the independent SQL recount (verify.sql, compare.py) at the new grain;
- unit tests;
- TrendChart and Tabs;
- the date filter;
- cohort links and connection lists;
- `npm run verify`, extended so each count equals its list and the figures are recomputed.

## For KC to decide
1. Approve the pipeline change: two `processed_sessions` columns, the new table, and the save in `save_sessions`.
2. **Weighting:** connection-day figures, as above, or reading-weighted (every reading counts once, so long sessions weigh more)? Connection-day is proposed. Reading-weighted would need sum and sum-of-squares columns.
3. The units and meaning of latency, jitter and bitrate. Until then they are labelled "unit not confirmed".
4. Whether host stats should get the same table later.

## Verification (when built)
- unit tests (day split at midnight, duplicate ts, nulls, mode tie);
- black and pyflakes;
- `just test` and `just test-db`;
- a pipeline run on a throwaway DB, recounted by verify.sql: 0 mismatches;
- `npx tsc`;
- `npm run verify`;
- one Chrome screenshot.
