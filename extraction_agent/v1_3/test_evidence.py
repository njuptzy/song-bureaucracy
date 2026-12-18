"""Offline cross-entry evidence tests using real local materialization and writing."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from extraction_agent.graph.schema import schema_sql
from .agent import run_agent
from .test_agent import bundle, call, add_edge
from .pipeline import build


class CrossEntryTests(unittest.TestCase):
    def setUp(self):
        self.b = bundle(text="乙局掌簿。甲院见存。")
        self.q = "元丰元年，乙局隶甲院。"
        self.d = {2: self.b["entry"], 3: bundle(3, "甲院", self.q)["entry"]}
        self.titles = {r["title"]: [r] for r in self.d.values()}
        self.external = add_edge(self.q)
        self.external["args"]["source_entry_id"] = 3
        self.read = call("read_entry", id=3)
        self.cite = call("cite", table="Entities", id=1, entry_id=3, quote=self.q, reason="专条可证")
        self.finish = call("finish")

    def execute(self, *steps):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.executescript(schema_sql(local_identity=True))
        runner = Mock()
        runner.call_json.side_effect = steps
        piece, record = run_agent(conn, self.b, self.d, self.titles, runner, max_rounds=len(steps))
        self.addCleanup(piece.close)
        return piece, record

    def test_direct_cite_and_edit_keep_both_origins(self):
        piece, record = self.execute(self.read, self.external, self.cite, self.finish)
        self.assertEqual(record["sources"][0]["entry_id"], 3)
        self.assertEqual(piece.execute("SELECT count(*) FROM Relationships").fetchone()[0], 1)
        self.assertEqual(set(piece.execute("SELECT dict_entry_id FROM Citations WHERE target_table='Entities' AND target_id=1")), {(2,), (3,)})

    def test_search_same_turn_partial_page_and_wrong_source_not_grounds(self):
        self.d[3]["full_text"] = "甲" * 4000 + self.q
        self.d[4] = bundle(4, "甲署", self.q)["entry"]
        piece, record = self.execute(call("search_dictionary", query="甲院"), self.external,
            {"tools": [self.read, self.cite]}, call("check"), self.external,
            call("read_entry", id=3, offset=4000), call("cite", **dict(self.cite["args"], entry_id=4)),
            call("cite", **dict(self.cite["args"], quote=self.q.replace("元年", "二年"))),
            self.external, self.finish)
        self.assertEqual(sum("error" in x for x in record["trace"]), 5)
        self.assertEqual(record["sources"][0]["spans"][0]["start"], 4000)
        self.assertEqual(len(record["edits"]), 1)

    def test_unseen_quote_cannot_be_smuggled_in_support(self):
        self.d[3]["full_text"] += "甲" * 4000 + "另有乙局。"
        self.external["args"]["changes"][0]["row"]["supporting_quotes"] = ["另有乙局。"]
        piece, record = self.execute(self.read, self.external, self.finish)
        self.assertFalse(record["sources"])
        self.assertEqual(piece.execute("SELECT count(*) FROM Relationships").fetchone()[0], 0)

    def test_secondary_event_with_primary_witness(self):
        row = dict(raw_time="元丰元年", quote=self.q, summary="乙局隶甲院",
                   atomic_ops=[dict(op="Attach", edge_kind="E_H", parent="L1", child="L2", use_event_quote=True)])
        event = call("edit", source_entry_id=3, changes=[dict(group="events", index=None,
                     row=row, quote=self.q, reason="另条有纪年")])
        self.b["entry"]["full_text"] += "乙局始隶甲院。"
        self.b["compiled"]["omitted_facts"] = [dict(quote="乙局始隶甲院。")]
        corroborate = call("cite", entry_id=2, quote="乙局始隶甲院。", table="Events", id=1, reason="本条亦载")
        finish = call("finish", reviews=[dict(index=0, status="covered", table="Events", id=1, reason="已补")])
        runner = Mock(provider="mock", model="mock", run_seed="test", temperature=0)
        runner.call_json.side_effect = [self.read, event, corroborate, finish]
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "cross.db"
            for resume in (False, True):
                report = build(path, [self.b], self.d, self.titles, runner, ordered_ids=[2], resume=resume)
                self.assertEqual(report["verbatim_exact_rate"], 1)
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("SELECT entry_id FROM OrderedEntries").fetchall(), [(2,)])
                self.assertEqual(set(db.execute("SELECT dict_entry_id FROM Citations WHERE target_table='Events'")), {(2,), (3,)})
                source, cite, loc = db.execute("""SELECT dict_entry_id,citation,source_spans_json
                    FROM Citations WHERE target_table='Relationships'""").fetchone()
                self.assertEqual((source, cite), (3, "《宋代官制辞典》第3页「甲院」条"))
                self.assertEqual(json.loads(loc)[0]["end"], len(self.q))

    def test_reject_duplicate_and_unconnected_declarations(self):
        self.d[3]["full_text"] += "丙局另置。"
        for title, quote in [("甲院", self.q), ("丙局", "丙局另置。")]:
            row = dict(local_id="L3", title=title, type="机构", quote=quote)
            change = dict(group="entities", index=None, row=row, quote=quote, reason="声明")
            edit = call("edit", source_entry_id=3, changes=[change, *self.external["args"]["changes"]])
            piece, record = self.execute(self.read, edit, self.finish)
            self.assertFalse(record["edits"])
            self.assertEqual(piece.execute("SELECT count(*) FROM Entities").fetchone()[0], 2)

    def test_relative_time_split_and_merge(self):
        q = "次年十二月，分甲院为乙局、丙局，元丰三年复合为甲院。"
        self.b["entry"]["full_text"] += q
        def event(time, op):
            row = dict(quote=q, raw_time=time, summary=op["op"], atomic_ops=[dict(op, use_event_quote=True)])
            return dict(group="events", index=None, row=row, quote=q, reason="分合")
        changes = [dict(group="entities", index=None, reason="新增丙局", quote=q,
                        row=dict(local_id="L3", title="丙局", type="机构", quote=q)),
                   event("次年十二月", dict(op="Split", source="L1", targets=["L2", "L3"])),
                   event("元丰三年", dict(op="Merge", sources=["L2", "L3"], target="L1"))]
        piece, record = self.execute(call("edit", source_entry_id=2, changes=changes), self.finish)
        self.assertEqual(piece.execute("SELECT raw_time FROM Events ORDER BY id").fetchall(),
                         [("次年十二月",), ("元丰三年",)])
        self.assertEqual(len(record["trace"][0]["result"]["event_review"]), 2)
        self.assertFalse(piece.execute("SELECT 1 FROM Relationships WHERE relation_type='上下级机构'").fetchone())

    def test_misidentified_source_gets_feedback_without_reattribution(self):
        wrong = call("edit", source_entry_id=2, changes=self.external["args"]["changes"])
        piece, record = self.execute(self.read, wrong, self.external, self.finish)
        self.assertIn("已读词条 [3]", record["trace"][1]["error"])
        self.assertEqual(len(record["edits"]), 1)
        self.assertEqual(piece.execute("SELECT dict_entry_id FROM Citations WHERE target_table='Relationships'").fetchall(), [(3,)])

    def test_cited_edge_cannot_be_reversed_by_reusing_timepoint_ids(self):
        add = add_edge(self.b["entry"]["full_text"])
        reverse = add_edge(self.b["entry"]["full_text"])
        change = reverse["args"]["changes"][0]
        change["index"] = 0
        change["row"].update(subject="L2", object="L1")
        cite = call("cite", **dict(self.cite["args"], table="Relationships"))
        piece, record = self.execute(add, self.read, cite, reverse, self.finish)
        self.assertIn("禁止继续 edit", record["trace"][-2]["error"])
        self.assertEqual(piece.execute("""SELECT s.entity_id,o.entity_id FROM Relationships r
            JOIN Timepoints s ON s.id=r.subject_tp_id JOIN Timepoints o ON o.id=r.object_tp_id""").fetchall(), [(1, 2)])

    def test_resume_rejects_same_entity_different_year(self):
        self.b["compiled"]["static_attestations"]["entities_attest"] = [
            dict(entity="甲院", raw_time=time, summary="甲院见存", quote=time+"甲院见存。")
            for time in ("元丰元年", "元丰三年")]
        self.b["entry"]["full_text"] += "元丰元年甲院见存。元丰三年甲院见存。"
        runner = Mock(provider="mock", model="mock", run_seed="test", temperature=0)
        runner.call_json.side_effect = [self.read, call("cite", **dict(self.cite["args"], table="Timepoints")), self.finish]
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "cross.db"
            build(path, [self.b], self.d, self.titles, runner, ordered_ids=[2])
            with closing(sqlite3.connect(path)) as db, db:
                self.assertEqual(db.execute("SELECT count(*) FROM Timepoints").fetchone()[0], 2)
                db.execute("UPDATE Citations SET target_id=2 WHERE dict_entry_id=3")
            with self.assertRaisesRegex(ValueError, "目标改变"):
                build(path, [self.b], self.d, self.titles, runner, ordered_ids=[2], resume=True)
