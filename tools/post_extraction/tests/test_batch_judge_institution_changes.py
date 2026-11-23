"""batch_judge_institution_changes 纯逻辑单测（不调用模型）。"""

import json
import sys
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import batch_judge_institution_changes as B  # noqa: E402


class BatchJudgeUnitTest(unittest.TestCase):
    def setUp(self):
        self.dict_index = {
            "太府寺": [("364", "官署名。", json.dumps({"职源": "南宋建炎三年四月十三日罢，并于户部金部司。"}, ensure_ascii=False))],
        }

    def test_canonicalize_type_maps_aliases_and_rejects_unknown_to_pending(self):
        self.assertEqual(B.canonicalize_type("改称"), "改名")
        self.assertEqual(B.canonicalize_type("改为兼领"), "省罢职位")
        self.assertEqual(B.canonicalize_type("整体拆分为另一机构"), "整体拆分为新机构")
        self.assertEqual(B.canonicalize_type("分出独立机构"), "分出独立机构")
        self.assertEqual(B.canonicalize_type("不存在的类别"), "待核")

    def test_parse_json_strips_code_fence(self):
        parsed = B.parse_json_response('```json\n{"actions": [{"type": "改名"}]}\n```')
        self.assertEqual(parsed["actions"][0]["type"], "改名")

    def test_normalize_actions_verifies_quotes_and_flags_mismatch(self):
        good = {
            "actions": [{
                "type": "并入既有机构",
                "participants": ["太府寺", "金部司"],
                "reason": "建炎三年罢并于金部司",
                "uncertain": None,
                "participantDetails": [{"name": "太府寺", "role": "被并方", "continues": False}],
                "quotes": [{"entry": "太府寺", "page": "364", "text": "南宋建炎三年四月十三日罢，并于户部金部司"}],
            }]
        }
        actions, quotes = B.normalize_actions(good, self.dict_index)
        self.assertEqual(actions[0]["type"], "并入既有机构")
        self.assertIsNone(actions[0]["uncertain"])
        self.assertEqual(len(quotes), 1)

        bad_quote = {
            "actions": [{
                "type": "并入既有机构",
                "participants": ["太府寺"],
                "reason": "测试",
                "quotes": [{"entry": "太府寺", "page": "364", "text": "建炎四年改名"}],
            }]
        }
        bad_actions, _ = B.normalize_actions(bad_quote, self.dict_index)
        self.assertIn("引文", bad_actions[0]["uncertain"])


if __name__ == "__main__":
    unittest.main()
