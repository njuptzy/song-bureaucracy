#!/usr/bin/env python3
"""Comprehensive pure-V3 unit & end-to-end tests for `song-historiography-extract`."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

import sys
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
REPO_ROOT = SCRIPT_DIR.parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from materialize_cluster import materialize_cluster_dir  # noqa: E402
from verify_cluster import run_verification  # noqa: E402
from vis.backend.v3_schema import V3_CORE_TABLES, detect_schema_version  # noqa: E402


def _make_mock_dict_db(path: Path) -> None:
    con = sqlite3.connect(str(path))
    con.execute("""
        CREATE TABLE chapter1t12 (
            id INTEGER PRIMARY KEY,
            title TEXT,
            catalog TEXT,
            page TEXT,
            text TEXT,
            fields TEXT
        )
    """)
    entries = [
        (
            978, "三司",
            "宋代官制辞典/I.职官条目分类目录/第三编 北宋前期中枢机构类/四、三司门",
            "125",
            "宋代前期最高财政机关。又称计省，与中书、枢密院合称省府。宋初沿五代旧制置三司。元丰五年五月改制罢三司，财赋大权归尚书省户部。掌邦国财用之大计。",
            json.dumps({"沿革": "元丰五年五月罢三司", "职掌": "掌邦国财用之大计"}, ensure_ascii=False),
        ),
        (
            985, "三司使",
            "宋代官制辞典/I.职官条目分类目录/第三编 北宋前期中枢机构类/四、三司门",
            "126",
            "三司长官。定员一人，正三品，差遣。端拱年间曾以参知政事兼领三司。下辖三司副使。景德年间与户部使兼任。",
            json.dumps({"员额": "定员一人", "品级": "正三品"}, ensure_ascii=False),
        ),
        (
            1002, "三司副使",
            "宋代官制辞典/I.职官条目分类目录/第三编 北宋前期中枢机构类/四、三司门",
            "128",
            "三司副贰，佐三司使。初置一人，后增至三人。元丰五年五月改制省罢，改称户部侍郎。",
            json.dumps({"员额": "初置一人，后增至三人"}, ensure_ascii=False),
        ),
        (
            2957, "左藏库",
            "宋代官制辞典/I.职官条目分类目录/第五编 元丰正名后中枢机构类之二/九、太府寺门",
            "366",
            "宋代国库。宋初置左藏库隶三司，熙宁三年改隶太府寺，元丰五年五月复定隶太府寺。掌四方财赋之入。熙宁年间曾将部分茶税收纳移交市易务。",
            json.dumps({"隶属": "宋初置左藏库隶三司，元丰五年五月改隶太府寺"}, ensure_ascii=False),
        ),
        (
            1067, "勾院",
            "宋代官制辞典/I.职官条目分类目录/第三编 北宋前期中枢机构类/四、三司门",
            "139",
            "咸平六年七月合三部勾院为三司都勾院。熙宁七年复以三部勾院合为三司勾院。",
            json.dumps({}, ensure_ascii=False),
        ),
        (
            1757, "尚书省户部",
            "宋代官制辞典/I.职官条目分类目录/第四编 元丰正名后中枢机构类之一/三、尚书省六部门/户部",
            "224",
            "元丰前名存实废。元丰五年五月改制举职实掌，承三司财赋之权。",
            json.dumps({}, ensure_ascii=False),
        ),
        (
            2940, "太府寺",
            "宋代官制辞典/I.职官条目分类目录/第五编 元丰正名后中枢机构类之二/九、太府寺门",
            "364",
            "九寺之一。宋初置，元丰五年五月举职，领左藏库诸司。",
            json.dumps({}, ensure_ascii=False),
        ),
        (
            2989, "在京市易务",
            "宋代官制辞典/I.职官条目分类目录/第五编 元丰正名后中枢机构类之二/九、太府寺门",
            "369",
            "熙宁年间置，掌平准物价与茶税收纳。",
            json.dumps({}, ensure_ascii=False),
        ),
    ]
    con.executemany("INSERT INTO chapter1t12 VALUES (?, ?, ?, ?, ?, ?)", entries)
    con.commit()
    con.close()


def _write_anchors(path: Path) -> None:
    path.write_text(json.dumps({
        "anchors": [
            {"key": "hubu", "title": "尚书省户部", "type": "机构", "inst_category": "中央机构", "source_entry_id": 1757},
            {"key": "taifu", "title": "太府寺", "type": "机构", "inst_category": "中央机构", "source_entry_id": 2940},
            {"key": "shiyi", "title": "在京市易务", "type": "机构", "inst_category": "中央机构", "source_entry_id": 2989},
        ]
    }, ensure_ascii=False), encoding="utf-8")


class HarnessV3Tests(unittest.TestCase):
    def test_end_to_end_v3_three_stages_decoupled_and_full_node_audit(self) -> None:
        """Clean V3 3-stage cluster: collective North Song does NOT pollute 三司, detach on surviving parent does NOT create phantom R8, and full Node L3/L4 audit passes."""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dict_db = root / "dict.db"
            _make_mock_dict_db(dict_db)
            anchors = root / "anchors.json"
            _write_anchors(anchors)
            cdir = root / "cluster_v3"
            cdir.mkdir()
            (cdir / "cluster_meta.json").write_text(json.dumps({"entry_ids": [978, 985, 1002, 2957]}), encoding="utf-8")

            # Stage 1: includes North Song collective `省府 -> 三司` AND reparenting `左藏库` while `三司` still survives (熙宁三年 1070)!
            (cdir / "stage_01_institutions.json").write_text(json.dumps({"ops": [
                {"op": "entity", "key": "sansi", "title": "三司", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 978, "quotes": [[978, "宋代前期最高财政机关"]]},
                {"op": "entity", "key": "shengfu", "title": "省府", "entity_type": "机构", "inst_category": "中央机构", "quotes": [[978, "与中书、枢密院合称省府"]]},
                {"op": "alias", "key": "sansi", "alias": "计省", "kind": "别称", "quotes": [[978, "又称计省"]]},
                {"op": "entity", "key": "zuozang", "title": "左藏库", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 2957, "quotes": [[2957, "宋代国库"]]},
                {"op": "ev_add", "key": "sansi", "raw_time": "宋初", "summary": "宋初置三司", "duty_state": "full", "quotes": [[978, "宋初沿五代旧制置三司"]]},
                {"op": "ev_add", "key": "taifu", "raw_time": "宋初", "summary": "宋初见存太府寺", "quotes": [[2957, "改隶太府寺"]]},
                {"op": "ev_add", "key": "zuozang", "parent": "sansi", "raw_time": "宋初", "summary": "宋初置左藏库隶三司", "quotes": [[2957, "宋初置左藏库隶三司"]]},
                # Collective North Song (960-1127) -> 三司 (abolished 1082.5): V3 decouples Relations from EntityStates, ZERO R11!
                {"op": "collective", "coll": "shengfu", "member": "sansi", "raw_time": "北宋", "summary": "省府统称含三司", "quotes": [[978, "与中书、枢密院合称省府"]]},
                # Reparenting while 三司 is STILL ALIVE (1070): V3 snapshot detach state machine must NOT produce phantom dual-parent R8!
                {"op": "ev_hierarchy", "old_parent": "sansi", "new_parent": "taifu", "children": ["zuozang"], "raw_time": "熙宁三年", "summary": "熙宁三年左藏库由三司改隶太府寺", "quotes": [[2957, "熙宁三年改隶太府寺"]]},
                {"op": "ev_remove", "key": "sansi", "raw_time": "元丰五年五月", "summary": "元丰改制罢三司", "quotes": [[978, "元丰五年五月改制罢三司"]]},
                {"op": "ev_update_attr", "key": "hubu", "raw_time": "元丰五年五月", "attr_kind": "duty_state", "duty_state": "full", "summary": "户部元丰举职", "quotes": [[978, "财赋大权归尚书省户部"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            # Stage 1 dry compile must emit compiled_skeleton.json
            rep1 = materialize_cluster_dir(cdir, out_db=cdir / "_dry_01.db", anchors_path=anchors, dict_db=dict_db, up_to_stage="stage_01")
            self.assertEqual(rep1["status"], "ok", rep1)
            skel = json.loads((cdir / "compiled_skeleton.json").read_text(encoding="utf-8"))
            self.assertEqual(skel["schema_version"], 3)
            sansi_skel = next(x for x in skel["institutions"] if x["key"] == "sansi")
            self.assertEqual(sansi_skel["exact_abolition"]["year"], 1082)
            self.assertEqual(sansi_skel["exact_abolition"]["month"], 5)

            # Stage 2: staffing & duties (using compiled_skeleton.json canonical raw_time `元丰五年五月`)
            (cdir / "stage_02_staffing_duties.json").write_text(json.dumps({"ops": [
                {"op": "entity", "key": "sansi_shi", "title": "三司使", "entity_type": "官职", "dict_id": 985, "quotes": [[985, "三司长官"]]},
                {"op": "entity", "key": "sansi_fushi", "title": "三司副使", "entity_type": "官职", "dict_id": 1002, "quotes": [[1002, "三司副贰"]]},
                {"op": "entity", "key": "hubu_shilang", "title": "户部侍郎", "entity_type": "官职", "quotes": [[1002, "改称户部侍郎"]]},
                {"op": "entity", "key": "canzhi", "title": "参知政事", "entity_type": "官职", "quotes": [[985, "参知政事兼领三司"]]},
                {"op": "staff", "org": "sansi", "office": "sansi_shi", "raw_time": "宋初", "staff_role": "长官", "office_role": "差遣", "grade": "正三品", "quota_min": 1, "quota_max": 1, "quota_text": "定员一人", "quota_scope": "per_office", "quotes": [[985, "定员一人，正三品，差遣"]]},
                {"op": "staff", "org": "sansi", "office": "sansi_fushi", "raw_time": "宋初", "staff_role": "副贰", "quota_min": 1, "quota_max": 1, "quota_text": "初置一人", "quota_scope": "per_office", "quotes": [[1002, "初置一人"]]},
                {"op": "office_hierarchy", "superior": "sansi_shi", "subordinate": "sansi_fushi", "raw_time": "宋初", "summary": "三司使统三司副使", "quotes": [[985, "下辖三司副使"]]},
                {"op": "ev_concurrent", "holder": "canzhi", "target": "sansi", "raw_time": "端拱年间", "action": "assign", "summary": "参知政事兼领三司", "quotes": [[985, "端拱年间曾以参知政事兼领三司"]]},
                {"op": "ev_staff", "org": "sansi", "office": "sansi_fushi", "raw_time": "元丰五年五月", "action": "revoke", "summary": "省罢三司副使", "quotes": [[1002, "元丰五年五月改制省罢"]]},
                {"op": "ev_rename", "old_key": "sansi_fushi", "new_key": "hubu_shilang", "raw_time": "元丰五年五月", "summary": "三司副使改称户部侍郎", "quotes": [[1002, "改称户部侍郎"]]},
                {"op": "duty", "key": "sansi", "duty_name": "掌邦国财用大计", "category": "财赋", "raw_time": "宋初", "quotes": [[978, "掌邦国财用之大计"]]},
                {"op": "duty", "key": "zuozang", "duty_name": "掌四方财赋之入", "category": "财赋", "raw_time": "宋初", "quotes": [[2957, "掌四方财赋之入"]]},
                {"op": "ev_duty_assign", "key": "zuozang", "duty_name": "掌四方财赋之入", "action": "assign", "category": "财赋", "raw_time": "宋初", "summary": "左藏库初掌财赋收纳", "quotes": [[2957, "掌四方财赋之入"]]},
                {"op": "ev_duty_transfer", "from_keys": ["zuozang"], "to_keys": ["shiyi"], "duty_name": "茶税收纳", "category": "财赋", "raw_time": "熙宁年间", "summary": "左藏库移交茶税收纳予市易务", "quotes": [[2957, "熙宁年间曾将部分茶税收纳移交市易务"]]},
                {"op": "ev_duty_evolve", "op_type": "split", "entity_key": "zuozang", "source_duties": ["掌四方财赋之入"], "target_duties": ["钱帛收纳", "茶税收纳"], "category": "财赋", "raw_time": "熙宁年间", "summary": "财赋收纳分拆", "quotes": [[2957, "熙宁年间曾将部分茶税收纳移交市易务"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            out_db = cdir / "cluster.db"
            rep = materialize_cluster_dir(cdir, out_db=out_db, anchors_path=anchors, dict_db=dict_db)
            self.assertEqual(rep["status"], "ok", rep)
            self.assertEqual(rep["schema_version"], 3)

            # Verify V3 decoupled purity: 三司 has ONLY 2 EntityStates (宋初 activate + 元丰五年五月 deactivate), NOT polluted by collective/hierarchy/staff/duty!
            con = sqlite3.connect(str(out_db))
            self.assertEqual(detect_schema_version(con), 3)
            for tbl in V3_CORE_TABLES:
                self.assertIsNotNone(con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (tbl,)).fetchone())
            sansi_states = con.execute(
                "SELECT es.lifecycle_effect, te.raw_time FROM EntityStates es JOIN Entities e ON e.id=es.entity_id JOIN TimeExpressions te ON te.id=es.time_id WHERE e.title='三司'"
            ).fetchall()
            self.assertEqual(sansi_states, [("activate", "宋初"), ("deactivate", "元丰五年五月")])
            # Verify #1 + #10 compiled under same event_id, and all E_D AtomicOperations have strict entity_id -> duty_id!
            ev_rows = con.execute("SELECT event_id, subtype_code FROM AtomicOperations WHERE subtype_code IN (1, 10)").fetchall()
            ev_by_code: dict[int, set[int]] = {}
            for ev_id, code in ev_rows:
                ev_by_code.setdefault(int(code), set()).add(int(ev_id))
            self.assertTrue(ev_by_code[1] & ev_by_code[10])
            duty_map = {int(r[0]): r[1] for r in con.execute("SELECT id, canonical_name FROM Duties").fetchall()}
            ent_map = {int(r[0]): r[1] for r in con.execute("SELECT id, title FROM Entities").fetchall()}
            for code, op_name, s_json, t_json, p_json in con.execute(
                "SELECT subtype_code, op, source_ids_json, target_ids_json, payload_json FROM AtomicOperations WHERE edge_kind='E_D'"
            ).fetchall():
                s_ids, t_ids, pl = json.loads(s_json), json.loads(t_json), json.loads(p_json)
                if pl.get("domain") == "duty":
                    self.assertTrue(all(d in duty_map for d in s_ids + t_ids))
                else:
                    self.assertEqual(ent_map[s_ids[0]], pl["holder"])
                    self.assertEqual(duty_map[t_ids[0]], pl["duty"])
            con.close()

            # Real Node L3 (12-year snapshots) + L4 (R1-R16 + 3-channel geometry + 100% dynamic coverage)
            vrep = run_verification(out_db, [978, 985, 1002, 2957], root / "vwork", dict_db=dict_db, skip_node_audit=False)
            self.assertEqual(vrep["status"], "pass_hard_gates", vrep)
            self.assertEqual(vrep["hard_errors"]["r1_r16_error_total"], 0)
            self.assertEqual(vrep["hard_errors"]["geometry_error_total"], 0)
            self.assertEqual(vrep["dynamic_coverage"]["covered"], vrep["dynamic_coverage"]["total"])
            # In year 1075 (after 1070 reparent, while 三司 is STILL ALIVE!), 左藏库 must be ONLY under 太府寺, NEVER under 三司!
            snap1075 = vrep["snapshots"]["1075"]
            self.assertNotIn("左藏库", snap1075["hubs"].get("三司", []))
            # Check ZERO R8 warnings across all evaluated hubs!
            all_r8 = [w for cr in vrep["checker_results"] for w in cr.get("warnings", []) if "R8" in w.get("rule", "")]
            self.assertEqual(all_r8, [], f"V3 detach state machine must eliminate phantom R8: {all_r8}")

    def test_compile_time_invariants_reject_all_illegal_graph_states(self) -> None:
        """I1-I7 compile-time invariant gate must reject every illegal V3 state with exact file[idx] provenance."""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dict_db = root / "dict.db"
            _make_mock_dict_db(dict_db)
            anchors = root / "anchors.json"
            _write_anchors(anchors)
            cdir = root / "illegal_cluster"
            cdir.mkdir()
            (cdir / "cluster_meta.json").write_text(json.dumps({"entry_ids": [978, 2957]}), encoding="utf-8")

            (cdir / "stage_01_institutions.json").write_text(json.dumps({"ops": [
                {"op": "entity", "key": "sansi", "title": "三司", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 978, "quotes": [[978, "宋代前期最高财政机关"]]},
                {"op": "entity", "key": "zuozang", "title": "左藏库", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 2957, "quotes": [[2957, "宋代国库"]]},
                {"op": "ev_add", "key": "sansi", "raw_time": "宋初", "summary": "置三司", "quotes": [[978, "宋初沿五代旧制置三司"]]},
                {"op": "ev_add", "key": "zuozang", "parent": "sansi", "raw_time": "宋初", "summary": "置左藏库隶三司", "quotes": [[2957, "宋初置左藏库隶三司"]]},
                # I3: bounded 北宋 (960-1127) overhanging 1082.5 abolition
                {"op": "attest", "key": "sansi", "raw_time": "北宋", "summary": "宽泛北宋见存", "quotes": [[978, "宋代前期最高财政机关"]]},
                # I4: detach at 1070, then duplicate detach at 1082.5 without intervening attach
                {"op": "ev_hierarchy", "old_parent": "sansi", "new_parent": "taifu", "children": ["zuozang"], "raw_time": "熙宁三年", "summary": "先改隶", "quotes": [[2957, "熙宁三年改隶太府寺"]]},
                {"op": "ev_hierarchy", "old_parent": "sansi", "children": ["zuozang"], "raw_time": "元丰五年五月", "summary": "重复脱离", "quotes": [[2957, "元丰五年五月改隶太府寺"]]},
                # I5: same-moment activate + deactivate clash on zuozang at 元丰五年五月
                {"op": "ev_add", "key": "zuozang", "raw_time": "元丰五年五月", "summary": "同刻复设", "quotes": [[2957, "元丰五年五月复定隶太府寺"]]},
                {"op": "ev_remove", "key": "zuozang", "raw_time": "元丰五年五月", "summary": "同刻罢废", "quotes": [[2957, "元丰五年五月复定隶太府寺"]]},
                # I6: hierarchy cycle (zuozang -> sansi while sansi -> zuozang exists)
                {"op": "hierarchy", "parent": "zuozang", "child": "sansi", "raw_time": "宋初", "summary": "反向循环", "quotes": [[2957, "宋初置左藏库隶三司"]]},
                # Abolish sansi at 1082.5
                {"op": "ev_remove", "key": "sansi", "raw_time": "元丰五年五月", "summary": "罢三司", "quotes": [[978, "元丰五年五月改制罢三司"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            (cdir / "stage_02_staffing_duties.json").write_text(json.dumps({"ops": [
                # I1: redundant #15 ev_duty_transfer at exact 1082.5 abolition
                {"op": "ev_duty_transfer", "from_keys": ["sansi"], "to_keys": ["hubu"], "duty_name": "掌邦国财用大计", "category": "财赋", "is_shared": False, "raw_time": "元丰五年五月", "summary": "冗余移交", "quotes": [[978, "财赋大权归尚书省户部"]]},
                # I2: parent-child oversight mislabeled as #15b is_shared
                {"op": "ev_duty_transfer", "from_keys": ["sansi"], "to_keys": ["zuozang"], "duty_name": "掌四方财赋之入", "category": "财赋", "is_shared": True, "raw_time": "熙宁二年", "summary": "上下级误标共掌", "quotes": [[2957, "掌四方财赋之入"]]},
                # I7: undocumented post-abolition duty at 1085 (after 1082.5 abolition)
                {"op": "duty", "key": "sansi", "duty_name": "掌邦国财用大计", "category": "财赋", "raw_time": "元丰八年", "summary": "罢废后活动", "quotes": [[978, "掌邦国财用之大计"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            rep = materialize_cluster_dir(cdir, out_db=cdir / "cluster.db", anchors_path=anchors, dict_db=dict_db)
            self.assertEqual(rep["status"], "error")
            joined = "\n".join(rep["errors"])
            for tag in ("[I1/R1", "[I2 ", "[I3/R11", "[I4/R8", "[I5/R13", "[I6/R14", "[I7/R11"):
                self.assertIn(tag, joined, f"Expected compile-time error {tag} in:\n{joined}")
            # Provenance pointers must cite stage & file[idx]
            self.assertIn("stage_01_institutions.json[", joined)
            self.assertIn("stage_02_staffing_duties.json[", joined)

    def test_honest_dictionary_gap_lifecycle_conflict_is_accepted_and_downgraded_to_warning(self) -> None:
        """Genuine dictionary omission (e.g. #1067 勾院 1003 merge -> 1074 merge without restoration date) documented via DataConflicts(lifecycle_conflict) compiles cleanly and produces 0 hard errors in R1-R16."""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dict_db = root / "dict.db"
            _make_mock_dict_db(dict_db)
            cdir = root / "gap_cluster"
            cdir.mkdir()
            (cdir / "cluster_meta.json").write_text(json.dumps({"entry_ids": [1067]}), encoding="utf-8")

            (cdir / "stage_01_institutions.json").write_text(json.dumps({"ops": [
                {"op": "entity", "key": "yantie_gou", "title": "三司盐铁勾院", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 1067, "quotes": [[1067, "三部勾院"]]},
                {"op": "entity", "key": "dugouyuan", "title": "三司都勾院", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 1067, "quotes": [[1067, "三司都勾院"]]},
                {"op": "entity", "key": "sansi_gou", "title": "三司勾院", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 1067, "quotes": [[1067, "三司勾院"]]},
                {"op": "ev_add", "key": "yantie_gou", "raw_time": "宋初", "summary": "宋初置盐铁勾院", "quotes": [[1067, "三部勾院"]]},
                {"op": "ev_transform", "sources": ["yantie_gou"], "targets": ["dugouyuan"], "subtype_code": 8, "source_survives": False, "target_preexists": False, "raw_time": "咸平六年七月", "summary": "合为三司都勾院", "quotes": [[1067, "咸平六年七月合三部勾院为三司都勾院"]]},
                # Post-merge attest at 1070 + 1074 second merge without dictionary stating restoration year — honestly documented via conflict!
                {"op": "attest", "key": "yantie_gou", "raw_time": "熙宁三年", "summary": "辞典续见三部勾院但漏载复分年", "quotes": [[1067, "三部勾院"]]},
                {"op": "ev_transform", "sources": ["yantie_gou"], "targets": ["sansi_gou"], "subtype_code": 8, "source_survives": False, "target_preexists": False, "raw_time": "熙宁七年", "summary": "复合为三司勾院", "quotes": [[1067, "熙宁七年复以三部勾院合为三司勾院"]]},
                {"op": "conflict", "entity_key": "yantie_gou", "conflict_type": "lifecycle_conflict", "summary": "辞典 1003 并为都勾院后直跳 1074 复并，漏载中间复分之年", "quotes": [[1067, "熙宁七年复以三部勾院合为三司勾院"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            out_db = cdir / "cluster.db"
            rep = materialize_cluster_dir(cdir, out_db=out_db, dict_db=dict_db)
            self.assertEqual(rep["status"], "ok", rep)

            vrep = run_verification(out_db, [1067], root / "vwork_gap", dict_db=dict_db, skip_node_audit=False)
            self.assertEqual(vrep["status"], "pass_hard_gates", vrep)
            self.assertEqual(vrep["hard_errors"]["r1_r16_error_total"], 0)
            doc_warns = [w for cr in vrep["checker_results"] for w in cr.get("warnings", []) if w.get("documentedConflict")]
            self.assertTrue(doc_warns, f"Expected documentedConflict warning in checker_results: {vrep['checker_results']}")

    def test_type_purity_and_out_of_scope_quote_rejections(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dict_db = root / "dict.db"
            _make_mock_dict_db(dict_db)
            cdir = root / "bad_cluster"
            cdir.mkdir()
            (cdir / "cluster_meta.json").write_text(json.dumps({"entry_ids": [978, 985]}), encoding="utf-8")

            (cdir / "stage_01_institutions.json").write_text(json.dumps({"ops": [
                {"op": "entity", "key": "sansi", "title": "三司", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 978, "quotes": [[978, "宋代前期最高财政机关"]]},
                {"op": "entity", "key": "sansi_shi", "title": "三司使", "entity_type": "官职", "dict_id": 985, "quotes": [[985, "三司长官"]]},
                {"op": "hierarchy", "parent": "sansi", "child": "sansi_shi", "raw_time": "宋初", "quotes": [[985, "三司长官"]]},
                {"op": "attest", "key": "sansi", "raw_time": "宋初", "quotes": [[2957, "宋初置左藏库隶三司"]]},
            ]}, ensure_ascii=False), encoding="utf-8")

            rep = materialize_cluster_dir(cdir, out_db=cdir / "cluster.db", dict_db=dict_db)
            self.assertEqual(rep["status"], "error")
            joined = "\n".join(rep["errors"])
            self.assertIn("名实类型违规", joined)
            self.assertIn("越界引文", joined)


if __name__ == "__main__":
    unittest.main()
