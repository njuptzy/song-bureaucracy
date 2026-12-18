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

    def test_recompute_canonical_entities_handles_composite_taboo_jilu_and_homonym_bridges(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.executescript("""
            CREATE TABLE Entities (
                id INTEGER PRIMARY KEY, title TEXT, type TEXT, quotation TEXT,
                canonical_entity_id INTEGER, identity_note TEXT
            );
            CREATE TABLE Timepoints (
                id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
                event_type TEXT, attr_officer_class TEXT
            );
            CREATE TABLE Relationships (
                id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER,
                relation_type TEXT, relation_subtype TEXT, change_type TEXT
            );
            CREATE TABLE NormalizedTimes (
                timepoint_id INTEGER PRIMARY KEY, time_type TEXT, year_start INTEGER,
                month INTEGER, day INTEGER
            );

            -- 1. 复合标签 1:1 机构改名：御药院 <-> 内药局（应合并）
            INSERT INTO Entities VALUES (1, '御药院', '机构', '', NULL, NULL);
            INSERT INTO Entities VALUES (2, '内药局', '机构', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (101, 1, '北宋崇宁二年五月九日', '改名内药局', 'rename', NULL);
            INSERT INTO Timepoints VALUES (102, 2, '北宋崇宁二年五月九日', '由御药院改名', 'rename', NULL);
            INSERT INTO NormalizedTimes VALUES (101, 'exact', 1103, 5, 9);
            INSERT INTO NormalizedTimes VALUES (102, 'exact', 1103, 5, 9);
            INSERT INTO Relationships VALUES (1001, 101, 102, '前后演变', '演变·改称', '改名、机构职事移交与共掌');

            -- 2. 避讳冠词同词干 1->2 改称（应合并）vs 真 1->2 分拆（不得合并）
            INSERT INTO Entities VALUES (10, '勾当御药院', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (11, '干办御药院', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (12, '主管御药院', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (110, 10, '北宋元丰改制后', '四员', 'record', 'chaiqian');
            INSERT INTO Timepoints VALUES (111, 11, '南宋', '避高宗讳改称', 'rename', 'chaiqian');
            INSERT INTO Timepoints VALUES (112, 12, '南宋', '改称主管御药院', 'rename', 'zhishi');
            INSERT INTO Relationships VALUES (1010, 110, 111, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1011, 110, 112, '前后演变', '演变·改称', '官职改称');

            INSERT INTO Entities VALUES (13, '枢密院编修文字', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (14, '书令史', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (15, '守当官', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (113, 13, '南宋嘉定五年', '分改', 'rename', 'clerk');
            INSERT INTO Timepoints VALUES (114, 14, '南宋嘉定五年', '改称', 'rename', 'clerk');
            INSERT INTO Timepoints VALUES (115, 15, '南宋嘉定五年', '改称', 'rename', 'clerk');
            INSERT INTO Relationships VALUES (1012, 113, 114, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1013, 113, 115, '前后演变', '演变·改称', '官职改称');

            -- 3. 职事官 <-> 纯寄禄阶官（给事中 vs 通议大夫）与跨机构职事移交（判太常礼院 vs 判太常寺）不得合并
            INSERT INTO Entities VALUES (20, '给事中', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (21, '通议大夫', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (120, 20, '北宋元丰三年九月', '本官阶易为通议大夫', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (121, 20, '北宋元丰五年', '掌门下省封驳', 'record', 'zhishi');
            INSERT INTO Timepoints VALUES (122, 21, '北宋元丰三年九月', '换给事中', 'rename', 'jilu');
            INSERT INTO Relationships VALUES (1020, 120, 122, '前后演变', '演变·改称', '官职改称');

            INSERT INTO Entities VALUES (22, '判太常礼院', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (23, '判太常寺', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (123, 22, '北宋康定元年十一月', '改判寺', 'rename', 'chaiqian');
            INSERT INTO Timepoints VALUES (124, 23, '北宋康定元年十一月', '兼礼仪事', 'rename', 'chaiqian');
            INSERT INTO Relationships VALUES (1021, 123, 124, '前后演变', '演变·改称', '官职改称、官职职事移交与共掌');

            -- 4. 跨期同名复用桥节点：左藏南库（北宋->左藏东库；南宋 御前桩管激赏库->左藏南库->左藏西上库->封桩下库）
            INSERT INTO Entities VALUES (30, '左藏南库', '机构', '', NULL, NULL);
            INSERT INTO Entities VALUES (31, '左藏东库', '机构', '', NULL, NULL);
            INSERT INTO Entities VALUES (32, '御前桩管激赏库', '机构', '', NULL, NULL);
            INSERT INTO Entities VALUES (33, '左藏西上库', '机构', '', NULL, NULL);
            INSERT INTO Entities VALUES (34, '封桩下库', '机构', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (130, 30, '北宋大中祥符八年', '分置', 'split', NULL);
            INSERT INTO Timepoints VALUES (131, 31, '北宋政和六年', '改名左藏东库', 'rename', NULL);
            INSERT INTO Timepoints VALUES (132, 32, '南宋绍兴三十二年', '激赏库', 'record', NULL);
            INSERT INTO Timepoints VALUES (133, 30, '南宋隆兴元年', '由激赏库改名', 'rename', NULL);
            INSERT INTO Timepoints VALUES (134, 30, '南宋淳熙十年', '改隶户部', 'affiliation_change', NULL);
            INSERT INTO Timepoints VALUES (135, 33, '南宋淳熙十二年', '由左藏南库改名', 'rename', NULL);
            INSERT INTO Timepoints VALUES (136, 34, '南宋绍熙元年', '由左藏西上库改名', 'rename', NULL);
            INSERT INTO NormalizedTimes VALUES (130, 'exact', 1015, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (131, 'exact', 1116, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (132, 'exact', 1162, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (133, 'exact', 1163, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (134, 'exact', 1183, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (135, 'exact', 1185, NULL, NULL);
            INSERT INTO NormalizedTimes VALUES (136, 'exact', 1190, NULL, NULL);
            INSERT INTO Relationships VALUES (1030, 130, 131, '前后演变', '演变·改称', '改名');
            INSERT INTO Relationships VALUES (1031, 132, 133, '前后演变', '演变·改称', '改名');
            INSERT INTO Relationships VALUES (1032, 134, 135, '前后演变', '演变·改称', '改名');
            INSERT INTO Relationships VALUES (1033, 135, 136, '前后演变', '演变·改称', '改名');

            -- 5. 纯寄禄阶官同日名号递补：政和六年 假承务郎->登仕郎->修职郎（三者不可串并）
            --    与政和二年内侍借名：西头供奉官->秉义郎、西头供奉官->左侍禁->忠训郎（两组必须各自保持独立）
            INSERT INTO Entities VALUES (40, '假承务郎', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (41, '登仕郎', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (42, '修职郎', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (140, 40, '北宋政和六年十一月', '改登仕郎', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (141, 41, '北宋政和六年十一月', '登仕郎阶', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (142, 42, '北宋政和六年十一月', '由登仕郎改', 'rename', 'jilu');
            INSERT INTO NormalizedTimes VALUES (140, 'exact', 1116, 11, NULL);
            INSERT INTO NormalizedTimes VALUES (141, 'exact', 1116, 11, NULL);
            INSERT INTO NormalizedTimes VALUES (142, 'exact', 1116, 11, NULL);
            INSERT INTO Relationships VALUES (1040, 140, 141, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1041, 141, 142, '前后演变', '演变·改称', '官职改称');

            INSERT INTO Entities VALUES (50, '西头供奉官', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (51, '秉义郎', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (52, '左侍禁', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (53, '忠训郎', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (150, 50, '北宋政和二年九月二十五日', '武阶易秉义郎', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (151, 51, '北宋政和二年九月二十五日', '由西头供奉官改', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (152, 50, '北宋政和二年九月', '内侍借名左侍禁', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (153, 52, '北宋政和二年九月', '承接内侍名', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (154, 52, '北宋政和二年九月二十五日', '武阶易忠训郎', 'rename', 'jilu');
            INSERT INTO Timepoints VALUES (155, 53, '北宋政和二年九月二十五日', '由左侍禁改', 'rename', 'jilu');
            INSERT INTO NormalizedTimes VALUES (150, 'exact', 1112, 9, 25);
            INSERT INTO NormalizedTimes VALUES (151, 'exact', 1112, 9, 25);
            INSERT INTO NormalizedTimes VALUES (152, 'exact', 1112, 9, NULL);
            INSERT INTO NormalizedTimes VALUES (153, 'exact', 1112, 9, NULL);
            INSERT INTO NormalizedTimes VALUES (154, 'exact', 1112, 9, 25);
            INSERT INTO NormalizedTimes VALUES (155, 'exact', 1112, 9, 25);
            INSERT INTO Relationships VALUES (1050, 150, 151, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1051, 152, 153, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1052, 154, 155, '前后演变', '演变·改称', '官职改称');

            -- 6. 非主体演变边去噪：同 TP 另有 职掌·移交 边，不应阻止纯 1:1 改称归并
            INSERT INTO Entities VALUES (60, '守阙进奏官', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (61, '拣中副知', '官职', '', NULL, NULL);
            INSERT INTO Entities VALUES (62, '无关官职', '官职', '', NULL, NULL);
            INSERT INTO Timepoints VALUES (160, 60, '北宋咸平四年九月', '改名拣中副知', 'rename', 'clerk');
            INSERT INTO Timepoints VALUES (161, 61, '北宋咸平四年九月', '由守阙进奏官改', 'rename', 'clerk');
            INSERT INTO Timepoints VALUES (162, 62, '北宋咸平四年九月', '职事移交', 'duty_transfer', 'clerk');
            INSERT INTO Relationships VALUES (1060, 160, 161, '前后演变', '演变·改称', '官职改称');
            INSERT INTO Relationships VALUES (1061, 160, 162, '前后演变', '职掌·移交', '官职职事移交与共掌');
        """)

        P4.recompute_canonical_entities(conn)
        canons = dict(conn.execute("SELECT id, canonical_entity_id FROM Entities").fetchall())
        notes = dict(conn.execute("SELECT id, identity_note FROM Entities").fetchall())

        # 1. 御药院 <-> 内药局 归并
        self.assertEqual(canons[1], canons[2])
        # 2. 勾当/干办/主管御药院 归并；枢密院编修文字 1->2 分拆不归并
        self.assertEqual(canons[10], canons[11])
        self.assertEqual(canons[10], canons[12])
        self.assertEqual(len({canons[13], canons[14], canons[15]}), 3)
        # 3. 给事中 != 通议大夫；判太常礼院 != 判太常寺
        self.assertNotEqual(canons[20], canons[21])
        self.assertNotEqual(canons[22], canons[23])
        # 4. 左藏南库跨期桥断开：左藏东库不与南宋三库串并；左藏西上库 <-> 封桩下库保持归并；E30 获注 identity_note
        self.assertNotEqual(canons[31], canons[30])
        self.assertNotEqual(canons[31], canons[32])
        self.assertNotEqual(canons[31], canons[33])
        self.assertEqual(canons[33], canons[34])
        self.assertIn("跨期同名异体", notes[30] or "")
        # 5. 登仕郎递补三者分开；西头供奉官=秉义郎、左侍禁=忠训郎且两组不串并
        self.assertEqual(len({canons[40], canons[41], canons[42]}), 3)
        self.assertEqual(canons[50], canons[51])
        self.assertEqual(canons[52], canons[53])
        self.assertNotEqual(canons[50], canons[52])
        # 6. 非主体边去噪：守阙进奏官 <-> 拣中副知 归并
        self.assertEqual(canons[60], canons[61])
        self.assertNotEqual(canons[60], canons[62])
        conn.close()


if __name__ == "__main__":
    unittest.main()
