# Test the rules and the classification, without a database (just test).
#
# The events look like the real telemetry, with shortened IDs.

import random
import unittest
from datetime import datetime, timedelta, timezone

from pipeline import classify, rules

START = datetime(2026, 10, 17, 7, 36, 0, tzinfo=timezone.utc)
SESSION = "session-1"


# One telemetry event, shaped like read.py returns it.
def ev(
    seconds,
    event,
    connection="client-1",
    role="client",
    source="client",
    level="info",
    state=None,
    code=None,
    message=None,
):
    return {
        "id": f"{connection}-{event}-{seconds}",
        "session_id": SESSION,
        "connection_id": connection,
        "role": role,
        "source": source,
        "level": level,
        "event": event,
        "state": state,
        "stage": None,
        "code": code,
        "message": message,
        "recorded_at": START + timedelta(seconds=seconds),
    }


# An event the server recorded about a client connection.
def system(seconds, event, connection="client-1", level="info", message=None):
    return ev(seconds, event, connection, "client", "system", level, message=message)


CLOSED = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:43008: use of closed network connection"
VANISHED = "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF"
TIMEOUT = "client websocket read failed: read tcp4 10.1.3.68:8080->10.1.4.5:60562: i/o timeout"
STUN = "STUN host lookup received error."


# A client that connects, gathers ICE and decodes video, like most real ones.
def played(connection="client-1", at=0):
    return [
        system(at, "client_connected", connection),
        ev(at + 1, "ice.gathering.complete", connection),
        ev(at + 2, "media.first_decode", connection),
        ev(at + 2.1, "pipeline.connect.success", connection),
    ]


# Classify events. Returns the event rows and {connection: outcome}.
def run(events):
    client_events, outcomes = classify.classify_session(
        sorted(events, key=lambda e: e["recorded_at"]), {}, {}
    )
    return client_events, {o["connection_id"]: o for o in outcomes}


# The one outcome of client-1.
def outcome_of(events):
    return run(events)[1]["client-1"]["outcome"]


class FiveOutcomes(unittest.TestCase):
    def test_clean_needs_connected_decoded_disconnected_and_no_errors(self):
        self.assertEqual(
            outcome_of(played() + [system(600, "client_disconnected")]),
            "completed_without_errors",
        )

    def test_any_error_with_video(self):
        events = played() + [
            ev(300, "webrtc.connection.state", level="error", state="failed"),
            system(301, "client_disconnected"),
        ]
        self.assertEqual(outcome_of(events), "video_with_errors")

    def test_video_without_disconnect_is_incomplete(self):
        self.assertEqual(outcome_of(played()), "video_incomplete_without_errors")

    # started_at falls back to the first event, but the lifecycle is not complete.
    def test_estimated_start_does_not_prove_connected(self):
        events = played()[1:] + [system(600, "client_disconnected")]
        _, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual(
            (outcome["connected_at"], outcome["started_at"]),
            (None, START + timedelta(seconds=1)),
        )
        self.assertEqual(outcome["outcome"], "video_incomplete_without_errors")

    def test_no_video_with_and_without_errors(self):
        start = [system(0, "client_connected"), ev(1, "ice.gathering.complete")]
        self.assertEqual(
            outcome_of(
                start
                + [
                    ev(20, "ice.connection.state", level="error", state="failed"),
                    system(21, "client_disconnected"),
                ]
            ),
            "no_video_with_errors",
        )
        self.assertEqual(
            outcome_of(start + [system(30, "client_disconnected")]),
            "no_video_without_errors",
        )


