"""Offline unit tests for apply_formal_upgrade_v1.py (0 writes to formal DB)."""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import apply_formal_upgrade_v1 as P4  # noqa: E402
import extract_duty_layer as D  # noqa: E402


def _make_synthetic_entries_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT, quotation TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            prev_id INTEGER, succ_id INTEGER,
            attr_category TEXT, attr_officer_type TEXT, attr_grade TEXT,
            event_type TEXT, lifecycle_effect TEXT, attr_nature TEXT, attr_system TEXT,
            duty_state TEXT, change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER, relation_type TEXT,
            staff_quota INTEGER, staff_type TEXT, relation_subtype TEXT, staff_role TEXT,
            quota_text TEXT, quantity_kind TEXT,
            change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER,
            citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER
        );
        CREATE TABLE NormalizedTimes (timepoint_id INTEGER PRIMARY KEY, time_type TEXT, year_start INTEGER);

        INSERT INTO Entities VALUES (1, '御药院', '机构', '');
        INSERT INTO Entities VALUES (2, '尚药局', '机构', '');
        INSERT INTO Entities VALUES (3, '殿中省', '机构', '');
        INSERT INTO Entities VALUES (10, '旧官名', '官职', '');
        INSERT INTO Entities VALUES (11, '新官名', '官职', '');

        INSERT INTO Timepoints VALUES (101, 1, '北宋崇宁二年五月九日', '供御汤药划归尚药局', NULL, NULL, NULL, NULL, NULL, 'duty_transfer', 'attest', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (102, 2, '北宋崇宁二年五月九日', '接收供御汤药', NULL, NULL, NULL, NULL, NULL, 'duty_transfer', 'attest', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (103, 3, '宋前期', '空存其名', NULL, NULL, NULL, NULL, NULL, 'record', 'attest', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (201, 10, '北宋元丰五年', '改称新官名', NULL, NULL, NULL, '职事官', NULL, 'reorganize', 'deactivate', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (202, 11, '北宋元丰五年', '由旧官名改称', NULL, NULL, NULL, '职事官', NULL, 'establish', 'activate', NULL, NULL, NULL, NULL, NULL, NULL);

        INSERT INTO Relationships VALUES (301, 201, 202, '前后演变', NULL, NULL, '', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Relationships VALUES (302, 103, 102, '编制隶属', NULL, NULL, '', NULL, NULL, NULL, NULL, NULL, NULL);

        INSERT INTO Citations VALUES (401, 'Timepoints', 101, '《宋代官制辞典》第293页', '因御药院供御汤药事划归尚药局', NULL, 0);
        INSERT INTO Citations VALUES (402, 'Timepoints', 103, '《宋史·职官志》', '宋前期殿中省空存其名，止存大礼仪仗', NULL, 0);

        INSERT INTO NormalizedTimes VALUES (101, 'exact', 1103);
        INSERT INTO NormalizedTimes VALUES (102, 'exact', 1103);
        INSERT INTO NormalizedTimes VALUES (103, 'bounded', 960);
        INSERT INTO NormalizedTimes VALUES (201, 'exact', 1082);
        INSERT INTO NormalizedTimes VALUES (202, 'exact', 1082);
    """)
    conn.commit()
    conn.close()


def _make_synthetic_atomic_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE TimepointJudgments (
            timepoint_id INTEGER PRIMARY KEY, entity_id INTEGER, entity_type TEXT, title TEXT, time TEXT,
            event TEXT, old_event_type TEXT, old_lifecycle_effect TEXT, old_duty_state TEXT, old_change_type TEXT,
            model TEXT, prompt_version TEXT, request_fingerprint TEXT, status TEXT, non_change_reason TEXT,
            nominal_empty_shell INTEGER, focal_groups TEXT, focal_subtypes TEXT, review_status TEXT,
            suggested_event_type TEXT, suggested_lifecycle_effect TEXT, suggested_duty_state TEXT,
            companion_ops_json TEXT, extra_notes_json TEXT, consistency_warnings_json TEXT,
            atomic_json TEXT, quotes_json TEXT, quote_verbatim INTEGER, reason TEXT,
            prompt_tokens INTEGER, completion_tokens INTEGER, elapsed_sec REAL, error TEXT, updated_at TEXT
        );
        CREATE TABLE RelationJudgments (
            relation_id INTEGER PRIMARY KEY, source_entity_id INTEGER, target_entity_id INTEGER,
            source_tp_id INTEGER, target_tp_id INTEGER, source_title TEXT, target_title TEXT,
            source_time TEXT, target_time TEXT, old_relation_subtype TEXT, old_change_type TEXT,
            model TEXT, prompt_version TEXT, request_fingerprint TEXT, status TEXT,
            focal_groups TEXT, focal_subtypes TEXT, review_status TEXT, suggested_relation_subtype TEXT,
            extra_notes_json TEXT, consistency_warnings_json TEXT, atomic_json TEXT,
            quotes_json TEXT, quote_verbatim INTEGER, reason TEXT,
            prompt_tokens INTEGER, completion_tokens INTEGER, elapsed_sec REAL, error TEXT, updated_at TEXT
        );
    """)
    conn.execute(
        """INSERT INTO TimepointJudgments VALUES (
            201, 10, '官职', '旧官名', '北宋元丰五年', '改称新官名', 'reorganize', 'deactivate', '', '',
            'gpt-6-sol', 'atomic-4axis-v2.5', 'fp1', 'song_change', NULL, 0,
            '编制变化', '官职改称', '已归类', 'rename', 'attest', NULL,
            '[]', '[]', '[]', ?, '[]', 1, '纯改称不罢废', 10, 10, 1.0, '', '2026-12-02'
        )""",
        (json.dumps({"axis_d": [{"op": "Rename", "entity_type": "office", "from": "旧官名", "to": "新官名"}]}, ensure_ascii=False),),
    )
    conn.execute(
        """INSERT INTO TimepointJudgments VALUES (
            103, 3, '机构', '殿中省', '宋前期', '空存其名', 'record', 'attest', '', '',
            'gpt-6-sol', 'atomic-4axis-v2.5', 'fp2', 'nominal_state', NULL, 1,
            '存续态', '名存实废', '已归类', 'record', 'attest', 'residual',
            '[]', '[]', '[]', '{}', '[]', 1, '空存其名', 10, 10, 1.0, '', '2026-12-02'
        )"""
    )
    conn.execute(
        """INSERT INTO RelationJudgments VALUES (
            301, 10, 11, 201, 202, '旧官名', '新官名', '北宋元丰五年', '北宋元丰五年', '', '',
            'gpt-6-sol', 'atomic-4axis-v2.5', 'fp3', 'song_change',
            '编制变化', '官职改称', '已归类', '演变·改称',
            '[]', '[]', ?, '[]', 1, '直接改称', 10, 10, 1.0, '', '2026-12-02'
        )""",
        (json.dumps({"axis_d": [{"op": "Rename", "entity_type": "office", "from": "旧官名", "to": "新官名"}]}, ensure_ascii=False),),
    )
    conn.commit()
    conn.close()


def _make_synthetic_duty_db(path: Path) -> None:
    conn = D.open_duty_output_db(path)
    # 两个不同簇均抽出同源职事「供御汤药」，验证跨簇规范合并 + 引文自动挂载 + 分合边展开
    c1 = {"cluster_key": "comp_1", "focal_entity_id": 1, "focal_title": "御药院", "all_entity_ids": [1, 2]}
    v1 = {
        "duties": [
            {"local_id": "D1", "canonical_name": "供御汤药", "category": "宫禁供奉", "description": "验方合和供御汤药", "parent_local_id": None},
            {"local_id": "D2", "canonical_name": "生药配制", "category": "宫禁供奉", "description": "生药", "parent_local_id": "D1"},
            {"local_id": "D3", "canonical_name": "熟药配制", "category": "宫禁供奉", "description": "熟药", "parent_local_id": "D1"},
        ],
        "assignments": [
            {
                "duty_local_id": "D1", "holder_entity_id": 1, "holder_type": "institution",
                "holder_timepoint_id": 101, "edge_action": "revoke", "is_shared": 0,
                "scope_note": "转出", "quotes": [{"quote": "供御汤药事划归尚药局", "verbatim": True}], "quote_verbatim": 1,
            },
            {
                "duty_local_id": "D1", "holder_entity_id": 2, "holder_type": "institution",
                "holder_timepoint_id": 102, "edge_action": "assign", "is_shared": 0,
                "scope_note": "接收", "quotes": [{"quote": "供御汤药事划归尚药局", "verbatim": True}], "quote_verbatim": 1,
            },
        ],
        "evolutions": [
            {"op_type": "split", "source_duty_ids": ["D1"], "target_duty_ids": ["D2", "D3"], "timepoint_id": 101, "quotes": [], "quote_verbatim": 1}
        ],
        "nominal_shells": [],
        "warnings": [],
        "quote_ok_count": 3,
        "quote_total_count": 3,
    }
    c2 = {"cluster_key": "comp_3", "focal_entity_id": 3, "focal_title": "殿中省", "all_entity_ids": [1, 2, 3]}
    v2 = {
        "duties": [
            {"local_id": "D9", "canonical_name": "供御汤药", "category": "宫禁供奉", "description": "供御汤药", "parent_local_id": None},
        ],
        "assignments": [
            {
                "duty_local_id": "D9", "holder_entity_id": 1, "holder_type": "institution",
                "holder_timepoint_id": 101, "edge_action": "revoke", "is_shared": 1,
                "scope_note": "同源重复边", "quotes": [{"quote": "供御汤药事划归尚药局", "verbatim": True}], "quote_verbatim": 1,
            },
        ],
        "evolutions": [],
        "nominal_shells": [
            {"entity_id": 3, "timepoint_id": 103, "duty_state": "residual", "delegated_to_entity_ids": [1], "quotes": [], "quote_verbatim": 1}
        ],
        "warnings": [],
        "quote_ok_count": 2,
        "quote_total_count": 2,
    }
    D.save_cluster_result(conn, cluster=c1, model="gpt-6-sol", fingerprint="f1", validated=v1, parsed={}, usage={}, elapsed=1.0, error="")
    D.save_cluster_result(conn, cluster=c2, model="gpt-6-sol", fingerprint="f2", validated=v2, parsed={}, usage={}, elapsed=1.0, error="")
    conn.close()


class TestApplyFormalUpgradeV1(unittest.TestCase):
    def test_end_to_end_upgrade_and_idempotency(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_db = tmp_dir / "source.db"
            work_db = tmp_dir / "work.db"
            atomic_db = tmp_dir / "atomic.db"
            duty_db = tmp_dir / "duty.db"

            _make_synthetic_entries_db(src_db)
            _make_synthetic_atomic_db(atomic_db)
            _make_synthetic_duty_db(duty_db)

            P4.clone_online_copy(src_db, work_db)
            r1 = P4.run_formal_upgrade(work_db, atomic_db=atomic_db, duty_db=duty_db)
            r2 = P4.run_formal_upgrade(work_db, atomic_db=atomic_db, duty_db=duty_db)

            self.assertEqual(r1["verification"]["integrity_check"], ["ok"])
            self.assertEqual(r1["verification"]["foreign_key_violations"], 0)
            self.assertEqual(r1["verification"]["remaining_invalid_staff_edges"], 0)
            self.assertEqual(r1["verification"]["invalid_change_groups"], 0)
            self.assertEqual(r1["verification"]["invalid_review_statuses"], 0)

            # 幂等性验证：两次运行的表行数完全一致
            self.assertEqual(r1["verification"]["table_counts"], r2["verification"]["table_counts"])
            self.assertEqual(r2["p3_duty_import"]["cross_cluster_duties_merged"], 1)
            self.assertEqual(r2["verification"]["table_counts"]["Duties"], 3)
            self.assertEqual(r2["verification"]["table_counts"]["DutyAssignments"], 2)
            self.assertEqual(r2["verification"]["table_counts"]["DutyEvolutions"], 2)
            self.assertEqual(r2["verification"]["table_counts"]["AtomicOperations"], 2)

            conn = sqlite3.connect(work_db)
            # 确认官职改称修正了错误的 deactivate → attest，且两实体归并为同一 canonical_entity_id
            tp201 = conn.execute("SELECT lifecycle_effect, change_group, change_type FROM Timepoints WHERE id=201").fetchone()
            self.assertEqual(tp201, ("attest", "编制变化", "官职改称"))
            canon10 = conn.execute("SELECT canonical_entity_id FROM Entities WHERE id=10").fetchone()[0]
            canon11 = conn.execute("SELECT canonical_entity_id FROM Entities WHERE id=11").fetchone()[0]
            self.assertEqual(canon10, canon11)
            # 确认名存实废的 change_group 规范为 '存废变化' 以兼容 revision_store
            tp103 = conn.execute("SELECT change_group, change_type, duty_state FROM Timepoints WHERE id=103").fetchone()
            self.assertEqual(tp103, ("存废变化", "名存实废", "residual"))
            # 确认引文自动挂载到 DutyAssignments.citation_id 且合并去重保留 is_shared=1
            a101 = conn.execute(
                "SELECT is_shared, citation_id, evidence_precision FROM DutyAssignments WHERE holder_timepoint_id=101"
            ).fetchone()
            self.assertEqual(a101, (1, 401, "exact"))
            conn.close()

    def test_safety_guards_block_canonical_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src_db = Path(tmp) / "src.db"
            _make_synthetic_entries_db(src_db)
            with self.assertRaises(ValueError):
                P4.clone_online_copy(src_db, src_db)
            with self.assertRaises(ValueError):
                P4.clone_online_copy(src_db, P4.CANONICAL_FORMAL_DB)

    def test_cross_cluster_merge_never_collapses_same_cluster_duties_transitively(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_db = tmp_dir / "src.db"
            work_db = tmp_dir / "work.db"
            duty_db = tmp_dir / "duty.db"
            _make_synthetic_entries_db(src_db)
            conn = D.open_duty_output_db(duty_db)
            # comp_1 中 D1/D2 是同簇两项独立职事；comp_2 的 D1 同时与两者共享 2 条边且名包含
            c1 = {"cluster_key": "comp_1", "focal_entity_id": 1, "focal_title": "御药院", "all_entity_ids": [1, 2]}
            v1 = {
                "duties": [
                    {"local_id": "D1", "canonical_name": "课利征管", "category": "财赋", "description": "课利", "parent_local_id": None},
                    {"local_id": "D2", "canonical_name": "房地税征管", "category": "财赋", "description": "房地税", "parent_local_id": None},
                ],
                "assignments": [
                    {"duty_local_id": "D1", "holder_entity_id": 1, "holder_type": "institution", "holder_timepoint_id": 101, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                    {"duty_local_id": "D1", "holder_entity_id": 2, "holder_type": "institution", "holder_timepoint_id": 102, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                    {"duty_local_id": "D2", "holder_entity_id": 1, "holder_type": "institution", "holder_timepoint_id": 101, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                    {"duty_local_id": "D2", "holder_entity_id": 2, "holder_type": "institution", "holder_timepoint_id": 102, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                ],
                "evolutions": [], "nominal_shells": [], "warnings": [], "quote_ok_count": 4, "quote_total_count": 4,
            }
            c2 = {"cluster_key": "comp_2", "focal_entity_id": 2, "focal_title": "尚药局", "all_entity_ids": [1, 2]}
            v2 = {
                "duties": [
                    {"local_id": "D1", "canonical_name": "房地税课利征管", "category": "财赋", "description": "合称", "parent_local_id": None},
                ],
                "assignments": [
                    {"duty_local_id": "D1", "holder_entity_id": 1, "holder_type": "institution", "holder_timepoint_id": 101, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                    {"duty_local_id": "D1", "holder_entity_id": 2, "holder_type": "institution", "holder_timepoint_id": 102, "edge_action": "assign", "is_shared": 0, "scope_note": "", "quotes": [], "quote_verbatim": 1},
                ],
                "evolutions": [], "nominal_shells": [], "warnings": [], "quote_ok_count": 2, "quote_total_count": 2,
            }
            D.save_cluster_result(conn, cluster=c1, model="gpt-6-sol", fingerprint="f1", validated=v1, parsed={}, usage={}, elapsed=1.0, error="")
            D.save_cluster_result(conn, cluster=c2, model="gpt-6-sol", fingerprint="f2", validated=v2, parsed={}, usage={}, elapsed=1.0, error="")
            conn.close()

            P4.clone_online_copy(src_db, work_db)
            res = P4.run_formal_upgrade(work_db, duty_db=duty_db)
            # comp_1:D1 与 comp_1:D2 绝不可被传递合并，最终至少保留 2 项规范职事
            self.assertEqual(res["verification"]["table_counts"]["Duties"], 2)


if __name__ == "__main__":
    unittest.main()
