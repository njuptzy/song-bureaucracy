import unittest
from unittest.mock import Mock

from extraction_agent.v2_clean import pipeline_v2 as pipe


class Stage1HandoffTests(unittest.TestCase):
    def test_event_can_own_evidence_but_not_lend_it_to_unrelated_actions(self):
        a, b = "元丰五年改隶。", "原名另有记载。"
        issues = []
        _, ledger = pipe._prepare_stage1_items({"items": [{"quote": a}, {"quote": b}]}, a + b, issues)
        raw = {"events": [{"quote": a, "source_item_ids": ["E1", "E2"], "atomic_ops": [
            {"op": "Attach", "use_event_quote": True}]}]}
        result = pipe._validate_compiled_evidence(raw, a+b, ledger, issues)
        event, = result["events"]
        self.assertEqual(event["source_item_ids"], ["E1"])
        self.assertNotIn("source_item_ids", event["atomic_ops"][0])
        self.assertEqual(ledger["E1"]["records"], ["events[0]"])
        self.assertEqual(ledger["E2"]["status"], "pending")
        self.assertEqual({i["reason"] for i in issues},
                         {"source_item_quote_not_attached", "compiler_did_not_account_for_evidence"})

    def test_discarded_event_cannot_claim_evidence(self):
        q = "某年设置甲院。"
        issues = []
        _, ledger = pipe._prepare_stage1_items({"items": [{"quote": q}]}, q, issues)
        pipe._validate_compiled_evidence({"events": [{"quote": q, "source_item_ids": ["E1"],
            "atomic_ops": [{"op": "Add", "quote": "无此引文。"}]}]}, q, ledger, issues)
        self.assertEqual(ledger["E1"]["status"], "pending")

    def test_review_adds_missing_entity_and_relation_without_replacing_existing_facts(self):
        q = "甲院下设乙职一人。"
        entry = {"title": "甲院", "entry_id": 5, "page": "1", "full_text": q}
        inst = {"local_id": "L1", "title": "甲院", "type": "机构", "quote": q}
        office = {"local_id": "L2", "title": "乙职", "type": "官职", "quote": q}
        fact = {"subject": "L1", "object": "L2", "relation_type": "编制隶属", "quote": q}
        runner = Mock()
        runner.call_json.side_effect = [
            {"entities": [inst], "non_entity_mentions": []},
            {"static_attestations": {"entities_attest": [{"entity": "L1", "quote": q}]}, "events": []},
            {"changes": [{"group": group, "index": None, "row": row, "quote": q, "reason": "原文明确编制"}
                         for group, row in (("entities", office), ("relations_attest", fact))], "pending": []},
        ]
        result = pipe._extract_one(entry, {}, pipe.CleanPipelineConfig(), runner)
        self.assertEqual(result["evidence_audit"]["review"]["status"], "applied")
        static = result["compiled"]["static_attestations"]
        self.assertEqual(static["entities_attest"][0]["entity"], "甲院")
        rel, = static["relations_attest"]
        self.assertEqual(rel["local_refs"], {"subject": "L1", "object": "L2"})
        self.assertEqual((rel["subject"], rel["object"], rel["object_type"]), ("甲院", "乙职", "官职"))
        admitted = pipe.prepare_entity_admission([result], {})
        self.assertEqual(len(admitted.bundles[0]["compiled"]["static_attestations"]["relations_attest"]), 1)

    def test_complex_review_preserves_credited_event_when_new_evidence_is_false(self):
        q = "甲院于元丰五年始置。"
        entry = {"entry_id": 7, "title": "甲院", "page": "1", "full_text": q}
        event = {"quote": q, "source_item_ids": ["E1"], "atomic_ops": [
            {"op": "Add", "target": "L1", "use_event_quote": True}]}
        runner = Mock()
        runner.call_json.side_effect = [
            {"entities": [{"local_id": "L1", "title": "甲院", "type": "机构", "quote": q}],
             "non_entity_mentions": []},
            {"items": [{"quote": q}]},
            {"static_attestations": {}, "events": [event]},
            {"changes": [{"group": "events", "index": 0, "row": {**event, "source_item_ids": ["E9"]},
                          "quote": q, "reason": "错误的证据编号"}], "pending": []},
        ]
        result = pipe._extract_one(entry, {}, pipe.CleanPipelineConfig(adaptive_min_chars=1), runner)
        self.assertEqual(runner.call_json.call_count, 4)
        self.assertEqual(result["evidence_audit"]["review"]["status"], "pending")
        self.assertEqual(result["evidence_audit"]["items"]["E1"]["status"], "preserved")
        self.assertEqual(result["compiled"]["events"][0]["source_item_ids"], ["E1"])

    def test_empty_entry_costs_no_calls(self):
        runner = Mock()
        entry = {"entry_id": 8, "title": "甲", "page": "1", "full_text": ""}
        self.assertEqual(pipe._extract_one(entry, {}, pipe.CleanPipelineConfig(), runner)["route"], "empty_skip")
        runner.call_json.assert_not_called()