class WhatCountsAsAnError(unittest.TestCase):
    def test_failed_state_is_an_error_even_at_warn(self):
        rows, outcomes = run(
            played()
            + [
                ev(50, "webrtc.connection.state", level="warn", state="failed"),
                system(60, "client_disconnected"),
            ]
        )
        self.assertEqual(
            (rows[0]["kind"], rows[0]["event_family"], rows[0]["category"]),
            ("error", "webrtc", "webrtc_failed"),
        )
        self.assertTrue(outcomes["client-1"]["has_errors"])

    # No rule names it: uncategorized, with the family from its name.
    def test_unknown_error_is_still_an_error(self):
        rows, outcomes = run(
            played()
            + [
                ev(40, "media.freeze", level="error", message="video froze"),
                system(41, "client_disconnected"),
            ]
        )
        self.assertEqual(
            (rows[0]["kind"], rows[0]["event_family"], rows[0]["category"]),
            ("error", "media", "uncategorized"),
        )
        self.assertEqual(
            (outcomes["client-1"]["outcome"], outcomes["client-1"]["error_sequence"]),
            ("video_with_errors", "media_error"),
        )

    def test_unknown_info_event_is_not_an_error(self):
        rows, outcomes = run(
            played()
            + [
                ev(40, "media.stats", message="bitrate 3 mbps"),
                system(41, "client_disconnected"),
            ]
        )
        self.assertEqual(
            (rows, outcomes["client-1"]["outcome"]), ([], "completed_without_errors")
        )

    # It is logged at level error, but only one candidate failed.
    def test_ice_candidate_701_is_a_warning(self):
        rows, outcomes = run(
            played()
            + [
                ev(1.5, "ice.candidate.error", level="error", code="701", message=STUN),
                system(60, "client_disconnected"),
            ]
        )
        self.assertEqual(
            (rows[0]["kind"], rows[0]["event_family"]), ("warning", "webrtc")
        )
        self.assertEqual(outcomes["client-1"]["outcome"], "completed_without_errors")

    # Always logged after the host ended the session and the client disconnected.
    def test_400_session_has_ended_is_not_an_error(self):
        events = played() + [
            system(60, "client_disconnected"),
            ev(
                61,
                "pipeline.connection.dropped",
                level="error",
                code="400",
                message="Session has ended",
            ),
        ]
        rows, outcomes = run(events)
        self.assertEqual(rows[0]["kind"], "activity")
        self.assertEqual(outcomes["client-1"]["outcome"], "completed_without_errors")

    # Only code 400 was checked and agreed to be harmless.
    def test_session_has_ended_with_another_code_is_an_error(self):
        events = played() + [
            ev(
                50,
                "pipeline.connection.dropped",
                level="error",
                code="500",
                message="Session has ended",
            ),
            system(60, "client_disconnected"),
        ]
        rows, outcomes = run(events)
        self.assertEqual(
            (rows[0]["kind"], outcomes["client-1"]["outcome"]),
            ("error", "video_with_errors"),
        )

    def test_the_state_field_decides_not_the_text(self):
        for event in ("webrtc.connection.state", "ice.connection.state"):
            for state, level, kind in (
                ("failed", "info", "error"),
                ("failed", "warn", "error"),
                ("disconnected", "warn", "activity"),
                ("connected", "info", "info"),
            ):
                with self.subTest(event=event, state=state):
                    found = rules.classify_event(
                        ev(
                            1,
                            event,
                            level=level,
                            state=state,
                            message="the previous state was failed, then disconnected",
                        )
                    )
                    self.assertEqual(found.kind, kind)

    def test_reconnects_and_closed_socket_are_activity(self):
        events = played() + [
            ev(100, "ws.disconnect", level="warn"),
            ev(100.1, "ws.reconnect.attempt", level="warn"),
            system(100.2, "ws_error", level="warn", message=CLOSED),
            system(103, "client_reconnected"),
            ev(110, "ice.connection.state", level="warn", state="disconnected"),
            system(600, "client_disconnected"),
        ]
        rows, outcomes = run(events)
        self.assertEqual({row["kind"] for row in rows}, {"activity"})
        self.assertEqual(
            (outcomes["client-1"]["outcome"], outcomes["client-1"]["reconnect_count"]),
            ("completed_without_errors", 1),
        )

    # The rule decides, not the level they are logged with.
    def test_normal_reconnects_are_activity_at_any_level(self):
        for level in ("info", "warn", "error"):
            for event in (
                system(1, "ws_error", message=CLOSED),
                ev(1, "ws.disconnect"),
                ev(1, "ws.reconnect.attempt"),
                ev(1, "ice.connection.state", state="disconnected"),
                ev(1, "webrtc.connection.state", state="disconnected"),
            ):
                with self.subTest(level=level, event=event["event"]):
                    self.assertEqual(
                        rules.classify_event({**event, "level": level}).kind, "activity"
                    )

    def test_abnormal_close_is_an_error_even_when_recovered(self):
        events = played() + [
            system(100, "ws_error", level="warn", message=VANISHED),
            system(103, "client_reconnected"),
            system(600, "client_disconnected"),
            system(600.1, "ws_error", level="warn", message=TIMEOUT),
        ]
        rows, outcomes = run(events)
        self.assertEqual(
            [row["category"] for row in rows],
            ["websocket_abnormal_close", "websocket_timeout"],
        )
        self.assertEqual(
            rows[0]["signature"],
            "client websocket read failed: websocket: close 1006 (abnormal closure): unexpected EOF",
        )
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    def test_error_after_disconnect_still_counts(self):
        events = played() + [
            system(600, "client_disconnected"),
            ev(600.5, "webrtc.connection.state", level="error", state="failed"),
        ]
        _, outcomes = run(events)
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    # Host not ready arrives as a WebSocket start failure, but it is the host.
    def test_every_error_gets_its_name(self):
        events = played() + [
            ev(
                30,
                "pipeline.connection.dropped",
                level="error",
                code="500",
                message="websocket initialization failed: host not ready: no active connection after 30s",
            ),
            ev(
                31,
                "pipeline.connection.dropped",
                level="error",
                code="500",
                message="websocket initialization failed: unknown websocket error",
            ),
            ev(32, "ws.reconnect.exhausted", level="error"),
            ev(33, "media.decode.error", level="error", code="415"),
            system(60, "client_disconnected"),
        ]
        rows, _ = run(events)
        self.assertEqual(
            [row["category"] for row in rows],
            [
                "host_not_ready",
                "websocket_init_failed",
                "websocket_retries_exhausted",
                "media_decode_error",
            ],
        )

    def test_connect_and_disconnect_within_two_seconds_is_dropped(self):
        failure = ev(1, "webrtc.connection.state", level="error", state="failed")
        rows, outcomes = run(
            [system(0, "client_connected"), failure, system(2, "client_disconnected")]
        )
        self.assertEqual((rows, outcomes), ([], {}))

    def test_a_connection_just_over_two_seconds_is_kept(self):
        _, outcomes = run(
            [system(0, "client_connected"), system(2.5, "client_disconnected")]
        )
        self.assertEqual(outcomes["client-1"]["outcome"], "no_video_without_errors")

    def test_app_reports_are_grouped_by_their_code(self):
        text = "WebSocket initialization failed: Unknown WebSocket error"
        events = played() + [
            ev(30, "pipeline.connect.failure", level="error", code="500", message=text),
            ev(
                31,
                "pipeline.connection.dropped",
                level="error",
                code="500",
                message=text,
            ),
            ev(32, "webrtc.connection.state", level="error", state="failed"),
            system(60, "client_disconnected"),
        ]
        rows, _ = run(events)
        self.assertEqual(
            [row["signature"] for row in rows],
            ["500", "500", "webrtc.connection.state · failed"],
        )

    def test_error_keeps_the_client_stage(self):
        failure = ev(50, "webrtc.connection.state", level="error", state="failed")
        failure["stage"] = "Video"
        rows, _ = run(played() + [failure, system(60, "client_disconnected")])
        self.assertEqual(rows[0]["stage"], "Video")

    def test_ice_is_in_the_webrtc_family_and_patterns_keep_order(self):
        events = [
            system(0, "client_connected"),
            ev(1, "ice.connection.state", level="error", state="failed"),
            ev(2, "media.first_decode"),
            ev(50, "webrtc.connection.state", level="error", state="failed"),
            system(60, "client_disconnected"),
        ]
        rows, outcomes = run(events)
        self.assertEqual([row["event_family"] for row in rows], ["webrtc", "webrtc"])
        self.assertEqual(
            (
                outcomes["client-1"]["error_sequence"],
                outcomes["client-1"]["error_count"],
            ),
            ("ice_failed > webrtc_failed", 2),
        )

    def test_host_side_error_on_a_client_connection_counts(self):
        events = played() + [
            ev(
                30,
                "pipeline.connection.dropped",
                source="host",
                level="error",
                code="500",
                message="webrtc connection failed",
            ),
            system(31, "client_disconnected"),
        ]
        rows, outcomes = run(events)
        self.assertEqual(
            (rows[0]["source"], rows[0]["event_family"]), ("host", "webrtc")
        )
        self.assertEqual(outcomes["client-1"]["outcome"], "video_with_errors")

    # Connection level only: it belongs to no connection.
    def test_error_with_no_connection_is_not_stored(self):
        failure = ev(
            5,
            "pipeline.connect.failure",
            connection=None,
            role=None,
            level="error",
            code="500",
            message="websocket initialization failed: join rejected: connection denied",
        )
        rows, outcomes = run(played() + [failure, system(60, "client_disconnected")])
        self.assertEqual(
            (rows, outcomes["client-1"]["outcome"]), ([], "completed_without_errors")
        )

    def test_app_report_of_webrtc_failure_is_webrtc_failed(self):
        events = played() + [
            ev(
                30,
                "pipeline.connection.dropped",
                level="error",
                code="500",
                message="webrtc connection failed",
            ),
            system(31, "client_disconnected"),
        ]
        rows, _ = run(events)
        self.assertEqual(
            (rows[0]["event_family"], rows[0]["category"]), ("webrtc", "webrtc_failed")
        )

    def test_info_is_not_stored(self):
        rows, _ = run(played() + [system(50, "client_disconnected")])
        self.assertEqual(rows, [])


