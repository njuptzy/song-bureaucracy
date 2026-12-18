"""Exercise the real graph materializer and writer, with a scripted model only."""
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from extraction_agent.graph.schema import schema_sql
from .agent import run_agent
from .pipeline import build


def bundle(i=2, title="乙局", text="乙局隶甲院。"):
    entry = dict(entry_id=i, title=title, catalog="", page=str(i), full_text=text)
    names = ["甲院", "乙局"] if i == 2 else [title]
    entities = [dict(local_id=f"L{j}", title=t, type="机构", quote=text)
                for j, t in enumerate(names, 1)]
    return dict(entry=entry, compiled=dict(entities=entities, static_attestations={}, events=[]))


def call(tool, **args):
    return dict(tool=tool, args=args)


def link(target=10, local=1):
    return call("decide", kind="entities", decisions=[
        dict(action="link", local=local, target=target, reason="本条简称指该机构")])


def add_edge(quote="乙局隶甲院。"):
    row = dict(subject="L1", object="L2", relation_type="上下级机构", quote=quote)
    return call("edit", changes=[dict(group="relations_attest", index=None, row=row,
                                     quote=quote, reason="补隶属")])


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(schema_sql(local_identity=True))
        self.db.execute("INSERT INTO Entities(id,title,type) VALUES(10,'中枢署','机构'),(11,'典簿','官职')")
        self.by_id = {1: bundle(1, "中枢署", "中枢署亦称甲院。")["entry"], 2: bundle()["entry"]}
        self.by_title = {e["title"]: [e] for e in self.by_id.values()}

    def run_steps(self, *steps):
        runner = Mock()
        runner.call_json.side_effect = steps
        piece, record = run_agent(self.db, bundle(), self.by_id, self.by_title, runner,
                                  max_rounds=len(steps))
        self.addCleanup(piece.close)
        return piece, record

    def test_lookup_outside_candidates_and_recover(self):
        piece, record = self.run_steps(
            call("search_dictionary", query="甲院"), call("read_entry", id=1),
            call("search_graph", query="中枢"), link(), call("get_entity", id=11), link(11),
            call("get_entity", id=10), link(), call("finish"))
        self.assertEqual(record["entities"][1]["target"], 10)
        self.assertEqual(len([r for r in record["trace"] if "error" in r]), 2)
        self.assertEqual(self.db.execute("SELECT count(*) FROM Entities").fetchone()[0], 2)

    def test_bad_quote_rejected_and_decisions_invalidated(self):
        self.db.execute("UPDATE Entities SET title='甲院' WHERE id=10")
        piece, record = self.run_steps(
            call("finish"), link(), add_edge("伪造证据"), add_edge(), call("finish"),
            link(), call("get_entity", id=1, scope="local"),
            call("citations", table="Relationships", id=1, scope="local"), call("finish"))
        self.assertEqual(len(record["edits"]), 1)
        self.assertEqual(len([r for r in record["trace"] if "error" in r]), 3)
        self.assertEqual(record["trace"][-2]["result"][0]["quotation"], "乙局隶甲院。")
        self.assertEqual(piece.execute("SELECT edge_action FROM Relationships").fetchall(), [("attest",)])

    def test_collapse_rejected(self):
        _, record = self.run_steps(add_edge(), call("get_entity", id=10), link(),
                                   link(local=2), call("finish"))
        self.assertIn("自环", record["trace"][-2]["error"])
        self.assertNotIn(2, record["entities"])

    def test_out_of_range_ids_return_feedback(self):
        _, record = self.run_steps(call("get_entity", id=10**26),
                                   call("search_graph", query="署", offset=10**23),
                                   call("finish"))
        self.assertEqual(len([r for r in record["trace"] if "error" in r]), 2)

    def test_parallel_reader_to_final_graph(self):
        from extraction_agent.v1_2.reader import read_ordered

        class Runner:
            provider, model, temperature, run_seed = "mock", "mock", 0, "test"

            def call_json(self, messages, *, tag):
                if tag.startswith("v3_inventory_"):
                    return dict(entities=bundle()["compiled"]["entities"], non_entity_mentions=[])
                if tag.startswith("v3_compile_"):
                    return dict(events=[], static_attestations={})
                if tag.startswith("v3_review_"):
                    return dict(changes=[], pending=[])
                if tag.startswith("v3_decompose_"):
                    return dict(items=[])
                if tag.startswith("v1_3_agent_"):
                    return add_edge() if tag.endswith("_1") else call("finish")
                raise AssertionError(tag)

        with TemporaryDirectory() as root:
            model = Runner()
            queue = read_ordered([self.by_id[2]], self.by_title, model, Path(root) / "cache")
            report = build(Path(root) / "graph.db", queue, self.by_id, self.by_title, model,
                           ordered_ids=[2])
            self.assertEqual(report["counts"]["Relationships"], 1)

    def test_invalid_input_exhausts_budget(self):
        with self.assertRaisesRegex(RuntimeError, "未提交"):
            self.run_steps(None, call("execute_sql", id=1), call("search_dictionary", query=0))

    def test_two_entries_with_real_acceptance(self):
        first, second = bundle(1, "甲院", "甲院掌簿。"), bundle()
        dictionary = {x["entry"]["entry_id"]: x["entry"] for x in (first, second)}
        titles = {e["title"]: [e] for e in dictionary.values()}
        runner = Mock(provider="mock", model="mock", run_seed="test", temperature=0)
        runner.call_json.side_effect = [call("finish"), call("check"), add_edge(), link(1), call("finish")]
        with TemporaryDirectory() as root:
            path = Path(root) / "graph.db"
            report = build(path, [first, second], dictionary, titles, runner)
            self.assertEqual(report["counts"]["Entities"], 2)
            self.assertEqual(report["counts"]["Relationships"], 1)
            self.assertEqual(report["verbatim_exact_rate"], 1)
            feedback = json.loads(runner.call_json.call_args_list[2].args[0][1]["content"])
            self.assertEqual(len(feedback["recent"][0]["result"]["unconnected"]), 2)

    def test_batch_tools_binary_link_only_and_omitted_facts_in_check(self):
        self.db.execute("UPDATE Entities SET title='甲院' WHERE id=10")
        b = bundle()
        b["compiled"]["omitted_facts"] = [{"quote": "乙局隶甲院。", "reason": "测试漏抽"}]
        runner = Mock()
        runner.call_json.side_effect = [
            call("check"),
            call("decide", kind="entities", decisions=[
                dict(action="pending", local=1, target=None, reason="不允许pending")]),
            {"tools": [link(10, local=1), call("finish")]},
            call("finish", reviews=[dict(index=0, status="defer", reason="需核归属")]),
        ]
        piece, record = run_agent(self.db, b, self.by_id, self.by_title, runner, max_rounds=5)
        self.addCleanup(piece.close)
        self.assertEqual(record["pending"], {})
        self.assertEqual(record["entities"][1]["target"], 10)
        self.assertEqual(len(record["checks"]["omitted_facts"]), 1)
        self.assertIn("仅允许 link 或 new", record["trace"][1]["error"])

    def test_empty_global_does_not_hide_local_graph(self):
        self.db.execute("DELETE FROM Entities")
        _, record = self.run_steps(call("search_graph", query="甲院"),
                                   call("search_graph", query="甲院", scope="local"),
                                   call("finish"))
        self.assertIn("全局库尚无实体", record["trace"][0]["error"])
        self.assertEqual(record["trace"][1]["result"][0]["title"], "甲院")

    def test_duplicate_empty_queries_and_check_do_not_loop(self):
        empty = call("search_graph", query="不存在")
        _, record = self.run_steps(empty, empty, call("check"), call("check"), call("finish"))
        self.assertIn("已查无结果", record["trace"][1]["error"])
        self.assertIn("已检查", record["trace"][3]["error"])
        self.db.execute("DELETE FROM Entities")
        model = Mock()
        model.call_json.side_effect = [call("check"), call("check"), empty, empty, call("finish")]
        with self.assertRaisesRegex(RuntimeError, "三轮未取得进展"):
            run_agent(self.db, bundle(), self.by_id, self.by_title, model)
        self.assertEqual(model.call_json.call_count, 4)

    def test_defer_requires_previous_turn_with_relevant_entry(self):
        self.by_id[3] = bundle(3, "甲院", "甲院掌簿。")["entry"]
        b = bundle()
        b["compiled"]["omitted_facts"] = [dict(quote="乙局隶甲院。", reason="待核")]
        finish = call("finish", reviews=[dict(index=0, status="defer", reason="甲院有同名异置")])
        model = Mock()
        model.call_json.side_effect = [call("finish"), call("read_entry", id=1), finish,
                                       {"tools": [call("read_entry", id=3), finish]}, finish]
        piece, record = run_agent(self.db, b, self.by_id, self.by_title, model)
        self.addCleanup(piece.close)
        self.assertEqual(model.call_json.call_count, 5)
        self.assertEqual(len([x for x in record["trace"] if "error" in x]), 3)
        self.assertEqual(record["reviews"][0]["status"], "defer")

    def test_covered_requires_materialized_citation(self):
        b = bundle()
        b["compiled"]["omitted_facts"] = [dict(quote="乙局隶甲院。", reason="待核")]
        def finish(i):
            return call("finish", reviews=[dict(index=0, status="covered", table="Relationships",
                                                 id=i, reason="已补明载隶属")])
        model = Mock()
        model.call_json.side_effect = [{"tools": [add_edge(), finish(1)]}, finish(9), finish(1)]
        piece, record = run_agent(self.db, b, self.by_id, self.by_title, model)
        self.addCleanup(piece.close)
        self.assertEqual(model.call_json.call_count, 3)
        self.assertIn("直接引文", record["trace"][1]["error"])
        self.assertEqual(record["reviews"][0]["status"], "covered")

    def test_discarded_read_result_does_not_authorize_defer(self):
        self.by_id[3] = bundle(3, "甲院", "甲院掌簿。")["entry"]
        b = bundle()
        b["compiled"]["omitted_facts"] = [dict(quote="乙局隶甲院。", reason="待核")]
        finish = call("finish", reviews=[dict(index=0, status="defer", reason="需核异名")])
        read = call("read_entry", id=3)
        for tail in ([add_edge()], [call("search_dictionary", query=q) for q in "甲院乙局中署"]):
            model = Mock()
            model.call_json.side_effect = [{"tools": [read, *tail]}, finish, read, finish]
            piece, record = run_agent(self.db, b, self.by_id, self.by_title, model)
            self.addCleanup(piece.close)
            self.assertEqual(model.call_json.call_count, 4)
            self.assertIn("先 read_entry", record["trace"][-3]["error"])

    def test_batch_cannot_skip_edit_or_link_before_observation(self):
        _, record = self.run_steps({"tools": [call("finish"), add_edge()]},
                                   {"tools": [call("get_entity", id=10), link()]},
                                   link(), call("finish"))
        self.assertIn("最后一步", record["trace"][0]["error"])
        self.assertIn("先查阅实体", record["trace"][2]["error"])
        self.assertEqual(record["entities"][1]["target"], 10)
