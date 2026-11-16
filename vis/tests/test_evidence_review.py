import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
import sqlite3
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
        CREATE TABLE Entities(id INTEGER PRIMARY KEY, title TEXT);
        CREATE TABLE Timepoints(
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            event_type TEXT, time_type TEXT, lifecycle_effect TEXT
        );
        CREATE TABLE Citations(id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER, citation TEXT, quotation TEXT);
        INSERT INTO Entities VALUES(1, '秘书省');
        INSERT INTO Timepoints VALUES(2, 1, '南宋建炎元年五月', '于省内复建史馆', 'restore', 'exact', 'preserve');
        INSERT INTO Citations VALUES(3, 'Timepoints', 2, '第161页史馆条', '至南宋建炎元年五月，于秘书省复建史馆。');
        INSERT INTO Citations VALUES(4, 'Timepoints', 99, '错误归属', '无关文字');
        """)
        conn.commit()
        conn.close()
        dictionary = sqlite3.connect(self.dictionary_path)
        dictionary.executescript("""
        CREATE TABLE chapter1t12(title TEXT, text TEXT, fields TEXT);
        INSERT INTO chapter1t12 VALUES(
            '秘书省', '官司名。',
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

    def timeline_service(self):
        from timeline_contract import SCHEMA
        import json
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("ALTER TABLE Entities ADD COLUMN type TEXT DEFAULT '机构'")
            conn.executescript(SCHEMA)
            conn.execute("INSERT INTO TimelineEvents(id,source_key,entity_id,lane,event_type,time_type,event_time,review_status,source_record_ids,event_evidence_ids,description) VALUES(7,'T2',1,'evolution','rename','range','1127—1128','pending',?,?,'更名')", (json.dumps([{'table':'Timepoints','id':2}]),'[3]'))
        return TimelineEvidenceReviewService(self.path, dictionary_db_path=self.dictionary_path, cache_db_path=self.cache_path)

    def test_timeline_reads_new_fields_not_legacy_timepoint(self):
        service=self.timeline_service()
        evidence=service._load(7,3)
        self.assertEqual(evidence.event,'更名')
        self.assertEqual(evidence.fields['event_type'],'rename')
        self.assertEqual(evidence.fields['time_type'],'range')
        self.assertEqual(evidence.fields['event_time'],'1127—1128')
        self.assertNotIn('lifecycle_effect',evidence.fields)
        with self.assertRaises(EvidenceReviewError): service._load(7,4)
        before=evidence.fingerprint()
        with closing(sqlite3.connect(self.path)) as conn, conn: conn.execute("UPDATE TimelineEvents SET event_time='1127—1129' WHERE id=7")
        self.assertNotEqual(before,service._load(7,3).fingerprint())

    def test_timeline_staff_fields_and_cache_are_bound_to_current_event(self):
        service=self.timeline_service()
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE TimelineEvents SET lane='staff',staff_type='clerk',staff_quota=3,source_entity_id=1,target_entity_id=1,relation_type='编制隶属' WHERE id=7")
        evidence=service._load(7,3)
        self.assertEqual(evidence.fields['staff_type'],'clerk')
        self.assertEqual(evidence.fields['staff_quota'],3)
        self.assertIn('source_entity_id',evidence.fields)
        assessment={'verdict':'supported','concise_quotations':['复建史馆'],'reason':'测试','suggestion':'无需修改'}
        result={'dictionary_quotations':[],'checks':{field:assessment for field in evidence.fields}}
        with patch.dict('os.environ',{'DEEPSEEK_API_KEY':'test-key'},clear=True), patch.object(service,'_call_model',return_value=validate_model_result(result,evidence.quotation,check_fields=list(evidence.fields))):
            reviewed=service.review(7,3)
            self.assertEqual(reviewed['timeline_event_id'],7)
            self.assertNotIn('timepoint_id',reviewed)
            self.assertEqual(reviewed['reviewed_fields']['staff_quota'],3)
            self.assertTrue(service.cached_review(7,3)['cached'])
            with closing(sqlite3.connect(self.path)) as conn, conn:conn.execute("UPDATE TimelineEvents SET staff_quota=4 WHERE id=7")
            # 字段被改过：不再整套作废，而是沿用未改动字段的结论、只把改动字段标为待重核。
            partial=service.cached_review(7,3)
            self.assertTrue(partial and partial.get('partial'))
            self.assertEqual(partial['field_errors'],{'staff_quota':'字段已更新，需重新核验'})
            self.assertIn('staff_type',partial['reused_fields'])
            self.assertNotIn('staff_quota',partial['checks'])

    def test_timeline_reuses_unchanged_field_checks_after_edit(self):
        service=self.timeline_service()
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE TimelineEvents SET lane='staff',staff_type='clerk',staff_quota=3 WHERE id=7")
        evidence=service._load(7,3)
        assessment={'verdict':'supported','concise_quotations':['复建史馆'],'reason':'测试','suggestion':'无需修改'}
        first={'dictionary_quotations':[],'checks':{field:assessment for field in evidence.fields}}
        with patch.dict('os.environ',{'DEEPSEEK_API_KEY':'test-key'},clear=True), patch.object(service,'_call_model',return_value=validate_model_result(first,evidence.quotation,check_fields=list(evidence.fields))):
            service.review(7,3)
        with closing(sqlite3.connect(self.path)) as conn, conn:conn.execute("UPDATE TimelineEvents SET staff_quota=4 WHERE id=7")
        edited=service._load(7,3)
        second={'dictionary_quotations':[],'checks':{'staff_quota':assessment}}
        with patch.dict('os.environ',{'DEEPSEEK_API_KEY':'test-key'},clear=True), patch.object(service,'_call_model',return_value=validate_model_result(second,edited.quotation,check_fields=['staff_quota'])) as call:
            reviewed=service.review(7,3)
            self.assertEqual(call.call_args.kwargs.get('check_fields'),['staff_quota'])
        # 未改动字段沿用旧结论，改动的字段用新结论，整体结论重算。
        self.assertEqual(sorted(reviewed['checks']),sorted(edited.fields))
        self.assertIn('staff_type',reviewed['reused_fields'])
        self.assertEqual(reviewed['checks']['staff_type']['verdict'],'supported')
        self.assertEqual(reviewed['checks']['staff_quota']['verdict'],'supported')
        self.assertEqual(reviewed['verdict'],'supported')

    def test_timeline_includes_cited_entry_from_citation_text(self):
        with closing(sqlite3.connect(self.dictionary_path)) as dictionary, dictionary:
            dictionary.execute("INSERT INTO chapter1t12 VALUES('布库','监当局名。先后隶三司、太府寺。','')")
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute(
                "UPDATE Citations SET citation=?, quotation=? WHERE id=3",
                ('《宋代官制辞典》第369页“布库”条', '监当局名。先后隶三司、太府寺。'),
            )
        evidence = self.timeline_service()._load(7, 3)
        self.assertIn("【秘书省词条·事件主体】", evidence.dictionary_original)
        self.assertIn("【布库词条·引文出处】", evidence.dictionary_original)
        self.assertLess(
            evidence.dictionary_original.index("【秘书省词条·事件主体】"),
            evidence.dictionary_original.index("【布库词条·引文出处】"),
        )

    def test_timeline_falls_back_to_quotation_lookup_for_cited_entry(self):
        with closing(sqlite3.connect(self.dictionary_path)) as dictionary, dictionary:
            dictionary.execute("INSERT INTO chapter1t12 VALUES('布库','监当局名。先后隶三司、太府寺。','')")
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute(
                "UPDATE Citations SET citation=?, quotation=? WHERE id=3",
                ('某书卷三', '监当局名。先后隶三司、太府寺。'),
            )
        evidence = self.timeline_service()._load(7, 3)
        self.assertIn("【布库词条·引文出处】", evidence.dictionary_original)

    def test_timeline_reviews_current_field_values_from_client(self):
        service=self.timeline_service()
        assessment={'verdict':'supported','concise_quotations':['复建史馆'],'reason':'测试','suggestion':'无需修改'}
        captured={}
        def fake(evidence, key, base_url, model, check_fields=None):
            captured['fields']=evidence.fields
            fields=list(check_fields or evidence.fields)
            return validate_model_result({'dictionary_quotations':[],'checks':{field:assessment for field in fields}},evidence.quotation,check_fields=fields)
        overrides={'event_type':'abolish','staff_type':'clerk','entity_id':1}
        with patch.dict('os.environ',{'DEEPSEEK_API_KEY':'test-key'},clear=True), patch.object(service,'_call_model',side_effect=fake):
            reviewed=service.review(7,3,overrides)
        # 界面当前值参与核验，引文与对象名称仍来自库。
        self.assertEqual(captured['fields']['event_type'],'abolish')
        self.assertEqual(captured['fields']['staff_type'],'clerk')
        self.assertEqual(captured['fields']['entity_id']['title'],'秘书省')
        self.assertEqual(reviewed['reviewed_fields']['event_type'],'abolish')
        self.assertIn('staff_quota',reviewed['checks'])

    def test_base_fingerprint_ignores_check_field_edits(self):
        service=self.timeline_service()
        before=service._load(7,3)
        after=service._load(7,3,{'event_type':'abolish','time_type':'range','event_time':'1127—1129'})
        self.assertEqual(before.base_fingerprint(),after.base_fingerprint())
        self.assertNotEqual(before.fingerprint(),after.fingerprint())

    def test_timeline_validator_requires_actual_new_fields(self):
        evidence=self.timeline_service()._load(7,3)
        assessment={'verdict':'supported','concise_quotations':['复建史馆'],'reason':'明确','suggestion':'无需修改'}
        result={'dictionary_quotations':[],'checks':{field:assessment for field in evidence.fields}}
        validated=validate_model_result(result,evidence.quotation,check_fields=list(evidence.fields))
        self.assertIn('event_time',validated['checks'])
        result['checks']['lifecycle_effect']=assessment
        with self.assertRaises(EvidenceReviewError):validate_model_result(result,evidence.quotation,check_fields=list(evidence.fields))

    def test_loads_only_citation_owned_by_timepoint(self):
        evidence = load_evidence(
            self.path, 2, 3,
            dictionary_db_path=self.dictionary_path,
            dictionary_table="chapter1t12",
        )
        self.assertEqual(evidence.entity, "秘书省")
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
                # 证据不足可以没有可引文字，不必硬凑片段。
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


if __name__ == "__main__":
    unittest.main()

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
        # Actual verdict evidence must still be traceable, even if highlighting is optional.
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
