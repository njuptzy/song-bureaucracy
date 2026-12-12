#!/usr/bin/env python3
"""PROVA-GT 溯源驱动数据校订 Agent 单元测试（全 Mock，不触发真实大模型调用）。"""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from revision_agent import (  # noqa: E402
    AgentToolbox,
    ProvAgentSessionStore,
    RevisionAgentError,
    _serialize_tool_observation_for_llm,
    _should_nudge_revision_proposal,
    apply_agent_proposals_to_draft,
    execute_approved_proposals,
    list_agent_tools,
    respond_session_write,
    run_revision_agent,
    send_session_message,
)
from payload_builder import _normalized_time_payload  # noqa: E402
from revision_store import RevisionStore  # noqa: E402


def _create_sample_v2_dbs(tmp_dir: Path) -> tuple[Path, Path]:
    entries_db = tmp_dir / "entries_v2.db"
    dict_db = tmp_dir / "dict.db"

    conn = sqlite3.connect(str(entries_db))
    conn.executescript(
        """
        CREATE TABLE Entities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            type TEXT NOT NULL,
            canonical_entity_id INTEGER,
            inst_category TEXT,
            identity_note TEXT,
            source_entry_id INTEGER
        );
        CREATE TABLE EntityAliases (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER NOT NULL,
            alias TEXT NOT NULL,
            kind TEXT NOT NULL,
            period TEXT
        );
        CREATE TABLE Events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            raw_time TEXT NOT NULL,
            summary TEXT NOT NULL,
            participants_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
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
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id INTEGER,
            subject_tp_id INTEGER NOT NULL,
            object_tp_id INTEGER NOT NULL,
            relation_type TEXT NOT NULL,
            edge_action TEXT NOT NULL,
            control_mode TEXT,
            staff_role TEXT,
            quota_min INTEGER,
            quota_max INTEGER,
            quota_text TEXT,
            quota_scope TEXT
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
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
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            dict_entry_id INTEGER NOT NULL,
            citation TEXT NOT NULL,
            quotation TEXT NOT NULL,
            source_doc_id TEXT
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER,
            timepoint_id INTEGER,
            relation_id INTEGER,
            conflict_type TEXT NOT NULL,
            summary TEXT NOT NULL,
            sources_json TEXT NOT NULL DEFAULT '[]',
            resolution_status TEXT NOT NULL DEFAULT 'open'
        );
        CREATE TABLE Duties (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            canonical_name TEXT NOT NULL,
            category TEXT,
            description TEXT,
            parent_duty_id INTEGER
        );
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id INTEGER,
            duty_id INTEGER NOT NULL,
            timepoint_id INTEGER,
            entity_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            is_shared INTEGER NOT NULL DEFAULT 0,
            scope_note TEXT
        );
        CREATE TABLE DutyEvolutions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id INTEGER,
            source_duty_id INTEGER,
            target_duty_id INTEGER,
            timepoint_id INTEGER,
            op_type TEXT
        );

        INSERT INTO Entities (id, title, type, canonical_entity_id, inst_category, source_entry_id)
        VALUES (10, '三司', '机构', 10, '中央机构', 1),
               (11, '户部勾院', '机构', 11, '中央机构', 2);

        INSERT INTO Events (id, raw_time, summary, participants_json)
        VALUES (100, '北宋太平兴国八年三月七日', '分置盐铁、度支、户部三使，三司仍总三部', '[10]');

        INSERT INTO Timepoints (id, entity_id, event_id, raw_time, summary, lifecycle_effect)
        VALUES (1001, 10, 100, '北宋太平兴国八年三月七日', '分置盐铁、度支、户部三使，三司仍总三部', 'deactivate'),
               (1002, 11, NULL, '北宋开宝五年十二月', '盐铁、户部二勾院合并', 'deactivate');

        INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, month, day, sort_order)
        VALUES (1001, 'exact', 983, 983, 3, 7, 9830307),
               (1002, 'exact', 972, 972, 12, NULL, 9721200);

        INSERT INTO Citations (target_table, target_id, dict_entry_id, citation, quotation)
        VALUES ('Timepoints', 1001, 1, '《宋代官制辞典》第120页“三司”条', '太平兴国八年三月，分置三使，三司仍总三部。');
        """
    )
    conn.commit()
    conn.close()

    dconn = sqlite3.connect(str(dict_db))
    dconn.executescript(
        """
        CREATE TABLE chapter1t12 (
            id INTEGER PRIMARY KEY,
            title TEXT,
            catalog TEXT,
            page TEXT,
            text TEXT,
            fields TEXT
        );
        INSERT INTO chapter1t12 (id, title, catalog, page, text, fields)
        VALUES (1, '三司', '中央机构', '120', '宋初总掌财赋之机构。', '{"职源与沿革": "太平兴国八年三月，分置盐铁、度支、户部三使，三司仍总三部。"}');
        """
    )
    dconn.commit()
    dconn.close()
    return entries_db, dict_db


