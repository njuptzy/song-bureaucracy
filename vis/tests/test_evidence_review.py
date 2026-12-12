import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from evidence_review import (
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_OFFICIAL_URL,
    EvidenceReviewError,
    EvidenceReviewService,
    TimelineEvidenceReviewService,
    load_evidence,
    validate_model_result,
)


class EvidenceReviewTest(unittest.TestCase):
    def setUp(self):
        handle = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        handle.close()
        self.path = Path(handle.name)
        self.dictionary_path = self.path.with_suffix(".dictionary.db")
        self.cache_path = self.path.with_suffix(".evidence-reviews.db")
        conn = sqlite3.connect(self.path)
        conn.executescript("""
        CREATE TABLE Entities(id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL DEFAULT '机构');
        CREATE TABLE Events(id INTEGER PRIMARY KEY, raw_time TEXT NOT NULL, summary TEXT NOT NULL);
        CREATE TABLE Timepoints(
            id INTEGER PRIMARY KEY,
            entity_id INTEGER NOT NULL,
            event_id INTEGER,
            raw_time TEXT NOT NULL,
            summary TEXT NOT NULL,
            lifecycle_effect TEXT NOT NULL
        );
        CREATE TABLE NormalizedTimes(
            timepoint_id INTEGER PRIMARY KEY,
            time_type TEXT NOT NULL,
            year_start INTEGER,
            year_end INTEGER,
            sort_order INTEGER
        );
        CREATE TABLE AtomicOperations(
            id INTEGER PRIMARY KEY,
            event_id INTEGER NOT NULL,
            timepoint_id INTEGER,
            relation_id INTEGER,
            axis TEXT NOT NULL,
            op TEXT NOT NULL,
            edge_kind TEXT,
            subtype_code INTEGER,
            subtype_label TEXT,
            source_ids_json TEXT NOT NULL,
            target_ids_json TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );
        CREATE TABLE Citations(
            id INTEGER PRIMARY KEY,
            target_table TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            dict_entry_id INTEGER NOT NULL,
            citation TEXT NOT NULL,
            quotation TEXT NOT NULL
        );
        INSERT INTO Entities VALUES(1, '秘书省', '机构');
        INSERT INTO Events VALUES(10, '南宋建炎元年五月', '于省内复建史馆');
        INSERT INTO Timepoints VALUES(2, 1, 10, '南宋建炎元年五月', '于省内复建史馆', 'preserve');
        INSERT INTO NormalizedTimes VALUES(2, 'exact', 1127, 1127, 11270500);
        INSERT INTO AtomicOperations VALUES(1, 10, 2, NULL, 'A', 'Add', NULL, 3, '复置', '[]', '[1]', '{"is_restore": true}');
        INSERT INTO Citations VALUES(3, 'Timepoints', 2, 100, '第161页史馆条', '至南宋建炎元年五月，于秘书省复建史馆。');
        INSERT INTO Citations VALUES(4, 'Timepoints', 99, 100, '错误归属', '无关文字');
        """)
        conn.commit()
        conn.close()
        dictionary = sqlite3.connect(self.dictionary_path)
        dictionary.executescript("""
        CREATE TABLE chapter1t12(id INTEGER PRIMARY KEY, title TEXT, text TEXT, fields TEXT);
        INSERT INTO chapter1t12 VALUES(
            100, '秘书省', '官司名。',
            '{"职源与沿革":"建炎元年五月，在秘书省内重新设置史馆。"}'
        );
        """)
        dictionary.commit()
        dictionary.close()

    def tearDown(self):
        self.path.unlink(missing_ok=True)
        self.dictionary_path.unlink(missing_ok=True)
        self.cache_path.unlink(missing_ok=True)
        Path(f"{self.cache_path}-wal").unlink(missing_ok=True)
        Path(f"{self.cache_path}-shm").unlink(missing_ok=True)

    def test_timeline_service_returns_clean_404_in_v2(self):
        service = TimelineEvidenceReviewService(
            self.path, dictionary_db_path=self.dictionary_path, cache_db_path=self.cache_path
        )
        with self.assertRaises(EvidenceReviewError) as ctx:
            service.cached_review(7, 3)
        self.assertEqual(ctx.exception.status, 404)
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertIn("TimelineEvents", ctx.exception.message)

    def test_loads_only_citation_owned_by_timepoint_with_v2_derived_event_type(self):
        evidence = load_evidence(
            self.path, 2, 3,
            dictionary_db_path=self.dictionary_path,
            dictionary_table="chapter1t12",
        )
        self.assertEqual(evidence.entity, "秘书省")
        self.assertEqual(evidence.time, "南宋建炎元年五月")
        self.assertEqual(evidence.event, "于省内复建史馆")
        self.assertEqual(evidence.event_type, "restore")
        self.assertEqual(evidence.time_type, "exact")
        self.assertIn("在秘书省内重新设置史馆", evidence.dictionary_original)
        with self.assertRaises(EvidenceReviewError):
            load_evidence(self.path, 2, 4)

    def test_accepts_exact_supported_span(self):
        result = validate_model_result({
            "verdict": "supported",
            "concise_quotations": ["南宋建炎元年五月，于秘书省复建史馆"],
            "dictionary_quotations": [],
            "reason": "时间、地点和行为相符。",
            "suggestion": "无需修改。",
            "checks": {
                "event_type": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "复建支持恢复类型。", "suggestion": "无需修改。"},
                "time_type": {"verdict": "supported", "concise_quotations": ["建炎元年五月"], "reason": "引文有明确年月。", "suggestion": "无需修改。"},
                "lifecycle_effect": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "复建表示恢复。", "suggestion": "无需修改。"},
            },
        }, "至南宋建炎元年五月，于秘书省复建史馆。")
        self.assertEqual(result["verdict"], "supported")

    def test_maps_only_punctuation_variants_back_to_verbatim_source(self):
        result = validate_model_result({
            "verdict": "supported",
            "concise_quotations": ["南宋沿置，仅建炎三年至绍兴十年间省太常寺主簿不置"],
            "dictionary_quotations": ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿"],
            "reason": "引文明示该事件。",
            "suggestion": "无需修改。",
            "checks": {
                "event_type": {"verdict": "supported", "concise_quotations": ["主簿不置"], "reason": "类型明确。", "suggestion": "无需修改。"},
                "time_type": {"verdict": "supported", "concise_quotations": ["建炎三年至绍兴十年间"], "reason": "区间明确。", "suggestion": "无需修改。"},
                "lifecycle_effect": {"verdict": "supported", "concise_quotations": ["南宋沿置"], "reason": "主体仍存续。", "suggestion": "无需修改。"},
            },
        }, "南宋沿置,仅建炎三年至绍兴十年间省太常寺主簿不置。",
           "职源与沿革：南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿。")
        self.assertEqual(
            result["concise_quotations"],
            ["南宋沿置,仅建炎三年至绍兴十年间省太常寺主簿不置"],
        )
        self.assertEqual(
            result["dictionary_quotations"],
            ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿"],
        )

    def test_rejects_paraphrase_and_extra_fields(self):
        for value in ({
            "verdict": "supported", "concise_quotations": ["建炎元年在秘书省重建史馆"],
            "dictionary_quotations": [], "reason": "支持。", "suggestion": "无需修改。", "checks": {},
        }, {
            "verdict": "not_supported", "concise_quotations": [], "dictionary_quotations": [], "reason": "不支持。", "suggestion": "复核。", "checks": {}, "marker": "red",
        }):
            with self.assertRaises(EvidenceReviewError):
                validate_model_result(value, "至南宋建炎元年五月，于秘书省复建史馆。")

    def test_contradicted_requires_excerpt_but_not_supported_may_omit_it(self):
        for verdict in ("not_supported", "contradicted"):
            result = validate_model_result({
                "verdict": verdict,
                "concise_quotations": ["只记秘书省"],
                "dictionary_quotations": [],
                "reason": "文字相关，但不足以支持目标事件。",
                "suggestion": "改为一般记载。",
                "checks": {
                    "event_type": {"verdict": "not_supported", "concise_quotations": ["只记秘书省"], "reason": "类型依据不足。", "suggestion": "改为record。"},
                    "time_type": {"verdict": "supported", "concise_quotations": ["只记秘书省"], "reason": "有相关记载。", "suggestion": "无需修改。"},
                    "lifecycle_effect": {"verdict": "supported", "concise_quotations": ["只记秘书省"], "reason": "有相关记载。", "suggestion": "无需修改。"},
                },
            }, "原文只记秘书省，未记复建史馆。")
            self.assertEqual(result["concise_quotations"], ["只记秘书省"])
            insufficient = {"verdict": "not_supported", "concise_quotations": [], "reason": "依据不足。", "suggestion": "人工复核。"}
            empty = {
                "verdict": verdict,
                "concise_quotations": [],
                "dictionary_quotations": [],
                "reason": "缺少判断片段。", "suggestion": "复核。",
                "checks": {"event_type": dict(insufficient), "time_type": dict(insufficient), "lifecycle_effect": dict(insufficient)},
            }
            if verdict == "contradicted":
                with self.assertRaises(EvidenceReviewError):
                    validate_model_result(empty, "原文只记秘书省，未记复建史馆。")
            else:
                self.assertEqual(validate_model_result(empty, "原文只记秘书省，未记复建史馆。")["concise_quotations"], [])

    def test_irrelevant_and_not_supported_may_omit_excerpt(self):
        result = validate_model_result({
            "verdict": "irrelevant", "concise_quotations": [], "dictionary_quotations": [], "reason": "原文与目标事件无关。", "suggestion": "人工复核。", "checks": {
                "event_type": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无事件内容。", "suggestion": "人工复核。"},
                "time_type": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无时间内容。", "suggestion": "人工复核。"},
                "lifecycle_effect": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无存废内容。", "suggestion": "人工复核。"},
            },
        }, "无关文字")
        self.assertEqual(result["verdict"], "irrelevant")
        with self.assertRaises(EvidenceReviewError):
            validate_model_result({
                "verdict": "irrelevant", "concise_quotations": ["无关文字"], "dictionary_quotations": [], "reason": "无关。", "suggestion": "人工复核。", "checks": {
                    "event_type": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无。", "suggestion": "复核。"},
                    "time_type": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无。", "suggestion": "复核。"},
                    "lifecycle_effect": {"verdict": "irrelevant", "concise_quotations": [], "reason": "无。", "suggestion": "复核。"},
                },
            }, "无关文字")

    def test_deepseek_official_defaults_and_key_file(self):
        env_file = self.path.with_suffix(".env")
        env_file.write_text("OTHER_SECRET=ignored\nDEEPSEEK_API_KEY='test-key'\n", encoding="utf-8")
        service = EvidenceReviewService(self.path, cache_db_path=self.cache_path)
        with patch.dict("os.environ", {"SONG_EVIDENCE_LLM_ENV_FILE": str(env_file)}, clear=True):
            self.assertEqual(service._config(), (
                "test-key", DEEPSEEK_OFFICIAL_URL, DEEPSEEK_DEFAULT_MODEL,
            ))
        env_file.unlink()

    def test_valid_result_is_reused_from_memory_cache(self):
        service = EvidenceReviewService(self.path, cache_db_path=self.cache_path)
        model_result = {
            "verdict": "supported",
            "concise_quotations": ["南宋建炎元年五月，于秘书省复建史馆"],
            "dictionary_quotations": [],
            "reason": "引文明示目标事件。",
            "suggestion": "无需修改。",
            "checks": {
                "event_type": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "恢复。", "suggestion": "无需修改。"},
                "time_type": {"verdict": "supported", "concise_quotations": ["建炎元年五月"], "reason": "明确。", "suggestion": "无需修改。"},
                "lifecycle_effect": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "恢复。", "suggestion": "无需修改。"},
            },
        }
        with (
            patch.dict("os.environ", {"DEEPSEEK_API_KEY": "test-key"}, clear=True),
            patch.object(service, "_call_model", return_value=model_result) as call_model,
        ):
            first = service.review(2, 3)
            second = service.review(2, 3)
        self.assertFalse(first["cached"])
        self.assertTrue(second["cached"])
        call_model.assert_called_once()

    def test_result_survives_service_restart_and_cached_lookup_never_calls_model(self):
        model_result = {
            "verdict": "supported",
            "concise_quotations": ["南宋建炎元年五月，于秘书省复建史馆"],
            "dictionary_quotations": [],
            "reason": "引文明示目标事件。",
            "suggestion": "无需修改。",
            "checks": {
                "event_type": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "恢复。", "suggestion": "无需修改。"},
                "time_type": {"verdict": "supported", "concise_quotations": ["建炎元年五月"], "reason": "明确。", "suggestion": "无需修改。"},
                "lifecycle_effect": {"verdict": "supported", "concise_quotations": ["复建史馆"], "reason": "恢复。", "suggestion": "无需修改。"},
            },
        }
        first_service = EvidenceReviewService(self.path, cache_db_path=self.cache_path)
        with (
            patch.dict("os.environ", {"DEEPSEEK_API_KEY": "test-key"}, clear=True),
            patch.object(first_service, "_call_model", return_value=model_result),
        ):
            first_service.review(2, 3)

        restarted_service = EvidenceReviewService(self.path, cache_db_path=self.cache_path)
        restored = restarted_service.cached_review(2, 3)
        self.assertIsNotNone(restored)
        self.assertTrue(restored["cached"])
        self.assertEqual(restored["concise_quotations"], model_result["concise_quotations"])


