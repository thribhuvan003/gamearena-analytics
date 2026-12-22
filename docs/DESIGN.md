# GameArena analytics: design

Raw telemetry → Python pipeline (every 5 min) → 7 derived tables → dashboard.
The pipeline only reads the raw tables. It writes only to `gamearena_derived`.

```mermaid
flowchart LR
    subgraph raw["Raw (read only)"]
        E[(session_telemetry_events)]
        S[(session_telemetry_stats)]
        U[(session_client_connections)]
        H[(host_sessions)]
        O[(third_party_organization)]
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
        SE[(sessions)]
        OR[(organizations)]
    end
    E & S & U & H & O --> R
    W --> CS & CE & ST & PS & PR & SE & OR
    derived --> Q[backend/queries.ts] --> D["/ · /summary · /stats · /clients"]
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
    S --> SS["1 row in sessions<br/>organization · start · end · end reason (from host_sessions)"]
```

## One round (every 5 min)

```mermaid
sequenceDiagram
    participant M as __main__.py
    participant RAW as raw tables
    participant DB as gamearena_derived
    M->>DB: pipeline_rounds: new row, status running
    M->>DB: store.refresh_from_hosts: copy organizations; fill in sessions that ended since, or have no row
    M->>RAW: read.find_ready_sessions (finished, or changed since saved)
    loop each batch of 200 sessions
        M->>DB: store.pick_sessions: claim them in processed_sessions
        M->>RAW: read events, stats, user agents and host sessions of the batch
        M->>M: classify.classify_session + classify.summarize_stats
        M->>DB: one transaction: delete the batch's old rows, insert new rows in 5 tables
    end
    M->>DB: pipeline_rounds: status ok (or failed with the error)
```

- **Before the first round** `read.check_tables` stops with one plain line if a raw table is missing (fix its `ANALYTICS_*_TABLE` setting) or a derived table is missing or out of date (run `just setup`). `just dev` runs `just setup` first (local Docker only); `just run` and `just live` use the configured database as it is.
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
| `pipeline/classify.py` | Applies the rules: connection lifecycle, `decide_outcome`, `summarize_stats`, `end_reason_of`, `session_row` |
| `pipeline/useragent.py` | User agent → device, OS, browser |
| `pipeline/read.py` | All SQL that reads the raw tables; `check_tables` |
| `pipeline/store.py` | All SQL that writes: claim, replace, record the round, `refresh_from_hosts` |
| `pipeline/__main__.py` | Runs rounds and batches, retries, `run` / `status` / `check` |
| `pipeline/config.py` | Settings (`ANALYTICS_*`): table names, batch size, timings |
| `database/setup.sql` | Creates the derived tables (create or add column only; safe to run again) |
| `database/upgrade_from_v15.sql` | Upgrades a database of the version before in place, keeping its history (docs/deployment.md) |
| `database/check.sql` | Recounts connections, events and sessions from raw in plain SQL; must find 0 mismatches |
| `database/check_stats.sql` | Recounts `connection_stats` from raw, about 3,000 raw rows at a time |
| `backend/queries.ts` | Every dashboard query |
| `backend/verify.ts` | Checks that every dashboard number equals the list it opens, and recounts from raw telemetry |
| `database/dev_clients_fixture.sql` | Local Docker only: made-up organization names for the local org ids |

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

## Client analytics (organizations, /clients)

**Question.** Which client organizations use streaming, how much, and how well: Sravya compares clients; KC opens a client's connections when its numbers look wrong.

**Facts (production, read from the data).** Telemetry `session_id` = `host_sessions.id`. `host_sessions`: id, org_id (nullable → `third_party_organization.id`), started_at, ended_at, end_reason. `end_reason` is "Device deleted", "Not in use", "Ended by user", "Manually by - <staff name>" or null. `session_client_connections.auth_type`: regular, external, external_session, share. Clients send a new auth_id per session and some create a new host per session, so there are no returning users and no hosts per organization. `tenants` is not linked to sessions and is not used.

**Raw tables (read only, settings):** `ANALYTICS_HOST_SESSIONS_TABLE`, `ANALYTICS_ORGS_TABLE`; `ANALYTICS_INTERNAL_ORGS` = names of our own organizations (default "Gamearena,Gamearena Dev"). No client name is in the code. A missing raw table stops the run with its setting's name.

**Derived tables (database/setup.sql, create / add column only):**

| Table | Grain | Columns | Written |
|---|---|---|---|
| `sessions` | one row per processed session | session_id PK, org_id, started_at, ended_at, host_end_reason | with the session's other rows, same transaction |
| `organizations` | one row per organization, deleted ones kept | org_id PK, name, internal, deleted (deleted_at set) | upsert at the start of each round, own transaction |
| `client_connection_summary` | + `auth_type` | | as now |

`host_end_reason` (how the host session ended; not `processed_sessions.end_reason`, which is why the pipeline treated the session as over) is stored as device_deleted, not_in_use, ended_by_user, manual or unknown; a staff name is never stored. A database made before the rename keeps its rows: `just setup` renames the column in place (`store.rename_old_columns`). A session with no `host_sessions` row: org, times null, host_end_reason unknown. A host session can end after its session was saved: each round re-reads the saved sessions that have not ended (primary key lookup) and fills in the end. `RULES_VERSION` 16 → 17 fills existing sessions; the expired-data guard stays. Indexes: sessions(org_id), sessions(started_at).

**Org filter.** `?org=<id>` on every page, next to the dates: a connection is in it when its session's org_id is that id. Every count and its list use the same filter. The other pages keep connection start dates.

