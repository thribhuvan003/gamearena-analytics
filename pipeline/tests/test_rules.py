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


def server(us, event_type, level="info", message=None):     # One server-sent event (source system, no payload), e.g. client_disconnected or ws_error. Called by the deciding tests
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
        self.assertEqual(row["decided"][:2], ("Other application errors", "pipeline.connection.dropped"))   # connected with errors: its last error
        self.assertEqual(len(errors), 2)
        row, _ = rules.summarize_connection([event(1, rules.SUCCESS)])
        self.assertIsNone(row["decided"])                    # connected without errors is in no breakdown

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
        self.assertEqual(row["decided"], ("WebRTC", "webrtc.connection.state", None, "failed", "error", None))

    def test_deciding_warning_with_message(self):            # no error: the last warning decides; ws_error's message is its text, with IP:port as <addr>
        row, _ = rules.summarize_connection([
            server(0, "client_connected"),
            event(1, "ice.gathering.complete", category="ice", stage="Scream"),
            server(2, "ws_error", "warn", "client websocket read failed: read tcp4 10.1.4.11:8080->10.1.4.5:54674: i/o timeout"),
            server(3, "client_disconnected"),
        ])
        self.assertEqual(row["decided"], ("WebSocket", "ws_error", None, "client websocket read failed: read tcp4 <addr>-><addr>: i/o timeout", "warn", None))

    def test_after_disconnect_does_not_decide(self):         # a warning or client event logged after client_disconnected is ignored; the client's last event before it decides
        row, _ = rules.summarize_connection([
            server(0, "client_connected"),
            event(1, "ice.gathering.complete", category="ice", stage="Scream"),
            server(2, "client_disconnected"),
            server(3, "ws_error", "warn", "client websocket read failed: use of closed network connection"),
            event(4, "ws.connect", category="ws", stage="Session"),
        ])
        self.assertEqual(row["decided"], ("WebRTC", "ice.gathering.complete", None, None, "info", "Scream"))

    def test_host_events_are_not_the_client(self):           # only host and server events before the disconnect: the no-app-events group
        row, _ = rules.summarize_connection([
            server(0, "client_connected"),
            event(1, "ws.connect", source="host", category="ws", stage="Session"),
            server(2, "client_disconnected"),
        ])
        self.assertEqual(row["decided"][:2], (rules.SERVER_ONLY, "client_disconnected"))

    def test_uncategorized_without_error(self):              # a client event that fits no category, with no error, is Uncategorized (errors keep Other application errors)
        row, _ = rules.summarize_connection([event(1, "pipeline.stage", category="pipeline", stage="Video"), server(2, "client_disconnected")])
        self.assertEqual(row["decided"][:2], (rules.UNCATEGORIZED, "pipeline.stage"))
        row, _ = rules.summarize_connection([event(1, "pipeline.connect.failure", "error", category="pipeline", reason="Session has ended")])
        self.assertEqual(row["decided"][0], "Other application errors")

    def test_microsecond_order(self):                        # events 40 µs apart are not a tie (a real case in the data)
        row, _ = rules.summarize_connection([
            event(304818, "ws.disconnect", "warn", source="host", category="ws", eid=uuid.UUID(int=1)),
            event(304778, "ws.reconnect.attempt", "warn", source="host", category="ws", eid=uuid.UUID(int=2)),
        ])
        self.assertEqual(row["decided"][1], "ws.disconnect")


if __name__ == "__main__":
    unittest.main()