class ContextEvidenceTest(unittest.TestCase):
    def test_context_is_allowed_only_for_new_event_checks(self):
        def assessment(span):
            return dict(verdict="supported", concise_quotations=[span], reason="结合上下文支持", suggestion="无需修改")
        value = {"dictionary_quotations": [],
                 "checks": {"event_time": assessment("淳化四年十月改名")}}
        result = validate_model_result(value, "十月改名", "淳化四年十月改名", ["event_time"])
        self.assertEqual(result["verdict"], "supported")
        self.assertEqual(result["concise_quotations"], [])
        self.assertEqual(result["checks"]["event_time"]["evidence_scope"], "context")
        value["checks"]["event_time"] = assessment("淳化五年十月改名")
        with self.assertRaises(EvidenceReviewError):
            validate_model_result(value, "十月改名", "淳化四年十月改名", ["event_time"])

    def test_legacy_review_still_requires_direct_quotation(self):
        from evidence_review import _validate_assessment
        value = dict(verdict="supported", concise_quotations=["淳化四年"], reason="依据", suggestion="无需修改")
        with self.assertRaises(EvidenceReviewError):
            _validate_assessment(value, "十月改名", label="事件")


class FieldsOnlyReviewTest(unittest.TestCase):
    def test_unlocated_optional_highlight_does_not_invalidate_field_evidence(self):
        original = "天圣九年(1031)十一月八日，即与崇文内院合并仍为崇文院。"
        check = dict(verdict="supported", concise_quotations=["与崇文内院合并仍为崇文院"],
                     reason="原文明确记载合并", suggestion="无需修改")
        value = {"dictionary_quotations": ["天圣九年合并为崇文院", "与崇文内院合并仍为崇文院"],
                 "checks": {"event_type": check}}
        result = validate_model_result(value, original, original, ["event_type"])
        self.assertEqual(result["verdict"], "supported")
        self.assertEqual(result["dictionary_quotations"], ["与崇文内院合并仍为崇文院"])
        check["concise_quotations"] = ["天圣九年合并为崇文院"]
        with self.assertRaises(EvidenceReviewError):
            validate_model_result(value, original, original, ["event_type"])

    def test_summary_comes_from_fields(self):
        def check(verdict):
            return dict(verdict=verdict, concise_quotations=["三司子司有勾院"], reason="依据", suggestion="待补证")
        value = {"dictionary_quotations": [], "checks": {"relation_type": check("supported"), "event_time": check("not_supported")}}
        result = validate_model_result(value, "三司子司有勾院", "", ["relation_type", "event_time"])
        self.assertEqual(result["verdict"], "not_supported")
        self.assertEqual(result["checks"]["relation_type"]["verdict"], "supported")
        value["verdict"] = "supported"
        with self.assertRaises(EvidenceReviewError):
            validate_model_result(value, "三司子司有勾院", "", ["relation_type", "event_time"])


if __name__ == "__main__":
    unittest.main()
