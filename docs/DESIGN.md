# GameArena analytics: design

Raw telemetry → Python pipeline (every 5 min) → 5 derived tables → dashboard.
The pipeline only reads the raw tables. It writes only to `gamearena_derived`.

```mermaid
flowchart LR
    subgraph raw["Raw (read only)"]
        E[(session_telemetry_events)]
        S[(session_telemetry_stats)]
        U[(session_client_connections)]
    end
    subgraph pipeline["pipeline/"]
        R[read.py] --> C[classify.py + rules.py] --> W[store.py]
    end
    subgraph derived["gamearena_derived"]
        CS[(client_connection_summary)]
        CE[(client_events)]
        ST[(connection_stats)]
        PS[(processed_sessions)]
        PR[(pipeline_rounds)]
    end
    E & S & U --> R
    W --> CS & CE & ST & PS & PR
    derived --> Q[backend/queries.ts] --> D["/ · /summary · /stats"]
```

## What one session becomes

A session (one game stream) can have several client connections, because a player can reconnect or join from a second device.
Everything is worked out per connection.

```mermaid
flowchart TD
    S["One session<br/>raw events · stats rows · user agents"] --> A["Connection A"]
    S --> B["Connection B"]
    S --> C["Connection C, 2 s or less"]
    C --> X["left out, counted"]
    A --> R1["1 row in client_connection_summary<br/>milestones · outcome · errors · device"]
    A --> R2["n rows in client_events<br/>errors · warnings · activity (info is skipped)"]
    A --> R3["up to 4 rows in connection_stats<br/>fps · latency · jitter · bitrate"]
    S --> P["1 row in processed_sessions<br/>what was seen · rules version · which round"]
```

## One round (every 5 min)

```mermaid
sequenceDiagram
    participant M as __main__.py
    participant RAW as raw tables
    participant DB as gamearena_derived
    M->>DB: pipeline_rounds: new row, status running
    M->>RAW: read.find_ready_sessions (finished, or changed since saved)
    loop each batch of 200 sessions
        M->>DB: store.pick_sessions: claim them in processed_sessions
        M->>RAW: read events, stats and user agents of the batch
        M->>M: classify.classify_session + classify.summarize_stats
        M->>DB: one transaction: delete the batch's old rows, insert new rows in 4 tables
    end
    M->>DB: pipeline_rounds: status ok (or failed with the error)
```

- **Finished** means 10 min after `session_ended`, or 2 h with no events.
- **Changed** means a different event count, last event time, stats rows or rules version from what `processed_sessions` recorded. Such a session is done again from scratch.
- **The claim** means two pipelines never do the same session. A failed batch rolls back, its old rows stay, and it is given back for the next round.

## How one connection's stats are worked out

```mermaid
flowchart LR
    A["stats rows of this connection<br/>ts: t1 t2 t3 t4<br/>fps: 58 null 60 59"] --> B["pair by position<br/>null skipped, never 0"]
    B --> C{"reading after the<br/>final disconnect?"}
    C -- yes --> D["dropped<br/>(just check counts them)"]
    C -- no --> E["fps: readings 3, median 59<br/>first_ts t1, last_ts t4"]
    E --> F[("connection_stats")]
```

Stats rows with no `connection_id`, and rows reported by the host, are never read.

## Where things live

| File | What it does |
|---|---|
| `pipeline/rules.py` | **All rules:** `RULES` (event → kind, family, category), `ERROR_TYPES` (priority), `SHORT_CONNECTION_SECONDS = 2`, `RULES_VERSION` |
| `pipeline/classify.py` | Applies the rules: connection lifecycle, `decide_outcome`, `summarize_stats` |
| `pipeline/useragent.py` | User agent → device, OS, browser |
| `pipeline/read.py` | All SQL that reads the raw tables |
| `pipeline/store.py` | All SQL that writes: claim, replace, record the round |
| `pipeline/__main__.py` | Runs rounds and batches, retries, `run` / `status` / `check` |
| `pipeline/config.py` | Settings (`ANALYTICS_*`): table names, batch size, timings |
| `database/setup.sql` | Creates the 5 derived tables |
| `database/upgrade_from_v15.sql` | Upgrades a database of the version before in place, keeping its history (docs/deployment.md) |
| `database/check.sql` | Recounts connections, events and sessions from raw in plain SQL; must find 0 mismatches |
| `database/check_stats.sql` | Recounts `connection_stats` from raw, about 3,000 raw rows at a time |
| `backend/queries.ts` | Every dashboard query |
| `backend/verify.ts` | Checks that every dashboard number equals the list it opens |

## Tables (`database/setup.sql`)

**client_connection_summary** — one row per client connection. Key: `connection_id`.

