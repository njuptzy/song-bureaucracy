"""Regression coverage for the production ER application entry points."""

from copy import deepcopy
import json
import unittest

from extraction_agent.v3 import pipeline_v3, scoped_identity


def bundle(entry_id, title, text, entities, *, relations=(), events=()):
    return {
        "entry": {"entry_id": entry_id, "title": title, "page": str(entry_id), "full_text": text},
        "compiled": {"entities": [{"title": title, "type": kind} for title, kind in entities],
                     "static_attestations": {"relations_attest": list(relations)}, "events": list(events)},
    }


def relation(parent, child, quote, relation_type="上下级机构", raw_time=""):
    return {"subject": parent, "object": child, "relation_type": relation_type,
            "raw_time": raw_time, "era_scope": "song", "quote": quote}


def one(b):
    return b["compiled"]["static_attestations"]["relations_attest"][0]


class ScopedIdentityTests(unittest.TestCase):
    def test_review_material_spends_spare_space_on_other_entries_without_losing_the_name(self):
        title = "文书库"
        rows = []
        for i in range(1, 21):
            text = ("序" * 160 if i == 1 else "") + "甲院置文书库。"
            src = bundle(i, title, text, [(title, "机构")])
            src["compiled"]["entities"][0]["quote"] = text
            rows.append(src)
        evidence = pipeline_v3._identity_quotes(rows)[title]
        self.assertGreater(len({row["entry_id"] for row in evidence}), 3)
        self.assertLessEqual(len(json.dumps(evidence, ensure_ascii=False)), 540)
        self.assertEqual(evidence[0]["entry_id"], 1)
        for row in evidence:
            self.assertIn(title, row["quotation"])
            self.assertIn(row["quotation"], rows[row["entry_id"] - 1]["entry"]["full_text"])

    def test_dated_static_and_positive_staffing_event_share_review_key(self):
        when, office = "熙宁三年九月", "检正工房公事"
        qa = f"{when}，甲院工房置{office}。"
        qb = f"{when}，内府工房有{office}。"
        op = {"op": "Assign", "edge_kind": "E_S", "inst": "甲院工房", "office": office}
        ev = {"raw_time": when, "era_scope": "song", "quote": qa, "atomic_ops": [op]}
        a = bundle(1, "甲院工房", qa, [("甲院工房", "机构"), (office, "官职")], events=[ev])
        r = relation("内府工房", office, qb, "编制隶属", when)
        b = bundle(2, office, qb, [("内府工房", "机构"), (office, "官职")], relations=[r])
        entries = {1: a["entry"], 2: b["entry"]}
        self.assertEqual(len(pipeline_v3.build_staffing_identity_candidates([a, b], entries)), 1)
        proof = [{"entry_id": 1, "quotation": qa}, {"entry_id": 2, "quotation": qb}]
        plan = {"stage": "2C", "synonym_merges": [
            {"from_title": "内府工房", "to_title": "甲院工房", "evidence": proof}]}
        out, _, _, _ = pipeline_v3.apply_pass2b_merges([a, b], plan, blocked_pairs=[], extra_aliases=[])
        self.assertEqual(one(out[1])["subject"], "甲院工房")
        op["op"] = "Revoke"
        self.assertEqual(list(scoped_identity.staffing_accounts(a)), [])
        r["edge_action"] = "revoke"
        self.assertEqual(list(scoped_identity.staffing_accounts(b)), [])
        r.update(edge_action="attest", raw_time="绍兴三年九月")
        self.assertEqual(list(scoped_identity.staffing_accounts(b)), [])

    def test_merge_requires_distinct_citations_for_both_names(self):
        first, second = "甲院设北库。", "甲院计用库掌钱帛。"
        src = bundle(7, "甲院", first + second,
                     [("甲院", "机构"), ("北库", "机构"), ("计用库", "机构")],
                     relations=[relation("甲院", "北库", first), relation("甲院", "计用库", second)])
        for quotes, expected in (([first + second] * 2, "北库"), ([first, first + second], "北库"),
                                 ([first, second], "计用库")):
            plan = {"synonym_merges": [{"from_title": "北库", "to_title": "计用库",
                                         "evidence": [{"entry_id": 7, "quotation": q} for q in quotes]}]}
            out, _, _, _ = pipeline_v3.apply_er_plan([src], plan)
            self.assertEqual(one(out[0])["object"], expected)

    def test_short_merge_proof_restores_only_its_own_occurrence(self):
        short, other = "甲院置北库。", "后甲院复置北库。"
        full, target = "绍兴三年，" + short, "计用库为甲院所辖。"
        src = bundle(7, "甲院", full + other, [("甲院", "机构"), ("北库", "机构")],
                     relations=[relation("甲院", "北库", full), relation("甲院", "北库", other)])
        src["compiled"]["entities"][1]["quote"] = short
        dst = bundle(8, "计用库", target, [("计用库", "机构")])
        dst["compiled"]["entities"][0]["quote"] = target
        proof = [{"entry_id": 7, "quotation": short}, {"entry_id": 8, "quotation": target}]
        plan = {"synonym_merges": [{"from_title": "北库", "to_title": "计用库", "evidence": proof}]}
        out, _, _, _ = pipeline_v3.apply_er_plan([src, dst], plan)
        admission = pipeline_v3.prepare_entity_admission(out, {})
        self.assertEqual(one(admission.bundles[0])["object"], "计用库")
        self.assertEqual(one(admission.bundles[0])["quote"], full)
        held, = admission.decisions
        self.assertEqual((held["reason"], held["quotation"]), ("identity_reference_unresolved", other))
        self.assertEqual(held["declarations"][0]["type"], "机构")
        self.assertNotIn("北库", admission.types)

    def test_explicit_split_evidence_is_not_overridden_by_role_labels(self):
        a, b = "甲院置检校一人。", "乙院置检校一人。"
        raw = bundle(7, "检校", a + b, [("检校", "官职"), ("甲院", "机构"), ("乙院", "机构")],
                     relations=[relation("甲院", "检校", a, "编制隶属"),
                                relation("乙院", "检校", b, "编制隶属")])
        branches = [
            {"new_title": "检校(寄禄官)", "evidence": [{"entry_id": 7, "quotation": a}]},
            {"new_title": "检校(职事官)", "evidence": [{"entry_id": 7, "quotation": b}]},
        ]
        plan = {"homonym_splits": [{"original_title": "检校", "splits": branches}]}
        out, _, _, _ = pipeline_v3.apply_er_plan([raw], plan)
        self.assertEqual([r["object"] for r in out[0]["compiled"]["static_attestations"]["relations_attest"]],
                         ["检校(寄禄官)", "检校(职事官)"])
        branches[0].update(evidence=[{"entry_id": 7, "quotation": "这句话不在原文里。"}],
                           match_entry_ids=[7], match_keywords=["甲院"])
        out, _, _, _ = pipeline_v3.apply_er_plan([raw], plan)
        self.assertIn("待考", one(out[0])["object"])

    def test_two_occurrences_in_same_entry_and_attested_staffing_keep_distinct_rooms(self):
        chancellery = "制敕院共分五正房：孔目房，吏房，户房，兵礼房，刑房"
        censorate = "宋察院下辖院杂司及兵房、吏房、户房、礼房四房。"
        staffing = "兵房、吏房、户房、礼房逐房各置副承旨一人"
        evidence = [
            bundle(746, "制敕院", chancellery, [("制敕院", "机构"), ("户房", "机构")],
                   relations=[relation("制敕院", "户房", chancellery)]),
            bundle(751, "制敕院户房", "中书门下办事机构名。", [("制敕院户房", "机构")]),
            bundle(3358, "察院", censorate, [("户房", "机构"), ("察院", "机构")],
                   relations=[relation("察院", "户房", censorate)]),
            bundle(3362, "察院逐房副承旨", staffing, [("户房", "机构"), ("察院逐房副承旨", "官职")],
                   relations=[relation("户房", "察院逐房副承旨", staffing, "编制隶属")]),
            bundle(9, "诸房", chancellery + "\n" + censorate, [("户房", "机构"), ("制敕院", "机构"), ("察院", "机构")],
                   relations=[relation("制敕院", "户房", chancellery), relation("察院", "户房", censorate)]),
        ]
        plan = {
            "synonym_merges": [{"from_title": "户房", "to_title": "制敕院户房", "reason": "词形相近"}],
            "homonym_splits": [{"original_title": "户房", "splits": [
                {"new_title": "制敕院户房", "evidence": [
                    {"entry_id": i, "quotation": chancellery} for i in (746, 9)]},
                {"new_title": "户房(察院)", "evidence": [
                    {"entry_id": 3358, "quotation": censorate}, {"entry_id": 9, "quotation": censorate},
                    {"entry_id": 3362, "quotation": staffing}]},
            ]}],
        }
        original = deepcopy(evidence)
        out, blocked, _, aliases = pipeline_v3.apply_er_plan(evidence, plan)
        self.assertEqual(evidence, original)
        self.assertEqual(one(out[0])["object"], "制敕院户房")
        self.assertEqual(one(out[2])["object"], "户房(察院)")
        self.assertEqual(one(out[3])["subject"], "户房(察院)")
        self.assertEqual({r["object"] for r in out[4]["compiled"]["static_attestations"]["relations_attest"]},
                         {"制敕院户房", "户房(察院)"})
        decisions = {tuple(v["path"]): v for v in out[4]["identity_decisions"]}
        self.assertTrue(decisions["entities", 0, "title"]["requires_resolution"])
        for index, quote in enumerate((chancellery, censorate)):
            chosen = decisions["static_attestations", "relations_attest", index, "object"]
            self.assertEqual(chosen["status"], "resolved")
            self.assertEqual(chosen["original_name"], "户房")
            self.assertEqual(chosen["evidence"], [{"entry_id": 9, "page": "9", "quotation": quote}])
        cross_block = {"synonym_merges": [{"from_title": "户房(察院)", "to_title": "制敕院户房"}]}
        again, _, _, stats = pipeline_v3.apply_pass2b_merges(
            out, cross_block, blocked_pairs=blocked, extra_aliases=aliases,
            protected_split_groups=[set(g) for g in plan["surviving_split_groups"]],
        )
        self.assertEqual(stats["accepted"], 0)
        self.assertEqual(one(again[3])["subject"], "户房(察院)")

    def test_same_parent_verified_locally_and_unrelated_occurrence_stays_unmerged(self):
        parent_quote = "甲院置档案房。"
        full_quote = "甲院档案房属甲院。"
        other_quote = "乙院另有档案房。"
        inputs = [
            bundle(1, "甲院", parent_quote, [("甲院", "机构"), ("档案房", "机构")],
                   relations=[relation("甲院", "档案房", parent_quote)]),
            bundle(2, "甲院档案房", full_quote, [("甲院", "机构"), ("甲院档案房", "机构")],
                   relations=[relation("甲院", "甲院档案房", full_quote)]),
            bundle(3, "乙院", other_quote, [("乙院", "机构"), ("档案房", "机构")],
                   relations=[relation("乙院", "档案房", other_quote)]),
        ]
        plan = {"synonym_merges": [{"from_title": "档案房", "to_title": "甲院档案房"}]}
        out, _, _, stats = pipeline_v3.apply_pass2b_merges(inputs, plan, blocked_pairs=[], extra_aliases=[])
        self.assertEqual(one(out[0])["object"], "甲院档案房")
        self.assertIn("待考", one(out[2])["object"])
        self.assertTrue(out[2]["identity_decisions"][-1]["requires_resolution"])
        self.assertEqual(stats["accepted"], 1)

    def test_same_parent_cannot_flatten_periods_or_select_unmatched_first_branch(self):
        rows = [
            ("熙宁三年", "熙宁三年甲院置文书库。"),
            ("绍兴三年", "绍兴三年甲院置文书库。"),
            ("", "甲院有文书库。"),
        ]
        original = bundle(1, "甲院", "\n".join(q for _, q in rows), [("甲院", "机构"), ("文书库", "机构")],
                          relations=[relation("甲院", "文书库", q, raw_time=t) for t, q in rows])
        rules = [{"new_title": "文书库(北宋)", "year_min": 960, "year_max": 1126},
                 {"new_title": "文书库(南宋)", "year_min": 1127, "year_max": 1279}]
        for branches in (rules, list(reversed(rules))):
            with self.subTest(branches=branches):
                plan = {"homonym_splits": [{"original_title": "文书库", "splits": branches}]}
                out, _, _, _ = pipeline_v3.apply_er_plan([original], plan)
                relations = out[0]["compiled"]["static_attestations"]["relations_attest"]
                self.assertEqual([row["object"] for row in relations[:2]], ["文书库(北宋)", "文书库(南宋)"])
                self.assertIn("待考", relations[2]["object"])
                self.assertEqual(plan["pruned_singleton_splits"], [])

    def test_supported_model_label_is_shared_by_declaration_and_references(self):
        short = "北库专贮钱帛"
        full = f"甲院设北库，{short}。"
        other = "乙院北库掌籍册。"
        inputs = [
            bundle(1, "甲院", full, [("甲院", "机构"), ("北库", "机构")],
                   relations=[relation("甲院", "北库", quote) for quote in (full, short)]),
            bundle(2, "乙院", other, [("乙院", "机构"), ("北库", "机构")],
                   relations=[relation("乙院", "北库", other)]),
        ]
        inputs[0]["compiled"]["entities"][1]["quote"] = full
        plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": "计用库", "evidence": [{"entry_id": 1, "quotation": full}]},
            {"new_title": "簿籍库", "evidence": [{"entry_id": 2, "quotation": other}]},
        ]}]}
        out, _, _, _ = pipeline_v3.apply_er_plan(inputs, plan)
        self.assertEqual(out[0]["compiled"]["entities"][1]["title"], "计用库")
        self.assertEqual([r["object"] for r in out[0]["compiled"]["static_attestations"]["relations_attest"]],
                         ["计用库", "计用库"])
        self.assertEqual(one(out[1])["object"], "簿籍库")
        narrower = next(d for d in out[0]["identity_decisions"]
                        if d["path"] == ["static_attestations", "relations_attest", 1, "object"])
        self.assertEqual(narrower["evidence"][0]["quotation"], short)

    def test_short_split_proof_only_covers_one_unambiguous_occurrence(self):
        short = "甲院置文书库。"
        long = "熙宁三年，" + short
        other = "乙院有文书库。"
        for quoted, text, proof_id, proof, expected in (
                (long, long + other, 7, short, True),
                (long, long + short, 7, short, False),
                (long + other, long + other, 7, short, False),
                (long, long, 8, short, False),
                (long, long, 7, "甲院建文书库。", False),
                (long, long, 7, "熙宁三年", False)):
            with self.subTest(text=text, quoted=quoted, proof=proof, proof_id=proof_id):
                src = bundle(7, "甲院", text, [("甲院", "机构"), ("文书库", "机构")],
                             relations=[relation("甲院", "文书库", quoted)])
                src["compiled"]["entities"][1]["quote"] = short
                rule = {"new_title": "甲院文书库", "evidence": [{"entry_id": proof_id, "quotation": proof}]}
                plan = {"homonym_splits": [{"original_title": "文书库", "splits": [rule]}]}
                out, _, _, _ = pipeline_v3.apply_er_plan([src], plan)
                if expected:
                    self.assertEqual(one(out[0])["object"], "甲院文书库")
                    self.assertEqual(out[0]["identity_decisions"][-1]["evidence"][0]["quotation"], quoted)
                else:
                    self.assertIn("待考", one(out[0])["object"])

    def test_declaration_may_check_single_cocited_scope_but_never_acquires_a_date(self):
        quote = "熙宁三年，甲院置文书库。"
        rule = {"new_title": "甲院文书库", "era_scope": "song", "year_min": 1068, "year_max": 1077,
                "evidence": [{"entry_id": 7, "quotation": quote}]}
        for declaration_quote, ref, times, expected in (
                (quote, "L1", ["熙宁三年"], True),
                (quote, "L2", ["熙宁三年"], False),
                (quote, "L1", ["熙宁三年", "绍兴三年"], False),
                ("甲院置文书库。", "L1", ["熙宁三年"], False),
                ("甲院建文书库。", "L1", ["熙宁三年"], False)):
            with self.subTest(quoted=declaration_quote, ref=ref, times=times):
                facts = [dict(relation("甲院", "文书库", quote, raw_time=t), local_refs={"object": ref})
                         for t in times]
                src = bundle(7, "甲院", quote, [("甲院", "机构"), ("文书库", "机构")], relations=facts)
                src["compiled"]["entities"][1].update(quote=declaration_quote, local_id="L1")
                plan = {"homonym_splits": [{"original_title": "文书库", "splits": [rule]}]}
                out, _, _, _ = pipeline_v3.apply_er_plan([src], plan)
                declaration = out[0]["compiled"]["entities"][1]
                self.assertNotIn("raw_time", declaration)
                self.assertEqual(out[0]["identity_decisions"][0]["raw_time"], "")
                if expected:
                    self.assertEqual(declaration["title"], "甲院文书库")
                else:
                    self.assertIn("待考", declaration["title"])

    def test_incompatible_model_labels_in_one_scope_are_held(self):
        quotes = ["甲院北库掌钱帛。", "甲院北库掌籍册。"]
        inputs = [bundle(1, "甲院", "\n".join(quotes), [("甲院", "机构"), ("北库", "机构")],
                         relations=[relation("甲院", "北库", quote) for quote in quotes])]
        inputs[0]["compiled"]["entities"][1]["quote"] = quotes[0]
        plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": "计用库", "match_keywords": ["钱帛"]},
            {"new_title": "簿籍库", "match_keywords": ["籍册"]},
        ]}]}
        out, _, _, _ = pipeline_v3.apply_er_plan(inputs, plan)
        decisions = out[0]["identity_decisions"]
        self.assertEqual(len(decisions), 3)
        for decision in decisions:
            self.assertEqual(decision["status"], "unresolved")
            self.assertTrue(decision["requires_resolution"])
        self.assertEqual([d["evidence"][0]["quotation"] for d in decisions], [quotes[0], *quotes])

    def test_verified_staffing_uses_only_cited_occurrence_and_keeps_its_evidence(self):
        a = "熙宁三年九月，甲院工房创置检正工房公事二员。"
        b = "熙宁三年九月，内府工房创置检正工房公事二员。"
        later = "绍兴三年九月，内府工房另置检正工房公事一员。"
        bridge = "内府各房统于甲院，甲院工房亦称内府工房。"

        def event(when, institution, quote):
            return {"raw_time": when, "era_scope": "song", "quote": quote,
                    "atomic_ops": [{"op": "Assign", "edge_kind": "E_S",
                                    "inst": institution, "office": "检正工房公事"}]}

        source = [
            bundle(1, "甲院工房", a, [("甲院工房", "机构"), ("检正工房公事", "官职")],
                   events=[event("熙宁三年九月", "甲院工房", a)]),
            bundle(2, "检正工房公事", b + "\n" + later, [("内府工房", "机构"), ("检正工房公事", "官职")],
                   events=[event("熙宁三年九月", "内府工房", b), event("绍兴三年九月", "内府工房", later)]),
            bundle(3, "甲院", bridge, [("甲院", "机构")]),
        ]
        proof = [{"entry_id": eid, "quotation": quote} for eid, quote in enumerate((a, b, bridge), 1)]
        for cited in (proof[:1], proof):
            out, _, _, _ = pipeline_v3.apply_pass2b_merges(
                source, {"stage": "2C", "synonym_merges": [
                    {"from_title": "内府工房", "to_title": "甲院工房", "evidence": cited}
                ]}, blocked_pairs=[], extra_aliases=[],
            )
            events = out[1]["compiled"]["events"]
            self.assertEqual(events[0]["atomic_ops"][0]["inst"], "甲院工房" if cited == proof else "内府工房")
            self.assertEqual(events[1]["atomic_ops"][0]["inst"], "内府工房")
            if cited == proof:
                decision = next(d for d in out[1]["identity_decisions"] if d["path"] == ["events", 0, "atomic_ops", 0, "inst"])
                self.assertEqual({i["entry_id"] for i in decision["evidence"]}, {1, 2, 3})

    def test_scope_and_relation_validate_types_within_the_same_entry(self):
        when, quote = "熙宁三年", "熙宁三年甲院置文书库。"
        static = relation("甲院", "文书库", quote, raw_time=when)
        typed = {**static, "subject_type": "机构", "object_type": "机构"}
        wrong = {**typed, "object_type": "官职"}
        mixed = [("甲院", "机构"), ("文书库", "机构"), ("文书库", "官职")]
        inputs = [
            bundle(1, "甲院", quote, [("甲院", "机构")], relations=[static]),
            bundle(2, "甲院", quote, [], relations=[typed]),
            bundle(3, "甲院", quote, [], relations=[wrong]),
            bundle(4, "甲院", quote, mixed, relations=[static, typed]),
            bundle(5, "甲院", quote, [("甲院", "机构"), ("文书库", "官职")], relations=[typed]),
        ]
        rules = {"homonym_splits": [{"original_title": "文书库", "splits": [
            {"new_title": "文书库(北宋)", "scope_tag": "机构", "year_max": 1126},
            {"new_title": "文书库(南宋)", "scope_tag": "机构", "year_min": 1127},
        ]}]}
        out, _, _, _ = pipeline_v3.apply_er_plan(inputs, rules)
        for index in (0, 2, 3, 4):
            self.assertIn("待考", one(out[index])["object"])
        self.assertEqual(one(out[1])["object"], "文书库(北宋)")
        self.assertEqual(out[3]["compiled"]["static_attestations"]["relations_attest"][1]["object"], "文书库(北宋)")
        self.assertEqual(one(out[2])["object_type"], "官职")
        self.assertEqual(out[3]["compiled"]["entities"][2]["type"], "官职")

    def test_profiles_preserve_conflicting_claims_from_an_incompatible_relation(self):
        quote = "甲院置档案房和文书库。"
        relations = [
            relation("甲院", "档案房", quote),
            {**relation("甲院", "文书库", quote), "subject_type": "机构", "object_type": "官职"},
            {**relation("甲院", "审书库", quote), "subject_type": "机构", "object_type": "机构"},
        ]
        source = bundle(1, "甲院", quote, [("文书库", "机构")], relations=relations)
        profiles, _ = pipeline_v3._collect_pass2b_profiles([source])
        self.assertEqual(profiles["档案房"]["type"], "")
        self.assertEqual(profiles["文书库"]["type"], "")
        self.assertEqual(profiles["文书库"]["type_claims"], ["官职", "机构"])
        self.assertEqual(profiles["审书库"]["type"], "机构")


if __name__ == "__main__":
    unittest.main()
