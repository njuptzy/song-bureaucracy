"""Exhaustive deterministic verification of ALL 25 subtypes, sub-variants, and epistemic guards in V5."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from extraction_agent.v5.stages.s4_materialize import run_stage4
from vis.backend.evolution_atomic import duty_transfers, read_atomic_operations


class All25SubtypesProjectionTests(unittest.TestCase):
    def _entities(self) -> dict[str, dict]:
        return {
            "e_a": {"id": "e_a", "title": "甲", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
            "e_b": {"id": "e_b", "title": "乙", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
            "e_c": {"id": "e_c", "title": "丙", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
            "e_oa": {"id": "e_oa", "title": "甲官", "entity_class": "office", "type": "官职", "aliases": [], "flags": []},
            "e_ob": {"id": "e_ob", "title": "乙官", "entity_class": "office", "type": "官职", "aliases": [], "flags": []},
            "e_oc": {"id": "e_oc", "title": "丙官", "entity_class": "office", "type": "官职", "aliases": [], "flags": []},
            "e_col": {
                "id": "e_col",
                "title": "甲乙合称",
                "entity_class": "collective",
                "member_type": "机构",
                "type": "机构",
                "aliases": [],
                "flags": [],
            },
        }

    def _materialize(self, *claims: dict) -> tuple[sqlite3.Connection, list[dict], dict]:
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        work = Path(tmp.name)
        entries, aligned = [], []
        for idx, raw in enumerate(claims, 1):
            quote = raw["summary"]
            entries.append({"id": idx, "title": raw["a"], "page": idx, "text": quote, "fields": {}})
            claim = {
                "id": f"c_{idx}",
                "time": "元丰二年",
                "start": 1079,
                "end": 1079,
                "evidence": [{"id": idx, "quote": quote}],
                **raw,
            }
            aligned.append(claim)
        report = run_stage4(entries, {"entities": self._entities(), "aligned_claims": aligned}, work)
        self.assertFalse(any(report["hard_errors"].values()))
        db = sqlite3.connect(work / "final.db")
        self.addCleanup(db.close)
        ops = [json.loads(r[0]) for r in db.execute("SELECT payload_json FROM AtomicOperations ORDER BY id")]
        return db, ops, report

    def test_axis_a_lifecycle_and_epistemic_guards(self):
        # #1 establish + #1 restore + #2 abolish + #11 independent vs unclassified detach
        _, ops, _ = self._materialize(
            {"a": "e_a", "kind": "实体状态", "event_type": "establish", "effect": "activate", "summary": "置甲"},
            {"a": "e_b", "kind": "实体状态", "event_type": "restore", "effect": "activate", "summary": "复置乙"},
            {"a": "e_a", "kind": "实体状态", "event_type": "abolish", "effect": "deactivate", "summary": "罢甲"},
            {"a": "e_a", "b": "e_b", "kind": "上下级机构", "action": "detach", "summary": "乙不隶甲"},
            {"a": "e_a", "b": "e_c", "kind": "上下级机构", "action": "detach", "independent": True, "summary": "丙脱甲独立"},
        )
        self.assertEqual([o["subtype_code"] for o in ops], [1, 1, 2, None, 11])
        self.assertEqual([o["is_restore"] for o in ops[:2]], [False, True])
        self.assertEqual(ops[3]["subtype_label"], "解除隶属")

    def test_axis_a_transforms_3_through_9_and_attest_guard(self):
        cases = [
            (["e_a"], ["e_b"], 3),
            (["e_a"], ["e_b"], 4),
            (["e_a"], ["e_b", "e_c"], 5),
            (["e_oa"], ["e_ob", "e_oc"], 6),
            (["e_a"], ["e_b"], 7),
            (["e_a", "e_b"], ["e_c"], 8),
            (["e_oa", "e_ob"], ["e_oc"], 9),
        ]
        for sources, targets, code in cases:
            with self.subTest(subtype_code=code):
                claims = [
                    {
                        "a": s,
                        "b": t,
                        "kind": "前后演变",
                        "action": "evolve",
                        "event_group": "ev_1",
                        "a_effect": "preserve" if code == 4 else "deactivate",
                        "b_effect": "preserve" if code == 7 else "activate",
                        "summary": f"{s}演变为{t}",
                    }
                    for s in sources
                    for t in targets
                ]
                db, ops, _ = self._materialize(*claims)
                self.assertEqual([o["subtype_code"] for o in ops], [code])
                self.assertEqual(len(ops[0]["evolution_pairs"]), len(claims))
                self.assertEqual(
                    {r[0] for r in db.execute("SELECT quotation FROM Citations WHERE target_table='AtomicOperations'")},
                    {c["summary"] for c in claims},
                )

        # Epistemic guard: b_effect='attest' must NOT fabricate Transform #3/#7.
        db, ops, _ = self._materialize(
            {
                "a": "e_a",
                "b": "e_b",
                "kind": "前后演变",
                "action": "evolve",
                "a_effect": "deactivate",
                "b_effect": "attest",
                "summary": "甲罢归乙，乙始设未详",
            }
        )
        self.assertEqual(ops, [])
        self.assertEqual(db.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='前后演变'").fetchone()[0], 1)

    def test_axis_b_and_c_hierarchy_staffing_and_concurrent(self):
        # #10, #12, #13a, #13b, #18, #19, #20a, #20b, #21, plus collective 统称与实例
        db, ops, report = self._materialize(
            {"a": "e_a", "b": "e_b", "kind": "上下级机构", "action": "attach", "summary": "乙隶甲"},
            {"a": "e_a", "b": "e_b", "kind": "上下级机构", "action": "detach", "event_group": "ev_reparent", "summary": "乙自甲出"},
            {"a": "e_c", "b": "e_b", "kind": "上下级机构", "action": "attach", "event_group": "ev_reparent", "summary": "乙改隶丙"},
            {"a": "e_a", "b": "e_c", "kind": "上下级机构", "action": "attach", "control_mode": "dual", "summary": "甲亦辖丙"},
            {"a": "e_a", "b": "e_c", "kind": "兼管", "action": "assign", "summary": "甲兼管丙"},
            {"a": "e_a", "b": "e_oa", "kind": "编制隶属", "action": "assign", "summary": "甲增置甲官"},
            {"a": "e_a", "b": "e_ob", "kind": "编制隶属", "action": "revoke", "summary": "甲省乙官"},
            {"a": "e_oa", "b": "e_b", "kind": "兼管", "action": "revoke", "summary": "甲官罢兼领乙"},
            {"a": "e_oa", "b": "e_ob", "kind": "官职兼任", "action": "assign", "summary": "甲官兼乙官"},
            {"a": "e_a", "b": "e_oc", "kind": "编制隶属", "action": "revoke", "event_group": "ev_shift", "summary": "甲移丙官"},
            {"a": "e_b", "b": "e_oc", "kind": "编制隶属", "action": "assign", "event_group": "ev_shift", "summary": "丙官改属乙"},
            {"a": "e_col", "b": "e_a", "kind": "统称与实例", "action": "attest", "summary": "甲乙合称包甲"},
        )
        self.assertEqual([o["subtype_code"] for o in ops], [10, 12, 12, 13, 13, 18, 19, 20, 20, 21, 21])
        self.assertEqual(ops[3]["sub_variant"], "13a_multi_parent")
        self.assertEqual(ops[4]["sub_variant"], "13b_concurrent")
        self.assertTrue(ops[7]["sub_variant"].startswith("20a"))
        self.assertEqual(ops[8]["sub_variant"], "20b_concurrent_office")
        # Confirmed #12 reparenting MUST NOT trigger false concurrent_non_dual_parents warning!
        self.assertEqual(report["diagnostic_count"], 0)
        note = db.execute("SELECT identity_note FROM Entities WHERE title='甲乙合称'").fetchone()[0]
        self.assertEqual(note, "collective")

    def test_axis_c_duties_14_through_17_and_reader_compatibility(self):
        # #14, #15a, #15b, #16, #17a, #17b + static shared attest + no false synthesis of unrelated revoke+assign
        db, _, _ = self._materialize(
            {"a": "e_a", "kind": "职事", "action": "revoke", "duty_name": "独立职事", "event_group": "ev_sep", "summary": "甲罢独立职事"},
            {"a": "e_b", "kind": "职事", "action": "assign", "duty_name": "独立职事", "event_group": "ev_sep", "summary": "乙增独立职事"},
            {"a": "e_oa", "kind": "职事", "action": "assign", "duty_name": "官职单方", "summary": "甲官增掌官职单方"},
            {"a": "e_ob", "kind": "职事", "action": "revoke", "duty_name": "官职单方", "summary": "乙官罢掌官职单方"},
            {"a": "e_a", "b": "e_b", "kind": "职事", "action": "transfer", "duty_name": "审核账籍", "duty_category": "财赋", "summary": "审核账籍由甲移乙"},
            {"a": "e_oa", "b": "e_ob", "kind": "职事", "action": "transfer", "duty_name": "勾校钱谷", "summary": "勾校钱谷由甲官移乙官"},
            {"a": "e_a", "b": "e_c", "kind": "职事", "action": "share", "duty_name": "共掌财赋", "summary": "丙加入与甲共掌财赋"},
            {"a": "e_oa", "b": "e_oc", "kind": "职事", "action": "unshare", "duty_name": "共理文书", "summary": "丙官退出与甲官共理文书"},
            {"a": "e_b", "b": "e_c", "kind": "职事", "action": "attest", "duty_name": "静态共掌", "summary": "乙丙共掌静态事务"},
        )
        ops = read_atomic_operations(db)
        flows = list(duty_transfers(ops))
        # Unrelated revoke+assign in ev_sep stay #14/#14; ONLY explicit transfer emits duty_transfers (#15/#17)!
        self.assertEqual(sorted(f["subtypeCode"] for f in flows), [15, 17])
        codes = [o["subtypeCode"] for o in ops]
        self.assertEqual(codes, [14, 14, 16, 16, 15, 15, 17, 17, 15, 17])
        self.assertEqual(ops[-2]["payload"]["sub_variant"], "15b_shared")
        self.assertEqual(ops[-1]["payload"]["sub_variant"], "17b_shared")
        # Static shared attest has event_id IS NULL and is_shared=1 for both holders.
        self.assertEqual(
            db.execute("SELECT COUNT(*) FROM DutyAssignments WHERE event_id IS NULL AND action='attest' AND is_shared=1").fetchone()[0],
            2,
        )
        # Zero bogus Relationships rows for duties!
        self.assertEqual(db.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 0)

    def test_axis_d_attributes_22_through_25(self):
        db, ops, _ = self._materialize(
            {"a": "e_a", "kind": "实体状态", "event_type": "rename", "effect": "preserve", "before": "甲", "after": "甲院", "summary": "甲改名甲院"},
            {"a": "e_oa", "kind": "实体状态", "event_type": "rename", "effect": "preserve", "before": "甲官", "after": "甲使", "summary": "甲官改称甲使"},
            {"a": "e_a", "b": "e_oa", "kind": "编制隶属", "action": "quota_change", "before": "二员", "quota": "三员", "quota_scope": "per_office", "summary": "甲官二员增为三员"},
            {"a": "e_b", "b": "e_ob", "kind": "编制隶属", "action": "quota_change", "before": "无常员", "quota": "一员", "quota_scope": "per_office", "summary": "乙官旧无常员今置一员"},
            {"a": "e_oa", "kind": "实体状态", "event_type": "grade_change", "effect": "preserve", "before": "从五品", "grade": "正五品", "summary": "甲官升正五品"},
            {"a": "e_oa", "kind": "实体状态", "event_type": "nature_change", "effect": "preserve", "before": "寄禄官", "nature": "职事官", "summary": "甲官转职事官"},
        )
        self.assertEqual([o["subtype_code"] for o in ops], [22, 23, 24, 24, 25, 25])
        self.assertEqual([(o["name_before"], o["name_after"]) for o in ops[:2]], [("甲", "甲院"), ("甲官", "甲使")])
        self.assertEqual([o["sub_variant"] for o in ops[2:]], ["24a_count", "24b_mode", "25a_grade", "25b_nature"])
        # Rename emits ZERO Relationships rows; quota_change emits 2 Relationships rows attached to Events.
        self.assertEqual(db.execute("SELECT COUNT(*) FROM Relationships WHERE event_id IS NOT NULL").fetchone()[0], 2)


if __name__ == "__main__":
    unittest.main()
