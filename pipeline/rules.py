# rules.py: the pure rules (no database): field names, error categories, and one connection's summary. Used by pipeline/__main__.py; tested by tests/test_rules.py.

import json
import re

VERSION = "3"                                                # bump when a rule below changes: the pipeline then rebuilds every session once (store.plan)
SUCCESS = "pipeline.connect.success"
DISCONNECTED = "client_disconnected"                         # the server's record that the connection closed
OTHER = "Other application errors"
UNCATEGORIZED = "Uncategorized"                              # breakdown group for a not-connected connection with no error whose last signal fits no category
SERVER_ONLY = "Connected → disconnected, no app events"      # breakdown group when only server or host events came before the disconnect; backend/queries.ts uses the same text

WEBRTC = re.compile(r"\b(webrtc|ice|stun|turn)\b", re.IGNORECASE)
WEBSOCKET = re.compile(r"\bwebsocket\b", re.IGNORECASE)
DECODING = re.compile(r"decod", re.IGNORECASE)
ADDRESS = re.compile(r"\d{1,3}(?:\.\d{1,3}){3}:\d+")         # an IPv4:port inside a message, e.g. read tcp4 10.1.4.11:8080->10.1.4.5:54674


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


def message_text(message, event):                            # The message column when it says more than the event name (e.g. ws_error's close reason), with IP:port as <addr> so repeats group together; else None. Called by deciding_event
    if message is None or message == event:
        return None
    return ADDRESS.sub("<addr>", message)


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
        "decided": deciding_event(ordered, errors) if errors or not successes else None,   # not connected, or connected with errors (then its last error)
    }
    return row, error_signatures(errors)


def deciding_event(ordered, errors):                         # The event that places a connection in a breakdown (a connection with errors: its last error): (group, event, code, text, level, stage). Called by summarize_connection
    if errors:                                               # 1. its last error, wherever it is
        pick = errors[-1]                                    # ordered by (recorded_at, id), so the last is the latest; same tie-break as the SQL
        return pick["category"], pick["event"], pick["code"], pick["text"], pick["level"], pick["stage"]
    ends = [i for i, e in enumerate(ordered) if e["event"] == DISCONNECTED]
    before = ordered[:ends[-1]] if ends else ordered         # events logged after the server recorded the disconnect don't decide
    signals = [e for e in before if e["level"] == "warn"] or [e for e in before if e["source"] == "client"]   # 2. last warning, else 3. last event the client sent
    pick = signals[-1] if signals else (ordered[ends[-1]] if ends else ordered[-1])   # 4. only server (or host) events before the disconnect: the disconnect itself
    text = pick["text"] if pick["text"] is not None else message_text(pick["message"], pick["event"])
    group = SERVER_ONLY if not signals else category(pick["payload_category"], text)
    return (UNCATEGORIZED if group == OTHER else group), pick["event"], pick["code"], text, pick["level"], pick["stage"]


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
