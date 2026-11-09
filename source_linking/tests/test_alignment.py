import unittest

from source_linking.alignment import align_quote, normalize


class AlignmentTests(unittest.TestCase):
    def test_normalize_and_offsets(self):
        text, offsets = normalize("😀樞密院，Ａ①軍")
        self.assertEqual(text, "枢密院A1军")
        self.assertEqual(offsets, [1, 2, 3, 5, 6, 7])

    def test_household_variant_preserves_original_offsets(self):
        raw = "戸部，掌天下戸口、稅賦之籍。"
        text, offsets = normalize(raw)
        self.assertEqual(text, "户部掌天下户口税赋之籍")
        self.assertEqual(raw[offsets[0]:offsets[1] + 1], "戸部")
        self.assertEqual(raw[offsets[5]], "戸")

    def test_compatibility_expansion(self):
        text, offsets = normalize("ﬃe\u0301")
        self.assertEqual(text, "ffié")
        self.assertEqual(offsets, [0, 0, 0, 1])
        match = align_quote("é", "e\u0301")
        self.assertEqual(match["spans"], [{"start": 0, "end": 2}])

    def test_exact_original_offsets(self):
        passage = "前言😀樞密院，掌軍國機務。後文"
        result = align_quote("枢密院掌军国机务", passage)
        self.assertEqual(result["method"], "exact")
        self.assertEqual(result["coverage"], 1)
        self.assertEqual(passage[result["spans"][0]["start"]:result["spans"][0]["end"]],
                         "樞密院，掌軍國機務")

    def test_substitution(self):
        result = align_quote("掌军国机务兵防边备", "前文掌军国几务兵防边备后文")
        self.assertEqual(result["method"], "semiglobal")
        self.assertEqual(result["edits"]["substitutions"], 1)
        self.assertAlmostEqual(result["coverage"], 8 / 9)

    def test_missing_character(self):
        result = align_quote("掌军国机务兵防边备", "掌军国机务兵边备")
        self.assertEqual(result["edits"]["deletions"], 1)
        self.assertAlmostEqual(result["coverage"], 8 / 9)

    def test_extra_character(self):
        result = align_quote("掌军国机务兵防边备", "掌军国机务及兵防边备")
        self.assertEqual(result["edits"]["insertions"], 1)

    def test_repetition_ambiguity(self):
        result = align_quote("掌军国", "掌军国，掌军国")
        self.assertIn("repeated_phrase_requires_review", result["warnings"])
        self.assertIn("short_query_requires_review", result["warnings"])

    def test_fragment_chain_offsets_and_gaps(self):
        quote = "掌軍國機務……以佐邦治"
        passage = "前。掌军国机务，出纳密命等事，以佐邦治。后"
        result = align_quote(quote, passage)
        self.assertEqual(result["method"], "fragment_chain")
        self.assertEqual(result["coverage"], 1)
        self.assertEqual(sum(result["edits"].values()), 0)
        self.assertEqual([passage[s["start"]:s["end"]] for s in result["spans"]],
                         ["掌军国机务", "以佐邦治"])
        self.assertEqual([quote[s["start"]:s["end"]] for s in result["query_spans"]],
                         ["掌軍國機務", "以佐邦治"])

    def test_fragment_order_matters(self):
        result = align_quote("掌军国机务……以佐邦治", "以佐邦治，掌军国机务")
        self.assertLess(result["score"], .5)

    def test_fragment_chain_global_choice(self):
        passage = "掌军国几务，以佐邦治。掌军国机务"
        result = align_quote("掌军国机务……以佐邦治", passage)
        self.assertAlmostEqual(result["coverage"], 8 / 9)
        self.assertEqual(result["edits"]["substitutions"], 1)
        self.assertEqual([passage[s["start"]:s["end"]] for s in result["spans"]],
                         ["掌军国几务", "以佐邦治"])

    def test_no_similarity(self):
        result = align_quote("掌军国机务兵防边备", "春花秋月江山风雨星辰")
        self.assertEqual(result["score"], 0)
        self.assertEqual(result["spans"], [])

    def test_empty_and_limits(self):
        self.assertIn("empty_query", align_quote("……", "文字")["warnings"])
        self.assertIn("empty_passage", align_quote("文字", "")["warnings"])
        self.assertIn("length_limit_exceeded", align_quote("字" * 401, "字")["warnings"])
        self.assertIn("length_limit_exceeded", align_quote("字", "字" * 1501)["warnings"])


if __name__ == "__main__":
    unittest.main()
