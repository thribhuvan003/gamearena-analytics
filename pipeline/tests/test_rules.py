# test_rules.py (just test): checks pipeline/rules.py on small made-up events; no database needed.

import unittest
import uuid
from datetime import datetime, timedelta, timezone

from pipeline import rules

T0 = datetime(2026, 10, 1, tzinfo=timezone.utc)


def event(us, event=None, level="info", source="client", category=None, code=None, reason=None, state=None, error_text=None, error_code=None, eid=None,
          event_type=None):   # One raw event dict as read.py returns it. Called by every test
    return {"id": eid or uuid.uuid4(), "session_id": None, "connection_id": None, "source": source, "level": level,
            "recorded_at": T0 + timedelta(microseconds=us), "event_type": event_type or ("custom" if event else "client_connected"),
            "payload_event": event, "payload_category": category, "error_code": error_code, "code_value": code,
            "error_text": error_text, "reason": reason, "state": state}


def server(us, event_type, level="info"):                   # One server-sent event (source system, no payload), e.g. client_disconnected. Called by the period tests
    return event(us, None, level, source="system", event_type=event_type)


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


class PeriodTest(unittest.TestCase):
    def periods(self, events):                               # (period, event) of each error signature, in order. Called by the tests below
        _, errors = rules.summarize_connection(events)
        return sorted((e["period"], e["event"]) for e in errors)

    def test_first_frame_and_disconnects(self):              # first frame time, final disconnect time and how many disconnects
        row, _ = rules.summarize_connection([
            server(0, "client_connected"), event(1, rules.FIRST_FRAME), server(2, "client_disconnected"),
            server(3, "client_reconnected"), server(4, "client_disconnected"),
        ])
        self.assertEqual(row["first_frame_at"], T0 + timedelta(microseconds=1))
        self.assertEqual((row["disconnected_at"], row["disconnects"]), (T0 + timedelta(microseconds=4), 2))
        row, _ = rules.summarize_connection([event(1, "ice.gathering.complete")])
        self.assertEqual((row["first_frame_at"], row["disconnected_at"], row["disconnects"]), (None, None, 0))

    def test_before_and_after_the_first_frame(self):         # errors are split by the first video frame
        self.assertEqual(self.periods([
            event(1, "ice.candidate.error", "error", error_code="701"),
            event(2, rules.FIRST_FRAME),
            event(3, "webrtc.connection.state", "error", state="failed"),
            server(4, "client_disconnected"),
        ]), [("after_frame", "webrtc.connection.state"), ("before_frame", "ice.candidate.error")])

    def test_after_the_final_disconnect_whoever_sent_it(self):   # the real a23621b0 shape: client and host errors after the final disconnect are all after_disconnect
        self.assertEqual(self.periods([
            event(1, rules.FIRST_FRAME),
            event(2, "ice.candidate.error", "error", error_code="701"),
            server(3, "client_disconnected"),
            event(4, "webrtc.connection.state", "error", source="host", state="failed"),
            event(5, "webrtc.connection.state", "error", source="client", state="failed"),
        ]), [("after_disconnect", "webrtc.connection.state"), ("after_frame", "ice.candidate.error")])

    def test_only_the_final_disconnect_counts(self):         # a recovery-period error is before the last system disconnect, not proof of active streaming
        self.assertEqual(self.periods([
            event(1, rules.FIRST_FRAME), server(2, "client_disconnected"), event(3, "ws.reconnect.exhausted", "error"),
            server(4, "client_reconnected"), server(5, "client_disconnected"),
        ]), [("after_frame", "ws.reconnect.exhausted")])

    def test_no_video(self):                                 # no first frame: errors up to the final disconnect are no_video
        self.assertEqual(self.periods([
            event(1, "ice.connection.state", "error", state="failed"), server(2, "client_disconnected"), event(3, "pipeline.connection.dropped", "error", reason="Session has ended"),
        ]), [("after_disconnect", "pipeline.connection.dropped"), ("no_video", "ice.connection.state")])

    def test_microsecond_order(self):                        # events 40 µs apart are not a tie (a real case in the data)
        self.assertEqual(self.periods([
            event(304818, "ice.candidate.error", "error", eid=uuid.UUID(int=1)),
            event(304778, rules.FIRST_FRAME, eid=uuid.UUID(int=2)),
        ]), [("after_frame", "ice.candidate.error")])


class EvidenceTest(unittest.TestCase):
    def test_sender_specific_milestones(self):
        row, _ = rules.summarize_connection([
            event(1, rules.FIRST_FRAME, source="host"),
            event(2, rules.SUCCESS, source="host"),
            event(3, rules.DISCONNECTED, source="client"),
            event(4, "ws.disconnect", level="warn"),
        ])
        self.assertIsNone(row["first_frame_at"])
        self.assertFalse(row["connected"])
        self.assertEqual(row["disconnects"], 0)
        self.assertEqual(row["ws_disconnects"], 1)
        self.assertEqual(row["warnings"], 1)

    def test_message_fallback_and_original_level(self):
        warning = event(1, "ws.disconnect", level="warn")
        failure = event(2, event_type="ws_error", level="error")
        failure["message"] = "socket read failed"
        row, errors = rules.summarize_connection([warning, failure])
        self.assertEqual(row["warnings"], 1)
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["text"], "socket read failed")
        self.assertIsNone(rules.error_text(None, None, None, "ws_error", "ws_error"))

    def test_same_signature_different_categories(self):
        _, errors = rules.summarize_connection([
            event(1, "custom.failure", "error", category="ice"),
            event(2, "custom.failure", "error", category="ws"),
        ])
        self.assertEqual(len(errors), 2)
        self.assertEqual({e["category"] for e in errors}, {"WebRTC", "WebSocket"})


if __name__ == "__main__":
    unittest.main()
