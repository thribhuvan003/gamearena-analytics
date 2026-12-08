# test_classify.py: checks rules.py and classify.py with no database. Event shapes are copied from the real telemetry
# (IDs shortened). Run with just test.

import unittest
from datetime import datetime, timedelta, timezone

from pipeline import classify, rules

START = datetime(2026, 10, 17, 7, 36, 0, tzinfo=timezone.utc)
SESSION = "session-1"


def ev(seconds, event, connection="client-1", role="client", source="client", level="info", state=None, code=None, text=None):   # One telemetry event, shaped like read.py returns it
    return {"id": f"{connection}-{event}-{seconds}", "session_id": SESSION, "connection_id": connection, "role": role,
            "source": source, "level": level, "event": event, "state": state, "code": code, "text": text,
            "at": START + timedelta(seconds=seconds)}


def system(seconds, event, connection="client-1", level="info", text=None):   # An event the server recorded about a client connection
    return ev(seconds, event, connection, "client", "system", level, text=text)


CLOSED = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:43008: use of closed network connection"
VANISHED = "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"
TIMEOUT = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:60562: i/o timeout"
STUN = "STUN host lookup received error."


def played(connection="client-1", at=0):                     # A client that connects, gathers ICE and decodes video, like most real ones
    return [system(at, "client_connected", connection),
            ev(at + 1, "ice.gathering.complete", connection),
            ev(at + 2, "media.first_decode", connection),
            ev(at + 2.1, "pipeline.connect.success", connection)]


def run(events):                                             # classify_session on events sorted by time; returns (client_events, {connection: outcome})
    client_events, outcomes = classify.classify_session(sorted(events, key=lambda e: e["at"]))
    return client_events, {o["connection_id"]: o for o in outcomes}


def outcome_of(events):                                      # The one outcome of client-1
    return run(events)[1]["client-1"]["outcome"]


class FiveOutcomes(unittest.TestCase):
    def test_clean_needs_connected_decoded_disconnected_and_no_errors(self):
        self.assertEqual(outcome_of(played() + [system(600, "client_disconnected")]), "completed_without_errors")

    def test_any_error_with_video(self):
        events = played() + [ev(300, "webrtc.connection.state", level="error", state="failed"), system(301, "client_disconnected")]
        self.assertEqual(outcome_of(events), "video_with_errors")

    def test_video_without_disconnect_is_incomplete(self):
        self.assertEqual(outcome_of(played()), "video_incomplete_without_errors")

    def test_estimated_start_does_not_prove_connected(self):  # no client_connected: started_at falls back to the first event, but the lifecycle is not complete
        events = played()[1:] + [system(600, "client_disconnected")]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual((outcome["connected_at"], outcome["started_at"]), (None, START + timedelta(seconds=1)))
        self.assertEqual(outcome["outcome"], "video_incomplete_without_errors")

    def test_no_video_with_and_without_errors(self):
        start = [system(0, "client_connected"), ev(1, "ice.gathering.complete")]
        self.assertEqual(outcome_of(start + [ev(20, "ice.connection.state", level="error", state="failed"), system(21, "client_disconnected")]),
                         "no_video_with_errors")
        self.assertEqual(outcome_of(start + [system(30, "client_disconnected")]), "no_video_without_errors")


