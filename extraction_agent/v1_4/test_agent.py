import json
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

from extraction_agent.graph.contract import hard_errors
from .agent import State, WRITE, WRITE_BATCH, process_entry
from .database import Database


def action(tool, **params):
    return json.dumps({"action": [{"tool": tool, "parameters": params}]})


class AgentTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        source = Path(folder.name) / "dict.db"
        conn = sqlite3.connect(source)
        conn.execute("CREATE TABLE entries(id,title,page,catalog,text,fields)")
        conn.execute("INSERT INTO entries VALUES (1,'甲司','1','机构','宋初置甲司。乙司改隶甲司。','{}')")
        conn.commit()
        conn.close()
        self.db = Database(source, "entries", ":memory:")
        self.addCleanup(self.db.close)
        self.done = json.dumps({"action": "Tasks All Finished"})
        self.read = action("add_atomic_fact", context="宋初置甲司。")
        self.write = action("upsert_entity_timepoint", title="甲司", type="机构", time="宋初",
                            event="置甲司", event_type="establish", lifecycle_effect="activate",
                            citation="《辞典》1页甲司", quotation="宋初置甲司。")

    def test_no_alias_extraction(self):
        state = State(self.db, "")
        state.prepare_new_round()
        state.append_input_entry("甲司-1")
        self.assertNotIn("别称另作", state.build_prompt_input_to_facts())
        self.assertNotIn("纯简称/别名也提取", state.build_prompt_input_to_facts())
        self.assertNotIn("create_alias", state.build_prompt_facts_to_data())
        self.assertNotIn("create_alias", WRITE)

    def test_direct_graph(self):
        client = Mock()
        client.chat.side_effect = [self.read, self.done, self.write, self.done]
        self.assertEqual(process_entry(self.db, client, 1), (2, 2))
        conn = self.db.conn
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertFalse(tables & {"TimelineEvents", "BuildRecords", "TimepointFacts"})
        self.assertEqual(conn.execute("SELECT count(*) FROM NormalizedTimes").fetchone()[0], 1)
        self.assertFalse(any(hard_errors(conn).values()))

    def test_batch_preserves_id_checks(self):
        state = State(self.db, "")
        state.prepare_new_round()
        tools = {name: state.atomic_tool(name) for name in WRITE}
        calls = json.loads(self.write)["action"] * WRITE_BATCH
        self.assertIsNone(state.validate_action_batch(calls, tools))
        self.assertIsNotNone(state.validate_action_batch(calls + calls[:1], tools))
        calls[-1] = {"tool": "update_timepoint_attr", "parameters": {"timepoint_id": "1"}}
        self.assertIn("已加载", state.validate_action_batch(calls, tools))

    def test_interrupted_entry(self):
        client = Mock()
        client.chat.side_effect = [self.read, self.done, self.write, RuntimeError("interrupted")]
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            process_entry(self.db, client, 1)
        self.assertFalse(self.db.conn.execute("SELECT * FROM Entities").fetchall())

    def test_uncited_placeholder_rolls_back(self):
        client = Mock()
        create = action("create_entity", title="甲司", type="机构", quotation="宋初置甲司。")
        client.chat.side_effect = [self.read, self.done, create, self.done]
        with self.assertRaisesRegex(ValueError, "missing_evidence_Timepoints"):
            process_entry(self.db, client, 1)
        self.assertFalse(self.db.conn.execute("SELECT * FROM Entities").fetchall())

    def test_different_years_cannot_form_one_change(self):
        db = self.db
        with self.assertRaisesRegex(ValueError, "同一变动纪年"):
            with db.entry_transaction():
                db.start_entry(1)
                a = db.insert_entity("甲司", "机构", "宋初置甲司。")
                b = db.insert_entity("乙司", "机构", "乙司改隶甲司。")
                x = db.insert_timepoint(a, "元丰二年", "甲司在")
                y = db.insert_timepoint(b, "元祐三年", "乙司改隶")
                db.insert_relationship(x, y, "上下级机构", relation_subtype="attach",
                                       quotation="乙司改隶甲司")
