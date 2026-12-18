"""archive_unused_tables.py 单元测试（仅使用临时 SQLite 库）。"""

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"
sys.path.insert(0, str(MIGRATIONS_DIR))

import archive_unused_tables as A  # noqa: E402


class ArchiveUnusedTablesTest(unittest.TestCase):
    def test_archives_three_tables_drops_them_and_keeps_core_intact(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            entries = tmp_dir / "entries.db"
            archive = tmp_dir / "archive.db"
            backup = tmp_dir / "backup.db"

            conn = sqlite3.connect(str(entries))
            conn.executescript("""
                CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT);
                CREATE TABLE CitationsArchive (archive_id INTEGER PRIMARY KEY, note TEXT);
                CREATE TABLE QuotationArchive (id INTEGER PRIMARY KEY, quotation TEXT);
                CREATE TABLE EventTypeJudgments (timepoint_id INTEGER PRIMARY KEY, reason TEXT);
                INSERT INTO Entities VALUES (1, '太府寺');
                INSERT INTO CitationsArchive VALUES (1, 'old1'), (2, 'old2');
                INSERT INTO QuotationArchive VALUES (10, 'q1');
                INSERT INTO EventTypeJudgments VALUES (100, 'r1');
            """)
            conn.commit()
            conn.close()

            res = A.archive_and_clean(entries, archive, backup_path=backup, dry_run=False)
            self.assertTrue(backup.exists())
            self.assertTrue(archive.exists())
            self.assertEqual(res["archive_integrity"], "ok")
            self.assertEqual(res["main_integrity"], "ok")
            self.assertEqual(res["foreign_key_violations"], 0)
            self.assertEqual(res["archived_tables"], {
                "CitationsArchive": 2,
                "QuotationArchive": 1,
                "EventTypeJudgments": 1,
            })

            main_db = sqlite3.connect(str(entries))
            main_tables = {r[0] for r in main_db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertEqual(main_tables, {"Entities"})
            self.assertEqual(main_db.execute("SELECT COUNT(*) FROM Entities").fetchone()[0], 1)
            main_db.close()

            arc_db = sqlite3.connect(str(archive))
            self.assertEqual(arc_db.execute("SELECT COUNT(*) FROM CitationsArchive").fetchone()[0], 2)
            self.assertEqual(arc_db.execute("SELECT COUNT(*) FROM QuotationArchive").fetchone()[0], 1)
            self.assertEqual(arc_db.execute("SELECT COUNT(*) FROM EventTypeJudgments").fetchone()[0], 1)
            arc_db.close()


if __name__ == "__main__":
    unittest.main()
