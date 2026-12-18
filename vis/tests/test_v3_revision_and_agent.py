#!/usr/bin/env python3
"""Comprehensive unit tests for Phase 3 Pure V3 write-side curation (`V3RevisionStore` + `ScribeAgent`)."""

from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "vis" / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from payload_builder import build_payload_from_dbs  # noqa: E402
from revision_agent import (  # noqa: E402
    AgentToolbox,
    execute_approved_proposals,
    run_revision_agent,
)
from revision_store import RevisionError  # noqa: E402
from v3_revision_store import V3RevisionStore  # noqa: E402
from v3_schema import (  # noqa: E402
    compile_atomic_operations,
    ensure_time_expression,
    init_v3_db,
)


def _create_mini_dict_db(path: Path) -> Path:
    with closing(sqlite3.connect(str(path))) as conn:
        conn.execute(
            """CREATE TABLE chapter1t12 (
                id INTEGER PRIMARY KEY,
                title TEXT,
                catalog TEXT,
                page TEXT,
                text TEXT,
                fields TEXT
            )"""
        )
        conn.execute(
            "INSERT INTO chapter1t12 VALUES (101, '三司', '中央机构', '120', '宋初置三司，领盐铁、度支、户部。元丰五年五月罢三司。', '')"
        )
        conn.execute(
            "INSERT INTO chapter1t12 VALUES (102, '盐铁', '中央机构', '121', '三司分部之一，建隆元年置，元丰五年罢。', '')"
        )
        conn.execute(
            "INSERT INTO chapter1t12 VALUES (103, '户部', '中央机构', '122', '尚书省六部之一，元丰五年受三司职事。', '')"
        )
        conn.commit()
    return path


def _create_sample_v3_db(path: Path) -> tuple[Path, dict[str, int]]:
    conn = init_v3_db(path, pipeline_tag="test_v3_phase3")
    with closing(conn):
        t960, _ = ensure_time_expression(conn, "建隆元年")
        t1082, _ = ensure_time_expression(conn, "元丰五年五月")

        e_sansi = int(conn.execute(
            "INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('三司', '机构', '中央机构', 101)"
        ).lastrowid)
        e_yantie = int(conn.execute(
            "INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('盐铁', '机构', '中央机构', 102)"
        ).lastrowid)
        e_hubu = int(conn.execute(
            "INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('户部', '机构', '中央机构', 103)"
        ).lastrowid)
        e_shi = int(conn.execute(
            "INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('三司使', '官职', NULL, 101)"
        ).lastrowid)

        ev960 = int(conn.execute(
            "INSERT INTO Events(time_id, summary) VALUES (?, '宋初置三司及盐铁')", (t960,)
        ).lastrowid)
        ev1082 = int(conn.execute(
            "INSERT INTO Events(time_id, summary) VALUES (?, '元丰五年五月罢三司')", (t1082,)
        ).lastrowid)

        st_sansi_act = int(conn.execute(
            "INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '宋初置三司', 'activate')",
            (e_sansi, t960, ev960),
        ).lastrowid)
        st_sansi_deact = int(conn.execute(
            "INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '元丰五年五月罢三司', 'deactivate')",
            (e_sansi, t1082, ev1082),
        ).lastrowid)
        st_yantie_act = int(conn.execute(
            "INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '建隆元年置盐铁', 'activate')",
            (e_yantie, t960, ev960),
        ).lastrowid)
        st_yantie_deact = int(conn.execute(
            "INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '元丰五年五月罢盐铁', 'deactivate')",
            (e_yantie, t1082, ev1082),
        ).lastrowid)
        st_hubu_act = int(conn.execute(
            "INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '建隆元年置户部', 'activate')",
            (e_hubu, t960, ev960),
        ).lastrowid)

        rel_hier = int(conn.execute(
            """INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, control_mode, summary)
               VALUES (?, ?, ?, ?, '上下级机构', 'attach', 'actual', '盐铁隶三司')""",
            (ev960, t960, e_sansi, e_yantie),
        ).lastrowid)
        rel_staff = int(conn.execute(
            """INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, staff_role, quota_min, quota_max, quota_text, summary)
               VALUES (?, ?, ?, ?, '编制隶属', 'assign', '长官', 1, 1, '一人', '三司置三司使一人')""",
            (ev960, t960, e_sansi, e_shi),
        ).lastrowid)

        c_st = int(conn.execute(
            "INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation) VALUES ('EntityStates', ?, 101, '《辞典》p.120', '宋初置三司')",
            (st_sansi_act,),
        ).lastrowid)
        c_rel = int(conn.execute(
            "INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation) VALUES ('Relations', ?, 102, '《辞典》p.121', '三司分部之一')",
            (rel_hier,),
        ).lastrowid)

        compile_atomic_operations(conn)
        conn.commit()
    return path, {
        "sansi": e_sansi,
        "yantie": e_yantie,
        "hubu": e_hubu,
        "shi": e_shi,
        "st_sansi_act": st_sansi_act,
        "st_sansi_deact": st_sansi_deact,
        "st_yantie_act": st_yantie_act,
        "st_yantie_deact": st_yantie_deact,
        "st_hubu_act": st_hubu_act,
        "rel_hier": rel_hier,
        "rel_staff": rel_staff,
        "c_st": c_st,
        "c_rel": c_rel,
    }


