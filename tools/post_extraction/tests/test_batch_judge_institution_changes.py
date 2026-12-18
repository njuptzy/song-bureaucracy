"""batch_judge_institution_changes 纯逻辑单测（不调用模型）。"""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import batch_judge_institution_changes as B  # noqa: E402
import rejudge_event_types as R  # noqa: E402


class BatchJudgeUnitTest(unittest.TestCase):
    def setUp(self):
        self.dict_index = {
            "太府寺": [("364", "官署名。", json.dumps({"职源": "南宋建炎三年四月十三日罢，并于户部金部司。"}, ensure_ascii=False))],
        }

    def test_canonicalize_type_maps_aliases_and_rejects_unknown_to_pending(self):
        self.assertEqual(B.canonicalize_type("改称"), "改名")
        self.assertEqual(B.canonicalize_type("改为兼领"), "改为兼领")
        self.assertEqual(B.canonicalize_type("官职改称"), "官职改称")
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

    def test_no_quote_or_wrong_page_is_pending(self):
        for quotes in ([], [{"entry": "太府寺", "page": "999", "text": "官署名。"}]):
            actions, verified = B.normalize_actions({"actions": [
                {"type": "罢废", "quotes": quotes},
            ]}, self.dict_index)
            self.assertIn("引文", actions[0]["uncertain"])
            self.assertEqual(verified, [])

    def test_default_output_is_offline_and_supports_a_new_directory(self):
        self.assertTrue(B.DEFAULT_OUTPUT.is_relative_to(B.REPO_ROOT / "output"))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / B.DEFAULT_OUTPUT.relative_to(B.REPO_ROOT)
            B.atomic_write_json(path, {"timepoints": {}, "relations": []})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["relations"], [])

    def test_resume_rejudges_changed_input_and_then_reuses_fingerprint(self):
        item = {
            "id": 1, "title": "太府寺", "time": "建炎三年", "kind": "abolish",
            "summary": "罢太府寺", "lifecycle_effect": "deactivate", "citations": [],
        }
        result = {"actions": [{
            "type": "罢废", "reason": "原文记罢", "participants": ["太府寺"],
            "quotes": [{"entry": "太府寺", "page": "364", "text": "建炎三年四月十三日罢"}],
        }]}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "batch.json"
            path.write_text(json.dumps({"timepoints": {"1": {
                "time": "建炎二年", "summary": "旧摘要", "kind": "merge", "actions": [{"type": "合并"}],
            }}, "relations": []}), encoding="utf-8")
            args = ["--scope", "timepoints", "--output", str(path), "--workers", "1"]
            with patch.object(B, "load_candidates", return_value=([], [item])), \
                 patch.object(B, "load_dictionary_index", return_value=self.dict_index), \
                 patch.object(R, "read_env_key", return_value="mock"), \
                 patch.object(R, "call_model", return_value=json.dumps(result)) as mocked:
                self.assertEqual(B.main(args), 0)
                self.assertEqual(B.main(args), 0)
                self.assertEqual(mocked.call_count, 1)
                self.assertEqual(B.main([*args, "--model", "another-model"]), 0)
                self.assertEqual(mocked.call_count, 2)
            stored = json.loads(path.read_text(encoding="utf-8"))["timepoints"]["1"]
            self.assertEqual(stored["time"], "建炎三年")
            self.assertEqual(stored["actions"][0]["type"], "罢废")
            self.assertTrue(stored["requestFingerprint"])


if __name__ == "__main__":
    unittest.main()