class WhatCountsAsAnError(unittest.TestCase):
    def test_failed_state_is_an_error_even_at_warn(self):
        rows, outcomes = run(played() + [ev(50, "webrtc.connection.state", level="warn", state="failed"), system(60, "client_disconnected")])
        self.assertEqual((rows[0]["kind"], rows[0]["event_family"], rows[0]["category"]), ("error", "webrtc", "webrtc_failed"))
        self.assertTrue(outcomes["client-1"]["has_errors"])

    def test_unknown_error_is_still_an_error(self):            # no rule names it: uncategorized, family from its name, and the connection is not clean
        rows, outcomes = run(played() + [ev(40, "media.freeze", level="error", text="video froze"), system(41, "client_disconnected")])
        self.assertEqual((rows[0]["kind"], rows[0]["event_family"], rows[0]["category"]), ("error", "media", "uncategorized"))
        self.assertEqual((outcomes["client-1"]["outcome"], outcomes["client-1"]["pattern"]), ("video_with_errors", "media_error"))

    def test_unknown_info_event_is_not_an_error(self):
        rows, outcomes = run(played() + [ev(40, "media.stats", text="bitrate 3 mbps"), system(41, "client_disconnected")])
        self.assertEqual((rows, outcomes["client-1"]["outcome"]), ([], "completed_without_errors"))

    def test_ice_candidate_701_is_a_warning(self):              # KC: logged at level error, but one candidate failing is a warning; ice.connection.state failed is the error
        rows, outcomes = run(played() + [ev(1.5, "ice.candidate.error", level="error", code="701", text=STUN), system(60, "client_disconnected")])
        self.assertEqual((rows[0]["kind"], rows[0]["event_family"]), ("warning", "webrtc"))
        self.assertEqual(outcomes["client-1"]["outcome"], "completed_without_errors")

    def test_400_session_has_ended_is_not_an_error(self):       # always logged after the host ended the session and the client disconnected
        events = played() + [system(60, "client_disconnected"),
                             ev(61, "pipeline.connection.dropped", level="error", code="400", text="Session has ended")]
        rows, outcomes = run(events)
        self.assertEqual(rows[0]["kind"], "activity")
        self.assertEqual(outcomes["client-1"]["outcome"], "completed_without_errors")

    def test_reconnects_and_closed_socket_are_activity(self):
        events = played() + [ev(100, "ws.disconnect", level="warn"), ev(100.1, "ws.reconnect.attempt", level="warn"),
                             system(100.2, "ws_error", level="warn", text=CLOSED), system(103, "client_reconnected"),
                             ev(110, "ice.connection.state", level="warn", state="disconnected"), system(600, "client_disconnected")]
        rows, outcomes = run(events)
        self.assertEqual({row["kind"] for row in rows}, {"activity"})
        self.assertEqual((outcomes["client-1"]["outcome"], outcomes["client-1"]["reconnects"]), ("completed_without_errors", 1))

    def test_abnormal_close_is_an_error_even_when_recovered(self):
        events = played() + [system(100, "ws_error", level="warn", text=VANISHED), system(103, "client_reconnected"),
                             system(600, "client_disconnected"), system(600.1, "ws_error", level="warn", text=TIMEOUT)]
        rows, outcomes = run(events)
        self.assertEqual([row["category"] for row in rows], ["websocket_abnormal_close", "websocket_timeout"])
        self.assertEqual(rows[0]["signature"], "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF")
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    def test_error_after_disconnect_still_counts(self):
        events = played() + [system(600, "client_disconnected"), ev(600.5, "webrtc.connection.state", level="error", state="failed")]
        _, outcomes = run(events)
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    def test_every_error_gets_its_name(self):                 # host not ready arrives as a WebSocket start failure, but it is the host
        events = played() + [ev(30, "pipeline.connection.dropped", level="error", code="500", text="websocket initialization failed: host not ready: no active connection after 30s"),
                             ev(31, "pipeline.connection.dropped", level="error", code="500", text="websocket initialization failed: unknown websocket error"),
                             ev(32, "ws.reconnect.exhausted", level="error"), ev(33, "media.decode.error", level="error", code="415"),
                             system(60, "client_disconnected")]
        rows, _ = run(events)
        self.assertEqual([row["category"] for row in rows], ["host_not_ready", "websocket_init_failed", "websocket_retries_exhausted", "media_decode_error"])

    def test_connect_and_disconnect_within_two_seconds_is_dropped(self):
        failure = ev(1, "webrtc.connection.state", level="error", state="failed")
        rows, outcomes = run([system(0, "client_connected"), failure, system(2, "client_disconnected")])
        self.assertEqual((rows, outcomes), ([], {}))

    def test_a_connection_just_over_two_seconds_is_kept(self):
        _, outcomes = run([system(0, "client_connected"), system(2.5, "client_disconnected")])
        self.assertEqual(outcomes["client-1"]["outcome"], "no_video_without_errors")

    def test_app_reports_are_grouped_by_their_code(self):
        text = "WebSocket initialization failed: Unknown WebSocket error"
        events = played() + [ev(30, "pipeline.connect.failure", level="error", code="500", text=text),
                             ev(31, "pipeline.connection.dropped", level="error", code="500", text=text),
                             ev(32, "webrtc.connection.state", level="error", state="failed"), system(60, "client_disconnected")]
        rows, _ = run(events)
        self.assertEqual([row["signature"] for row in rows], ["500", "500", "webrtc.connection.state · failed"])

    def test_error_keeps_the_client_stage(self):
        failure = ev(50, "webrtc.connection.state", level="error", state="failed")
        failure["stage"] = "Video"
        rows, _ = run(played() + [failure, system(60, "client_disconnected")])
        self.assertEqual(rows[0]["stage"], "Video")

    def test_ice_is_in_the_webrtc_family_and_patterns_keep_order(self):
        events = [system(0, "client_connected"), ev(1, "ice.connection.state", level="error", state="failed"), ev(2, "media.first_decode"),
                  ev(50, "webrtc.connection.state", level="error", state="failed"), system(60, "client_disconnected")]
        rows, outcomes = run(events)
        self.assertEqual([row["event_family"] for row in rows], ["webrtc", "webrtc"])
        self.assertEqual((outcomes["client-1"]["pattern"], outcomes["client-1"]["error_count"]), ("ice_failed > webrtc_failed", 2))

    def test_host_side_error_on_a_client_connection_counts(self):
        events = played() + [ev(30, "pipeline.connection.dropped", source="host", level="error", code="500", text="webrtc connection failed"),
                             system(31, "client_disconnected")]
        rows, outcomes = run(events)
        self.assertEqual((rows[0]["source"], rows[0]["event_family"]), ("host", "webrtc"))
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    def test_error_with_no_connection_is_not_stored(self):    # connection level only: it belongs to no connection
        failure = ev(5, "pipeline.connect.failure", connection=None, role=None, level="error", code="500",
                     text="websocket initialization failed: join rejected: connection denied")
        rows, outcomes = run(played() + [failure, system(60, "client_disconnected")])
        self.assertEqual((rows, outcomes["client-1"]["outcome"]), ([], "completed_without_errors"))

    def test_app_report_of_webrtc_failure_is_webrtc_failed(self):
        events = played() + [ev(30, "pipeline.connection.dropped", level="error", code="500", text="webrtc connection failed"), system(31, "client_disconnected")]
        rows, _ = run(events)
        self.assertEqual((rows[0]["event_family"], rows[0]["category"]), ("webrtc", "webrtc_failed"))

    def test_info_is_not_stored(self):
        rows, _ = run(played() + [system(50, "client_disconnected")])
        self.assertEqual(rows, [])


