# Turns one session's events into client_events and client_connection_summary rows. No database.
# Called by __main__.py. Each client connection is judged only on its own events.

import statistics
from datetime import datetime, timedelta, timezone

from pipeline import rules, useragent

# As the CHECK in database/setup.sql.
STATS_METRICS = ("fps", "latency", "jitter", "bitrate")


# Classify each client connection of one session.
# Returns (client_events rows, client_connection_summary rows).
def classify_session(events, user_agents, auth_types=None):
    events_by_connection = {}
    for event in events:
        # role = whose connection it is; source = who logged the event.
        if event["role"] == "client" and event["connection_id"] is not None:
            events_by_connection.setdefault(event["connection_id"], []).append(event)

    client_events = []
    connections = []
    for connection_id, connection_events in events_by_connection.items():
        connection = connection_from_events(connection_id, connection_events)

        # Agreed rule: connections of 2 s or less are not stored, nor their events.
        if is_short_connection(connection):
            continue

        event_rows = []
        for event in connection_events:
            row = build_event_row(event)
            if row is not None:
                event_rows.append(row)

        error_rows = [row for row in event_rows if row["kind"] == "error"]
        connection.update(summarize_errors(error_rows))

        user_agent = user_agents.get(connection_id)
        connection["user_agent"] = user_agent
        connection.update(useragent.parse(user_agent))
        connection["auth_type"] = (auth_types or {}).get(connection_id)

        connection["lifecycle_complete"] = is_lifecycle_complete(connection)
        connection["outcome"] = decide_outcome(connection)

        client_events += event_rows
        connections.append(connection)

    return client_events, connections


# Start the record of one client connection: its IDs, connect, ICE, first video and
# disconnect times (None = not logged), reconnect count and whether the client logged events.
def connection_from_events(connection_id, events):

    # Times of the events with this name (and source, if given).
    def timestamps_for_event(name, source=None):
        return [
            event["recorded_at"]
            for event in events
            if event["event"] == name and source in (None, event["source"])
        ]

    connected = timestamps_for_event("client_connected")
    reconnected = timestamps_for_event("client_reconnected")
    disconnected = timestamps_for_event("client_disconnected")
    ice_gathering_complete = timestamps_for_event(
        "ice.gathering.complete", source="client"
    )
    first_decode = timestamps_for_event("media.first_decode", source="client")

    return {
        "connection_id": connection_id,
        "session_id": events[0]["session_id"],
        # Never empty, because the date filter uses it.
        "started_at": connected[0] if connected else events[0]["recorded_at"],
        "connected_at": connected[0] if connected else None,
        "ice_gathering_complete_at": (
            ice_gathering_complete[0] if ice_gathering_complete else None
        ),
        # Only the first video is logged, not when it stops or resumes.
        "first_decode_at": first_decode[0] if first_decode else None,
        "disconnected_at": find_final_disconnect(connected + reconnected, disconnected),
        "client_logged_events": any(event["source"] == "client" for event in events),
        # WebSocket reconnects; says nothing about video.
        "reconnect_count": len(reconnected),
    }


# Return the last disconnect if no connect came after it, else None (end not logged).
def find_final_disconnect(connect_times, disconnect_times):
    if not disconnect_times:
        return None

    last_disconnect = max(disconnect_times)
    if connect_times and max(connect_times) > last_disconnect:
        return None

    return last_disconnect


# True if it lasted 2 s or less.
def is_short_connection(connection):
    connected_at = connection["connected_at"]
    disconnected_at = connection["disconnected_at"]
    if connected_at is None or disconnected_at is None:
        return False

    duration = disconnected_at - connected_at
    return duration <= timedelta(seconds=rules.SHORT_CONNECTION_SECONDS)


# Return the event's client_events row, or None for plain info.
def build_event_row(event):
    classification = rules.classify_event(event)
    if classification.kind == "info":
        return None

    return {
        "id": event["id"],
        "session_id": event["session_id"],
        "connection_id": event["connection_id"],
        "recorded_at": event["recorded_at"],
        "source": event["source"],
        "level": event["level"],
        "event": event["event"],
        "stage": event["stage"],
        "kind": classification.kind,
        "event_family": classification.family,
        "category": classification.category,
        "signature": rules.event_label(event),
    }