**/clients.** An overview of all organizations, a comparison table, and one organization's detail when picked. Internal organizations are hidden unless shown; sessions without an organization form their own row. Every number starts from the sessions that started in the range (host started_at). Connection numbers count the connections of those sessions, whenever each connection started. Sessions without a host row have no start and are counted separately.

| Number | What it counts | Opens |
|---|---|---|
| Sessions, not ended | sessions started in the range; not ended = no ended_at | those sessions |
| Ended, end reasons | sessions with ended_at | those sessions |
| Host runtime, median length | ended sessions only: ended_at − started_at | the ended sessions |
| Sessions over 24 h | ended sessions with host runtime over 24 h, and their host runtime (`LONG_SESSION_HOURS`); none is left out of the totals | those sessions |
| Recorded connection time | per connection disconnected_at − connected_at, added up; with how many connections have both | the connections |
| Connections, per session | connections of those sessions | that list |
| Connections with errors, error types | out of all connections; each type out of connections with errors | those connections |
| Problem during use, socket closed at the end | the two groups of connections with errors (Rules); they add up to all with errors | those connections |
| Sessions with errors | sessions with at least one connection with errors, out of sessions with connections; sessions without connections shown separately | those sessions |
| Under 30 fps | out of connections with fps readings | that list |
| Typical FPS, latency, jitter, bitrate | median of each connection's median, and how many connections have readings | connections with that metric |
| Devices, auth types | connections per device type and per auth type | that group's connections |
| Sessions per day | sessions per UTC start day; same scroll and partial days as the other charts | that day's sessions |

A session list has one row per session and opens its connections.

**Hours.** Two numbers, side by side. Neither is streaming time, playtime or billable time.

```mermaid
flowchart LR
    H["host_sessions<br/>started_at · ended_at"] --> HR["Host runtime<br/>ended_at − started_at<br/>ended sessions only"]
    C["client_connection_summary<br/>connected_at · disconnected_at"] --> CT["Recorded connection time<br/>disconnected_at − connected_at<br/>per connection, added up"]
    HR & CT --> P["/clients: both, per organization,<br/>same sessions and filter"]
```

- **Host runtime:** `sessions.ended_at − started_at`, copied from `host_sessions`. Left out: sessions not ended, and sessions with no host row (no start; counted separately).
- **Recorded connection time:** `connected_at` (first client_connected) to `disconnected_at` (last client_disconnected) of each connection. Left out: connections without both, and any whose disconnect is not after its connect. A connection that came back after its last disconnect has no `disconnected_at`, so it is left out. The card shows how many connections have both.
- **Reconnect gaps** inside one connection count, since only its first connect and last disconnect are used. **Overlapping connections** (two devices in one session at once) each count in full.
- **Checked (local data, 22 Dec 2026):** host runtime 3,028.3 h, equal to raw `host_sessions`. Recorded connection time 2,052.4 h from 9,743 of 9,760 connections (17 have no disconnect); 2,047.8 h of it in ended sessions. Removing overlap would give 2,040.7 h (152 sessions have overlapping connections).
- **Long host sessions.** 12 sessions over 12 h hold 773.8 h of host runtime. In 5 (79 h) players were connected nearly the whole time. 7 (695 h) stayed open for days after their last connection, or had none. None is left out; what they mean for billing is for KC to confirm. Users can't be tracked across sessions (clients send a new ID per session). Latency, jitter and bitrate are shown as stored; their units aren't confirmed.

**Checks.** check.sql recounts `sessions` and `organizations` from the raw tables (0 mismatches). verify.ts: each connection number = its list; session numbers recounted from raw `host_sessions`. Local testing uses `database/dev_clients_fixture.sql` (local Docker only: made-up organization names on the local org ids).

## Rules

| Rule | Where |
|---|---|
| Event → `kind`, `event_family`, `category`: the first matching rule wins | `rules.RULES` |
| Connections of ≤ 2 s are left out and counted | `rules.SHORT_CONNECTION_SECONDS`, `classify.is_short_connection` |
| `error_type` priority: webrtc failed → ICE failed → ws_error → other_error | `rules.ERROR_TYPES` |
| Outcome: no video ± errors; video with errors; video, no errors, complete or incomplete | `classify.decide_outcome` |
| Stats: value[i] pairs with ts[i]; non-numbers are skipped, never 0; readings after the final disconnect are dropped; rows with no `connection_id` are never assigned | `classify.summarize_stats` |
| Median = `statistics.median` (equal to SQL `percentile_cont(0.5)`) | `classify.summarize_stats`, `check_stats.sql` |
| Connections with errors in two groups, worked out on the page (no pipeline change). Socket closed at the end: video started, `error_type` = ws_error, and `first_error_at` ≥ `disconnected_at` − 5 s. Problem during use: every other connection with errors, including one with no final disconnect. The two add up to all with errors | `queries.SOCKET_CLOSED`, `NEAR_END_SECONDS` |
| Change `RULES_VERSION` and every session is redone, except one whose raw data expired (fewer raw events or stats rows than saved): its rows are kept | `rules.RULES_VERSION`, `read.READY_SESSIONS_SQL`, `store.PICK_SQL` |

## Checks

`just test` (unit) · `just test-db` (pipeline on a throwaway database) · `just check` (SQL recount, must be all 0) · `npm run verify` (every number = its list).

## Open questions for KC

- Units: no unit is stored. The page shows latency and jitter in ms (the team's reading, to confirm) and bitrate as stored, with no unit.
- A day is plotted, and counts toward the default range, from 30 connections per metric (`DAY_MIN`, tentative).
- An OS · browser shows its typical value from 50 connections (`GROUP_MIN`); under that the table shows "—" and the count.
- FPS ranges under 30, 30–45, 45–55 and 55+: are these the right cut points? Unchanged until KC confirms, and so is bitrate.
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
