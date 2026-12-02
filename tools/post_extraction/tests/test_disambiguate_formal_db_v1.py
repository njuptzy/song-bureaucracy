import sqlite3
import tempfile
import unittest
from pathlib import Path

from tools.post_extraction import disambiguate_formal_db_v1 as D


def _build_fixture_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE Entities (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            type TEXT NOT NULL
        );
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER NOT NULL REFERENCES Entities(id),
            time TEXT,
            event TEXT,
            event_type TEXT NOT NULL DEFAULT 'record',
            lifecycle_effect TEXT NOT NULL DEFAULT 'preserve',
            duty_state TEXT,
            change_group TEXT,
            change_type TEXT,
            change_review_status TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            subject_id INTEGER NOT NULL REFERENCES Timepoints(id),
            object_id INTEGER NOT NULL REFERENCES Timepoints(id),
            relation_type TEXT,
            staff_quota INTEGER,
            staff_type TEXT,
            relation_subtype TEXT,
            staff_role TEXT,
            quota_text TEXT,
            quantity_kind TEXT,
            change_group TEXT,
            change_type TEXT,
            change_review_status TEXT,
            edge_action TEXT,
            quota_min INTEGER,
            quota_max INTEGER,
            quota_scope TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            citation TEXT,
            quotation TEXT,
            source_tier TEXT,
            source_doc_id INTEGER
        );
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY,
            raw_time TEXT NOT NULL,
            year_start INTEGER,
            year_end INTEGER,
            month INTEGER,
            is_leap_month INTEGER NOT NULL DEFAULT 0,
            day INTEGER,
            end_month INTEGER,
            end_is_leap_month INTEGER NOT NULL DEFAULT 0,
            end_day INTEGER,
            month_text TEXT,
            day_text TEXT,
            end_month_text TEXT,
            end_day_text TEXT,
            sort_order INTEGER,
            time_type TEXT NOT NULL,
            parse_note TEXT
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timepoint_id INTEGER REFERENCES Timepoints(id),
            relation_id INTEGER REFERENCES Relationships(id),
            axis TEXT NOT NULL,
            op TEXT NOT NULL,
            edge_kind TEXT,
            subtype_code INTEGER,
            subtype_label TEXT,
            source_ids_json TEXT,
            target_ids_json TEXT,
            payload_json TEXT,
            evidence_precision TEXT,
            source_run TEXT,
            review_status TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER REFERENCES Entities(id),
            timepoint_id INTEGER REFERENCES Timepoints(id),
            relation_id INTEGER REFERENCES Relationships(id),
            conflict_type TEXT NOT NULL,
            summary TEXT NOT NULL,
            sources_json TEXT,
            resolution_status TEXT NOT NULL DEFAULT 'open',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE TimelineEvents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key TEXT NOT NULL UNIQUE,
            entity_id INTEGER NOT NULL,
            relation_type TEXT,
            event_type TEXT NOT NULL,
            field_overrides TEXT NOT NULL DEFAULT '{}',
            active INTEGER NOT NULL DEFAULT 1
        );
        """
    )

    # Entities
    conn.executemany(
        "INSERT INTO Entities (id, title, type) VALUES (?, ?, ?)",
        [
            (1, "银台司", "机构"),
            (2, "银台司主事", "官职"),
            (3, "检校太尉", "官职"),
            (2549, "南乳酪院", "机构"),
            (2551, "乳酪院", "机构"),
            (3201, "左藏库", "机构"),
            (3202, "右藏库", "机构"),
            (4504, "亲卫郎", "官职"),
            (5943, "提举茶盐司", "机构"),
            (5945, "提举常平茶盐司", "机构"),
            (6000, "制造御前军器所", "机构"),
            (6001, "制造御前军器所受给官", "官职"),
            (6002, "昭文馆", "机构"),
            (6003, "昭文馆学士", "官职"),
            (6004, "油醋库", "机构"),
            (6005, "油醋库斗子", "官职"),
        ],
    )

    # Timepoints
    conn.executemany(
        "INSERT INTO Timepoints (id, entity_id, time, event, event_type, lifecycle_effect, change_type, change_review_status) VALUES (?,?,?,?,?,?,?,?)",
        [
            (10, 1, "北宋淳化四年", "置银台司", "establish", "activate", "始置", "已归类"),
            (11, 1, "北宋康定元年十二月", "银台司吏额", "record", "preserve", None, None),
            (12, 2, "北宋康定元年十二月", "主事额", "record", "preserve", None, None),
            (20, 3, "北宋元丰三年", "保留", "record", "preserve", "非变化", "非变化"),
            (21, 3, "北宋政和二年", "罢", "abolish", "deactivate", "罢废", "已归类"),
            (5180, 2549, "宋初", "始置南乳酪院", "establish", "activate", "始置", "已归类"),
            (5182, 2551, "北宋景德二年", "合建乳酪院", "merge", "activate", "合成新机构", "已归类"),
            (6437, 3201, "北宋淳化三年十一月", "分左藏库为左右藏库", "split", "attest", "分出独立机构", "已归类"),
            (6438, 3202, "北宋淳化三年十一月", "始置右藏库", "establish", "activate", "始置", "已归类"),
            (9660, 4504, "北宋崇宁四年二月十日", "列入三卫府宿卫编制", "record", "preserve", None, None),
            (12439, 5943, "南宋绍兴十五年八月", "通置常平茶盐司", "merge", "deactivate", "复置", "已归类"),
            (12064, 5945, "南宋绍兴五年闰二月十二日", "初置", "incorporate", "activate", "始置", "已归类"),
            (13031, 5945, "南宋绍兴十五年八月二十六日", "复通置", "restore", "activate", "复置", "已归类"),
            (7000, 6000, "祥符七年十一月", "置所", "record", "preserve", None, None),
            (7001, 6001, "南渡初", "设受给官", "record", "preserve", None, None),
            (7002, 6002, "国朝", "昭文馆", "record", "preserve", None, None),
            (7003, 6003, "国朝", "昭文馆学士", "record", "preserve", None, None),
            (7004, 6004, "宋制", "油醋库", "record", "preserve", None, None),
            (7005, 6005, "宋制", "斗子", "record", "preserve", None, None),
            # Deactivate trap: 银台司 1103 罢废，不得将 编制隶属 改锚至此
            (13, 1, "北宋崇宁二年", "并入", "incorporate", "deactivate", "并入既有机构", "已归类"),
            (14, 2, "北宋崇宁二年", "掌库", "staffing_change", "attest", None, None),
        ],
    )

    # Relationships
    conn.executemany(
        """INSERT INTO Relationships
           (id, subject_id, object_id, relation_type, staff_quota, quota_min, quota_max, quota_text, quantity_kind, quota_scope, relation_subtype, change_type, change_review_status, edge_action)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        [
            # Borrowed anchor: 银台司(993) -> 银台司主事(1040), while 银台司 already has T11(1040)!
            (100, 10, 12, "编制隶属", 1, 1, 1, "一员", "increase", None, None, None, None, "attest"),
            # Self-loop 前后演变 on 检校太尉
            (200, 20, 21, "前后演变", None, None, None, None, None, None, "演变·罢废", "罢废", "已归类", "terminate"),
            # Borrowed-anchor zombie merge R4387
            (4387, 5180, 5182, "前后演变", None, None, None, None, None, None, "演变·合并", "合成新机构", "已归类", "terminate"),
            # Living parent split mislabeled 整体拆分为新机构 R14462
            (14462, 6437, 6438, "前后演变", None, None, None, None, None, None, "演变·分拆", "整体拆分为新机构", "已归类", "terminate"),
            # Reverse-time R10064 (1145 -> 1135, target has 13031 at 1145)
            (10064, 12439, 12064, "前后演变", None, None, None, None, None, None, None, "复置", "已归类", "attest"),
            # Empty-quota rescuable range: 受给官一员（或二员）
            (300, 7000, 7001, "编制隶属", None, None, None, None, None, None, None, None, None, "attest"),
            # False-positive trap: 大学士一人 must NOT match 昭文馆学士
            (301, 7002, 7003, "编制隶属", None, None, None, None, None, None, None, None, None, "attest"),
            # False-positive trap: 副知、杂役、斗子八人 must NOT match 斗子 as individual=8
            (302, 7004, 7005, "编制隶属", None, None, None, None, None, None, None, None, None, "attest"),
            # Non-numeric quota_text: 每仓设监官 -> per_sub_unit
            (303, 11, 7003, "编制隶属", None, None, None, "每仓设监官", None, None, None, None, None, "attest"),
            # Deactivate guard: 银台司(993) -> 主事(1103) must NOT re-anchor to T13 (1103 deactivate)
            (304, 10, 14, "编制隶属", 10, 10, 10, "十人", "individual", "per_office", None, None, None, "attest"),
        ],
    )

    conn.executemany(
        "INSERT INTO Citations (target_table, target_id, citation, quotation, source_doc_id) VALUES (?,?,?,?,?)",
        [
            ("Relationships", 100, "辞典", "康定元年十二月置主事一员。", 10),
            ("Relationships", 200, "辞典", "政和二年检校太尉随之而罢。", 11),
            ("Relationships", 4387, "辞典", "景德二年合南、北乳酪院为乳酪院。", 12),
            ("Relationships", 300, "辞典", "干办公事官二员，受给官一员（或二员）", 13),
            ("Relationships", 301, "辞典", "馆职额：有大学士一人，学士、直学士（罕置）", 14),
            ("Relationships", 302, "辞典", "副知、杂役、斗子八人（《宋会要·食货》52之3）", 15),
        ],
    )
    conn.execute(
        "INSERT INTO AtomicOperations (relation_id, axis, op, subtype_code, subtype_label, created_at) VALUES (14462, 'A', 'Split', 8, '整体拆分为新机构', '2026-12-02')"
    )
    conn.execute(
        "INSERT INTO AtomicOperations (relation_id, axis, op, subtype_code, subtype_label, created_at) VALUES (200, 'A', 'Remove', 2, '罢废', '2026-12-02')"
    )
    conn.execute("INSERT INTO TimelineEvents (source_key, entity_id, event_type, active) VALUES ('R200', 3, 'abolish', 1)")
    conn.commit()
    conn.close()