class MixedErrors(unittest.TestCase):
    WEBRTC = {"event": "webrtc.connection.state", "level": "error", "state": "failed"}
    ICE = {"event": "ice.connection.state", "level": "error", "state": "failed"}
    OTHER = {"event": "media.decode.error", "level": "error", "code": "415"}
    WEBSOCKET = {
        "event": "ws_error",
        "level": "warn",
        "source": "system",
        "message": VANISHED,
    }

    # (type, seconds to that type's first error, seconds to the very first error) of a connection with these (second, error) pairs.
    def error_facts(self, *errors):
        events = (
            [system(0, "client_connected")]
            + [ev(at, **error) for at, error in errors]
            + [system(100, "client_disconnected")]
        )
        outcome = run(events)[1]["client-1"]
        return (
            outcome["error_type"],
            *(
                (outcome[key] - START).total_seconds()
                for key in ("error_type_at", "first_error_at")
            ),
        )

    def test_the_type_follows_the_priority_not_the_order(self):
        in_priority = [
            (self.WEBRTC, "webrtc_state_failed"),
            (self.ICE, "ice_state_failed"),
            (self.WEBSOCKET, "ws_error"),
            (self.OTHER, "other_error"),
        ]
        for i, (strong, name) in enumerate(in_priority):
            self.assertEqual(self.error_facts((10, strong)), (name, 10, 10))
            for weak, _ in in_priority[i + 1 :]:
                with self.subTest(strong=name, weak=weak["event"]):
                    self.assertEqual(
                        self.error_facts((10, weak), (20, strong)), (name, 20, 10)
                    )
                    self.assertEqual(
                        self.error_facts((10, strong), (20, weak)), (name, 10, 10)
                    )

    # Another state logged as an error is an error, but not a failed connection.
    def test_only_a_failed_state_gets_the_failed_type(self):
        for event, failed, failed_type in (
            ("webrtc.connection.state", self.WEBRTC, "webrtc_state_failed"),
            ("ice.connection.state", self.ICE, "ice_state_failed"),
        ):
            for state in ("connected", "closed", None):
                with self.subTest(event=event, state=state):
                    not_failed = {"event": event, "level": "error", "state": state}
                    self.assertEqual(
                        self.error_facts((10, not_failed)), ("other_error", 10, 10)
                    )
                    self.assertEqual(
                        self.error_facts((10, not_failed), (20, self.WEBSOCKET)),
                        ("ws_error", 20, 10),
                    )
                    self.assertEqual(
                        self.error_facts((10, not_failed), (20, failed)),
                        (failed_type, 20, 10),
                    )

    def test_the_type_time_is_its_first_occurrence(self):
        self.assertEqual(
            self.error_facts(
                (5, self.WEBSOCKET),
                (30, self.WEBRTC),
                (40, self.ICE),
                (50, self.WEBRTC),
            ),
            ("webrtc_state_failed", 30, 5),
        )

    # One connection with four errors. Every error is kept.
    def test_recovery_video_then_three_types(self):
        events = [
            system(0, "client_connected"),
            ev(2, **self.WEBSOCKET),
            system(3, "client_reconnected"),
            ev(5, "media.first_decode"),
            ev(15, **self.ICE),
            ev(18, **self.WEBRTC),
            ev(20, **self.WEBRTC),
            system(22, "client_disconnected"),
        ]
        rows, outcomes = run(events)
        outcome = outcomes["client-1"]
        self.assertEqual(
            (
                len(rows),
                outcome["error_count"],
                outcome["reconnect_count"],
                outcome["outcome"],
            ),
            (4, 4, 1, "video_with_errors"),
        )
        self.assertEqual(
            (outcome["error_type"], outcome["error_sequence"]),
            (
                "webrtc_state_failed",
                "websocket_abnormal_close > ice_failed > webrtc_failed",
            ),
        )
        self.assertLess(outcome["first_error_at"], outcome["first_decode_at"])

    def test_warnings_and_activity_have_no_error_type(self):
        events = played() + [
            ev(1.5, "ice.candidate.error", level="error", code="701", message=STUN),
            system(50, "ws_error", level="warn", message=CLOSED),
            system(60, "client_disconnected"),
        ]
        outcome = run(events)[1]["client-1"]
        self.assertEqual(
            (
                outcome["error_type"],
                outcome["error_type_at"],
                outcome["first_error_at"],
            ),
            (None, None, None),
        )

    def test_players_in_one_session_do_not_mix(self):
        errors = {
            "a": self.WEBRTC,
            "b": self.ICE,
            "c": self.WEBSOCKET,
            "d": self.OTHER,
            "e": None,
        }
        events = [
            event
            for name, error in errors.items()
            for event in [
                system(0, "client_connected", name),
                *([ev(10, connection=name, **error)] if error else []),
                system(30, "client_disconnected", name),
            ]
        ]
        _, outcomes = run(events)
        self.assertEqual(
            [outcomes[name]["error_type"] for name in errors],
            [
                "webrtc_state_failed",
                "ice_state_failed",
                "ws_error",
                "other_error",
                None,
            ],
        )
        self.assertEqual(
            [outcomes[name]["error_count"] for name in errors], [1, 1, 1, 1, 0]
        )

    # 2,000 mixed connections. The right answer comes from what is put in.
    def test_random_connections_match_how_they_were_built(self):
        pick = random.Random(1)
        kinds = [self.WEBRTC, self.ICE, self.WEBSOCKET, self.OTHER]
        names = [
            "webrtc_state_failed",
            "ice_state_failed",
            "ws_error",
            "other_error",
        ]
        harmless = [
            {
                "event": "ice.candidate.error",
                "level": "error",
                "code": "701",
                "message": STUN,
            },
            {
                "event": "ws_error",
                "level": "warn",
                "source": "system",
                "message": CLOSED,
            },
            {"event": "ws.reconnect.attempt", "level": "warn"},
            {"event": "pipeline.stage", "message": "webrtc connection failed"},
        ]
        for number in range(2000):
            errors = [
                (pick.randint(0, 120), pick.randrange(4))
                for _ in range(pick.randint(0, 8))
            ]  # (second, kind); the connection lasts 100 s, so some come after its end
            video = pick.choice([None, pick.randint(1, 99)])
            events = [
                system(0, "client_connected"),
                system(100, "client_disconnected"),
            ] + [ev(at, **kinds[kind]) for at, kind in errors]
            events += [
                ev(pick.randint(0, 120), **pick.choice(harmless))
                for _ in range(pick.randint(0, 5))
            ] + ([ev(video, "media.first_decode")] if video else [])
            pick.shuffle(events)
            rows, outcomes = run(events)
            outcome, strongest = outcomes["client-1"], min(
                (kind for _, kind in errors), default=None
            )
            seconds = lambda key: (
                None if outcome[key] is None else (outcome[key] - START).total_seconds()
            )
            with self.subTest(number=number):
                self.assertEqual(
                    (
                        outcome["error_count"],
                        sum(row["kind"] == "error" for row in rows),
                    ),
                    (len(errors), len(errors)),
                )
                self.assertEqual(
                    outcome["error_type"],
                    None if strongest is None else names[strongest],
                )
                self.assertEqual(
                    seconds("error_type_at"),
                    min((at for at, kind in errors if kind == strongest), default=None),
                )
                self.assertEqual(
                    (
                        seconds("first_error_at"),
                        seconds("first_decode_at"),
                        seconds("disconnected_at"),
                    ),
                    (min((at for at, _ in errors), default=None), video, 100),
                )
                self.assertEqual(
                    outcome["outcome"],
                    (
                        ("video_with_errors" if errors else "completed_without_errors")
                        if video
                        else (
                            "no_video_with_errors"
                            if errors
                            else "no_video_without_errors"
                        )
                    ),
                )


