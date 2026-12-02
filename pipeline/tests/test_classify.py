# test_classify.py: checks rules.py and classify.py with no database. The timelines are copied from real connections in the
# 2026-11-03 telemetry backup (IDs shortened). Run with just test.

import unittest
from datetime import datetime, timedelta, timezone

from pipeline import classify, rules

START = datetime(2026, 10, 17, 7, 36, 0, tzinfo=timezone.utc)
SESSION = "session-1"
HOST = "host-conn"


def ev(seconds, event, connection="client-1", role="client", source="client", level="info", state=None, code=None, text=None):
    return {"id": f"{connection}-{event}-{seconds}", "session_id": SESSION, "connection_id": connection, "role": role,
            "source": source, "level": level, "event": event, "state": state, "code": code, "text": text,
            "at": START + timedelta(seconds=seconds)}


def system(seconds, event, connection="client-1", role="client", level="info", text=None):
    return ev(seconds, event, connection, role, "system", level, text=text)


def session_event(seconds, event):
    return ev(seconds, event, connection=None, role=None, source="system")


CLOSED = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:43008: use of closed network connection"
VANISHED = "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"
TIMEOUT = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:60562: i/o timeout"


def played(connection="client-1", at=0):                     # A client that connects and starts video, like most real ones
    return [system(at, "client_connected", connection),
            ev(at + 1, "ice.gathering.complete", connection),
            ev(at + 2, "media.first_decode", connection),
            ev(at + 2.1, "pipeline.connect.success", connection)]


def run(events):                                             # classify_session on events sorted by time; returns (client_events, {connection: outcome})
    client_events, outcomes = classify.classify_session(sorted(events, key=lambda e: e["at"]))
    return client_events, {o["connection_id"]: o for o in outcomes}


class Rules(unittest.TestCase):
    def test_every_signature_in_the_backup_has_a_category(self):    # all 43 warn/error signatures found in the 2026-11-03 backup
        known = [
            ("ice.candidate.error", None, "701", "STUN host lookup received error."),
            ("ice.candidate.error", None, "701", "STUN binding request timed out."),
            ("ice.candidate.error", None, "701", "TURN allocate request timed out."),
            ("ice.connection.state", "failed", None, None),
            ("ice.connection.state", "disconnected", None, None),
            ("webrtc.connection.state", "failed", None, None),
            ("webrtc.connection.state", "disconnected", None, None),
            ("media.decode.error", None, "415", "Decode error: host might be sending different codec stream"),
            ("ws.disconnect", None, None, None),
            ("ws.reconnect.attempt", None, None, None),
            ("ws.reconnect.exhausted", None, None, None),
            ("ws_error", None, None, CLOSED),
            ("ws_error", None, None, VANISHED),
            ("ws_error", None, None, TIMEOUT),
            ("ws_error", None, None, "host websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:1: read: connection reset by peer"),
            ("ws_error", None, None, "host websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"),
        ]
        for event in ("pipeline.connect.failure", "pipeline.connection.dropped"):
            for code, text in (("400", "Session has ended"), ("400", "WebSocket initialization failed: Session has ended"),
                               ("500", "Device resolution failed: Failed to fetch"),
                               ("500", "Device resolution failed: FetchEvent.respondWith received an error: no-response"),
                               ("500", "Session acquisition failed: Unknown session acquisition error"),
                               ("500", "System info stage failed: System info request timeout - host not responding"),
                               ("500", "WebRTC connection failed"),
                               ("500", "WebSocket connection lost and max retries exceeded"),
                               ("500", "WebSocket initialization failed: Connect handshake timeout"),
                               ("500", "WebSocket initialization failed: Join handshake timeout"),
                               ("500", "WebSocket initialization failed: Host not ready: no active connection after 30s"),
                               ("500", "WebSocket initialization failed: Join rejected: connection denied: failed to join"),
                               ("500", "WebSocket initialization failed: The object is in an invalid state."),
                               ("500", "WebSocket initialization failed: Unknown WebSocket error"),
                               ("500", "WebSocket initialization failed: WebSocket connection error"),
                               ("500", "WebSocket initialization failed: Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.")):
                known.append((event, None, code, text))
        for name, state, code, text in known:
            with self.subTest(event=name, text=text):
                category = rules.category({"event": name, "state": state, "code": code, "text": text})
                self.assertNotEqual(category, rules.UNCATEGORIZED)

    def test_causes_are_shared_by_both_pipeline_events(self):
        for name in ("pipeline.connect.failure", "pipeline.connection.dropped"):
            event = {"event": name, "code": "500", "text": "WebSocket initialization failed: Host not ready: no active connection after 30s"}
            self.assertEqual(rules.category(event), "host_not_ready")

    def test_unknown_problem_is_uncategorized(self):
        self.assertEqual(rules.category({"event": "media.freeze", "text": "video froze"}), rules.UNCATEGORIZED)
        self.assertEqual(rules.category({"event": "ws_error", "text": "client websocket read failed: something new"}), rules.UNCATEGORIZED)
        self.assertEqual(rules.category({"event": "pipeline.connect.failure", "code": "500", "text": "Brand new failure"}), rules.UNCATEGORIZED)

    def test_signature_hides_addresses_and_ids(self):
        a = rules.signature({"event": "ws_error", "text": CLOSED})
        b = rules.signature({"event": "ws_error", "text": CLOSED.replace("10.1.4.5:43008", "10.9.9.9:51111")})
        self.assertEqual(a, b)
        self.assertNotIn("10.1", a)
        self.assertEqual(rules.normalize("join 2d7e1c1a-0b6f-4c5e-9d1e-3f2a1b0c9d8e failed"), "join <id> failed")


