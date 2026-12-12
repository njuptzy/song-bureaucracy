import sqlite3
import unittest

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from query_planner import (  # noqa: E402
    QueryPlannerError,
    QueryPlannerService,
    normalize_query_spec,
    rule_compile_query,
)


def make_entries_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE Entities (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            type TEXT NOT NULL
        );
        INSERT INTO Entities (id, title, type) VALUES
            (1, '尚书省', '机构'),
            (2, '三司', '机构'),
            (3, '户部', '机构'),
            (4, '左藏库', '机构'),
            (5, '三司使', '官职');
        """
    )
    return conn


class QueryPlannerTest(unittest.TestCase):
    def setUp(self):
        self.catalog = [
            {"id": 1, "title": "尚书省", "type": "机构"},
            {"id": 2, "title": "三司", "type": "机构"},
            {"id": 3, "title": "户部", "type": "机构"},
            {"id": 4, "title": "左藏库", "type": "机构"},
            {"id": 5, "title": "三司使", "type": "官职"},
        ]

    def test_rule_compile_yuanfeng_merge_and_reparent(self):
        result = rule_compile_query(
            "元丰改制前后由三司并入或改隶户部的中央机构",
            catalog=self.catalog,
        )
        spec = result["querySpec"]
        self.assertTrue(spec["temporal"]["yearActive"])
        self.assertEqual(spec["temporal"]["startYear"], 1080)
        self.assertEqual(spec["temporal"]["endYear"], 1086)
        self.assertEqual(spec["temporal"]["eraLabel"], "元丰改制前后")
        self.assertIn("中央机构", spec["topology"]["categories"])
        self.assertEqual(spec["topology"]["relatedEntityIds"], [2, 3])
        self.assertIn("并入既有机构", spec["taxonomy"]["subtypes"])
        self.assertIn("改隶", spec["taxonomy"]["subtypes"])
        self.assertEqual(spec["taxonomy"]["groups"], [])
        self.assertIn("taxonomy", spec["visibleControls"])
        self.assertNotIn("temporal", spec["visibleControls"])

    def test_rule_compile_comparison_query(self):
        result = rule_compile_query("对比1080和1082年中央机构有哪些裁撤了", catalog=self.catalog)
        spec = result["querySpec"]
        self.assertTrue(spec["compare"]["enabled"])
        self.assertEqual(spec["compare"]["baseYear"], 1080)
        self.assertEqual(spec["compare"]["targetYear"], 1082)
        self.assertEqual(spec["compare"]["mode"], "removed")
        self.assertEqual(spec["topology"]["categories"], ["中央机构"])
        self.assertEqual(spec["taxonomy"]["subtypes"], [])
        self.assertIn("compare", spec["visibleControls"])

        res2 = rule_compile_query("元丰改制前后对比中央机构变化", catalog=self.catalog)
        self.assertTrue(res2["querySpec"]["compare"]["enabled"])
        self.assertEqual(res2["querySpec"]["compare"]["baseYear"], 1080)
        self.assertEqual(res2["querySpec"]["compare"]["targetYear"], 1082)
        self.assertEqual(res2["querySpec"]["compare"]["mode"], "changed")

    def test_comparison_keeps_explicit_years_in_local_and_fallback_plans(self):
        def failing_llm(*_args, **_kwargs):
            raise QueryPlannerError("模拟超时", code="llm_timeout", status=504, retryable=True)

        service = QueryPlannerService(
            make_entries_db,
            config_resolver=lambda: ("k", "https://example.invalid", "m"),
            llm_caller=failing_llm,
        )
        for query, base, target in (
            ("对比元丰元年和元丰八年的机构", 1078, 1085),
            ("比较元丰元年与八年", 1078, 1085),
            ("比较元丰元年（1078年）与八年", 1078, 1085),
            ("比较元丰八年和元年", 1085, 1078),
            ("对比元丰元年（1078年）与元丰八年（1085年）", 1078, 1085),
            ("对比1085年(元丰八年)与公元1078年", 1085, 1078),
            ("比较熙宁和元丰八年", 1070, 1085),
            ("比较元丰八年与熙宁", 1085, 1070),
            ("比较1078年和元丰元年", 1078, 1078),
            ("对比1065年和元丰改制后的机构", 1065, 1082),
            ("对比元丰改制后和1065年的机构", 1082, 1065),
            ("比较绍兴二十年与靖康元年的机构", 1150, 1126),
            ("比较庆历八年与1041年的机构", 1048, 1041),
            ("对比元丰八年的机构", 1085, 1100),
            ("南渡前后对比机构变化", 1125, 1130),
        ):
            for mode in ("local", "auto"):
                with self.subTest(query=query, mode=mode):
                    result = service.plan({"query": query, "mode": mode, "context": {"year": 1100}})
                    self.assertEqual(result["source"], "rule_fallback")
                    self.assertEqual(bool(result["fallbackReason"]), mode == "auto")
                    compare = result["querySpec"]["compare"]
                    self.assertTrue(compare["enabled"])
                    self.assertEqual((compare["baseYear"], compare["targetYear"]), (base, target))
                    self.assertIn(f"{base}↔{target}", result["explanation"])

    def test_rule_compile_cross_period_pattern_and_ancestor(self):
        result = rule_compile_query("尚书省下属先撤后复的机构", catalog=self.catalog)
        spec = result["querySpec"]
        self.assertEqual(spec["topology"]["ancestorIds"], [1])
        self.assertEqual(spec["topology"]["ancestorNames"], ["尚书省"])
        self.assertEqual(spec["taxonomy"]["temporalPattern"], "abolish_then_restore")

    def test_rule_compile_audit_and_bounded_query(self):
        result = rule_compile_query("找出1082年前后待核且模糊纪年的记录", catalog=self.catalog)
        spec = result["querySpec"]
        self.assertTrue(spec["temporal"]["yearActive"])
        self.assertEqual(spec["temporal"]["startYear"], 1079)
        self.assertEqual(spec["temporal"]["endYear"], 1085)
        self.assertTrue(spec["epistemic"]["onlyPendingReview"])
        self.assertTrue(spec["epistemic"]["onlyBounded"])
        self.assertIn("audit", spec["visibleControls"])

    def test_rule_compile_semantic_keywords_and_epistemic_caliber(self):
        result = rule_compile_query("北宋负责漕运和审计、仅看确定存续且不含模糊纪年的机构", catalog=self.catalog)
        spec = result["querySpec"]
        self.assertEqual(spec["temporal"]["startYear"], 960)
        self.assertEqual(spec["temporal"]["endYear"], 1127)
        self.assertEqual(spec["epistemic"]["existenceStates"], ["certain"])
        self.assertFalse(spec["epistemic"]["includeBounded"])
        self.assertTrue(any(k in spec["semantic"]["keywords"] for k in ("漕运", "审计")))
        self.assertTrue(any("语义匹配" in w for w in result["warnings"]))

    def test_normalize_clamps_and_whitelists_untrusted_spec(self):
        spec = normalize_query_spec(
            {
                "temporal": {"startYear": 500, "endYear": 2000, "yearActive": True},
                "topology": {
                    "categories": ["中央机构", "虚构类别"],
                    "ancestorNames": ["尚书省", "不存在"],
                },
                "taxonomy": {
                    "groups": ["合并", "非法大类"],
                    "subtypes": ["改隶", "非法细类"],
                    "temporalPattern": "invalid_pattern",
                },
                "epistemic": {"existenceStates": ["certain", "bogus"]},
            },
            raw_query="test",
            catalog=self.catalog,
        )
        self.assertEqual(spec["temporal"]["startYear"], 960)
        self.assertEqual(spec["temporal"]["endYear"], 1279)
        self.assertEqual(spec["topology"]["categories"], ["中央机构"])
        self.assertEqual(spec["topology"]["ancestorIds"], [1])
        self.assertEqual(spec["taxonomy"]["groups"], ["合并"])
        self.assertEqual(spec["taxonomy"]["subtypes"], ["改隶"])
        self.assertEqual(spec["taxonomy"]["temporalPattern"], "")
        self.assertEqual(spec["epistemic"]["existenceStates"], ["certain"])

    def test_service_uses_mocked_llm_and_records_audit(self):
        captured = {}

        def fake_llm(messages, *, api_key, base_url, model):
            captured["messages"] = messages
            captured["model"] = model
            parsed = {
                "querySpec": {
                    "version": 1,
                    "label": "元丰三司改隶",
                    "temporal": {"startYear": 1080, "endYear": 1086, "yearActive": True, "eraLabel": "元丰改制"},
                    "topology": {"categories": ["中央机构"], "relatedEntityNames": ["三司", "户部"], "ancestorNames": [], "entityTypes": ["机构"]},
                    "taxonomy": {"groups": ["合并"], "subtypes": ["改隶"], "temporalPattern": ""},
                    "semantic": {"keywords": [], "conceptLabel": "", "matchMode": "any"},
                    "epistemic": {
                        "existenceStates": ["certain", "possible", "presumed", "weak"],
                        "includeBounded": True,
                        "includeUndated": False,
                        "dutyStates": [],
                        "onlyPendingReview": False,
                        "onlyBounded": False,
                        "onlyUnclassified": False,
                    },
                    "visibleControls": ["temporal", "taxonomy", "epistemic"],
                },
                "explanation": "已按元丰改制时间窗与三司/户部演变关系编译",
                "warnings": [],
            }
            return parsed, '{"querySpec":{}}'

        service = QueryPlannerService(
            make_entries_db,
            config_resolver=lambda: ("test-key", "https://example.invalid/v1/chat", "mock-model"),
            llm_caller=fake_llm,
        )
        res = service.plan({"query": "元丰改制前后三司与户部改隶", "context": {"year": 1082}})
        self.assertTrue(res["ok"])
        self.assertEqual(res["source"], "llm")
        self.assertEqual(res["model"], "mock-model")
        self.assertEqual(res["querySpec"]["topology"]["relatedEntityIds"], [2, 3])
        self.assertEqual(len(res["audit"]["messages"]), 2)
        self.assertEqual(res["audit"]["rawResponse"], '{"querySpec":{}}')
        self.assertEqual(captured["model"], "mock-model")

    def test_service_falls_back_transparently_when_no_key_or_llm_fails(self):
        no_key_service = QueryPlannerService(make_entries_db, config_resolver=lambda: None)
        res = no_key_service.plan({"query": "南渡前后待核机构"})
        self.assertTrue(res["ok"])
        self.assertEqual(res["source"], "rule_fallback")
        self.assertTrue(res["querySpec"]["epistemic"]["onlyPendingReview"])
        self.assertEqual(res["querySpec"]["temporal"]["startYear"], 1126)
        self.assertIn("未配置大模型", res["fallbackReason"])

        with self.assertRaises(QueryPlannerError) as ctx:
            no_key_service.plan({"query": "测试", "mode": "llm"})
        self.assertEqual(ctx.exception.status, 503)

        def failing_llm(*_args, **_kwargs):
            raise QueryPlannerError("模拟超时", code="llm_timeout", status=504, retryable=True)

        fallback_service = QueryPlannerService(
            make_entries_db,
            config_resolver=lambda: ("k", "https://example.invalid", "m"),
            llm_caller=failing_llm,
        )
        res2 = fallback_service.plan({"query": "元丰改制并入"})
        self.assertEqual(res2["source"], "rule_fallback")
        self.assertIn("模拟超时", res2["fallbackReason"])
        self.assertEqual(res2["audit"]["error"], "模拟超时")

    def test_service_rejects_empty_or_invalid_inputs(self):
        service = QueryPlannerService(make_entries_db, config_resolver=lambda: None)
        for bad in ({"query": "   "}, {"query": "a" * 400}, {"query": "三司", "mode": "bad"}):
            with self.assertRaises(QueryPlannerError) as ctx:
                service.plan(bad)
            self.assertEqual(ctx.exception.status, 400)


if __name__ == "__main__":
    unittest.main()