| Column | Meaning |
|---|---|
| connection_id, session_id | The connection and its session |
| started_at | Connected time (or first event); the date filter |
| connected_at, ice_gathering_complete_at, first_decode_at, disconnected_at | Milestones; `first_decode_at` null = no video |
| client_logged_events | The client logged at least one event |
| has_errors, error_count, first_error_at | Its errors |
| error_type, error_type_at | One error type, picked by priority (not proven cause) |
| error_sequence | Error categories in first-seen order |
| lifecycle_complete | connected ≤ first decode ≤ disconnected |
| outcome | One of five, below |
| reconnect_count | WebSocket reconnects |
| user_agent, device_type, os_name, browser_name, browser_engine | Client environment |

**client_events** — one row per error, warning or activity event. Info events are not stored. Key: `id` (raw event id).

| Column | Meaning |
|---|---|
| id, session_id, connection_id, recorded_at | Which event, when |
| source, level, event, stage | As logged |
| kind | `error`, `warning` or `activity` |
| event_family | `webrtc`, `websocket`, `media` or `uncategorized` |
| category | The rule that matched |
| signature | Groups identical errors |

**connection_stats** — one row per connection and metric that has readings. Key: `(connection_id, metric)`.

| Column | Meaning |
|---|---|
| connection_id, session_id | The connection |
| metric | `fps`, `latency`, `jitter` or `bitrate` |
| readings | Readings used |
| median | Median of those readings |
| first_ts, last_ts | First and last reading; used to count connections measured under 30 s |

**processed_sessions** — one row per session. Key: `session_id`.

| Column | Meaning |
|---|---|
| last_event_at, event_count, stats_count, last_stats_at | What the session looked like when it was saved; a change means redo it |
| end_reason | `session_ended` or `inactive` |
| rules_version | Rules it was saved with |
| round_id, picked_up_at, processed_at | Which round claimed it, and when it was claimed and saved |

**pipeline_rounds** — one row per round. Key: `round_id`.
Columns: `started_at`, `finished_at`, `status` (`running` / `ok` / `failed`), `sessions` (sessions saved), `error`.

Links: `session_id` and `connection_id` join the tables. There are no foreign keys.

## Rules

| Rule | Where |
|---|---|
| Event → `kind`, `event_family`, `category`: the first matching rule wins | `rules.RULES` |
| Connections of ≤ 2 s are left out and counted | `rules.SHORT_CONNECTION_SECONDS`, `classify.is_short_connection` |
| `error_type` priority: webrtc failed → ICE failed → ws_error → other_error | `rules.ERROR_TYPES` |
| Outcome: no video ± errors; video with errors; video, no errors, complete or incomplete | `classify.decide_outcome` |
| Stats: value[i] pairs with ts[i]; non-numbers are skipped, never 0; readings after the final disconnect are dropped; rows with no `connection_id` are never assigned | `classify.summarize_stats` |
| Median = `statistics.median` (equal to SQL `percentile_cont(0.5)`) | `classify.summarize_stats`, `check_stats.sql` |
| Change `RULES_VERSION` and every session is redone, except one whose raw data expired (fewer raw events or stats rows than saved): its rows are kept | `rules.RULES_VERSION`, `read.READY_SESSIONS_SQL`, `store.PICK_SQL` |

## Checks

`just test` (unit) · `just test-db` (pipeline on a throwaway database) · `just check` (SQL recount, must be all 0) · `npm run verify` (every number = its list).

## Open questions for KC

- Units: no unit is stored. The page shows latency and jitter in ms (the team's reading, to confirm) and bitrate as stored, with no unit.
- A day is plotted, and counts toward the default range, from 30 connections per metric (`DAY_MIN`, tentative).
- An OS · browser shows its typical value from 50 connections (`GROUP_MIN`); under that the table shows "—" and the count.
- FPS ranges under 30, 30–45, 45–55 and 55+: are these the right cut points?
- Readings after the final disconnect are dropped (196,437 locally); keep dropping them, or count them separately?

## Limits

- Only the first decoded frame is logged: when video stops or comes back is unknown. A reconnect is the WebSocket, not video.
- No recorded error does not prove there was no problem; the client may not have logged it.
- `disconnected_at` is empty when the client connected again after its last disconnect.
- Missed until `just rebuild`: a raw edit that keeps a session's counts and newest times, a deleted session, a user agent that
  arrives after its session was processed.
- `just check` recounts from the raw telemetry: once raw rows expire, it reports the kept rows of those sessions as extra or wrong.
- Device, OS and browser come from the user agent; versions are not kept (Windows 10 and 11 look the same, Brave says Chrome).
- `error_type` is a reporting priority, not a proven cause.
