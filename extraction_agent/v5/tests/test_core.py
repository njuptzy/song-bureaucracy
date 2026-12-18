"""Unit tests for V5 core kernel: spans, calendar, and zero-fallback validators."""

from __future__ import annotations

import unittest

from extraction_agent.v5.core.calendar import (
    date_precision_key,
    dates_compatible_for_dedup,
    dates_compatible_for_event,
    normalize_fact_time,
    resolve_anchored_time,
)
from extraction_agent.v5.core.spans import locate_quote, verify_excerpt_coverage
from extraction_agent.v5.core.validator import (
    validate_align_output,
    validate_claim,
    validate_ground_output,
    validate_resolve_output,
)


class CoreSpansCalendarTests(unittest.TestCase):
    def test_locate_quote_and_coverage(self):
        entry = {
            "id": 101,
            "title": "户部勾院",
            "page": 42,
            "text": "宋初置户部勾院，隶户部。",
            "fields": {"沿革": "太平兴国八年五月改隶三司。"},
        }
        label, spans_json = locate_quote(entry, "太平兴国八年五月改隶三司。")
        self.assertIn("42页", label)
        self.assertIn("沿革", label)
        self.assertIn("沿革", spans_json)
        with self.assertRaises(ValueError):
            locate_quote(entry, "不存在的引文")

        cov = verify_excerpt_coverage(
            entry,
            [
                {"id": "x1", "quote": "宋初置户部勾院，隶户部。", "axes": ["存续", "层级"]},
                {"id": "x2", "quote": "太平兴国八年五月改隶三司。", "axes": ["层级"]},
            ],
            [],
        )
        self.assertEqual(cov["coverage"], 1.0)

        with self.assertRaises(ValueError):
            verify_excerpt_coverage(
                entry,
                [{"id": "x1", "quote": "宋初置户部勾院，隶户部。", "axes": ["存续"]}],
                [],
                min_coverage=0.9,
            )

    def test_anchored_relative_time_and_mixed_range(self):
        anchored = resolve_anchored_time("次年五月", "元丰五年三月", anchor_id="x1")
        self.assertIsNotNone(anchored)
        self.assertEqual((anchored.time_type, anchored.year_start, anchored.month, anchored.day), ("exact", 1083, 5, None))
        self.assertIn("x1", anchored.parse_note)

        # Must never borrow month/day from anchor when relative term has year only.
        anchored_year_only = resolve_anchored_time("是岁", "元丰五年三月五日", anchor_id="x1")
        self.assertEqual((anchored_year_only.year_start, anchored_year_only.month, anchored_year_only.day), (1082, None, None))

        # Era inheritance for bare year number ("七年" under 元丰), leading preposition ("于八年"),
        # bare month ("十月" under 淳化四年), and "国朝初".
        era_inherited = resolve_anchored_time("七年闰六月", "元丰五年", anchor_id="x1")
        self.assertEqual((era_inherited.year_start, era_inherited.month, era_inherited.is_leap_month), (1084, 6, 1))
        prep_year = resolve_anchored_time("于八年", "熙宁七年", anchor_id="x3")
        self.assertEqual((prep_year.time_type, prep_year.year_start), ("exact", 1075))
        month_only = resolve_anchored_time("十月", "淳化四年五月二十一日", anchor_id="x2")
        self.assertEqual((month_only.year_start, month_only.month, month_only.day), (993, 10, None))
        guochao = normalize_fact_time("国朝初")
        self.assertEqual((guochao.time_type, guochao.year_start), ("bounded", 960))

        # Mixed bounded + exact range.
        mixed = normalize_fact_time("宋初至太平兴国八年三月七日")
        self.assertEqual(mixed.time_type, "bounded")
        self.assertEqual((mixed.year_start, mixed.year_end, mixed.end_month, mixed.end_day), (960, 983, 3, 7))

    def test_date_compatibility_rejects_leap_month_and_mismatches(self):
        d_may = normalize_fact_time("元丰五年五月")
        d_leap_may = normalize_fact_time("元丰五年闰五月")
        d_year = normalize_fact_time("元丰五年")
        d_next = normalize_fact_time("元丰六年")
        d_undated = normalize_fact_time("原文未载")

        self.assertFalse(dates_compatible_for_event(d_may, d_leap_may))
        self.assertFalse(dates_compatible_for_dedup(d_may, d_leap_may))
        self.assertTrue(dates_compatible_for_event(d_may, d_year))
        self.assertFalse(dates_compatible_for_event(d_year, d_next))
        self.assertFalse(dates_compatible_for_event(d_year, d_undated))
        self.assertTrue(dates_compatible_for_dedup(d_year, d_undated))
        self.assertGreater(date_precision_key(d_may), date_precision_key(d_year))


