from copy import deepcopy
import json
import unittest

from extraction_agent.v3 import pipeline_v3 as pipe


class Reviewer:
    def __init__(self, edit=lambda rows: rows):
        self.edit = edit
        self.asked = []

    def call_json(self, messages, tag):
        items = json.loads(messages[1]["content"])
        self.asked.extend(items)
        rows = [{"id": i["id"], "choice": 1, "reason": "本句与候选共同记载甲院所置。",
                 "quote": i["quotation"], "anchor": i["choices"][0]["quotation"]} for i in items]
        return {"decisions": self.edit(rows)}


class OccurrenceReviewTests(unittest.TestCase):
    def setUp(self):
        q, a, b = "甲院置北库。", "北库为甲院属库。", "乙院掌北库。"
        self.relation = {"subject": "甲院", "object": "北库", "relation_type": "上下级机构", "quote": q}
        self.compiled = {"entities": [{"title": t, "type": "机构", "quote": q} for t in ("北库", "甲院")],
                         "static_attestations": {"relations_attest": [self.relation]}}
        self.src = [{"entry": {"entry_id": i, "title": "条" + str(i), "full_text": quote},
                     "compiled": self.compiled if i == 1 else {}} for i, quote in enumerate([q, a, b], 1)]
        self.plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": t, "entity_type": "机构", "evidence": [{"entry_id": i, "quotation": s}]}
            for t, i, s in [("甲院北库", 2, a), ("乙院北库", 3, b)]]}]}

    def resolve(self, reviewer=None):
        out, _, _, _ = pipe.resolve_identities(self.src, self.plan, {}, occurrence_runner=reviewer)
        return pipe.prepare_entity_admission(out, {})

    def test_one_question_restores_both_paths_and_replays_without_model(self):
        original, runner = deepcopy(self.src), Reviewer()
        self.assertEqual(self.resolve().stats, {"identity_unresolved": 2})
        result = self.resolve(runner)
        self.assertEqual(len(runner.asked), 1)
        self.assertEqual(result.stats, {})
        row, = result.bundles[0]["compiled"]["static_attestations"]["relations_attest"]
        self.assertEqual(row, {**self.relation, "object": "甲院北库"})
        self.assertEqual(self.src, original)
        self.assertEqual(self.resolve().bundles, result.bundles)
        again = Reviewer(lambda rows: [])
        self.assertEqual(self.resolve(again).bundles, result.bundles)
        self.assertFalse(again.asked)
        self.src[0]["entry"]["full_text"] += "另有一说。"
        self.assertEqual(self.resolve().stats, {"identity_unresolved": 2})

    def test_wrong_or_missing_receipt_keeps_every_dependency_pending(self):
        for edit in (lambda rows: [], lambda rows: rows * 2,
                     lambda rows: [dict(rows[0], quote="非原文引文")],
                     lambda rows: [dict(rows[0], anchor="非候选原文")],
                     lambda rows: [dict(rows[0], id="foreign")],
                     lambda rows: [dict(rows[0], choice=3)],
                     lambda rows: [dict(rows[0], choice=0)]):
            with self.subTest(edit=edit):
                self.assertEqual(self.resolve(Reviewer(edit)).stats, {"identity_unresolved": 2})

    def test_separate_scopes_must_agree_on_one_inventory_identity(self):
        self.compiled["entities"][0]["local_id"] = "L1"
        self.relation.update(local_refs={"object": "L1"}, raw_time="绍兴三年")
        def disagree(rows):
            return [rows[0], dict(rows[1], choice=2, anchor="乙院掌北库。")]
        self.assertEqual(self.resolve(Reviewer(disagree)).stats, {"identity_unresolved": 2})

    def test_two_separate_names_cannot_converge_via_a_third_title(self):
        self.plan["homonym_splits"].append(dict(self.plan["homonym_splits"][0], original_title="甲院"))
        for explicit in (False, True):
            if explicit:
                self.plan["blocked_identity_pairs"] = [{"entity_a": "甲院", "entity_b": "北库"}]
                self.compiled["static_attestations"].clear()
            result = self.resolve(Reviewer())
            self.assertFalse(result.types)
            self.assertEqual(result.stats, {"identity_unresolved": 2 if explicit else 3})

    def test_same_written_mention_cannot_receive_inconsistent_titles(self):
        self.relation.update(era_scope="song", object_type="机构")
        def disagree(rows):
            return [rows[0], dict(rows[1], choice=2, anchor="乙院掌北库。")]
        self.assertEqual(self.resolve(Reviewer(disagree)).stats, {"identity_unresolved": 2})
        retry = Reviewer()
        self.assertEqual(self.resolve(retry).stats, {})
        self.assertEqual(len(retry.asked), 2)

    def test_unaccepted_vote_cannot_revive_without_its_conflicting_peer(self):
        self.relation.update(era_scope="song", object_type="机构")
        self.resolve(Reviewer(lambda rows: [rows[0], dict(rows[1], choice=2, anchor="乙院掌北库。")]))
        self.compiled["static_attestations"].clear()
        self.assertEqual(self.resolve().stats, {"identity_unresolved": 1})

    def test_cocited_era_and_interval_disallow_contradictions(self):
        self.relation.update(era_scope="song", object_type="机构")
        self.assertEqual(self.resolve(Reviewer(lambda rows: [dict(r, era_scope="pre_song") for r in rows])).stats,
                         {"identity_unresolved": 2})
        self.plan["homonym_splits"][0]["splits"][0].update(year_max=940, era_scope="song")
        reviewer = Reviewer(lambda rows: [dict(r, era_scope="song", period_quote=r["quote"], period_fit=True)
                                           for r in rows])
        self.assertEqual(self.resolve(reviewer).stats, {"identity_unresolved": 2})

    def test_attested_song_date_rules_out_pre_song_without_explicit_scope(self):
        quote = "熙宁三年，甲院置北库。"
        self.src[0]["entry"]["full_text"] = quote
        self.relation.update(quote=quote, raw_time="熙宁三年")
        for entity in self.compiled["entities"]:
            entity["quote"] = quote
        wrong = Reviewer(lambda rows: [dict(r, era_scope="pre_song") for r in rows])
        self.assertEqual(self.resolve(wrong).stats, {"identity_unresolved": 2})
        for branch in self.plan["homonym_splits"][0]["splits"]:
            branch["era_scope"] = "pre_song"
        runner = Reviewer()
        self.assertEqual(self.resolve(runner).stats, {"identity_unresolved": 2})
        self.assertFalse(runner.asked)

    def test_undated_branch_needs_local_period_evidence_and_never_acquires_a_date(self):
        self.src[0]["entry"]["full_text"] = "宋初官署。\n甲院置北库。"
        self.plan["homonym_splits"][0]["splits"][0].update(year_max=1082, era_scope="song")
        def answer(quote):
            return Reviewer(lambda rows: [dict(r, period_fit=True, period_quote=quote, era_scope="song")
                                          for r in rows])
        self.assertEqual(self.resolve(answer("宋初官署名。")).stats, {"identity_unresolved": 2})
        result = self.resolve(answer("宋初官署。"))
        self.assertFalse(result.stats)
        self.assertTrue(all(not d["raw_time"] for d in result.bundles[0]["identity_decisions"]))

    def test_paired_headwords_require_the_second_witness(self):
        from extraction_agent.v3.occurrence_review import _valid_choice
        candidate = dict(basis="headword", quotation="北库归属甲院。", paired_source={"quotation":"甲院辖北库。"})
        item = dict(choices=[candidate], quotation="甲院置北库。", attested_years=None, era_scope="")
        reply = dict(choice=1, quote=item["quotation"], anchor=candidate["quotation"], reason="同一所辖")
        self.assertIsNone(_valid_choice(item, reply))
        reply.update(same_identity=True, paired_quote="乙院辖北库。")
        self.assertIsNone(_valid_choice(item, reply))
        reply.update(paired_quote="甲院辖北库。")
        self.assertEqual(_valid_choice(item, reply), candidate)
