"""Decides what each telemetry event means: an error, a warning, normal activity or plain information.

To teach the pipeline a new event, add a Rule to RULES and raise RULES_VERSION.
"""

import re
from collections import namedtuple

# Raise this after any change of results in this file, classify.py or useragent.py. The next run then classifies every session again.
RULES_VERSION = 13

# A connection that ended this soon after it connected is not stored or counted.
SHORT_CONNECTION_SECONDS = 2
# A connection that started this soon after another one in its session ended may be the same player coming back.
REJOIN_WITHIN_SECONDS = 10

# ICE is part of the WebRTC connection, so its errors are in the webrtc family.
FAMILIES = ("webrtc", "websocket", "media", "uncategorized")
UNCATEGORIZED = "uncategorized"

# Every connection with errors gets exactly one error type, so the types add up to all connections with errors.
# It is the first type in this list that the connection logged. This is a reporting priority, not a proven cause.
# An error has a type when its event name and its category match. Category None = any error with that name.
ErrorType = namedtuple("ErrorType", "event category name")
ERROR_TYPES = (
    ErrorType("webrtc.connection.state", "webrtc_failed", "webrtc.connection.state · failed"),
    ErrorType("ice.connection.state", "ice_failed", "ice.connection.state · failed"),
    ErrorType("ws_error", None, "ws_error"),
    ErrorType(None, None, "other errors"),   # every other error
)

# Events in which the app reports a failure. What went wrong is only in their text.
APP_REPORTS = ("pipeline.connect.failure", "pipeline.connection.dropped")

# A rule matches an event when all of this is true:
#   its name is in events
#   its state field is the rule's state (None = any state)
#   its text (see rule_text) contains every one of the fragments
# family None = take the family from the event itself (see find_family).
Rule = namedtuple("Rule", "category kind family events fragments reason state", defaults=(None,))

# The first rule that matches wins, so the order matters.
RULES = [
    # Errors: WebRTC, including ICE
    Rule("webrtc_failed", "error", "webrtc", ("webrtc.connection.state",), (),
         "The WebRTC connection failed", state="failed"),
    Rule("webrtc_failed", "error", None, APP_REPORTS, ("webrtc connection failed",),
         "The app's own report of a failed WebRTC connection"),
    Rule("ice_failed", "error", "webrtc", ("ice.connection.state",), (),
         "The ICE connection failed", state="failed"),

    # Warning: one ICE candidate failed
    Rule("ice_candidate_error", "warning", "webrtc", ("ice.candidate.error",), (),
         "Only one candidate failed, others can still work. ice.connection.state failed is counted separately"),

    # Errors: WebSocket
    Rule("websocket_abnormal_close", "error", "websocket", ("ws_error",), ("close 1006",),
         "The client's socket closed without saying goodbye. An error even when the client reconnected"),
    Rule("websocket_timeout", "error", "websocket", ("ws_error",), ("i/o timeout",),
         "The server heard nothing from the client for too long"),
    Rule("websocket_retries_exhausted", "error", "websocket", ("ws.reconnect.exhausted",), (),
         "The client ran out of reconnect attempts"),
    Rule("websocket_retries_exhausted", "error", None, APP_REPORTS, ("max retries exceeded",),
         "The app's own report that it ran out of reconnect attempts"),

    # App reports named by their message. These come before websocket_init_failed, because "host not ready"
    # is reported as "WebSocket initialization failed: host not ready"
    Rule("host_not_ready", "error", None, APP_REPORTS, ("host not ready",),
         "The host had no active connection when the client joined"),
    Rule("host_not_ready", "error", None, APP_REPORTS, ("system info request timeout",),
         "The host did not answer the system info request"),
    Rule("session_ended", "activity", None, APP_REPORTS, ("· 400 ·", "session has ended"),
         "Agreed as not an error: so far it was only logged after the session had ended. just check counts earlier ones. "
         "With any other code it is an error"),
    Rule("handshake_timeout", "error", None, APP_REPORTS, ("handshake timeout",),
         "Connecting to or joining the server took too long"),
    Rule("join_rejected", "error", None, APP_REPORTS, ("join rejected",),
         "The server refused the client's join"),
    Rule("websocket_init_failed", "error", None, APP_REPORTS, ("websocket initialization failed",),
         "The client's WebSocket could not start"),

    # Errors: media
    Rule("media_decode_error", "error", "media", ("media.decode.error",), (),
         "The client could not decode the video, for example because of a different codec"),

    # Activity: reconnects and closes, whatever level they are logged with. A logged failure is counted separately
    Rule("socket_closed", "activity", "websocket", ("ws_error",), ("use of closed network connection",),
         "The server noticed that its own socket was already closed, during a reconnect or a normal close"),
    Rule("ws_disconnected", "activity", "websocket", ("ws.disconnect",), (),
         "The client's socket dropped. The reconnect is logged separately"),
    Rule("ws_retry", "activity", "websocket", ("ws.reconnect.attempt",), (),
         "One reconnect attempt. Running out of them is logged as ws.reconnect.exhausted"),
    Rule("ice_disconnected", "activity", "webrtc", ("ice.connection.state",), (),
         "Can recover. A logged failed state is counted separately", state="disconnected"),
    Rule("webrtc_disconnected", "activity", "webrtc", ("webrtc.connection.state",), (),
         "Can recover. A logged failed state is counted separately", state="disconnected"),
]

