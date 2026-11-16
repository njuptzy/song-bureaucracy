"""Comprehensive relationship-review candidates: no DB or model calls."""
import copy
import math
from pathlib import Path
import sys
import unittest

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from relation_time_contract import CONTRACT_VERSION, build_messages, validate_result  # noqa: E402


class RelationTimeContractTests(unittest.TestCase):
    def setUp(self):
        self.bundle = {
            "relations": [{"id": 11, "subject_id": 1001, "object_id": 1002, "subject_entity_id": 1, "object_entity_id": 2, "relation_type": "上下级机构"}],
            "entities": [{"id": 1, "title": "甲署"}, {"id": 2, "title": "乙院"}],
            "context_relationships": [{"id": 12}],
            "sources": [{"id": 7, "title": "乙院", "text": "官署名。隶甲署。",
                         "fields": {"职源与沿革": "太平兴国五年始隶甲署。淳化元年罢。"}}],
        }

    def ev(self, role="relation_start"):
        return {"source_entry_id": 7, "field": "职源与沿革", "quotation": "太平兴国五年始隶甲署。", "role": role}

    def claim(self, status="direct", year=980, boundary="start"):
        known = status in ("direct", "inferred")
        return {"status": status, "raw_time": {979: "太平兴国四年", 980: "太平兴国五年", 990: "淳化元年", 1000: "咸平三年"}.get(year, "太平兴国五年") if known else None,
                "precision": "exact" if known else "undated",
                "earliest_year": year if known else None, "latest_year": year if known else None,
                "confidence": 0.8, "reason": "本条原文明说起始关系，按原纪年判断。" if known else "所给来源未载关系终止。",
                "assumptions": ["实体建置时即有此关系"] if status == "inferred" else [],
                "evidence": [self.ev("inference_premise" if status == "inferred" else "relation_end" if boundary == "end" else "relation_start")] if known else []}

    def review(self):
        def judgment(verdict, **extra):
            return {"verdict": verdict, "confidence": 0.8, "reason": "据本条来源核对。", "evidence": [self.ev("relation")], **extra}
        return {"relation_id": 11, "relation_support": "supported", "temporal_semantics": "state_interval",
                "start": self.claim(), "end": self.claim("unknown"), "episodes": [],
                "observations": [], "alternatives": [], "issues": [],
                "assessment": {
                    "endpoints": judgment("correct", subject_entity_id=1, object_entity_id=2),
                    "direction": judgment("correct"),
                    "relation_type": judgment("correct", proposed_type="上下级机构", proposed_subtype=None),
                    "evidence_support": judgment("sufficient"),
                    "duplicates": judgment("unique", related_relation_ids=[]),
                    "staffing": {"applicable": False, "staff_quota": None, "quota_text": None,
                                 "quantity_kind": None, "staff_role": None, "confidence": 0.9,
                                 "reason": "本关系不是编制数量关系。", "evidence": []},
                }}

    def codes(self, review):
        return {i["code"] for i in validate_result({"reviews": [review]}, self.bundle) if i["severity"] == "error"}

    def test_valid_complete_review_and_deterministic_prompt(self):
        self.assertEqual(self.codes(self.review()), set())
        self.assertEqual(build_messages(self.bundle), build_messages(self.bundle))
        prompt = build_messages(self.bundle)[0]["content"]
        for phrase in ("两端max", "首次见存不等于始设", "不是独立史料", "不是原文真实边界", "统称与实例", "编制隶属", "assessment", "episodes"):
            self.assertIn(phrase, prompt)
        self.assertNotIn('"relation_id": 5439', prompt)

    def test_every_input_relation_exactly_once(self):
        issues = validate_result({"reviews": []}, self.bundle)
        self.assertEqual([(i["relation_id"], i["code"]) for i in issues], [(11, "missing_relation_id")])
        r = self.review()
        self.assertIn("duplicate_relation_id", {i["code"] for i in validate_result({"reviews": [r, r]}, self.bundle)})
        r["relation_id"] = 99
        self.assertTrue({"unknown_relation_id", "missing_relation_id"} <= self.codes(r))
        r["relation_id"] = True
        self.assertIn("invalid_relation_id", self.codes(r))

    def test_strict_fields_reject_silent_new_schema(self):
        r = self.review()
        r["update_database"] = True
        r["start"]["first_attested"] = 980
        self.assertIn("extra_fields", self.codes(r))
        del r["assessment"]["direction"]
        self.assertIn("missing_fields", self.codes(r))

    def test_source_field_and_verbatim_quote_required(self):
        for patch in ({"source_entry_id": 404}, {"field": "不存在字段"}, {"quotation": "太平兴国五年改隶甲署。"}):
            r = self.review(); r["start"]["evidence"][0].update(patch)
            self.assertIn("non_verbatim_evidence", self.codes(r))
            self.assertIn("direct_missing_start_evidence", self.codes(r))
        r = self.review(); r["start"]["evidence"] = [{"source_entry_id": 7, "field": "正文", "quotation": "隶甲署。", "role": "relation_start"}]
        self.assertNotIn("non_verbatim_evidence", self.codes(r))

    def test_entity_lifecycle_quote_cannot_pass_as_direct_relation_start(self):
        r = self.review(); r["start"]["evidence"][0]["role"] = "entity_lifecycle"
        self.assertIn("direct_missing_start_evidence", self.codes(r))

    def test_inference_requires_assumptions_and_verbatim_premise(self):
        r = self.review(); r["start"] = self.claim("inferred")
        self.assertEqual(self.codes(r), set())
        r["start"]["assumptions"] = []
        r["start"]["evidence"][0]["role"] = "relation"
        self.assertTrue({"invalid_string_list", "inferred_missing_premise"} <= self.codes(r))

    def test_unknown_can_be_high_confidence_without_date(self):
        r = self.review(); r["start"] = self.claim("unknown"); r["start"]["confidence"] = 0.99
        self.assertEqual(self.codes(r), set())
        r["start"]["earliest_year"] = 960
        self.assertIn("unresolved_has_date", self.codes(r))

    def test_scores_are_finite_numbers_not_boolean_or_strings(self):
        for value in (True, "0.9", -0.1, 1.1, math.inf, math.nan, None):
            r = self.review(); r["start"]["confidence"] = value
            self.assertIn("invalid_confidence", self.codes(r), value)
            r = self.review(); r["assessment"]["direction"]["confidence"] = value
            self.assertIn("invalid_confidence", self.codes(r), value)

    def test_exact_range_and_bounds_are_not_interchangeable(self):
        r = self.review(); r["start"]["latest_year"] = 981
        self.assertIn("invalid_exact", self.codes(r))
        r["start"]["precision"] = "range"
        r["start"]["raw_time"] = "太平兴国五年至六年"
        self.assertEqual(self.codes(r), set())
        r["start"]["latest_year"] = None
        self.assertTrue({"one_sided_start", "invalid_range"} <= self.codes(r))
        r["start"]["latest_year"] = 979
        self.assertIn("reversed_bounds", self.codes(r))
        r = self.review(); r["start"]["earliest_year"] = True
        self.assertIn("invalid_year", self.codes(r))

    def test_first_attestation_and_latest_bound_stay_observations(self):
        r = self.review(); r["start"] = self.claim("unknown")
        observation = {k: v for k, v in self.claim().items() if k not in ("status", "assumptions")}
        observation.update(role="first_attested", evidence=[self.ev("observation")])
        r["observations"] = [observation]
        self.assertEqual(self.codes(r), set())
        observation.update(role="not_after", precision="relative", earliest_year=None)
        self.assertEqual(self.codes(r), set())
        observation["earliest_year"] = 980
        self.assertIn("invalid_observation_bound", self.codes(r))

    def test_start_conflict_keeps_null_and_two_candidates(self):
        r = self.review(); r["start"] = self.claim("conflict")
        self.assertIn("conflict_missing_alternatives", self.codes(r))
        r["alternatives"] = [self.claim(year=980), self.claim(year=990)]
        self.assertEqual(self.codes(r), set())
        r["start"]["latest_year"] = 990
        self.assertIn("unresolved_has_date", self.codes(r))

    def test_end_conflict_requires_end_not_start_alternatives(self):
        r = self.review(); r["end"] = self.claim("conflict")
        r["alternatives"] = [self.claim(year=980), self.claim(year=990)]
        self.assertIn("conflict_missing_alternatives", self.codes(r))
        for alternative in r["alternatives"]:
            alternative["boundary"] = "end"
            alternative["evidence"][0]["role"] = "relation_end"
        self.assertEqual(self.codes(r), set())

    def test_direct_end_requires_termination_evidence_not_start_evidence(self):
        r = self.review(); r["end"] = self.claim(year=990)
        self.assertIn("direct_missing_end_evidence", self.codes(r))
        r["end"]["evidence"][0] = {"source_entry_id": 7, "field": "职源与沿革", "quotation": "淳化元年罢。", "role": "relation_end"}
        self.assertEqual(self.codes(r), set())
        r["episodes"] = [{"start": self.claim(), "end": self.claim(year=990), "reason": "第一段有效期。"}]
        self.assertIn("direct_missing_end_evidence", self.codes(r))
        r["episodes"][0]["end"] = copy.deepcopy(r["end"])
        self.assertEqual(self.codes(r), set())
        r["alternatives"] = [{**self.claim(year=990), "boundary": "end"}]
        self.assertIn("direct_missing_end_evidence", self.codes(r))
        r["alternatives"][0]["evidence"] = copy.deepcopy(r["end"]["evidence"])
        self.assertEqual(self.codes(r), set())

    def test_taxonomic_membership_is_not_forced_into_start_year(self):
        r = self.review(); r["temporal_semantics"] = "taxonomic"
        self.assertIn("taxonomic_has_start", self.codes(r))
        r["start"] = self.claim("not_applicable")
        self.assertEqual(self.codes(r), set())

    def test_endpoints_and_duplicate_refs_must_exist_in_context(self):
        r = self.review(); r["assessment"]["endpoints"]["object_entity_id"] = 99
        self.assertIn("unknown_entity_id", self.codes(r))
        r = self.review(); duplicate = r["assessment"]["duplicates"]
        duplicate.update(verdict="duplicate", related_relation_ids=[12])
        self.assertEqual(self.codes(r), set())
        for ids in ([], [11], [99], [True], [12, 12]):
            duplicate["related_relation_ids"] = ids
            self.assertTrue(self.codes(r), ids)

    def test_type_and_staffing_suggestions_are_candidates_with_constraints(self):
        r = self.review(); r["assessment"]["relation_type"]["proposed_type"] = "新造关系类别"
        self.assertIn("invalid_proposed_type", self.codes(r))
        r = self.review(); staffing = r["assessment"]["staffing"]
        staffing.update(applicable=True, staff_quota="一员或二员", quota_text="一员或二员",
                        quantity_kind="individual", staff_role="属官", evidence=[self.ev("relation")])
        self.assertEqual(self.codes(r), set())
        staffing["staff_quota"] = True
        self.assertIn("invalid_quota", self.codes(r))
        staffing.update(applicable=False, staff_quota=None)
        self.assertIn("inapplicable_staffing_values", self.codes(r))

    def test_multiple_episodes_are_not_collapsed_and_reversed_episode_rejected(self):
        r = self.review()
        r["episodes"] = [{"start": self.claim(year=980), "end": self.claim(year=990, boundary="end"), "reason": "第一次存续。"},
                         {"start": self.claim(year=1000), "end": self.claim("unknown"), "reason": "明确复设。"}]
        self.assertEqual(self.codes(r), set())
        self.assertTrue(any(i["code"] == "multi_episode_boundary_review" for i in validate_result({"reviews": [r]}, self.bundle)))
        r["episodes"][0]["end"] = self.claim(year=979, boundary="end")
        self.assertIn("reversed_episode", self.codes(r))

    def test_invalid_json_shapes_return_issues_not_exceptions(self):
        for value in (None, [], "text", {"reviews": None}, {"reviews": [None]}, {"reviews": [{"relation_id": 11}]}):
            issues = validate_result(value, self.bundle)
            self.assertTrue(issues)
            self.assertTrue(all(set(i) == {"relation_id", "code", "severity", "message"} for i in issues))

    def test_existing_timepoint_foreign_keys_are_not_an_endpoint_entity_error(self):
        r = self.review()
        self.assertEqual(self.codes(r), set())
        r["assessment"]["endpoints"]["verdict"] = "incorrect"
        self.assertIn("inconsistent_endpoint_verdict", self.codes(r))
        r["assessment"]["endpoints"].update(subject_entity_id=2, object_entity_id=1)
        self.assertNotIn("inconsistent_endpoint_verdict", self.codes(r))
        prompt = build_messages(self.bundle)[0]["content"]
        self.assertIn("依法外键连接Timepoints.id", prompt)
        self.assertIn("仅时间点选错但实体没错", prompt)
        self.assertEqual(CONTRACT_VERSION, "relation-review-v4")

    def test_lifecycle_is_valid_for_lower_bound_not_first_attested(self):
        r = self.review(); r["start"] = self.claim("unknown")
        obs = {k: v for k, v in self.claim().items() if k not in ("status", "assumptions")}
        obs.update(role="not_before", precision="relative", latest_year=None, evidence=[self.ev("entity_lifecycle")])
        r["observations"] = [obs]
        self.assertEqual(self.codes(r), set())
        obs.update(role="first_attested", precision="exact", latest_year=980)
        self.assertIn("first_attested_missing_direct_observation", self.codes(r))
        obs["evidence"][0]["role"] = "inference_premise"
        self.assertIn("first_attested_missing_direct_observation", self.codes(r))
        obs["evidence"][0]["role"] = "observation"
        self.assertEqual(self.codes(r), set())

    def test_inferred_status_keeps_exact_date_precision(self):
        r = self.review(); r["start"] = self.claim("inferred")
        self.assertEqual(r["start"]["precision"], "exact")
        self.assertEqual(self.codes(r), set())
        self.assertIn("status与precision独立", build_messages(self.bundle)[0]["content"])

    def test_compatible_distinct_lower_bounds_do_not_force_conflict(self):
        r = self.review(); r["start"] = self.claim("unknown")
        for year in (980, 990):
            obs = {k: v for k, v in self.claim(year=year).items() if k not in ("status", "assumptions")}
            obs.update(role="not_before", precision="relative", latest_year=None, evidence=[self.ev("observation")])
            r["observations"].append(obs)
        self.assertEqual(self.codes(r), set())
        self.assertIn("下界A之后与较晚下界B之后可以同时成立", build_messages(self.bundle)[0]["content"])

    def test_calendar_error_is_rejected_inside_episode(self):
        r = self.review()
        r["episodes"] = [{"start": self.claim(), "end": self.claim("unknown"), "reason": "测试"}]
        r["episodes"][0]["start"].update(raw_time="北宋英宗即位之初", earliest_year=1067, latest_year=1067)
        self.assertIn("calendar_mismatch", self.codes(r))
        r["episodes"][0]["start"].update(earliest_year=1063, latest_year=1063)
        self.assertNotIn("calendar_mismatch", self.codes(r))

    def test_two_after_bounds_are_not_a_conflict(self):
        r = self.review(); r["start"] = self.claim("conflict")
        r["alternatives"] = [self.claim(), self.claim()]
        for a, t in zip(r["alternatives"], ("端拱后", "雍熙四年后")):
            a.update(raw_time=t, precision="relative", earliest_year=None, latest_year=None)
        self.assertIn("compatible_lower_bounds", {i["code"] for i in validate_result({"reviews": [r]}, self.bundle) if i["severity"] == "warning"})
        r["episodes"] = [{"start": r["start"], "end": self.claim("unknown"), "reason": "复归", "alternatives": r["alternatives"]}]
        self.assertIn("compatible_lower_bounds", {i["code"] for i in validate_result({"reviews": [r]}, self.bundle) if i["severity"] == "warning"})

    def test_fuzzy_numeric_anchor_remains_unverified(self):
        r = self.review()
        r["start"].update(raw_time="元丰改制后", precision="fuzzy", earliest_year=1082, latest_year=1082)
        issues = validate_result({"reviews": [r]}, self.bundle)
        self.assertTrue(any(i["code"] == "calendar_unverified" and i["severity"] == "warning" for i in issues))

    def test_validation_does_not_modify_inputs(self):
        result = {"reviews": [self.review()]}
        before = copy.deepcopy((result, self.bundle))
        self.assertEqual(validate_result(result, self.bundle), [])
        self.assertEqual((result, self.bundle), before)


if __name__ == "__main__":
    unittest.main()
