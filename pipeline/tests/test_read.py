# test_read.py: checks when a source-session snapshot needs reprocessing.
import unittest
from datetime import datetime, timezone

from pipeline.read import snapshot_changed


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        self.last_at = datetime(2026, 12, 1, tzinfo=timezone.utc)

    def test_new_session_is_processed(self):
        self.assertTrue(snapshot_changed(10, self.last_at, None))

    def test_unchanged_session_is_skipped(self):
        self.assertFalse(snapshot_changed(10, self.last_at, (10, self.last_at)))

    def test_new_event_changes_count(self):
        self.assertTrue(snapshot_changed(11, self.last_at, (10, self.last_at)))

    def test_later_event_changes_timestamp(self):
        later = datetime(2026, 12, 1, 0, 1, tzinfo=timezone.utc)
        self.assertTrue(snapshot_changed(10, later, (10, self.last_at)))


if __name__ == "__main__":
    unittest.main()
