"""机构变化决策树与引文核对：只用标准答案集和临时 SQLite，无模型调用。"""

import json
import sqlite3
import sys
import unittest
from pathlib import Path

LEGACY_DIR = Path(__file__).resolve().parents[1] / "legacy_change_facts"
if str(LEGACY_DIR) not in sys.path:
    sys.path.insert(0, str(LEGACY_DIR))

import change_facts as C  # noqa: E402

GOLD = LEGACY_DIR / "change_facts_gold.json"


def body(name, **kw):
    d = {"name": name, "role": "本体", "existed_before": True, "active_before": True, "exists_after": True}
    d.update(kw)
    return d


class GoldTest(unittest.TestCase):
    def test_every_gold_event_reproduces_expected_categories(self):
        events = json.loads(GOLD.read_text(encoding="utf-8"))["events"]
        self.assertGreaterEqual(len(events), 61)
        self.assertEqual(C.check_gold(events), [])

    def test_gold_ids_unique(self):
        ids = [e["id"] for e in json.loads(GOLD.read_text(encoding="utf-8"))["events"]]
        self.assertEqual(len(ids), len(set(ids)))


class RuleTest(unittest.TestCase):
    def decide(self, participants, **kw):
        return sorted(C.decide({"id": "t", "nature": "变化", "participants": participants, **kw}))

    def test_non_change_skips_records_for_superiors(self):
        got = C.decide({"id": "t", "nature": "见存",
                        "participants": [body("甲"), {"name": "乙", "role": "新上级"}]})
        self.assertEqual(got, [("甲", "不是变化·见存")])

    def test_unknown_nature_rejected(self):
        with self.assertRaises(ValueError):
            C.decide({"id": "t", "nature": "改革", "participants": []})

    def test_reported_setup_with_unknown_history_is_retained(self):
        self.assertEqual(
            self.decide([body("甲", existed_before=None, active_before=None, setup_reported=True)]),
            [("甲", "待核·设置类型")],
        )

    def test_non_change_cannot_discard_reported_merge(self):
        event = {"nature": "无变化", "participants": [
            body("东作坊", role="送出方", exists_after=None),
            body("西作坊", role="送出方", exists_after=None),
        ]}
        with self.assertRaisesRegex(ValueError, "填写了变化事实"):
            C.decide(event)
        event["nature"] = "变化"
        self.assertEqual(C.decide(event), [
            ("东作坊", "待核·合并或改隶"), ("西作坊", "待核·合并或改隶"),
        ])

    def test_j1_merge_into_existing_vs_new(self):
        into = self.decide([body("甲", role="送出方", exists_after=False), body("乙", role="接收方")])
        self.assertEqual(into, [("乙", "合并·并入既有·接收"), ("甲", "合并·并入既有·送出")])
        new = self.decide([body("甲", role="送出方", exists_after=False),
                           body("丙", role="新生方", existed_before=False, active_before=False)])
        self.assertIn(("丙", "合并·合成新机构·新生"), new)

    def test_sender_that_survives_as_subordinate_is_only_reaffiliated(self):
        got = self.decide([body("甲", role="送出方", superior_change={"from": ["丁"], "to": ["乙"]}),
                           body("乙", role="接收方")])
        self.assertIn(("甲", "隶属·改隶"), got)
        self.assertNotIn(("甲", "合并·部分并入·送出"), got)

    def test_j2_abolished_body_does_not_also_record_duty_out(self):
        got = self.decide([body("甲", exists_after=False, duty={"out_to": ["乙"]}),
                           body("乙", role="接手方", duty={"in_from": ["甲"]})], abolish_target="机构")
        self.assertEqual(got, [("乙", "职事·转入"), ("甲", "罢废")])

    def test_j3_abolishing_officer_keeps_institution(self):
        got = self.decide([body("甲", exists_after=True, staffing=[{"kind": "改为兼领"}]),
                           {"name": "乙", "role": "兼领方"}], abolish_target="官")
        self.assertEqual(got, [("甲", "编制·改为兼领")])

    def test_j5_initial_state_not_recorded(self):
        got = self.decide([body("甲", existed_before=False, active_before=False,
                                superior_change={"from": None, "to": ["乙"]}, name_change=["a", "b"])])
        self.assertEqual(got, [("甲", "始置")])

    def test_superior_change_variants(self):
        self.assertEqual(self.decide([body("甲", superior_change={"from": ["乙"], "to": []})]), [("甲", "隶属·独立")])
        self.assertEqual(self.decide([body("甲", superior_change={"from": [], "to": ["乙"]})]), [("甲", "隶属·降为下属")])
        self.assertEqual(self.decide([body("甲", superior_change={"from": None, "to": ["乙", "丙"]})]),
                         [("甲", "隶属·多头统属")])

    def test_split_subtypes(self):
        newborn = {"name": "乙", "role": "新生方", "existed_before": False, "active_before": False,
                   "superior_change": {"from": None, "to": ["甲"]}}
        self.assertIn(("甲", "分拆·分设下属·母体"), self.decide([body("甲", role="母体"), newborn]))
        independent = dict(newborn, superior_change=None, superiors_after=[])
        self.assertIn(("甲", "分拆·分出独立·母体"), self.decide([body("甲", role="母体"), independent]))
        unknown = dict(independent, superiors_after=None)
        self.assertIn(("甲", "分拆·待核·母体"), self.decide([body("甲", role="母体"), unknown]))
        branch = dict(independent, superiors_after=["甲"])
        self.assertIn(("甲", "分拆·分设下属·母体"), self.decide([body("甲", role="母体"), branch]))
        self.assertIn(("甲", "分拆·一分为几·母体"),
                      self.decide([body("甲", role="母体", exists_after=False), independent]))
        self.assertIn(("甲", "分拆·待核·母体"), self.decide([body("甲", role="母体", exists_after=None), independent]))

    def test_null_fields_from_model_are_tolerated(self):
        got = self.decide([body("甲", staffing=None, duty=None, superior_change=None, name_change=["甲", "乙"])])
        self.assertEqual(got, [("甲", "改名")])

    def test_newborn_without_source_is_plain_establishment(self):
        got = self.decide([body("甲", role="新生方", existed_before=False, active_before=False)])
        self.assertEqual(got, [("甲", "始置")])

    def test_split_off_existing_subordinate_is_independence(self):
        flags = []
        got = sorted(C.decide({"id": "t", "nature": "变化", "participants": [
            body("乙", role="母体"), body("甲", role="新生方", name_change=["甲", "丙"])]}, flags))
        self.assertEqual(got, [("甲", "改名"), ("甲", "隶属·独立")])
        self.assertEqual(len(flags), 1)

    def test_rename_with_exists_after_false_is_flagged(self):
        flags = []
        got = C.decide({"id": "t", "nature": "变化",
                        "participants": [body("甲", exists_after=False, name_change=["甲", "乙"])]}, flags)
        self.assertEqual(got, [("甲", "改名")])
        self.assertIn("J9", flags[0])

    def test_consistent_facts_raise_no_flags(self):
        flags = []
        C.decide({"id": "t", "nature": "变化", "participants": [
            body("甲", role="送出方", exists_after=False), body("乙", role="接收方")]}, flags)
        self.assertEqual(flags, [])

    def test_concurrent_holder_becomes_taker_when_body_abolished(self):
        got = self.decide([body("甲", exists_after=False),
                           body("乙", role="兼领方", duty={"in_from": ["甲"]})], abolish_target="机构")
        self.assertEqual(got, [("乙", "职事·转入"), ("甲", "罢废")])

    def test_merge_participants_do_not_record_duty(self):
        got = self.decide([body("甲", role="送出方", exists_after=False, duty={"out_to": ["乙"]}),
                           body("乙", role="接收方", duty={"in_from": ["甲"], "expand": True})])
        self.assertEqual(got, [("乙", "合并·并入既有·接收"), ("甲", "合并·并入既有·送出")])

    def test_unknown_staffing_kind_rejected(self):
        with self.assertRaises(ValueError):
            self.decide([body("甲", staffing=[{"kind": "调整"}])])


