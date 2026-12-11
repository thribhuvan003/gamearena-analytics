# GameArena pipeline — visual guide

**Raw events → separate client connections → classify → summarise → save → dashboard**

## 1. The whole flow

~~~mermaid
flowchart TD
    A["RAW EVENTS<br/>session_telemetry_events"] --> C["Find sessions to process"]
    B["CONNECTION DETAILS<br/>session_client_connections"] --> D["Read user agents"]
    C --> E["Read events for each session"]
    E --> F["Keep role = client<br/>Group by connection_id"]
    D --> G["Classify each connection"]
    F --> G
    G --> H["Classified event rows"]
    G --> I["One connection summary"]
    H --> J[("client_events")]
    I --> K[("client_connection_summary")]
    C --> L[("processed_sessions")]
    M["Each pipeline run"] --> N[("pipeline_rounds")]
    J --> O["Dashboard"]
    K --> O
~~~

## 2. The four main steps

| **1 — READ** | **2 — SEPARATE** |
|---|---|
| Read raw events from \`session_telemetry_events\`. Read the user-agent from \`session_client_connections\`. | First group events by \`session_id\`. Inside each session, keep events with \`role = client\` and a \`connection_id\`, then group by \`connection_id\`. |
| **3 — CLASSIFY** | **4 — SUMMARISE** |
| Apply the rules to each event. Add its kind, family, category and signature. Plain \`info\` events are skipped. | For each connection, calculate its timestamps, reconnect count, errors, device details and final outcome. |

## 3. Session → connection → events

~~~mermaid
flowchart TD
    S["SESSION S1"] --> C1["CONNECTION C1"]
    S --> C2["CONNECTION C2"]
    C1 --> E1["Event E1"]
    C1 --> E2["Event E2"]
    C1 --> E3["Event E3"]
    C2 --> E4["Event E4"]
    C2 --> E5["Event E5"]
~~~

| ID / field | Means |
|---|---|
| \`session_id\` | Which session? |
| \`connection_id\` | Which client connection inside it? |
| \`id\` | Which individual event row? |
| \`source\` | Which component logged the event: client, host or system? |

**Important:** \`role\` tells us whose connection the event belongs to. \`source\` tells us who logged it. A host event can still belong to a client connection.

## 4. How event tagging works

~~~mermaid
flowchart TD
    A["One raw event"] --> B["Check RULES in order"]
    B --> C{"First rule matches?"}
    C -->|Yes| D["Use rule's kind, family, category"]
    C -->|No| E["Fallback: state, event name, log level"]
    D --> F["Build signature"]
    E --> F
    F --> G["Save unless kind = info"]
~~~

| Tag | Simple meaning |
|---|---|
| \`kind\` | How to treat it: \`error\`, \`warning\` or \`activity\` |
| \`event_family\` | Technical area: \`webrtc\`, \`websocket\`, \`media\` or \`uncategorized\` |
| \`category\` | Specific condition matched by the rule |
| \`signature\` | Reporting label; similar messages can share it |

**Example**

| Raw event | Kind | Family | Category |
|---|---|---|---|
| \`ice.candidate.error\` | warning | webrtc | \`ice_candidate_error\` |
| \`webrtc.connection.state = failed\` | error | webrtc | \`webrtc_failed\` |
| \`ws.reconnect.attempt\` | activity | websocket | \`websocket_retry\` |

**Signature is not a link or unique ID.** Each event keeps its own \`id\` and \`connection_id\`. The signature is a text label that can repeat. For app failure reports with a code, the code itself is used; otherwise the code and masked message are used, or the event name/state/code if there is no message.

## 5. How one connection becomes a summary

~~~mermaid
flowchart TD
    A["Events for C1"] --> B["Find connect / ICE / first decode / disconnect times"]
    B --> C["Count reconnects"]
    C --> D["Summarise error events"]
    D --> E["Read device, OS and browser"]
    E --> F["Choose one outcome"]
    F --> G["One row for C1"]
~~~

**The summary contains:** connection times · reconnect count · error count · selected error type · first error time · error sequence · device / OS / browser · outcome.

The selected \`error_type\` is a reporting priority, **not a proven root cause**. A reconnect does not prove that video recovered. Only the first video decode is recorded.

| Outcome | Meaning |
|---|---|
| \`no_video_with_errors\` | No first decode; errors recorded |
| \`no_video_without_errors\` | No first decode; no classified errors |
| \`video_with_errors\` | First decode recorded; errors recorded |
| \`completed_without_errors\` | Connect → first decode → disconnect; no errors |
| \`video_incomplete_without_errors\` | First decode; no errors; full lifecycle not recorded |

Connections of **2 seconds or less** are excluded when both connect and disconnect times are known. Their event rows are excluded too.

## 6. Where the results go

| Table | What one row represents |
|---|---|
| \`client_events\` | One retained classified event |
| \`client_connection_summary\` | One included client connection |
| \`processed_sessions\` | One session's saved state and current/last pickup |
| \`pipeline_rounds\` | One pipeline execution round |

~~~mermaid
flowchart TD
    R["pipeline_rounds<br/>round_id"] -->|round_id| P["processed_sessions<br/>one row per session"]
    P -->|session_id| S["client_connection_summary<br/>one row per connection"]
    P -->|session_id| E["client_events<br/>one row per event"]
    S -->|connection_id| E
~~~

These are ID-based relationships used by queries; the tables do not declare foreign-key constraints between them.

## 7. How saving and failure handling work

~~~mermaid
flowchart TD
    A["Pick up session<br/>record round_id"] --> B["Read + classify"]
    B --> C["Check this round still owns it"]
    C -->|Yes| D["Delete old derived rows"]
    D --> E["Insert new events + summaries"]
    E --> F["Commit together"]
    C -->|No| G["Do not overwrite"]
    B -->|Batch fails| H["Rollback + release claim"]
    H -->|Worker disappeared| I["Claim can expire<br/>another round can retry"]
~~~

- A session is saved only by the round that still owns its claim.
- Old summary and event rows for that session are replaced in the same transaction as the new rows.
- If a batch fails, it is rolled back; a failed claim is released or can be taken over after the claim timeout.
- A worker with older rules cannot overwrite results saved with a newer \`RULES_VERSION\`.

## 8. When does a session get processed?

| Ready when… | Why |
|---|---|
| \`session_ended\` was recorded and the latest event is at least 10 minutes old | Allow late events to arrive |
| No new events for at least 2 hours | Treat the session as inactive |
| Event count / newest event time changed, or rules version is old | Rebuild its saved result |

A normal check looks back from the latest saved event time. A full check looks across the raw history for late changes outside that window.

## 9. Three things the data cannot tell us

- **Video recovery:** we record the first decode, not later video stops or recoveries.
- **Unlogged failures:** no classified error does not prove that the user had no problem.
- **Invisible raw edits:** changing an old event without changing event count or newest timestamp is not detected by the normal incremental check; use a full rebuild/check to reconcile it.

---

**Code map:** \`read.py\` reads · \`classify.py\` separates and summarises · \`rules.py\` tags · \`store.py\` saves · \`setup.sql\` defines tables · \`check.sql\` validates.
