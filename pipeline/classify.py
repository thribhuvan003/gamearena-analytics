# classify.py: the pipeline's logic, as pure functions (no database). One session's events in, two kinds of rows out:
#   client_events : every warn/error event on the client side, with its signature, category and window
#   client_outcomes: one row per client connection: did video start, how did it end, its problem pattern, was it a rejoin
# Outcome comes from milestones and the end; errors only explain it. Nothing here reads the stats table. Used by pipeline/__main__.py.

from datetime import timedelta

from pipeline import rules

PROBLEM_LEVELS = ("warn", "error")


def classify_session(events):                                # events: one session's events sorted by time. Returns (client_events, client_outcomes)
    host_ends = [e["at"] for e in events if e["event"] in ("host_disconnected", "session_ended")]

    connections = {}
    for event in events:
        if event["role"] == "client" and event["connection_id"] is not None:
            connections.setdefault(event["connection_id"], []).append(event)

    outcomes = [connection_outcome(connection_id, connection_events, host_ends)
                for connection_id, connection_events in connections.items()]
    mark_rejoins(outcomes)
    ends = {outcome["connection_id"]: outcome for outcome in outcomes}

    client_events = []
    for event in events:
        if event["level"] not in PROBLEM_LEVELS:
            continue
        if event["connection_id"] is None and event["source"] == "client":
            client_events.append(event_row(event, "no_connection"))
        elif event["connection_id"] in ends:
            client_events.append(event_row(event, window(event, ends[event["connection_id"]])))
    return client_events, outcomes


def connection_outcome(connection_id, events, host_ends):    # One client connection: started, video, ended, why it ended, pattern
    connected = [e["at"] for e in events if e["event"] == "client_connected"]
    disconnects = [e["at"] for e in events if e["event"] == "client_disconnected"]
    decodes = [e["at"] for e in events if e["event"] == "media.first_decode" and e["source"] == "client"]

    outcome = {
        "connection_id": connection_id,
        "session_id": events[0]["session_id"],
        "started_at": connected[0] if connected else events[0]["at"],
        "ended_at": max(disconnects) if disconnects else None,
        "video_at": decodes[0] if decodes else None,
        "rejoin_of": None,
    }
    outcome["end_reason"], outcome["cause"], outcome["end_detail"] = end_reason(outcome, events, host_ends)
    outcome["cause_group"] = rules.group(outcome["cause"]) if outcome["cause"] else None
    outcome["reached"] = reached(outcome, events)
    outcome["last_stage"] = last_stage(outcome, events)
    outcome["pattern"] = pattern(outcome, events)
    return outcome


def reached(outcome, events):                                # How far the connection got: video, ice (the client gathered ICE candidates), client (the client sent something), or server (only the server recorded it)
    client = [e for e in events if e["source"] == "client"]
    if outcome["video_at"] is not None:
        return "video"
    if any(e["event"] == "ice.gathering.complete" for e in client):
        return "ice"
    return "client" if client else "server"


def last_stage(outcome, events):                             # The last stage the client reported up to its end (e.g. Scream, Video), or None
    end = outcome["ended_at"]
    stages = [e["stage"] for e in events if e["source"] == "client" and e.get("stage") and (end is None or e["at"] <= end)]
    return stages[-1] if stages else None


def end_reason(outcome, events, host_ends):                  # (end_reason, cause, end_detail): how the connection ended, checked in this order; end_detail = the signature of the event that decided a problem ending
    end = outcome["ended_at"]
    if end is None:
        return "no_end_recorded", None, None

    near = timedelta(seconds=rules.HOST_LEFT_WITHIN)
    if any(end - near <= t <= end + near for t in host_ends):
        return "host_left", None, None

    since = end - timedelta(seconds=rules.ERROR_BEFORE_END)
    errors = [e for e in events if e["source"] == "client" and e["level"] == "error" and since <= e["at"] <= end
              and rules.category(e) not in rules.NOT_PROBLEMS]
    if errors:
        return "error", rules.category(errors[-1]), rules.signature(errors[-1])

    before, after = (timedelta(seconds=s) for s in rules.WS_ERROR_AROUND_END)
    closes = [e for e in events if e["event"] == "ws_error" and end - before <= e["at"] <= end + after]
    for reason, categories in (("network_lost", {"network_timeout", "network_reset"}), ("client_vanished", {"socket_closed_abruptly"}),
                               ("server_closed", {"socket_closed"})):
        matching = [e for e in closes if rules.category(e) in categories]
        if matching:
            return reason, None, rules.signature(matching[-1])
    return "client_closed", None, None


def pattern(outcome, events):                                # The connection's problem categories in first-seen order, up to its end ("" = none)
    seen = []
    for event in events:
        if event["level"] not in PROBLEM_LEVELS or window(event, outcome) == "after_end":
            continue
        name = rules.category(event)
        if name not in rules.NOT_PROBLEMS and name not in seen:
            seen.append(name)
    return " > ".join(seen)


def window(event, outcome):                                  # When the event happened in its connection's life
    if outcome["ended_at"] is not None and event["at"] > outcome["ended_at"]:
        return "after_end"
    if outcome["video_at"] is not None and event["at"] >= outcome["video_at"]:
        return "during_video"
    return "before_video"


def mark_rejoins(outcomes):                                  # A connection that starts within REJOIN_WITHIN of another one in the session ending is a rejoin of it
    gap = timedelta(seconds=rules.REJOIN_WITHIN)
    for outcome in outcomes:
        earlier = [o for o in outcomes if o is not outcome and o["ended_at"] is not None
                   and outcome["started_at"] - gap <= o["ended_at"] <= outcome["started_at"]]
        if earlier:
            outcome["rejoin_of"] = max(earlier, key=lambda o: o["ended_at"])["connection_id"]


def event_row(event, event_window):                          # One client_events row
    return {
        "id": event["id"],
        "session_id": event["session_id"],
        "connection_id": event["connection_id"],
        "recorded_at": event["at"],
        "source": event["source"],
        "level": event["level"],
        "event": event["event"],
        "signature": rules.signature(event),
        "category": rules.category(event),
        "period": event_window,
    }
