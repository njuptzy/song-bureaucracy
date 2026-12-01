"""Offline unit tests for batch_judge_atomic_changes.py (0 real LLM calls)."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import batch_judge_atomic_changes as A  # noqa: E402


class TestAtomicDerivation(unittest.TestCase):
    def test_strict_matches_focal_avoids_parent_child_bleed(self) -> None:
        self.assertFalse(A.strict_matches_focal("兵部司", "尚书省兵部"))
        self.assertTrue(A.strict_matches_focal("兵部", "尚书省兵部"))
        self.assertTrue(A.strict_matches_focal("河西房", "枢密院河西房"))
        self.assertFalse(A.strict_matches_focal("银台司封驳房", "给事中"))
        self.assertFalse(A.strict_matches_focal("殿中省六尚局", "太官令"))
        self.assertTrue(A.strict_matches_focal("八作司", "东、西八作司"))

    def test_companion_isolation_and_lifecycle_protection(self) -> None:
        parsed = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "focal_duty_state": "full",
            "axis_a": [{"op": "Remove", "entity_type": "institution", "sources": ["银台司封驳房"], "targets": []}],
            "axis_b": [],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_D", "holder": "银台司封驳房", "duty": "门下封驳公事", "duty_scope_change": "transfer"},
                {"op": "Assign", "edge_type": "E_D", "holder": "给事中", "duty": "门下封驳公事", "duty_scope_change": "transfer"},
            ],
            "axis_d": [],
            "quotes": ["元丰五年六月二十五日罢银台司封驳房归给事中"],
        }
        res = A.derive_subtypes_for_timepoint(
            parsed,
            focal_title="给事中",
            focal_type="官职",
            haystacks=["②元丰五年六月二十五日罢银台司封驳房归给事中"],
        )
        self.assertEqual(res["focal_subtypes"], ["官职职责变更"])
        self.assertEqual(res["suggested_event_type"], "duty_transfer")
        self.assertEqual(res["suggested_lifecycle_effect"], "attest")
        self.assertEqual(res["suggested_duty_state"], "full")
        self.assertEqual(len(res["companion_ops"]), 1)

    def test_duty_transfer_blocks_false_deactivate(self) -> None:
        parsed = {
            "status": "song_change",
            "focal_lifecycle_effect": "deactivate",
            "axis_a": [], "axis_b": [],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_D", "holder": "太仆寺", "duty": "京师外马政", "duty_scope_change": "transfer"},
                {"op": "Assign", "edge_type": "E_D", "holder": "枢密院", "duty": "京师外马政", "duty_scope_change": "transfer"},
            ],
            "axis_d": [],
            "quotes": ["太仆寺所掌之京师外马政、车舆事，拨归枢密院与尚书驾部"],
        }
        res = A.derive_subtypes_for_timepoint(
            parsed,
            focal_title="太仆寺",
            focal_type="机构",
            haystacks=["崇宁二年，太仆寺所掌之京师外马政、车舆事，拨归枢密院与尚书驾部"],
        )
        self.assertEqual(res["focal_subtypes"], ["职事转出"])
        self.assertEqual(res["suggested_lifecycle_effect"], "attest")
        self.assertIn("LIFECYCLE_BLOCKED_FALSE_DEACTIVATE", res["consistency_warnings"])

    def test_pre_song_preserves_event_type_while_unimplemented_ignores(self) -> None:
        p_pre = {
            "status": "non_change",
            "non_change_reason": "pre_song",
            "focal_lifecycle_effect": "activate",
            "axis_a": [], "axis_b": [], "axis_c": [], "axis_d": [],
            "quotes": ["太仆寺始置于北齐"],
        }
        r_pre = A.derive_subtypes_for_timepoint(
            p_pre, focal_title="太仆寺", focal_type="机构", haystacks=["太仆寺始置于北齐"],
            old_event_type="establish", old_lifecycle_effect="activate",
        )
        self.assertEqual(r_pre["focal_subtypes"], ["非变化"])
        self.assertEqual(r_pre["suggested_event_type"], "establish")
        self.assertEqual(r_pre["suggested_lifecycle_effect"], "activate")

        p_prop = {
            "status": "non_change",
            "non_change_reason": "unimplemented_proposal",
            "focal_lifecycle_effect": "ignore",
            "axis_a": [], "axis_b": [], "axis_c": [], "axis_d": [],
            "quotes": ["元祐六年始建造专门宗学,及竣工,赐蔡确家"],
        }
        r_prop = A.derive_subtypes_for_timepoint(
            p_prop, focal_title="宗子学", focal_type="机构", haystacks=["元祐六年始建造专门宗学,及竣工,赐蔡确家"],
            old_event_type="establish", old_lifecycle_effect="activate",
        )
        self.assertEqual(r_prop["focal_subtypes"], ["非变化"])
        self.assertEqual(r_prop["suggested_event_type"], "record")
        self.assertEqual(r_prop["suggested_lifecycle_effect"], "ignore")

    def test_nominal_empty_shell_sets_duty_state(self) -> None:
        parsed = {
            "status": "nominal_state",
            "nominal_empty_shell": True,
            "focal_lifecycle_effect": "attest",
            "focal_duty_state": "residual",
            "axis_a": [], "axis_b": [], "axis_c": [], "axis_d": [],
            "quotes": ["宋前期名存实亡，为挂牌机构"],
        }
        res = A.derive_subtypes_for_timepoint(
            parsed, focal_title="门下省", focal_type="机构", haystacks=["宋前期名存实亡，为挂牌机构"],
        )
        self.assertEqual(res["focal_subtypes"], ["名存实废"])
        self.assertEqual(res["suggested_event_type"], "record")
        self.assertEqual(res["suggested_lifecycle_effect"], "attest")
        self.assertEqual(res["suggested_duty_state"], "residual")

    def test_relation_derivation_and_subtype(self) -> None:
        parsed = {
            "status": "song_change",
            "axis_a": [
                {"op": "Merge", "entity_type": "institution", "sources": ["提举常平司"], "targets": ["提举茶盐司"], "merge_target_existed": True, "source_continues": False},
            ],
            "axis_b": [], "axis_c": [],
            "axis_d": [{"op": "Rename", "entity_type": "institution", "target": "提举茶盐司", "attr": "name", "from_val": "提举茶盐司", "to_val": "提举常平茶盐司"}],
            "quotes": ["诸路提举常平并入茶盐司，通置提举常平茶盐司"],
        }
        res = A.derive_subtypes_for_relation(
            parsed,
            source_title="提举常平司",
            target_title="提举常平茶盐司",
            haystacks=["南宋绍兴五年闰二月十二日，诸路提举常平并入茶盐司，通置提举常平茶盐司。"],
        )
        self.assertEqual(res["focal_subtypes"], ["并入既有机构", "改名"])
        self.assertEqual(res["suggested_relation_subtype"], "演变·并入")

    def test_v23_long_name_parent_axis_b_and_multi_office_remove(self) -> None:
        # 1. Long compound name overlap (T13037)
        self.assertTrue(
            A.strict_matches_focal(
                "提举陕西买马监牧司兼同提举成都府利州秦凤熙河等路茶场司",
                "都大提举成都府、利州、陕西等路茶事司兼提举陕西买马、监牧司",
            )
        )
        # 2. Parent perspective Axis B fallback (T1324 驾部司 receiving 提点左厢诸监司)
        p_parent = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "axis_a": [],
            "axis_b": [
                {"op": "Detach", "edge_scope": "inst_to_inst", "parent": "群牧司", "child": "提点左厢诸监司"},
                {"op": "Attach", "edge_scope": "inst_to_inst", "parent": "驾部司", "child": "提点左厢诸监司"},
            ],
            "axis_c": [], "axis_d": [],
            "quotes": ["提点左厢诸监司先后隶群牧司、驾部司"],
        }
        r_parent = A.derive_subtypes_for_timepoint(
            p_parent, focal_title="驾部司", focal_type="机构", haystacks=["提点左厢诸监司先后隶群牧司、驾部司"],
        )
        self.assertEqual(r_parent["focal_subtypes"], ["改隶"])

        # 3. Multi-office Remove + unrelated concurrent office (T17619 临安府) must keep 省罢职位
        p_linan = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "axis_a": [
                {"op": "Add", "entity_type": "office", "sources": [], "targets": ["少尹", "判官", "推官"]},
                {"op": "Remove", "entity_type": "office", "sources": ["知府", "通判", "裁判"], "targets": []},
            ],
            "axis_b": [],
            "axis_c": [
                {"op": "Assign", "edge_type": "E_S", "institution": "临安府", "office": "临安府尹", "binding_mode": "concurrent"},
            ],
            "axis_d": [],
            "quotes": ["皇太子领临安府尹，置少尹、判官、推官，罢知府、通判、裁判"],
        }
        r_linan = A.derive_subtypes_for_timepoint(
            p_linan, focal_title="临安府", focal_type="机构",
            haystacks=["皇太子领临安府尹，置少尹、判官、推官，罢知府、通判、裁判"],
        )
        self.assertIn("增置职位", r_linan["focal_subtypes"])
        self.assertIn("省罢职位", r_linan["focal_subtypes"])

    def test_open_output_db_schema(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = A.open_output_db(Path(tmp) / "sidecar.db")
            tp_cols = {r[1] for r in conn.execute("PRAGMA table_info(TimepointJudgments)")}
            rel_cols = {r[1] for r in conn.execute("PRAGMA table_info(RelationJudgments)")}
            conn.close()
            for col in ("suggested_event_type", "suggested_lifecycle_effect", "suggested_duty_state", "non_change_reason"):
                self.assertIn(col, tp_cols)
            self.assertIn("suggested_relation_subtype", rel_cols)


if __name__ == "__main__":
    unittest.main()