class RevisionAgentTests(unittest.TestCase):
    def test_tool_catalog_is_strictly_8_read_plus_2_propose(self):
        tools = list_agent_tools()
        inspect_names = {t["name"] for t in tools if t["category"] == "inspect"}
        propose_names = {t["name"] for t in tools if t["category"] == "propose"}
        self.assertEqual(
            inspect_names,
            {
                "search_entities",
                "get_entity_record",
                "read_dictionary_entry",
                "search_dictionary",
                "lookup_ancient_sources",
                "read_ancient_passage",
                "list_conflicts",
                "check_entity_invariants",
            },
        )
        self.assertEqual(propose_names, {"propose_revision", "propose_adjudication"})

    def test_react_loop_inspects_dictionary_and_stages_proposal_without_mutating_db(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)

            calls = {"n": 0}

            def mock_completion(messages, tools):
                calls["n"] += 1
                if calls["n"] == 1:
                    return {
                        "model": "mock-prov-agent",
                        "content": "先查询三司的数据库记录并回溯《宋代官制辞典》原文。",
                        "tool_calls": [
                            {"id": "c1", "function": {"name": "get_entity_record", "arguments": json.dumps({"entity_id": 10})}},
                            {"id": "c2", "function": {"name": "read_dictionary_entry", "arguments": json.dumps({"title": "三司"})}},
                        ],
                    }
                if calls["n"] == 2:
                    return {
                        "model": "mock-prov-agent",
                        "content": "原文载三司仍总三部，983年时间点错标为 deactivate，提出修改为 preserve。",
                        "tool_calls": [
                            {
                                "id": "c3",
                                "function": {
                                    "name": "propose_revision",
                                    "arguments": json.dumps(
                                        {
                                            "title": "修正三司 983 年存续标记",
                                            "reason": "辞典原文明确载三司仍总三部，并未罢废，应由 deactivate 改为 preserve。",
                                            "ops": [
                                                {
                                                    "table": "Timepoints",
                                                    "action": "update",
                                                    "id": 1001,
                                                    "values": {"lifecycle_effect": "preserve"},
                                                }
                                            ],
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ],
                    }
                return {
                    "model": "mock-prov-agent",
                    "content": "已完成核查：三司在 983 年仍总三部，已生成 1 组待确认修订提案。",
                    "tool_calls": [],
                }

            result = run_revision_agent(
                goal="核查三司 983 年的存续状态是否误标为罢废",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司", "year": 983},
                completion_fn=mock_completion,
            )

            self.assertTrue(result["ok"])
            self.assertEqual(result["model"], "mock-prov-agent")
            self.assertEqual(len(result["proposals"]), 1)
            prop = result["proposals"][0]
            self.assertEqual(prop["ops"][0]["before"]["lifecycle_effect"], "deactivate")
            self.assertEqual(prop["ops"][0]["values"]["lifecycle_effect"], "preserve")
            self.assertEqual(len(result["trace"]), 4)

            # Confirm the formal DB was NOT mutated during agent run
            conn = sqlite3.connect(str(entries_db))
            val = conn.execute("SELECT lifecycle_effect FROM Timepoints WHERE id = 1001").fetchone()[0]
            conn.close()
            self.assertEqual(val, "deactivate")

            # Simulate human expert inline-editing the atomic step before approving execution
            edited_prop = json.loads(json.dumps(prop))
            edited_prop["ops"][0]["values"]["lifecycle_effect"] = "attest"
            edited_prop["reason"] = "人工微调：改为 attest（见存记载）"
            edited_prop["human_edited"] = True

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            executed = execute_approved_proposals(
                store,
                proposals=[edited_prop],
                goal="修正三司 983 年存续状态",
            )
            self.assertTrue(executed["ok"])
            self.assertEqual(executed["executed_count"], 1)
            self.assertTrue(executed["execution_trace"][0]["human_edited"])
            self.assertEqual(executed["preview"]["state"]["draft"]["group_count"], 1)
            tp_patch = executed["preview"]["patch"]["timepoints"]
            tp_items = tp_patch.get("upsert") if isinstance(tp_patch, dict) and "upsert" in tp_patch else (
                [t for v in tp_patch.values() if isinstance(v, list) for t in v] if isinstance(tp_patch, dict) else []
            )
            tp_1001 = next(t for t in tp_items if int(t["id"]) == 1001)
            self.assertEqual(tp_1001["lifecycle_effect"], "attest")

    def test_prov_session_pauses_before_write_and_observes_draft_state_after_confirm(self):
        """验证 PROVA-GT Figure 3 & Figure 7 完整回环：READ → 暂停等 Confirm → 执行 WRITE → 自动 READ 观察草稿态新值 → 完成。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            sessions = ProvAgentSessionStore()

            observed_after_write = {}
            step_counter = {"n": 0}

            def mock_completion(messages, tools):
                step_counter["n"] += 1
                n = step_counter["n"]
                if n == 1:
                    return {
                        "model": "mock-prov-session",
                        "content": "先调用 READ 工具核查三司记录与辞典原文。",
                        "tool_calls": [
                            {"id": "r1", "function": {"name": "get_entity_record", "arguments": json.dumps({"entity_id": 10})}},
                            {"id": "r2", "function": {"name": "read_dictionary_entry", "arguments": json.dumps({"title": "三司"})}},
                        ],
                    }
                if n == 2:
                    return {
                        "model": "mock-prov-session",
                        "content": "发现 983 年时间点误标为 deactivate，提出修改为 preserve，请确认。",
                        "tool_calls": [
                            {
                                "id": "w1",
                                "function": {
                                    "name": "propose_revision",
                                    "arguments": json.dumps(
                                        {
                                            "title": "修正三司 983 年存续影响",
                                            "reason": "辞典原文载三司仍总三部，应为 preserve。",
                                            "ops": [
                                                {
                                                    "table": "Timepoints",
                                                    "action": "update",
                                                    "id": 1001,
                                                    "values": {"lifecycle_effect": "preserve"},
                                                }
                                            ],
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ],
                    }
                if n == 3:
                    return {
                        "model": "mock-prov-session",
                        "content": "操作已执行，再次调用 READ 工具观测最新草稿状态。",
                        "tool_calls": [
                            {"id": "r3", "function": {"name": "get_entity_record", "arguments": json.dumps({"entity_id": 10})}},
                        ],
                    }
                last_tool_msg = next(m for m in reversed(messages) if m.get("role") == "tool")
                parsed_obs = json.loads(last_tool_msg["content"])
                tp_1001 = next(t for t in parsed_obs["timepoints"] if t["id"] == 1001)
                observed_after_write["lifecycle_effect"] = tp_1001["lifecycle_effect"]
                observed_after_write["citation_id"] = tp_1001["citations"][0]["id"]
                return {
                    "model": "mock-prov-session",
                    "content": f"已观测到时间点 #1001 在草稿区更新为 {tp_1001['lifecycle_effect']}，任务完成。",
                    "tool_calls": [],
                }

            turn1 = send_session_message(
                message="核查三司 983 年的存续状态并修正",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司", "year": 983},
                revision_store=store,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(turn1["status"], "awaiting_confirmation")
            self.assertEqual(turn1["pending_count"], 1)
            write_card = next(item for item in turn1["timeline"] if item["type"] == "write_proposal")
            self.assertEqual(write_card["status"], "pending")

            # 确认时更改出处，不能沿用原审查结果，也不能消耗待确认卡。
            changed = dict(write_card["proposal"], ops=[{
                "table": "Citations", "action": "update", "id": 1,
                "values": {"citation": "《宋史》职官志"},
            }])
            with self.assertRaisesRegex(RevisionAgentError, "ANCIENT_QUOTE_UNGROUNDED"):
                respond_session_write(
                    session_id=turn1["session_id"], call_id="w1", decision="confirm",
                    entries_db=entries_db, dict_db=dict_db, revision_store=store,
                    session_store=sessions, edited_proposal=changed, continue_loop=False,
                )
            self.assertIsNone(store.draft_key())

            turn2 = respond_session_write(
                session_id=turn1["session_id"],
                call_id="w1",
                decision="confirm",
                entries_db=entries_db,
                dict_db=dict_db,
                revision_store=store,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(turn2["status"], "completed")
            self.assertEqual(turn2["pending_count"], 0)
            self.assertEqual(observed_after_write.get("lifecycle_effect"), "preserve")
            self.assertIsInstance(observed_after_write.get("citation_id"), int)
            self.assertIn("preview", turn2)
            executed_card = next(item for item in turn2["timeline"] if item["type"] == "write_proposal")
            self.assertEqual(executed_card["status"], "executed")

    def test_atomic_split_via_propose_revision_and_commit_with_legacy_ao_orphan_citations(self):
        """验证范式 C（四表原子组合拆分同名实体）+ 底库存在历史无关 AtomicOperations 孤儿引文时 commit 正常落盘。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Entities (id, title, type, canonical_entity_id, inst_category)
                VALUES (20, '祠部司', '机构', 20, '中央机构'),
                       (30, '开拆司', '机构', 30, '内廷机构');
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES
                    (2001, 20, '原文未载', '祠部司见存', 'attest'),
                    (3001, 30, '原文未载', '御药院办事机构', 'attest'),
                    (3002, 30, '原文未载', '祠部司办事部门', 'attest');
                INSERT INTO NormalizedTimes (timepoint_id, time_type)
                VALUES (2001, 'undated'), (3001, 'undated'), (3002, 'undated');
                INSERT INTO Duties (id, canonical_name) VALUES (1, '掌管文书收发');
                INSERT INTO DutyAssignments (id, duty_id, timepoint_id, entity_id, action)
                VALUES (701, 1, 3002, 30, 'attest');
                INSERT INTO Relationships (id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES
                    (501, 1001, 3001, '上下级机构', 'attest'),
                    (502, 2001, 3002, '上下级机构', 'attest');
                -- 注入一条离线构建期遗留的无关 AtomicOperations 历史孤儿引文，回归测试 commit 不被误杀
                INSERT INTO Citations (id, target_table, target_id, dict_entry_id, citation, quotation)
                VALUES (999, 'AtomicOperations', 88888, 1, '历史离线遗留算子引文', '测试孤儿隔离');
            """)
            conn.commit()
            conn.close()

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            tb = AgentToolbox(entries_db, dict_db, revision_store=store)
            obs, _ = tb.execute(
                "propose_revision",
                {
                    "title": "拆分同名实体 #30 开拆司",
                    "reason": "辞典两处分属御药院与祠部司，以原子原语新建实体并迁移 T3002",
                    "ops": [
                        {
                            "table": "Entities",
                            "action": "insert",
                            "id": "tmp:cibu_kaichai",
                            "values": {"title": "开拆司（祠部司）", "type": "机构", "inst_category": "中央机构"},
                        },
                        {
                            "table": "Entities",
                            "action": "update",
                            "id": 30,
                            "values": {"title": "开拆司（御药院）", "inst_category": "内廷机构"},
                        },
                        {
                            "table": "Timepoints",
                            "action": "update",
                            "id": 3002,
                            "values": {"entity_id": "tmp:cibu_kaichai"},
                        },
                        {
                            "table": "Citations",
                            "action": "insert",
                            "values": {
                                "target_table": "Entities",
                                "target_id": "tmp:cibu_kaichai",
                                "dict_entry_id": 1,
                                "citation": "《宋代官制辞典》第238页「开拆司」条",
                                "quotation": "祠部司办事部门。掌管文书收发。",
                            },
                        },
                    ],
                },
            )
            self.assertTrue(obs["ok"], msg=str(obs))
            res = execute_approved_proposals(store, proposals=tb.proposals, goal="拆分 #30")
            self.assertTrue(res["ok"])

            store.commit("原子拆分测试提交", origin="manual")
            c2 = sqlite3.connect(entries_db)
            c2.row_factory = sqlite3.Row
            self.assertEqual(c2.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(c2.execute("PRAGMA foreign_key_check").fetchall(), [])
            src_ent = c2.execute("SELECT title FROM Entities WHERE id = 30").fetchone()
            self.assertEqual(src_ent["title"], "开拆司（御药院）")
            new_ent = c2.execute("SELECT id, canonical_entity_id, inst_category FROM Entities WHERE title = '开拆司（祠部司）'").fetchone()
            self.assertIsNotNone(new_ent)
            self.assertEqual(new_ent["id"], new_ent["canonical_entity_id"])
            self.assertEqual(new_ent["inst_category"], "中央机构")
            r501_child = c2.execute("SELECT t.entity_id FROM Relationships r JOIN Timepoints t ON t.id=r.object_tp_id WHERE r.id=501").fetchone()[0]
            r502_child = c2.execute("SELECT t.entity_id FROM Relationships r JOIN Timepoints t ON t.id=r.object_tp_id WHERE r.id=502").fetchone()[0]
            da_ent = c2.execute("SELECT entity_id FROM DutyAssignments WHERE id=701").fetchone()[0]
            ent_cite_cnt = c2.execute("SELECT COUNT(*) FROM Citations WHERE target_table='Entities' AND target_id=?", (new_ent["id"],)).fetchone()[0]
            c2.close()
            self.assertEqual(r501_child, 30)
            self.assertEqual(r502_child, new_ent["id"])
            self.assertEqual(da_ent, new_ent["id"])
            self.assertEqual(ent_cite_cnt, 1)

    def test_zero_silent_loss_invariant_and_lossless_relationship_dedup(self):
        """验证零静默丢证不变量（带引文直删被拒）与范式 A（Citations.update + Relationships.delete 无损去重）。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Relationships (id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES
                    (601, 1001, 1002, '前后演变', 'evolve'),
                    (602, 1001, 1002, '前后演变', 'evolve');
                INSERT INTO Citations (id, target_table, target_id, dict_entry_id, citation, quotation)
                VALUES
                    (801, 'Relationships', 601, 1, '《辞典》第206页', '榷货务改名市易西务下界。'),
                    (802, 'Relationships', 602, 1, '《辞典》第207页', '熙宁五年七月以在京榷货务为市易西务下界。');
            """)
            conn.commit()
            conn.close()

            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=tmp / "rev.db")
            tb = AgentToolbox(entries_db, dict_db, revision_store=store)

            # 1) 直接删除带引文的 R602 必须被 PROVENANCE_REMAINING 拒绝
            bad_obs, _ = tb.execute(
                "propose_revision",
                {
                    "title": "尝试直接删边",
                    "reason": "测试零静默丢证防护",
                    "ops": [{"table": "Relationships", "action": "delete", "id": 602}],
                },
            )
            self.assertFalse(bad_obs["ok"])
            self.assertIn("PROVENANCE_REMAINING", bad_obs["error"])

            # 2) 先迁移 C802 至保留边 R601，再删除 R602：校验通过并落盘保留双出处
            good_obs, _ = tb.execute(
                "propose_revision",
                {
                    "title": "无损去重重复改称边 R602",
                    "reason": "两处辞典记同一次改称，无损归并引文后删除重复边",
                    "ops": [
                        {
                            "table": "Citations",
                            "action": "update",
                            "id": 802,
                            "values": {"target_table": "Relationships", "target_id": 601},
                        },
                        {"table": "Relationships", "action": "delete", "id": 602},
                    ],
                },
            )
            self.assertTrue(good_obs["ok"], msg=str(good_obs))
            execute_approved_proposals(store, proposals=tb.proposals, goal="去重 R602")
            store.commit("无损去重提交", origin="manual")

            c2 = sqlite3.connect(entries_db)
            self.assertIsNone(c2.execute("SELECT 1 FROM Relationships WHERE id=602").fetchone())
            cites_on_601 = c2.execute("SELECT id FROM Citations WHERE target_table='Relationships' AND target_id=601 ORDER BY id").fetchall()
            c2.close()
            self.assertEqual([r[0] for r in cites_on_601], [801, 802])

    def test_atomic_entity_merge_converges_aliases_and_canonical_pointers(self):
        """验证范式 D：通过 Timepoints.update + Citations.update + Entities.delete 归并重复实体并自动收敛别称。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Entities (id, title, type, canonical_entity_id, inst_category)
                VALUES (40, '三司（重抽）', '机构', 40, '中央机构');
                INSERT INTO EntityAliases (id, entity_id, alias, kind)
                VALUES (91, 40, '计省', '别称');
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES (4001, 40, '北宋雍熙四年', '三司复合为一', 'attest');
                INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, sort_order)
                VALUES (4001, 'exact', 987, 987, 9870000);
                INSERT INTO Citations (id, target_table, target_id, dict_entry_id, citation, quotation)
                VALUES (901, 'Entities', 40, 1, '《辞典》第120页', '三司亦称计省。');
            """)
            conn.commit()
            conn.close()

            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=tmp / "rev.db")
            tb = AgentToolbox(entries_db, dict_db, revision_store=store)
            obs, _ = tb.execute(
                "propose_revision",
                {
                    "title": "归并重抽实体 #40 至 #10 三司",
                    "reason": "同体机构重抽，无损迁移时间点与引文后删除冗余壳",
                    "ops": [
                        {"table": "Timepoints", "action": "update", "id": 4001, "values": {"entity_id": 10}},
                        {"table": "Citations", "action": "update", "id": 901, "values": {"target_table": "Entities", "target_id": 10}},
                        {"table": "Entities", "action": "delete", "id": 40},
                    ],
                },
            )
            self.assertTrue(obs["ok"], msg=str(obs))
            execute_approved_proposals(store, proposals=tb.proposals, goal="归并 #40")
            store.commit("归并提交", origin="manual")

            c2 = sqlite3.connect(entries_db)
            self.assertIsNone(c2.execute("SELECT 1 FROM Entities WHERE id=40").fetchone())
            self.assertEqual(c2.execute("SELECT entity_id FROM Timepoints WHERE id=4001").fetchone()[0], 10)
            self.assertEqual(c2.execute("SELECT entity_id FROM EntityAliases WHERE id=91").fetchone()[0], 10)
            self.assertEqual(c2.execute("SELECT target_id FROM Citations WHERE id=901").fetchone()[0], 10)
            c2.close()

    def test_check_entity_invariants_runs_r1_r16_checker(self):
        """验证 check_entity_invariants 能调用前端同源 R1-R16 检核器并返回结构化结果。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            sample_evo = json.dumps({
                "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                "roots": [10],
                "orgs": [
                    {
                        "id": 10,
                        "title": "甲司",
                        "scopeRole": "root",
                        "intervals": [{"start": 1000, "end": 1100, "parents": []}],
                        "events": [
                            {"id": "T1", "moment": 1050, "effect": "activate"},
                            {"id": "T2", "moment": 1050, "effect": "deactivate"},
                        ],
                    }
                ],
                "externalParents": [],
                "links": [],
                "allLinks": [],
            }, ensure_ascii=False).encode("utf-8")

            tb = AgentToolbox(entries_db, dict_db, evolution_loader=lambda eid: sample_evo)
            obs, _ = tb.execute("check_entity_invariants", {"entity_id": 10})
            self.assertTrue(obs["ok"])
            self.assertGreaterEqual(obs["summary"]["errors"], 1)
            codes = {it["ruleCode"] for it in obs["items"]}
            self.assertIn("R13", codes)
            self.assertTrue(any(it.get("detail") for it in obs["items"]))
            self.assertTrue(all("suggestion" not in it for it in obs["items"]))
            self.assertIn("cluster_topology", obs)
            topo_orgs = obs["cluster_topology"].get("orgs") or []
            self.assertGreaterEqual(len(topo_orgs), 1)
            self.assertEqual(topo_orgs[0]["id"], 10)
            self.assertGreaterEqual(len(topo_orgs[0]["intervals"]), 1)

    def test_adjudication_dual_outcome_closes_unrecorded_r13_without_mutating_entries_or_drafts(self):
        """验证终态 B（propose_adjudication）：查证确认史料未载后经确认写入旁路裁决表，不改史料库且活跃 R13 告警清零。"""
        from agent_memory import AgentMemoryStore

        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            mem_db = tmp / "agent-memory.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            mem_store = AgentMemoryStore(mem_db)
            sessions = ProvAgentSessionStore(memory_store=mem_store)

            sample_evo = json.dumps({
                "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                "roots": [10],
                "orgs": [
                    {
                        "id": 10,
                        "title": "三司",
                        "scopeRole": "root",
                        "intervals": [{"start": 1000, "end": 1100, "parents": []}],
                        "events": [
                            {"id": "T1001", "moment": 1075, "effect": "deactivate"},
                            {"id": "T1002", "moment": 1075, "effect": "activate"},
                        ],
                    }
                ],
                "externalParents": [],
                "links": [],
                "allLinks": [],
            }, ensure_ascii=False).encode("utf-8")

            observed_after_adj = {}
            step = {"n": 0}

            def mock_completion(messages, tools):
                step["n"] += 1
                if step["n"] == 1:
                    return {
                        "model": "mock-prov-adj",
                        "content": "先检查检核告警并读取辞典原文。",
                        "tool_calls": [
                            {"id": "c1", "function": {"name": "check_entity_invariants", "arguments": json.dumps({"entity_id": 10})}},
                        ],
                    }
                if step["n"] == 2:
                    return {
                        "model": "mock-prov-adj",
                        "content": "辞典与古籍库均未载具体月日，原记录已忠实原文，提出史料未载结案标记。",
                        "tool_calls": [
                            {
                                "id": "a1",
                                "function": {
                                    "name": "propose_adjudication",
                                    "arguments": json.dumps(
                                        {
                                            "issue_id": "R13:clash:10:1075.00",
                                            "entity_id": 10,
                                            "status": "intra_year_order_unrecorded",
                                            "title": "三司 1075 年复置月份史料未载·维持原记录",
                                            "reason": "辞典与古籍库均未见同年先并后复的具体月日，现有记录已忠实原文，不能编造日期。",
                                            "checked_sources": ["《宋代官制辞典》第120页〈三司〉条", "古籍关联库检索"],
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ],
                    }
                if step["n"] == 3:
                    return {
                        "model": "mock-prov-adj",
                        "content": "再次复检确认活跃冲突清零。",
                        "tool_calls": [
                            {"id": "c2", "function": {"name": "check_entity_invariants", "arguments": json.dumps({"entity_id": 10})}},
                        ],
                    }
                last_msg = next(m for m in reversed(messages) if m.get("role") == "tool")
                observed_after_adj["summary"] = json.loads(last_msg["content"])["summary"]
                return {
                    "model": "mock-prov-adj",
                    "content": "已标为同年先后·月日未载结案，未改动正式史料库。",
                    "tool_calls": [],
                }

            turn1 = send_session_message(
                message="把 R13 标为史料未载结案",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司", "checker_issue_id": "R13:clash:10:1075.00"},
                revision_store=store,
                evolution_loader=lambda eid: sample_evo,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(turn1["status"], "awaiting_confirmation")
            card = next(item for item in turn1["timeline"] if item["type"] == "write_proposal")
            self.assertEqual(card["proposal"]["kind"], "adjudication")

            def confirm_stale(payload, edited=None):
                with self.assertRaises(RevisionAgentError) as caught:
                    respond_session_write(
                        session_id=turn1["session_id"], call_id="a1", decision="confirm",
                        entries_db=entries_db, dict_db=dict_db, revision_store=store,
                        evolution_loader=lambda eid: payload, edited_proposal=edited,
                        session_store=sessions, continue_loop=False,
                    )
                self.assertFalse(mem_store.list_adjudications())
                return caught.exception.code

            changed = sample_evo.replace(b"T1001", b"T1021")
            resolved = sample_evo.replace(b"deactivate", b"preserve")
            self.assertEqual(confirm_stale(resolved), "STALE_ADJUDICATION")
            self.assertEqual(confirm_stale(changed), "STALE_ADJUDICATION")
            self.assertEqual(confirm_stale(sample_evo, {**card["proposal"], "entity_id": 11}),
                             "INVALID_ADJUDICATION")
            stale = AgentToolbox(entries_db, dict_db, evolution_loader=lambda eid: resolved)
            obs, _ = stale.execute("propose_adjudication", card["proposal"])
            self.assertFalse(obs["ok"])

            turn2 = respond_session_write(
                session_id=turn1["session_id"],
                call_id="a1",
                decision="confirm",
                entries_db=entries_db,
                dict_db=dict_db,
                revision_store=store,
                evolution_loader=lambda eid: sample_evo,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(turn2["status"], "completed")
            self.assertEqual(store.state()["draft"]["group_count"], 0)
            self.assertEqual(observed_after_adj["summary"]["errors"], 0)
            self.assertEqual(observed_after_adj["summary"]["adjudicated"], 1)
            self.assertEqual(len(mem_store.list_adjudications(entity_id=10)), 1)

            tb = AgentToolbox(entries_db, dict_db, revision_store=store, memory_store=mem_store,
                              evolution_loader=lambda eid: changed,
                              sandbox_evolution_loader=lambda db, eid: changed, context_entity_id=10)
            check, _ = tb.execute("check_entity_invariants", {"entity_id": 10})
            self.assertEqual(check["summary"]["errors"], 1)
            self.assertEqual(check["summary"]["adjudicated"], 0)
            tb.evolution_loader = lambda eid: sample_evo
            check, _ = tb.execute("check_entity_invariants", {"entity_id": 10})
            self.assertEqual(check["summary"]["adjudicated"], 1)
            result, _ = tb.execute("propose_revision", {
                "title": "同刻替换冲突参与者", "reason": "回归验证",
                "ops": [{"table": "Timepoints", "action": "update", "id": 1001,
                         "values": {"summary": "变更事实"}}],
            })
            self.assertEqual(result.get("code"), "PREFLIGHT_INVARIANT_REGRESSION", result)

    def test_dictionary_only_inquiry_reports_missing_date_without_forcing_adjudication(self):
        """没有授权查古籍时，辞典缺月份可以作为阶段性答案，不等于史料一概未载。"""
        with tempfile.TemporaryDirectory() as td:
            entries_db, dict_db = _create_sample_v2_dbs(Path(td))
            calls = []

            def mock_completion(messages, tools):
                calls.append([tool["function"]["name"] for tool in tools])
                return {
                    "model": "mock-dictionary-only",
                    "content": "无法修改数据库来消除这条告警。《宋代官制辞典》没有载明具体月份。",
                    "tool_calls": [],
                }

            turn = send_session_message(
                message="能修改吗 这个",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司", "checker_issue_id": "R13:clash:10:1075.00"},
                session_store=ProvAgentSessionStore(),
                completion_fn=mock_completion,
            )
            self.assertEqual(len(calls), 1)
            self.assertNotIn("lookup_ancient_sources", calls[0])
            self.assertEqual(turn["status"], "completed")
            self.assertFalse(any(it["type"] == "write_proposal" for it in turn["timeline"]))
            self.assertIn("没有载明", turn["timeline"][-1]["text"])

    def test_propose_adjudication_auto_snaps_unique_rule_issue_id(self):
        """验证传入简写 issue_id 且存在唯一匹配告警时，propose_adjudication 自动对齐为精确检核主键。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            sample_evo = json.dumps({
                "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                "roots": [10],
                "orgs": [
                    {
                        "id": 10,
                        "title": "三司",
                        "scopeRole": "root",
                        "intervals": [{"start": 1000, "end": 1100, "parents": []}],
                        "events": [
                            {"id": "T1001", "moment": 1075, "effect": "deactivate"},
                            {"id": "T1002", "moment": 1075, "effect": "activate"},
                        ],
                    }
                ],
                "externalParents": [],
                "links": [],
                "allLinks": [],
            }, ensure_ascii=False).encode("utf-8")

            tb = AgentToolbox(entries_db, dict_db, evolution_loader=lambda eid: sample_evo)
            obs, _ = tb.execute(
                "propose_adjudication",
                {
                    "issue_id": "R13:10",
                    "entity_id": 10,
                    "status": "intra_year_order_unrecorded",
                    "title": "三司 1075 年复置月份史料未载",
                    "reason": "辞典与古籍库均未载具体月份，现有记录已忠实原文。",
                    "checked_sources": ["《宋代官制辞典》"],
                },
            )
            self.assertTrue(obs["ok"], msg=str(obs))
            self.assertEqual(obs["issue_id"], "R13:clash:10:1075.00")
            self.assertEqual(tb.proposals[-1]["issue_id"], "R13:clash:10:1075.00")

    def test_write_preview_database_with_extra_ops_does_not_mutate_entries_or_revisions(self):
        """验证 write_preview_database_with_extra_ops 在临时沙盒重放 tmp:* 操作且不改动主库或草稿组。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            sandbox_db = tmp / "sandbox_preview.db"
            extra_ops = [
                {
                    "action": "insert",
                    "target_table": "Entities",
                    "target_id": "tmp:new_inst",
                    "after": {"title": "新设局", "type": "机构", "inst_category": "中央机构"},
                }
            ]
            realized = store.write_preview_database_with_extra_ops(sandbox_db, extra_ops)
            self.assertEqual(len(realized), 1)
            new_eid = int(realized[0]["target_id"])
            self.assertGreater(new_eid, 11)

            with sqlite3.connect(sandbox_db) as sc:
                row = sc.execute("SELECT title, type FROM Entities WHERE id = ?", (new_eid,)).fetchone()
                self.assertEqual(row, ("新设局", "机构"))
            with sqlite3.connect(entries_db) as ec:
                self.assertIsNone(ec.execute("SELECT 1 FROM Entities WHERE title = '新设局'").fetchone())
            self.assertEqual(store.state()["draft"]["total_group_count"], 0)

    def test_confirm_never_overwrites_a_newer_draft(self):
        with tempfile.TemporaryDirectory() as td:
            entries, dictionary = _create_sample_v2_dbs(Path(td))
            store = RevisionStore(entries, _normalized_time_payload)
            tb = AgentToolbox(entries, dictionary, revision_store=store)
            tb.execute("propose_revision", {
                "title": "修订纪事", "reason": "据辞典",
                "ops": [{"table": "Timepoints", "action": "update", "id": 1001, "values": {"summary": "甲"}}],
            })
            old = tb.proposals[0]
            store.add_group({"reason": "其他修订", "operations": [{
                "action": "update", "target_table": "Timepoints", "target_id": 1001,
                "after": {"summary": "乙"},
            }]})
            before = store.preview()
            with self.assertRaisesRegex(RevisionAgentError, "已变化"):
                execute_approved_proposals(store, proposals=[old], original=old)
            self.assertEqual(store.preview(), before)

    def test_preflight_incomplete_baseline_or_seventh_root_blocks_revision(self):
        with tempfile.TemporaryDirectory() as td:
            entries, dictionary = _create_sample_v2_dbs(Path(td))
            store = RevisionStore(entries, _normalized_time_payload)
            tb = AgentToolbox(entries, dictionary, revision_store=store,
                              evolution_loader=lambda eid: ("before", eid),
                              sandbox_evolution_loader=lambda db, eid: ("after", eid))
            state = {"Entities": {str(i): {"type": "机构"} for i in range(1, 8)}}
            ops = [{"target_table": "Entities", "target_id": i} for i in range(1, 8)]
            store.write_preview_database_with_extra_ops = lambda path, operations: []
            tb._run_invariant_report_on_bytes = lambda raw: (None, set(), "检核失败")
            error, _ = tb._preflight_check_revision(state, ops)
            self.assertEqual((error or {}).get("code"), "PREFLIGHT_BASELINE_FAILED")

            def report(raw):
                issue = {"id": "R16:7", "entityId": 7, "severity": "error", "title": "新冲突"}
                return {"items": [issue] if raw == ("after", 7) else []}, {raw[1]}, None

            tb._run_invariant_report_on_bytes = report
            error, _ = tb._preflight_check_revision(state, ops)
            self.assertEqual((error or {}).get("code"), "PREFLIGHT_INVARIANT_REGRESSION")
            self.assertIsNone(store.draft_key())

    def test_preflight_blocks_new_r16_error_before_presenting_card_and_allows_self_correction(self):
        """验证写前沙盒门禁：首次引入新 R16 错误时直接拦截打回（不弹卡、不写草稿），配平后二次提交通过并公示。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES (2001, 11, '北宋熙宁五年七月', '立为分支', 'activate');
                INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, month, sort_order)
                VALUES (2001, 'exact', 1072, 1072, 7, 107201400);
            """)
            conn.commit()
            conn.close()

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            def before_loader(eid: int) -> bytes:
                # 改前只有一条 R5 告警（warnings=1, errors=0）
                r_links = [
                    {
                        "id": 9001,
                        "source": 11,
                        "target": 10,
                        "sourceTitle": "户部勾院",
                        "targetTitle": "三司",
                        "kind": "rename",
                        "semanticKind": "rename",
                        "moment": 1084.3,
                        "time": "元丰七年四月",
                        "dated": True,
                    }
                ]
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {
                            "id": 10,
                            "title": "三司",
                            "scopeRole": "root",
                            "intervals": [{"start": 1084.3, "end": 1280, "parents": []}],
                            "events": [],
                        },
                        {
                            "id": 11,
                            "title": "户部勾院",
                            "scopeRole": "descendant",
                            "intervals": [],
                            "events": [{"id": "T2002", "moment": 1084.3, "effect": "preserve"}],
                        },
                    ],
                    "externalParents": [],
                    "links": r_links,
                    "allLinks": r_links,
                }, ensure_ascii=False).encode("utf-8")

            def sandbox_loader(sandbox_db: Path, eid: int) -> bytes:
                # 若沙盒中 Timepoints#1001 仍为 deactivate（未配平），则三司在 1072.2~1084.3 与户部勾院 1072.5~1084.3 重叠，触发 R16 error；
                # 若同一事务同步把 Timepoints#1001 改为 preserve（配平），则三司为 1084.3~1280，首尾相接零告警。
                with sqlite3.connect(sandbox_db) as sc:
                    tp_row = sc.execute("SELECT lifecycle_effect FROM Timepoints WHERE id = 1001").fetchone()
                    tripped = tp_row is not None and tp_row[0] == "deactivate"
                san_intervals = [{"start": 1072.2, "end": 1084.3, "parents": []}] if tripped else [{"start": 1084.3, "end": 1280, "parents": []}]
                r_links = [
                    {
                        "id": 9001,
                        "source": 11,
                        "target": 10,
                        "sourceTitle": "户部勾院",
                        "targetTitle": "三司",
                        "kind": "rename",
                        "semanticKind": "rename",
                        "moment": 1084.3,
                        "time": "元丰七年四月",
                        "dated": True,
                    }
                ]
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {
                            "id": 10,
                            "title": "三司",
                            "scopeRole": "root",
                            "intervals": san_intervals,
                            "events": [],
                        },
                        {
                            "id": 11,
                            "title": "户部勾院",
                            "scopeRole": "descendant",
                            "intervals": [{"start": 1072.5, "end": 1084.3, "parents": []}],
                            "events": [],
                        },
                    ],
                    "externalParents": [],
                    "links": r_links,
                    "allLinks": r_links,
                }, ensure_ascii=False).encode("utf-8")

            step = {"n": 0}

            def mock_completion(messages, tools):
                step["n"] += 1
                if step["n"] == 1:
                    # 第1次尝试：保留 Timepoints#1001='deactivate'（未配平三司），将在沙盒触发 R16 错误拦截
                    return {
                        "model": "mock-preflight",
                        "content": "补齐户部勾院启用时间点。",
                        "tool_calls": [
                            {
                                "id": "p1",
                                "function": {
                                    "name": "propose_revision",
                                    "arguments": json.dumps(
                                        {
                                            "title": "补记户部勾院启用（未配平版）",
                                            "reason": "先补户部勾院启用时间点。",
                                            "ops": [
                                                {"table": "Timepoints", "action": "update", "id": 1002, "values": {"summary": "立为分支"}},
                                            ],
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ],
                    }
                if step["n"] == 2:
                    # 收到 PREFLIGHT_INVARIANT_REGRESSION 后配平 Timepoints#1001='preserve' 再提交
                    last_tool = next(m for m in reversed(messages) if m.get("role") == "tool")
                    obs1 = json.loads(last_tool["content"])
                    self.assertFalse(obs1["ok"])
                    self.assertEqual(obs1["code"], "PREFLIGHT_INVARIANT_REGRESSION")
                    self.assertIn("after_cluster_intervals", obs1)
                    return {
                        "model": "mock-preflight",
                        "content": "收到预检拦截，合并调整三司边界以消除重叠。",
                        "tool_calls": [
                            {
                                "id": "p2",
                                "function": {
                                    "name": "propose_revision",
                                    "arguments": json.dumps(
                                        {
                                            "title": "补记户部勾院并配平三司存续边界",
                                            "reason": "将两处关联时间点一并配平，消除改名前后存续重叠。",
                                            "ops": [
                                                {"table": "Timepoints", "action": "update", "id": 1002, "values": {"summary": "立为分支"}},
                                                {"table": "Timepoints", "action": "update", "id": 1001, "values": {"lifecycle_effect": "preserve"}},
                                            ],
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ],
                    }
                return {"model": "mock-preflight", "content": "已完成。", "tool_calls": []}

            snap = send_session_message(
                message="修复户部勾院缺少存续区间的问题",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司"},
                revision_store=store,
                evolution_loader=before_loader,
                sandbox_evolution_loader=sandbox_loader,
                completion_fn=mock_completion,
            )
            self.assertEqual(step["n"], 2)
            self.assertEqual(snap["status"], "awaiting_confirmation")
            # 第一次被拦截绝不写草稿
            self.assertEqual(store.state()["draft"]["total_group_count"], 0)
            cards = [it for it in snap["timeline"] if it.get("type") == "write_proposal"]
            self.assertEqual(len(cards), 1)
            pf = cards[0]["proposal"]["preflight"]
            self.assertTrue(pf["checked"])
            self.assertEqual(pf["status"], "passed")
            self.assertEqual(pf["before"], {"errors": 0, "warnings": 1})
            self.assertEqual(pf["after"], {"errors": 0, "warnings": 0})
            self.assertEqual(len(pf["resolved"]), 1)

    def test_preflight_intercepts_new_warning_once_then_stages_with_explicit_warning_notice(self):
        """验证 0 新增错误但新增待核 warning 时：首次拦截提醒，二次确认提交则放行并附带 passed_with_warnings 明细。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            def before_loader(eid: int) -> bytes:
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {"id": 10, "title": "三司", "scopeRole": "root", "intervals": [{"start": 1000, "end": 1100, "parents": []}], "events": []},
                    ],
                    "externalParents": [],
                    "links": [],
                    "allLinks": [],
                }, ensure_ascii=False).encode("utf-8")

            def sandbox_loader(sandbox_db: Path, eid: int) -> bytes:
                # 沙盒新增一个 R12 跨区间 warning（1150 > 1100）
                w_links = [
                    {
                        "id": 9100,
                        "source": 11,
                        "target": 10,
                        "sourceTitle": "户部勾院",
                        "targetTitle": "三司",
                        "kind": "incorporate",
                        "semanticKind": "incorporate",
                        "moment": 1150,
                        "time": "绍兴二十年",
                        "dated": True,
                    }
                ]
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {"id": 10, "title": "三司", "scopeRole": "root", "intervals": [{"start": 1000, "end": 1100, "parents": []}], "events": []},
                        {"id": 11, "title": "户部勾院", "scopeRole": "descendant", "intervals": [{"start": 1000, "end": 1160, "parents": []}], "events": []},
                    ],
                    "externalParents": [],
                    "links": w_links,
                    "allLinks": w_links,
                }, ensure_ascii=False).encode("utf-8")

            tb = AgentToolbox(
                entries_db,
                dict_db,
                revision_store=store,
                evolution_loader=before_loader,
                sandbox_evolution_loader=sandbox_loader,
                context_entity_id=10,
            )
            payload = {
                "title": "补记三司后续时间点",
                "reason": "据辞典补充后续记载。",
                "ops": [{"table": "Timepoints", "action": "update", "id": 1001, "values": {"summary": "三司仍总三部"}}],
            }
            obs1, _ = tb.execute("propose_revision", payload)
            self.assertFalse(obs1["ok"])
            self.assertEqual(obs1["code"], "PREFLIGHT_WARNING_REGRESSION")
            self.assertEqual(len(tb.proposals), 0)

            obs2, _ = tb.execute("propose_revision", payload)
            self.assertTrue(obs2["ok"], msg=str(obs2))
            self.assertEqual(obs2["preflight"]["status"], "passed_with_warnings")
            self.assertGreaterEqual(len(obs2["preflight"]["new_warnings"]), 1)

    def test_get_entity_record_exposes_attached_relationships_on_timepoints(self):
        """验证 get_entity_record 会在每个时间点上直接列出外键挂载的 attached_relationships。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES (2001, 11, '北宋太平兴国八年', '承接改制', 'activate');
                INSERT INTO Relationships (id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (5001, 1001, 2001, '上下级机构', 'attach');
            """)
            conn.commit()
            conn.close()

            tb = AgentToolbox(entries_db, dict_db)
            obs, _ = tb.execute("get_entity_record", {"entity_id": 10})
            self.assertTrue(obs["ok"])
            tp_1001 = next(t for t in obs["timepoints"] if t["id"] == 1001)
            self.assertEqual(len(tp_1001["attached_relationships"]), 1)
            att = tp_1001["attached_relationships"][0]
            self.assertEqual(att["id"], 5001)
            self.assertEqual(att["role"], "subject")
            self.assertEqual(att["relation_type"], "上下级机构")
            self.assertEqual(att["peer_tp_id"], 2001)
            self.assertIn("户部勾院(11)", att["peer_entity"])

    def test_relationship_v2_retype_and_all_four_kinds_compile_atomic_ops_cleanly(self):
        """验证 RevisionStore 四类关系 V2 change_type 编译、跨类型修改替换算子及不相容枚举拒绝。"""
        from revision_store import RevisionError

        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Timepoints (id, entity_id, event_id, raw_time, summary, lifecycle_effect)
                VALUES (2001, 11, 100, '北宋太平兴国八年三月七日', '分置勾院', 'activate');
                INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, month, day, sort_order)
                VALUES (2001, 'exact', 983, 983, 3, 7, 98300607);
                INSERT INTO Relationships (id, event_id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (5001, 100, 1001, 2001, '前后演变', 'evolve');
                INSERT INTO AtomicOperations (id, event_id, timepoint_id, relation_id, axis, op, edge_kind, subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json)
                VALUES (7001, 100, 2001, 5001, 'D', 'UpdateAttr', 'E_T', 27, '机构改名', '[10]', '[11]', '{"subtype_code":27,"subtype_label":"机构改名"}');
            """)
            conn.commit()
            conn.close()

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            # 1) 不相容细类应直接报 INVALID_CHANGE_TYPE
            with self.assertRaises(RevisionError) as ctx_bad:
                store.add_group({
                    "operations": [{
                        "action": "update",
                        "target_table": "Relationships",
                        "target_id": 5001,
                        "after": {"relation_type": "上下级机构", "change_type": "机构改名"},
                    }]
                })
            self.assertEqual(ctx_bad.exception.code, "INVALID_CHANGE_TYPE")

            # 2) 将 前后演变(机构改名) 跨类型改为 上下级机构(划为下属)，且验证同事务内 AtomicOperations  cleanly 替换
            store.add_group({
                "operations": [{
                    "action": "update",
                    "target_table": "Relationships",
                    "target_id": 5001,
                    "after": {"relation_type": "上下级机构", "change_type": "划为下属", "edge_action": "attach"},
                }]
            })
            store.commit("跨类型修改关系为划为下属", origin="manual")
            with sqlite3.connect(entries_db) as c2:
                r_row = c2.execute("SELECT relation_type, edge_action FROM Relationships WHERE id = 5001").fetchone()
                self.assertEqual(r_row, ("上下级机构", "attach"))
                ao_row = c2.execute("SELECT axis, op, edge_kind, subtype_code, subtype_label FROM AtomicOperations WHERE relation_id = 5001").fetchone()
                self.assertEqual(ao_row, ("B", "Attach", "E_H", 10, "划为下属"))

            # 3) 兼容 兼管 官职/机构两类 V2 细类
            store.add_group({
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"relation_type": "兼管", "subject_tp_id": 1001, "object_tp_id": 2001, "change_type": "机构兼管"},
                }]
            })
            store.commit("新增机构兼管关系", origin="manual")
            with sqlite3.connect(entries_db) as c2:
                cnt = c2.execute("SELECT COUNT(*) FROM AtomicOperations WHERE subtype_code = 13").fetchone()[0]
                self.assertGreaterEqual(cnt, 1)

    def test_preflight_topology_shift_review_catches_collateral_parent_and_founding_shift(self):
        """验证跨既有机构迁移时间点导致连带上级漂移或原机构始设期抽空时，沙盒触发 PREFLIGHT_TOPOLOGY_SHIFT_REVIEW。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Entities (id, title, type, canonical_entity_id, inst_category)
                VALUES (12, '左计司', '机构', 12, '中央机构');
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES (2001, 10, '北宋熙宁五年七月', '统辖左计司', 'preserve'),
                       (2002, 12, '北宋熙宁五年七月', '隶属三司', 'activate');
                INSERT INTO Relationships (id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (5001, 2001, 2002, '上下级机构', 'attach');
            """)
            conn.commit()
            conn.close()

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            def before_loader(eid: int) -> bytes:
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {"id": 10, "title": "三司", "scopeRole": "root", "intervals": [{"start": 960, "end": 1082, "parents": [], "parentTitles": []}], "events": []},
                        {"id": 11, "title": "户部勾院", "scopeRole": "related", "intervals": [{"start": 1082, "end": 1280, "parents": [], "parentTitles": []}], "events": []},
                        {"id": 12, "title": "左计司", "scopeRole": "descendant", "intervals": [{"start": 1072.5, "end": 1084.3, "parents": [10], "parentTitles": ["三司"]}], "events": []},
                    ],
                    "externalParents": [],
                    "links": [],
                    "allLinks": [],
                }, ensure_ascii=False).encode("utf-8")

            def sandbox_loader(sandbox_db: Path, eid: int) -> bytes:
                # 模拟把 #2001 迁给 11 后，0 error/warning，但左计司(12)上级连带变为户部勾院(11)，且三司(10)起点后推至 1000
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [10]}},
                    "roots": [10],
                    "orgs": [
                        {"id": 10, "title": "三司", "scopeRole": "root", "intervals": [{"start": 1000, "end": 1082, "parents": [], "parentTitles": []}], "events": []},
                        {"id": 11, "title": "户部勾院", "scopeRole": "related", "intervals": [{"start": 1072, "end": 1280, "parents": [], "parentTitles": []}], "events": []},
                        {"id": 12, "title": "左计司", "scopeRole": "descendant", "intervals": [{"start": 1072.5, "end": 1084.3, "parents": [11], "parentTitles": ["户部勾院"]}], "events": []},
                    ],
                    "externalParents": [],
                    "links": [],
                    "allLinks": [],
                }, ensure_ascii=False).encode("utf-8")

            tb = AgentToolbox(
                entries_db,
                dict_db,
                revision_store=store,
                evolution_loader=before_loader,
                sandbox_evolution_loader=sandbox_loader,
                context_entity_id=10,
            )
            payload = {
                "title": "误迁时间点至户部勾院",
                "reason": "把三司时间点迁给户部勾院。",
                "ops": [{"table": "Timepoints", "action": "update", "id": 2001, "values": {"entity_id": 11}}],
            }
            obs1, _ = tb.execute("propose_revision", payload)
            self.assertFalse(obs1["ok"])
            self.assertEqual(obs1["code"], "PREFLIGHT_TOPOLOGY_SHIFT_REVIEW")
            self.assertTrue(any(s["type"] == "collateral_parent_shift" and s["entity_id"] == 12 for s in obs1["topology_shifts"]))
            self.assertTrue(any(s["type"] == "origin_start_shifted" and s["entity_id"] == 10 for s in obs1["topology_shifts"]))

            # 第二次知悉复核并提交可放行，且步骤内包含 cascaded_relations 与 preflight.cluster_intervals
            obs2, _ = tb.execute("propose_revision", payload)
            self.assertTrue(obs2["ok"], msg=str(obs2))
            self.assertGreaterEqual(len(obs2["preflight"]["cluster_intervals"]), 1)
            self.assertEqual(tb.proposals[-1]["ops"][0]["cascaded_relations"][0]["id"], 5001)

    def test_send_session_message_auto_nudges_propose_revision_when_prose_only(self):
        """验证用户要求给出方案而模型首轮仅输出纯文字时，系统自动追问促其调用 propose_revision 弹出确认卡片。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            sessions = ProvAgentSessionStore()

            step = {"n": 0}

            def mock_completion(messages, tools):
                step["n"] += 1
                if step["n"] == 1:
                    return {
                        "model": "mock-prov-nudge",
                        "content": "这是建议按以下配平的文字修改方案，要不要我现在生成修改卡片？",
                        "tool_calls": [],
                    }
                last_user = next(m for m in reversed(messages) if m.get("role") == "user")
                self.assertIn("[系统协议要求]", last_user["content"])
                self.assertIn("propose_revision", last_user["content"])
                return {
                    "model": "mock-prov-nudge",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "p_nudge",
                            "function": {
                                "name": "propose_revision",
                                "arguments": json.dumps(
                                    {
                                        "title": "修正三司简称说明",
                                        "reason": "据《宋代官制辞典》第120页补充三司备注。",
                                        "ops": [
                                            {
                                                "table": "Entities",
                                                "action": "update",
                                                "id": 10,
                                                "values": {"identity_note": "北宋中央理财总署。"},
                                            }
                                        ],
                                    },
                                    ensure_ascii=False,
                                ),
                            },
                        }
                    ],
                }

            turn = send_session_message(
                message="给我方案",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司"},
                revision_store=store,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(step["n"], 2)
            self.assertEqual(turn["status"], "awaiting_confirmation")
            user_items = [it for it in turn["timeline"] if it.get("type") == "user"]
            self.assertEqual(len(user_items), 1)
            write_cards = [it for it in turn["timeline"] if it.get("type") == "write_proposal"]
            self.assertEqual(len(write_cards), 1)
            self.assertEqual(write_cards[0]["proposal"]["title"], "修正三司简称说明")

    def test_preflight_does_not_blame_preexisting_errors_in_target_parent_institution(self):
        """验证涉及第3个既有机构（新上级）时，改前基线覆盖全部相关机构，不把其自身陈年旧错误报为新增错误。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            conn = sqlite3.connect(entries_db)
            conn.executescript("""
                INSERT INTO Entities (id, title, type, canonical_entity_id, inst_category)
                VALUES (12, '尚书省户部', '机构', 12, '中央机构'),
                       (13, '左藏西上库', '机构', 13, '中央机构');
                INSERT INTO Timepoints (id, entity_id, raw_time, summary, lifecycle_effect)
                VALUES (3001, 13, '南宋淳熙十二年', '隶户部', 'preserve'),
                       (3002, 11, '唐贞元四年', '户部(三司分部)旧录', 'preserve'),
                       (3003, 12, '南宋建炎元年', '尚书省户部存续', 'activate');
                INSERT INTO Relationships (id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (6001, 3002, 3001, '上下级机构', 'attach');
            """)
            conn.commit()
            conn.close()

            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)

            def loader_for(eid: int, is_sandbox: bool) -> bytes:
                if eid == 12:
                    # 尚书省户部自身本就带有一条陈年 R13 冲突，与本次改接无关
                    orgs = [
                        {
                            "id": 12,
                            "title": "尚书省户部",
                            "scopeRole": "root",
                            "intervals": [{"start": 1127, "end": 1280, "parents": [], "parentTitles": []}],
                            "events": [
                                {"id": "T9001", "moment": 1130, "effect": "activate"},
                                {"id": "T9002", "moment": 1130, "effect": "deactivate"},
                            ],
                        }
                    ]
                elif eid == 11:
                    orgs = [{"id": 11, "title": "度支", "scopeRole": "root", "intervals": [{"start": 960, "end": 1082, "parents": [], "parentTitles": []}], "events": []}]
                else:
                    orgs = [{"id": 13, "title": "左藏西上库", "scopeRole": "root", "intervals": [{"start": 1185, "end": 1280, "parents": [12 if is_sandbox else 11], "parentTitles": ["尚书省户部" if is_sandbox else "度支"]}], "events": []}]
                return json.dumps({
                    "meta": {"range": [960, 1279], "case": {"rootIds": [eid]}},
                    "roots": [eid],
                    "orgs": orgs,
                    "externalParents": [],
                    "links": [],
                    "allLinks": [],
                }, ensure_ascii=False).encode("utf-8")

            tb = AgentToolbox(
                entries_db,
                dict_db,
                revision_store=store,
                evolution_loader=lambda eid: loader_for(eid, False),
                sandbox_evolution_loader=lambda sb, eid: loader_for(eid, True),
                context_entity_id=13,
            )
            obs, _ = tb.execute("propose_revision", {
                "title": "改接左藏西上库至尚书省户部",
                "reason": "据辞典记载改接至南宋尚书省户部。",
                "ops": [{"table": "Relationships", "action": "update", "id": 6001, "values": {"subject_tp_id": 3003}}],
            })
            self.assertTrue(obs["ok"], msg=str(obs))
            self.assertEqual(obs["preflight"]["status"], "passed")
            self.assertEqual(obs["preflight"]["before"]["errors"], obs["preflight"]["after"]["errors"])

    def test_serialize_tool_observation_for_llm_preserves_valid_json_and_relationships_on_large_entity(self):
        """验证大型枢纽机构的 get_entity_record 超长时做结构化无损压缩，输出合法 JSON 且不腰斩 relationships 与 conflicts。"""
        long_quote = "宋初隶左藏库使，后隶三司，元丰后隶太府寺、户部。" * 10
        obs = {
            "ok": True,
            "entity": {"id": 1860, "title": "左藏库", "type": "机构", "canonical_entity_id": 1860},
            "related_dict_entries": [{"dict_entry_id": 2957, "title": "左藏库", "page": "366"}],
            "timepoints": [
                {
                    "id": 1000 + i,
                    "time": "宋初" if i % 2 else "原文未载",
                    "year_start": 960 if i % 2 else None,
                    "lifecycle_effect": "preserve" if i < 10 else "attest",
                    "event": f"记事 {i}",
                    "citations": [
                        {
                            "id": 5000 + i,
                            "citation": "《宋代官制辞典》第366页「左藏库」条",
                            "quotation": long_quote,
                            "dict_entry_id": 2957,
                        }
                    ],
                }
                for i in range(120)
            ],
            "relationships": [
                {
                    "id": 8000 + i,
                    "relation_type": "上下级机构",
                    "edge_action": "attach" if i < 15 else "attest",
                    "subject_tp_id": 1000 + i,
                    "object_tp_id": 1001 + i,
                    "subject_entity": "左藏库使(5164)",
                    "object_entity": "左藏库(1860)",
                    "citations": [
                        {
                            "id": 9000 + i,
                            "citation": "《宋代官制辞典》第366页",
                            "quotation": long_quote,
                            "dict_entry_id": 2957,
                        }
                    ],
                }
                for i in range(40)
            ],
            "duties": [],
            "conflicts": [{"id": "C1", "entityId": 1860, "title": "样例冲突"}],
        }
        raw = json.dumps(obs, ensure_ascii=False)
        self.assertGreater(len(raw), 45000)

        serialized = _serialize_tool_observation_for_llm("get_entity_record", obs, max_chars=42000)
        self.assertLessEqual(len(serialized), 42000)
        parsed = json.loads(serialized)
        self.assertTrue(parsed["ok"])
        self.assertEqual(parsed["conflicts"][0]["id"], "C1")
        rel_ids = {r["id"] for r in parsed["relationships"]}
        self.assertTrue({8000, 8001, 8014}.issubset(rel_ids))

    def test_pure_factual_followup_question_does_not_force_nudge_card(self):
        """验证无检核项挂载的纯事实确认或机制追问不会被 auto_nudge_proposal 强迫弹修改卡，而『给我方案』仍触发。"""
        self.assertFalse(
            _should_nudge_revision_proposal(
                "那隶属关系里面已经有了不需要补了吗",
                "已有“左藏库使 → 左藏库”这条关系，不需要另补相同关系，问题是它误标成了上下级机构。",
                active_issue_id="",
                attempted_write_count=0,
            )
        )
        self.assertFalse(
            _should_nudge_revision_proposal(
                "为什么左藏库使到左藏库没有在沿革图中画出来",
                "因为左藏库使在库中是官职实体，沿革图仅绘制机构间沿革连线。",
                active_issue_id="",
                attempted_write_count=0,
            )
        )
        self.assertTrue(
            _should_nudge_revision_proposal(
                "给我方案",
                "建议改成机构到官职的编制隶属。",
                active_issue_id="",
                attempted_write_count=0,
            )
        )

    def test_send_session_message_injects_timeline_context_and_respects_no_edit_conclusion(self):
        """验证前端挂载左栏时间线上下文后，芯片与提示词完整注入，且确认无需修改时不强弹提案卡片。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            sessions = ProvAgentSessionStore()

            captured_messages = []

            def mock_completion(messages, tools):
                captured_messages.extend(messages)
                return {
                    "model": "mock-prov-timeline",
                    "content": "经核对《宋代官制辞典》原文，该条时间线记载（960年建置）与关系方向均准确无误，无需修改。",
                    "tool_calls": [],
                }

            turn = send_session_message(
                message="请对照《宋代官制辞典》原文与系统架构，核查这条时间线记载是否准确、需不需要修改",
                entries_db=entries_db,
                dict_db=dict_db,
                context={
                    "entity_id": 10,
                    "entity_title": "三司",
                    "year": 960,
                    "timeline_badge": "时间线记载 · 建隆元年 (#T100)",
                    "timeline_prompt": "【用户在左栏时间线点选的待核查记录（本机构时间点记载）】\n- 时间点 ID：#T100",
                    "view_snapshot": "当前层级画布未显示三司的历史上级。",
                },
                revision_store=store,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(turn["status"], "completed")
            user_items = [it for it in turn["timeline"] if it.get("type") == "user"]
            self.assertEqual(len(user_items), 1)
            self.assertIn("时间线 960 年", user_items[0]["context_chips"])
            self.assertIn("时间线记载 · 建隆元年 (#T100)", user_items[0]["context_chips"])
            user_prompts = [m["content"] for m in captured_messages if m.get("role") == "user"]
            self.assertEqual(len(user_prompts), 1)
            self.assertIn("- 时间线条目对应年份：960 年", user_prompts[0])
            self.assertIn("#T100", user_prompts[0])
            self.assertIn("当前层级画布未显示三司的历史上级。", user_prompts[0])
            write_cards = [it for it in turn["timeline"] if it.get("type") == "write_proposal"]
            self.assertEqual(len(write_cards), 0)

    def test_timeline_verification_nudges_propose_revision_when_error_found(self):
        """验证用户点选左栏时间线追问『这条对不对？』而模型查出错误只用文字回答时，系统自动促发 propose_revision 弹卡。"""
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rev_db = tmp / "entries_v2.revisions.db"
            store = RevisionStore(entries_db, _normalized_time_payload, revisions_db=rev_db)
            sessions = ProvAgentSessionStore()

            step = {"n": 0}

            def mock_completion(messages, tools):
                step["n"] += 1
                if step["n"] == 1:
                    return {
                        "model": "mock-prov-timeline-fix",
                        "content": "该条记录存在错误，需要修改，应改为更准确的简称说明。",
                        "tool_calls": [],
                    }
                last_user = next(m for m in reversed(messages) if m.get("role") == "user")
                self.assertIn("[系统协议要求]", last_user["content"])
                return {
                    "model": "mock-prov-timeline-fix",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "p_timeline_fix",
                            "function": {
                                "name": "propose_revision",
                                "arguments": json.dumps(
                                    {
                                        "title": "修正三司时间线误差",
                                        "reason": "据《宋代官制辞典》原文修正时间线记事说明。",
                                        "ops": [
                                            {
                                                "table": "Entities",
                                                "action": "update",
                                                "id": 10,
                                                "values": {"identity_note": "北宋中央最高理财机构。"},
                                            }
                                        ],
                                    },
                                    ensure_ascii=False,
                                ),
                            },
                        }
                    ],
                }

            turn = send_session_message(
                message="这条对不对？",
                entries_db=entries_db,
                dict_db=dict_db,
                context={
                    "entity_id": 10,
                    "entity_title": "三司",
                    "timeline_badge": "时间线记载 · 建隆元年 (#T100)",
                    "timeline_prompt": "【用户在左栏时间线点选的待核查记录（本机构时间点记载）】\n- 时间点 ID：#T100",
                },
                revision_store=store,
                session_store=sessions,
                completion_fn=mock_completion,
            )
            self.assertEqual(step["n"], 2)
            self.assertEqual(turn["status"], "awaiting_confirmation")
            write_cards = [it for it in turn["timeline"] if it.get("type") == "write_proposal"]
            self.assertEqual(len(write_cards), 1)
            self.assertEqual(write_cards[0]["proposal"]["title"], "修正三司时间线误差")

    def test_empty_goal_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            with self.assertRaises(RevisionAgentError):
                run_revision_agent(goal="   ", entries_db=entries_db, dict_db=dict_db)

    def test_resolve_agent_llm_defaults_to_deepseek_and_supports_sub2api_switch(self):
        from unittest.mock import patch
        import revision_agent as ra

        fake_env = {
            "DEEPSEEK_API_KEY": "ds-test-key",
            "DEEPSEEK_BASE_URL": "https://api.deepseek.com/chat/completions",
            "DEEPSEEK_MODEL": "deepseek-chat",
            "SUB2API_API_KEY": "sub2-test-key",
        }
        with patch.object(ra, "_read_env_file_vars", return_value=fake_env), patch.dict("os.environ", {}, clear=True):
            opts = ra.resolve_agent_llm_options()
            self.assertEqual(opts["model"], "deepseek-chat")
            self.assertEqual(opts["base_url"], "https://api.deepseek.com/chat/completions")
            self.assertEqual(opts["extra_body"], {})

        with patch.object(ra, "_read_env_file_vars", return_value=fake_env), patch.dict(
            "os.environ", {"SONG_AGENT_LLM_PROVIDER": "sub2api"}, clear=True
        ):
            opts_gpt = ra.resolve_agent_llm_options()
            self.assertEqual(opts_gpt["model"], "gpt-6-sol")
            self.assertIn("sub2api.zywingspan.com", opts_gpt["base_url"])
            self.assertEqual(opts_gpt["extra_body"], {"reasoning_effort": "medium"})


if __name__ == "__main__":
    unittest.main()
