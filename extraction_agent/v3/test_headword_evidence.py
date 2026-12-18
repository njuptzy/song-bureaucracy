from copy import deepcopy
import unittest

from extraction_agent.v3.headword_evidence import build_headword_options


def bundle(eid, quote, *, head="甲院", kind="机构", era="song"):
    row = {"title": "甲院", "type": kind, "quote": quote, "era_scope": era}
    return {"entry": {"entry_id": eid, "title": head, "full_text": quote},
            "compiled": {"entities": [row]}}


class HeadwordEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.left = bundle(1, "甲院旧隶丙司。")
        self.right = bundle(2, "甲院后来改隶乙司。")
        self.other = bundle(3, "乙司下辖甲院。", head="乙司")

    def test_two_sources_remain_distinct_and_never_propagate_to_other_entries(self):
        rows = [self.left, self.other, self.right]
        before = deepcopy(rows)
        options = build_headword_options(rows, {}, [])
        self.assertEqual(rows, before)
        self.assertEqual(len(options), 2)
        for own, other in ((self.left, self.right), (self.right, self.left)):
            i, j = own["entry"]["entry_id"], other["entry"]["entry_id"]
            candidate, = options[i, ("entities", 0, "title")]
            self.assertEqual(candidate, {
                "title": "甲院", "type": "机构", "basis": "headword",
                "entry_id": j, "quotation": other["entry"]["full_text"],
                "paired_source": {"entry_id": i, "quotation": own["entry"]["full_text"]},
            })

    def test_no_fallback_for_duplicate_or_incompatible_accounts(self):
        for second in (bundle(2, "甲院旧隶丙司。"), bundle(2, "甲院旧隶丙司。后改隶。"),
                       bundle(2, "令甲院一人。", kind="官职"), bundle(2, "唐代置甲院。", era="pre_song"),
                       bundle(2, "甲院。"), bundle(1, "甲院另隶乙司。")):
            self.assertFalse(build_headword_options([self.left, second], {}, []))
        rows = [self.left, self.right]
        self.assertFalse(build_headword_options(rows + [bundle(3, "甲院并入乙院。")], {}, []))
        self.assertFalse(build_headword_options(rows + [bundle(3, "置甲院一人。", head="乙司", kind="官职")], {}, []))
        self.right["entry"]["full_text"] = "别条原文。"
        self.assertFalse(build_headword_options(rows, {}, []))

    def test_existing_proposals_and_blocks_prevent_fallback(self):
        rows = [self.left, self.right]
        for plan in ({"homonym_splits": [{"original_title": "甲院"}]},
                     {"synonym_merges": [{"from_title": "甲院", "to_title": "乙院"}]},
                     {"pass2b_synonym_merges": [{"from_title": "乙院", "to_title": "甲院"}]}):
            self.assertFalse(build_headword_options(rows, plan, []))
        self.assertFalse(build_headword_options(rows, {}, [("甲院", "甲院")]))
