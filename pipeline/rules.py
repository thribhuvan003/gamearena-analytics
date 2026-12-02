# rules.py: the one place that names things. Every warn/error event gets a category from RULES (first match wins);
# anything no rule matches is "uncategorized", so a new kind of problem shows up on its own instead of hiding in a bucket.
# To teach the pipeline a new signature: add one line to RULES. Nothing else changes.

import re

# The two app events that carry a failure cause in their text.
PIPELINE = ("pipeline.connect.failure", "pipeline.connection.dropped")

# (category, event names, text fragments that must all appear in the signature). Order matters: first match wins.
RULES = [
    # Not problems: noise the browser or server always logs.
    ("ice_candidate_noise",        ("ice.candidate.error",),         ()),
    ("socket_closed",              ("ws_error",),                    ("use of closed network connection",)),
    ("socket_closed_abruptly",     ("ws_error",),                    ("close 1006",)),

    # Network.
    ("network_timeout",            ("ws_error",),                    ("i/o timeout",)),
    ("network_reset",              ("ws_error",),                    ("connection reset",)),

    # Connection state changes reported by the client.
    ("ws_disconnected",            ("ws.disconnect",),               ()),
    ("ws_retry",                   ("ws.reconnect.attempt",),        ()),
    ("ws_retries_exhausted",       ("ws.reconnect.exhausted",),      ()),
    ("ice_disconnected",           ("ice.connection.state",),        ("disconnected",)),
    ("ice_failed",                 ("ice.connection.state",),        ("failed",)),
    ("webrtc_disconnected",        ("webrtc.connection.state",),     ("disconnected",)),
    ("webrtc_failed",              ("webrtc.connection.state",),     ("failed",)),
    ("decode_error",               ("media.decode.error",),          ()),

    # Why the app's pipeline failed or dropped (pipeline.connect.failure and pipeline.connection.dropped share causes).
    ("host_not_ready",             PIPELINE,                      ("host not ready",)),
    ("session_ended",              PIPELINE,                      ("session has ended",)),
    ("join_rejected",              PIPELINE,                      ("join rejected",)),
    ("handshake_timeout",          PIPELINE,                      ("handshake timeout",)),
    ("host_not_responding",        PIPELINE,                      ("system info request timeout",)),
    ("device_resolution_failed",   PIPELINE,                      ("device resolution failed",)),
    ("session_acquisition_failed", PIPELINE,                      ("session acquisition failed",)),
    ("ws_retries_exhausted",       PIPELINE,                      ("max retries exceeded",)),
    ("webrtc_failed",              PIPELINE,                      ("webrtc connection failed",)),
    ("websocket_error",            PIPELINE,                      ("websocket",)),
]

# Categories that are never a problem: left out of patterns and never used as a reason a connection ended.
NOT_PROBLEMS = {"ice_candidate_noise", "socket_closed", "socket_closed_abruptly"}

UNCATEGORIZED = "uncategorized"

# The four groups the dashboard shows, one per category (uncategorized stays its own group, so a new problem is never hidden).
GROUPS = {
    "webrtc": {"ice_candidate_noise", "ice_disconnected", "ice_failed", "webrtc_disconnected", "webrtc_failed"},
    "websocket_network": {"socket_closed", "socket_closed_abruptly", "network_timeout", "network_reset",
                          "ws_disconnected", "ws_retry", "ws_retries_exhausted"},
    "host_session": {"host_not_ready", "session_ended", "join_rejected", "handshake_timeout", "host_not_responding",
                     "device_resolution_failed", "session_acquisition_failed", "websocket_error"},
    "media": {"decode_error"},
}

# How a connection's end is read (seconds).
HOST_LEFT_WITHIN = 5          # host_disconnected or session_ended this close to the client's final disconnect = the host left
ERROR_BEFORE_END = 60         # a real client error this soon before the final disconnect = it dropped because of that error
WS_ERROR_AROUND_END = (1, 2)  # the server's ws_error from this long before to this long after the final disconnect says how the socket closed
REJOIN_WITHIN = 10            # a new client connection this soon after another one in the same session ended = a rejoin

_IP = re.compile(r"\d{1,3}(\.\d{1,3}){3}(:\d+)?")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_LONG_NUMBER = re.compile(r"\d{5,}")
_SPACES = re.compile(r"\s+")


def normalize(text):                                         # Lower-case text with addresses, IDs and long numbers replaced, so the same problem always reads the same
    text = (text or "").lower()
    text = _IP.sub("<ip>", text)
    text = _UUID.sub("<id>", text)
    text = _LONG_NUMBER.sub("<n>", text)
    return _SPACES.sub(" ", text).strip()


def signature(event):                                        # "event · state · code · text": what makes two events the same problem
    parts = [event["event"], event.get("state"), event.get("code"), normalize(event.get("text"))]
    return " · ".join(part for part in parts if part)


def category(event):                                         # The first rule that matches this event, else uncategorized
    name = event["event"]
    sig = signature(event)
    for rule_category, rule_events, fragments in RULES:
        if name not in rule_events:
            continue
        if all(fragment in sig for fragment in fragments):
            return rule_category
    return UNCATEGORIZED


def group(category_name):                                    # The dashboard group of a category: webrtc, websocket_network, host_session, media, or uncategorized
    for name, members in GROUPS.items():
        if category_name in members:
            return name
    return UNCATEGORIZED
