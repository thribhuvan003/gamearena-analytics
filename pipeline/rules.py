# rules.py: what each telemetry event means. Meaning first (error, activity, warning), then its family and its error name (category).
# Every rule says why. To teach the pipeline something new: add one line to RULES and bump RULES_VERSION; the next run reclassifies
# every session.

import re
from collections import namedtuple

RULES_VERSION = 11           # bump after changing anything in this file or in useragent.py: every processed session is classified again on the next run

FAMILIES = ("webrtc", "websocket", "media", "uncategorized")   # ICE is part of the WebRTC connection; an error that is none of the three is uncategorized
UNCATEGORIZED = "uncategorized"
BLIP_SECONDS = 2             # a connection whose client_connected and final client_disconnected are this close is a blip: not stored or counted (user decision 2026-12-02)
REJOIN_WITHIN = 10           # seconds: a connection starting this soon after another one in its session ended is a *possible* rejoin (a guess from timing)

# The two app events that carry a failure cause in their text.
PIPELINE = ("pipeline.connect.failure", "pipeline.connection.dropped")

Rule = namedtuple("Rule", "category kind family events fragments reason")

# First match wins. fragments must all appear in the event's full text (event · state · code · text). Counts from the audit of 2026-12-02.
# family None = an app report (pipeline.*): it goes to the family its message names (family_of), never to one we guess.
RULES = [
    # Errors: WebRTC (including ICE)
    Rule("webrtc_failed", "error", "webrtc", ("webrtc.connection.state",), ("failed",), "WebRTC connection state failed (1,242 connections)"),
    Rule("webrtc_failed", "error", None, PIPELINE, ("webrtc connection failed",), "The app's own report of the same WebRTC failure (13 connections)"),
    Rule("ice_failed", "error", "webrtc", ("ice.connection.state",), ("failed",), "ICE connection state failed (162 connections)"),

    # Warnings: ICE candidate error 701 (STUN host lookup, STUN binding or TURN allocate timed out; 3,774 connections) is one candidate
    # failing while others may still work. A warning, not an error (KC, 2026-12-02): a real ICE failure is logged as ice.connection.state failed
    Rule("ice_candidate_error", "warning", "webrtc", ("ice.candidate.error",), (), "One ICE candidate failed (code 701); the connection can still succeed"),

    # Errors: WebSocket
    Rule("websocket_abnormal_close", "error", "websocket", ("ws_error",), ("close 1006",),
         "Server saw the client socket close without a close frame (537 connections); an error even when the client reconnected (user decision)"),
    Rule("websocket_timeout", "error", "websocket", ("ws_error",), ("i/o timeout",), "Server reads from the client timed out: its network stopped (222 connections)"),
    Rule("websocket_retries_exhausted", "error", "websocket", ("ws.reconnect.exhausted",), (), "Client ran out of reconnect attempts (19 connections)"),
    Rule("websocket_retries_exhausted", "error", None, PIPELINE, ("max retries exceeded",), "The app's own report of the same (19 connections)"),

    # Errors in no family of the client connection (uncategorized), named by their message. Checked before the generic WebSocket start
    # failure: "host not ready" arrives as a WebSocket start failure
    Rule("host_not_ready", "error", None, PIPELINE, ("host not ready",), "The host had no active connection when the client joined (24 connections)"),
    Rule("host_not_ready", "error", None, PIPELINE, ("system info request timeout",), "The host did not answer the system info request (5 connections)"),
    Rule("session_ended", "activity", None, PIPELINE, ("session has ended",),
         "HTTP 400 Session has ended: not an error (checked 2026-12-02, KC asked): all 40 came after the host had already ended the session "
         "(Not in use / Device deleted) and after the connection's own disconnect; none was a kick (Ended by user)"),
    Rule("handshake_timeout", "error", None, PIPELINE, ("handshake timeout",), "Connect or join handshake with the server timed out (about 35 connections)"),
    Rule("join_rejected", "error", None, PIPELINE, ("join rejected",), "The server refused the client's join"),
    Rule("websocket_init_failed", "error", None, PIPELINE, ("websocket initialization failed",), "The client's WebSocket could not start (14 connections)"),

    # Errors: media
    Rule("media_decode_error", "error", "media", ("media.decode.error",), (), "Client could not decode the video stream, e.g. a different codec (17 connections)"),

    # Activity: normal reconnects and shutdowns, not errors (user decision: recovered blips are not errors)
    Rule("socket_closed", "activity", "websocket", ("ws_error",), ("use of closed network connection",),
         "Server noticing its own socket closed during a reconnect or a normal close (99.8% followed by client_reconnected)"),
    Rule("ws_disconnected", "activity", "websocket", ("ws.disconnect",), (), "Client socket dropped; the reconnect that follows is logged separately"),
    Rule("ws_retry", "activity", "websocket", ("ws.reconnect.attempt",), (), "A reconnect attempt; running out of retries is logged as ws.reconnect.exhausted"),
    Rule("ice_disconnected", "activity", "webrtc", ("ice.connection.state",), ("disconnected",), "Transient; if it does not recover the client logs failed"),
    Rule("webrtc_disconnected", "activity", "webrtc", ("webrtc.connection.state",), ("disconnected",), "Transient; if it does not recover the client logs failed"),
]

