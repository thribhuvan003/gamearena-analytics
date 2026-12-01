# test_read.py (just test): checks pipeline/read.py snapshot_changed, which decides when a session is processed again; no database needed.

import unittest
from datetime import datetime, timezone

from pipeline.read import snapshot_changed


class SnapshotTest(unittest.TestCase):
    def setUp(self):   # A fixed newest-event time. Called before each test
        self.last_at = datetime(2026, 12, 1, tzinfo=timezone.utc)

    def test_new_session_is_processed(self):   # A session never processed is processed. Run by just test
        self.assertTrue(snapshot_changed(10, self.last_at, None))

    def test_unchanged_session_is_skipped(self):   # Same count and newest time: skipped. Run by just test
        self.assertFalse(snapshot_changed(10, self.last_at, (10, self.last_at)))

    def test_new_event_changes_count(self):   # One more event: processed. Run by just test
        self.assertTrue(snapshot_changed(11, self.last_at, (10, self.last_at)))

    def test_later_event_changes_timestamp(self):   # Newer last event, same count: processed. Run by just test
        later = datetime(2026, 12, 1, 0, 1, tzinfo=timezone.utc)
        self.assertTrue(snapshot_changed(10, later, (10, self.last_at)))


if __name__ == "__main__":
    unittest.main()
