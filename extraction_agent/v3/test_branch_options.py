from copy import deepcopy
import unittest

from extraction_agent.v3.branch_options import build_options


class BranchOptionsTests(unittest.TestCase):
    def setUp(self):
        self.quote, self.anchor = "熙宁三年，甲院置北库。", "北库隶于甲院，掌钱帛。"
        self.source = {"title": "北库", "type": "机构", "quote": self.quote}
        self.data = {"entities": [self.source]}
        self.bundles = [
            {"entry": {"entry_id": 1, "full_text": self.quote}, "compiled": self.data},
            {"entry": {"entry_id": 2, "full_text": self.anchor}, "compiled": {}},
        ]
        self.rule = {"new_title": "北库（甲院）", "entity_type": "机构", "era_scope": "song",
                     "evidence": [{"entry_id": 2, "quotation": self.anchor}]}
        self.path = (1, ("entities", 0, "title"))

    def options(self, *rules, denied=()):
        plan = {"homonym_splits": [{"original_title": "北库", "splits": list(rules) or [self.rule]}]}
        return build_options(self.bundles, plan, denied)

    def test_choice_keeps_the_branch_source_and_does_not_resolve_the_occurrence(self):
        before = deepcopy(self.bundles)
        options = self.options(self.rule, self.rule)
        self.assertEqual(options[self.path], [{"title": "北库(甲院)", "type": "机构", "entry_id": 2,
                                               "quotation": self.anchor, "era_scope": "song"}])
        self.assertEqual(self.bundles, before)
        for eid, quote in [(1, self.anchor), (3, self.anchor), (2, "非原文"), (2, "")]:
            self.assertFalse(self.options(dict(self.rule, evidence=[{"entry_id": eid, "quotation": quote}])))

    def test_hard_dates_require_explicit_or_unique_cocited_dates(self):
        self.rule.update(year_min=1068, year_max=1077)
        self.assertFalse(self.options())
        row = {"entity": "北库", "raw_time": "熙宁三年", "era_scope": "song", "quote": self.quote}
        self.data["static_attestations"] = {"entities_attest": [row]}
        self.assertIn(self.path, self.options())
        self.assertNotIn("raw_time", self.source)
        self.assertFalse(self.options(dict(self.rule, year_max=1069)))
        self.assertFalse(self.options(dict(self.rule, year_min="bad")))
        row["era_scope"] = "pre_song"
        self.assertFalse(self.options())

    def test_conflicting_claims_and_disallowed_pairs_stay_unavailable(self):
        self.assertFalse(self.options(denied=[("北库(甲院)", "北库")]))
        self.assertFalse(self.options(self.rule, dict(self.rule, era_scope="pre_song")))
        self.assertFalse(self.options(self.rule, dict(self.rule, entity_type="官职")))
        self.data["entities"].append({"title": "北库(甲院)", "type": "官职", "quote": self.quote})
        self.assertFalse(self.options())

    def test_never_identify_both_ends_of_a_hierarchy_or_succession(self):
        self.rule["new_title"] = "甲院"
        self.data["entities"].append({"title": "甲院", "type": "机构", "quote": self.quote})
        self.assertIn(self.path, self.options())
        relation = {"subject": "甲院", "object": "北库", "relation_type": "上下级机构", "quote": self.quote}
        self.data["static_attestations"] = {"relations_attest": [relation]}
        self.assertFalse(self.options())
        del self.data["static_attestations"]
        for op in ({"op": "Rename", "source": "北库", "target": "甲院"},
                   {"op": "Merge", "sources": ["甲院"], "target": "北库"}):
            self.data["events"] = [{"quote": self.quote, "atomic_ops": [op]}]
            self.assertFalse(self.options())

    def test_two_source_names_cannot_give_the_same_target_different_scopes(self):
        for change in ({"entity_type": "官职"}, {"era_scope": "pre_song"}):
            plan = {"homonym_splits": [
                {"original_title": "北库", "splits": [self.rule]},
                {"original_title": "乙司", "splits": [dict(self.rule, **change)]},
            ]}
            self.assertFalse(build_options(self.bundles, plan, []))