def _build_evolution_bytes(entries_db: Path, dict_db: Path, entity_id: int) -> bytes:
    payload = build_payload_from_dbs(entries_db=entries_db, dict_db=dict_db, dict_table="chapter1t12")
    with tempfile.TemporaryDirectory(prefix="v3-evo-test-") as td:
        pjson = Path(td) / "core.json"
        out_json = Path(td) / "data.json"
        pjson.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        subprocess.run(
            [
                "node",
                str(REPO_ROOT / "vis/frontend/scripts/build_institution_evolution.mjs"),
                "--root-id",
                str(entity_id),
                "--core",
                str(pjson),
                "--entries-db",
                str(entries_db),
                "--output",
                str(out_json),
            ],
            cwd=str(REPO_ROOT / "vis/frontend"),
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
        data = json.loads(out_json.read_text(encoding="utf-8"))
        return json.dumps({"data": data, "entries": {}}, ensure_ascii=False).encode("utf-8")


class TestV3RevisionStore(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(prefix="test-v3-rev-")
        self.root = Path(self._td.name)
        self.dict_db = _create_mini_dict_db(self.root / "dict.db")
        self.v3_db, self.ids = _create_sample_v3_db(self.root / "entries_v3.db")
        self.store = V3RevisionStore(self.v3_db, dict_db=self.dict_db)

    def tearDown(self):
        self._td.cleanup()

    def test_rejects_v2_database(self):
        v2_db = self.root / "legacy_v2.db"
        with closing(sqlite3.connect(str(v2_db))) as conn:
            conn.execute("CREATE TABLE Entities(id INTEGER PRIMARY KEY, title TEXT)")
            conn.execute("CREATE TABLE Timepoints(id INTEGER PRIMARY KEY, entity_id INTEGER)")
            conn.commit()
        with self.assertRaises(RevisionError) as ctx:
            V3RevisionStore(v2_db)
        self.assertEqual(ctx.exception.code, "SCHEMA_MISMATCH")

    def test_add_group_tmp_refs_undo_redo_commit_and_restore(self):
        st0 = self.store.state()
        self.assertEqual(st0["schema_version"], 3)
        baseline_hash = st0["baseline"]
        self.assertIsNone(self.store.draft_key())

        res = self.store.add_group({
            "label": "补录度支分部与职事",
            "reason": "据辞典补建度支分部并隶属三司",
            "operations": [
                {
                    "action": "insert",
                    "target_table": "Entities",
                    "target_id": "tmp:duzhi",
                    "after": {"title": "度支", "type": "机构", "inst_category": "中央机构", "source_entry_id": 101},
                },
                {
                    "action": "insert",
                    "target_table": "EntityStates",
                    "target_id": "tmp:st_duzhi",
                    "after": {
                        "entity_id": "tmp:duzhi",
                        "raw_time": "建隆元年",
                        "summary": "宋初置度支",
                        "lifecycle_effect": "activate",
                    },
                },
                {
                    "action": "insert",
                    "target_table": "Relations",
                    "target_id": "tmp:rel_duzhi",
                    "after": {
                        "raw_time": "建隆元年",
                        "subject_entity_id": self.ids["sansi"],
                        "object_entity_id": "tmp:duzhi",
                        "relation_type": "上下级机构",
                        "edge_action": "attach",
                        "control_mode": "actual",
                        "summary": "度支隶三司",
                    },
                },
                {
                    "action": "insert",
                    "target_table": "DutyAssignments",
                    "target_id": "tmp:da_duzhi",
                    "after": {
                        "raw_time": "建隆元年",
                        "entity_id": "tmp:duzhi",
                        "duty_name": "掌天下财赋出纳",
                        "duty_category": "财赋",
                        "action": "assign",
                        "summary": "度支掌财赋出纳",
                    },
                },
                {
                    "action": "insert",
                    "target_table": "Citations",
                    "target_id": "tmp:cit_duzhi",
                    "after": {
                        "target_table": "Relations",
                        "target_id": "tmp:rel_duzhi",
                        "dict_entry_id": 101,
                        "citation": "《辞典》p.120",
                        "quotation": "领盐铁、度支、户部",
                    },
                },
            ],
        })
        self.assertIsNotNone(self.store.draft_key())
        self.assertEqual(res["state"]["draft"]["group_count"], 1)
        self.assertTrue(res["state"]["draft"]["can_undo"])
        self.assertEqual(len(res["preview"]["patch"]["Entities"]["upsert"]), 1)
        self.assertEqual(res["preview"]["patch"]["Entities"]["upsert"][0]["title"], "度支")

        # Undo & Redo
        u = self.store.undo()
        self.assertEqual(u["draft"]["group_count"], 0)
        self.assertIsNone(self.store.draft_key())
        r = self.store.redo()
        self.assertEqual(r["draft"]["group_count"], 1)

        # Commit to main V3 DB
        c = self.store.commit("补录度支与财赋职事")
        self.assertEqual(c["state"]["draft"]["group_count"], 0)
        self.assertTrue(self.store.rollback_backup_path.is_file())
        with closing(sqlite3.connect(str(self.v3_db))) as conn:
            duzhi = conn.execute("SELECT id FROM Entities WHERE title='度支'").fetchone()
            self.assertIsNotNone(duzhi)
            ao_attach = conn.execute(
                "SELECT subtype_code, subtype_label FROM AtomicOperations WHERE axis='B' AND subtype_code=10"
            ).fetchall()
            self.assertGreaterEqual(len(ao_attach), 2)
            ao_duty = conn.execute(
                "SELECT subtype_code, subtype_label FROM AtomicOperations WHERE axis='C' AND subtype_code=14"
            ).fetchall()
            self.assertEqual(len(ao_duty), 1)

        # Restore back to baseline
        rst = self.store.restore(baseline_hash, summary="测试回滚至初始基线")
        self.assertNotEqual(rst["commit"]["hash"], baseline_hash)
        with closing(sqlite3.connect(str(self.v3_db))) as conn:
            self.assertIsNone(conn.execute("SELECT id FROM Entities WHERE title='度支'").fetchone())

    def test_zero_provenance_loss_and_migration(self):
        # Deleting a state that still has Citations MUST fail with PROVENANCE_REMAINING
        with self.assertRaises(RevisionError) as ctx:
            self.store.add_group({
                "label": "非法静默删状态",
                "operations": [
                    {"action": "delete", "target_table": "EntityStates", "target_id": self.ids["st_sansi_act"]}
                ],
            })
        self.assertEqual(ctx.exception.code, "PROVENANCE_REMAINING")

        # Migrating the citation first in the same atomic group succeeds cleanly
        res = self.store.add_group({
            "label": "先迁引文再删状态",
            "operations": [
                {
                    "action": "update",
                    "target_table": "Citations",
                    "target_id": self.ids["c_st"],
                    "after": {"target_table": "Entities", "target_id": self.ids["sansi"]},
                },
                {
                    "action": "delete",
                    "target_table": "EntityStates",
                    "target_id": self.ids["st_sansi_act"],
                },
            ],
        })
        self.assertEqual(res["state"]["draft"]["group_count"], 1)

    def test_rejects_v2_tables_type_purity_and_cycle(self):
        # Reject V2 table name
        with self.assertRaises(RevisionError) as ctx1:
            self.store.add_group({
                "label": "非法 V2 表",
                "operations": [{"action": "insert", "target_table": "Timepoints", "after": {"raw_time": "建隆元年"}}],
            })
        self.assertEqual(ctx1.exception.code, "UNEDITABLE_TABLE")

        # Reject type purity violation (上下级机构 linking 官职)
        with self.assertRaises(RevisionError) as ctx2:
            self.store.add_group({
                "label": "官职误入上下级",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relations",
                    "after": {
                        "raw_time": "建隆元年",
                        "subject_entity_id": self.ids["sansi"],
                        "object_entity_id": self.ids["shi"],
                        "relation_type": "上下级机构",
                        "edge_action": "attach",
                    },
                }],
            })
        self.assertEqual(ctx2.exception.code, "TYPE_PURITY_ERROR")

        # Reject 2-cycle hierarchy (盐铁 -> 三司 while 三司 -> 盐铁 exists)
        with self.assertRaises(RevisionError) as ctx3:
            self.store.add_group({
                "label": "反向成环",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relations",
                    "after": {
                        "raw_time": "建隆元年",
                        "subject_entity_id": self.ids["yantie"],
                        "object_entity_id": self.ids["sansi"],
                        "relation_type": "上下级机构",
                        "edge_action": "attach",
                    },
                }],
            })
        self.assertEqual(ctx3.exception.code, "HIERARCHY_CYCLE")

    def test_delete_entity_preview(self):
        prev = self.store.delete_entity_preview(self.ids["sansi"])
        self.assertEqual(prev["title"], "三司")
        self.assertEqual(prev["dependent_counts"]["EntityStates"], 2)
        self.assertEqual(prev["dependent_counts"]["Relations"], 2)
        self.assertFalse(prev["can_delete_directly"])


