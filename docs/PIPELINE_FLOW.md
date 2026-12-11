# GameArena pipeline — visual guide

**READ → SEPARATE → TAG → SUMMARISE → SAVE**

## 1. One view of the pipeline

~~~mermaid
flowchart TD
    A["RAW EVENTS<br/>session_telemetry_events"] --> C["Find sessions to process"]
    B["USER AGENTS<br/>session_client_connections"] --> D["Read connection details"]
    C --> E["Read events by session_id"]
    E --> F["Keep role = client<br/>Group by connection_id"]
    D --> G["Classify each connection"]
    F --> G
    G --> H["Classified event rows"]
    G --> I["Connection summary"]
    H --> J[("client_events")]
    I --> K[("client_connection_summary")]
    C --> L[("processed_sessions")]
    M["Pipeline round"] --> N[("pipeline_rounds")]
    J --> O["Dashboard"]
    K --> O
~~~

## 2. How sessions, connections and events fit together

~~~mermaid
flowchart TD
    S["SESSION S1"] --> C1["CONNECTION C1"]
    S --> C2["CONNECTION C2"]
    C1 --> E1["Event E1"]
    C1 --> E2["Event E2"]
    C2 --> E3["Event E3"]
    C2 --> E4["Event E4"]
~~~

| Field | Means |
|---|---|
| `session_id` | The whole session |
| `connection_id` | One client connection inside the session |
| `id` | One individual event |
| `role` | Whose connection the event belongs to |
| `source` | Which component logged it: client, host or system |

**Read rule:** group raw events by session; inside each session, keep `role = client` with a `connection_id`; then process each connection separately.

## 3. Four processing cards

| **1 — FIND & READ** | **2 — SPLIT** |
|---|---|
| Read raw events and user agents. A session is ready 10 minutes after `session_ended`, or after 2 hours without new events. Changed sessions and older rule versions are checked again. | One session can have many client connections. Group its client events by `connection_id`; never mix two clients' events. |
| **3 — TAG EVENTS** | **4 — BUILD SUMMARY** |
| Check `RULES` in order; first match wins. Assign kind, family and category. Generate a signature for reporting. Skip plain `info` events. | Calculate connection times, reconnect count, error summary, device / OS / browser and one outcome. |

## 4. How tagging works

~~~mermaid
flowchart TD
    A["Raw event"] --> B["Try RULES in order"]
    B --> C{"Rule matched?"}
    C -->|Yes| D["Use rule tags"]
    C -->|No| E["Fallback: state, event name, log level"]
    D --> F["Build signature"]
    E --> F
    F --> G["Save error / warning / activity"]
~~~

| Tag | Answers |
|---|---|
| `kind` | How to treat it: error, warning or activity |
| `event_family` | Which area: WebRTC, WebSocket, media or uncategorized |
| `category` | Which specific condition matched |
| `signature` | Which event messages should be grouped in reports |

**Example:** `ice.candidate.error` → `warning` · `webrtc` · `ice_candidate_error`.

**Signature is not an ID or a connection link.** It is a repeatable text label: app reports use their error code; other events use the code and masked message, or event name / state / code if there is no message. The original event row and connection ID remain separate.

## 5. What gets stored?

| Table | One row represents… |
|---|---|
| `client_events` | One retained classified event (error, warning or activity) |
| `client_connection_summary` | One included client connection |
| `processed_sessions` | One session's saved state and processing owner |
| `pipeline_rounds` | One pipeline execution round |

**Connection summary contains:** connect / ICE / first-decode / disconnect times · reconnect count · error count and selected error type · error sequence · device / OS / browser · outcome.

The five outcomes:

- `no_video_with_errors`
- `no_video_without_errors`
- `video_with_errors`
- `completed_without_errors`
- `video_incomplete_without_errors`

`error_type` is a reporting priority, not a proven root cause. Reconnect does not prove video recovered. Only the first video decode is recorded. Connections of 2 seconds or less are excluded when both connect and disconnect times are known.

## 6. How saving stays safe

~~~mermaid
flowchart TD
    A["Claim session<br/>record round_id"] --> B["Read + classify"]
    B --> C{"This round still owns it?"}
    C -->|Yes| D["Replace old event + summary rows"]
    D --> E["Save new rows + processed state"]
    E --> F["Commit together"]
    C -->|No| G["Do not overwrite"]
    B -->|Failure| H["Rollback + release claim"]
    H --> I["If worker disappeared,<br/>claim can expire and be retried"]
~~~

- Only the round that still owns the session can save it.
- Old and new derived rows change in one transaction; readers do not see a half-replaced result.
- Failed work is rolled back and released, or becomes available after the claim timeout.
- Older `RULES_VERSION` results cannot overwrite newer ones.

## 7. What the data cannot tell us

- **Video recovery:** only the first decode is recorded, not later stops or recoveries.
- **Unlogged failures:** no recorded error does not prove the user had no problem.
- **Invisible raw edits:** changing an old event without changing event count or newest timestamp is not caught by the normal incremental check; a full check/rebuild is needed.

**Code map:** `read.py` reads · `classify.py` separates and summarises · `rules.py` tags · `store.py` saves · `setup.sql` defines tables · `check.sql` validates.