class CoreValidatorTests(unittest.TestCase):
    def setUp(self):
        self.entry = {
            "id": 1,
            "title": "甲",
            "page": 1,
            "text": "元丰五年置甲，隶乙，设甲官二员，掌审核账籍。次年改名甲院。",
            "fields": {},
        }
        self.mentions = {
            "m1": {"id": "m1", "title": "甲", "entity_class": "org"},
            "m2": {"id": "m2", "title": "乙", "entity_class": "org"},
            "m3": {"id": "m3", "title": "甲官", "entity_class": "office"},
            "m4": {"id": "m4", "title": "三司", "entity_class": "collective", "member_type": "机构"},
            "m5": {"id": "m5", "title": "属官", "entity_class": "generic"},
        }

    def test_ground_output_validates_anchor_order_and_collectives(self):
        good = validate_ground_output(
            self.entry,
            {
                "excerpts": [
                    {"id": "x1", "quote": "元丰五年置甲，隶乙，设甲官二员，掌审核账籍。", "axes": ["存续", "层级", "编制", "职事"]},
                    {"id": "x2", "quote": "次年改名甲院。", "axes": ["存续"], "time_anchor_id": "x1", "anchor_time": "元丰五年"},
                ],
                "skipped": [],
                "mentions": list(self.mentions.values()),
                "cannot_link": [["m1", "m2"]],
            },
        )
        self.assertEqual(len(good["excerpts"]), 2)

        # Anchor pointing to non-existent/later excerpt fails.
        with self.assertRaises(ValueError):
            validate_ground_output(
                self.entry,
                {
                    "excerpts": [
                        {"id": "x1", "quote": "元丰五年置甲，隶乙，设甲官二员，掌审核账籍。", "axes": ["存续"], "time_anchor_id": "x2", "anchor_time": "次年"},
                        {"id": "x2", "quote": "次年改名甲院。", "axes": ["存续"]},
                    ],
                    "mentions": [],
                },
            )

        # Collective missing member_type fails.
        with self.assertRaises(ValueError):
            validate_ground_output(
                self.entry,
                {
                    "excerpts": [{"id": "x1", "quote": self.entry["text"], "axes": ["存续"]}],
                    "mentions": [{"id": "m4", "title": "三司", "entity_class": "collective"}],
                },
            )

    def test_zero_fallback_claim_rejections(self):
        base_ev = [{"id": 1, "quote": "元丰五年置甲"}]
        # Generic cannot be subject or object.
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m5", "kind": "实体状态", "event_type": "record", "effect": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "属官", "evidence": base_ev},
                self.mentions,
                axis="存续",
                entry=self.entry,
            )
        # Collective cannot participate in 上下级机构.
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m4", "b": "m1", "kind": "上下级机构", "action": "attach", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "三司辖甲", "evidence": base_ev},
                self.mentions,
                axis="层级",
                entry=self.entry,
            )
        # Missing explicit action fails (no silent default to attest!).
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m2", "b": "m1", "kind": "上下级机构", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "甲隶乙", "evidence": base_ev},
                self.mentions,
                axis="层级",
                entry=self.entry,
            )
        # Wrong axis for 兼管 direction fails.
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m3", "b": "m1", "kind": "兼管", "action": "assign", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "甲官兼领甲", "evidence": base_ev},
                self.mentions,
                axis="层级",
                entry=self.entry,
            )
        # Duty missing duty_name fails.
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m1", "kind": "职事", "action": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "掌审核账籍", "evidence": base_ev},
                self.mentions,
                axis="职事",
                entry=self.entry,
            )
        # independent=True only valid on detach.
        with self.assertRaises(ValueError):
            validate_claim(
                {"a": "m2", "b": "m1", "kind": "上下级机构", "action": "attach", "independent": True, "time": "元丰五年", "start": 1082, "end": 1082, "summary": "甲隶乙", "evidence": base_ev},
                self.mentions,
                axis="层级",
                entry=self.entry,
            )

    def test_stage2_and_stage3_strict_validators(self):
        cluster_mentions = {
            "1:m1": {"id": "1:m1", "title": "户部", "entity_class": "org"},
            "2:m1": {"id": "2:m1", "title": "户部", "entity_class": "org"},
        }
        # Merging a cannot_link pair raises ValueError.
        with self.assertRaises(ValueError):
            validate_resolve_output(
                cluster_mentions,
                {"groups": [{"canonical_title": "户部", "entity_class": "org", "members": ["1:m1", "2:m1"]}]},
                {("1:m1", "2:m1")},
            )
        # Reclassifying concrete org into generic raises ValueError (must use flags instead).
        with self.assertRaises(ValueError):
            validate_resolve_output(
                cluster_mentions,
                {
                    "groups": [
                        {"canonical_title": "户部", "entity_class": "generic", "members": ["1:m1"]},
                        {"canonical_title": "户部", "entity_class": "org", "members": ["2:m1"]},
                    ]
                },
                set(),
            )

        # Stage 3 rejects extra edit keys and leap-month event_groups.
        c1 = {"id": "c1", "a": "e1", "b": "e2", "kind": "上下级机构", "action": "detach", "time": "元丰五年五月"}
        c2 = {"id": "c2", "a": "e3", "b": "e2", "kind": "上下级机构", "action": "attach", "time": "元丰五年闰五月"}
        norms = {"c1": normalize_fact_time(c1["time"]), "c2": normalize_fact_time(c2["time"])}
        with self.assertRaises(ValueError):
            validate_align_output({"c1", "c2"}, {"c1": c1, "c2": c2}, norms, {"dedup_groups": [], "event_groups": [], "edits": []})
        with self.assertRaises(ValueError):
            validate_align_output(
                {"c1", "c2"},
                {"c1": c1, "c2": c2},
                norms,
                {"dedup_groups": [], "event_groups": [{"claim_ids": ["c1", "c2"], "reason": "误合"}]},
            )


if __name__ == "__main__":
    unittest.main()
