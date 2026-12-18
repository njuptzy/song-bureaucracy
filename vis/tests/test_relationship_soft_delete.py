"""V2 10 表 `payload_builder` 读契约单元测试（取代已退役的 `RelationshipDeletions` 软删除测试）。"""

from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import payload_builder as PB  # noqa: E402


V2_SAMPLE_SQL = """
CREATE TABLE Entities (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    canonical_entity_id INTEGER,
    inst_category TEXT,
    identity_note TEXT,
    source_entry_id INTEGER
);
CREATE TABLE EntityAliases (
    id INTEGER PRIMARY KEY,
    entity_id INTEGER NOT NULL,
    alias TEXT NOT NULL,
    kind TEXT NOT NULL,
    period TEXT
);
CREATE TABLE Events (
    id INTEGER PRIMARY KEY,
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE Timepoints (
    id INTEGER PRIMARY KEY,
    entity_id INTEGER NOT NULL,
    event_id INTEGER,
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    lifecycle_effect TEXT NOT NULL DEFAULT 'attest',
    duty_state TEXT,
    office_role TEXT,
    personnel_track TEXT,
    grade TEXT,
    appointment_note TEXT
);
CREATE TABLE NormalizedTimes (
    timepoint_id INTEGER PRIMARY KEY,
    time_type TEXT NOT NULL,
    year_start INTEGER,
    year_end INTEGER,
    month INTEGER,
    day INTEGER,
    is_leap_month INTEGER NOT NULL DEFAULT 0,
    end_month INTEGER,
    end_day INTEGER,
    end_is_leap_month INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER,
    parse_note TEXT
);
CREATE TABLE Relationships (
    id INTEGER PRIMARY KEY,
    event_id INTEGER,
    subject_tp_id INTEGER NOT NULL,
    object_tp_id INTEGER NOT NULL,
    relation_type TEXT NOT NULL,
    edge_action TEXT NOT NULL DEFAULT 'evolve',
    control_mode TEXT,
    staff_role TEXT,
    quota_min INTEGER,
    quota_max INTEGER,
    quota_text TEXT,
    quota_scope TEXT
);
CREATE TABLE AtomicOperations (
    id INTEGER PRIMARY KEY,
    event_id INTEGER NOT NULL,
    timepoint_id INTEGER,
    relation_id INTEGER,
    axis TEXT NOT NULL,
    op TEXT NOT NULL,
    edge_kind TEXT,
    subtype_code INTEGER,
    subtype_label TEXT,
    source_ids_json TEXT NOT NULL DEFAULT '[]',
    target_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE Citations (
    id INTEGER PRIMARY KEY,
    target_table TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    dict_entry_id INTEGER NOT NULL,
    citation TEXT NOT NULL,
    quotation TEXT NOT NULL,
    source_doc_id TEXT
);
"""


class V2PayloadBuilderReadContractTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.entries_db = root / "entries_v2.db"
        self.dict_db = root / "dict.db"

        with closing(sqlite3.connect(self.entries_db)) as conn, conn:
            conn.executescript(V2_SAMPLE_SQL)
            conn.executemany(
                "INSERT INTO Entities VALUES (?, ?, ?, ?, ?, NULL, ?)",
                [
                    (1860, "左藏库", "机构", 1860, "中央机构", 2957),
                    (5169, "左藏生色匹帛库", "机构", 5169, "中央机构", None),
                    (9912, "左藏南库", "机构", 9912, "中央机构", None),
                    (102, "司赞事", "机构", 102, "内廷机构", None),
                    # 20 -> 21 has explicit rename #29, so canonical_map MUST NOT collapse 21 into 20
                    (20, "御药院", "机构", 20, "内廷机构", None),
                    (21, "内药局", "机构", 20, "内廷机构", None),
                ],
            )
            conn.execute("INSERT INTO EntityAliases VALUES (1, 1860, '左藏', '简称', '宋代')")
            conn.executemany(
                "INSERT INTO Events VALUES (?, ?, ?, '[]')",
                [
                    (3246, "北宋大中祥符九年", "合生色、杂色库并自左藏库分置左藏南库"),
                    (4000, "北宋崇宁二年五月", "御药院改名内药局"),
                ],
            )
            conn.executemany(
                "INSERT INTO Timepoints VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)",
                [
                    (26560, 1860, 3246, "北宋大中祥符九年五月", "自左藏库分出左藏南库", "attest"),
                    (26550, 1860, None, "宋代", "泛称宋代置左藏库", "attest"),
                    (26540, 1860, None, "北宋建隆元年", "初置左藏库", "activate"),
                    (26558, 5169, 3246, "北宋大中祥符九年五月", "并入合成左藏南库", "deactivate"),
                    (26557, 9912, 3246, "北宋大中祥符九年五月", "置左藏南库", "activate"),
                    (401, 20, 4000, "北宋崇宁二年五月", "改名内药局", "deactivate"),
                    (402, 21, 4000, "北宋崇宁二年五月", "由御药院改名", "activate"),
                ],
            )
            conn.executemany(
                "INSERT INTO NormalizedTimes VALUES (?, ?, ?, ?, ?, NULL, 0, NULL, NULL, 0, ?, ?)",
                [
                    (26540, "exact", 960, 960, None, 96000000, None),
                    (26560, "exact", 1016, 1016, 5, 101610000, None),
                    (26550, "bounded", 960, 1279, None, 96000000, "仅知属于宋代，未载具体年份"),
                    (26558, "exact", 1016, 1016, 5, 101610000, None),
                    (26557, "exact", 1016, 1016, 5, 101610000, None),
                    (401, "exact", 1103, 1103, 5, 110310000, None),
                    (402, "exact", 1103, 1103, 5, 110310000, None),
                ],
            )
            conn.executemany(
                "INSERT INTO Relationships VALUES (?, ?, ?, ?, '前后演变', 'evolve', NULL, NULL, NULL, NULL, NULL, NULL)",
                [
                    (8089, 3246, 26558, 26557),
                    (8091, 3246, 26560, 26557),
                    (9001, 4000, 401, 402),
                ],
            )
            conn.executemany(
                "INSERT INTO AtomicOperations VALUES (?, ?, ?, ?, ?, ?, 'E_T', ?, ?, ?, ?, '{}')",
                [
                    (4700, 3246, 26557, None, "A", "Transform", 12, "合成新机构", "[5169]", "[9912]"),
                    (4701, 3246, 26560, None, "A", "Transform", 5, "分出独立机构", "[1860]", "[9912]"),
                    (4800, 4000, 401, 9001, "D", "UpdateAttr", 27, "机构改名", "[20]", "[21]"),
                ],
            )
            conn.executemany(
                "INSERT INTO Citations VALUES (?, ?, ?, ?, ?, ?, NULL)",
                [
                    (1, "EntityAliases", 1, 2957, "《辞典》第366页", "省称左藏。"),
                    (2, "Timepoints", 26560, 2999, "《辞典》第370页", "自左藏库分置。"),
                    (3, "Relationships", 8091, 2957, "《辞典》第366页", "大中祥符九年分置左藏南库。"),
                ],
            )

        with closing(sqlite3.connect(self.dict_db)) as dconn, dconn:
            dconn.execute(
                "CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)"
            )
            dconn.executemany(
                "INSERT INTO chapter1t12 VALUES (?, ?, ?, ?, ?, '{}')",
                [
                    (2957, "左藏库", "第五编/九寺门", "366", "左藏库正文"),
                    (2999, "其他库", "第五编/九寺门", "370", "其他库正文"),
                ],
            )

    def tearDown(self):
        self.tmp.cleanup()

    def test_retired_soft_delete_and_event_ref_helpers(self):
        with closing(PB._connect(self.entries_db)) as conn:
            self.assertEqual(PB.soft_deleted_relationship_ids(conn), set())
        self.assertEqual(
            PB._event_relationship_refs({"source_record_ids": '[{"table": "Relationships", "id": 7}]'}),
            {7},
        )
        self.assertEqual(PB._event_relationship_refs({"source_record_ids": "bad"}), set())

    def test_v2_payload_synthetic_tp_chronology_dynasty_only_and_multi_edge_ops(self):
        payload = PB.build_payload_from_dbs(entries_db=self.entries_db, dict_db=self.dict_db)

        # Rename pair (20 -> 21, subtype_code=29) must both remain distinct canonical entities
        entity_ids = {e["id"] for e in payload["entities"]}
        self.assertTrue({1860, 5169, 9912, 102, 20, 21} <= entity_ids)

        # 0-TP institution 102 receives deterministic synthetic undated timepoint 8_000_102
        tp_102 = payload["timepoints"][102]
        self.assertEqual(len(tp_102), 1)
        self.assertEqual(tp_102[0]["id"], 8_000_102)
        self.assertEqual(tp_102[0]["time_type"], "undated")

        # Chronological prev_id / succ_id and dynasty_only clearing on 1860
        tps_1860 = payload["timepoints"][1860]
        self.assertEqual([t["id"] for t in tps_1860], [26540, 26560, 26550])
        self.assertEqual([t["event_id"] for t in tps_1860], [None, 3246, None])
        self.assertEqual(tps_1860[0]["prev_id"], None)
        self.assertEqual(tps_1860[0]["succ_id"], 26560)
        self.assertEqual(tps_1860[1]["prev_id"], 26540)
        self.assertEqual(tps_1860[1]["succ_id"], 26550)
        self.assertEqual({t["chain_source"] for t in tps_1860}, {"derived"})
        self.assertEqual(tps_1860[1]["month_text"], "五月")
        # dynasty_only clears year_start / year_end / sort_order while keeping period_start / period_end
        self.assertIsNone(tps_1860[2]["year_start"])
        self.assertIsNone(tps_1860[2]["sort_order"])
        self.assertEqual((tps_1860[2]["period_start"], tps_1860[2]["period_end"]), (960, 1279))

        # Multi-edge event 3246: R8089 -> Transform #12, R8091 -> Transform #5
        cr_by_id = {r["id"]: r for r in payload["changeRelations"]}
        self.assertEqual(cr_by_id[8089]["relation_subtype"], "演变·合并")
        self.assertEqual(cr_by_id[8089]["change_type"], "合成新机构")
        self.assertEqual(cr_by_id[8089]["subtype_code"], 12)
        self.assertEqual(cr_by_id[8091]["relation_subtype"], "演变·分拆")
        self.assertEqual(cr_by_id[8091]["change_type"], "分出独立机构")
        self.assertEqual(cr_by_id[8091]["subtype_code"], 5)

    def test_entity_and_relation_details_alias_quotation_and_dict_sources(self):
        details = PB.build_entity_details_from_dbs(1860, entries_db=self.entries_db, dict_db=self.dict_db)
        aliases = details["entityProfiles"]["1860"]["aliases"]
        self.assertEqual(len(aliases), 1)
        self.assertEqual(aliases[0]["quotation"], "省称左藏。")
        self.assertEqual(details["citations"]["R8091"][0]["note"], "dict_entry_id=2957")

        rel_details = PB.build_relation_details_from_dbs(8091, entries_db=self.entries_db, dict_db=self.dict_db)
        self.assertEqual(rel_details["relationshipSources"]["8091"][0]["sourceEntry"], "左藏库")


if __name__ == "__main__":
    unittest.main()
