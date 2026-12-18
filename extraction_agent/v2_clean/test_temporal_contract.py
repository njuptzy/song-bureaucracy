"""Regression tests for the 25-class materializer and evidence-safe Stage 4 adjudication."""

import json
import unittest
from pathlib import Path
from unittest.mock import Mock

from extraction_agent.v2_clean import atomic_deriver, contract, pipeline_v2


def materialize(text, entities, ops, *, static=None):
    entry = {"entry_id": 1, "title": entities[0][0], "page": "73", "full_text": text}
    bundle = {"entry": entry, "compiled": {
        "entities": [{"title": title, "type": kind} for title, kind in entities],
        "static_attestations": static or {},
        "events": [{"raw_time": "元丰五年", "summary": text, "quote": text, "atomic_ops": ops}],
    }}
    conn, _ = pipeline_v2.materialize_v2_db(
        Path(":memory:"), [bundle], {entry["title"]: [entry]},
        blocked_pairs=[], conflicts=[], extra_aliases=[],
    )
    return conn, {1: entry}


class TestTemporalContract(unittest.TestCase):
    def test_new_child_office_grade_and_distinct_duties(self):
        text = "元丰五年甲院分设乙院以隶本院，淑仪初从一品，后改为正二品。乙院掌内供，又掌奏报。"
        entities = [("甲院", "机构"), ("乙院", "机构"), ("淑仪", "官职")]
        with_ops = [
            {"op": "Split", "domain": "entity", "source": "甲院", "targets": ["乙院"], "source_survives": True},
            {"op": "Attach", "parent": "甲院", "child": "乙院", "quote": "甲院分设乙院以隶本院"},
            {"op": "Retype", "target": "淑仪", "grade_before": "从一品", "grade_after": "正二品"},
            {"op": "Assign", "edge_kind": "E_D", "holder": "乙院", "duty": "内供"},
            {"op": "Assign", "edge_kind": "E_D", "holder": "乙院", "duty": "奏报"},
        ]
        conn, _ = materialize(text, entities, with_ops)
        self.addCleanup(conn.close)
        actual = conn.execute("SELECT op, subtype_code, payload_json FROM AtomicOperations ORDER BY subtype_code").fetchall()
        self.assertEqual([(r[0], r[1]) for r in actual], [("Add", 1), ("Attach", 10), ("Assign", 14), ("Assign", 14), ("UpdateAttr", 25)])
        self.assertEqual(json.loads(actual[-1][-1])["attr_key"], "grade/type")
        self.assertEqual(conn.execute("""
            SELECT e.title, t.lifecycle_effect, t.grade FROM Timepoints t
            JOIN Entities e ON e.id=t.entity_id WHERE t.event_id IS NOT NULL ORDER BY e.title
        """).fetchall(), [("乙院", "activate", None), ("淑仪", "preserve", "正二品"), ("甲院", "preserve", None)])
        self.assertEqual(conn.execute(
            "SELECT quotation FROM Citations WHERE target_table='Relationships'"
        ).fetchall(), [("甲院分设乙院以隶本院",)])
        self.assertFalse(any(contract.hard_errors(conn).values()))

    def test_missing_duty_endpoints_cannot_retire_institutions(self):
        partial = {"op": "Merge", "sources": ["甲院"], "target": "乙院", "is_partial": True}
        pending = []
        result = atomic_deriver.derive_event_atomic_subtypes([partial], {"甲院": "机构", "乙院": "机构"}, unresolved=pending)
        self.assertEqual(result, [])
        self.assertEqual(pending[0][0], partial)

    def test_judge_name_change_keeps_independently_grounded_removal(self):
        text = "元丰五年，甲司改名乙司，另罢丙司。"
        entities = [(title, "机构") for title in ("甲司", "乙司", "丙司")]
        conn, entries = materialize(text, entities, [
            {"op": "Convert", "source": "甲司", "target": "乙司", "quote": "甲司改名乙司"},
            {"op": "Remove", "target": "丙司", "quote": "另罢丙司"},
        ])
        self.addCleanup(conn.close)
        runner = Mock()

        def verdict(messages, *, tag):
            payload = json.loads(messages[-1]["content"])
            self.assertEqual(
                {it["op"]: it["deactivated_entities"] for it in payload["items"]},
                {"Transform": ["甲司"], "Remove": ["丙司"]},
            )
            transform = next(it for it in payload["items"] if it["op"] == "Transform")
            self.assertEqual(transform["evidence"], [{"source_entry_key": "1:甲司", "quotation": "甲司改名乙司"}])
            return {"verdicts": [{
                "item_id": transform["item_id"], "action": "REVISE", "reason": "原文明确改名",
                "evidence": transform["evidence"],
                "revised": {"op": "UpdateAttr", "attr_key": "name"},
            }]}

        runner.call_json.side_effect = verdict
        outcome = pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual(outcome["revised"], 1)
        self.assertEqual(dict(conn.execute("""
            SELECT e.title, t.lifecycle_effect FROM Timepoints t JOIN Entities e ON e.id=t.entity_id
        """)), {"甲司": "preserve", "乙司": "preserve", "丙司": "deactivate"})
        self.assertEqual(conn.execute("SELECT DISTINCT op, subtype_code FROM AtomicOperations ORDER BY subtype_code").fetchall(),
                         [("Remove", 2), ("UpdateAttr", 22)])
        self.assertFalse(any(contract.hard_errors(conn).values()))

    def test_rejected_multi_target_operation_retains_evidence_in_conflicts(self):
        text = "元丰五年，甲院之旧址分属乙院和丙院。"
        entities = [(title, "机构") for title in ("甲院", "乙院", "丙院")]
        conn, entries = materialize(text, entities, [{
            "op": "Transform", "sources": ["甲院"], "targets": ["乙院", "丙院"],
        }])
        self.addCleanup(conn.close)
        (ao_id,) = conn.execute("SELECT id FROM AtomicOperations").fetchone()
        runner = Mock()
        runner.call_json.return_value = {"verdicts": [{
            "item_id": f"AO:{ao_id}", "action": "REJECT", "reason": "原文只说旧址",
            "evidence": [{"source_entry_key": "1:甲院", "quotation": text}],
        }]}
        result = pipeline_v2.run_stage4_judge(conn, entries, runner, blocked_pairs=[])
        self.assertEqual(result["rejected"], 1)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 0)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0], 0)
        conflicts = [json.loads(row[0]) for row in conn.execute("SELECT sources_json FROM DataConflicts")]
        cited = [doc for doc in conflicts if any(c.get("quotation") == text for c in doc.get("citations", []))]
        self.assertEqual(len(cited), 4)  # the event, its operation, and both related assertions
        self.assertFalse(any(contract.hard_errors(conn).values()))


if __name__ == "__main__":
    unittest.main()
