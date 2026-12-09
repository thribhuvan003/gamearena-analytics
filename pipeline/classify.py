"""Classify client connection events and determine connection outcomes.

Only plain functions, no database. A session can have several client connections:
several players, or one player who came back. Each is judged only by its own events.
"""

from datetime import timedelta

from pipeline import rules, useragent


def classify_session(events, user_agents):
    """Classify each client connection of one session independently.

    events: the session's events in time order.
    user_agents: {connection_id: user agent}.
    Returns the rows for client_events and the rows for client_outcomes.
    """
    events_by_connection = {}
    for event in events:
        # The role says whose connection it is. The source, which can be the client,
        # the host or the server, only says who logged the event.
        if event["role"] == "client" and event["connection_id"] is not None:
            events_by_connection.setdefault(event["connection_id"], []).append(event)

    client_events = []
    connections = []
    for connection_id, connection_events in events_by_connection.items():
        connection = find_milestones(connection_id, connection_events)

        # Agreed rule: neither a short connection nor its events are stored.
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

    mark_possible_rejoins(connections)
    return client_events, connections


def find_milestones(connection_id, events):
    """Return the connect, ICE gathering, first video and disconnect times.

    A missing milestone (None) means that the event was not logged.
    """

    def times_of(name, source=None):
        """Return the times of the events with this name, and this source if given."""
        return [
            event["recorded_at"]
            for event in events
            if event["event"] == name and source in (None, event["source"])
        ]

    connected = times_of("client_connected")
    reconnected = times_of("client_reconnected")
    disconnected = times_of("client_disconnected")
    ice_gathered = times_of("ice.gathering.complete", source="client")
    first_decode = times_of("media.first_decode", source="client")

    return {
        "connection_id": connection_id,
        "session_id": events[0]["session_id"],
        # Used for the date filter, so it always has a value.
        "started_at": connected[0] if connected else events[0]["recorded_at"],
        "connected_at": connected[0] if connected else None,
        "ice_gathered_at": ice_gathered[0] if ice_gathered else None,
        # Only the first video is logged, not when video stops or resumes.
        "video_at": first_decode[0] if first_decode else None,
        "disconnected_at": find_final_disconnect(connected + reconnected, disconnected),
        "client_logged_events": any(event["source"] == "client" for event in events),
        # The WebSocket came back. That does not confirm that video came back too.
        "reconnects": len(reconnected),
        "possible_rejoin_of": None,
    }


def find_final_disconnect(connect_times, disconnect_times):
    """Return the last disconnect that was not followed by another connect.

    None when there is none, because then the real end was not logged.
    """
    if not disconnect_times:
        return None

    last_disconnect = max(disconnect_times)
    if connect_times and max(connect_times) > last_disconnect:
        return None

    return last_disconnect


def is_short_connection(connection):
    """Check whether the connection was so short that it is left out."""
    connected_at = connection["connected_at"]
    disconnected_at = connection["disconnected_at"]
    if connected_at is None or disconnected_at is None:
        return False

    duration = disconnected_at - connected_at
    return duration <= timedelta(seconds=rules.SHORT_CONNECTION_SECONDS)


def build_event_row(event):
    """Return the client_events row of an event, or None for plain information."""
    meaning = rules.classify_event(event)
    if meaning.kind == "info":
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
        "kind": meaning.kind,
        "event_family": meaning.family,
        "category": meaning.category,
        "signature": rules.build_error_signature(event),
    }


def summarize_errors(error_rows):
    """Return the error columns of one connection.

    error_rows: its errors in time order, also those logged after the disconnect.
    """
    if not error_rows:
        return {
            "has_errors": False,
            "error_count": 0,
            "error_type": None,
            "error_type_at": None,
            "first_error_at": None,
            "error_sequence": "",
        }

    # The priority decides the reported type, not the cause. The first error of that
    # type can come later than the first error of the connection.
    priorities = [
        rules.error_type_priority(row["event"], row["category"]) for row in error_rows
    ]
    priority = min(priorities)
    priority_error = error_rows[priorities.index(priority)]

    # A dict keeps each name once, in the order they first came.
    names = dict.fromkeys(error_name(row) for row in error_rows)

    return {
        "has_errors": True,
        "error_count": len(error_rows),
        "error_type": rules.ERROR_TYPES[priority].name,
        "error_type_at": priority_error["recorded_at"],
        "first_error_at": error_rows[0]["recorded_at"],
        "error_sequence": " > ".join(names),
    }


def error_name(row):
    """Return the error's category, or "<family>_error" when no rule names it."""
    if row["category"] == rules.UNCATEGORIZED:
        return f"{row['event_family']}_error"
    return row["category"]


def is_lifecycle_complete(connection):
    """Check whether connect, first video and disconnect were logged in that order."""
    connected_at = connection["connected_at"]
    video_at = connection["video_at"]
    disconnected_at = connection["disconnected_at"]
    if connected_at is None or video_at is None or disconnected_at is None:
        return False

    return connected_at <= video_at <= disconnected_at


def decide_outcome(connection):
    """Return one of the five outcomes, from video, errors and a complete lifecycle."""
    if connection["video_at"] is None:
        if connection["has_errors"]:
            return "no_video_with_errors"
        return "no_video_without_errors"

    if connection["has_errors"]:
        return "video_with_errors"
    if connection["lifecycle_complete"]:
        return "completed_without_errors"
    return "video_incomplete_without_errors"


def mark_possible_rejoins(connections):
    """Note when a connection started shortly after another one in its session ended.

    Only a guess from timing. It can also be another player joining.
    """
    longest_gap = timedelta(seconds=rules.REJOIN_WITHIN_SECONDS)

    for connection in connections:
        started_at = connection["started_at"]
        just_ended = [
            other
            for other in connections
            if other is not connection
            and other["disconnected_at"] is not None
            and started_at - longest_gap <= other["disconnected_at"] <= started_at
        ]
        if just_ended:
            latest = max(just_ended, key=lambda other: other["disconnected_at"])
            connection["possible_rejoin_of"] = latest["connection_id"]
