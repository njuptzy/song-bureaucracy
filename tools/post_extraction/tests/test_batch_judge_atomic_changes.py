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
        # 单向方位/副贰前缀不能与无前缀本体混淆，但并举词条可匹配任一分项
        self.assertFalse(A.strict_matches_focal("中大夫", "右中大夫"))
        self.assertFalse(A.strict_matches_focal("左朝散大夫", "朝散大夫"))
        self.assertFalse(A.strict_matches_focal("东八作司", "八作司"))
        self.assertTrue(A.strict_matches_focal("左丞相", "左、右丞相"))
        self.assertTrue(A.strict_matches_focal("右千牛卫中郎将", "左、右千牛卫中郎将"))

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
        self.assertEqual(res["focal_subtypes"], ["官职职事移交与共掌"])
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
        self.assertEqual(res["focal_subtypes"], ["机构职事移交与共掌"])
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
        self.assertEqual(res["focal_subtypes"], ["并入既有机构", "机构改名"])
        self.assertEqual(res["suggested_relation_subtype"], "演变·并入")

    def test_v25_official_fixes_split_merge_deactivate_and_concurrent(self) -> None:
        # 1. Right/Left split/merge must allow deactivate on the dissolved office (T14009 / T14072)
        p_merge = {
            "status": "song_change",
            "focal_lifecycle_effect": "deactivate",
            "axis_a": [
                {"op": "Merge", "entity_type": "office", "sources": ["左中大夫", "右中大夫"], "targets": ["中大夫"], "merge_target_existed": False, "source_continues": False},
            ],
            "axis_b": [], "axis_c": [], "axis_d": [],
            "quotes": ["淳熙元年三月复罢分左、右"],
        }
        r_merge = A.derive_subtypes_for_timepoint(
            p_merge, focal_title="右中大夫", focal_type="官职", haystacks=["淳熙元年三月复罢分左、右"],
        )
        self.assertEqual(r_merge["focal_subtypes"], ["职位合并"])
        self.assertEqual(r_merge["suggested_lifecycle_effect"], "deactivate")

        # 2. Official established alongside institution creation (T3297)
        p_off_add = {
            "status": "song_change",
            "focal_lifecycle_effect": "activate",
            "axis_a": [{"op": "Add", "entity_type": "institution", "sources": [], "targets": ["制造御前军器局"], "is_restore": False}],
            "axis_b": [], "axis_c": [], "axis_d": [],
            "quotes": ["绍兴七年（1137）正月一日始置"],
        }
        r_off_add = A.derive_subtypes_for_timepoint(
            p_off_add, focal_title="制造御前军器局提辖官", focal_type="官职", haystacks=["绍兴七年（1137）正月一日始置"],
        )
        self.assertEqual(r_off_add["focal_subtypes"], ["始置"])
        self.assertEqual(r_off_add["suggested_lifecycle_effect"], "activate")

        # 3. Official-to-official concurrent E_S via holder (T2243)
        p_conc = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "axis_a": [], "axis_b": [],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_S", "institution": "", "office": "中书侍郎", "holder": "尚书省右仆射", "holder_type": "office", "binding_mode": "concurrent"},
                {"op": "Assign", "edge_type": "E_S", "institution": "", "office": "同中书门下平章事", "holder": "尚书省右仆射", "holder_type": "office", "binding_mode": "concurrent"},
            ],
            "axis_d": [],
            "quotes": ["南宋建炎三年，以尚书右仆射、同中书门下平章事为右相"],
        }
        r_conc = A.derive_subtypes_for_timepoint(
            p_conc, focal_title="尚书省右仆射", focal_type="官职", haystacks=["南宋建炎三年，以尚书右仆射、同中书门下平章事为右相"],
        )
        self.assertEqual(r_conc["focal_subtypes"], ["官职兼领与复专"])

        # 4. Exact 32 canonical subtypes + 1 orthogonal state
        self.assertEqual(sum(len(sts) for _, sts in A.CHANGE_GROUPS_32), 32)
        self.assertEqual(len(A.CANONICAL_32), 33)

        # 5. Compound concurrent title Rename (少宰兼中书侍郎 ↔ 少宰) + 3-char classic verbatim quote (宋初置。)
        self.assertTrue(A.strict_matches_focal("少宰", "少宰兼中书侍郎"))
        self.assertTrue(A.strict_matches_focal("同知三省枢密院事", "同知三省、枢密院"))
        _, ok3 = A.verify_quotes(["宋初置。"], ["北宋初置。"])
        self.assertTrue(ok3)

        # 6. Relation Remove+Add fallback → 职位改置; E_S concurrent → 官职兼领与复专
        r_conv = A.derive_subtypes_for_relation(
            {
                "status": "song_change",
                "axis_a": [
                    {"op": "Remove", "entity_type": "office", "sources": ["尚书左丞"], "targets": []},
                    {"op": "Add", "entity_type": "office", "sources": [], "targets": ["参知政事"]},
                ],
                "axis_b": [], "axis_c": [], "axis_d": [],
                "quotes": ["罢尚书左丞，复置参知政事"],
            },
            source_title="尚书左丞", target_title="参知政事",
            haystacks=["罢尚书左丞，复置参知政事"], entity_type="官职",
        )
        self.assertEqual(r_conv["focal_subtypes"], ["职位改置"])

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

    def test_cross_ref_titles_expansion(self) -> None:
        dict_index = {
            "尚书省右丞": [("15", "沿革同左丞，见“尚书省左丞”条。", "")],
            "尚书省左丞": [("14", "元丰改制，升为执政官。", "")],
            "左拾遗": [("88", "参“中书省·右拾遗”条。", "")],
            "右拾遗": [("89", "端拱元年改称右正言。", "")],
        }
        refs = A.extract_cross_ref_titles(
            ["《尚书省右丞》（第15页）沿革同左丞。"],
            dict_index,
            focal_titles=("尚书省右丞",),
            existing_titles={"尚书省右丞"},
        )
        self.assertEqual(refs, ["尚书省左丞"])

        refs2 = A.extract_cross_ref_titles(
            ["《左拾遗》（第88页）参“中书省·右拾遗”条。"],
            dict_index,
            focal_titles=("左拾遗",),
            existing_titles={"左拾遗"},
        )
        self.assertEqual(refs2, ["右拾遗"])

        tp = {
            "id": 91, "entity_id": 1, "title": "尚书省右丞", "entity_type": "官职",
            "time": "元丰五年", "event": "沿革同左丞", "citations": [], "timeline_context": [], "relations": [],
        }
        msgs, hays = A.build_tp_messages(tp, dict_index)
        self.assertIn("元丰改制，升为执政官", msgs[1]["content"])
        self.assertIn("元丰改制，升为执政官", hays[0])

    def test_open_output_db_schema(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            conn = A.open_output_db(Path(tmp) / "sidecar.db")
            tp_cols = {r[1] for r in conn.execute("PRAGMA table_info(TimepointJudgments)")}
            rel_cols = {r[1] for r in conn.execute("PRAGMA table_info(RelationJudgments)")}
            conn.close()
            for col in ("suggested_event_type", "suggested_lifecycle_effect", "suggested_duty_state", "non_change_reason"):
                self.assertIn(col, tp_cols)
            self.assertIn("suggested_relation_subtype", rel_cols)

    def test_prevent_companion_rename_bleed_on_relations_and_timepoints(self) -> None:
        # 1. R14456: 御药院 -> 尚药局 伴随 Rename(御药院->内药局) 不得误标为 演变·改称
        p_r14456 = {
            "status": "song_change",
            "axis_a": [], "axis_b": [],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_D", "holder": "御药院", "duty": "供御汤药事", "duty_scope_change": "transfer"},
                {"op": "Assign", "edge_type": "E_D", "holder": "尚药局", "duty": "供御汤药事", "duty_scope_change": "transfer"},
            ],
            "axis_d": [{"op": "Rename", "entity_type": "institution", "target": "御药院", "attr": "name", "from_val": "御药院", "to_val": "内药局"}],
            "quotes": ["御药院供御汤药事划归尚药局"],
        }
        res_r14456 = A.derive_subtypes_for_relation(
            p_r14456, source_title="御药院", target_title="尚药局",
            haystacks=["崇宁二年五月九日，诏改御药院为内药局，因御药院供御汤药事划归尚药局"],
            entity_type="机构",
        )
        self.assertEqual(res_r14456["focal_subtypes"], ["机构职事移交与共掌"])
        self.assertEqual(res_r14456["suggested_relation_subtype"], "职掌·移交")

        # 2. R14478: 太常礼院 -> 太常寺 不得因官职改称(判礼院事->判太常寺事)被判为 机构改名/演变·改称
        p_r14478 = {
            "status": "song_change",
            "axis_a": [], "axis_b": [],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_D", "holder": "太常礼院", "duty": "礼仪事", "duty_scope_change": "transfer"},
                {"op": "Assign", "edge_type": "E_D", "holder": "太常寺", "duty": "礼仪事", "duty_scope_change": "transfer"},
            ],
            "axis_d": [{"op": "Rename", "entity_type": "office", "target": "判太常寺事", "attr": "name", "from_val": "判礼院事", "to_val": "判太常寺事"}],
            "quotes": ["判太常寺事兼礼仪事"],
        }
        res_r14478 = A.derive_subtypes_for_relation(
            p_r14478, source_title="太常礼院", target_title="太常寺",
            haystacks=["康定元年十一月改判太常寺事兼礼仪事"], entity_type="机构",
        )
        self.assertEqual(res_r14478["focal_subtypes"], ["机构职事移交与共掌"])
        self.assertEqual(res_r14478["suggested_relation_subtype"], "职掌·移交")

        # 3. R12928: 盐铁 -> 左计司 不得因他司改名(三司->总计司)被判为 演变·改称
        p_r12928 = {
            "status": "song_change",
            "axis_a": [{"op": "Add", "entity_type": "institution", "sources": [], "targets": ["左计司"]}],
            "axis_b": [{"op": "Attach", "edge_scope": "inst_to_inst", "parent": "总计司", "child": "左计司", "is_sub_creation": True}],
            "axis_c": [],
            "axis_d": [{"op": "Rename", "entity_type": "institution", "target": "三司", "attr": "name", "from_val": "三司", "to_val": "总计司"}],
            "quotes": ["十月置左、右计司"],
        }
        res_r12928 = A.derive_subtypes_for_relation(
            p_r12928, source_title="盐铁", target_title="左计司",
            haystacks=["淳化四年十月置左、右计司，三司改名为总计司"], entity_type="机构",
        )
        self.assertNotIn("机构改名", res_r12928["focal_subtypes"])
        self.assertNotEqual(res_r12928["suggested_relation_subtype"], "演变·改称")

        # 4. 正向对照 R9249: 勾当御药院 -> 主管御药院 须保持 官职改称 / 演变·改称
        p_r9249 = {
            "status": "song_change",
            "axis_a": [], "axis_b": [], "axis_c": [],
            "axis_d": [{"op": "Rename", "entity_type": "office", "target": "管勾御药院", "attr": "name", "from_val": "管勾御药院", "to_val": "主管御药院"}],
            "quotes": ["南宋时，改管勾御药院为主管御药院"],
        }
        res_r9249 = A.derive_subtypes_for_relation(
            p_r9249, source_title="勾当御药院", target_title="主管御药院",
            haystacks=["南宋时，改管勾御药院为主管御药院"], entity_type="官职",
        )
        self.assertEqual(res_r9249["suggested_relation_subtype"], "演变·改称")

        # 5. TP3931: 改隶殿中省（大部职事归隶殿中省）不得因段落伴随改名覆盖成 rename
        p_tp3931 = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "focal_duty_state": "residual",
            "axis_a": [],
            "axis_b": [
                {"op": "Detach", "edge_scope": "inst_to_inst", "parent": "入内内侍省", "child": "御药院"},
                {"op": "Attach", "edge_scope": "inst_to_inst", "parent": "殿中省", "child": "御药院"},
            ],
            "axis_c": [
                {"op": "Revoke", "edge_type": "E_D", "holder": "御药院", "duty": "大部职事", "duty_scope_change": "transfer"},
                {"op": "Assign", "edge_type": "E_D", "holder": "殿中省", "duty": "大部职事", "duty_scope_change": "transfer"},
            ],
            "axis_d": [{"op": "Rename", "entity_type": "institution", "target": "御药院", "attr": "name", "from_val": "御药院", "to_val": "内药局"}],
            "quotes": ["崇宁二年二月其大部职事归隶殿中省"],
        }
        res_tp3931 = A.derive_subtypes_for_timepoint(
            p_tp3931, focal_title="御药院", focal_type="机构",
            haystacks=["崇宁二年二月其大部职事归隶殿中省"],
            old_event_type="affiliation_change",
            event_text="改隶殿中省（大部职事归隶殿中省）",
        )
        self.assertEqual(res_tp3931["suggested_event_type"], "affiliation_change")
        self.assertNotIn("机构改名", res_tp3931["focal_subtypes"])

        # 6. 机构时间点上的下属官职改称（如 TP2088 判院官改称监院官）不得把机构本身标为 rename
        p_inst_off_ren = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "axis_a": [], "axis_b": [], "axis_c": [],
            "axis_d": [{"op": "Rename", "entity_type": "office", "target": "登闻鼓院判院官", "attr": "name", "from_val": "判院官", "to_val": "监院官"}],
            "quotes": ["南宋初判院官改称监院官"],
        }
        res_inst_off = A.derive_subtypes_for_timepoint(
            p_inst_off_ren, focal_title="登闻鼓院", focal_type="机构",
            haystacks=["南宋初判院官改称监院官"],
            old_event_type="staffing_change",
            event_text="判院官改称监院官",
        )
        self.assertEqual(res_inst_off["suggested_event_type"], "staffing_change")

        # 7. 正向对照 TP3934: 明确写“改名内药局”必须保持 rename
        p_tp3934 = {
            "status": "song_change",
            "focal_lifecycle_effect": "attest",
            "axis_a": [], "axis_b": [], "axis_c": [],
            "axis_d": [{"op": "Rename", "entity_type": "institution", "target": "御药院", "attr": "name", "from_val": "御药院", "to_val": "内药局"}],
            "quotes": ["诏改御药院为内药局"],
        }
        res_tp3934 = A.derive_subtypes_for_timepoint(
            p_tp3934, focal_title="御药院", focal_type="机构",
            haystacks=["诏改御药院为内药局"],
            old_event_type="rename",
            event_text="改名内药局",
        )
        self.assertEqual(res_tp3934["suggested_event_type"], "rename")
        self.assertEqual(res_tp3934["focal_subtypes"], ["机构改名"])


if __name__ == "__main__":
    unittest.main()
