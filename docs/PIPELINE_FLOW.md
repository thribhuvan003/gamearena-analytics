# GameArena telemetry pipeline — how data is read, classified and stored

> This guide describes the implementation in the repository at commit \`51cceb0\`. It documents the current code; it does not propose a redesign.

## The whole pipeline in one picture

The pipeline turns raw GameArena telemetry into two useful levels of data:

- **Connection summary:** one result for each client connection.
- **Classified events:** the individual non-informational events belonging to those connections.

It also records which sessions have been processed and which pipeline round processed them.

~~~mermaid
flowchart TD
    A["Raw telemetry<br/>session_telemetry_events"] --> B["Find sessions that need processing"]
    C["Connection records<br/>session_client_connections"] --> D["Read user-agent by connection ID"]
    B --> E["Read all events for each selected session"]
    E --> F["Separate client connections by connection_id"]
    D --> G["Classify each connection"]
    F --> G
    G --> H["Classified event rows"]
    G --> I["Connection summary rows"]
    H --> J[("client_events")]
    I --> K[("client_connection_summary")]
    B --> L[("processed_sessions")]
    M["Execution round"] --> N[("pipeline_rounds")]
    G --> L
    J --> O["Dashboard SQL queries"]
    K --> O
~~~

The main execution path is:

**Find sessions → Read their events → Separate connections → Classify events → Build connection summaries → Save the results.**

---

## 1. What data goes into the pipeline?

The pipeline reads two raw tables. It does not modify either one.

| Raw table | What the pipeline reads from it |
|---|---|
| \`gamearena_analytics.public.session_telemetry_events\` | Event IDs, session and connection IDs, connection role, source, log level, event name, state, stage, error code/message and event timestamp |
| \`gamearena_source.public.session_client_connections\` | Connection ID and user-agent string |

The event reader prefers the event name in \`payload.event\`; if it is empty or absent, it uses \`event_type\`. It also reads state, stage, code/errorCode and the available reason/error text.

### The three IDs — do not mix them up

| ID | Meaning | Where it is used |
|---|---|---|
| \`session_id\` | The overall GameArena session | Groups all telemetry belonging to that session |
| \`connection_id\` | One client's connection within that session | Separates one client's events from another's |
| \`id\` | One individual raw telemetry event | Identifies that event; retained as the event row's primary key |

A session can contain multiple client connections. A connection can have many events.

~~~mermaid
flowchart TD
    S["Session S1"] --> C1["Client connection C1"]
    S --> C2["Client connection C2"]
    C1 --> E1["Event E1"]
    C1 --> E2["Event E2"]
    C1 --> E3["Event E3"]
    C2 --> E4["Event E4"]
    C2 --> E5["Event E5"]
~~~

### Connection role versus event source

These fields answer different questions:

- **connection_role:** whose connection the event belongs to.
- **source:** which component logged the event — for example, client, host or system.

The classifier keeps events where \`connection_role = 'client'\` and \`connection_id\` is present. The source can still be client, host or system. For example, a host-logged event can belong to a client connection.

---

## 2. How does the pipeline decide which sessions to read?

The entry point is \`pipeline/read.py → find_ready_sessions()\`.

It looks for:

1. Sessions that have not been processed before.
2. Processed sessions whose event count or newest event timestamp has changed.
3. Sessions that need processing under a newer \`RULES_VERSION\`.
4. Sessions picked up by a worker but not successfully saved, once they have been released or their claim has expired.

For each candidate session, the query calculates:

- \`last_event_at\`: newest event timestamp in that session.
- \`event_count\`: number of raw telemetry events in that session.
- \`end_reason\`: \`session_ended\` if an event with that event type exists; otherwise \`inactive\`.

These counts and timestamps are calculated from the session's raw events, not just from the events that will later be classified as client events.

### When is a session ready?

A session is eligible when either condition is met:

| Condition | Meaning |
|---|---|
| An event of type \`session_ended\` exists and the latest event is at least 10 minutes old | The session has ended and the settling period has passed |
| The latest event is at least 2 hours old | The session has been inactive long enough |

The settling period allows late events to arrive after the session-end signal. Events dated in the future are ignored until their timestamp is reached.

### Normal check versus full check

- **Normal check:** starts from 24 hours before the newest \`last_event_at\` saved in \`processed_sessions\`. It also considers pending pickups and sessions with older rules.
- **Full check:** considers sessions across the full raw history, so late-arriving events outside the normal lookback can be found.
- **First run:** if there is no previously processed session, discovery starts from the beginning of the available history.
- **Live mode:** performs a full check at startup and then every 24 hours.

A full check does **not** blindly rebuild every saved session. The session is reprocessed when its saved event count, newest event timestamp or rules version differs from the current values.

---

## 3. How are events separated into client connections?

After discovery, \`pipeline/read.py\` reads the events for the selected session IDs, ordered by session, timestamp and event ID.

It builds this structure:

~~~python
events_by_session = {
    "session-S1": [event_1, event_2, event_3],
    "session-S2": [event_4, event_5],
}
~~~

It separately reads user agents and builds a lookup using the connection ID:

~~~python
user_agents = {
    "connection-C1": "Mozilla/5.0 ...",
    "connection-C2": "Mozilla/5.0 ...",
}
~~~

Then \`pipeline/classify.py → classify_session()\` takes one session's events and groups only client-role events that have a connection ID:

~~~python
events_by_connection.setdefault(
    event["connection_id"], []
).append(event)
~~~

The result is one list of events per client connection. The classifier evaluates each list independently. It does not mix the errors or timestamps of two different connections just because they belong to the same session.

---

## 4. How does event classification and tagging work?

The main logic is in \`pipeline/rules.py → classify_event()\`.

Each event is checked against \`RULES\` in order. **The first matching rule wins.** A rule can match the event name and, where specified, its state, code and message fragments.

The result has three fields:

| Field | Question it answers |
|---|---|
| \`kind\` | How should this event be treated: error, warning, activity or plain information? |
| \`family\` | Which technical area does it belong to? |
| \`category\` | Which specific condition did the rule identify? |

### The difference between family, category and signature

| Term | Meaning | Example |
|---|---|---|
| Family | Broad technical area | \`webrtc\` |
| Category | Specific condition | \`ice_candidate_error\` |
| Signature | Text label used to group similar event messages in reports | \`701\` or a masked error message |

ICE events belong to the WebRTC family because ICE is part of establishing the WebRTC connection.

### Examples of current rules

| Raw event / condition | Kind | Family | Category | Why |
|---|---|---|---|---|
| \`webrtc.connection.state\` with state \`failed\` | error | webrtc | \`webrtc_failed\` | The WebRTC connection reported failure |
| \`ice.connection.state\` with state \`failed\` | error | webrtc | \`ice_failed\` | The ICE connection reported failure |
| \`ice.candidate.error\` | warning | webrtc | \`ice_candidate_error\` | One candidate can fail while another still works |
| \`ws_error\` containing \`i/o timeout\` | error | websocket | \`websocket_timeout\` | The socket timed out |
| \`ws_error\` containing \`close 1006\` | error | websocket | \`websocket_abnormal_close\` | The socket closed unexpectedly |
| \`ws.disconnect\` | activity | websocket | \`websocket_disconnected\` | A disconnect by itself is not proof of final failure |
| \`ws.reconnect.attempt\` | activity | websocket | \`websocket_retry\` | A reconnect attempt is activity, not a final failure |
| \`media.decode.error\` | error | media | \`media_decode_error\` | Video decoding reported an error |
| App report with code 400 and “session has ended” | activity | inferred from message | \`session_ended\` | This is treated as a post-session activity under the current rule |

The order matters. For example, the app can log a message beginning “WebSocket initialization failed: Host not ready”. The \`host_not_ready\` rule is placed before the general \`websocket_init_failed\` rule so that the more useful condition is selected.

### What happens when no rule matches?

The fallback checks the event itself:

- State \`failed\`, log level \`error\`, or an event name ending in \`.failure\`, \`.error\`, \`.exhausted\` or \`.failed\` → \`kind = error\`, \`category = uncategorized\`.
- Log level \`warn\` → \`kind = warning\`, \`category = uncategorized\`.
- Otherwise → \`kind = info\`, and the event is not written to \`client_events\`.

The family is inferred from the event-name prefix. For app reports, it can be inferred from the beginning of the message. If no family can be identified, it is \`uncategorized\`.

### What is the signature column?

\`signature\` is a text column on **each row** in \`client_events\`. It is not an ID and it does not connect an event to a client. The event's \`id\` identifies the row; \`connection_id\` links it to the connection; \`signature\` is a label that can repeat across many rows.

The current \`event_label()\` logic is:

1. For the two app-report event types, if an error code exists, use the code as the signature.
2. Otherwise, use the code plus the message after masking variable values.
3. If there is no message, use the event name, state and code.

The message masking replaces IP addresses, UUIDs and long numbers, and normalizes whitespace. This lets messages that differ only in those variable values share a label.

Example:

| Original message | Generated message part |
|---|---|
| \`read tcp 192.168.1.10:8080: i/o timeout\` | \`read tcp <ip>: i/o timeout\` |
| \`read tcp 192.168.1.20:8080: i/o timeout\` | \`read tcp <ip>: i/o timeout\` |

Both events remain separate rows. Their signatures happen to match.

**Important:** app-report events with a code are grouped by the code alone. Different app-report reasons with the same code can therefore share a signature. The raw message remains available in the raw telemetry timeline.

### What is saved for each classified event?

\`build_event_row()\` creates one row containing:

- Raw event \`id\`, \`session_id\` and \`connection_id\`.
- \`recorded_at\`, \`source\`, \`level\`, \`event\` and \`stage\`.
- The derived \`kind\`, \`event_family\`, \`category\` and \`signature\`.

Errors, warnings and activity events are retained. Plain information events are omitted.

---

## 5. How is one client connection summarised?

For each connection's own event list, \`connection_from_events()\` calculates the connection timestamps and basic activity.

| Summary field | How it is derived |
|---|---|
| \`started_at\` | First \`client_connected\`; if missing, the first event timestamp |
| \`connected_at\` | First \`client_connected\`, or null if it was not logged |
| \`ice_gathering_complete_at\` | First client-sourced \`ice.gathering.complete\` |
| \`first_decode_at\` | First client-sourced \`media.first_decode\` |
| \`disconnected_at\` | Last \`client_disconnected\`, unless a later connect/reconnect exists; then null |
| \`reconnect_count\` | Number of \`client_reconnected\` events |
| \`client_logged_events\` | Whether at least one event was logged by the client |

A reconnect count describes WebSocket reconnect events. It does **not** prove that video recovered.

### Short connections

If both connect and final disconnect timestamps exist and the duration is 2 seconds or less, the connection is left out. Its connection summary and its classified event rows are not stored.

If either timestamp is missing, the connection is not excluded by this short-duration check.

### Error summary

Only rows classified with \`kind = error\` are used for the connection's error summary.

| Field | Meaning |
|---|---|
| \`has_errors\` | Whether at least one classified error exists |
| \`error_count\` | Number of error rows for the connection |
| \`first_error_at\` | Timestamp of the earliest error |
| \`error_type\` | One reporting type selected by the priority list |
| \`error_type_at\` | Timestamp of the first event matching that selected type |
| \`error_sequence\` | Each error category once, in the order first seen |

The current reporting priority is:

1. WebRTC failed state.
2. ICE failed state.
3. WebSocket error.
4. Any other error.

This is a reporting priority, **not a proven root cause**. All individual error events remain in \`client_events\`.

### Device information

\`pipeline/useragent.py\` parses the connection's user-agent string into:

- \`device_type\`
- \`os_name\`
- \`browser_name\`
- \`browser_engine\`

The user-agent string itself is also saved. Unrecognised or missing values become \`Unknown\`.

### Final connection outcome

The pipeline derives one of five outcomes:

| Outcome | Meaning |
|---|---|
| \`no_video_with_errors\` | No first video decode was recorded; errors were recorded |
| \`no_video_without_errors\` | No first video decode or classified errors were recorded |
| \`video_with_errors\` | First video decode was recorded and errors were recorded |
| \`completed_without_errors\` | Connect, first decode and disconnect were recorded in order, with no errors |
| \`video_incomplete_without_errors\` | First video decode was recorded, no errors were recorded, but the full lifecycle was not recorded |

“Without errors” means no classified error was logged. It does not prove that the client experienced no problem.

---

## 6. Where are the results stored?

The derived database contains four tables. The two result tables are used by the dashboard; the other two track processing.

### A. \`client_connection_summary\` — one row per included client connection

This is the connection-level result. Its columns are:

| Group | Columns |
|---|---|
| Identity | \`connection_id\`, \`session_id\` |
| Connection times | \`started_at\`, \`connected_at\`, \`ice_gathering_complete_at\`, \`first_decode_at\`, \`disconnected_at\` |
| Connection activity | \`client_logged_events\`, \`reconnect_count\`, \`lifecycle_complete\` |
| Error summary | \`has_errors\`, \`error_count\`, \`error_type\`, \`error_type_at\`, \`first_error_at\`, \`error_sequence\` |
| Result | \`outcome\` |
| Device details | \`user_agent\`, \`device_type\`, \`os_name\`, \`browser_name\`, \`browser_engine\` |

The primary key is \`connection_id\`: one summary row per connection.

### B. \`client_events\` — one row per retained event

This is the event-level result. Its columns are:

| Group | Columns |
|---|---|
| Identity | \`id\`, \`session_id\`, \`connection_id\` |
| Original event details | \`recorded_at\`, \`source\`, \`level\`, \`event\`, \`stage\` |
| Classification | \`kind\`, \`event_family\`, \`category\`, \`signature\` |

The primary key is the original raw event \`id\). Many event rows can have the same \`connection_id\) and the same \`signature\).

### C. \`processed_sessions\` — one row per session the pipeline has picked up

| Column | Purpose |
|---|---|
| \`session_id\` | Session being tracked |
| \`last_event_at\` | Newest event timestamp observed when saved |
| \`event_count\` | Number of raw events observed |
| \`end_reason\` | \`session_ended\` or \`inactive\` |
| \`rules_version\` | Classification rules version used |
| \`round_id\` | Round that most recently picked up the session |
| \`picked_up_at\` | When the session was claimed |
| \`processed_at\` | When its results were successfully saved |

This table lets the pipeline tell whether a session is new, changed, already saved, currently claimed or ready to be retried.

### D. \`pipeline_rounds\` — one row per pipeline round

| Column | Purpose |
|---|---|
| \`round_id\` | Unique round ID |
| \`started_at\` | Round start time |
| \`finished_at\` | Round finish time |
| \`status\` | \`running\`, \`ok\` or \`failed\` |
| \`sessions\` | Number of sessions successfully saved by this round |
| \`error\` | Failure details, if recorded |

### How the tables relate

~~~mermaid
erDiagram
    PROCESSED_SESSIONS ||--o{ CLIENT_CONNECTION_SUMMARY : "session_id"
    PROCESSED_SESSIONS ||--o{ CLIENT_EVENTS : "session_id"
    CLIENT_CONNECTION_SUMMARY ||--o{ CLIENT_EVENTS : "connection_id"
    PIPELINE_ROUNDS ||--o{ PROCESSED_SESSIONS : "round_id"
~~~

These are logical relationships through the IDs; the setup SQL defines indexes and primary keys, not foreign-key constraints between these tables.

---

## 7. How does saving work, and how are duplicate or stale results avoided?

The write path is in \`pipeline/store.py\`.

1. **Pick up:** \`pick_sessions()\` uses one conditional SQL upsert against \`processed_sessions\). It returns only sessions this round successfully claimed. The claim records \`round_id\` and \`picked_up_at\).
2. **Check ownership:** before saving, \`save_sessions()\` updates only session rows still owned by this \`round_id\), and does not let an older rules version replace a newer one.
3. **Replace old results:** for the sessions still owned, the transaction deletes their previous rows from \`client_events\` and \`client_connection_summary\).
4. **Insert new results:** it inserts the newly classified event rows and connection summaries.
5. **Mark the round count:** it updates the number of sessions saved by that round.
6. **Commit:** the caller commits the transaction. The delete, insert and saved-state changes become visible together.

This is replacement, not append-only processing. If a late event changes a connection's classification, the old derived rows for that session are replaced by the newly calculated rows.

### Multiple pipelines

Two pipelines may discover the same candidate. The conditional database pickup decides which one gets it. Only the session IDs returned by that pickup are processed by that round.

The \`round_id\` check at save time prevents a worker that has lost ownership from replacing another worker's results. The rules-version check prevents an older pipeline from overwriting results saved with newer rules.

### If processing fails

- A CockroachDB serialization failure is rolled back and retried.
- If a batch fails, the pipeline rolls it back and tries to release that batch's sessions by clearing \`picked_up_at\).
- If release also fails, another pipeline can take the unfinished claim after the configured 30-minute timeout.
- A round is marked \`ok\` or \`failed\` when the pipeline can write that status. If the process or database connection disappears before the failure status can be saved, the round can remain marked \`running\`; the session claim can still expire and be picked up again.

Already committed batches are kept if the process stops. An unfinished batch is not partially saved.

---

## 8. How does the dashboard use these tables?

The dashboard's read-only SQL is in \`backend/queries.ts\`.

- Summary numbers, outcomes, durations and device breakdowns are read from \`client_connection_summary\`.
- Error breakdowns group \`client_events\) by family and signature.
- When counting affected connections, the query uses distinct \`connection_id\` values. Several matching event rows from the same connection count as one affected connection.
- Connection details join the summary to events using \`connection_id\`.
- The detailed event timeline reads the original raw telemetry, so the full original message is still available even when the reporting signature masks variable values.

**The signature does not link tables.** The join is through \`connection_id\`; signature is only used to group and filter matching event rows.

---

## 9. How is correctness checked?

\`database/check.sql\` independently calculates expected results from raw telemetry in SQL and compares them with the derived tables. It checks:

- Missing, extra and incorrect connection summaries.
- Connection timestamps and reconnect counts.
- Missing, extra and incorrectly tagged event rows.
- Event kind, family and category.
- Error counts, error type, timestamps and connection outcomes.
- Events that appear in more than one family.
- User-agent and device fields.
- Whether saved session metadata has changed.

The check is deliberately separate from the Python classifier so that a mistake in the Python rules can be caught by a second implementation.

One important boundary: the SQL check verifies that signatures are non-empty; it does not independently recalculate and compare the exact signature text or the full \`error_sequence\). Those details need focused tests or review if their exact values are business-critical.

---

## 10. Current boundaries and known limitations

These are limitations of the telemetry or current detection logic, not promises that the pipeline can infer missing information.

- **Video:** only the first video decode is logged. The pipeline cannot tell when video later stops or resumes.
- **Reconnects:** \`client_reconnected\` records a WebSocket reconnect, not successful video recovery.
- **Missing logs:** a connection with no classified errors may still have failed if the client did not log the failure.
- **Disconnect time:** if a connect/reconnect occurs after the last disconnect event, the actual final disconnect is unknown and \`disconnected_at\` is null.
- **Incremental change detection:** reprocessing is triggered by event-count change, newest-event-time change or rules-version change. Editing a raw event without changing its count or newest timestamp is not detected automatically.
- **Deleted raw sessions:** deleting a session from raw telemetry does not automatically remove its old derived rows.
- **Late user-agent data:** a user-agent arriving after the session was processed is not part of the session change fingerprint.
- **App-report signatures:** app reports with a code use the code alone as their signature, so different messages with the same code can share a reporting group.
- **Performance statistics:** this pipeline does not read \`session_telemetry_stats\`; it does not derive FPS, latency, jitter, bitrate or frame-drop metrics.

A full rebuild is the current way to reconcile cases such as raw-event edits that preserve the event count and newest timestamp, deleted raw sessions, or late user-agent updates.

### If classification rules change

Update the Python rules in \`pipeline/rules.py\`, update their independent SQL equivalent in \`database/check.sql\`, and increment \`RULES_VERSION\`. The next processing pass can then reclassify sessions saved under an older version.

---

## The short explanation

If someone asks how the pipeline works, the accurate short answer is:

> We discover sessions from raw telemetry and wait until they have ended or become inactive. We read all events for each selected session, then separate client-role events by connection ID. Each connection is classified independently: rules assign event kind, family and category, and we generate a signature for reporting. From those events we calculate connection timestamps, error summaries, device details and one connection outcome. We save the individual classified events and the connection summary into separate derived tables. A processing-state table tracks what was saved and which round owns unfinished work. The dashboard reads those derived tables, while the original telemetry remains available for the detailed timeline.

## Code map

| What to inspect | File |
|---|---|
| Round execution and failure handling | \`pipeline/__main__.py\` |
| Session discovery and raw reads | \`pipeline/read.py\` |
| Per-connection grouping and summary | \`pipeline/classify.py\` |
| Event rules, family, category and signature | \`pipeline/rules.py\` |
| Claims, ownership and database writes | \`pipeline/store.py\` |
| Device, OS and browser parsing | \`pipeline/useragent.py\` |
| Derived table definitions | \`database/setup.sql\` |
| Independent SQL validation | \`database/check.sql\` |
| Dashboard queries | \`backend/queries.ts\` |
| Known limitations | \`docs/limitations.md\` |
