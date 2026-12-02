# rules.py: the pure rules (no database): field names, error categories, one connection's summary, and when each of its errors happened. Used by pipeline/__main__.py; tested by tests/test_rules.py.

import json
import re

VERSION = "10"                                                # bump when a rule below changes: the pipeline then rebuilds every session once (store.plan)
SUCCESS = "pipeline.connect.success"
FIRST_FRAME = "media.first_decode"                           # the client decoded its first video frame
DISCONNECTED = "client_disconnected"                         # the server recorded the connection closing (it can reconnect and close again)
OTHER = "Other application errors"

WEBRTC = re.compile(r"\b(webrtc|ice|stun|turn)\b", re.IGNORECASE)
WEBSOCKET = re.compile(r"\bwebsocket\b", re.IGNORECASE)
DECODING = re.compile(r"decod", re.IGNORECASE)


def event_name(payload_event, event_type):                   # payload.event, falling back to event_type. Called by summarize_connection and unlinked_error
    return payload_event if payload_event is not None else event_type


def error_code(error_code_value, code):                      # payload.errorCode, else payload.code; None when neither exists. Called by summarize_connection and unlinked_error
    return error_code_value if error_code_value is not None else code


def error_text(error_text_value, reason, state, message=None, event=None):  # Original payload text, or a meaningful message column. Called by summarize_connection and unlinked_error
    for value in (error_text_value, reason, state, message if message != event else None):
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


def summarize_connection(events):                            # One connection's row (first frame, disconnects, success, errors) and its error signatures by period, from all its events (dicts, any order). Called by pipeline/__main__.py process_batch
    ordered = sorted(events, key=lambda e: (e["recorded_at"], e["id"]))
    for e in ordered:
        e["event"] = event_name(e["payload_event"], e["event_type"])
        e["code"] = error_code(e["error_code"], e["code_value"])
        e["text"] = error_text(e["error_text"], e["reason"], e["state"], e.get("message"), e["event"])
        e["category"] = category(e["payload_category"], e["text"])

    successes = [e for e in ordered if e["source"] == "client" and e["event"] == SUCCESS]
    frame = next((i for i, e in enumerate(ordered) if e["source"] == "client" and e["event"] == FIRST_FRAME), None)
    ends = [i for i, e in enumerate(ordered) if e["source"] == "system" and e["event"] == DISCONNECTED]
    end = ends[-1] if ends else None
    errors = []
    for i, e in enumerate(ordered):
        if e["level"] == "error":
            errors.append({**e, "period": period(i, frame, end)})
    row = {
        "first_at": ordered[0]["recorded_at"],
        "last_at": ordered[-1]["recorded_at"],
        "events": len(ordered),
        "connected": bool(successes),
        "success_at": successes[0]["recorded_at"] if successes else None,
        "has_error": bool(errors),
        "warnings": sum(e["level"] == "warn" for e in ordered),
        "ws_disconnects": sum(e["event"] == "ws.disconnect" for e in ordered),
        "first_frame_at": ordered[frame]["recorded_at"] if frame is not None else None,
        "disconnected_at": ordered[end]["recorded_at"] if end is not None else None,
        "disconnects": len(ends),
    }
    return row, error_signatures(errors)


def period(i, frame, end):                                   # When the event at position i happened: after_disconnect (after the final disconnect, whoever sent it), else no_video (no first frame at all), else before_frame or after_frame. Called by summarize_connection
    if end is not None and i > end:
        return "after_disconnect"
    if frame is None:
        return "no_video"
    return "before_frame" if i < frame else "after_frame"


def error_signatures(errors):                                # Each (period, category, event, code, text) once with count, first and last time. Called by summarize_connection
    signatures = {}
    for e in errors:
        key = json.dumps([e["period"], e["category"], e["event"], e["code"], e["text"]])
        if key not in signatures:
            signatures[key] = {"signature": key, "period": e["period"], "category": e["category"], "event": e["event"], "code": e["code"], "text": e["text"],
                               "events": 0, "first_at": e["recorded_at"], "last_at": e["recorded_at"]}
        signatures[key]["events"] += 1
        signatures[key]["last_at"] = e["recorded_at"]
    return list(signatures.values())


def unlinked_error(e):                                       # A client-role error with no connection ID as its unlinked_errors row. Called by pipeline/__main__.py process_batch
    return {
        "id": e["id"], "session_id": e["session_id"], "recorded_at": e["recorded_at"], "source": e["source"],
        "event": event_name(e["payload_event"], e["event_type"]),
        "code": error_code(e["error_code"], e["code_value"]),
        "text": error_text(e["error_text"], e["reason"], e["state"], e.get("message"), event_name(e["payload_event"], e["event_type"])),
    }