class Outcomes(unittest.TestCase):
    def test_host_left_is_not_a_client_failure(self):        # 9a9120bb: played 59 min, host left, the client's peer failed afterwards
        events = [session_event(-6, "session_started"), system(-6, "host_connected", HOST, "host")] + played() + [
            system(3565, "ws_error", HOST, "host", "warn", "host websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"),
            system(3565, "client_disconnected"),
            system(3565.05, "ws_error", level="warn", text=CLOSED),
            ev(3565.15, "ws.disconnect", level="warn"),
            ev(3565.2, "ws.reconnect.attempt", level="warn"),
            system(3565.3, "host_disconnected", HOST, "host"),
            ev(3571, "webrtc.connection.state", level="warn", state="disconnected"),
            session_event(3576, "session_ended"),
            ev(3581, "webrtc.connection.state", level="error", state="failed"),
        ]
        client_events, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["end_reason"], outcome["cause"], outcome["pattern"]), ("host_left", None, ""))
        self.assertIsNotNone(outcome["video_at"])
        failed = [e for e in client_events if e["category"] == "webrtc_failed"]
        self.assertEqual([e["period"] for e in failed], ["after_end"])
        self.assertNotIn(HOST, {e["connection_id"] for e in client_events})      # host connections are not client-level

    def test_error_then_drop(self):                          # 32d019f0: server closed the socket, client reconnected, WebRTC failed, then the final disconnect
        events = played() + [
            system(20, "client_disconnected"),
            system(20.05, "ws_error", level="warn", text=CLOSED),
            ev(20.1, "ws.reconnect.attempt", level="warn"),
            ev(20.1, "ws.disconnect", level="warn"),
            ev(27.3, "ice.connection.state", level="warn", state="disconnected"),
            ev(27.3, "webrtc.connection.state", level="warn", state="disconnected"),
            ev(35.6, "ws.reconnect.success"),
            system(35.7, "client_reconnected"),
            ev(37.3, "webrtc.connection.state", level="error", state="failed"),
            system(37.4, "client_disconnected"),
            ev(40.2, "ws.connect"),
        ]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["end_reason"], outcome["cause"]), ("error", "webrtc_failed"))
        self.assertEqual(outcome["pattern"], "ws_retry > ws_disconnected > ice_disconnected > webrtc_disconnected > webrtc_failed")
        self.assertEqual(outcome["ended_at"], START + timedelta(seconds=37.4))

    def test_how_the_socket_closed(self):
        cases = [(TIMEOUT, "network_lost"), (VANISHED, "client_vanished"), (CLOSED, "server_closed"), (None, "client_closed")]
        for text, expected in cases:
            with self.subTest(expected=expected):
                events = played() + [system(600, "client_disconnected")]
                if text:
                    events.append(system(600.03, "ws_error", level="warn", text=text))
                _, outcomes = run(events)
                self.assertEqual(outcomes["client-1"]["end_reason"], expected)

    def test_old_error_does_not_explain_a_later_end(self):   # an error long before the end is in the pattern, not the end reason
        events = played() + [ev(30, "ice.connection.state", level="error", state="failed"), system(900, "client_disconnected")]
        _, outcomes = run(events)
        self.assertEqual((outcomes["client-1"]["end_reason"], outcomes["client-1"]["pattern"]), ("client_closed", "ice_failed"))

    def test_no_video_and_silent(self):                      # connected, gathered ICE, nothing else, left after 31 s
        events = [system(0, "client_connected"), ev(1, "ice.gathering.complete"), system(31, "client_disconnected")]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertIsNone(outcome["video_at"])
        self.assertEqual((outcome["end_reason"], outcome["pattern"]), ("client_closed", ""))

    def test_ice_candidate_errors_are_noise(self):           # 1a2db66a: two STUN lookup errors, then video
        events = [system(0, "client_connected"),
                  ev(5, "ice.candidate.error", level="error", code="701", text="STUN host lookup received error."),
                  ev(5.1, "ice.candidate.error", level="error", code="701", text="STUN host lookup received error.")] + played(at=6)[1:] + [
                  system(60, "client_disconnected")]
        client_events, outcomes = run(events)
        self.assertEqual((outcomes["client-1"]["end_reason"], outcomes["client-1"]["pattern"]), ("client_closed", ""))
        self.assertEqual({(e["category"], e["period"]) for e in client_events}, {("ice_candidate_noise", "before_video")})

    def test_no_end_recorded(self):
        _, outcomes = run(played())
        self.assertEqual(outcomes["client-1"]["end_reason"], "no_end_recorded")

    def test_rejoin(self):                                   # 1d9aca7d ended, f9ce8346 joined 4 s later in the same session
        events = played("old") + [system(100, "client_disconnected", "old"), ev(104, "ws.connect", "old")] + [
            system(104.1, "client_connected", "new"), ev(105, "ice.gathering.complete", "new"), system(140, "client_disconnected", "new")]
        _, outcomes = run(events)
        self.assertEqual(outcomes["new"]["rejoin_of"], "old")
        self.assertIsNone(outcomes["old"]["rejoin_of"])

    def test_client_error_without_a_connection(self):        # pre-connect failures are sent before the client has a connection ID
        failure = ev(0, "pipeline.connect.failure", connection=None, role="client", level="error", code="500",
                     text="WebSocket initialization failed: Host not ready: no active connection after 30s")
        host_failure = dict(failure, id="host-failure", source="host")
        client_events, outcomes = run([failure, host_failure])
        self.assertEqual(outcomes, {})
        self.assertEqual([(e["category"], e["period"]) for e in client_events], [("host_not_ready", "no_connection")])

    def test_new_kind_of_problem_is_kept_and_uncategorized(self):
        events = played() + [ev(40, "media.freeze", level="error", text="video froze"), system(41, "client_disconnected")]
        client_events, outcomes = run(events)
        self.assertEqual((outcomes["client-1"]["end_reason"], outcomes["client-1"]["cause"]), ("error", "uncategorized"))
        self.assertEqual(outcomes["client-1"]["pattern"], "uncategorized")
        self.assertEqual([e["category"] for e in client_events], ["uncategorized"])

    def test_info_events_are_not_stored(self):
        client_events, _ = run(played() + [system(50, "client_disconnected")])
        self.assertEqual(client_events, [])


