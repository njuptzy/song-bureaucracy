"""Unit tests for migrate_formal_model_v1.py (offline, isolated temp DBs only)."""

from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import migrate_formal_model_v1 as M  # noqa: E402


def _build_mini_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT, quotation TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            attr_category TEXT, attr_officer_type TEXT, attr_grade TEXT,
            event_type TEXT, lifecycle_effect TEXT, attr_nature TEXT, attr_system TEXT,
            duty_state TEXT, change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE NormalizedTimes (timepoint_id INTEGER PRIMARY KEY, time_type TEXT, year_start INTEGER);
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER, relation_type TEXT,
            staff_quota INTEGER, staff_type TEXT, relation_subtype TEXT, staff_role TEXT,
            quota_text TEXT, quantity_kind TEXT, change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER,
            citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER
        );

        INSERT INTO Entities VALUES
            (1, '御药院', '机构', ''),
            (2, '内药局', '机构', ''),
            (3, '临安府', '机构', ''),
            (4, '司户参军厅', '机构', ''),
            (5, '内侍省寄班', '官职', ''),
            (6, '寄班祗候', '官职', ''),
            (7, '检正中书户房公事', '官职', ''),
            (8, '中书五房习学公事', '官职', ''),
            (9, '银台司封驳房', '机构', ''),
            (10, '给事中', '官职', ''),
            (11, '典事', '官职', '');

        INSERT INTO Timepoints (id, entity_id, time, event, attr_officer_type, event_type, lifecycle_effect) VALUES
            (101, 1, '至道三年', '始置', NULL, 'establish', 'activate'),
            (102, 2, '崇宁二年五月', '改名内药局', NULL, 'rename', 'attest'),
            (103, 3, '宋代', '州治', NULL, 'record', 'attest'),
            (104, 4, '宋代', '属厅', NULL, 'record', 'attest'),
            (105, 5, '宋初', '寄班', '寄禄阶官', 'record', 'preserve'),
            (106, 6, '宋初', '祗候', '差遣官', 'record', 'preserve'),
            (107, 7, '熙宁', '创置', '差遣官', 'establish', 'activate'),
            (108, 8, '熙宁', '习学', '职事官', 'establish', 'activate'),
            (109, 9, '元丰五年', '罢归给事中', NULL, 'abolish', 'deactivate'),
            (110, 10, '元丰五年', '领封驳事', '职事官', 'duty_transfer', 'attest'),
            (111, 11, '元丰', '典事八人', '吏人', 'record', 'preserve');

        INSERT INTO NormalizedTimes VALUES
            (101, 'exact', 997), (102, 'exact', 1103), (103, 'bounded', 960),
            (104, 'bounded', 960), (109, 'exact', 1082), (110, 'exact', 1082);

        INSERT INTO Relationships (id, subject_id, object_id, relation_type, staff_quota, staff_type, relation_subtype, staff_role, quota_text, quantity_kind, change_type) VALUES
            (1, 101, 102, '前后演变', NULL, NULL, '演变·改称', NULL, NULL, NULL, '改名'),
            (2, 103, 104, '编制隶属', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
            (3, 105, 106, '编制隶属', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
            (4, 107, 108, '编制隶属', 1, NULL, NULL, NULL, '一人', 'individual', NULL),
            (5, 109, 110, '前后演变', NULL, NULL, '职掌·移交', NULL, NULL, NULL, NULL),
            (6, 101, 111, '编制隶属', NULL, '吏', NULL, '吏人', '四至五人', 'individual', NULL);

        INSERT INTO Citations VALUES
            (1, 'Timepoints', 101, '御药院·第70页', '宋至道三年始置', '', 0),
            (2, 'Timepoints', 102, '《宋会要·职官》19之14', '仍改名内药局', '', 0);
    """)
    conn.commit()
    conn.close()


class TestFormalModelMigration(unittest.TestCase):
    def test_parsers(self) -> None:
        self.assertEqual(M.parse_quota_bounds(None, "四至五人"), (4, 5))
        self.assertEqual(M.parse_quota_bounds(None, "二人或三人"), (2, 3))
        self.assertEqual(M.parse_quota_bounds(4, "四人"), (4, 4))
        self.assertEqual(M.parse_quota_bounds(None, "无常员"), (None, None))
        self.assertEqual(M.infer_staff_group("吏人", "吏", "典事"), "clerk")
        self.assertEqual(M.infer_staff_group("兵匠", "工匠", "作坊工匠"), "artisan")
        self.assertEqual(M.infer_officer_class("寄禄阶官", None, None), "jilu")
        self.assertEqual(M.infer_source_tier("《宋会要·职官》19之14"), "primary_source")
        self.assertEqual(M.infer_source_tier("御药院·第70页"), "dictionary")

    def test_migration_is_idempotent_and_cleans_dirty_edges(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "test.db"
            _build_mini_db(db)

            res1 = M.migrate_database(db, create_backup=True)
            self.assertEqual(res1["integrity_check"], ["ok"])
            self.assertEqual(res1["remaining_invalid_staff_edges"], 0)
            self.assertTrue(Path(res1["backup_path"]).exists())
            self.assertEqual(res1["dirty_edges_fixed"]["inst_inst_staff_to_hierarchy"], 1)
            self.assertEqual(res1["dirty_edges_fixed"]["off_off_staff_to_collective"], 1)
            self.assertEqual(res1["dirty_edges_fixed"]["off_off_staff_to_hierarchy"], 1)
            self.assertEqual(res1["conflicts_logged"], 1)
            self.assertEqual(res1["canonical_entity_links"], 1)

            conn = sqlite3.connect(db)
            # 御药院(1) & 内药局(2) merged under canonical_entity_id=1
            self.assertEqual(conn.execute("SELECT canonical_entity_id FROM Entities WHERE id=2").fetchone()[0], 1)
            # R2 inst->inst became 上下级机构; R3 寄班 became 统称与实例; R4 became 官职上下级
            self.assertEqual(conn.execute("SELECT relation_type FROM Relationships WHERE id=2").fetchone()[0], "上下级机构")
            self.assertEqual(conn.execute("SELECT relation_type FROM Relationships WHERE id=3").fetchone()[0], "统称与实例")
            self.assertEqual(conn.execute("SELECT relation_type FROM Relationships WHERE id=4").fetchone()[0], "官职上下级")
            # R6 clerk & range quota parsed
            self.assertEqual(conn.execute("SELECT staff_group, quota_min, quota_max FROM Relationships WHERE id=6").fetchone(), ("clerk", 4, 5))
            # Citations tiered
            self.assertEqual(conn.execute("SELECT source_tier FROM Citations WHERE id=1").fetchone()[0], "dictionary")
            self.assertEqual(conn.execute("SELECT source_tier FROM Citations WHERE id=2").fetchone()[0], "primary_source")
            conn.close()

            # Second run must be completely idempotent (0 new changes/conflicts)
            res2 = M.migrate_database(db, create_backup=False)
            self.assertEqual(res2["added_columns"], [])
            self.assertEqual(res2["created_tables"], [])
            self.assertEqual(res2["conflicts_logged"], 0)
            self.assertEqual(res2["dirty_edges_fixed"], {})


if __name__ == "__main__":
    unittest.main()
