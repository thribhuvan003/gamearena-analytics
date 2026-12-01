# test_rules.py (just test): checks pipeline/rules.py on small made-up events; no database needed.

import unittest
import uuid
from datetime import datetime, timedelta, timezone

from pipeline import rules

T0 = datetime(2026, 10, 1, tzinfo=timezone.utc)


def event(us, event=None, level="info", source="client", category=None, code=None, reason=None, state=None, error_text=None, error_code=None, eid=None):   # One raw event dict as read.py returns it. Called by every test
    return {"id": eid or uuid.uuid4(), "session_id": None, "connection_id": None, "source": source, "level": level,
            "recorded_at": T0 + timedelta(microseconds=us), "event_type": "custom" if event else "client_connected",
            "payload_event": event, "payload_category": category, "error_code": error_code, "code_value": code,
            "error_text": error_text, "reason": reason, "state": state}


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
        self.assertIsNone(row["decided"])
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

    def test_deciding_last_error_first(self):                # not connected: the last error decides, even if info events come after it
        row, _ = rules.summarize_connection([
            event(1, "webrtc.connection.state", "error", category="webrtc", state="failed"),
            event(2, "ice.gathering.complete", category="ice"),
        ])
        self.assertEqual(row["decided"], ("WebRTC", "webrtc.connection.state", None, "failed", "error"))

    def test_deciding_app_event_then_server_only(self):      # no error: last app event; app sent nothing: server-only group
        row, _ = rules.summarize_connection([event(1, "ws.connect", category="ws"), event(2, None, source="system")])
        self.assertEqual(row["decided"][:2], ("WebSocket", "ws.connect"))
        row, _ = rules.summarize_connection([event(1, None, source="system")])
        self.assertEqual(row["decided"][0], rules.SERVER_ONLY)

    def test_microsecond_order(self):                        # events 40 µs apart are not a tie (a real case in the data)
        row, _ = rules.summarize_connection([
            event(304818, "ws.disconnect", source="host", category="ws", eid=uuid.UUID(int=1)),
            event(304778, "ws.reconnect.attempt", source="host", category="ws", eid=uuid.UUID(int=2)),
        ])
        self.assertEqual(row["decided"][1], "ws.disconnect")


if __name__ == "__main__":
    unittest.main()
