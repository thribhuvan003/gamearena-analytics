"""Define how telemetry events are classified and grouped.

Each event is an error, a warning, normal activity or plain information.
To teach the pipeline a new event, add a Rule to RULES and raise RULES_VERSION.
"""

import re
from collections import namedtuple

# Raise this after any change of results in this file, classify.py or useragent.py.
# The next run then classifies every session again.
RULES_VERSION = 13

# A connection that ended this soon after it connected is not stored or counted.
SHORT_CONNECTION_SECONDS = 2

# A connection that started this soon after another one in its session ended
# may be the same player coming back.
REJOIN_WITHIN_SECONDS = 10

# ICE is part of the WebRTC connection, so its errors are in the webrtc family.
FAMILIES = ("webrtc", "websocket", "media", "uncategorized")
UNCATEGORIZED = "uncategorized"

# Every connection with errors gets exactly one error type, so the types add up to
# all connections with errors. It is the first type in this list that the connection
# logged. This is a reporting priority, not a proven cause, and every error is kept.
#
# An error has a type when its event name and its category match.
# Category None = any error with that name.
ErrorType = namedtuple("ErrorType", "event category name")
ERROR_TYPES = (
    ErrorType(
        "webrtc.connection.state",
        "webrtc_failed",
        "webrtc.connection.state · failed",
    ),
    ErrorType(
        "ice.connection.state",
        "ice_failed",
        "ice.connection.state · failed",
    ),
    ErrorType("ws_error", None, "ws_error"),
    # Every other error.
    ErrorType(None, None, "other errors"),
)

# Events in which the app reports a failure. What went wrong is only in their text.
APP_REPORTS = ("pipeline.connect.failure", "pipeline.connection.dropped")

# A rule matches an event when all of this is true:
#   events     the event's name is one of these
#   state      the event's state field is this one (None = any state)
#   fragments  the event's text (see rule_text) contains every one of these
# family None = take the family from the event itself (see find_family).
Rule = namedtuple(
    "Rule",
    "category kind events reason family state fragments",
    defaults=(None, None, ()),
)

# Rules are tried in order and the first match wins.
RULES = [
    # Errors: WebRTC, including ICE.
    Rule(
        category="webrtc_failed",
        kind="error",
        family="webrtc",
        events=("webrtc.connection.state",),
        state="failed",
        reason="The WebRTC connection failed",
    ),
    Rule(
        category="webrtc_failed",
        kind="error",
        events=APP_REPORTS,
        fragments=("webrtc connection failed",),
        reason="The app's own report of a failed WebRTC connection",
    ),
    Rule(
        category="ice_failed",
        kind="error",
        family="webrtc",
        events=("ice.connection.state",),
        state="failed",
        reason="The ICE connection failed",
    ),
    # Warning: one failed ICE candidate does not mean that the connection failed.
    Rule(
        category="ice_candidate_error",
        kind="warning",
        family="webrtc",
        events=("ice.candidate.error",),
        reason="Other candidates can still work. A failed ICE connection is its own error",
    ),
    # Errors: WebSocket.
    Rule(
        category="websocket_abnormal_close",
        kind="error",
        family="websocket",
        events=("ws_error",),
        fragments=("close 1006",),
        reason="The socket closed without a goodbye. An error even after a reconnect",
    ),
    Rule(
        category="websocket_timeout",
        kind="error",
        family="websocket",
        events=("ws_error",),
        fragments=("i/o timeout",),
        reason="The server heard nothing from the client for too long",
    ),
    Rule(
        category="websocket_retries_exhausted",
        kind="error",
        family="websocket",
        events=("ws.reconnect.exhausted",),
        reason="The client ran out of reconnect attempts",
    ),
    Rule(
        category="websocket_retries_exhausted",
        kind="error",
        events=APP_REPORTS,
        fragments=("max retries exceeded",),
        reason="The app's own report that it ran out of reconnect attempts",
    ),
    # App reports, named by their message. These come before websocket_init_failed,
    # because the app writes "WebSocket initialization failed: Host not ready".
    Rule(
        category="host_not_ready",
        kind="error",
        events=APP_REPORTS,
        fragments=("host not ready",),
        reason="The host had no active connection when the client joined",
    ),
    Rule(
        category="host_not_ready",
        kind="error",
        events=APP_REPORTS,
        fragments=("system info request timeout",),
        reason="The host did not answer the system info request",
    ),
    # Agreed as not an error, because so far it was only logged after the session had
    # ended. just check counts any that come earlier. Another code is an error.
    Rule(
        category="session_ended",
        kind="activity",
        events=APP_REPORTS,
        fragments=("· 400 ·", "session has ended"),
        reason="The client tried to use a session that had already ended",
    ),
    Rule(
        category="handshake_timeout",
        kind="error",
        events=APP_REPORTS,
        fragments=("handshake timeout",),
        reason="Connecting to or joining the server took too long",
    ),
    Rule(
        category="join_rejected",
        kind="error",
        events=APP_REPORTS,
        fragments=("join rejected",),
        reason="The server refused the client's join",
    ),
    Rule(
        category="websocket_init_failed",
        kind="error",
        events=APP_REPORTS,
        fragments=("websocket initialization failed",),
        reason="The client's WebSocket could not start",
    ),
    # Errors: media.
    Rule(
        category="media_decode_error",
        kind="error",
        family="media",
        events=("media.decode.error",),
        reason="The client could not decode the video",
    ),
    # Activity: reconnects and closes, whatever level they are logged with.
    # A logged failure is counted separately.
    Rule(
        category="socket_closed",
        kind="activity",
        family="websocket",
        events=("ws_error",),
        fragments=("use of closed network connection",),
        reason="The server noticed that its own socket was already closed",
    ),
    Rule(
        category="ws_disconnected",
        kind="activity",
        family="websocket",
        events=("ws.disconnect",),
        reason="The client's socket dropped. A reconnect is logged separately",
    ),
    Rule(
        category="ws_retry",
        kind="activity",
        family="websocket",
        events=("ws.reconnect.attempt",),
        reason="One reconnect attempt. Running out of them is its own error",
    ),
    Rule(
        category="ice_disconnected",
        kind="activity",
        family="webrtc",
        events=("ice.connection.state",),
        state="disconnected",
        reason="Can recover. A logged failed state is its own error",
    ),
    Rule(
        category="webrtc_disconnected",
        kind="activity",
        family="webrtc",
        events=("webrtc.connection.state",),
        state="disconnected",
        reason="Can recover. A logged failed state is its own error",
    ),
]