class PathwayFacts(unittest.TestCase):                       # the fields the dashboard tree is built from: reached, last stage, the message behind a problem ending, its group
    def staged(self, seconds, event, stage, **kw):           # a client event with a payload stage
        e = ev(seconds, event, **kw)
        e["stage"] = stage
        return e

    def test_how_far_it_got(self):
        cases = [([system(0, "client_connected"), system(1, "client_disconnected")], "server"),
                 ([system(0, "client_connected"), ev(1, "ws.connect"), system(2, "client_disconnected")], "client"),
                 ([system(0, "client_connected"), ev(1, "ice.gathering.complete"), system(30, "client_disconnected")], "ice"),
                 (played() + [system(60, "client_disconnected")], "video")]
        for events, expected in cases:
            with self.subTest(expected=expected):
                _, outcomes = run(events)
                self.assertEqual(outcomes["client-1"]["reached"], expected)

    def test_last_stage_before_the_end(self):                # the real no-video shape: ICE gathered in Scream, nothing decoded, closed
        events = [system(0, "client_connected"), self.staged(1, "ice.gathering.complete", "Scream"), system(30, "client_disconnected"),
                  self.staged(35, "ws.connect", "Session")]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["reached"], outcome["end_reason"], outcome["last_stage"]), ("ice", "client_closed", "Scream"))

    def test_the_message_behind_a_problem_ending(self):      # the signature that decided it, with addresses normalized
        events = played() + [system(600, "client_disconnected"), system(600.03, "ws_error", level="warn", text=VANISHED)]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["end_reason"], outcome["end_detail"], outcome["cause_group"]),
                         ("client_vanished", "ws_error · client websocket read failed: websocket: close 1006 (abnormal closure): unexpected eof", None))

    def test_an_error_ending_has_its_group(self):            # ICE failed is under WebRTC; a normal end has no message or group
        events = played() + [ev(40, "ice.connection.state", level="error", state="failed"), system(41, "client_disconnected")]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["cause"], outcome["cause_group"], outcome["end_detail"]), ("ice_failed", "webrtc", "ice.connection.state · failed"))
        _, outcomes = run(played() + [system(50, "client_disconnected")])
        self.assertEqual((outcomes["client-1"]["end_detail"], outcomes["client-1"]["cause_group"]), (None, None))

    def test_every_category_has_a_group(self):               # no rule category falls outside the four groups
        self.assertEqual([c for c, _, _ in rules.RULES if rules.group(c) == rules.UNCATEGORIZED], [])


if __name__ == "__main__":
    unittest.main()