# An event that no rule knows is still an error when its name ends like this.
FAILURE_EVENT_ENDINGS = (".failure", ".error", ".exhausted", ".failed")

# The family by how the event name starts, and for app reports by how their message starts.
FAMILY_BY_EVENT_START = (("webrtc.", "webrtc"), ("ice.", "webrtc"), ("media.", "media"), ("ws", "websocket"))
FAMILY_BY_MESSAGE_START = (("websocket", "websocket"), ("webrtc", "webrtc"), ("ice", "webrtc"), ("media", "media"))

Meaning = namedtuple("Meaning", "kind family category")

IP_ADDRESS = re.compile(r"\d{1,3}(\.\d{1,3}){3}(:\d+)?")
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
LONG_NUMBER = re.compile(r"\d{5,}")
SPACES = re.compile(r"\s+")


def classify_event(event):
    """Return the Meaning of one event: from the first rule that matches, else from its state, name and level."""
    text = rule_text(event).lower()
    for rule in RULES:
        if (event["event"] in rule.events
                and rule.state in (None, event["state"])
                and all(fragment in text for fragment in rule.fragments)):
            return Meaning(rule.kind, rule.family or find_family(event), rule.category)
    if event["state"] == "failed" or event["event"].endswith(FAILURE_EVENT_ENDINGS) or event["level"] == "error":
        return Meaning("error", find_family(event), UNCATEGORIZED)
    if event["level"] == "warn":
        return Meaning("warning", find_family(event), UNCATEGORIZED)
    return Meaning("info", None, None)


def find_family(event):
    """Return the family an event's name points to. For an app report, the part its message starts with."""
    for start, family in FAMILY_BY_EVENT_START:
        if event["event"].startswith(start):
            return family
    if event["event"].startswith("pipeline."):
        message = mask_text(event["text"]).lower()
        for start, family in FAMILY_BY_MESSAGE_START:
            if message.startswith(start):
                return family
    return UNCATEGORIZED


def error_type_priority(event_name, category):
    """Return the position of an error in ERROR_TYPES. 0 has the highest priority."""
    for position, error_type in enumerate(ERROR_TYPES):
        if error_type.event == event_name and error_type.category in (None, category):
            return position
    return len(ERROR_TYPES) - 1


def build_error_signature(event):
    """Return the error as the dashboard shows it.

    An app report is only its code ("500"). Other errors are "code · message", or "event · state" when there is no message.
    """
    if event["event"] in APP_REPORTS and event["code"]:
        return str(event["code"])
    message = mask_text(event["text"])
    if message:
        return join_parts(event["code"], message)
    return join_parts(event["event"], event["state"], event["code"])


def rule_text(event):
    """Return "event · state · code · message", the text that the fragments of a rule are searched in."""
    return join_parts(event["event"], event["state"], event["code"], mask_text(event["text"]))


def join_parts(*parts):
    return " · ".join(str(part) for part in parts if part)


def mask_text(text):
    """Replace addresses, IDs and long numbers, so the same message always looks the same."""
    text = IP_ADDRESS.sub("<ip>", text or "")
    text = UUID.sub("<id>", text)
    text = LONG_NUMBER.sub("<n>", text)
    return SPACES.sub(" ", text).strip()
