"""Offline unit tests for deduplicate_relationships.py (0 writes to formal DB)."""

from __future__ import annotations

import json
import sqlite3
import sys
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import deduplicate_relationships as DR  # noqa: E402


def _make_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript("""
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL REFERENCES Entities(id),
            time TEXT, event TEXT, prev_id INTEGER REFERENCES Timepoints(id),
            succ_id INTEGER REFERENCES Timepoints(id), event_type TEXT
        );
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
            time_type TEXT NOT NULL, year_start INTEGER, year_end INTEGER,
            month INTEGER, day INTEGER
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY,
            subject_id INTEGER NOT NULL REFERENCES Timepoints(id),
            object_id INTEGER NOT NULL REFERENCES Timepoints(id),
            relation_type TEXT, relation_subtype TEXT, change_type TEXT,
            staff_quota INTEGER, staff_type TEXT, staff_role TEXT,
            quota_text TEXT, quantity_kind TEXT, control_mode TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
            citation TEXT, quotation TEXT
        );
        CREATE TABLE TimelineEvents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key TEXT NOT NULL UNIQUE,
            entity_id INTEGER NOT NULL,
            source_record_ids TEXT NOT NULL,
            event_evidence_ids TEXT NOT NULL
        );
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            duty_id INTEGER NOT NULL,
            holder_timepoint_id INTEGER REFERENCES Timepoints(id),
            holder_entity_id INTEGER NOT NULL,
            edge_action TEXT NOT NULL,
            citation_id INTEGER REFERENCES Citations(id)
        );
        CREATE TABLE BuildRecords (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
            source_entry TEXT NOT NULL, decision TEXT NOT NULL
        );
    """)
    return conn