# No rule matched: an explicit failure is an error whatever its level; any other warning is only a warning; info is a fact, not stored.
FAILURE_EVENT_ENDINGS = (".failure", ".error", ".exhausted", ".failed")

# Family from the event name; pipeline.* events say it in their text (first fragment found wins).
FAMILY_PREFIXES = (("webrtc.", "webrtc"), ("ice.", "webrtc"), ("media.", "media"), ("ws", "websocket"))
# An app report's family is the component its message starts with: "WebSocket initialization failed: …" -> websocket,
# "WebRTC connection failed" -> webrtc. A message that names neither ("Session has ended", "System info stage failed: …") is uncategorized.
PIPELINE_MESSAGE_STARTS = (("websocket", "websocket"), ("webrtc", "webrtc"), ("ice", "webrtc"), ("media", "media"))

Meaning = namedtuple("Meaning", "kind family category")

_IP = re.compile(r"\d{1,3}(\.\d{1,3}){3}(:\d+)?")
_UUID_ANY_CASE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
_LONG_NUMBER = re.compile(r"\d{5,}")
_SPACES = re.compile(r"\s+")


def normalize(text):                                         # The text as logged, with addresses, IDs and long numbers masked, so the same message always groups together
    text = text or ""
    text = _IP.sub("<ip>", text)
    text = _UUID_ANY_CASE.sub("<id>", text)
    text = _LONG_NUMBER.sub("<n>", text)
    return _SPACES.sub(" ", text).strip()


def full_text(event):                                        # "event · state · code · text": everything the rules match on
    parts = [event["event"], event.get("state"), event.get("code"), normalize(event.get("text"))]
    return " · ".join(str(part) for part in parts if part)


def signature(event):                                        # The error as shown: an app report (pipeline.*) by its code alone ("500"); else "code · message" as logged, or "event · state" with no message
    if event["event"] in PIPELINE and event.get("code"):
        return str(event["code"])                            # its message is in the connection's raw timeline
    text = normalize(event.get("text"))
    if text:
        return " · ".join(str(part) for part in (event.get("code"), text) if part)
    return " · ".join(str(part) for part in (event["event"], event.get("state"), event.get("code")) if part)


def meaning(event):                                          # Meaning(kind, family, category): the first matching rule, else the fallback by severity and failure words
    text = full_text(event).lower()                          # rules match whatever the case
    for rule in RULES:
        if event["event"] in rule.events and all(fragment in text for fragment in rule.fragments):
            return Meaning(rule.kind, rule.family or family_of(event), rule.category)
    if event.get("state") == "failed" or event["event"].endswith(FAILURE_EVENT_ENDINGS) or event["level"] == "error":
        return Meaning("error", family_of(event), UNCATEGORIZED)
    if event["level"] == "warn":
        return Meaning("warning", family_of(event), UNCATEGORIZED)
    return Meaning("info", None, None)


def family_of(event):                                        # The family from the event name; for an app report (pipeline.*), the component its message starts with
    for prefix, family in FAMILY_PREFIXES:
        if event["event"].startswith(prefix):
            return family
    if event["event"].startswith("pipeline."):
        text = normalize(event.get("text")).lower()
        for start, family in PIPELINE_MESSAGE_STARTS:
            if text.startswith(start):
                return family
        return "uncategorized"
    return "uncategorized"
