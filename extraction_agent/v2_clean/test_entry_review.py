from copy import deepcopy
import unittest

from extraction_agent.v2_clean.entry_review import apply_review


class EntryReviewTests(unittest.TestCase):
    text = "甲院设乙官。丙院亦设乙官。"

    def setUp(self):
        self.entity = {"local_id": "L1", "title": "甲院", "type": "机构", "quote": "甲院设乙官。"}
        self.office = {"local_id": "L2", "title": "乙官", "type": "官职", "quote": "甲院设乙官。"}
        self.link = {"subject": "L1", "object": "L2", "relation_type": "编制隶属", "quote": "甲院设乙官。"}
        self.raw = {"entities": [self.entity, self.office], "static_attestations": {"relations_attest": [self.link]}}
        self.initial = deepcopy(self.raw)

    def change(self, group, index, row):
        return dict(group=group, index=index, row=row, reason="核对本条原句", quote=self.text)

    def review(self, *changes):
        result = apply_review(self.raw, {"changes": list(changes), "pending": []}, self.text,
                              lambda q, text: q if q and q in text else None)
        self.assertEqual(self.raw, self.initial)
        return result

    def test_addition_can_reference_later_declaration_and_keep_original_evidence(self):
        update = dict(self.link, subject="L3", quote="丙院亦设乙官。")
        other = dict(self.entity, local_id="L3", title="丙院", quote="丙院亦设乙官。")
        result, audit = self.review(self.change("relations_attest", None, update), self.change("entities", None, other))
        self.assertEqual(audit["status"], "applied")
        self.assertEqual(result["static_attestations"]["relations_attest"], [self.link, update])
        result, audit = self.review(self.change("entities", 0, None), self.change("relations_attest", 0, None))
        self.assertEqual(result["entities"], [self.office])
        self.assertEqual([c["original"] for c in audit["changes"]], [self.entity, self.link])

    def test_invalid_batch_preserves_entire_draft(self):
        first = self.change("entities", 1, dict(self.office, quote=self.text))
        for change in [
            self.change("entities", 0, None), self.change("entities", 1, None),
            self.change("entities", None, dict(self.entity, local_id="oops")),
            self.change("entities", None, dict(self.entity, title="丙院")),
            self.change("entities", 0, dict(self.entity, local_id="L3")),
            self.change("relations_attest", 0, dict(self.link, subject="L3")),
            self.change("relations_attest", 0, dict(self.link, quote="无出处")),
            self.change("relations_attest", False, None), dict(first, index=0, quote="无出处"),
        ]:
            with self.subTest(change=change):
                result, audit = self.review(first, change)
                self.assertEqual(result, self.initial)
                self.assertEqual(audit["status"], "pending")
                self.assertTrue(audit["pending"])

    def test_edit_cannot_retire_an_entity_still_used_in_an_event(self):
        event = {"quote": self.text, "atomic_ops": [{"op": "Add", "target": "L1", "use_event_quote": True}]}
        self.raw["events"] = [event]
        self.initial = deepcopy(self.raw)
        result, audit = self.review(self.change("relations_attest", 0, None), self.change("entities", 0, None))
        self.assertEqual(audit["status"], "pending")
        self.assertEqual(result, self.initial)
