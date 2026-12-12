#!/usr/bin/env python3
"""ProvAgent 旁路 SQLite 持久化会话与长期校订规范记忆单元测试。"""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from agent_memory import AgentMemoryStore  # noqa: E402
import http_server  # noqa: E402
from revision_agent import ProvAgentSessionStore, send_session_message  # noqa: E402
from test_revision_agent import _create_sample_v2_dbs  # noqa: E402


class AgentMemoryStoreTests(unittest.TestCase):
    def test_session_persistence_across_store_restarts(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            mem_db = tmp / "agent-memory.db"
            mem_store = AgentMemoryStore(mem_db)
            mem_store.add_memory("遇到纯唐代/五代史料不要改写成宋代")

            sess_store_1 = ProvAgentSessionStore(memory_store=mem_store)
            seen_system_prompts = []

            def mock_completion(messages, tools):
                seen_system_prompts.append(messages[0]["content"])
                return {"model": "mock-gpt-6-sol", "content": "已核查完毕。", "tool_calls": []}

            snap1 = send_session_message(
                message="请说明三司情况",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司"},
                session_store=sess_store_1,
                completion_fn=mock_completion,
            )
            sid = snap1["session_id"]
            self.assertIn("遇到纯唐代/五代史料不要改写成宋代", seen_system_prompts[0])

            # 模拟服务重启：新建内存会话表，仅绑定同一个 SQLite 文件
            sess_store_2 = ProvAgentSessionStore(memory_store=AgentMemoryStore(mem_db))
            restored = sess_store_2.get(sid)
            self.assertIsNotNone(restored)
            self.assertEqual(restored.entity_id, 10)
            self.assertEqual(restored.entity_title, "三司")
            self.assertEqual(len(restored.timeline), 2)

            listed = mem_store.list_sessions()
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["session_id"], sid)
            self.assertEqual(listed[0]["user_turns"], 1)

            self.assertTrue(sess_store_2.delete(sid))
            self.assertIsNone(sess_store_2.get(sid))

    def test_memory_crud_and_dedup(self):
        with tempfile.TemporaryDirectory() as td:
            store = AgentMemoryStore(Path(td) / "mem.db")
            m1 = store.add_memory("不要删掉有辞典出处的边")
            m2 = store.add_memory("不要删掉有辞典出处的边")
            self.assertEqual(m1["id"], m2["id"])
            self.assertEqual(len(store.list_memories()), 1)

            toggled = store.toggle_memory(m1["id"], False)
            self.assertFalse(toggled["enabled"])
            self.assertEqual(store.format_memories_for_prompt(), "")

            store.toggle_memory(m1["id"], True)
            self.assertIn("不要删掉有辞典出处的边", store.format_memories_for_prompt())

            self.assertTrue(store.delete_memory(m1["id"]))
            self.assertEqual(store.list_memories(), [])

    def test_checker_adjudications_crud(self):
        with tempfile.TemporaryDirectory() as td:
            store = AgentMemoryStore(Path(td) / "mem.db")
            saved = store.save_adjudication({
                "issue_id": "R13:clash:5149:1075.00",
                "entity_id": 5149,
                "rule_code": "R13",
                "status": "intra_year_order_unrecorded",
                "title": "杂卖场熙宁八年复置月份史料未载·维持原记录",
                "reason": "《宋代官制辞典》仅载“熙宁八年曾并入在京市易务。数月后复置。”且古籍库未见月日，原记录已忠实原文，不能编造月份。",
                "checked_sources": ["《宋代官制辞典》第371页〈杂卖场〉", "古籍关联库全库检索“杂卖场”"],
            })
            self.assertEqual(saved["status_label"], "同年先后·月日未载")
            self.assertEqual(len(store.list_adjudications(entity_id=5149)), 1)
            self.assertIn("R13:clash:5149:1075.00", store.get_adjudication_map())

            # 更新同一 issue_id（幂等覆写）
            updated = store.save_adjudication({
                "issue_id": "R13:clash:5149:1075.00",
                "entity_id": 5149,
                "status": "unrecorded_in_sources",
                "title": "杂卖场复置月日未载",
                "reason": "更新核查说明",
                "checked_sources": ["辞典第371页"],
            })
            self.assertEqual(updated["status_label"], "史料未载")
            self.assertEqual(len(store.list_adjudications()), 1)

            self.assertTrue(store.delete_adjudication("R13:clash:5149:1075.00"))
            self.assertEqual(store.list_adjudications(), [])

    def test_clear_current_session_preserves_other_history(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            mem_store = AgentMemoryStore(tmp / "agent-memory.db")
            mem_store.add_memory("保留长期规范记忆")
            mem_store.save_adjudication({
                "issue_id": "R13:clash:5149:1075.00",
                "entity_id": 5149,
                "status": "intra_year_order_unrecorded",
                "title": "杂卖场复置月日未载",
                "reason": "史料未载具体月日。",
                "checked_sources": ["《宋代官制辞典》第371页"],
            })

            sess_store = ProvAgentSessionStore(memory_store=mem_store)

            def mock_completion(messages, tools):
                return {"model": "mock-gpt-6-sol", "content": "已说明。", "tool_calls": []}

            snap1 = send_session_message(
                message="请说明三司情况",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司"},
                session_store=sess_store,
                completion_fn=mock_completion,
            )
            snap2 = send_session_message(
                message="请说明度支情况",
                entries_db=entries_db,
                dict_db=dict_db,
                context={"entity_id": 10, "entity_title": "三司"},
                session_store=sess_store,
                completion_fn=mock_completion,
            )
            self.assertEqual(len(mem_store.list_sessions()), 2)

            older_id = snap1["session_id"]
            current_id = snap2["session_id"]
            older_record = mem_store.load_session(older_id)
            handler_class = http_server.make_handler_class(
                SimpleNamespace(get_agent_memory_store=lambda: mem_store)
            )
            handler = handler_class.__new__(handler_class)
            handler.headers = {"Host": "localhost"}
            handler._send_json = Mock()
            sessions_path = "/api/agent/revision/sessions"
            with patch.object(http_server, "DEFAULT_SESSION_STORE", sess_store):
                handler.path = sessions_path
                handler.do_DELETE()
                self.assertEqual(handler._send_json.call_args.args[0], 404)
                self.assertEqual(len(mem_store.list_sessions()), 2)

                handler.path = f"{sessions_path}/{current_id}"
                handler.do_DELETE()
                handler._send_json.assert_called_with(200, {"ok": True, "deleted": True})

            self.assertEqual(mem_store.load_session(older_id), older_record)
            self.assertEqual([row["session_id"] for row in mem_store.list_sessions()], [older_id])
            self.assertIsNone(sess_store.get(current_id))
            self.assertEqual(len(mem_store.list_memories()), 1)
            self.assertEqual(len(mem_store.list_adjudications()), 1)


if __name__ == "__main__":
    unittest.main()
