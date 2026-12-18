"""Timepoints / Relationships 规范变化字段迁移脚本单测（仅使用临时 SQLite 库）。"""

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"
sys.path.insert(0, str(MIGRATIONS_DIR))

import migrate_institution_changes as M  # noqa: E402


def create_sample_db(db_path: Path) -> None:
    conn = sqlite3.connect(str(db_path))
    conn.executescript("""
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            event_type TEXT, lifecycle_effect TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER,
            relation_type TEXT, relation_subtype TEXT
        );
        CREATE TABLE InstitutionChanges (id INTEGER PRIMARY KEY);
        INSERT INTO Entities VALUES (1, '太府寺', '机构'), (2, '左藏库', '机构'), (3, '太府卿', '官职');
        INSERT INTO Timepoints VALUES
            (10, 1, '建隆元年', '始置太府寺', 'establish', 'activate'),
            (11, 2, '元丰五年', '增置监官一员', 'staffing_change', 'preserve'),
            (12, 2, '淳化三年', '分置右藏库', 'split', 'preserve'),
            (13, 3, '建隆元年', '始置太府卿', 'establish', 'activate');
        INSERT INTO Relationships VALUES
            (100, 10, 12, '前后演变', NULL),
            (101, 10, 11, '兼管', NULL),
            (102, 10, 13, '编制隶属', NULL);
    """)
    conn.commit()
    conn.close()


class MigrateInstitutionChangesFieldsTest(unittest.TestCase):
    def test_adds_columns_drops_extra_table_and_updates_in_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            db_path = tmp_dir / "entries.db"
            backup_path = tmp_dir / "entries.backup.db"
            batch_path = tmp_dir / "batch.json"
            create_sample_db(db_path)
            batch_path.write_text(json.dumps({
                "timepoints": {
                    "12": {
                        "time": "淳化三年",
                        "summary": "分置右藏库",
                        "kind": "split",
                        "actions": [
                            {"type": "分出独立机构", "participants": ["左藏库", "右藏库"]},
                            {"type": "改隶", "participants": ["右藏库"]},
                        ],
                    }
                },
                "relations": [{
                    "id": 100,
                    "source": 1,
                    "target": 2,
                    "sourcePoint": 10,
                    "targetPoint": 12,
                    "sourceTime": "建隆元年",
                    "targetTime": "淳化三年",
                    "actions": [{"type": "改为兼领", "participants": ["左藏库"]}],
                }],
            }, ensure_ascii=False), encoding="utf-8")

            res = M.migrate(db_path, batch_path, backup_path=backup_path, dry_run=False)
            self.assertTrue(backup_path.exists())
            self.assertTrue(res["dropped_extra_table"])
            self.assertEqual(res["integrity_check"], "ok")
            self.assertEqual(res["foreign_key_violations"], 0)
            self.assertEqual(res["updated_timepoints"], 3)
            self.assertEqual(res["updated_relationships"], 2)

            conn = sqlite3.connect(str(db_path))
            # 确认多余表已清理，原表名不变
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertNotIn("InstitutionChanges", tables)
            self.assertIn("Timepoints", tables)
            self.assertIn("Relationships", tables)

            tps = conn.execute("""
                SELECT id, event_type, change_group, change_type, change_review_status
                FROM Timepoints ORDER BY id
            """).fetchall()
            self.assertEqual(tps, [
                (10, "establish", "存废变化", "始置", "已归类"),
                (11, "staffing_change", "编制变化", "未细分", "未判定"),
                (12, "split", "分拆、隶属变化", "分出独立机构、改隶", "已归类"),
                (13, "establish", None, None, None),
            ])
            rels = conn.execute("""
                SELECT id, relation_type, change_group, change_type, change_review_status
                FROM Relationships ORDER BY id
            """).fetchall()
            self.assertEqual(rels, [
                (100, "前后演变", "编制变化", "改为兼领", "已归类"),
                (101, "兼管", "隶属变化", "多头统属／兼管", "已归类"),
                (102, "编制隶属", None, None, None),
            ])
            conn.close()

    def test_preserves_classifications_and_rejects_a_missing_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "entries.db"
            create_sample_db(db_path)
            with self.assertRaises(FileNotFoundError):
                M.migrate(db_path, root / "missing.json", backup_path=root / "unused.db")
            self.assertFalse((root / "unused.db").exists())
            M.migrate(db_path, backup_path=root / "initial.db")
            with sqlite3.connect(db_path) as conn:
                conn.execute("UPDATE Timepoints SET change_type='改置' WHERE id=12")
                conn.execute("UPDATE Relationships SET change_type='改名' WHERE id=100")
            result = M.migrate(db_path, backup_path=root / "second.db")
            self.assertEqual((result["updated_timepoints"], result["updated_relationships"]), (0, 0))
            with sqlite3.connect(db_path) as conn:
                self.assertEqual(conn.execute("SELECT change_type FROM Timepoints WHERE id=12").fetchone()[0], "改置")
                self.assertEqual(conn.execute("SELECT change_type FROM Relationships WHERE id=100").fetchone()[0], "改名")

    def test_failed_integrity_check_rolls_back_schema_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "entries.db"
            create_sample_db(db_path)
            with sqlite3.connect(db_path) as conn:
                conn.executescript("""
                    CREATE TABLE BadReference (id REFERENCES Entities(id));
                    INSERT INTO BadReference VALUES (999);
                """)
            with self.assertRaisesRegex(RuntimeError, "数据库校验未通过"):
                M.migrate(db_path, backup_path=root / "before.db")
            with sqlite3.connect(db_path) as conn:
                self.assertIsNotNone(conn.execute("SELECT name FROM sqlite_master WHERE name='InstitutionChanges'").fetchone())
                self.assertFalse(conn.execute("SELECT name FROM pragma_table_info('Timepoints') WHERE name='change_type'").fetchall())


if __name__ == "__main__":
    unittest.main()
