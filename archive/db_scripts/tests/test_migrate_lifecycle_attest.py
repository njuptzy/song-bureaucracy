import sys
from pathlib import Path as _Path

_MIGRATIONS_DIR = _Path(__file__).resolve().parents[1] / "migrations"
if str(_MIGRATIONS_DIR) not in sys.path:
    sys.path.insert(0, str(_MIGRATIONS_DIR))
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path

from migrate_lifecycle_attest import backup, migrate

# 与正式结果库一致的 Timepoints 建表语句（仅用于临时库）。
TIMEPOINTS_SQL = """CREATE TABLE IF NOT EXISTS "Timepoints" (id INTEGER PRIMARY KEY AUTOINCREMENT, entity_id INTEGER NOT NULL, time TEXT, event TEXT, prev_id INTEGER, succ_id INTEGER, attr_category TEXT, attr_officer_type TEXT, attr_grade TEXT, quotation TEXT, event_type TEXT NOT NULL DEFAULT 'record' CHECK(event_type IN ('establish','restore','abolish','rename','reorganize','merge','split','incorporate','duty_transfer','affiliation_change','staffing_change','record')), lifecycle_effect TEXT NOT NULL DEFAULT 'preserve' CHECK(lifecycle_effect IN ('activate','preserve','deactivate','ignore')), attr_nature TEXT, attr_system TEXT, FOREIGN KEY (entity_id) REFERENCES Entities(id), FOREIGN KEY (prev_id) REFERENCES Timepoints(id), FOREIGN KEY (succ_id) REFERENCES Timepoints(id))"""


def _make_db(path: Path) -> None:
    with closing(sqlite3.connect(path)) as c, c:
        c.execute("CREATE TABLE Entities(id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT)")
        c.execute(TIMEPOINTS_SQL)
        c.execute('CREATE INDEX "idx_song_timepoints_entity" ON "Timepoints" ("entity_id")')
        c.execute("CREATE TABLE Relationships(id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES Timepoints(id), object_id INTEGER NOT NULL REFERENCES Timepoints(id), relation_type TEXT)")
        c.execute("INSERT INTO Entities VALUES(183,'详定一司敕令所','机构')")
        c.execute("INSERT INTO Timepoints(id,entity_id,time,event,event_type,lifecycle_effect) VALUES(385,183,'北宋熙宁间','审定诸司所编敕','record','preserve')")
        c.execute("INSERT INTO Timepoints(id,entity_id,time,event,event_type,lifecycle_effect) VALUES(388,183,'南宋乾道六年','复置','restore','activate')")
        c.execute("INSERT INTO Relationships VALUES(1,385,388,'前后演变')")


class MigrateLifecycleAttestTests(unittest.TestCase):
    def test_rebuild_allows_attest_and_keeps_rows_indexes_and_other_checks(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "entries.db"
            _make_db(db)
            with closing(sqlite3.connect(db)) as c, self.assertRaises(sqlite3.IntegrityError):
                c.execute("UPDATE Timepoints SET lifecycle_effect='attest' WHERE id=385")
            before = sqlite3.connect(db).execute("SELECT * FROM Timepoints ORDER BY id").fetchall()

            self.assertTrue(migrate(db))

            with closing(sqlite3.connect(db)) as c:
                self.assertEqual(c.execute("SELECT * FROM Timepoints ORDER BY id").fetchall(), before)
                self.assertEqual(
                    c.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='Timepoints'").fetchall(),
                    [("idx_song_timepoints_entity",)],
                )
                c.execute("UPDATE Timepoints SET lifecycle_effect='attest' WHERE id=385")
                with self.assertRaises(sqlite3.IntegrityError):
                    c.execute("UPDATE Timepoints SET lifecycle_effect='unknown' WHERE id=385")
                with self.assertRaises(sqlite3.IntegrityError):
                    c.execute("UPDATE Timepoints SET event_type='unknown' WHERE id=385")
                self.assertEqual(c.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                self.assertEqual(c.execute("PRAGMA foreign_key_check").fetchall(), [])

            # 再次运行只核对，不重复重建。
            self.assertFalse(migrate(db))

    def test_backup_refuses_to_overwrite_and_copies_content(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "entries.db"
            target = Path(folder) / "backup" / "entries.db"
            _make_db(db)
            backup(db, target)
            with closing(sqlite3.connect(target)) as c:
                self.assertEqual(c.execute("SELECT count(*) FROM Timepoints").fetchone()[0], 2)
            with self.assertRaises(SystemExit):
                backup(db, target)


if __name__ == "__main__":
    unittest.main()