# A disconnect is the end only when the client did not connect again after it.
class TheEnd(unittest.TestCase):

    def test_disconnect_logged_before_the_connect(self):
        events = [
            system(0, "client_disconnected"),
            system(30, "client_connected"),
            ev(40, "webrtc.connection.state", level="error", state="failed"),
        ]
        outcome = run(events)[1]["client-1"]
        self.assertEqual(
            (outcome["disconnected_at"], outcome["outcome"]),
            (None, "no_video_with_errors"),
        )

    def test_came_back_and_the_end_was_not_logged(self):
        events = [
            system(0, "client_connected"),
            system(1, "client_disconnected"),
            system(5, "client_reconnected"),
            ev(9, "media.first_decode"),
        ]
        outcome = run(events)[1]["client-1"]
        self.assertEqual(
            (outcome["disconnected_at"], outcome["outcome"]),
            (None, "video_incomplete_without_errors"),
        )

    def test_came_back_and_then_ended(self):
        events = played() + [
            system(100, "client_disconnected"),
            system(105, "client_reconnected"),
            system(300, "client_disconnected"),
        ]
        self.assertEqual(
            run(events)[1]["client-1"]["disconnected_at"],
            START + timedelta(seconds=300),
        )


class Rules(unittest.TestCase):
    def test_every_rule_has_a_kind_family_and_reason(self):
        for rule in rules.RULES:
            with self.subTest(rule=rule.category):
                self.assertIn(rule.kind, ("error", "warning", "activity"))
                self.assertTrue(
                    rule.family in rules.FAMILIES
                    or (rule.family is None and rule.events == rules.APP_REPORTS)
                )  # None: the family its message names
                self.assertTrue(rule.reason)

    def test_no_rule_is_hidden_by_an_earlier_one(self):
        for rule in rules.RULES:
            event = ev(
                1,
                rule.events[0],
                state=rule.state,
                code=rule.code,
                message=" ".join(rule.fragments),
            )
            with self.subTest(rule=rule.reason):
                found = rules.classify_event(event)
                self.assertEqual(
                    (found.kind, found.category), (rule.kind, rule.category)
                )

    def test_the_first_rule_wins_when_several_fit(self):
        for code, text, category in (
            (
                "500",
                "WebSocket initialization failed: Host not ready",
                "host_not_ready",
            ),
            ("500", "WebSocket initialization failed: Join rejected", "join_rejected"),
            (
                "500",
                "WebSocket initialization failed: Handshake timeout",
                "handshake_timeout",
            ),
            (
                "400",
                "WebSocket initialization failed: Session has ended",
                "session_ended",
            ),
            (
                "500",
                "WebSocket initialization failed: Session has ended",
                "websocket_init_failed",
            ),
            ("400", "Host not ready: Session has ended", "host_not_ready"),
        ):
            with self.subTest(code=code, message=text):
                event = ev(1, "pipeline.connect.failure", code=code, message=text)
                self.assertEqual(rules.classify_event(event).category, category)

    def test_only_the_code_field_is_compared_with_a_rules_code(self):
        ended = "Session has ended"
        for fields, kind in (
            ({"code": "400", "message": ended}, "activity"),
            ({"code": "400", "state": "closed", "message": ended}, "activity"),
            ({"code": None, "message": ended}, "error"),
            ({"code": "4000", "message": ended}, "error"),
            ({"code": "1400", "message": ended}, "error"),
            ({"state": "400", "message": ended}, "error"),
            ({"code": "500", "message": f"first · 400 · {ended}"}, "error"),
        ):
            with self.subTest(**fields):
                event = ev(1, "pipeline.connection.dropped", level="error", **fields)
                self.assertEqual(rules.classify_event(event).kind, kind)

    def test_fragments_are_only_looked_for_in_the_message(self):
        event = ev(
            1,
            "pipeline.connect.failure",
            state="handshake timeout",
            code="join rejected",
            message="Something else",
        )
        self.assertEqual(rules.classify_event(event).category, "uncategorized")

    def test_pipeline_failures_get_a_family_from_their_text(self):
        cases = [
            (
                "WebSocket initialization failed: Host not ready: no active connection after 30s",
                "websocket",
            ),
            ("WebSocket initialization failed: Connect handshake timeout", "websocket"),
            ("WebSocket connection lost and max retries exceeded", "websocket"),
            ("WebRTC connection failed", "webrtc"),
            ("Session has ended", "uncategorized"),
            (
                "System info stage failed: System info request timeout - host not responding",
                "uncategorized",
            ),
            ("device resolution failed: failed to fetch", "uncategorized"),
        ]
        for text, family in cases:
            with self.subTest(message=text):
                self.assertEqual(
                    rules.classify_event(
                        ev(
                            1,
                            "pipeline.connect.failure",
                            level="error",
                            code="500",
                            message=text,
                        )
                    ).family,
                    family,
                )