class TestV3ScribeAgent(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(prefix="test-v3-agent-")
        self.root = Path(self._td.name)
        self.dict_db = _create_mini_dict_db(self.root / "dict.db")
        self.v3_db, self.ids = _create_sample_v3_db(self.root / "entries_v3.db")
        self.store = V3RevisionStore(self.v3_db, dict_db=self.dict_db)

    def tearDown(self):
        self._td.cleanup()

    def _make_toolbox(self, *, with_preflight: bool = True, retrieved_ancient: list[tuple[str, str]] | None = None):
        evo_loader = None
        sandbox_loader = None
        if with_preflight:
            def _evo(eid: int) -> bytes:
                return _build_evolution_bytes(self.store.entries_db, self.dict_db, eid)

            def _sb(sb_db: Path, eid: int) -> bytes:
                return _build_evolution_bytes(sb_db, self.dict_db, eid)

            evo_loader = _evo
            sandbox_loader = _sb
        return AgentToolbox(
            self.v3_db,
            self.dict_db,
            dict_table="chapter1t12",
            revision_store=self.store,
            evolution_loader=evo_loader,
            sandbox_evolution_loader=sandbox_loader,
            context_entity_id=self.ids["sansi"],
            retrieved_ancient_texts=retrieved_ancient,
        )

    def test_get_entity_record_pure_v3(self):
        tb = self._make_toolbox(with_preflight=False)
        self.assertTrue(tb._is_v3_db())
        obs, _ = tb.execute("get_entity_record", {"entity_id": self.ids["sansi"]})
        self.assertTrue(obs["ok"])
        self.assertEqual(obs["schema_version"], 3)
        self.assertEqual(obs["entity"]["title"], "三司")
        self.assertEqual(len(obs["entity_states"]), 2)
        self.assertEqual(len(obs["relations"]), 2)
        self.assertNotIn("timepoints", obs)
        self.assertNotIn("relationships", obs)
        self.assertGreaterEqual(len(obs["atomic_operations"]), 2)

    def test_propose_revision_and_execute_end_to_end(self):
        tb = self._make_toolbox(with_preflight=True)
        obs, _ = tb.execute("propose_revision", {
            "title": "补录元丰五年三司职事移交户部",
            "reason": "据辞典第122页户部条，元丰五年五月三司罢后财赋职事归于户部。",
            "ops": [
                {
                    "table": "DutyAssignments",
                    "action": "insert",
                    "id": "tmp:da_hubu",
                    "values": {
                        "raw_time": "元丰五年五月",
                        "entity_id": self.ids["hubu"],
                        "duty_name": "掌天下财赋",
                        "duty_category": "财赋",
                        "action": "assign",
                        "summary": "户部受三司财赋职事",
                    },
                },
                {
                    "table": "Citations",
                    "action": "insert",
                    "id": "tmp:cit_hubu",
                    "values": {
                        "target_table": "DutyAssignments",
                        "target_id": "tmp:da_hubu",
                        "dict_entry_id": 103,
                        "citation": "《辞典》p.122",
                        "quotation": "元丰五年受三司职事",
                    },
                },
            ],
        })
        self.assertTrue(obs["ok"], msg=obs)
        self.assertEqual(obs["schema_version"], 3)
        self.assertTrue(obs["preflight"]["checked"])
        self.assertEqual(len(tb.proposals), 1)

        # Execute approved V3 proposal into draft, then commit to V3 DB
        exec_res = execute_approved_proposals(
            self.store,
            proposals=[tb.proposals[0]],
            original=tb.proposals[0],
            toolbox=tb,
            goal="补录户部职事",
        )
        self.assertTrue(exec_res["ok"])
        self.assertEqual(self.store.state()["draft"]["group_count"], 1)

        self.store.commit("确认户部职事补录")
        with closing(sqlite3.connect(str(self.v3_db))) as conn:
            cnt = conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE entity_id=?", (self.ids["hubu"],)).fetchone()[0]
            self.assertEqual(cnt, 1)

    def test_propose_revision_guards_ungrounded_ancient_and_r11_regression(self):
        tb = self._make_toolbox(with_preflight=True, retrieved_ancient=[])

        # 1) Reject ungrounded ancient source quote
        bad_quote, _ = tb.execute("propose_revision", {
            "title": "伪造宋史引文测试",
            "reason": "测试古籍防伪拦截",
            "ops": [{
                "table": "Citations",
                "action": "insert",
                "id": "tmp:bad_cit",
                "values": {
                    "target_table": "Entities",
                    "target_id": self.ids["sansi"],
                    "dict_entry_id": 101,
                    "citation": "《宋史·职官志》",
                    "quotation": "这是一句从未检索过的捏造引文",
                },
            }],
        })
        self.assertFalse(bad_quote["ok"])
        self.assertEqual(bad_quote.get("code"), "ANCIENT_QUOTE_UNGROUNDED")

        # 2) Reject V2 table name in V3 mode
        bad_v2, _ = tb.execute("propose_revision", {
            "title": "误用 V2 表名",
            "reason": "测试 V3 纯净表校验",
            "ops": [{"table": "Timepoints", "action": "insert", "values": {"raw_time": "元丰五年"}}],
        })
        self.assertFalse(bad_v2["ok"])

        # 3) Real R11 preflight regression guard: adding a post-abolition attest on 三司 (deactivated 1082) in 1090
        bad_r11, _ = tb.execute("propose_revision", {
            "title": "误加罢废后存续记载",
            "reason": "测试 R11 写前沙盒零回归拦截",
            "ops": [{
                "table": "EntityStates",
                "action": "insert",
                "id": "tmp:st_1090",
                "values": {
                    "entity_id": self.ids["sansi"],
                    "raw_time": "元祐五年",
                    "summary": "元祐五年仍见三司",
                    "lifecycle_effect": "attest",
                },
            }],
        })
        self.assertFalse(bad_r11["ok"])
        self.assertEqual(bad_r11.get("code"), "PREFLIGHT_INVARIANT_REGRESSION")
        self.assertTrue(any(it.get("ruleCode") == "R11" for it in bad_r11.get("new_errors") or []))
        self.assertEqual(len(tb.proposals), 0)

    def test_run_revision_agent_injects_v3_prompt_and_tool_schema(self):
        captured: dict[str, object] = {}

        def _fake_llm(messages, tools):
            captured["system"] = messages[0]["content"]
            captured["tools"] = tools
            return {"content": "已完成纯 V3 核查。", "tool_calls": [], "model": "mock-v3"}

        out = run_revision_agent(
            goal="检查三司在 V3 下的结构",
            entries_db=self.v3_db,
            dict_db=self.dict_db,
            revision_store=self.store,
            completion_fn=_fake_llm,
        )
        self.assertTrue(out["ok"])
        self.assertIn("纯 V3 解耦数据库", str(captured["system"]))
        prop_tool = next(
            t for t in captured["tools"]  # type: ignore[union-attr]
            if (t.get("function") or {}).get("name") == "propose_revision"
        )
        table_enum = prop_tool["function"]["parameters"]["properties"]["ops"]["items"]["properties"]["table"]["enum"]
        self.assertEqual(
            table_enum,
            ["Entities", "EntityStates", "Relations", "DutyAssignments", "DataConflicts", "Citations"],
        )
        self.assertNotIn("Timepoints", table_enum)
        self.assertNotIn("Relationships", table_enum)


if __name__ == "__main__":
    unittest.main()
