# The rules that decide if an event is an error, a warning, activity or plain info.
# Used by classify.py. To change a rule: edit it here and in database/check.sql,
# and raise RULES_VERSION.

import re
from collections import namedtuple

# Raise this when results change; the next round reclassifies every session.
RULES_VERSION = 17

# Connections this short (seconds) are not stored or counted.
SHORT_CONNECTION_SECONDS = 2

# ICE is part of the WebRTC connection, so its errors are in the webrtc family.
FAMILIES = ("webrtc", "websocket", "media", "uncategorized")
UNCATEGORIZED = "uncategorized"

# Each connection with errors gets one error type: the first in this list it logged.
# This is a reporting priority, not the cause; every error is still kept.
# category None = any error with that event name.
ErrorType = namedtuple("ErrorType", "event category name")
ERROR_TYPES = (
    ErrorType("webrtc.connection.state", "webrtc_failed", "webrtc_state_failed"),
    ErrorType("ice.connection.state", "ice_failed", "ice_state_failed"),
    ErrorType("ws_error", None, "ws_error"),
    # Every other error.
    ErrorType(None, None, "other_error"),
)

# App failure reports; what went wrong is only in their text.
APP_REPORTS = ("pipeline.connect.failure", "pipeline.connection.dropped")

# A rule matches when the event name is in events, and state, code and every
# message fragment (lower case) match. None = any. family None = from the event name.
Rule = namedtuple(
    "Rule",
    "category kind events reason family state code fragments",
    defaults=(None, None, None, ()),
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
    # App reports, by message. Before websocket_init_failed, because the app writes
    # "WebSocket initialization failed: Host not ready".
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
    # Agreed: not an error, it only came after the session ended (just check watches
    # for earlier ones). Any other code is an error.
    Rule(
        category="session_ended",
        kind="activity",
        events=APP_REPORTS,
        code="400",
        fragments=("session has ended",),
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
    # Activity: reconnects and closes, whatever their level.
    Rule(
        category="websocket_already_closed",
        kind="activity",
        family="websocket",
        events=("ws_error",),
        fragments=("use of closed network connection",),
        reason="The server noticed that its own socket was already closed",
    ),
    Rule(
        category="websocket_disconnected",
        kind="activity",
        family="websocket",
        events=("ws.disconnect",),
        reason="The client's socket dropped. A reconnect is logged separately",
    ),
    Rule(
        category="websocket_retry",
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

# Unknown events ending like this still count as errors, so new failures show up.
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

EventClassification = namedtuple("EventClassification", "kind family category")

IP_ADDRESS = re.compile(r"\d{1,3}(\.\d{1,3}){3}(:\d+)?")
UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE,
)
LONG_NUMBER = re.compile(r"\d{5,}")
SPACES = re.compile(r"\s+")


# Classify one event: the first matching rule wins; if none, use its state, name and level.
def classify_event(event):
    message = (event["message"] or "").lower()
    for rule in RULES:
        if (
            event["event"] in rule.events
            and rule.state in (None, event["state"])
            and rule.code in (None, event["code"])
            and all(fragment in message for fragment in rule.fragments)
        ):
            return EventClassification(
                rule.kind, rule.family or find_family(event), rule.category
            )

    is_error = (
        event["state"] == "failed"
        or event["event"].endswith(FAILURE_EVENT_ENDINGS)
        or event["level"] == "error"
    )
    if is_error:
        return EventClassification("error", find_family(event), UNCATEGORIZED)
    if event["level"] == "warn":
        return EventClassification("warning", find_family(event), UNCATEGORIZED)
    return EventClassification("info", None, None)


# Return the event family, from its name or, for an app report, its message.
def find_family(event):
    for start, family in FAMILY_BY_EVENT_START:
        if event["event"].startswith(start):
            return family

    if event["event"].startswith("pipeline."):
        message = (event["message"] or "").strip().lower()
        for start, family in FAMILY_BY_MESSAGE_START:
            if message.startswith(start):
                return family

    return UNCATEGORIZED


# Return the position of an error in ERROR_TYPES. 0 has the highest priority.
def error_type_priority(event_name, category):
    for position, error_type in enumerate(ERROR_TYPES):
        same_event = error_type.event == event_name
        if same_event and error_type.category in (None, category):
            return position
    return len(ERROR_TYPES) - 1


# The label that groups the same errors on the dashboard, saved as signature: an app
# report's code ("500"), else "code · message", or "event · state" when there is no message.
def event_label(event):
    if event["event"] in APP_REPORTS and event["code"]:
        return str(event["code"])

    message = mask_text(event["message"])
    if message:
        return join_parts(event["code"], message)
    return join_parts(event["event"], event["state"], event["code"])


# Join the parts that are not empty with " · ".
def join_parts(*parts):
    return " · ".join(str(part) for part in parts if part)


# Replace addresses, IDs and long numbers, so the same message looks the same.
def mask_text(text):
    text = IP_ADDRESS.sub("<ip>", text or "")
    text = UUID.sub("<id>", text)
    text = LONG_NUMBER.sub("<n>", text)
    return SPACES.sub(" ", text).strip()


# host_sessions.end_reason, as stored in sessions.host_end_reason. "Manually by - <staff name>"
# is stored as manual (classify.end_reason_of): a name is never stored. Anything else: unknown.
END_REASONS = {
    "Device deleted": "device_deleted",
    "Not in use": "not_in_use",
    "Ended by user": "ended_by_user",
}
MANUAL_END = "Manually by - "
