# GameArena — pipeline and database architecture

Source: `main` at `6f7b693` (the merge of `fab287d`). The pipeline lifecycle (READ → SEPARATE → TAG → SUMMARISE → SAVE) is in
[PIPELINE_FLOW.md](PIPELINE_FLOW.md) and is not repeated here. Numbers are from the local copy of the data.

## 1. Architecture

```mermaid
flowchart LR
    subgraph RAW["Raw (read only)"]
        E[("session_telemetry_events")]
        S[("session_telemetry_stats")]
        U[("session_client_connections")]
    end
    subgraph PY["pipeline/"]
        R["read.py"] --> C["classify.py + rules.py + useragent.py"] --> W["store.py"]
    end
    subgraph DER["gamearena_derived"]
        CS[("client_connection_summary")]
        CE[("client_events")]
        ST[("connection_stats")]
        PS[("processed_sessions")]
        PR[("pipeline_rounds")]
    end
    E & S & U --> R
    W --> CS & CE & ST & PS & PR
    CS & CE & ST & PS & PR --> Q["backend/queries.ts"]
    E --> Q
    Q --> P1["/ (Connections)"] & P2["/summary"] & P3["/stats"]
    CHK["database/check.sql"] -.->|recounts| DER
    VER["backend/verify.ts"] -.->|recounts| Q
```

`check.sql` recomputes every derived row from the raw tables; `verify.ts` checks every dashboard number equals the list it opens.

## 2. Files

