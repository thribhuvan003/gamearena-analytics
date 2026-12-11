# GameArena pipeline — visual guide

**READ → SEPARATE → TAG → SUMMARISE → SAVE**

## 1. The whole flow

~~~mermaid
flowchart TD
    A["Raw events<br/>session_telemetry_events"] --> C["Find ready sessions"]
    B["User agents<br/>session_client_connections"] --> D["Read connection details"]
    C --> E["Read events by session_id"]
    E --> F["Keep role = client<br/>Group by connection_id"]
    D --> G["Classify each connection"]
    F --> G
    G --> H["Classified event rows"]
    G --> I["One connection summary"]
    H --> J[("client_events")]
    I --> K[("client_connection_summary")]
    C --> L[("processed_sessions")]
    M["Pipeline round"] --> N[("pipeline_rounds")]
    J --> O["Dashboard"]
    K --> O
~~~

## 2. Session → connection → events

~~~mermaid
flowchart TD
    S["SESSION S1"] --> C1["CONNECTION C1"]
    S --> C2["CONNECTION C2"]
    C1 --> E1["E1"]
    C1 --> E2["E2"]
    C2 --> E3["E3"]
    C2 --> E4["E4"]
~~~

| Field | Means |
|---|---|
| `session_id` | Whole session |
| `connection_id` | One client connection |
| `id` | One event |
| `role` / `source` | Whose connection / who logged it |

**Split rule:** group by session → keep `role = client` with a `connection_id` → group by connection. Each connection is classified separately.

## 3. Four cards: what the pipeline does

| **READ** | **SPLIT** |
|---|---|
| Reads raw events and user agents. Session is ready 10 min after `session_ended`, or after 2 hours without events. | Separates each session's client events by `connection_id`. Events from different clients are never mixed. |
| **TAG** | **SUMMARISE** |
| First matching rule in `RULES` wins. Adds kind, family, category and signature. Plain `info` events are skipped. | Calculates connection times, reconnects, errors, device details and one outcome. |

## 4. Event tags

~~~mermaid
flowchart LR
    A["Raw event"] --> B["Match RULES<br/>in order"]
    B --> C["kind"]
    B --> D["event_family"]
    B --> E["category"]
    B --> F["signature"]
    C --> G["Save unless info"]
    D --> G
    E --> G
    F --> G
~~~

| Tag | Meaning |
|---|---|
| `kind` | error / warning / activity |
| `event_family` | WebRTC / WebSocket / media / uncategorized |
| `category` | Specific matched condition |
| `signature` | Reporting label used to group similar messages |

**Example:** `ice.candidate.error` → `warning` · `webrtc` · `ice_candidate_error`.

**Signature is not an ID.** App failure reports use their error code; other events use code + masked message, or event / state / code if there is no message. Original event rows and connection IDs stay separate.

## 5. One connection → one summary

~~~mermaid
flowchart TD
    A["Events for C1"] --> B["Connect / ICE / first decode / disconnect"]
    B --> C["Reconnect count + error summary"]
    C --> D["Device / OS / browser"]
    D --> E["Choose outcome"]
    E --> F["One summary row for C1"]
~~~

**Five outcomes:** `no_video_with_errors` · `no_video_without_errors` · `video_with_errors` · `completed_without_errors` · `video_incomplete_without_errors`.

The summary stores error count, first error, selected error type and error sequence. Connections of 2 seconds or less are skipped when both connect and disconnect times are known; their event rows are skipped too. **Error type is a reporting priority, not a proven cause.** Reconnect does not prove video recovered; only the first decode is recorded.

## 6. Where results are saved

| Table | One row means… |
|---|---|
| `client_events` | One retained classified event |
| `client_connection_summary` | One included client connection |
| `processed_sessions` | One session's saved state / processing owner |
| `pipeline_rounds` | One pipeline round |

~~~mermaid
flowchart TD
    R["pipeline_rounds<br/>round_id"] -->|round_id| P["processed_sessions<br/>session_id"]
    P -->|session_id| S["client_connection_summary"]
    P -->|session_id| E["client_events"]
    S -->|connection_id| E
~~~

These are logical ID links, not declared foreign-key constraints.

## 7. How saving stays safe

~~~mermaid
flowchart TD
    A["Claim session<br/>round_id"] --> B["Read + classify"]
    B --> C{"Still this round's session?"}
    C -->|Yes| D["Replace old event + summary rows"]
    D --> E["Save new rows"]
    E --> F["Commit together"]
    C -->|No| G["Do not overwrite"]
    B -->|Failure| H["Rollback + release claim"]
    H --> I["Claim expires if worker is gone<br/>another round can retry"]
~~~

- Only the current owner can save a session.
- Old rows are replaced with new rows in one transaction.
- Failed work is rolled back and released, or retried after the claim timeout.
- Older `RULES_VERSION` results cannot overwrite newer ones.

## 8. What the data cannot tell us

- **Video recovery:** only the first decode is recorded.
- **Unlogged failures:** no recorded error does not prove there was no problem.
- **Raw event edits:** an edit that leaves event count and newest timestamp unchanged needs a full rebuild to be picked up.

**Code map:** `read.py` reads · `classify.py` separates / summarises · `rules.py` tags · `store.py` saves · `setup.sql` defines tables · `check.sql` validates.
