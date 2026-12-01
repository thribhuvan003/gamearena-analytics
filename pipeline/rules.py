# rules.py: the pure rules (no database): field names, error categories, and one connection's summary and flow. Used by pipeline/__main__.py; tested by tests/test_rules.py.

import json
import re

VERSION = "8"                                                # bump when a rule below changes: the pipeline then rebuilds every session once (store.plan)
SUCCESS = "pipeline.connect.success"
FIRST_FRAME = "media.first_decode"                           # the first video frame the client decoded: video is on screen
ICE_GATHERED = "ice.gathering.complete"
DISCONNECTED = "client_disconnected"                         # the server's record that the connection closed
OTHER = "Other application errors"

WEBRTC = re.compile(r"\b(webrtc|ice|stun|turn)\b", re.IGNORECASE)
WEBSOCKET = re.compile(r"\bwebsocket\b", re.IGNORECASE)
DECODING = re.compile(r"decod", re.IGNORECASE)
ADDRESS = re.compile(r"\d{1,3}(?:\.\d{1,3}){3}:\d+")         # an IPv4:port inside a message, e.g. read tcp4 10.1.4.11:8080->10.1.4.5:54674

# The most serious thing a connection logged, most serious first; the first that matches is its issue. Anything else at error level is "Other error", so new error types never disappear.
ISSUES = [
    ("WebRTC/ICE failed", lambda e: e["event"] in ("webrtc.connection.state", "ice.connection.state") and e["state"] == "failed"),
    ("Pipeline failure or drop", lambda e: e["event"] in ("pipeline.connect.failure", "pipeline.connection.dropped")),
    ("Reconnect gave up", lambda e: e["event"] == "ws.reconnect.exhausted"),
    ("Decode error", lambda e: e["event"] == "media.decode.error"),
    ("ICE candidate errors", lambda e: e["event"] == "ice.candidate.error"),
    ("Other error", lambda e: e["level"] == "error"),
    ("WebSocket error (server)", lambda e: e["event"] == "ws_error"),
    ("Warnings only", lambda e: e["level"] == "warn"),
]
NOTHING = "Nothing logged"
FAILURES = {"WebRTC/ICE failed", "Pipeline failure or drop", "Reconnect gave up"}   # after the first frame, these make video_end = 'failure_recorded' (what was recorded, not a cause)


def event_name(payload_event, event_type):                   # payload.event, falling back to event_type. Called by summarize_connection and unlinked_error
    return payload_event if payload_event is not None else event_type


def error_code(error_code_value, code):                      # payload.errorCode, else payload.code; None when neither exists. Called by summarize_connection and unlinked_error
    return error_code_value if error_code_value is not None else code


def error_text(error_text_value, reason, state):             # payload.errorText, else reason, else state, in the original wording; None when none exists. Called by summarize_connection and unlinked_error
    for value in (error_text_value, reason, state):
        if value is not None:
            return value
    return None


def category(payload_category, text):                        # WebRTC (ICE/STUN/TURN included), WebSocket, Media / decoding or Other application errors, from the payload's own category and text, never the event name alone. Called by summarize_connection
    text = text or ""
    if payload_category in ("webrtc", "ice") or WEBRTC.search(text):
        return "WebRTC"
    if payload_category == "ws" or WEBSOCKET.search(text):
        return "WebSocket"
    if payload_category == "media" or DECODING.search(text):
        return "Media / decoding"
    return OTHER


def message_text(message, event):                            # The message column when it says more than the event name (e.g. ws_error's close reason), with IP:port as <addr> so repeats group together; else None. Called by issue_of
    if message is None or message == event:
        return None
    return ADDRESS.sub("<addr>", message)


def summarize_connection(events):                            # One connection's row (outcome, errors, flow) and its error signatures, from all its events (dicts, any order). Called by pipeline/__main__.py process_batch
    ordered = sorted(events, key=lambda e: (e["recorded_at"], e["id"]))
    for e in ordered:
        e["event"] = event_name(e["payload_event"], e["event_type"])
        e["code"] = error_code(e["error_code"], e["code_value"])
        e["text"] = error_text(e["error_text"], e["reason"], e["state"])
        e["category"] = category(e["payload_category"], e["text"])

    successes = [e for e in ordered if e["event"] == SUCCESS]
    errors = [e for e in ordered if e["level"] == "error"]
    row = {
        "first_at": ordered[0]["recorded_at"],
        "last_at": ordered[-1]["recorded_at"],
        "events": len(ordered),
        "connected": bool(successes),
        "success_at": successes[0]["recorded_at"] if successes else None,
        "has_error": bool(errors),
        **connection_flow(ordered),
    }
    return row, error_signatures(errors)


def connection_flow(ordered):                                # How far the connection got, how its video ended, and the most serious thing it logged. Called by summarize_connection
    ends = [i for i, e in enumerate(ordered) if e["event"] == DISCONNECTED]
    end = ends[-1] if ends else len(ordered)                 # the server's final disconnect is its WebSocket closing; the client (and its video) can carry on
    lived = [e for i, e in enumerate(ordered) if i < end or e["source"] == "client"]   # after it, only the client's own events count; server and host events are aftermath (still in the timeline)
    frame = next((i for i, e in enumerate(lived) if e["event"] == FIRST_FRAME), None)
    if frame is not None:
        reached = "video"
    elif any(e["event"] == ICE_GATHERED and e["source"] == "client" for e in lived):
        reached = "ice"
    elif any(e["source"] == "client" for e in lived):
        reached = "client"
    else:
        reached = "server"
    looked_at = lived[frame + 1:] if frame is not None else lived   # with video: only what happened after the first frame
    issue = issue_of(looked_at)
    video_end = None if frame is None else "failure_recorded" if issue["issue"] in FAILURES else "no_issues" if issue["issue"] == NOTHING else "issues"
    return {"reached": reached, "first_frame_at": lived[frame]["recorded_at"] if frame is not None else None, "video_end": video_end, **issue,
            "disconnected_at": ordered[end]["recorded_at"] if ends else None}


def issue_of(events):                                        # The highest-ranked issue among these events, with its last occurrence's event, code, text and stage. Called by connection_flow
    for name, matches in ISSUES:
        found = [e for e in events if matches(e)]
        if found:
            e = found[-1]
            text = e["text"] if e["text"] is not None else message_text(e["message"], e["event"])
            return {"issue": name, "issue_event": e["event"], "issue_code": e["code"], "issue_text": text, "issue_stage": e["stage"]}
    return {"issue": NOTHING, "issue_event": None, "issue_code": None, "issue_text": None, "issue_stage": None}


def error_signatures(errors):                                # Each (event, code, text) once with category, count, first and last time. Called by summarize_connection
    signatures = {}
    for e in errors:
        key = json.dumps([e["event"], e["code"], e["text"]])
        if key not in signatures:
            signatures[key] = {"signature": key, "category": e["category"], "event": e["event"], "code": e["code"], "text": e["text"],
                               "events": 0, "first_at": e["recorded_at"], "last_at": e["recorded_at"]}
        signatures[key]["events"] += 1
        signatures[key]["last_at"] = e["recorded_at"]
    return list(signatures.values())


def unlinked_error(e):                                       # A client-role error with no connection ID as its unlinked_errors row. Called by pipeline/__main__.py process_batch
    return {
        "id": e["id"], "session_id": e["session_id"], "recorded_at": e["recorded_at"],
        "event": event_name(e["payload_event"], e["event_type"]),
        "code": error_code(e["error_code"], e["code_value"]),
        "text": error_text(e["error_text"], e["reason"], e["state"]),
    }