| File | Job (one line) | Reads → Writes |
|---|---|---|
| `pipeline/__main__.py` | Runs rounds: find, pick, classify, save; retries; `run`, `status`, `check` | settings → rounds |
| `pipeline/config.py` | Settings from `ANALYTICS_*` env vars; refuses a raw database as the derived one | env → — |
| `pipeline/db.py` | Opens the database connection with the statement timeout | config → connection |
| `pipeline/read.py` | Finds ready sessions; reads events, stats, user agents per batch | raw + `processed_sessions` → memory |
| `pipeline/classify.py` | Splits events by connection, summarises it, computes stats medians | memory → rows |
| `pipeline/rules.py` | Event rules, error types, `RULES_VERSION`, 2 s short-connection rule | — |
| `pipeline/useragent.py` | Device, OS, browser from the user agent | user agent → fields |
| `pipeline/store.py` | Claims sessions, replaces their rows in one transaction, records rounds | rows → all five derived tables |
| `pipeline/status.py` | `just status` and `just check` output | derived (+ raw for check) → terminal |
| `pipeline/requirements.txt` | Python dependencies | — |
| `pipeline/tests/test_classify.py` | Unit tests: rules, outcomes, disconnect, stats summary | — |
| `pipeline/tests/test_useragent.py` | Unit tests: user-agent parsing | — |
| `pipeline/tests/database_tests.py` | Pipeline on a throwaway database: claims, retries, late data, check.sql | test DB |
| `database/setup.sql` | Creates the five derived tables; safe to rerun | — → derived |
| `database/check.sql` | Independent recount of every derived row from raw | raw + derived → terminal |
| `database/reports/report.sql` | `just report`: per-connection picture | derived → terminal |
| `database/reports/investigate.sql` | `just investigate`: open questions | raw + derived → terminal |
| `backend/queries.ts` | Every dashboard SQL query; one WHERE per count and its list | derived (+ raw events for timelines) → pages |
| `backend/verify.ts` | `npm run verify`: each number equals its list; totals from raw | raw + derived → terminal |
| `frontend/app/page.tsx` | `/`: outcome tree, error families, devices, side sheet | queries.ts |
| `frontend/app/summary/page.tsx` | `/summary`: health, error types, daily errors, durations, devices | queries.ts |
| `frontend/app/stats/page.tsx` | `/stats`: coverage, four trends, fps ranges, OS · browser | queries.ts |
| `frontend/app/layout.tsx` | HTML frame | — |
| `frontend/app/globals.css` | Styles | — |
| `frontend/app/sign-in/page.tsx` | Google sign-in page | — |
| `frontend/app/api/auth/[...all]/route.ts` | Better Auth endpoints | auth DB |
| `frontend/components/Outcomes.tsx` | Outcome tree | `getOverview`, `getFamilies`, `getErrors` |
| `frontend/components/ErrorFamilies.tsx` | Families inside "with errors" | props |
| `frontend/components/TreeRow.tsx` | One tree row with its count link | props |
| `frontend/components/Devices.tsx` | Errors by device type, OS, browser | `getAgents`, `getAgentErrors` |
| `frontend/components/Sheet.tsx` | Side panel: the list behind a number | `countCohort`, `listCohort` |
| `frontend/components/ConnectionView.tsx` | One connection: milestones, errors, timeline | `getConnection`, `getConnectionEvents` |
| `frontend/components/Timeline.tsx` | Raw events of a connection, paged | `getTimeline`, `countTimeline` |
| `frontend/components/TypeDetail.tsx` | Detail above one error type's list | `getTypeDetail` |
| `frontend/components/Freshness.tsx` | Newest data and last finished round | `getFreshness` |
| `frontend/components/DateFilter.tsx` | From/to day pickers (UTC) | URL |
| `frontend/components/PageNav.tsx` | Links between pages | — |
| `frontend/components/Pager.tsx` | Previous / next | — |
| `frontend/components/AutoRefresh.tsx` | Reloads `/` every 5 min | — |
| `frontend/components/CloseOnEscape.tsx` | Escape closes the sheet | — |
| `frontend/components/summary/Health.tsx` | Clean vs with errors | props |
| `frontend/components/summary/SplitBar.tsx` | One bar in parts | props |
| `frontend/components/summary/ErrorTypes.tsx` | One tile per error type | props |
| `frontend/components/summary/DailyErrors.tsx` | Errors per day: curve and calendar | props |
| `frontend/components/summary/Durations.tsx` | How long connections with errors lasted | props |
| `frontend/components/summary/AffectedDevices.tsx` | Device groups × error types | `getGroups` |
| `frontend/components/summary/ErrorMatrix.tsx` | The % table of AffectedDevices | props |
| `frontend/components/summary/colors.ts` | Colours per error type | — |
| `frontend/components/stats/Trend.tsx` | One metric card: typical value, under-30 s count, chart | props |
| `frontend/components/stats/DailyChart.tsx` | Typical value per day or week; gaps under 30 | props |
| `frontend/components/stats/BarChart.tsx` | Clickable bars (fps ranges, OS · browser) | props |
| `frontend/components/stats/Environment.tsx` | OS · browser bars per metric and device | props, `barGroups` |
| `frontend/components/charts/useChart.ts` | Draws one ECharts chart | — |
| `frontend/components/charts/TrendChart.tsx` | Daily errors curve | props |
| `frontend/components/charts/Tabs.tsx` | Tabs inside a card | — |
| `frontend/components/auth/SignInButton.tsx`, `SignOutButton.tsx` | Sign in / out | auth |
| `frontend/lib/links.ts` | URL ↔ view and cohort (same filter for count and list) | URL |
| `frontend/lib/format.ts` | Values → screen text | — |
| `frontend/lib/weeks.ts` | Calendar days for Daily errors | — |
| `frontend/lib/auth/*.ts` | Sign-in rules, Better Auth server and client, policy tests | auth DB |
| `frontend/proxy.ts` | Host check and sign-in before every request | — |
| `frontend/scripts/start-database.ts` | Starts Docker before `npm run dev` | — |
| `frontend/scripts/auth-migrate.ts` | Creates Better Auth tables | auth DB |
| `frontend/next.config.ts`, `tsconfig.json` | Next.js and TypeScript settings | — |
| `justfile` | `setup`, `run`, `live`, `full`, `rebuild`, `status`, `check`, `test`, `test-db`, `dev`, `verify` | — |
| `package.json` | npm scripts (`dev`, `verify`, `test:auth`) | — |
| `README.md` | Start here | — |
| `docs/PIPELINE_FLOW.md` | Lifecycle, visual | — |
| `docs/stats-design.md` | Stats design and decisions | — |
| `docs/configuration.md`, `deployment.md`, `authentication.md`, `troubleshooting.md`, `limitations.md` | Setup and operation | — |

## 3. Pipeline and Stats

### Stats ingestion

