from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "archive/db_scripts/migrations"))
import migrate_duty_state as MIGRATION  # noqa: E402


def make_db(path: Path) -> None:
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.executescript(
            """
            CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT);
            CREATE TABLE Timepoints (
                id INTEGER PRIMARY KEY,
                entity_id INTEGER NOT NULL REFERENCES Entities(id),
                time TEXT,
                event TEXT,
                event_type TEXT NOT NULL DEFAULT 'record',
                lifecycle_effect TEXT NOT NULL DEFAULT 'preserve'
            );
            CREATE TABLE TimepointFacts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timepoint_id INTEGER NOT NULL REFERENCES Timepoints(id),
                fact_type TEXT NOT NULL CHECK(fact_type IN ('duty','appointment')),
                content TEXT NOT NULL,
                holder TEXT,
                held_office TEXT,
                ref_entity_id INTEGER REFERENCES Entities(id),
                raw_time TEXT,
                quotation TEXT NOT NULL
            );
            CREATE INDEX idx_timepoint_facts_tp ON TimepointFacts(timepoint_id);
            INSERT INTO Entities VALUES (1, '太常寺', '机构'), (2, '度支司', '机构'), (3, '太常卿', '官职');
            INSERT INTO Timepoints VALUES
                (10, 1, '崇宁四年', '专掌礼', 'record', 'preserve'),
                (11, 1, '元丰新制', '多职掌', 'record', 'preserve'),
                (20, 2, '宋前期', '无所掌', 'record', 'preserve'),
                (30, 3, '宋初', '掌礼乐', 'record', 'preserve');
            INSERT INTO TimepointFacts (id, timepoint_id, fact_type, content, quotation) VALUES
                (1, 10, 'duty', '专掌礼', '崇宁四年专掌礼。'),
                (2, 11, 'duty', '掌礼乐', '掌礼乐。'),
                (3, 11, 'duty', '掌祭祀', '掌祭祀。'),
                (4, 20, 'duty', '无所掌，事归三司', '宋前期无所掌，事归三司。'),
                (5, 30, 'duty', '掌礼乐之事', '掌礼乐之事。');
            """
        )


class MigrateDutyStateTest(unittest.TestCase):
    def test_migrate_adds_column_widens_fact_type_and_backfills_only_clean_single_org_duty(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "entries.db"
            make_db(db)

            result = MIGRATION.migrate(db)
            self.assertTrue(result["added_duty_state_col"])
            self.assertTrue(result["rebuilt_timepoint_facts"])
            self.assertEqual(result["backfilled_full"], 1)
            self.assertEqual(result["clean_org_duty_timepoints"], 1)
            self.assertEqual(result["flagged_org_duty_timepoints"], 1)
            self.assertEqual(result["multi_org_duty_timepoints"], 1)

            with closing(sqlite3.connect(db)) as conn:
                states = dict(conn.execute("SELECT id, duty_state FROM Timepoints").fetchall())
                self.assertEqual(states, {10: "full", 11: None, 20: None, 30: None})

                # duty_holder is now accepted
                conn.execute(
                    "INSERT INTO TimepointFacts(timepoint_id, fact_type, content, ref_entity_id, quotation) "
                    "VALUES (20, 'duty_holder', '度支事务', 1, '事归三司')"
                )
                # invalid duty_state is rejected
                with self.assertRaises(sqlite3.IntegrityError):
                    conn.execute("UPDATE Timepoints SET duty_state='invalid' WHERE id=10")
                # index preserved
                indexes = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='TimepointFacts'")]
                self.assertIn("idx_timepoint_facts_tp", indexes)

            # Idempotent second run
            again = MIGRATION.migrate(db)
            self.assertFalse(again["added_duty_state_col"])
            self.assertFalse(again["rebuilt_timepoint_facts"])
            self.assertEqual(again["backfilled_full"], 0)


if __name__ == "__main__":
    unittest.main()
