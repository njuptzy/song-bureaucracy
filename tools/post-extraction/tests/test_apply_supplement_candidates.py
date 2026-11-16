"""补抽写库的规则测试：只测纯函数，不读写任何数据库。"""
import sys
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))
import apply_supplement_candidates as a  # noqa: E402


def item(kind, content, raw_time=None, action="missing", quote="原文。", subject="某官"):
    return {"kind": kind, "subject": subject, "raw_time": raw_time, "action": action, "content": content,
            "evidence": [{"source_entry_id": 1, "field": "text", "quotation": quote}]}


class CleanRules(unittest.TestCase):
    def test_timepoint_rules(self):
        self.assertEqual(a.clean_item(item("timepoint", {"event": "始置"}, raw_time="景德二年"))[0], "write")
        self.assertEqual(a.clean_item(item("timepoint", {"event": "始置"}))[0], "drop")
        self.assertEqual(a.clean_item(item("timepoint", {"event": "沿置"}, raw_time="南宋"))[0], "drop")
        self.assertEqual(a.clean_item(item("timepoint", {"event": "次于直宝文阁"}, raw_time="宋"))[0], "drop")
        self.assertEqual(a.clean_item(item("timepoint", {"event": "改名"}, raw_time="元丰", action="structure_only"))[0], "drop")

    def test_attribute_rules(self):
        self.assertEqual(a.clean_item(item("attribute", {"attribute": "grade", "value": "从三品"}))[0], "write")
        self.assertEqual(a.clean_item(item("attribute", {"attribute": "grade", "value": "位比皇后"}))[0], "review")
        self.assertEqual(a.clean_item(item("attribute", {"attribute": "nature", "value": "贴职"}))[0], "review")
        consort = item("attribute", {"attribute": "system", "value": "女官"}, quote="内命妇，特置封号。", subject="宸妃")
        self.assertEqual(a.clean_item(consort)[0], "write")
        self.assertEqual(consort["content"]["value"], "内命妇", "妃嫔改记内命妇")
        self.assertEqual(a.clean_item(item("attribute", {"attribute": "system", "value": "女官"}, quote="宫人女官名。", subject="司宝"))[0], "write")
        self.assertEqual(a.clean_item(item("attribute", {"attribute": "nature", "value": "职名"}, quote="后宫内职名"))[0], "review")

    def test_conflicts_and_transfers_are_not_written(self):
        self.assertEqual(a.clean_item(item("alias", {"alias": "甲"}, action="conflict"))[0], "review")
        self.assertEqual(a.clean_item(item("appointment", {"form_text": "以节级依次迁补"}))[0], "drop")
        self.assertEqual(a.clean_item(item("appointment", {"form_text": "以内侍充"}))[0], "write")
        self.assertEqual(a.clean_item(item("staffing", {"official": ["甲", "乙"]}))[0], "review")


class Helpers(unittest.TestCase):
    def test_headword_type_from_first_sentence(self):
        self.assertEqual(a.headword_type("财政官署名"), "机构")
        self.assertEqual(a.headword_type("大宗正司办事机构之一"), "机构")
        self.assertEqual(a.headword_type("选人阶官名"), "官职")
        self.assertIsNone(a.headword_type("即二起居"))

    def test_new_timepoint_event_names_the_content(self):
        self.assertEqual(a.event_text(item("attribute", {"attribute": "grade", "value": "正八品"})), "品级：正八品")
        self.assertEqual(a.event_text(item("timepoint", {"event": "改名"})), "改名")

    def test_time_key_ignores_dynasty_reign_and_notes(self):
        self.assertEqual(a.time_key("北宋元丰新制"), a.time_key("元丰新制"))
        self.assertEqual(a.time_key("宋前期（尚书省）"), a.time_key("北宋前期"))
        self.assertNotEqual(a.time_key("元丰新制"), a.time_key("北宋元丰改制后"))
        # 笼统时期保留朝代，北宋初与南宋初不能当成同一时间
        self.assertNotEqual(a.time_key("北宋初"), a.time_key("南宋初"))
        self.assertEqual(a.time_key("北宋神宗元丰三年"), a.time_key("元丰三年"))

    def test_relative_time_is_not_a_time(self):
        self.assertTrue(a.is_relative_time("初"))
        self.assertFalse(a.is_relative_time("宋初"))
        self.assertEqual(a.clean_item(item("timepoint", {"event": "置"}, raw_time="既而"))[0], "drop")

    def test_quota_needs_staffing_context(self):
        cases = [(2, "各二人", True), (2, "两员", True), (12, "十二人", True), (2, "十二人", False),
                 (100, "一百人", True), (1, "军一级长官", False), (24, "二十四司之一", False),
                 (4, "定员四", True), (3, "各一人", False), (70000, "兵七万人", True), (12000, "一万二千人", True)]
        for quota, text, expected in cases:
            self.assertEqual(a.quota_in_evidence(quota, text), expected, (quota, text))


if __name__ == "__main__":
    unittest.main()