class DisambiguateFormalDbV1Test(unittest.TestCase):
    def test_quota_extractor_guards_against_false_positives(self) -> None:
        # 合法单官职与区间提取
        self.assertEqual(
            D.extract_unambiguous_office_quota("制造御前军器所", "制造御前军器所受给官", "干办公事官二员，受给官一员（或二员）"),
            (1, 2, "受给官一员（或二员）", "individual"),
        )
        self.assertEqual(
            D.extract_unambiguous_office_quota("通进司", "知通进、银台司", "二人（同前书2之26）。"),
            (2, 2, "二人", "individual"),
        )
        # 误匹配拦截：大学士一人 != 学士一人；副知、杂役、斗子八人 != 斗子独有 8 人
        self.assertIsNone(
            D.extract_unambiguous_office_quota("昭文馆", "昭文馆学士", "馆职额：有大学士一人，学士、直学士（罕置）")
        )
        self.assertIsNone(
            D.extract_unambiguous_office_quota("油醋库", "油醋库斗子", "副知、杂役、斗子八人（《宋会要·食货》52之3）")
        )

    def test_full_disambiguation_and_idempotency(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "test.db"
            _build_fixture_db(db)

            rep1 = D.run_disambiguation(db)
            self.assertEqual(rep1["integrity"]["foreign_key_errors"], 0)
            self.assertEqual(rep1["integrity"]["integrity_check"], ["ok"])

            conn = sqlite3.connect(db)
            # 1) R10064 re-anchored from 12064 -> 13031
            self.assertEqual(conn.execute("SELECT object_id FROM Relationships WHERE id=10064").fetchone()[0], 13031)
            # 2) Self-loop R200 deleted, its citation migrated to T21, AO deleted, TimelineEvent deactivated
            self.assertIsNone(conn.execute("SELECT id FROM Relationships WHERE id=200").fetchone())
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM Citations WHERE target_table='Timepoints' AND target_id=21").fetchone()[0],
                1,
            )
            self.assertEqual(conn.execute("SELECT active FROM TimelineEvents WHERE source_key='R200'").fetchone()[0], 0)
            # 3) Borrowed-anchor zombie merge R4387: T5180 stays activate, new deactivate TP created at 景德二年
            self.assertEqual(conn.execute("SELECT lifecycle_effect FROM Timepoints WHERE id=5180").fetchone()[0], "activate")
            r4387_subj = conn.execute("SELECT subject_id FROM Relationships WHERE id=4387").fetchone()[0]
            self.assertNotEqual(r4387_subj, 5180)
            self.assertEqual(
                conn.execute("SELECT time, lifecycle_effect FROM Timepoints WHERE id=?", (r4387_subj,)).fetchone(),
                ("北宋景德二年", "deactivate"),
            )
            # 4) Living parent split R14462 fixed to 分出独立机构
            self.assertEqual(
                conn.execute("SELECT change_type, edge_action FROM Relationships WHERE id=14462").fetchone(),
                ("分出独立机构", "evolve"),
            )
            self.assertEqual(
                conn.execute("SELECT subtype_code, subtype_label FROM AtomicOperations WHERE relation_id=14462").fetchone(),
                (6, "分出独立机构"),
            )
            # 5) T9660 fixed to establish/activate; static record T11 -> attest
            self.assertEqual(
                conn.execute("SELECT event_type, lifecycle_effect FROM Timepoints WHERE id=9660").fetchone(),
                ("establish", "activate"),
            )
            self.assertEqual(conn.execute("SELECT lifecycle_effect FROM Timepoints WHERE id=11").fetchone()[0], "attest")
            # 6) Module 2: 祥符七年十一月 -> exact 1014, 南渡初 -> bounded 1127-1162
            self.assertEqual(
                conn.execute("SELECT time_type, year_start, month FROM NormalizedTimes WHERE timepoint_id=7000").fetchone(),
                ("exact", 1014, 11),
            )
            self.assertEqual(
                conn.execute("SELECT time_type, year_start, year_end FROM NormalizedTimes WHERE timepoint_id=7001").fetchone(),
                ("bounded", 1127, 1162),
            )
            # 7) Module 1E: R100 re-anchored from T10(993) to T11(1040); R304 NOT re-anchored to deactivate T13(1103)
            self.assertEqual(conn.execute("SELECT subject_id FROM Relationships WHERE id=100").fetchone()[0], 11)
            self.assertEqual(conn.execute("SELECT subject_id FROM Relationships WHERE id=304").fetchone()[0], 10)
            # 8) Module 5: R100 bad quantity_kind -> individual; R300 rescued 1..2; R301/R302 unrecorded; R303 per_sub_unit
            self.assertEqual(
                conn.execute("SELECT quantity_kind, quota_scope FROM Relationships WHERE id=100").fetchone(),
                ("individual", "per_office"),
            )
            self.assertEqual(
                conn.execute("SELECT quota_min, quota_max, quota_scope FROM Relationships WHERE id=300").fetchone(),
                (1, 2, "per_office"),
            )
            self.assertEqual(
                conn.execute("SELECT quota_min, quota_scope FROM Relationships WHERE id=301").fetchone(),
                (None, "unrecorded"),
            )
            self.assertEqual(
                conn.execute("SELECT quota_min, quota_scope FROM Relationships WHERE id=302").fetchone(),
                (None, "unrecorded"),
            )
            self.assertEqual(
                conn.execute("SELECT quota_scope, quantity_kind FROM Relationships WHERE id=303").fetchone(),
                ("per_sub_unit", "unspecified"),
            )
            conn.close()

            # Second run must be strictly idempotent (zero changes!)
            rep2 = D.run_disambiguation(db)
            self.assertEqual(rep2["module1_special"], {k: 0 for k in rep2["module1_special"]})
            self.assertEqual(rep2["module1_self_loops"], {k: 0 for k in rep2["module1_self_loops"]})
            self.assertEqual(rep2["module3_lifecycle"], {k: 0 for k in rep2["module3_lifecycle"]})
            self.assertEqual(rep2["module1_reanchor"], {k: 0 for k in rep2["module1_reanchor"]})
            self.assertEqual(rep2["module5_staffing"], {k: 0 for k in rep2["module5_staffing"]})
            self.assertEqual(rep2["module2_times"]["normalized_inserted"], 0)
            self.assertEqual(rep2["module2_times"]["normalized_updated"], 0)

    def test_mod4_incremental_merge_preserves_other_aos(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "test.db"
            mod4 = Path(tmp) / "mod4.db"
            _build_fixture_db(db)

            # 给 T10 挂一条既有 v2.5 AO（不在 mod4 中，必须完整保留），给 T11 挂一条旧 deterministic-backfill:inst
            conn = sqlite3.connect(db)
            conn.execute(
                "INSERT INTO AtomicOperations (timepoint_id, axis, op, subtype_code, subtype_label, source_run, created_at) "
                "VALUES (10, 'A', 'Add', 1, '始置', 'atomic-4axis-v2.5:tp', '2026-12-01')"
            )
            conn.execute(
                "INSERT INTO AtomicOperations (timepoint_id, axis, op, subtype_code, subtype_label, source_run, created_at) "
                "VALUES (11, 'C', 'Assign', 21, '增置职位', 'deterministic-backfill:inst', '2026-12-01')"
            )
            conn.execute("UPDATE Timepoints SET change_review_status='待核' WHERE id=12")
            conn.commit()
            conn.close()

            # 构造最小 mod4 旁路库：覆盖 T11（旧机构升级 v2.5）与 T12（待核→已归类）
            mconn = sqlite3.connect(mod4)
            mconn.executescript(
                """
                CREATE TABLE TimepointJudgments (
                    timepoint_id INTEGER PRIMARY KEY,
                    prompt_version TEXT,
                    focal_subtypes TEXT,
                    review_status TEXT,
                    nominal_empty_shell INTEGER,
                    quote_verbatim INTEGER,
                    suggested_event_type TEXT,
                    suggested_lifecycle_effect TEXT,
                    suggested_duty_state TEXT,
                    atomic_json TEXT,
                    error TEXT
                );
                """
            )
            mconn.execute(
                """INSERT INTO TimepointJudgments VALUES (
                    11, 'atomic-4axis-v2.5', '增置职位', '已归类', 0, 1,
                    'staffing_change', 'attest', NULL,
                    '{"axis_a":[{"op":"Add","entity_type":"office","targets":["银台司主事"]}]}',
                    ''
                )"""
            )
            mconn.execute(
                """INSERT INTO TimepointJudgments VALUES (
                    12, 'atomic-4axis-v2.5', '名存实废', '已归类', 1, 1,
                    'record', 'attest', 'none',
                    '{"axis_d":[{"op":"Suspend","target":"银台司主事"}]}',
                    ''
                )"""
            )
            mconn.commit()
            mconn.close()

            rep = D.run_disambiguation(db, mod4_db_path=mod4)
            self.assertEqual(rep["module4_llm_merge"]["tp_legacy_inst_unified_v25"], 1)
            self.assertEqual(rep["module4_llm_merge"]["tp_resolved_from_pending"], 1)

            conn = sqlite3.connect(db)
            # T10 既有 v2.5 AO 必须原样保留
            self.assertEqual(
                conn.execute("SELECT source_run FROM AtomicOperations WHERE timepoint_id=10").fetchone()[0],
                "atomic-4axis-v2.5:tp",
            )
            # T11 旧 deterministic-backfill:inst 已被替换为 atomic-4axis-v2.5:tp
            self.assertEqual(
                [r[0] for r in conn.execute("SELECT source_run FROM AtomicOperations WHERE timepoint_id=11")],
                ["atomic-4axis-v2.5:tp"],
            )
            # T12 已从 待核 升为 已归类 且 duty_state='none'
            self.assertEqual(
                conn.execute("SELECT change_review_status, duty_state FROM Timepoints WHERE id=12").fetchone(),
                ("已归类", "none"),
            )
            conn.close()


if __name__ == "__main__":
    unittest.main()
