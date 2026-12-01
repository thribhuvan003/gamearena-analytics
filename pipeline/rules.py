# rules.py: the pure rules (no database): field names, error categories, and one connection's summary. Used by pipeline/__main__.py; tested by tests/test_rules.py.

import json
import re

SUCCESS = "pipeline.connect.success"
SERVER_ONLY = "Client sent nothing (server events only)"     # breakdown group when the app logged no event; backend/queries.ts uses the same text

WEBRTC = re.compile(r"\b(webrtc|ice|stun|turn)\b", re.IGNORECASE)
WEBSOCKET = re.compile(r"\bwebsocket\b", re.IGNORECASE)
DECODING = re.compile(r"decod", re.IGNORECASE)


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
    return "Other application errors"


def summarize_connection(events):                            # One connection's row and its error signatures, from all its events (dicts, any order). Called by pipeline/__main__.py process_batch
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
        "decided": None if successes else deciding_event(ordered, errors),
    }
    return row, error_signatures(errors)


def deciding_event(ordered, errors):                         # The event that places a not-connected connection in the breakdown: (group, event, code, text, level). Called by summarize_connection
    app = [e for e in ordered if e["source"] != "system"]
    pick = (errors or app or ordered)[-1]                    # ordered by (recorded_at, id), so the last is the latest; same tie-break as the SQL
    group = SERVER_ONLY if not errors and not app else pick["category"]
    return group, pick["event"], pick["code"], pick["text"], pick["level"]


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
