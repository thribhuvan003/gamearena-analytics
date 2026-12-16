# Stats: data model and processing (design, for review)

**KC, for you:** client stats would be processed in the existing pipeline round (read.py / store.py) and stored as one summary per
connection and metric in a single `connection_stats` table. The dashboard reads that table for the Stats page and opens the existing
connection lists and timelines. A prototype builds the same table from the raw stats with one SQL file (`database/connection_stats.sql`)
and shows the page on real local data, so the design can be checked before the pipeline changes. The decisions I need from you are
in [Questions for KC](#questions-for-kc). Removed from the earlier preview: the low-fps rule, the first-decode cut, means, SD, mode and P10/P90.

## Why

The Stats page answers four questions:
1. **Are we receiving stats?** How many connections have stats linked to them, how many don't, and what can't be attributed.
2. **How is streaming performing over time?** fps, latency, jitter and bitrate per day.
3. **Where is it better or worse?** By OS · browser, with a device filter.
4. **Which connections should we look at?** Every count opens its connections, which open the existing connection timeline.

For Sravya: the daily trend. For KC: the connections behind a number.

## Rules

- **Each metric stands alone.** No metric depends on another; latency does not need fps readings.
- **Grouped by when the connection started** (UTC), like the rest of the dashboard: each connection counts once, with the median
  of its own readings over its whole measured time. Only 17 of 4,687 connections with stats (0.4%) cross UTC midnight, so a
  per-day split is not worth a day column. Daily graphs say "by the day the connection started", not "measured that day".
- **Missing is not zero.** A day with no connection measuring a metric is a gap in the chart.
- **No invented units, thresholds or classifications.** Latency, jitter and bitrate are shown as reported, labelled "unit not
  confirmed", never as ms, and never called good, bad or poor. The OS · browser comparison is descriptive: a typical value and a count
  per group. No low-fps rule; tags return later (see [Known gaps](#known-gaps)).
- **Client stats only**, attributed by the stats row's own `connection_id`. Host stats come later, separately.

## What a reading is, and which ones count

The raw table `session_telemetry_stats` holds one bucket per row: `session_id`, `connection_id`, `source`, `bucket_start`,
`bucket_end`, `sample_count`, `samples` (JSONB of parallel arrays: `ts`, `fps`, `latency`, `jitter`, `bitrate`, …) and
`created_at`. Every row has a `session_id`; the path to a connection is the row's own `connection_id`.

- **Pairing:** each array value belongs to the `ts` at the same position (WITH ORDINALITY), never a cross join.
- **Every non-null reading counts**, from the first reading on. Readings before the first decoded frame are included: about 2% of
  readings (5,936 of 297k in a sample), likely start-up, so they may pull fps medians down slightly. No fps reading in the sample was 0.
- **After the final disconnect: excluded, pending KC.** `disconnected_at` is the last `client_disconnected` (NULL if the
  connection reconnected after it; then nothing is excluded). 5,275 buckets in 497 connections end after it (123 of them had
  reconnects), a median 12 minutes later (90th percentile 66 min). A stream should not play after it disconnects, so these are
  left out; the count is printed by `connection_stats.sql` on every run (50,037 readings today), not stored.
- **Duplicate timestamps:** one reading per connection and `ts`, from the earliest bucket by (`created_at`, `id`), then the lowest
  array position within a bucket. A 299k-reading sample had no duplicates at all, so this ordering could not be tested against
  real ones; it only makes the result deterministic.
- **Stats without a connection_id:** 2,380 of 365,881 client rows. They are never given to a connection; the page counts them
  separately (rows and sessions).

## Approaches considered

| | How | Trade-off |
|---|---|---|
| **A. Inside the pipeline round (chosen)** | The round that saves a session's events also saves its stats rows, in the same transaction | One lifecycle, claim and retry; touches KC's pipeline and adds a table |
| B. A separate stats job | Its own schedule and processed state | Duplicates claim, retry and state: a parallel pipeline |
| C. A hand-run table | A script rebuilds it | Goes stale; a second lifecycle. Used only for the prototype |

## Table: `connection_stats`

One row per **connection and metric** with at least one counted reading (about 15k rows today).

| Column | Type | Meaning |
|---|---|---|
| connection_id | UUID | The client connection (PK with metric) |
| session_id | UUID | Its session, for the timeline link |
| metric | STRING | `fps`, `latency`, `jitter` or `bitrate`; CHECK constrained, so a new metric means changing the CHECK |
| readings | INT8 | Counted readings with a value |
| median | FLOAT8 | Of those readings: the middle one, or the mean of the middle two |
| first_ts, last_ts | TIMESTAMPTZ | First and last counted reading: how long the connection was measured |

No row = no counted reading of that metric. "No connection-linked stats" (no rows at all) is worked out in the query, not stored.
No mean, SD, mode, min or max: no page figure needs them.

## Processing (pipeline changes)

1. **Finding work** (`pipeline/read.py` `READY_SESSIONS_SQL`): candidates also include sessions with stats `created_at > since`;
   `processed_sessions` gains `stats_count` and `last_stats_at`, compared like `event_count` and `last_event_at`, so new stats
   reprocess a session even with no new events. This is enough only if stats rows are append-only (question 2).
2. **Per batch:** read the batch's client stats rows by `session_id`, apply the rules above, one row per connection and metric.
3. **Saving** (`pipeline/store.py` `save_sessions`): delete and insert the saved sessions' `connection_stats` rows in the same
   transaction as events and summaries. Readers never see a mix.
4. **History:** one `RULES_VERSION` bump reprocesses every session.
5. **Check:** `database/connection_stats.sql` (the prototype) stays as the independent recount, like `check.sql`.

**Cost of the new lookup** (EXPLAIN of `SELECT DISTINCT session_id FROM session_telemetry_stats WHERE created_at > since`): a range
scan on the existing `session_telemetry_stats_created_at_idx`, then a primary-key lookup per row for `session_id`. Not a full
scan; it grows with the 5-minute window (about 5,000 rows a day, about 17 per round), not with the table, so three months of
retention does not change it. CockroachDB suggests an index on `created_at` STORING `session_id` to skip the lookup: optional,
and KC's table (question 6).

## Dashboard: figures and queries

Two readers: Sravya wants to see whether streaming is getting better or worse; KC wants to see where it differs and open the
connections behind it. The page has four sections and nothing else.

**Typical** everywhere = the median of the connections' own medians: each connection counts once, whatever its number of readings,
and one extreme connection cannot drag the figure (an average of 20, 25, 30, 40 and 500 fps is 123; the typical value is 30).
No P10/P90, mean, mode or SD on the page.

**Default range: the steady run.** Without dates in the URL the page shows the latest unbroken run of UTC start days on which
**every metric has 30+ connections** (tentative minimum, for KC). Today that is Sep 29 – Oct 17: from Aug 3 to Sep 25 no day has
more than 28 connections per metric and most have under 10, Sep 26–28 have none, and from Sep 29 every day has 45–299. The run
extends by itself as data arrives; the date filter can still choose any range.

```
Streaming performance · Sep 29 – Oct 17 (UTC) · 19-day window · Reporter: client (default) · Measured entity: client connection

Telemetry coverage   (first section)
  total 9,334 · with linked stats 3,813 (40.9%) · no stats 5,521 (59.1%)     (each count opens its list)
  Metric    Connections with a valid reading   Of all connections   Has stats, not this metric
  fps       3,622                              38.8%                191
  latency   3,788                              40.6%                 25
  jitter    3,788                              40.6%                 25
  bitrate   3,687                              39.5%                126
  Data quality: FPS readings with no recorded first decode (kept, not "no video"); unattributed raw stats rows
  (400 rows in 148 sessions, never assigned); under-30 s connections kept and shown per card; the final-disconnect rule;
  under-30 windows are gaps; freshness (newest telemetry and last finished pipeline round).

Performance trends   (four cards, always shown, even when empty; Daily default, Weekly tab)
  FPS · frames per second       45 fps · Median of connection medians · 3,622 connections   [line per start day/week]
  Latency · unit pending        24.5   · Median of connection medians · 3,788 connections   [line per start day/week]
  Jitter · unit pending         10.5   · Median of connection medians · 3,788 connections   [line per start day/week]
  Bitrate · unit pending        2.1    · Median of connection medians · 3,687 connections   [line per start day/week]
  Each card links its under-30 s count and lists its plotted values as keyboard-reachable links under the chart.

Compare client environments   tabs fps | latency | jitter | bitrate, then All devices | Desktop | Mobile | …
  OS · browser         Typical fps   Connections
  Windows · Chrome     49            1,668
  …                                  (every group with 50+ connections measuring the metric, most first)
  Other                —             65   (all smaller groups: a count only, no value; expands to each small group)

Connection findings
  No stats             5,521   (click to open the connections without linked stats)
  Low FPS              pending target
  High latency         pending units
  High jitter          pending definition
  Frequent frame skips pending formula
  Slow decoding        pending definition
```

One short query per block (backend/queries.ts), each commented with its grain and denominator:
- **Steady run** (grain: start day × metric over all data): connections per metric per day; the latest run where all four are 30+.
- **Coverage** (grain: connection; denominator: connections started in the range): total, with any stats row, without; plus raw
  client rows with no connection_id in those sessions. Coverage also read in the same range against every metric for the
  "has stats, not this metric" column.
- **Typical per metric, per metric and start day, and per metric and start week (Monday, UTC)** (grain: connection × metric).
  A day or week under 30 is a gap, never a zero; its tooltip says how many connections it had. Clicking a point opens that
  day's or week's connections measuring the metric. Weekly is the same calculation on the connections that started that week.
- **Environment** (grain: connection × metric, per device or all devices, per OS · browser): typical and n. Groups under 50 are
  summed into Other from their own connections (not from averaged groups), and Other's count opens exactly those connections.

Every count opens its list with the same filter, and `npm run verify` checks each one: the count equals its list, the days and
weeks add up to each metric's total, the under-30 s counts equal their lists, and the groups plus Other add up to it.

### Findings kept off the page

- **Short connections run at lower fps.** Connections measured under 30 s (first to last reading) have a typical fps of 30
  (953 connections, all data) against 49 for those measured 30 s or more (2,848).
- **4,687 connections sent readings; 3,996 have a stats row.** The other 691: 657 sent readings whose four values were all empty,
  and 34 sent readings only after their final disconnect.
- **No minimum number of readings.** A connection with one reading counts like any other. A minimum shifts the answer rather than
  steadying it:

| Min readings | fps connections | fps typical | latency connections | latency typical | jitter connections | jitter typical | bitrate connections | bitrate typical |
|---|---|---|---|---|---|---|---|---|
| 1 (all, used) | 3,801 | 45 | 3,971 | 24 | 3,971 | 10.5 | 3,870 | 2.1 |
| 30 | 2,881 | 48 | 2,976 | 25 | 2,976 | 13.5 | 2,946 | 2.2 |
| 120 | 2,188 | 51 | 2,219 | 25.5 | 2,219 | 13.5 | 2,207 | 2.7 |

All data (Aug 3 – Oct 17). Raising the minimum drops short connections, which run at lower fps, so it raises typical fps by 6;
that is the finding above, not noise.

## Known gaps

- **Freezes inside otherwise good connections are invisible.** Connection A (a 56-minute session) ran 212 s straight below 30 fps.
  Its median fps is 53 and its own 10th percentile 35, so neither its median nor any percentile across connections shows it.
  A sustained-drop tag (one of the handoff's "defensible tags") comes back once KC confirms the target fps; until then this is a
  stated blind spot, not fixed with a chosen percentile.
- **Tags:** none yet, on purpose. They return with a confirmed target fps and units.

## Questions for KC

1. Approve the pipeline change: `stats_count` and `last_stats_at` on `processed_sessions`, the `connection_stats` table, the save
   in `save_sessions`.
2. Are `session_telemetry_stats` rows append-only? If rows can be updated in place, the count and latest-time check misses changes.
3. What are the readings after the final disconnect (497 connections, typically 12 minutes later): exclude (proposed) or count?
4. Units and meaning of latency, jitter and bitrate, and which bitrate direction is worse.
5. The target fps, so a sustained-drop tag can come back.
6. The optional index on `created_at` STORING `session_id`.
7. Host stats: the same table later, separately?
8. `no_stats` as a state worked out in queries rather than a stored tag?
9. The two tentative minimums: 30 connections per metric for a day to be plotted (and to start the steady run), 50 for an
   OS · browser to get its own row.
