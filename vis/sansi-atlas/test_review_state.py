import tempfile
import unittest
from pathlib import Path

from review_state import ReviewStore


class ReviewStoreTests(unittest.TestCase):
    def test_independent_dataset_scoped_record_marks(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            state = folder / "reviewed.sqlite"
            first = ReviewStore(folder / "first.db", state)
            second = ReviewStore(folder / "second.db", state)
            first.set_checked("R633", True)
            first.set_checked("V16401", True)
            self.assertEqual(first.keys(), ["R633", "V16401"])
            self.assertEqual(second.keys(), [])
            first.set_checked("R633", False)
            self.assertEqual(first.keys(), ["V16401"])
            with self.assertRaises(ValueError):
                first.set_checked("R633; DROP TABLE", True)
            with self.assertRaises(ValueError):
                first.set_checked("R633", "true")


if __name__ == "__main__":
    unittest.main()
