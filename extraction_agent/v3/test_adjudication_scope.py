"""Stage 3: keep disputed claims and their exact evidence in the graph."""

import json
import unittest
from unittest.mock import Mock

from extraction_agent.v3 import pipeline_v3
from extraction_agent.v3.test_temporal_contract import materialize


class Stage3ScopeTests(unittest.TestCase):
    def test_legacy_transform_retains_all_branches_for_review_only(self):
        quote = "元丰五年，甲院和乙院并入丙院。"
        conn, entries = materialize(quote, [(t, "机构") for t in ("甲院", "乙院", "丙院")], [
            {"op": "Transform", "sources": ["甲院", "乙院"], "targets": ["丙院"]},
        ])
        self.addCleanup(conn.close)
        runner = Mock()
        runner.call_json.return_value = {"verdicts": []}
        pipeline_v3.run_stage3_judge(conn, entries, runner, blocked_pairs=[])
        conflict_id, raw = conn.execute("SELECT id,sources_json FROM DataConflicts WHERE summary LIKE 'Stage 3 %'").fetchone()
        src = json.loads(raw)
        self.assertEqual(src["operation"]["op"], "Transform")
        self.assertEqual(len(src["linked_relations"]), 2)
        self.assertTrue(all(r["evidence"] for r in src["linked_relations"]))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 2)
        runner.call_json.assert_called_once()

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
        stats = pipeline_v3.run_stage3_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual((stats["approved"], stats["pending"], stats["out_of_batch_verdicts"]), (1, 2, 1))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone(), (3,))

    def test_partial_termination_and_over_limit_items_stay_pending(self):
        quote = "元丰五年，甲院和乙院并入丙院。"
        conn, entries = materialize(quote, [(title, "机构") for title in ("甲院", "乙院", "丙院")], [{
            "op": "Transform", "sources": ["甲院", "乙院"], "targets": ["丙院"],
        }])
        self.addCleanup(conn.close)
        runner = Mock()
        summary = pipeline_v3.run_stage3_judge(conn, entries, runner, blocked_pairs=[], max_chars_per_batch=30)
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
        stats = pipeline_v3.run_stage3_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual((stats["revised"], stats["pending"]), (0, 1))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Timepoints WHERE lifecycle_effect='deactivate'").fetchone(), (2,))


if __name__ == "__main__":
    unittest.main()