# An event that no rule knows is still an error when its name ends like this,
# so a new kind of failure stays visible.
FAILURE_EVENT_ENDINGS = (".failure", ".error", ".exhausted", ".failed")

# The family by how the event name starts.
FAMILY_BY_EVENT_START = (
    ("webrtc.", "webrtc"),
    ("ice.", "webrtc"),
    ("media.", "media"),
    ("ws", "websocket"),
)

# For app reports, the family by how the message starts.
FAMILY_BY_MESSAGE_START = (
    ("websocket", "websocket"),
    ("webrtc", "webrtc"),
    ("ice", "webrtc"),
    ("media", "media"),
)

Meaning = namedtuple("Meaning", "kind family category")

IP_ADDRESS = re.compile(r"\d{1,3}(\.\d{1,3}){3}(:\d+)?")
UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE,
)
LONG_NUMBER = re.compile(r"\d{5,}")
SPACES = re.compile(r"\s+")


def classify_event(event):
    """Return the Meaning of an event.

    It comes from the first rule that matches, else from its state, name and level.
    """
    text = rule_text(event).lower()
    for rule in RULES:
        if (
            event["event"] in rule.events
            and rule.state in (None, event["state"])
            and all(fragment in text for fragment in rule.fragments)
        ):
            return Meaning(rule.kind, rule.family or find_family(event), rule.category)

    looks_failed = (
        event["state"] == "failed"
        or event["event"].endswith(FAILURE_EVENT_ENDINGS)
        or event["level"] == "error"
    )
    if looks_failed:
        return Meaning("error", find_family(event), UNCATEGORIZED)
    if event["level"] == "warn":
        return Meaning("warning", find_family(event), UNCATEGORIZED)
    return Meaning("info", None, None)


def find_family(event):
    """Return the event family, from its name or, for an app report, its message."""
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
        same_event = error_type.event == event_name
        if same_event and error_type.category in (None, category):
            return position
    return len(ERROR_TYPES) - 1


def build_error_signature(event):
    """Return the label that groups the same errors on the dashboard.

    An app report is only its code ("500"). Other errors are "code · message",
    or "event · state" when there is no message.
    """
    if event["event"] in APP_REPORTS and event["code"]:
        return str(event["code"])

    message = mask_text(event["text"])
    if message:
        return join_parts(event["code"], message)
    return join_parts(event["event"], event["state"], event["code"])


def rule_text(event):
    """Return "event · state · code · message", where rules look for fragments."""
    message = mask_text(event["text"])
    return join_parts(event["event"], event["state"], event["code"], message)


def join_parts(*parts):
    """Join the parts that are not empty with " · "."""
    return " · ".join(str(part) for part in parts if part)


def mask_text(text):
    """Replace addresses, IDs and long numbers, so the same message looks the same."""
    text = IP_ADDRESS.sub("<ip>", text or "")
    text = UUID.sub("<id>", text)
    text = LONG_NUMBER.sub("<n>", text)
    return SPACES.sub(" ", text).strip()
