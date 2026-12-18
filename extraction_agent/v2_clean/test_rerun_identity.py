import json
import unittest
from unittest.mock import Mock

from extraction_agent.v2_clean.identity_review import resolve_identities
from extraction_agent.v2_clean import citation_spans


class IdentityReviewTest(unittest.TestCase):
    def test_review_is_bound_to_occurrences_and_current_entry_evidence(self):
        refs = []
        for i, target in enumerate(("甲典", "乙典"), 1):
            entry = {"entry_id":i,"title":target,"page":str(i),"full_text":target+"掌藏。"}
            refs.append({"entry":entry, "compiled":{"entities":[
                {"title":"典","type":"机构","quote":entry["full_text"]}]}})
        def decide(messages, **kwargs):
            entry = json.loads(messages[-1]["content"])["entry"]
            evidence = entry["full_text"] if entry["entry_id"] == 1 else refs[0]["entry"]["full_text"]
            return {"decisions":[{"id":0,"target":entry["title"],"quote":evidence}]}
        runner = Mock()
        runner.call_json.side_effect = decide
        plan = {"homonym_splits":[{"original_title":"典","splits":[{"new_title":"甲典"},{"new_title":"乙典"}]}]}
        result, _, stats, _ = resolve_identities(refs,plan,{},{},runner)
        self.assertEqual([v["compiled"]["entities"][0]["title"] for v in result], ["甲典","典"])
        self.assertEqual(stats, {"resolved":1,"unresolved":1})
        self.assertTrue(result[1]["identity_decisions"][0]["requires_resolution"])
        self.assertEqual(refs[0]["compiled"]["entities"][0]["title"], "典")

    def test_repeated_source_quote_retains_both_locations(self):
        text = "复旧名。\n[沿革] 复旧名。"
        actual = citation_spans.spans(text, "复旧名。")
        self.assertEqual([a["field"] for a in actual], ["正文", "沿革"])
        self.assertTrue(all(text[a["start"]:a["end"]]=="复旧名。" for a in actual))
