# test_rules.py (just test): checks pipeline/rules.py on small made-up events; no database needed.

import unittest
import uuid
from datetime import datetime, timedelta, timezone

from pipeline import rules

T0 = datetime(2026, 10, 1, tzinfo=timezone.utc)


def event(us, event=None, level="info", source="client", category=None, code=None, reason=None, state=None, error_text=None, error_code=None, eid=None,
          event_type=None, message=None, stage=None):   # One raw event dict as read.py returns it. Called by every test
    return {"id": eid or uuid.uuid4(), "session_id": None, "connection_id": None, "source": source, "level": level,
            "recorded_at": T0 + timedelta(microseconds=us), "event_type": event_type or ("custom" if event else "client_connected"),
            "payload_event": event, "payload_category": category, "error_code": error_code, "code_value": code,
            "error_text": error_text, "reason": reason, "state": state, "message": message, "stage": stage}


def server(us, event_type, level="info", message=None):     # One server-sent event (source system, no payload), e.g. client_disconnected or ws_error. Called by the flow tests
    return event(us, None, level, source="system", event_type=event_type, message=message)


class CategoryTest(unittest.TestCase):
    def test_reason_beats_event_name(self):                  # pipeline.connect.failure whose reason names WebRTC goes under WebRTC
        self.assertEqual(rules.category("pipeline", "WebRTC connection failed"), "WebRTC")

    def test_ice_stun_turn_are_webrtc(self):                 # ICE belongs under WebRTC, never its own category
        self.assertEqual(rules.category("ice", "STUN host lookup received error."), "WebRTC")
        self.assertEqual(rules.category(None, "TURN allocate request timed out."), "WebRTC")

    def test_websocket_media_other(self):                    # the other three categories
        self.assertEqual(rules.category("pipeline", "WebSocket initialization failed: Connect handshake timeout"), "WebSocket")
        self.assertEqual(rules.category("ws", None), "WebSocket")
        self.assertEqual(rules.category("media", "Decode error: host might be sending different codec stream"), "Media / decoding")
        self.assertEqual(rules.category("pipeline", "Session has ended"), "Other application errors")

    def test_words_not_substrings(self):                     # "return" must not match TURN, "price" must not match ICE
        self.assertEqual(rules.category("pipeline", "return price"), "Other application errors")


class FieldTest(unittest.TestCase):
    def test_fallbacks_and_blanks(self):                     # errorCode before code, errorText before reason before state; None stays None (never invented)
        self.assertEqual(rules.error_code("701", None), "701")
        self.assertEqual(rules.error_code(None, "500"), "500")
        self.assertIsNone(rules.error_code(None, None))
        self.assertEqual(rules.error_text(None, None, "failed"), "failed")
        self.assertIsNone(rules.error_text(None, None, None))
        self.assertEqual(rules.event_name(None, "ws_error"), "ws_error")


class ConnectionTest(unittest.TestCase):
    def test_success_anywhere_means_connected(self):         # errors before and after success are kept; connected comes only from pipeline.connect.success
        row, errors = rules.summarize_connection([
            event(1, "ice.candidate.error", "error", category="ice", error_code="701", error_text="STUN host lookup received error."),
            event(2, rules.SUCCESS),
            event(3, "pipeline.connection.dropped", "error", category="pipeline", code="400", reason="Session has ended"),
        ])
        self.assertTrue(row["connected"])
        self.assertTrue(row["has_error"])
        self.assertEqual(len(errors), 2)

    def test_no_error_is_not_connected(self):                # absence of errors never means connected
        row, errors = rules.summarize_connection([event(1, "ice.gathering.complete", category="ice")])
        self.assertFalse(row["connected"])
        self.assertEqual(errors, [])

    def test_repeats_counted_once(self):                     # the same error twice is one signature with events = 2
        _, errors = rules.summarize_connection([
            event(1, "ice.candidate.error", "error", category="ice", error_code="701", error_text="STUN host lookup received error."),
            event(2, "ice.candidate.error", "error", category="ice", error_code="701", error_text="STUN host lookup received error."),
        ])
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["events"], 2)