# Return the error columns of one connection, from its errors in time order.
def summarize_errors(error_rows):
    if not error_rows:
        return {
            "has_errors": False,
            "error_count": 0,
            "error_type": None,
            "error_type_at": None,
            "first_error_at": None,
            "error_sequence": "",
        }

    # The type is picked by priority, not by cause, so it may not be the first error.
    priorities = [
        rules.error_type_priority(row["event"], row["category"]) for row in error_rows
    ]
    priority = min(priorities)
    priority_error = error_rows[priorities.index(priority)]

    # Each category once, in the order first seen.
    categories = dict.fromkeys(error_name(row) for row in error_rows)

    return {
        "has_errors": True,
        "error_count": len(error_rows),
        "error_type": rules.ERROR_TYPES[priority].name,
        "error_type_at": priority_error["recorded_at"],
        "first_error_at": error_rows[0]["recorded_at"],
        "error_sequence": " > ".join(categories),
    }


# The error's category, or "<family>_error" when no rule names it.
def error_name(row):
    if row["category"] == rules.UNCATEGORIZED:
        return f"{row['event_family']}_error"
    return row["category"]


# True if connect, first video and disconnect were all logged, in that order.
def is_lifecycle_complete(connection):
    connected_at = connection["connected_at"]
    first_decode_at = connection["first_decode_at"]
    disconnected_at = connection["disconnected_at"]
    if connected_at is None or first_decode_at is None or disconnected_at is None:
        return False

    return connected_at <= first_decode_at <= disconnected_at


# Pick one of the five outcomes from: video?, errors?, complete lifecycle?
def decide_outcome(connection):
    if connection["first_decode_at"] is None:
        if connection["has_errors"]:
            return "no_video_with_errors"
        return "no_video_without_errors"

    if connection["has_errors"]:
        return "video_with_errors"
    if connection["lifecycle_complete"]:
        return "completed_without_errors"
    return "video_incomplete_without_errors"


# Return the connection_stats rows of these connections (client_connection_summary rows).
# Per metric, each value is paired with ts at the same position (ts = epoch milliseconds).
# A missing or non-numeric value or ts is skipped, never zero. Readings after the final
# disconnect are left out; all are kept when there is none. Median: statistics.median.
def summarize_stats(stats_by_connection, connections):
    rows = []
    for connection in connections:
        key = (connection["session_id"], connection["connection_id"])
        stats_rows = stats_by_connection.get(key, [])
        end = connection["disconnected_at"]
        end_ms = None if end is None else end.timestamp() * 1000
        for metric in STATS_METRICS:
            readings = [
                (ts, value)
                for row in stats_rows
                for ts, value in zip(as_list(row["ts"]), as_list(row[metric]))
                if is_number(ts)
                and is_number(value)
                and (end_ms is None or ts <= end_ms)
            ]
            if not readings:
                continue
            times = [ts for ts, _ in readings]
            rows.append(
                {
                    "connection_id": connection["connection_id"],
                    "session_id": connection["session_id"],
                    "metric": metric,
                    "readings": len(readings),
                    "median": float(statistics.median(value for _, value in readings)),
                    "first_ts": datetime.fromtimestamp(min(times) / 1000, timezone.utc),
                    "last_ts": datetime.fromtimestamp(max(times) / 1000, timezone.utc),
                }
            )
    return rows


# The JSON array, or [] for anything else (a missing array or an odd payload has no readings).
def as_list(value):
    return value if isinstance(value, list) else []


# True for a JSON number (true and false are not numbers).
def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


# The host session's end reason as one of rules.END_REASONS' values, manual or unknown.
def end_reason_of(text):
    if text is not None and text.startswith(rules.MANUAL_END):
        return "manual"
    return rules.END_REASONS.get(text, "unknown")


# The sessions row of one session. No host row: organization and times unknown.
def session_row(session_id, host):
    host = host or {}
    return {
        "session_id": session_id,
        "org_id": host.get("org_id"),
        "started_at": host.get("started_at"),
        "ended_at": host.get("ended_at"),
        "end_reason": end_reason_of(host.get("end_reason")),
    }