class QuoteTest(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT,"
                          " text TEXT, fields TEXT)")
        self.conn.execute("INSERT INTO chapter1t12 VALUES (1,'示例司','',  '1','官司名。',?)",
                          (json.dumps({"职源与沿革": "元丰五年（1082）罢，并于某司。"}, ensure_ascii=False),))

    def tearDown(self):
        self.conn.close()

    def test_quote_matches_ignoring_punctuation(self):
        ev = {"id": "x", "quotes": [{"entry": "示例司", "page": 1, "text": "元丰五年(1082)罢,并于某司"}]}
        self.assertEqual(C.check_quotes([ev], self.conn), [])

    def test_quote_mismatch_and_missing_entry_reported(self):
        evs = [{"id": "x", "quotes": [{"entry": "示例司", "page": 1, "text": "元丰六年罢"}]},
               {"id": "y", "quotes": [{"entry": "无此司", "page": 1, "text": "罢"}]}]
        problems = C.check_quotes(evs, self.conn)
        self.assertEqual(len(problems), 2)


class CanonicalCategoryTest(unittest.TestCase):
    def test_every_gold_label_maps_to_valid_group(self):
        valid_groups = {
            "存废变化", "改名与改置", "分拆", "合并",
            "隶属变化", "职责与职掌变化", "编制变化", "待核", "非变化",
        }
        events = json.loads(GOLD.read_text(encoding="utf-8"))["events"]
        for ev in events:
            for _, label in ev["expected"]:
                group, subtype = C.canonical_category(label)
                self.assertIn(group, valid_groups, f"{ev['id']}: {label} -> {group}")
                if group == "待核":
                    self.assertTrue(label.startswith("待核"), f"意外落入待核: {label}")
                self.assertTrue(subtype)


if __name__ == "__main__":
    unittest.main()
