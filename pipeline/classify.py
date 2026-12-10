# Turns one session's events into client_events and client_connection_summary rows. No database.
# Called by __main__.py. Each client connection is judged only on its own events.

from datetime import timedelta

from pipeline import rules, useragent


# Classify each client connection of one session.
# Returns (client_events rows, client_connection_summary rows).
def classify_session(events, user_agents):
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