class Patterns(unittest.TestCase):
    def test_possible_rejoin_is_a_timing_guess(self):
        events = played("first") + [system(30, "client_disconnected", "first")] + played("second", at=33)
        _, outcomes = run(events)
        self.assertEqual((outcomes["second"]["possible_rejoin_of"], outcomes["first"]["possible_rejoin_of"]), ("first", None))


class Rules(unittest.TestCase):
    def test_every_rule_has_a_kind_family_and_reason(self):
        for rule in rules.RULES:
            with self.subTest(rule=rule.category):
                self.assertIn(rule.kind, ("error", "warning", "activity"))
                self.assertTrue(rule.family in rules.FAMILIES or (rule.family is None and rule.events == rules.PIPELINE))   # None: the family its message names
                self.assertTrue(rule.reason)

    def test_pipeline_failures_get_a_family_from_their_text(self):
        cases = [("WebSocket initialization failed: Host not ready: no active connection after 30s", "websocket"),
                 ("WebSocket initialization failed: Connect handshake timeout", "websocket"),
                 ("WebSocket connection lost and max retries exceeded", "websocket"),
                 ("WebRTC connection failed", "webrtc"), ("Session has ended", "uncategorized"),
                 ("System info stage failed: System info request timeout - host not responding", "uncategorized"),
                 ("device resolution failed: failed to fetch", "uncategorized")]
        for text, family in cases:
            with self.subTest(text=text):
                self.assertEqual(rules.meaning(ev(1, "pipeline.connect.failure", level="error", code="500", text=text)).family, family)

    def test_every_outcome_name_is_known(self):
        self.assertEqual(len(set(classify.OUTCOMES)), 5)


if __name__ == "__main__":
    unittest.main()
