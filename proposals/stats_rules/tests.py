# Edge cases of the provisional stats rules. Run: python -m unittest proposals.stats_rules.tests

import unittest

from proposals.stats_rules.calculations import bad_runs, longest_run, longest_run_seconds, observed_seconds
from proposals.stats_rules.measurements import decode_over_frame_time, reading_times, readings_from_rows
from proposals.stats_rules.stats_limits import RULES, classify, evaluate


def bucket(start_ms, **metrics):
    # One stats row: ts 1 s apart, one array per metric.
    count = len(next(iter(metrics.values())))
    return {"ts": [start_ms + 1000 * i for i in range(count)], **metrics}


def every_second(values, start_ms=0):
    return [(start_ms + 1000 * i, None if v is None else float(v)) for i, v in enumerate(values)]


def below_30(value):
    return value < 30


class ReadingsTest(unittest.TestCase):
    def test_nulls_are_kept_as_readings_without_a_value(self):
        rows = [("client", bucket(0, fps=[60, None, 50]))]
        self.assertEqual(readings_from_rows(rows)["client"]["fps"], [(0, 60.0), (1000, None), (2000, 50.0)])

    def test_a_ts_seen_twice_keeps_the_value_over_a_null_then_the_lower_value(self):
        rows = [("client", bucket(0, fps=[None, 61])), ("client", bucket(0, fps=[59, 62]))]
        self.assertEqual(readings_from_rows(rows)["client"]["fps"], [(0, 59.0), (1000, 61.0)])

    def test_late_rows_end_up_in_time_order(self):
        rows = [("client", bucket(10_000, fps=[40])), ("client", bucket(0, fps=[60]))]
        self.assertEqual(readings_from_rows(rows)["client"]["fps"], [(0, 60.0), (10_000, 40.0)])

    def test_client_and_host_stay_apart(self):
        rows = [("client", bucket(0, fps=[60])), ("host", bucket(5000, fps=[44]))]
        self.assertEqual(readings_from_rows(rows)["host"]["fps"], [(5000, 44.0)])
        self.assertEqual(reading_times(rows, "client"), [0])

    def test_decode_compared_with_frame_time_only_when_fps_is_known(self):
        decode = [(0, 20.0), (1000, 10.0), (2000, None)]
        fps = [(0, 50.0), (1000, None)]   # 50 FPS = 20 ms per frame
        self.assertEqual(decode_over_frame_time(decode, fps), [(0, 0.0), (1000, None), (2000, None)])


class RunsTest(unittest.TestCase):
    def test_a_good_reading_a_null_or_a_gap_over_2_s_ends_a_run(self):
        self.assertEqual(bad_runs(every_second([10, 10, 60, 10]), below_30), [2, 1])
        self.assertEqual(bad_runs(every_second([10, 10, None, 10]), below_30), [2, 1])
        readings = every_second([10, 10]) + every_second([10, 10, 10], start_ms=10_000)
        self.assertEqual(bad_runs(readings, below_30), [2, 3])

    def test_reading_count_and_time_agree_when_spacing_is_regular(self):
        readings = every_second([60] * 10 + [10] * 40 + [60] * 10)
        self.assertEqual(longest_run(readings, below_30), 40)
        self.assertEqual(longest_run_seconds(readings, below_30), 40.0)
        self.assertEqual(observed_seconds(readings), 60.0)


class RulesTest(unittest.TestCase):
    low_fps = RULES["low_fps"]

    def test_missing_no_video_and_short_are_not_judged(self):
        self.assertEqual(evaluate(self.low_fps, {}, 0), "metric_missing")
        self.assertEqual(evaluate(self.low_fps, {"fps": every_second([None] * 40)}, 0), "metric_missing")
        self.assertEqual(evaluate(self.low_fps, {"fps": every_second([10] * 40)}, None), "no_video")
        self.assertEqual(evaluate(self.low_fps, {"fps": every_second([10] * 29)}, 0), "insufficient_data")
        self.assertEqual(evaluate(self.low_fps, {"fps": every_second([10] * 30)}, 0), "affected")

    def test_readings_before_first_decode_are_ignored(self):
        # 20 low readings during start-up, then 60 good ones after video.
        readings = {"fps": every_second([10] * 20 + [60] * 60)}
        self.assertEqual(evaluate(self.low_fps, readings, 20_000), "not_affected")
        self.assertEqual(evaluate(self.low_fps, readings, 0), "affected")

    def test_nulls_do_not_count_towards_the_minimum(self):
        readings = {"fps": every_second([10, None] * 20)}   # 20 valid readings
        self.assertEqual(evaluate(self.low_fps, readings, 0), "insufficient_data")

    def test_one_spike_in_a_long_stream_is_not_affected(self):
        readings = {"fps": every_second([60] * 99 + [5])}
        self.assertEqual(evaluate(self.low_fps, readings, 0), "not_affected")

    def test_sustained_low_fps_is_affected(self):
        readings = {"fps": every_second([20] * 30 + [60] * 70)}
        self.assertEqual(evaluate(self.low_fps, readings, 0), "affected")

    def test_a_long_freeze_is_caught_only_by_the_run(self):
        # 60 bad readings in 7,200: 0.8%.
        readings = {"fps": every_second([60] * 3600 + [2] * 60 + [60] * 3540)}
        self.assertEqual(evaluate(self.low_fps, readings, 0), "affected")
        self.assertEqual(evaluate({**self.low_fps, "run": 10**9}, readings, 0), "not_affected")

    def test_a_run_broken_by_missing_readings_does_not_reach_the_run_limit(self):
        # 40 bad readings, but every 20th is missing: runs of 19, never 30 in a row.
        values = ([10] * 19 + [None]) * 2 + [60] * 200
        self.assertEqual(evaluate(self.low_fps, {"fps": every_second(values)}, 0), "not_affected")

    def test_issues_are_independent(self):
        readings = {"fps": every_second([20] * 40), "latency": every_second([300] * 40)}
        self.assertEqual(classify(readings, 0), {"low_fps", "high_latency"})
        self.assertEqual(classify(readings, None), {"high_latency"})


if __name__ == "__main__":
    unittest.main()
