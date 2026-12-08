"""Turns the events of one session into results. Pure functions, no database.

For each client connection:
  find_milestones   when it connected, showed its first video and disconnected
  build_event_row   what each event means (rules.py)
  summarize_errors  how many errors, which type, when the first one came
  decide_outcome    exactly one of five outcomes

A session can have several client connections (several players, or one player who came back).
Each connection is judged only by its own events.
"""

from datetime import timedelta

from pipeline import rules, useragent


def classify_session(events, user_agents):
    """Return (client_events, client_outcomes) of one session: the rows for the two tables of the same name.

    events: the session's events in time order. user_agents: {connection_id: user agent}.
    """
    events_by_connection = {}
    for event in events:
        if event["role"] == "client" and event["connection_id"] is not None:
            events_by_connection.setdefault(event["connection_id"], []).append(event)

    client_events, outcomes = [], []
    for connection_id, connection_events in events_by_connection.items():
        outcome = find_milestones(connection_id, connection_events)
        if is_too_short(outcome):   # neither the connection nor its events are stored
            continue
        event_rows = [build_event_row(event) for event in connection_events]
        event_rows = [row for row in event_rows if row is not None]
        error_rows = [row for row in event_rows if row["kind"] == "error"]
        user_agent = user_agents.get(connection_id)

        outcome.update(summarize_errors(error_rows))
        outcome["lifecycle_complete"] = is_lifecycle_complete(outcome)
        outcome["outcome"] = decide_outcome(outcome)
        outcome["user_agent"] = user_agent
        outcome.update(useragent.parse(user_agent))
        client_events += event_rows
        outcomes.append(outcome)
    mark_possible_rejoins(outcomes)
    return client_events, outcomes


def find_milestones(connection_id, events):
    """Return when the connection connected, gathered ICE, showed its first video and disconnected. None = not logged."""
    def times_of(name, source=None):
        return [event["at"] for event in events if event["event"] == name and source in (None, event["source"])]

    connected = times_of("client_connected")
    reconnected = times_of("client_reconnected")
    ice_gathered = times_of("ice.gathering.complete", source="client")
    first_decode = times_of("media.first_decode", source="client")
    return {
        "connection_id": connection_id,
        "session_id": events[0]["session_id"],
        "started_at": connected[0] if connected else events[0]["at"],   # only for the date filter
        "connected_at": connected[0] if connected else None,
        "ice_gathered_at": ice_gathered[0] if ice_gathered else None,
        # Only the first video frame is logged. The telemetry does not say when video stops or resumes.
        "video_at": first_decode[0] if first_decode else None,
        "disconnected_at": find_final_disconnect(connected + reconnected, times_of("client_disconnected")),
        "client_sent": any(event["source"] == "client" for event in events),
        # The WebSocket came back. That does not confirm that video came back too.
        "reconnects": len(reconnected),
        "possible_rejoin_of": None,
    }


def find_final_disconnect(connect_times, disconnect_times):
    """Return the last disconnect, or None when the client connected again after it: its real end was not logged."""
    if not disconnect_times:
        return None
    last_disconnect = max(disconnect_times)
    if connect_times and max(connect_times) > last_disconnect:
        return None
    return last_disconnect


def is_too_short(outcome):
    """True when the final disconnect came within SHORT_CONNECTION_SECONDS of the connect."""
    if outcome["connected_at"] is None or outcome["disconnected_at"] is None:
        return False
    return outcome["disconnected_at"] - outcome["connected_at"] <= timedelta(seconds=rules.SHORT_CONNECTION_SECONDS)


def build_event_row(event):
    """Return the client_events row of an event, or None for plain information, which is not stored."""
    meaning = rules.classify_event(event)
    if meaning.kind == "info":
        return None
    return {
        "id": event["id"],
        "session_id": event["session_id"],
        "connection_id": event["connection_id"],
        "recorded_at": event["at"],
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
    """Return the error columns of one connection. error_rows: its errors in time order.

    Errors logged after the disconnect count too.
    first_error_at is the first error of any type. error_type follows the priority in rules.py, so the two can be different errors.
    """
    if not error_rows:
        return {"has_errors": False, "error_count": 0, "error_type": None, "error_type_at": None, "first_error_at": None, "pattern": ""}
    priorities = [rules.error_type_priority(row["event"], row["category"]) for row in error_rows]
    priority = min(priorities)
    priority_error = error_rows[priorities.index(priority)]   # the first error of that type
    names_once_each = dict.fromkeys(error_name(row) for row in error_rows)   # in the order they first came
    return {
        "has_errors": True,
        "error_count": len(error_rows),
        "error_type": rules.ERROR_TYPES[priority].name,
        "error_type_at": priority_error["recorded_at"],
        "first_error_at": error_rows[0]["recorded_at"],
        "pattern": " > ".join(names_once_each),
    }


def error_name(row):
    """Return the error's category, or "<family>_error" when no rule names it."""
    if row["category"] == rules.UNCATEGORIZED:
        return f"{row['event_family']}_error"
    return row["category"]


def is_lifecycle_complete(outcome):
    """True when connect, first video and final disconnect were all logged, in that order."""
    connected, video, disconnected = outcome["connected_at"], outcome["video_at"], outcome["disconnected_at"]
    if connected is None or video is None or disconnected is None:
        return False
    return connected <= video <= disconnected


def decide_outcome(outcome):
    """Return the one outcome of a connection: first by video, then by errors, then by a complete lifecycle."""
    if outcome["video_at"] is None:
        return "no_video_with_errors" if outcome["has_errors"] else "no_video_without_errors"
    if outcome["has_errors"]:
        return "video_with_errors"
    return "completed_without_errors" if outcome["lifecycle_complete"] else "video_incomplete_without_errors"


def mark_possible_rejoins(outcomes):
    """Note when a connection started shortly after another one in its session ended.

    Only a guess from timing. It can also be another person joining.
    """
    longest_gap = timedelta(seconds=rules.REJOIN_WITHIN_SECONDS)
    for outcome in outcomes:
        started = outcome["started_at"]
        just_ended = [other for other in outcomes
                      if other is not outcome
                      and other["disconnected_at"] is not None
                      and started - longest_gap <= other["disconnected_at"] <= started]
        if just_ended:
            outcome["possible_rejoin_of"] = max(just_ended, key=lambda other: other["disconnected_at"])["connection_id"]