class TestDeduplicateRelationships(unittest.TestCase):
    def test_merges_coarse_and_fine_duplicate_preserves_citations_and_splices_chain(self) -> None:
        conn = _make_db()
        conn.executescript("""
            INSERT INTO Entities VALUES (1, '在京榷货务', '机构'), (2, '在京市易西务下界', '机构');
            -- 链表: TP100 -> TP101(粗粒度七月) -> TP102(细粒度七月五日)
            INSERT INTO Timepoints VALUES (100, 1, '北宋太祖朝', '始置', NULL, NULL, 'establish');
            INSERT INTO Timepoints VALUES (101, 1, '北宋熙宁五年七月', '改为市易西务下界', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (102, 1, '北宋熙宁五年七月五日', '改为在京市易西务下界', NULL, NULL, 'reorganize');
            UPDATE Timepoints SET succ_id=101 WHERE id=100;
            UPDATE Timepoints SET prev_id=100, succ_id=102 WHERE id=101;
            UPDATE Timepoints SET prev_id=101 WHERE id=102;
            INSERT INTO Timepoints VALUES (201, 2, '北宋熙宁五年七月', '由在京榷货务改置', NULL, NULL, 'reorganize');
            INSERT INTO Timepoints VALUES (202, 2, '北宋熙宁五年七月五日', '由在京榷货务改置并入市易务', NULL, NULL, 'reorganize');

            INSERT INTO NormalizedTimes VALUES (100, 'bounded', 960, 976, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (101, 'exact', 1072, 1072, 7, NULL);
            INSERT INTO NormalizedTimes VALUES (102, 'exact', 1072, 1072, 7, 5);
            INSERT INTO NormalizedTimes VALUES (201, 'exact', 1072, 1072, 7, NULL);
            INSERT INTO NormalizedTimes VALUES (202, 'exact', 1072, 1072, 7, 5);

            INSERT INTO Relationships VALUES (1836, 101, 201, '前后演变', '演变·改置', '改置', NULL, NULL, NULL, NULL, NULL, NULL);
            INSERT INTO Relationships VALUES (5635, 102, 202, '前后演变', '演变·改置', '改置', NULL, NULL, NULL, NULL, NULL, NULL);

            INSERT INTO Citations VALUES (1, 'Relationships', 1836, '《辞典》p206', '熙宁五年七月，改为市易西务下界。');
            INSERT INTO Citations VALUES (2, 'Relationships', 5635, '《辞典》p371', '熙宁五年七月五日，改榷货务为市易务下界。');
            INSERT INTO Citations VALUES (3, 'Timepoints', 101, '《辞典》p206', '熙宁五年七月，改为市易西务下界。');
            INSERT INTO Citations VALUES (4, 'Timepoints', 102, '《辞典》p371', '熙宁五年七月五日，改榷货务为市易务下界。');

            INSERT INTO TimelineEvents VALUES (1, 'R1836', 1, '[{"id": 1836, "table": "Relationships"}, {"id": 101, "table": "Timepoints"}]', '[1]');
            INSERT INTO TimelineEvents VALUES (2, 'R5635', 1, '[{"id": 5635, "table": "Relationships"}, {"id": 102, "table": "Timepoints"}]', '[2]');
            INSERT INTO TimelineEvents VALUES (3, 'T101', 1, '[{"id": 101, "table": "Timepoints"}]', '[3]');
            INSERT INTO TimelineEvents VALUES (4, 'T102', 1, '[{"id": 102, "table": "Timepoints"}]', '[4]');
            INSERT INTO BuildRecords VALUES (1, 'Relationships', 1836, '在京榷货务', 'insert');
        """)

        stats = DR.deduplicate_relationships(conn)
        self.assertEqual(stats["clusters_found"], 1)
        self.assertEqual(stats["relationships_deleted"], 1)
        self.assertEqual(stats["timepoints_merged"], 2)

        # R5635 (更细日期七月五日) 保留，R1836 删除
        rids = [r[0] for r in conn.execute("SELECT id FROM Relationships")]
        self.assertEqual(rids, [5635])

        # 两条异源引文全部完整保留在 R5635 和 TP102 上
        rcits = [r[0] for r in conn.execute("SELECT citation FROM Citations WHERE target_table='Relationships' AND target_id=5635 ORDER BY id")]
        self.assertEqual(rcits, ["《辞典》p206", "《辞典》p371"])
        tcits = [r[0] for r in conn.execute("SELECT citation FROM Citations WHERE target_table='Timepoints' AND target_id=102 ORDER BY id")]
        self.assertEqual(tcits, ["《辞典》p206", "《辞典》p371"])

        # prev_id / succ_id 链表已无缝拼接: TP100 <-> TP102
        self.assertEqual(conn.execute("SELECT succ_id FROM Timepoints WHERE id=100").fetchone()[0], 102)
        self.assertEqual(conn.execute("SELECT prev_id FROM Timepoints WHERE id=102").fetchone()[0], 100)

        # TimelineEvents 已合并证据且删除冗余行
        te_r = conn.execute("SELECT event_evidence_ids FROM TimelineEvents WHERE source_key='R5635'").fetchone()
        self.assertEqual(json.loads(te_r[0]), [2, 1])
        self.assertIsNone(conn.execute("SELECT id FROM TimelineEvents WHERE source_key='R1836'").fetchone())
        self.assertIsNone(conn.execute("SELECT id FROM TimelineEvents WHERE source_key='T101'").fetchone())

        # 外键、完整性和幂等性验证
        self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(conn.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
        stats2 = DR.deduplicate_relationships(conn)
        self.assertEqual(stats2["clusters_found"], 0)
        self.assertEqual(stats2["relationships_deleted"], 0)
        conn.close()

    def test_guards_protect_distinct_dates_directions_and_same_year_staff_events(self) -> None:
        conn = _make_db()
        conn.executescript("""
            INSERT INTO Entities VALUES
                (10, '阁门通事舍人', '官职'), (11, '阁门宣赞舍人', '官职'),
                (20, '太医局', '机构'), (21, '大方脉科', '机构'),
                (30, '翰林图画院', '机构'), (31, '翰林图画院艺学', '官职'),
                (40, '宣德郎', '官职'), (41, '宣教郎', '官职');

            -- 1. 政和六年八月 vs 八月二日 (应合并) vs 七月二日 (史源异说，绝不可合并)
            INSERT INTO Timepoints VALUES (301, 10, '北宋政和六年八月', '改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (302, 11, '北宋政和六年八月', '改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (303, 10, '北宋政和六年八月二日', '改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (304, 11, '北宋政和六年八月二日', '改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (305, 10, '北宋政和六年七月二日', '改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (306, 11, '北宋政和六年七月二日', '改名', NULL, NULL, 'rename');
            INSERT INTO NormalizedTimes VALUES
                (301, 'exact', 1116, 1116, 8, NULL), (302, 'exact', 1116, 1116, 8, NULL),
                (303, 'exact', 1116, 1116, 8, 2),    (304, 'exact', 1116, 1116, 8, 2),
                (305, 'exact', 1116, 1116, 7, 2),    (306, 'exact', 1116, 1116, 7, 2);
            INSERT INTO Relationships VALUES
                (1, 301, 302, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL),
                (2, 303, 304, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL),
                (3, 305, 306, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL);

            -- 2. 太医局隆兴元年(原额) vs 隆兴元年八月十四日(减半) 上下级机构边：绝不可合并
            INSERT INTO Timepoints VALUES (401, 20, '南宋隆兴元年', '学生二百九十人', NULL, NULL, 'record');
            INSERT INTO Timepoints VALUES (402, 21, '南宋隆兴元年', '学生额120人', NULL, NULL, 'record');
            INSERT INTO Timepoints VALUES (403, 20, '南宋隆兴元年八月十四日', '名额减半', NULL, NULL, 'staffing_change');
            INSERT INTO Timepoints VALUES (404, 21, '南宋隆兴元年八月十四日', '以实有三十四人为额', NULL, NULL, 'staffing_change');
            INSERT INTO NormalizedTimes VALUES
                (401, 'exact', 1163, 1163, NULL, NULL), (402, 'exact', 1163, 1163, NULL, NULL),
                (403, 'exact', 1163, 1163, 8, 14),      (404, 'exact', 1163, 1163, 8, 14);
            INSERT INTO Relationships VALUES
                (4, 401, 402, '上下级机构', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
                (5, 403, 404, '上下级机构', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);

            -- 3. 熙宁二年十一月以前 vs 熙宁二年十一月以后：方向词相反，绝不可合并
            INSERT INTO Timepoints VALUES (501, 30, '北宋雍熙元年', '始置', NULL, NULL, 'establish');
            INSERT INTO Timepoints VALUES (502, 31, '北宋熙宁二年十一月以前', '无递迁', NULL, NULL, 'record');
            INSERT INTO Timepoints VALUES (503, 31, '北宋熙宁二年十一月以后', '经试迁补', NULL, NULL, 'record');
            INSERT INTO NormalizedTimes VALUES
                (501, 'exact', 984, 984, NULL, NULL),
                (502, 'exact', 1069, 1069, 11, NULL),
                (503, 'exact', 1069, 1069, 11, NULL);
            INSERT INTO Relationships VALUES
                (6, 501, 502, '编制隶属', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL),
                (7, 501, 503, '编制隶属', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL);

            -- 4. 政和年间(bounded 1111-1118) vs 政和四年九月一日(exact 1114.9.1)：应合并并保留 exact
            INSERT INTO Timepoints VALUES (601, 40, '北宋徽宗政和年间', '改名宣教郎', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (602, 41, '北宋徽宗政和年间', '由宣德郎改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (603, 40, '北宋徽宗政和四年九月一日', '避宣德门改名', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (604, 41, '北宋徽宗政和四年九月一日', '由宣德郎改名', NULL, NULL, 'rename');
            INSERT INTO NormalizedTimes VALUES
                (601, 'bounded', 1111, 1118, NULL, NULL), (602, 'bounded', 1111, 1118, NULL, NULL),
                (603, 'exact', 1114, 1114, 9, 1),         (604, 'exact', 1114, 1114, 9, 1);
            INSERT INTO Relationships VALUES
                (8, 601, 602, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL),
                (9, 603, 604, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL);

            -- 5. 非变化(叙迁制度 bounded 960-1127) vs 演变·改称(靖康元年 1126)：绝不可合并
            INSERT INTO Entities VALUES (50, '左侍禁', '官职'), (51, '西头供奉官', '官职');
            INSERT INTO Timepoints VALUES (701, 50, '北宋叙迁制度', '叙迁转西头供奉官', NULL, NULL, 'record');
            INSERT INTO Timepoints VALUES (702, 51, '北宋叙迁制度', '叙迁', NULL, NULL, 'record');
            INSERT INTO Timepoints VALUES (703, 50, '北宋钦宗靖康元年', '复称', NULL, NULL, 'rename');
            INSERT INTO Timepoints VALUES (704, 51, '北宋钦宗靖康元年', '复旧称', NULL, NULL, 'rename');
            INSERT INTO NormalizedTimes VALUES
                (701, 'bounded', 960, 1127, NULL, NULL), (702, 'bounded', 960, 1127, NULL, NULL),
                (703, 'exact', 1126, 1126, NULL, NULL),  (704, 'exact', 1126, 1126, NULL, NULL);
            INSERT INTO Relationships VALUES
                (10, 701, 702, '前后演变', NULL, '非变化', NULL, NULL, NULL, NULL, NULL, NULL),
                (11, 703, 704, '前后演变', '演变·改称', '官职改称', NULL, NULL, NULL, NULL, NULL, NULL);
        """)

        stats = DR.deduplicate_relationships(conn)
        rids = sorted(r[0] for r in conn.execute("SELECT id FROM Relationships"))
        # R1 并入 R2；R3(七月二日)、R4/R5(太医局两事件)、R6/R7(以前/以后)、R10/R11(非变化 vs 改称) 均保留；R8 并入 R9
        self.assertEqual(rids, [2, 3, 4, 5, 6, 7, 9, 10, 11])
        self.assertEqual(stats["relationships_deleted"], 2)
        self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
        conn.close()


if __name__ == "__main__":
    unittest.main()