# A stats row as read.py returns it; ts in epoch milliseconds, seconds after START.
def stats_row(seconds, **metrics):
    ms = START.timestamp() * 1000
    return {
        "ts": [ms + second * 1000 for second in seconds],
        **{metric: metrics.get(metric) for metric in classify.STATS_METRICS},
    }


class StatsSummary(unittest.TestCase):
    # {metric: connection_stats row} of one connection.
    def summarize(self, rows, disconnected_at=None, key=(SESSION, "client-1")):
        connection = {
            "connection_id": "client-1",
            "session_id": SESSION,
            "disconnected_at": disconnected_at,
        }
        rows_by_metric = classify.summarize_stats({key: rows}, [connection])
        return {row["metric"]: row for row in rows_by_metric}

    def test_each_metric_uses_only_its_own_numbers(self):
        stats = self.summarize(
            [stats_row([0, 1, 2, 3], fps=[60, 30, None, 62], latency=[20, "x", True])]
        )
        self.assertEqual(sorted(stats), ["fps", "latency"])
        self.assertEqual((stats["fps"]["readings"], stats["fps"]["median"]), (3, 60))
        self.assertEqual(
            (stats["fps"]["first_ts"], stats["fps"]["last_ts"]),
            (START, START + timedelta(seconds=3)),
        )
        self.assertEqual(
            (stats["latency"]["readings"], stats["latency"]["median"]), (1, 20)
        )

    def test_an_even_count_takes_the_middle_two(self):
        stats = self.summarize(
            [stats_row([0, 1], fps=[30, 60]), stats_row([2], fps=[])]
        )
        self.assertEqual(stats["fps"]["median"], 45)

    def test_values_without_a_ts_are_left_out(self):
        stats = self.summarize(
            [stats_row([0], fps=[60, 1, 1]), stats_row([1], fps=None)]
        )
        self.assertEqual((stats["fps"]["readings"], stats["fps"]["median"]), (1, 60))

    def test_readings_after_the_final_disconnect_are_left_out(self):
        end = START + timedelta(seconds=1)
        stats = self.summarize([stats_row([0, 1, 2], fps=[10, 20, 90])], end)
        self.assertEqual((stats["fps"]["readings"], stats["fps"]["median"]), (2, 15))

    def test_rows_of_another_session_are_not_used(self):
        rows = [stats_row([0], fps=[60])]
        self.assertEqual(self.summarize(rows, key=("session-2", "client-1")), {})


if __name__ == "__main__":
    unittest.main()


class EndReasons(unittest.TestCase):
    def test_each_host_end_reason_has_one_value_and_no_staff_name(self):
        cases = {
            "Device deleted": "device_deleted",
            "Not in use": "not_in_use",
            "Ended by user": "ended_by_user",
            "Manually by - Jane Doe": "manual",
            None: "unknown",
            "Something new": "unknown",
        }
        for text, expected in cases.items():
            self.assertEqual(classify.end_reason_of(text), expected, text)