```mermaid
flowchart TD
    A[("session_telemetry_stats")] --> B["READY_SESSIONS_SQL: new events or new client stats rows<br/>(created_at > since) mark a session"]
    B --> C["STATS_SQL per batch of 200 sessions:<br/>source = client, connection_id NOT NULL, created_at <= now()"]
    A -.->|"connection_id NULL or source = host"| X1["not read (excluded)"]
    C --> D["key = (session_id, connection_id)"]
    D --> E["only connections stored in client_connection_summary<br/>(short ≤ 2 s or event-less connections get no stats)"]
    E --> F["pair value[i] with ts[i]; both JSON numbers, else skipped (never 0)"]
    F --> G{"ts > final disconnect?"}
    G -- yes --> X2["dropped; check.sql prints readings_after_disconnect"]
    G -- "no, or no final disconnect" --> H["per connection and metric:<br/>readings, statistics.median, first_ts, last_ts"]
    H --> I["store.py: delete + insert in the batch transaction"]
    I --> J[("connection_stats")]
```

Rules, as coded (`classify.summarize_stats`, check.sql block "connection_stats"):

- **Pairing:** `zip(ts, values)` by position; a non-array `ts` or metric gives no readings; `null`, strings and booleans are skipped.
- **Attribution:** only rows with their own `connection_id` and the same `session_id`. Rows without one are never matched;
  nothing in the code counts them (the number below is from this doc's query).
- **Disconnect:** readings with `ts` after `disconnected_at` are dropped. `disconnected_at` is null when the connection came
  back after its last disconnect; then nothing is dropped. The dropped count is only printed by `just check`, not stored.
- **Median:** Python `statistics.median`; check.sql `percentile_cont(0.5)`. Both return the middle value for an odd count
  and the mean of the two middle values for an even count, so they agree (compared to 1e-9).
- **Stats page:** median of connection medians per metric, and the count of connections whose `last_ts - first_ts < 30 s`.
  There is no percentile line.

### Execution and transactions

```mermaid
flowchart TD
    A["INSERT pipeline_rounds status=running · COMMIT"] --> B["READY_SESSIONS_SQL · COMMIT"]
    B --> C["Batch of BATCH_SIZE=200"]
    C --> D["Tx 1: PICK_SQL<br/>INSERT … ON CONFLICT (session_id) DO UPDATE round_id, picked_up_at<br/>only if free, expired (30 min) or changed · COMMIT"]
    D --> E["Tx 2: read events, stats, user agents · classify<br/>MARK_SAVED_SQL (own round_id, rules_version ≤ ours)<br/>DELETE 3 tables · INSERT rows · count · COMMIT"]
    E --> C
    D & E -.->|"SerializationFailure: rollback, retry up to 5 times, 1 s apart"| D
    E -- "other error" --> F["rollback · RELEASE_SQL picked_up_at = NULL · COMMIT"]
    F --> G["pipeline_rounds status=failed"]
    C -- "no more batches" --> H["pipeline_rounds status=ok · COMMIT"]
```

No advisory lock. Ownership is the `processed_sessions` row: one `PICK_SQL` statement per batch decides which round has
each session, and only that round's `MARK_SAVED_SQL` matches. CockroachDB transactions are serializable.

## 4. Derived tables (`database/setup.sql`)

```mermaid
flowchart LR
    PR["pipeline_rounds<br/>round_id"] -- round_id --> PS["processed_sessions<br/>session_id"]
    PS -- session_id --> CS["client_connection_summary<br/>connection_id"]
    PS -- session_id --> CE["client_events"]
    PS -- session_id --> ST["connection_stats<br/>(connection_id, metric)"]
    CS -- connection_id --> CE
    CS -- connection_id --> ST
```

Logical links only; there are no foreign keys.

**client_connection_summary** — one row per stored client connection. PK `connection_id`. Indexes: `(session_id)`;
`(started_at) STORING (…)` for the dashboard. CHECK on `outcome`.

| Column | Type | Meaning |
|---|---|---|
| connection_id | UUID | PK |
| session_id | UUID NOT NULL | Its session |
| started_at | TIMESTAMPTZ NOT NULL | connected_at, or first event; the date filter |
| connected_at | TIMESTAMPTZ NULL | First client_connected |
| ice_gathering_complete_at | TIMESTAMPTZ NULL | First ice.gathering.complete |
| first_decode_at | TIMESTAMPTZ NULL | First decoded frame; null = no video |
| disconnected_at | TIMESTAMPTZ NULL | Last disconnect; null if it reconnected after it |
| client_logged_events | BOOL NOT NULL | The client logged at least one event |
| has_errors | BOOL NOT NULL | Any error row |
| error_count | INT8 NOT NULL | Its error rows |
| error_type | STRING NULL | One type by priority (`ERROR_TYPES`) |
| error_type_at | TIMESTAMPTZ NULL | First error of that type |
| first_error_at | TIMESTAMPTZ NULL | First error |
| lifecycle_complete | BOOL NOT NULL | connected ≤ first decode ≤ disconnected |
| outcome | STRING NOT NULL | One of five outcomes (CHECK) |
| error_sequence | STRING NOT NULL | Error categories in first-seen order |
| reconnect_count | INT8 NOT NULL | WebSocket reconnects |
| user_agent | STRING NULL | As logged |
| device_type, os_name, browser_name, browser_engine | STRING NULL | From `useragent.py` |

**client_events** — one row per error, warning or activity event of a stored connection. PK `id`. Indexes: `(session_id)`;
`(connection_id) STORING (kind, event_family, category, signature, stage)`. CHECK on `kind`.

| Column | Type | Meaning |
|---|---|---|
| id | UUID | PK; the raw event id |
| session_id, connection_id | UUID NOT NULL | Its session and connection |
| recorded_at | TIMESTAMPTZ NOT NULL | As logged |
| source | STRING NOT NULL | client, host or system |
| level | STRING NOT NULL | info, warn, error as logged |
| event | STRING NOT NULL | Event name |
| stage | STRING NULL | Client stage |
| kind | STRING NOT NULL | error, activity, warning (CHECK) |
| event_family | STRING NOT NULL | webrtc, websocket, media, uncategorized |
| category | STRING NOT NULL | Matching rule |
| signature | STRING NOT NULL | Label that groups the same errors |

**connection_stats** — one row per stored connection and metric with at least one reading. PK `(connection_id, metric)`.
Index `(session_id)`. CHECK `metric IN ('fps','latency','jitter','bitrate')`. No row = no reading.

| Column | Type | Meaning |
|---|---|---|
| connection_id | UUID NOT NULL | PK part |
| session_id | UUID NOT NULL | For replace by session |
| metric | STRING NOT NULL | PK part (CHECK) |
| readings | INT8 NOT NULL | Readings kept |
| median | FLOAT8 NOT NULL | `statistics.median` of them |
| first_ts | TIMESTAMPTZ NOT NULL | First reading kept |
| last_ts | TIMESTAMPTZ NOT NULL | Last reading kept; with first_ts, the under-30 s count |

**processed_sessions** — one row per session picked up. PK `session_id`. Indexes `(last_event_at)`, `(rules_version)`.
CHECK on `end_reason`.

| Column | Type | Meaning |
|---|---|---|
| session_id | UUID | PK |
| last_event_at | TIMESTAMPTZ NOT NULL | Newest raw event when saved |
| event_count | INT8 NOT NULL | Raw events when saved |
| end_reason | STRING NOT NULL | session_ended or inactive |
| rules_version | INT8 NOT NULL | Rules it was saved with |
| round_id | UUID NULL | Round that owns it |
| picked_up_at | TIMESTAMPTZ NULL | When claimed; null = given back |
| processed_at | TIMESTAMPTZ NULL | When last saved |
| stats_count | INT8 NOT NULL DEFAULT 0 | Client stats rows when saved |
| last_stats_at | TIMESTAMPTZ NULL | Newest stats created_at when saved |

**pipeline_rounds** — one row per round. PK `round_id`. CHECK on `status`.

| Column | Type | Meaning |
|---|---|---|
| round_id | UUID DEFAULT gen_random_uuid() | PK |
| started_at | TIMESTAMPTZ NOT NULL DEFAULT now() | Start |
| finished_at | TIMESTAMPTZ NULL | End |
| status | STRING NOT NULL | running, ok, failed |
| sessions | INT8 NOT NULL DEFAULT 0 | Sessions saved |
| error | STRING NULL | Why it failed |

**Raw tables** (local DDL; fields the code reads):

| Table | Fields read | Indexes |
|---|---|---|
| session_telemetry_events | id, session_id, connection_id, connection_role, source, event_type, level, message, payload, recorded_at | (session_id, recorded_at), (session_id, event_type), (recorded_at) |
| session_telemetry_stats | session_id, connection_id, source, samples (ts, fps, latency, jitter, bitrate), created_at | (session_id, bucket_start), (created_at), (bucket_start), (bucket_end) |
| session_client_connections | id (= connection_id), session_id, user_agent | (session_id) |

## 5. Dashboard lineage

```mermaid
flowchart LR
    A["Coverage"] --> A1["getCoverage"] --> A2["count, EXISTS"] --> CS & ST
    B["Trend cards"] --> B1["getPeriod / getStatsDays / getStatsWeeks"] --> B2["percentile_cont(0.5) of median"] --> CS & ST
    C["FPS ranges"] --> C1["getFpsBands"] --> C2["count FILTER median range"] --> CS & ST
    D["OS · browser"] --> D1["getEnvironments + barGroups"] --> D2["percentile_cont(0.5) per group"] --> CS & ST
    F["Any count"] --> F1["countCohort / listCohort"] --> F2["same WHERE"] --> CS
    G["/ and /summary"] --> G1["getOverview, getFamilies, getDayCounts, getDurations, getGroups"] --> CS & CE
    H["Connection view"] --> H1["getConnection, getConnectionEvents, getTimeline"] --> CS & CE & E[("raw events")]
    CS[("client_connection_summary")]
    ST[("connection_stats")]
    CE[("client_events")]
```

All Stats figures are computed at query time; only per-connection `readings`, `median`, `first_ts`, `last_ts` are stored.
Every query filters connections by `started_at` (UTC day), which has its own index.

| Section | Grain | Denominator / value |
|---|---|---|
| Coverage | connection | all connections started in range; with stats = has a `connection_stats` row |
| Trend headline | connection × metric | connections with that metric; median of their medians; under-30 s count |
| Daily / weekly point | connection × metric × start day / week | same; a point under 30 connections is a gap |
| FPS ranges | connection with fps | median fps in [<30, 30–45, 45–55, 55+) |
| OS · browser | connection × metric × group | largest 10 groups with 50+ connections; rest = Other |
| Click-through | connection | the same WHERE as the count (`statsWhere`) |

## 6. Findings

| Finding | Number | Effect on the page |
|---|---|---|
| Stats coverage | Of 9,760 connections: 4,687 have a raw client stats row, 3,996 a `connection_stats` row, 5,764 none. The 691 gap: 656 rows with no number pairs, 35 with readings only after the final disconnect | "With stats" = has a `connection_stats` row |
| Rows without connection_id | 2,380 client rows in 387 sessions (of 365,881 client rows) | Not shown, never attributed |
| Readings after final disconnect | fps 48,634 · latency 49,340 · jitter 49,340 · bitrate 49,123 (kept: about 3.53 M per metric) | Not in any median |
| FPS clusters | Connection medians: 828 near 30, 774 near 60 (of 3,801). Raw readings, 5,000-row sample: 6.9% near 30, 28.4% near 60 (of 48,987) | Typical fps (45) sits between two modes; FPS ranges show both |
| Units | `ts` = epoch ms (5,000 rows: `ts[0]` = `bucket_start`). Others UNKNOWN: no producer code in this repo | Latency, jitter, bitrate say "unit pending" |
| Data end | Raw events end 2026-10-17 08:44 UTC; raw stats 08:47 UTC; last round 2026-12-16 | Steady range ends Oct 17 |

```sql
-- Coverage
SELECT count(*), count(*) FILTER (WHERE EXISTS (SELECT 1 FROM connection_stats s WHERE s.connection_id = c.connection_id))
FROM client_connection_summary c;                                   -- connections, with connection_stats
SELECT count(*) FROM client_connection_summary c WHERE EXISTS (SELECT 1 FROM session_telemetry_stats s
  WHERE s.connection_id = c.connection_id AND s.session_id = c.session_id AND s.source::TEXT = 'client');  -- with a raw row
-- Rows without connection_id
SELECT source::TEXT, connection_id IS NOT NULL, count(*), count(DISTINCT session_id) FROM session_telemetry_stats GROUP BY 1, 2;
-- FPS medians near 30 and 60
SELECT count(*) FILTER (WHERE median BETWEEN 28 AND 32), count(*) FILTER (WHERE median BETWEEN 58 AND 62), count(*)
FROM connection_stats WHERE metric = 'fps';
-- Freshness
SELECT max(recorded_at) FROM session_telemetry_events WHERE recorded_at <= now();
SELECT max(created_at) FROM session_telemetry_stats WHERE created_at <= now();
-- ts unit
SELECT min((samples->'ts'->0)::FLOAT8 / 1000 - extract(epoch FROM bucket_start)), max(…) FROM (… LIMIT 5000);
```

The 691 split and the after-disconnect counts use check.sql's pairing, but only on the rows they need: connections with no
`connection_stats` row, and buckets ending after the disconnect (sample check: the last `ts` never passes `bucket_end`).
A single pass over all 3.5 M readings ran the 2 GB local database out of memory.

## 7. Rules and tests

| Rule | Test |
|---|---|
| Event classification, first rule wins | `test_classify.py` `Rules.test_the_first_rule_wins_when_several_fit`, `test_no_rule_is_hidden_by_an_earlier_one` |
| Error / warning / activity | `test_ice_candidate_701_is_a_warning`, `test_reconnects_and_closed_socket_are_activity`, `test_unknown_error_is_still_an_error` |
| Lifecycle and outcome | `FiveOutcomes.*`, `TheEnd.*` |
| Short connections (≤ 2 s) | `test_connect_and_disconnect_within_two_seconds_is_dropped`; `database_tests.py` `test_short_connections_are_left_out_and_counted` |
| User agents | `test_useragent.py` `test_real_user_agents`, `test_missing_or_unreadable_is_unknown` |
| Stats pairing | `StatsSummary.test_each_metric_uses_only_its_own_numbers`, `test_values_without_a_ts_are_left_out` |
| Median | `StatsSummary.test_an_even_count_takes_the_middle_two` |
| Disconnect cut | `StatsSummary.test_readings_after_the_final_disconnect_are_left_out`; `test_stats_are_saved_per_connection_and_metric` |
| Rows without connection_id, host rows | `test_stats_are_saved_per_connection_and_metric` |
| Odd payloads | `test_odd_stats_payloads_do_not_stop_the_pipeline`, `test_odd_payloads_do_not_stop_the_pipeline` |
| Late stats | `test_stats_that_arrive_later_classify_the_session_again` |
| Database check | `test_just_check_fails_when_a_result_is_wrong`, `test_python_and_check_sql_agree_on_every_combination`; `npm run verify` |
| Claims and retries | `test_two_pipelines_share_the_work_without_doubles`, `test_a_killed_pipeline_s_sessions_are_taken_over_after_the_timeout`, `test_a_failure_in_the_middle_of_saving_keeps_the_old_rows` |

## 8. Reliability and limits

- **RULES_VERSION = 16:** raising it reclassifies every session; older rules never overwrite newer results.
- **Stats changes:** a session is redone when its client stats row count or newest `created_at` differs from what was saved.
  An in-place edit that changes neither is missed.
- **Late data:** normal rounds look back `LOOKBACK_HOURS = 24` before the last saved event; `just full` compares everything.
- **Replace, not append:** delete + insert per session in one transaction, so reruns give the same rows.
- **Failed batch:** rolled back and given back at once; if that fails too, free after `CLAIM_TIMEOUT_MINUTES = 30`.
- **Independent checks:** `just check` (SQL recount of every derived row) and `npm run verify` (every number = its list).
- **Indexes (EXPLAIN):** the late-stats lookup scans raw stats `(created_at)` by range; `STATS_SQL` uses
  `(session_id, bucket_start)`, then the primary key. The `stats` CTE in `READY_SESSIONS_SQL` (count and newest `created_at`
  per candidate session) is a **full scan** of raw stats on every round: the first thing to fix on a larger database.
- **Cost:** the stats recount in `just check` expands every reading of every processed session.

## 9. Open questions

1. Units of latency, jitter and bitrate, and which bitrate direction is worse.
2. Target fps (streams run at 30 or 60).
3. Should readings after the final disconnect stay out?
4. Can stats rows be edited in place, or only added?
5. Minimums: 30 connections per day, 50 per OS · browser group.
