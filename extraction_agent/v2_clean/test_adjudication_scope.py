"""Small native V2 fixtures for adjudication scope, evidence, and interrupted runs."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from extraction_agent.v2_clean import pipeline_v2, schema_v2, stage5_conflict_adjudicator as stage5
from extraction_agent.v2_clean.test_temporal_contract import materialize


class Stage4ScopeTests(unittest.TestCase):
    def test_legacy_transform_retains_all_branches_for_review_only(self):
        quote = "元丰五年，甲院和乙院并入丙院。"
        conn, entries = materialize(quote, [(t, "机构") for t in ("甲院", "乙院", "丙院")], [
            {"op": "Transform", "sources": ["甲院", "乙院"], "targets": ["丙院"]},
        ])
        self.addCleanup(conn.close)
        runner = Mock()
        runner.call_json.return_value = {"verdicts": []}
        pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[])
        conflict_id, raw = conn.execute("SELECT id,sources_json FROM DataConflicts WHERE summary LIKE 'Stage 4 %'").fetchone()
        src = json.loads(raw)
        src.pop("operation", None)
        conn.execute("UPDATE DataConflicts SET relation_id=NULL,timepoint_id=NULL,sources_json=? WHERE id=?",
                     (json.dumps(src), conflict_id))
        cases = stage5.collect_conflict_cases(conn, {1: dict(entries[1], id=1)}, {})
        case = next(c for c in cases if c["conflict_id"] == conflict_id)
        self.assertEqual(len(case["relations"]), 2)
        self.assertEqual(case["operations"][0]["op"], "Transform")
        self.assertEqual(case["retractable_relation_ids"], [])
        self.assertEqual(case["retractable_timepoint_ids"], [])
        self.assertEqual(case["missing_evidence"], [])

    def test_static_and_reparent_items_are_reviewed_individually(self):
        quote = "元丰五年，乙院原属甲院，改隶丙院。"
        static = {"subject": "甲院", "object": "乙院", "relation_type": "上下级机构", "quote": quote}
        conn, entries = materialize(quote, [(title, "机构") for title in ("甲院", "乙院", "丙院")], [
            {"op": "Detach", "parent": "甲院", "child": "乙院"},
            {"op": "Attach", "parent": "丙院", "child": "乙院"},
        ], static={"relations_attest": [static]})
        self.addCleanup(conn.close)
        runner = Mock()

        def review(messages, *, tag):
            items = json.loads(messages[-1]["content"])["items"]
            self.assertEqual([i.get("subtype_code") for i in items], [12, 12, None])
            good = {"item_id": items[0]["item_id"], "action": "APPROVE", "evidence": items[0]["evidence"],
                    "reason": "原文明确改隶"}
            duplicate = {**good, "item_id": items[1]["item_id"], "action": "REJECT"}
            fake = {**good, "item_id": "R:999", "action": "REJECT"}
            return {"verdicts": [good, duplicate, duplicate, fake]}

        runner.call_json.side_effect = review
        stats = pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual((stats["approved"], stats["pending"], stats["out_of_batch_verdicts"]), (1, 2, 1))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone(), (3,))

    def test_partial_termination_and_over_limit_items_stay_pending(self):
        quote = "元丰五年，甲院和乙院并入丙院。"
        conn, entries = materialize(quote, [(title, "机构") for title in ("甲院", "乙院", "丙院")], [{
            "op": "Transform", "sources": ["甲院", "乙院"], "targets": ["丙院"],
        }])
        self.addCleanup(conn.close)
        runner = Mock()
        summary = pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[], max_chars_per_batch=30)
        runner.call_json.assert_not_called()
        self.assertEqual(summary["over_limit"], 1)

        def review(messages, *, tag):
            item, = json.loads(messages[-1]["content"])["items"]
            return {"verdicts": [{
                "item_id": item["item_id"], "action": "REVISE", "evidence": item["evidence"],
                "reason": "只否定甲院终止",
                "revised": {"clear_deactivate": True, "clear_deactivate_entities": ["甲院"]},
            }]}

        runner.call_json.side_effect = review
        stats = pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual((stats["revised"], stats["pending"]), (0, 1))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Timepoints WHERE lifecycle_effect='deactivate'").fetchone(), (2,))


class Stage5ScopeTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "stage4.db"
        self.dict_db = Path(temp.name) / "dictionary.db"
        self.candidate = Path(temp.name) / "candidate.db"
        self.cache = Path(temp.name) / "receipts.jsonl"
        self.quote = "甲院旧属乙院。"
        with closing(sqlite3.connect(self.dict_db)) as conn, conn:
            conn.execute("CREATE TABLE chapter1t12 (id, title, catalog, page, text, fields)")
            conn.execute("INSERT INTO chapter1t12 VALUES (1,'甲院','',1,?,?)",
                         (self.quote, json.dumps({"补录": "乙院原未隶它院。"})))
        with closing(schema_v2.init_v2_db(self.source)) as conn, conn:
            conn.executemany("INSERT INTO Entities (id,title,type) VALUES (?,?,'机构')", [(1, "甲院"), (2, "乙院")])
            conn.executemany("INSERT INTO Timepoints (id,entity_id,raw_time,summary) VALUES (?,?,'','')",
                             [(i, 1 if i % 2 else 2) for i in range(1, 45)])
            conn.executemany("""
                INSERT INTO Relationships (id,subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES (?,1,2,'上下级机构','attest')
            """, [(i,) for i in range(1, 40)])
            conn.executemany("""
                INSERT INTO Citations (target_table,target_id,dict_entry_id,citation,quotation)
                VALUES ('Relationships',?,1,'第1页',?)
            """, [(i, self.quote) for i in range(1, 40)])
            conn.executemany("""
                INSERT INTO DataConflicts (id, entity_id, relation_id, conflict_type, summary, resolution_status)
                VALUES (?,1,?,'fact_conflict','请核对旧隶属','open')
            """, [(1, 39), (2, 38)])

    def run_review(self, runner, **kwargs):
        with patch.object(stage5, "LLMRunner", return_value=runner), patch.object(
            stage5, "resolve_provider", return_value={"model": "mock-model"},
        ):
            return stage5.run_stage5_adjudication(self.source, self.dict_db, workers=1, out_jsonl=self.cache,
                                                 candidate_db=self.candidate, **kwargs)

    def receipt(self, case):
        return {**stage5._pending_receipt(case["case_key"], "所引原句不足以确定"), "confidence": "low"}

    def test_legacy_stage4_static_relation_and_stale_receipt(self):
        with closing(sqlite3.connect(self.source)) as conn, conn:
            for row_id, snapshot_id in [(1, 39), (2, 38)]:
                src = {"review_scope": "stage4", "item_id": "R:39", "relation": {"id": snapshot_id},
                       "receipt": {"relation_id": 1, "entry_id": 99}}
                conn.execute("UPDATE DataConflicts SET entity_id=NULL,relation_id=NULL,sources_json=? WHERE id=?",
                             (json.dumps(src), row_id))
        runner = Mock()
        runner.call_json.side_effect = lambda messages, **kw: self.receipt(json.loads(messages[-1]["content"]))
        summary = self.run_review(runner)
        self.assertEqual((summary["errors"], summary["missing_evidence"]), (0, 1))
        runner.call_json.assert_called_once()
        case = json.loads(runner.call_json.call_args.args[0][-1]["content"])
        self.assertEqual(case["case_key"], "dc:1")
        self.assertEqual(case["retractable_relation_ids"], [39])
        self.assertEqual(case["retractable_timepoint_ids"], [])

    def test_operation_without_independent_retraction_gets_review(self):
        conn, _ = materialize(self.quote, [("甲院", "机构")], [{"op": "Remove", "target": "甲院"}])
        self.addCleanup(conn.close)
        runner = Mock()
        runner.call_json.return_value = {"verdicts": []}
        pipeline_v2.run_stage4_judge(conn, {1: {"entry_id": 1, "title": "甲院", "full_text": self.quote}},
                                     runner, blocked_pairs=[])
        with closing(sqlite3.connect(self.source)) as snapshot:
            conn.backup(snapshot)
        stage5_runner = Mock()
        stage5_runner.call_json.side_effect = lambda messages, **kw: self.receipt(json.loads(messages[-1]["content"]))
        summary = self.run_review(stage5_runner)
        self.assertEqual(summary["errors"], 0)
        stage5_runner.call_json.assert_called_once()
        case = json.loads(stage5_runner.call_json.call_args.args[0][-1]["content"])
        self.assertEqual(case["operations"][0]["op"], "Remove")
        self.assertEqual(case["retractable_relation_ids"], [])
        self.assertEqual(case["retractable_timepoint_ids"], [])

    def test_resume_and_invalidate_cache_when_full_source_changes(self):
        runner = Mock()

        def fail_second(messages, *, tag):
            case = json.loads(messages[-1]["content"])
            self.assertEqual(len(case["relations"]), 39)
            self.assertGreater(len(case["timepoints"]), 20)
            self.assertIn("乙院原未隶它院。", case["dict_entries"][0]["full_text"])
            if case["case_key"] == "dc:2":
                raise TimeoutError()
            return self.receipt(case)

        runner.call_json.side_effect = fail_second
        first = self.run_review(runner)
        self.assertEqual(first["errors"], 1)
        self.assertFalse(self.candidate.exists())
        source_bytes = self.source.read_bytes()
        with self.cache.open("ab") as handle:
            handle.write(b'{"incomplete":')
        runner.call_json.reset_mock()
        runner.call_json.side_effect = lambda messages, **kw: self.receipt(json.loads(messages[-1]["content"]))
        second = self.run_review(runner)
        self.assertEqual((second["errors"], second["cached"], second["total_adjudicated"]), (0, 1, 2))
        runner.call_json.assert_called_once()
        self.assertEqual(self.source.read_bytes(), source_bytes)
        with closing(sqlite3.connect(self.candidate)) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM ConflictAdjudications").fetchone(), (2,))
        self.candidate.unlink()
        with closing(sqlite3.connect(self.dict_db)) as conn, conn:
            conn.execute("UPDATE chapter1t12 SET fields=?", (json.dumps({"补录": "乙院或未隶它院。"}),))
        third = self.run_review(runner)
        self.assertEqual(third["cached"], 0)

    def test_oversize_case_preserves_pending_reason_and_existing_review(self):
        with closing(sqlite3.connect(self.source)) as conn, conn:
            stage5._apply_results(conn, [{
                **stage5._pending_receipt("dc:1", "人工裁决原句仍需对读"), "conflict_id": 1,
                "source_kind": "data_conflict", "conflict_type": "fact_conflict",
            }])
        runner = Mock()
        summary = self.run_review(runner, max_case_chars=100)
        runner.call_json.assert_not_called()
        self.assertEqual((summary["over_limit"], summary["errors"]), (1, 0))
        with closing(sqlite3.connect(self.candidate)) as conn:
            reasons = dict(conn.execute("SELECT case_key,rationale FROM ConflictAdjudications"))
        self.assertEqual(reasons["dc:1"], "人工裁决原句仍需对读")
        self.assertIn("超过裁决输入上限", reasons["dc:2"])
        self.assertEqual(summary["unique_retract_relation_ids"], 0)

    def test_out_of_scope_retraction_does_not_create_candidate(self):
        runner = Mock()

        def outside(messages, *, tag):
            case = json.loads(messages[-1]["content"])
            self.assertEqual(len(case["retractable_relation_ids"]), 1)
            return {**self.receipt(case), "verdict": "retract_erroneous", "retract_relation_ids": [1]}

        runner.call_json.side_effect = outside
        self.assertEqual(self.run_review(runner)["errors"], 2)
        self.assertFalse(self.candidate.exists())


if __name__ == "__main__":
    unittest.main()
