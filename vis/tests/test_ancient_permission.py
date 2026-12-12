from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from agent_memory import AgentMemoryStore
from revision_agent import (
    CuratorSessionStore,
    RevisionAgentError,
    respond_session_write,
    run_revision_agent,
    send_session_message,
)


def tool_call(name, **arguments):
    return {
        "id": f"mock-{name}",
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments, ensure_ascii=False)},
    }


class AncientAccessTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.dbs = {"entries_db": root / "entries.db", "dict_db": root / "dictionary.db"}
        self.sessions = CuratorSessionStore()
        self.search = self.enterContext(patch("revision_agent.rag_search_ancient_sources"))
        self.read = self.enterContext(patch("revision_agent.rag_read_ancient_passage"))
        self.rag_path = root / "rag.db"
        self.rag_path.touch()
        self.resolve = self.enterContext(patch("revision_agent._resolve_default_ancient_rag_db", return_value=self.rag_path))

    def send(self, message, completion, **kwargs):
        return send_session_message(
            message=message, completion_fn=completion, session_store=self.sessions, **self.dbs, **kwargs,
        )

    def assert_availability(self, tools, *, query=False, request=False):
        names = {tool["function"]["name"] for tool in tools}
        self.assertEqual("lookup_ancient_sources" in names, query)
        self.assertEqual("read_ancient_passage" in names, query)
        self.assertEqual("request_ancient_access" in names, request)

    def request(self, **kwargs):
        completion = Mock(return_value={"tool_calls": [
            tool_call("lookup_ancient_sources", query="太府寺"),
            tool_call("propose_revision"),
            tool_call("request_ancient_access", reason="需要核对太府寺复置的月份。"),
        ]})
        snap = self.send("太府寺是哪一月复置的？", completion, **kwargs)
        completion.assert_called_once()
        return snap

    def test_default_blocks_injected_searches_and_allows_dictionary_only_reply(self):
        checked = False

        def completion(messages, tools):
            nonlocal checked
            self.assert_availability(tools, request=True)
            self.assertNotIn("lookup_ancient_sources", messages[0]["content"])
            self.assertNotIn("read_ancient_passage", messages[0]["content"])
            if not checked:
                checked = True
                return {"tool_calls": [
                    tool_call("lookup_ancient_sources", query="太府寺"),
                    tool_call("read_ancient_passage", passage_id=1),
                ]}
            self.assertEqual([json.loads(msg["content"])["code"] for msg in messages[-2:]],
                             ["ANCIENT_ACCESS_REQUIRED", "ANCIENT_ACCESS_REQUIRED"])
            return {"content": "辞典未载复置月份，不能编造月份，无法修改。"}

        mock = Mock(side_effect=completion)
        snap = self.send("这条能修改吗？", mock, context={"entity_id": 10, "ancient_rag": "true"})
        self.assertEqual(mock.call_count, 2)
        self.assertEqual(snap["status"], "completed")
        self.assertEqual(snap["pending_count"], 0)
        self.search.assert_not_called()
        self.read.assert_not_called()
        self.resolve.assert_not_called()

    def test_request_resumes_original_context_after_reload_and_expires_after_one_reply(self):
        memory = AgentMemoryStore(self.rag_path.parent / "agent-memory.db")
        self.sessions = CuratorSessionStore(memory_store=memory)
        events = []
        snap = self.request(context={
            "entity_id": 10,
            "entity_title": "太府寺",
            "year": 1131,
            "checker_issue_id": "R13:clash:10:1131.00",
            "checker_prompt": "检核条目标注复置月份缺失",
            "view_snapshot": "当前画布草稿显示太府寺在这一年复置",
        }, on_event=events.append)
        sid = snap["session_id"]
        item = snap["timeline"][-1]
        self.assertEqual(item["type"], "read_tool")
        self.assertEqual(item["result"]["status"], "ancient_access_required")
        self.assertEqual(item["result"]["reason"], "需要核对太府寺复置的月份。")
        self.assertEqual(snap["status"], "completed")
        self.assertEqual(snap["pending_count"], 0)
        self.assertIsNone(snap["timeline"][0].get("_ancient_request_context"))
        self.assertEqual(events[-1]["item"], item)
        self.resolve.assert_not_called()

        self.sessions = CuratorSessionStore(memory_store=memory)
        with self.assertRaises(RevisionAgentError) as err:
            self.send("查阅", Mock(), session_id=sid, context={
                "ancient_request_id": "别的申请", "ancient_rag": True,
            })
        self.assertEqual((err.exception.status, err.exception.code), (409, "ANCIENT_REQUEST_STALE"))

        self.read.return_value = {"ok": True, "raw_text": "五月二十三日復置。", "passage_id": 1}

        def approval(messages, tools):
            self.assert_availability(tools, query=True)
            if messages[-1]["role"] == "tool":
                return {"content": "查得五月二十三日复置，原记录准确，无需修改。"}
            prompt = messages[-1]["content"]
            for original in ("太府寺是哪一月复置的？", "太府寺 (#10)", "1131", "R13:clash:10:1131.00",
                             "检核条目标注复置月份缺失", "当前画布草稿显示太府寺在这一年复置"):
                self.assertIn(original, prompt)
            self.assertNotIn("回复携带的错误实体", prompt)
            return {"tool_calls": [tool_call("read_ancient_passage", passage_id=1)]}

        binding = {"ancient_request_id": item["id"], "ancient_rag": True, "entity_title": "回复携带的错误实体"}
        result = self.send("同意查阅", approval, session_id=sid, context=binding)
        self.assertEqual(result["timeline"][-1]["text"], "查得五月二十三日复置，原记录准确，无需修改。")
        self.assertEqual(result["timeline"][1]["result"]["decision"], "granted")
        self.read.assert_called_once_with(self.rag_path, 1, neighbor_window=1)

        with self.assertRaises(RevisionAgentError) as err:
            self.send("又点了一次", Mock(), session_id=sid, context=binding)
        self.assertEqual(err.exception.status, 409)

        def followup(messages, tools):
            self.assert_availability(tools, request=True)
            self.assertIn("尚未开启", messages[0]["content"])
            self.assertTrue(any("五月二十三日復置" in msg.get("content", "") for msg in messages))
            return {"content": "接着已有证据解释。"}

        self.send("那以后呢？", followup, session_id=sid)
        self.read.assert_called_once()
        self.resolve.assert_called_once()

    def test_decline_resumes_without_asking_again_and_next_turn_can_make_a_new_request(self):
        snap = self.request()
        item_id = snap["timeline"][-1]["id"]

        def completion(messages, tools):
            self.assert_availability(tools)
            self.assertIn("已拒绝", messages[0]["content"])
            if messages[-1]["role"] == "tool":
                self.assertEqual(json.loads(messages[-1]["content"])["code"], "ANCIENT_ACCESS_REQUEST_UNAVAILABLE")
                return {"content": "仅凭辞典无法确定复置月份。"}
            self.assertIn("太府寺是哪一月复置的？", messages[-1]["content"])
            return {"tool_calls": [tool_call("request_ancient_access", reason="伪造再次申请")]}

        declined = self.send("只用辞典", completion, session_id=snap["session_id"], context={
            "ancient_request_id": item_id, "ancient_rag_declined": True,
        })
        self.assertEqual([item["id"] for item in declined["timeline"] if item.get("tool") == "request_ancient_access"], [item_id])
        self.assertEqual(declined["timeline"][-1]["text"], "仅凭辞典无法确定复置月份。")
        new = self.request(session_id=snap["session_id"])
        self.assertNotEqual(new["timeline"][-1]["id"], item_id)
        self.resolve.assert_not_called()

    def test_legacy_run_stops_at_request_and_also_blocks_unadvertised_search_calls(self):
        def completion(messages, tools):
            self.assert_availability(tools, request=True)
            if messages[-1]["role"] == "tool":
                self.assertEqual(json.loads(messages[-1]["content"])["code"], "ANCIENT_ACCESS_REQUIRED")
                return {"tool_calls": [tool_call("request_ancient_access", reason="仍需查证复置月份。")]}
            return {"tool_calls": [tool_call("lookup_ancient_sources", query="太府寺")]}

        call = Mock(side_effect=completion)
        result = run_revision_agent(goal="核查太府寺", completion_fn=call, **self.dbs)
        self.assertEqual(call.call_count, 2)
        self.assertEqual(result["summary"], "仍需查证复置月份。")
        self.assertEqual(result["trace"][-1]["tool"], "request_ancient_access")
        self.resolve.assert_not_called()

    def test_explicit_opt_in_preserves_adjudication_after_ancient_lookup(self):
        with closing(sqlite3.connect(self.dbs["entries_db"])) as conn, conn:
            conn.executescript("CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO Entities VALUES (10, '太府寺');")
        self.search.return_value = {"ok": True, "matches": []}
        adjudication = tool_call(
            "propose_adjudication", issue_id="R13:clash:10:1131.00", entity_id=10,
            status="intra_year_order_unrecorded", title="复置月份史料未载",
            reason="已对查辞典和宋会要辑稿，原文未载月份。", checked_sources=["辞典", "宋会要辑稿"],
        )

        def completion(messages, tools):
            self.assert_availability(tools, query=True)
            latest = messages[-1]
            if latest.get("tool_call_id") == "mock-lookup_ancient_sources":
                self.assertEqual(json.loads(latest["content"])["result"]["matches"], [])
                return {"content": "辞典与古籍均未载具体月份，无法修改。"}
            if "[系统协议要求]" in latest["content"]:
                return {"tool_calls": [adjudication]}
            return {"tool_calls": [tool_call("lookup_ancient_sources", entity_hint="太府寺", year_hint=1131)]}

        evolution = json.dumps({"roots": [10], "orgs": [{
            "id": 10, "title": "太府寺", "scopeRole": "root",
            "intervals": [{"start": 1100, "end": 1150, "parents": []}],
            "events": [{"id": 1, "moment": 1131, "effect": "activate"},
                       {"id": 2, "moment": 1131, "effect": "deactivate"}],
        }], "links": []}).encode()
        snap = self.send("尝试核查复置月份", completion, context={"entity_id": 10, "ancient_rag": True},
                         evolution_loader=lambda eid: evolution)
        self.assertEqual(snap["status"], "awaiting_confirmation")
        self.assertEqual(snap["diagnosis"]["kind"], "uneditable_missing_info")
        self.search.assert_called_once()

    def test_write_response_cannot_inherit_grant_or_open_a_new_permission_request(self):
        session = self.sessions.get_or_create(None)
        session.messages.append({"role": "assistant", "tool_calls": [tool_call("propose_revision")]})
        session.pending_writes["mock-propose_revision"] = {"status": "pending"}

        def completion(messages, tools):
            self.assert_availability(tools)
            if messages[-1].get("tool_call_id") == "mock-propose_revision":
                return {"tool_calls": [
                    tool_call("read_ancient_passage", passage_id=1),
                    tool_call("request_ancient_access", reason="不能在写入回复里再次申请。"),
                ]}
            return {"content": "已取消修改。"}

        result = respond_session_write(
            session_id=session.session_id, call_id="mock-propose_revision", decision="cancel",
            session_store=self.sessions, completion_fn=completion, **self.dbs,
        )
        self.assertFalse(any(item.get("tool") == "request_ancient_access" for item in result["timeline"]))
        self.assertEqual(result["status"], "completed")
        self.resolve.assert_not_called()
        self.read.assert_not_called()


if __name__ == "__main__":
    unittest.main()
