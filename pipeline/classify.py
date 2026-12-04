# classify.py: the pipeline's logic, as pure functions (no database). One session's events in, two kinds of rows out:
#   client_events  : every event of a client connection that is not plain info (errors, activity, warnings), its meaning and when it happened
#   client_outcomes: one row per client connection: its milestones, whether it had errors, exactly one of five outcomes, and its
#                    device, OS and browser from the user agent (pipeline/useragent.py)
# Facts first: milestones and errors are recorded separately, then the outcome is read from them. Used by pipeline/__main__.py.

from datetime import timedelta

from pipeline import rules, useragent

OUTCOMES = ("completed_without_errors", "video_with_errors", "video_incomplete_without_errors", "no_video_with_errors", "no_video_without_errors")


def classify_session(events, user_agents=None):              # events: one session's events sorted by time; user_agents: {connection_id: user agent}. Returns (client_events, client_outcomes)
    by_connection = {}
    for event in events:
        if event["role"] == "client" and event["connection_id"] is not None:
            by_connection.setdefault(event["connection_id"], []).append(event)
    outcomes = {connection_id: milestones(connection_id, connection_events) for connection_id, connection_events in by_connection.items()}
    outcomes = {connection_id: outcome for connection_id, outcome in outcomes.items() if not is_blip(outcome)}   # blips and their events are dropped

    client_events = []
    for event in events:
        row = event_row(event, outcomes.get(event["connection_id"]))
        if row is not None:
            client_events.append(row)

    for outcome in outcomes.values():
        add_errors(outcome, [row for row in client_events if row["connection_id"] == outcome["connection_id"]])
        outcome["user_agent"] = (user_agents or {}).get(outcome["connection_id"])
        outcome.update(useragent.parse(outcome["user_agent"]))   # device, OS and browser, parsed once here
    mark_possible_rejoins(list(outcomes.values()))
    return client_events, list(outcomes.values())


def milestones(connection_id, events):                       # What actually happened to one connection: connected, ICE gathering complete, first video, disconnected
    def times(name, source=None):                            # times of one event name, optionally from one source only
        return [e["at"] for e in events if e["event"] == name and (source is None or e["source"] == source)]

    connected, disconnected = times("client_connected"), times("client_disconnected")
    ice, decoded = times("ice.gathering.complete", "client"), times("media.first_decode", "client")
    return {
        "connection_id": connection_id,
        "session_id": events[0]["session_id"],
        "started_at": connected[0] if connected else events[0]["at"],   # for the date filter only; never proves a connection
        "connected_at": connected[0] if connected else None,
        "ice_gathered_at": ice[0] if ice else None,
        "video_at": decoded[0] if decoded else None,
        "disconnected_at": max(disconnected) if disconnected else None,
        "client_sent": any(e["source"] == "client" for e in events),
        "reconnects": len(times("client_reconnected")),
        "possible_rejoin_of": None,
    }


def is_blip(outcome):                                        # Connected and finally disconnected within BLIP_SECONDS: a connect/disconnect blip, not a real connection
    connected, disconnected = outcome["connected_at"], outcome["disconnected_at"]
    return connected is not None and disconnected is not None and disconnected - connected <= timedelta(seconds=rules.BLIP_SECONDS)


def event_row(event, outcome):                               # One client_events row, or None for info events and events that belong to no client connection
    meaning = rules.meaning(event)
    if outcome is None or meaning.kind == "info":
        return None
    return {
        "id": event["id"], "session_id": event["session_id"], "connection_id": event["connection_id"], "recorded_at": event["at"],
        "source": event["source"], "level": event["level"], "event": event["event"], "stage": event.get("stage"),
        "kind": meaning.kind, "event_family": meaning.family, "category": meaning.category, "signature": rules.signature(event),
    }


def add_errors(outcome, rows):                               # Adds has_errors, error_count, lifecycle_complete, pattern and the one outcome from the connection's classified events
    errors = [row for row in rows if row["kind"] == "error"]
    outcome["has_errors"] = bool(errors)
    outcome["error_count"] = len(errors)
    outcome["lifecycle_complete"] = lifecycle_complete(outcome)
    outcome["pattern"] = " > ".join(dict.fromkeys(error_name(row) for row in errors))
    outcome["outcome"] = outcome_of(outcome["video_at"] is not None, outcome["has_errors"], outcome["lifecycle_complete"])


def lifecycle_complete(outcome):                             # Actual client_connected, first decode and final disconnect, in that order
    times = (outcome["connected_at"], outcome["video_at"], outcome["disconnected_at"])
    return None not in times and times[0] <= times[1] <= times[2]


def outcome_of(video, has_errors, complete):                 # The one outcome: video or not first, then errors, then (with video, no errors) a complete lifecycle
    if video:
        if has_errors:
            return "video_with_errors"
        return "completed_without_errors" if complete else "video_incomplete_without_errors"
    return "no_video_with_errors" if has_errors else "no_video_without_errors"


def error_name(row):                                         # The error's category, or "<family>_error" when no specific rule names it
    return row["category"] if row["category"] != rules.UNCATEGORIZED else f"{row['event_family']}_error"


def mark_possible_rejoins(outcomes):                         # A connection starting within REJOIN_WITHIN seconds of another one in its session disconnecting is a possible rejoin of it (a guess from timing)
    gap = timedelta(seconds=rules.REJOIN_WITHIN)
    for outcome in outcomes:
        earlier = [o for o in outcomes if o is not outcome and o["disconnected_at"] is not None
                   and outcome["started_at"] - gap <= o["disconnected_at"] <= outcome["started_at"]]
        if earlier:
            outcome["possible_rejoin_of"] = max(earlier, key=lambda o: o["disconnected_at"])["connection_id"]
