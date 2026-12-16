# Edge cases of the per-connection stats numbers; run: python -m unittest proposals.stats_rules.tests

import unittest
from datetime import timedelta

from proposals.stats_rules.stats import (
    EPOCH,
    METRICS,
    STATS_SQL,
    client_readings,
    summarize_stats,
)


# One client stats row as STATS_SQL returns it: ts 1 s apart, one array per metric given, null for the rest.
def bucket(start_ms, **metrics):
    count = len(next(iter(metrics.values())))
    return {
        "ts": [start_ms + 1000 * i for i in range(count)],
        **dict.fromkeys(METRICS),
        **metrics,
    }


def connection(video_at_ms=0, disconnected_ms=None):
    def moment(ms):
        return None if ms is None else EPOCH + timedelta(milliseconds=ms)

    return {
        "first_decode_at": moment(video_at_ms),
        "disconnected_at": moment(disconnected_ms),
    }


def fps(values, video_at_ms=0, disconnected_ms=None):
    return summarize_stats(
        [bucket(0, fps=values)], connection(video_at_ms, disconnected_ms)
    )


class ReadingsTest(unittest.TestCase):
    def test_nulls_are_kept_as_readings_without_a_value(self):
        _, readings = client_readings([bucket(0, fps=[60, None, 50])])
        self.assertEqual(readings["fps"], {0: 60.0, 1000: None, 2000: 50.0})

    def test_a_ts_seen_twice_keeps_the_value_over_a_null_then_the_lower_value(self):
        _, readings = client_readings(
            [bucket(0, fps=[None, 61]), bucket(0, fps=[59, 62])]
        )
        self.assertEqual(readings["fps"], {0: 59.0, 1000: 61.0})

    def test_host_rows_are_not_read(self):
        self.assertIn("source::STRING = 'client'", STATS_SQL)

    def test_no_client_rows_is_none(self):
        self.assertIsNone(summarize_stats([], connection()))


class SummaryTest(unittest.TestCase):
    def test_only_readings_from_first_decode_through_disconnect_count(self):
        summary = fps(
            [10] * 20 + [60] * 60 + [10] * 5, video_at_ms=20_000, disconnected_ms=79_000
        )
        self.assertEqual(
            (summary["fps_count"], summary["fps_sum"], summary["low_fps_count"]),
            (60, 3600.0, 0),
        )

    def test_no_video_counts_nothing(self):
        summary = fps([10] * 40, video_at_ms=None)
        self.assertEqual(
            (
                summary["fps_count"],
                summary["low_fps_count"],
                summary["longest_low_fps_run"],
            ),
            (0, 0, 0),
        )

    def test_a_good_reading_a_null_or_a_gap_over_2_s_ends_a_run(self):
        self.assertEqual(fps([10, 10, 60, 10])["longest_low_fps_run"], 2)
        self.assertEqual(fps([10, 10, None, 10, 10, 10])["longest_low_fps_run"], 3)
        gap = summarize_stats(
            [bucket(0, fps=[10, 10]), bucket(10_000, fps=[10, 10, 10])], connection()
        )
        self.assertEqual((gap["longest_low_fps_run"], gap["low_fps_count"]), (3, 5))

    def test_latency_median_skips_nulls_and_readings_outside_the_window(self):
        rows = [bucket(0, latency=[900, 10, None, 30, 20, 40, 900])]
        self.assertEqual(
            summarize_stats(rows, connection(1000, 5000))["latency_median"], 25
        )
        self.assertIsNone(summarize_stats(rows, connection(None))["latency_median"])
        self.assertEqual(
            summarize_stats([bucket(0, bitrate=[3, 1, 2, 9])], connection())[
                "bitrate_median"
            ],
            2.5,
        )

    def test_every_metric_is_counted_in_the_window(self):
        rows = [
            bucket(
                0,
                fps=[60, 60, 60],
                skipped_frames=[0, None, 2],
                encode_duration=[1, 1, 1],
            )
        ]
        summary = summarize_stats(rows, connection(1000))
        self.assertEqual(
            (
                summary["skipped_frames_count"],
                summary["encode_duration_count"],
                summary["jitter_count"],
            ),
            (1, 2, 0),
        )


if __name__ == "__main__":
    unittest.main()