class FlowTest(unittest.TestCase):
    def test_how_far_it_got(self):                           # server only / client spoke / ICE gathered / first video frame
        row, _ = rules.summarize_connection([server(0, "client_connected"), server(1, "client_disconnected")])
        self.assertEqual((row["reached"], row["issue"], row["video_end"]), ("server", rules.NOTHING, None))
        row, _ = rules.summarize_connection([server(0, "client_connected"), event(1, "ws.connect", category="ws")])
        self.assertEqual(row["reached"], "client")
        row, _ = rules.summarize_connection([event(1, "ice.gathering.complete", category="ice", stage="Scream"), server(2, "client_disconnected")])
        self.assertEqual(row["reached"], "ice")
        row, _ = rules.summarize_connection([event(1, rules.FIRST_FRAME), event(2, rules.SUCCESS), server(3, "client_disconnected")])
        self.assertEqual((row["reached"], row["video_end"], row["issue"]), ("video", "no_issues", rules.NOTHING))
        self.assertEqual(row["first_frame_at"], T0 + timedelta(microseconds=1))
        self.assertEqual(row["disconnected_at"], T0 + timedelta(microseconds=3))

    def test_host_events_are_not_the_client(self):           # host events never count as the client speaking
        row, _ = rules.summarize_connection([server(0, "client_connected"), event(1, "ws.connect", source="host", category="ws")])
        self.assertEqual(row["reached"], "server")

    def test_after_the_disconnect_does_not_count(self):      # the real a23621b0 shape: video, two ICE candidate errors, disconnect, then host failures
        row, _ = rules.summarize_connection([
            server(0, "client_connected"),
            event(1, rules.FIRST_FRAME, stage="Input"),
            event(2, rules.SUCCESS, stage="Input"),
            event(3, "ice.candidate.error", "error", category="ice", error_code="701", error_text="STUN binding request timed out.", stage="Video"),
            event(4, "ice.candidate.error", "error", category="ice", error_code="701", error_text="STUN binding request timed out.", stage="Video"),
            server(5, "client_disconnected"),
            server(6, "ws_error", "warn", "client websocket read failed: use of closed network connection"),
            event(7, "webrtc.connection.state", "error", source="host", category="webrtc", state="failed", stage="Video"),
            event(8, "pipeline.connection.dropped", "error", source="host", category="pipeline", code="500", reason="WebRTC connection failed"),
        ])
        self.assertEqual((row["reached"], row["video_end"]), ("video", "issues"))
        self.assertEqual((row["issue"], row["issue_event"], row["issue_code"], row["issue_text"], row["issue_stage"]),
                         ("ICE candidate errors", "ice.candidate.error", "701", "STUN binding request timed out.", "Video"))

    def test_client_carries_on_after_the_server_disconnect(self):   # the real 5b270971 shape: the server's WebSocket closed, then the client decoded its first frame
        row, _ = rules.summarize_connection([
            server(0, "client_connected"),
            event(1, "ice.gathering.complete", category="ice"),
            server(2, "client_disconnected"),
            server(3, "ws_error", "warn", "client websocket read failed: use of closed network connection"),
            event(4, rules.FIRST_FRAME),
            event(5, rules.SUCCESS),
        ])
        self.assertEqual((row["reached"], row["video_end"], row["issue"]), ("video", "no_issues", rules.NOTHING))

    def test_before_video_does_not_count_after_it(self):     # with video, only what happened after the first frame is its issue
        row, _ = rules.summarize_connection([
            event(1, "ice.candidate.error", "error", category="ice", error_code="701"),
            event(2, rules.FIRST_FRAME),
            server(3, "client_disconnected"),
        ])
        self.assertEqual((row["video_end"], row["issue"]), ("no_issues", rules.NOTHING))

    def test_failure_recorded_after_video(self):             # a failed state after the first frame: a failure was recorded after video (not a cause)
        row, _ = rules.summarize_connection([
            event(1, rules.FIRST_FRAME),
            event(2, "ws.reconnect.attempt", "warn", category="ws"),
            event(3, "webrtc.connection.state", "error", category="webrtc", state="failed", stage="Video"),
            event(4, "pipeline.connection.dropped", "error", category="pipeline", code="400", reason="Session has ended", stage="Session"),
            server(5, "client_disconnected"),
        ])
        self.assertEqual((row["video_end"], row["issue"], row["issue_text"]), ("failure_recorded", "WebRTC/ICE failed", "failed"))

    def test_most_serious_wins(self):                        # ICE failed outranks ICE candidate errors even when the candidate error is later
        row, _ = rules.summarize_connection([
            event(1, "ice.gathering.complete", category="ice"),
            event(2, "ice.connection.state", "error", category="ice", state="failed"),
            event(3, "ice.candidate.error", "error", category="ice", error_code="701"),
        ])
        self.assertEqual((row["reached"], row["issue"]), ("ice", "WebRTC/ICE failed"))

    def test_unknown_error_is_other_error(self):             # a new error type is never lost
        row, _ = rules.summarize_connection([event(1, "something.new.broke", "error", reason="new")])
        self.assertEqual((row["issue"], row["issue_event"], row["issue_text"]), ("Other error", "something.new.broke", "new"))

    def test_ws_error_message(self):                         # the server's ws_error: its message is the text, IP:port shown as <addr>
        row, _ = rules.summarize_connection([
            event(1, "ice.gathering.complete", category="ice"),
            server(2, "ws_error", "warn", "client websocket read failed: read tcp4 10.1.4.11:8080->10.1.4.5:54674: i/o timeout"),
            server(3, "client_disconnected"),
        ])
        self.assertEqual((row["issue"], row["issue_text"]), ("WebSocket error (server)", "client websocket read failed: read tcp4 <addr>-><addr>: i/o timeout"))

    def test_microsecond_order(self):                        # events 40 µs apart are not a tie (a real case in the data): the later warning is the issue
        row, _ = rules.summarize_connection([
            event(304818, "ws.disconnect", "warn", category="ws", eid=uuid.UUID(int=1)),
            event(304778, "ws.reconnect.attempt", "warn", category="ws", eid=uuid.UUID(int=2)),
        ])
        self.assertEqual(row["issue_event"], "ws.disconnect")


if __name__ == "__main__":
    unittest.main()
