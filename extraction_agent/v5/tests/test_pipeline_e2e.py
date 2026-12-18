"""End-to-end offline tests for V5 (S1 -> S2 dictionary-anchored -> S3 -> S4), diagnostics, and resume."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from extraction_agent.v5.core.calendar import normalize_fact_time
from extraction_agent.v5.core.validator import validate_link_output, validate_resolve_output
from extraction_agent.v5.pipeline import run_pipeline
from extraction_agent.v5.runtime.dict_ref import DictionaryIndex
from extraction_agent.v5.runtime.runner import TaskRunner
from extraction_agent.v5.stages.s2_resolve import run_stage2
from extraction_agent.v5.stages.s3_align import build_alignment_buckets
from extraction_agent.v5.stages.s4_materialize import run_stage4


class ScriptedMockLLM:
    """Deterministic offline mock LLM driving all 4 stages including tool call & validation retry."""

    def __init__(self, counter: dict[str, int]):
        self.counter = counter

    def chat(self, prompt: str) -> str:
        self.counter["calls"] += 1

        # Stage 1A grounding
        if "请先通读当前词条的正文和所有栏目" in prompt:
            if '"id":101' in prompt:
                if "【已查辞典结果】" not in prompt:
                    return json.dumps({"search": "太府寺"}, ensure_ascii=False)
                return json.dumps({
                    "excerpts": [
                        {"id": "x1", "quote": "元丰五年五月左藏库自三司转出，掌受纳财帛。", "axes": ["层级", "职事"]},
                        {"id": "x2", "quote": "次年五月改名左藏东库。", "axes": ["存续"], "time_anchor_id": "x1", "anchor_time": "元丰五年五月"},
                    ],
                    "skipped": [],
                    "mentions": [
                        {"id": "m1", "title": "左藏库", "entity_class": "org"},
                        {"id": "m2", "title": "三司", "entity_class": "org"},
                    ],
                    "cannot_link": [["m1", "m2"]],
                }, ensure_ascii=False)
            if '"id":102' in prompt:
                return json.dumps({
                    "excerpts": [
                        {"id": "x1", "quote": "元丰五年左藏库改隶太府寺，并受纳财帛。", "axes": ["层级", "职事"]},
                        {"id": "x2", "quote": "左藏库自三司转出。", "axes": ["层级"]},
                    ],
                    "skipped": [],
                    "mentions": [
                        {"id": "m1", "title": "左藏库", "entity_class": "org"},
                        {"id": "m2", "title": "太府寺", "entity_class": "org"},
                        {"id": "m3", "title": "三司", "entity_class": "org"},
                    ],
                    "cannot_link": [],
                }, ensure_ascii=False)

        # Stage 1B axes
        if "这一次只整理“存续与承继”" in prompt:
            if "【上一轮校验退回" not in prompt:
                return json.dumps({
                    "claims": [{
                        "a": "m1", "kind": "实体状态", "event_type": "rename",
                        "time": "次年五月", "start": None, "end": None,
                        "summary": "改名左藏东库", "after": "左藏东库",
                        "excerpt_id": "x2",
                        "evidence": [{"id": 101, "quote": "次年五月改名左藏东库。"}],
                    }]
                }, ensure_ascii=False)
            return json.dumps({
                "claims": [{
                    "a": "m1", "kind": "实体状态", "event_type": "rename", "effect": "preserve",
                    "before": "左藏库", "after": "左藏东库",
                    "time": "次年五月", "start": None, "end": None,
                    "summary": "改名左藏东库", "excerpt_id": "x2",
                    "evidence": [{"id": 101, "quote": "次年五月改名左藏东库。"}],
                }]
            }, ensure_ascii=False)

        if "这一次只整理“层级与统属”" in prompt:
            if '"entry_id":101' in prompt:
                return json.dumps({
                    "claims": [{
                        "a": "m2", "b": "m1", "kind": "上下级机构", "action": "detach",
                        "time": "元丰五年五月", "start": 1082, "end": 1082,
                        "summary": "左藏库自三司转出", "excerpt_id": "x1",
                        "evidence": [{"id": 101, "quote": "元丰五年五月左藏库自三司转出"}],
                    }]
                }, ensure_ascii=False)
            if '"entry_id":102' in prompt:
                return json.dumps({
                    "claims": [
                        {
                            "a": "m2", "b": "m1", "kind": "上下级机构", "action": "attach",
                            "time": "元丰五年", "start": 1082, "end": 1082,
                            "summary": "左藏库改隶太府寺", "excerpt_id": "x1",
                            "evidence": [{"id": 102, "quote": "元丰五年左藏库改隶太府寺"}],
                        },
                        {
                            "a": "m3", "b": "m1", "kind": "上下级机构", "action": "detach",
                            "time": "原文未载", "start": None, "end": None,
                            "summary": "左藏库自三司转出", "excerpt_id": "x2",
                            "evidence": [{"id": 102, "quote": "左藏库自三司转出。"}],
                        },
                    ]
                }, ensure_ascii=False)

        if "这一次只整理“职事”" in prompt:
            if '"entry_id":101' in prompt:
                return json.dumps({
                    "claims": [{
                        "a": "m1", "kind": "职事", "action": "attest",
                        "duty_name": "掌受纳财帛", "duty_category": "财赋",
                        "time": "元丰五年五月", "start": 1082, "end": 1082,
                        "summary": "掌受纳财帛", "excerpt_id": "x1",
                        "evidence": [{"id": 101, "quote": "掌受纳财帛。"}],
                    }]
                }, ensure_ascii=False)
            if '"entry_id":102' in prompt:
                return json.dumps({
                    "claims": [{
                        "a": "m1", "kind": "职事", "action": "attest",
                        "duty_name": "受纳财帛", "duty_category": "财赋",
                        "time": "元丰五年", "start": 1082, "end": 1082,
                        "summary": "受纳财帛", "excerpt_id": "x1",
                        "evidence": [{"id": 102, "quote": "并受纳财帛。"}],
                    }]
                }, ensure_ascii=False)

        # Stage 2A per-entry dictionary linking
        if "请对照《宋代官制辞典》的词条内容" in prompt:
            if '"entry_id":101' in prompt:
                return json.dumps({
                    "links": [
                        {"mention_id": "101:m1", "mode": "dict", "dict_entry_id": 101, "aliases": ["左藏东库"], "flags": []},
                        {"mention_id": "101:m2", "mode": "unlisted", "canonical_title": "三司", "aliases": [], "flags": []},
                    ]
                }, ensure_ascii=False)
            if '"entry_id":102' in prompt:
                return json.dumps({
                    "links": [
                        {"mention_id": "102:m1", "mode": "dict", "dict_entry_id": 101, "aliases": [], "flags": []},
                        {"mention_id": "102:m2", "mode": "dict", "dict_entry_id": 102, "aliases": [], "flags": []},
                        {"mention_id": "102:m3", "mode": "unlisted", "canonical_title": "三司", "aliases": [], "flags": []},
                    ]
                }, ensure_ascii=False)

        # Stage 2B lean consolidation (unlisted 三司 + duty normalization on 左藏库)
        if "现在对这一小批相关联的候选对象做最后收口" in prompt:
            marker = "【本轮输入】\n"
            raw_json = prompt.split(marker, 1)[1].split("\n\n", 1)[0]
            data = json.loads(raw_json)
            ids = [m["id"] for m in data["mentions"]]
            if data["mentions"][0]["title"] == "左藏库":
                return json.dumps({
                    "groups": [{
                        "canonical_title": "左藏库",
                        "entity_class": "org",
                        "members": ids,
                        "aliases": ["左藏东库"],
                        "flags": [],
                    }],
                    "duty_groups": [{
                        "group_index": 0,
                        "canonical_name": "受纳财帛",
                        "variants": ["掌受纳财帛", "受纳财帛"],
                    }],
                }, ensure_ascii=False)
            if data["mentions"][0]["title"] == "三司":
                return json.dumps({
                    "groups": [{
                        "canonical_title": "三司",
                        "entity_class": "org",
                        "members": ids,
                        "aliases": [],
                        "flags": [],
                    }],
                    "duty_groups": [],
                }, ensure_ascii=False)

        # Stage 3 alignment (pure index grouping, zero edits)
        if "现在实体身份已经统一，请对照这一批相关联的事实" in prompt:
            if '"id":"c_101_层级_1"' in prompt:
                return json.dumps({
                    "dedup_groups": [["c_101_层级_1", "c_102_层级_2"]],
                    "event_groups": [
                        {
                            "claim_ids": ["c_101_层级_1", "c_102_层级_1"],
                            "reason": "元丰五年五月左藏库自三司改隶太府寺",
                        }
                    ],
                }, ensure_ascii=False)
            if '"id":"c_101_职事_1"' in prompt:
                return json.dumps({
                    "dedup_groups": [["c_101_职事_1", "c_102_职事_1"]],
                    "event_groups": [],
                }, ensure_ascii=False)

        raise AssertionError(f"Unexpected prompt in mock LLM:\n{prompt[:400]}")


class PipelineE2ETests(unittest.TestCase):
    def test_full_s1_s2_s3_s4_and_checkpoint_resume(self):
        entries = [
            {
                "id": 101,
                "title": "左藏库",
                "page": 12,
                "catalog": "中央机构",
                "text": "元丰五年五月左藏库自三司转出，掌受纳财帛。次年五月改名左藏东库。",
                "fields": {},
            },
            {
                "id": 102,
                "title": "太府寺",
                "page": 34,
                "catalog": "中央机构",
                "text": "元丰五年左藏库改隶太府寺，并受纳财帛。左藏库自三司转出。",
                "fields": {},
            },
        ]
        counter = {"calls": 0}
        with TemporaryDirectory() as tmp:
            work = Path(tmp)
            summary = run_pipeline(
                entries,
                work,
                llm_factory=lambda: ScriptedMockLLM(counter),
                workers=2,
            )
            first_calls = counter["calls"]
            self.assertGreater(first_calls, 0)
            self.assertEqual(summary["counts"]["Entities"], 3)
            self.assertEqual(summary["counts"]["Duties"], 1)
            self.assertEqual(summary["diagnostic_count"], 0)

            db = sqlite3.connect(work / "final.db")
            self.addCleanup(db.close)
            ops = db.execute("SELECT subtype_code, subtype_label FROM AtomicOperations ORDER BY id").fetchall()
            self.assertEqual(sorted(c for c, _ in ops), [12, 12, 22])

            detach_rel_id = db.execute(
                "SELECT id FROM Relationships WHERE relation_type='上下级机构' AND edge_action='detach'"
            ).fetchone()[0]
            detach_entries = {
                r[0]
                for r in db.execute(
                    "SELECT dict_entry_id FROM Citations WHERE target_table='Relationships' AND target_id=?",
                    (detach_rel_id,),
                )
            }
            self.assertEqual(detach_entries, {101, 102})

            # Verify dictionary-anchored source_entry_id vs unlisted identity_note
            rows = dict(db.execute("SELECT title, identity_note FROM Entities").fetchall())
            self.assertIsNone(rows["左藏库"])
            self.assertIsNone(rows["太府寺"])
            self.assertEqual(rows["三司"], "unlisted")

            rename_nt = db.execute(
                """
                SELECT nt.time_type, nt.year_start, nt.month, nt.parse_note
                FROM Timepoints t JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                WHERE t.raw_time = '次年五月'
                """
            ).fetchone()
            self.assertEqual(rename_nt[:3], ("exact", 1083, 5))
            self.assertIn("x1", rename_nt[3])

            duty_name = db.execute("SELECT canonical_name FROM Duties").fetchone()[0]
            self.assertEqual(duty_name, "受纳财帛")

            # Verify checkpoint resume executes ZERO LLM calls even when changing workers!
            summary_again = run_pipeline(
                entries,
                work,
                llm_factory=lambda: ScriptedMockLLM(counter),
                workers=4,
            )
            self.assertEqual(counter["calls"], first_calls)
            self.assertEqual(summary_again["counts"], summary["counts"])

    def test_dictionary_index_recall_and_stage2_linking_admission_scoping(self):
        ref_entries = [
            {
                "id": 978,
                "title": "三司",
                "catalog": "第三编/四、三司门",
                "text": "官署名。中央最高财政机构。",
                "fields": {},
            },
            {
                "id": 982,
                "title": "总计司",
                "catalog": "第三编/四、三司门",
                "text": "官署名。三司改名为总计司。",
                "fields": {"别名": "三司。"},
            },
            {
                "id": 1070,
                "title": "三司盐铁勾院",
                "catalog": "第三编/四、三司门",
                "text": "官司名，隶三司。",
                "fields": {"简称": "①盐铁勾院。②盐铁院。"},
            },
            {
                "id": 1071,
                "title": "判三司盐铁勾院公事",
                "catalog": "第三编/四、三司门",
                "text": "差遣名。盐铁勾院主判官，掌本部帐籍。",
                "fields": {},
            },
            {
                "id": 1072,
                "title": "三司度支勾院",
                "catalog": "第三编/四、三司门",
                "text": "官司名，隶三司。",
                "fields": {"简称": "度支院。"},
            },
            {
                "id": 1085,
                "title": "三司开拆司",
                "catalog": "第三编/四、三司门",
                "text": "官署名，隶三司。",
                "fields": {},
            },
            {
                "id": 9999,
                "title": "空占位条",
                "catalog": "第三编/四、三司门",
                "text": "",
                "fields": {"_placeholder": True, "__status__": "placeholder"},
            },
        ]
        idx = DictionaryIndex(ref_entries)
        self.assertFalse(idx.is_valid_anchor(9999))
        # Channel 2: alias recall (盐铁院 -> 1070)
        self.assertEqual(idx.recall_candidates("盐铁院", entry_id=1072)[0]["id"], 1070)
        # Channel 3: parent + title recall (三司 + 开拆司 -> 1085)
        self.assertEqual(idx.recall_candidates("开拆司", parent_titles=["三司"], entry_id=978)[0]["id"], 1085)
        # Channel 4: adjacent opening recall (1070 主判官 -> 1071 判三司盐铁勾院公事)
        near_ids = [c["id"] for c in idx.recall_candidates("主判官", parent_titles=["三司盐铁勾院"], entry_id=1070)]
        self.assertIn(1071, near_ids)

        # Stage 2A + structural admission + Stage 2B rename merge + scoped unlisted consolidation:
        # - 978:m1 三司 (dict:978) + 982:m1 总计司 (dict:982) bridged by rename -> merged into 1 entity!
        # - 1070:m1 + 1072:m7 盐铁院 -> both dict:1070 -> auto-merged with zero 2B calls!
        # - 1070:m4 勾覆官 + 1072:m9 勾覆官(盐铁院) both scoped under dict:1070 -> merged in 2B!
        # - 1072:m4 勾覆官 scoped under dict:1072 -> stays separate!
        # - 1072:m99 鄂州 (unlisted, zero structural edges) -> transparently DROPPED!
        # - 1072:m50 三司 (collective) -> auto-disambiguated to 三司(合称) vs org 三司!
        mentions = {
            "978:m1": {"id": "978:m1", "entry_id": 978, "title": "三司", "entity_class": "org"},
            "982:m1": {"id": "982:m1", "entry_id": 982, "title": "总计司", "entity_class": "org"},
            "1070:m1": {"id": "1070:m1", "entry_id": 1070, "title": "三司盐铁勾院", "entity_class": "org"},
            "1070:m4": {"id": "1070:m4", "entry_id": 1070, "title": "勾覆官", "entity_class": "office"},
            "1072:m1": {"id": "1072:m1", "entry_id": 1072, "title": "三司度支勾院", "entity_class": "org"},
            "1072:m4": {"id": "1072:m4", "entry_id": 1072, "title": "勾覆官", "entity_class": "office"},
            "1072:m7": {"id": "1072:m7", "entry_id": 1072, "title": "盐铁院", "entity_class": "org"},
            "1072:m9": {"id": "1072:m9", "entry_id": 1072, "title": "勾覆官(盐铁院)", "entity_class": "office"},
            "1072:m50": {"id": "1072:m50", "entry_id": 1072, "title": "三司", "entity_class": "collective", "member_type": "机构"},
            "1072:m99": {"id": "1072:m99", "entry_id": 1072, "title": "鄂州", "entity_class": "org"},
        }
        claims = [
            {"id": "c1", "entry_id": 978, "a": "978:m1", "kind": "实体状态", "event_type": "rename", "effect": "preserve", "before": "三司", "after": "总计司", "time": "淳化四年十月", "summary": "改名总计司", "evidence": [{"id": 978, "quote": "改"}]},
            {"id": "c2", "entry_id": 982, "a": "982:m1", "kind": "实体状态", "event_type": "rename", "effect": "preserve", "before": "三司", "after": "总计司", "time": "淳化四年十月十六日", "summary": "改名总计司", "evidence": [{"id": 982, "quote": "改"}]},
            {"id": "c3", "entry_id": 1070, "a": "1070:m1", "b": "1070:m4", "kind": "编制隶属", "action": "attest", "time": "原文未载", "summary": "盐铁勾院置勾覆官", "evidence": [{"id": 1070, "quote": "勾"}]},
            {"id": "c4", "entry_id": 1072, "a": "1072:m1", "b": "1072:m4", "kind": "编制隶属", "action": "attest", "time": "原文未载", "summary": "度支勾院置勾覆官", "evidence": [{"id": 1072, "quote": "勾"}]},
            {"id": "c5", "entry_id": 1072, "a": "1072:m7", "b": "1072:m9", "kind": "编制隶属", "action": "attest", "time": "原文未载", "summary": "盐铁院置勾覆官", "evidence": [{"id": 1072, "quote": "勾"}]},
            {"id": "c6", "entry_id": 1072, "a": "1072:m50", "b": "1072:m1", "kind": "统称与实例", "action": "attest", "time": "原文未载", "summary": "合称成员", "evidence": [{"id": 1072, "quote": "三"}]},
            {"id": "c7", "entry_id": 1072, "a": "1072:m99", "kind": "实体状态", "event_type": "record", "effect": "attest", "time": "原文未载", "summary": "传记顺带提及鄂州", "evidence": [{"id": 1072, "quote": "鄂"}]},
        ]

        class DictAwareMock:
            def chat(self, prompt: str) -> str:
                if "请对照《宋代官制辞典》的词条内容" in prompt:
                    if '"entry_id":978' in prompt:
                        return json.dumps({"links": [{"mention_id": "978:m1", "mode": "dict", "dict_entry_id": 978, "aliases": [], "flags": []}]}, ensure_ascii=False)
                    if '"entry_id":982' in prompt:
                        return json.dumps({"links": [{"mention_id": "982:m1", "mode": "dict", "dict_entry_id": 982, "aliases": [], "flags": []}]}, ensure_ascii=False)
                    if '"entry_id":1070' in prompt:
                        return json.dumps({"links": [
                            {"mention_id": "1070:m1", "mode": "dict", "dict_entry_id": 1070, "aliases": [], "flags": []},
                            {"mention_id": "1070:m4", "mode": "unlisted", "canonical_title": "勾覆官(三司盐铁勾院)", "scope_parent_mention_id": "1070:m1", "aliases": [], "flags": []},
                        ]}, ensure_ascii=False)
                    if '"entry_id":1072' in prompt:
                        return json.dumps({"links": [
                            {"mention_id": "1072:m1", "mode": "dict", "dict_entry_id": 1072, "aliases": [], "flags": []},
                            {"mention_id": "1072:m4", "mode": "unlisted", "canonical_title": "勾覆官(三司度支勾院)", "scope_parent_mention_id": "1072:m1", "aliases": [], "flags": []},
                            {"mention_id": "1072:m7", "mode": "dict", "dict_entry_id": 1070, "aliases": ["盐铁院"], "flags": []},
                            {"mention_id": "1072:m9", "mode": "unlisted", "canonical_title": "勾覆官(三司盐铁勾院)", "scope_parent_mention_id": "1072:m7", "aliases": [], "flags": []},
                            {"mention_id": "1072:m50", "mode": "unlisted", "canonical_title": "三司", "aliases": [], "flags": []},
                            {"mention_id": "1072:m99", "mode": "unlisted", "canonical_title": "鄂州", "aliases": [], "flags": []},
                        ]}, ensure_ascii=False)
                if "现在对这一小批相关联的候选对象做最后收口" in prompt:
                    marker = "【本轮输入】\n"
                    data = json.loads(prompt.split(marker, 1)[1].split("\n\n", 1)[0])
                    ids = [m["id"] for m in data["mentions"]]
                    titles = {m["title"] for m in data["mentions"]}
                    if "三司" in titles:
                        return json.dumps({"groups": [{"canonical_title": "三司", "entity_class": "org", "members": ids, "aliases": ["总计司"], "flags": []}], "duty_groups": []}, ensure_ascii=False)
                    return json.dumps({"groups": [{"canonical_title": "勾覆官(三司盐铁勾院)", "entity_class": "office", "members": ids, "aliases": [], "flags": []}], "duty_groups": []}, ensure_ascii=False)
                raise AssertionError(prompt[:300])

        with TemporaryDirectory() as tmp:
            work = Path(tmp)
            runner = TaskRunner(work, DictAwareMock, idx, max_workers=2)
            s2 = run_stage2({"mentions": mentions, "claims": claims, "cannot_link": []}, runner, work)
            # 1. Passing unlisted mention 鄂州 was dropped cleanly!
            self.assertEqual(s2["dropped_mention_count"], 1)
            self.assertEqual(s2["dropped_mentions"][0]["title"], "鄂州")
            self.assertEqual(s2["dropped_claim_count"], 1)
            # 2. 978 + 982 merged into ONE 三司 (dict_entry_id=978, dict_entry_ids=[978, 982])
            self.assertEqual(s2["mention_map"]["978:m1"], s2["mention_map"]["982:m1"])
            sansi_ent = s2["entities"][s2["mention_map"]["978:m1"]]
            self.assertEqual(sansi_ent["dict_entry_id"], 978)
            self.assertEqual(sansi_ent["dict_entry_ids"], [978, 982])
            # 3. 1070:m1 + 1072:m7 auto-merged via dict:1070
            self.assertEqual(s2["mention_map"]["1070:m1"], s2["mention_map"]["1072:m7"])
            # 4. Scoped unlisted 勾覆官 under dict:1070 merged, while dict:1072 stayed separate!
            self.assertEqual(s2["mention_map"]["1070:m4"], s2["mention_map"]["1072:m9"])
            self.assertNotEqual(s2["mention_map"]["1070:m4"], s2["mention_map"]["1072:m4"])
            # 5. Collective 三司 disambiguated to 三司(合称)
            coll_ent = s2["entities"][s2["mention_map"]["1072:m50"]]
            self.assertEqual(coll_ent["title"], "三司(合称)")

        # Validator guards: reject placeholder anchor & reject duplicate canonical_title in same cluster
        with self.assertRaises(ValueError):
            validate_link_output(
                {"1:m1": {"id": "1:m1", "title": "空", "entity_class": "org"}},
                {"links": [{"mention_id": "1:m1", "mode": "dict", "dict_entry_id": 9999}]},
                set(),
                is_valid_anchor=idx.is_valid_anchor,
            )
        with self.assertRaises(ValueError):
            validate_resolve_output(
                {
                    "p1": {"id": "p1", "title": "盐铁勾院", "entity_class": "org"},
                    "p2": {"id": "p2", "title": "盐铁院", "entity_class": "org"},
                },
                {
                    "groups": [
                        {"canonical_title": "三司盐铁勾院", "entity_class": "org", "members": ["p1"], "aliases": [], "flags": []},
                        {"canonical_title": "三司盐铁勾院", "entity_class": "org", "members": ["p2"], "aliases": [], "flags": ["identity_uncertain"]},
                    ],
                    "duty_groups": [],
                },
                set(),
            )

    def test_stage3_same_month_parent_bridge_and_stage4_diagnostics(self):
        # Stage 3: dynamic claims in exact same year+month connected by static parent edge share a bucket
        s3_claims = [
            {"id": "c_rename", "entry_id": 982, "a": "e1", "kind": "实体状态", "event_type": "rename", "effect": "preserve", "before": "三司", "after": "总计司", "time": "淳化四年十月十六日", "summary": "改总计司", "evidence": [{"id": 982, "quote": "改"}]},
            {"id": "c_sub", "entry_id": 983, "a": "e2", "kind": "实体状态", "event_type": "establish", "effect": "activate", "time": "淳化四年十月", "summary": "置左计司", "evidence": [{"id": 983, "quote": "置"}]},
            {"id": "c_hier", "entry_id": 983, "a": "e1", "b": "e2", "kind": "上下级机构", "action": "attest", "time": "原文未载", "summary": "左计司隶总计司", "evidence": [{"id": 983, "quote": "隶"}]},
        ]
        norm = {c["id"]: normalize_fact_time(c["time"]) for c in s3_claims}
        buckets = build_alignment_buckets(s3_claims, norm)
        self.assertTrue(any({"c_rename", "c_sub"} <= set(b) for b in buckets))

        # Stage 4: 3-cycle, concurrent non-dual parents, same-event attach+detach conflict, unresolved, flags
        entities = {
            "e1": {"id": "e1", "title": "甲司", "entity_class": "org", "type": "机构", "aliases": [], "flags": ["suspect_collective"]},
            "e2": {"id": "e2", "title": "乙司", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
            "e3": {"id": "e3", "title": "丙司", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
            "e4": {"id": "e4", "title": "丁司", "entity_class": "org", "type": "机构", "aliases": [], "flags": []},
        }
        entries = [
            {"id": 1, "title": "测试", "page": 1, "text": "甲辖乙。乙辖丙。丙辖甲。丁亦辖乙。某朝置甲司。元丰六年甲罢辖乙又辖乙。", "fields": {}}
        ]
        claims = [
            {"id": "c1", "a": "e1", "b": "e2", "kind": "上下级机构", "action": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "甲辖乙", "evidence": [{"id": 1, "quote": "甲辖乙。"}]},
            {"id": "c2", "a": "e2", "b": "e3", "kind": "上下级机构", "action": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "乙辖丙", "evidence": [{"id": 1, "quote": "乙辖丙。"}]},
            {"id": "c3", "a": "e3", "b": "e1", "kind": "上下级机构", "action": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "丙辖甲", "evidence": [{"id": 1, "quote": "丙辖甲。"}]},
            {"id": "c4", "a": "e4", "b": "e2", "kind": "上下级机构", "action": "attest", "time": "元丰五年", "start": 1082, "end": 1082, "summary": "丁亦辖乙", "evidence": [{"id": 1, "quote": "丁亦辖乙。"}]},
            {"id": "c5", "a": "e1", "kind": "实体状态", "event_type": "establish", "effect": "activate", "time": "某不可解纪年", "start": None, "end": None, "summary": "某朝置甲司", "evidence": [{"id": 1, "quote": "某朝置甲司。"}]},
            {"id": "c6", "a": "e1", "b": "e2", "kind": "上下级机构", "action": "detach", "event_group": "eg1", "time": "元丰六年", "start": 1083, "end": 1083, "summary": "甲罢辖乙", "evidence": [{"id": 1, "quote": "元丰六年甲罢辖乙又辖乙。"}]},
            {"id": "c7", "a": "e1", "b": "e2", "kind": "上下级机构", "action": "attach", "event_group": "eg1", "time": "元丰六年", "start": 1083, "end": 1083, "summary": "甲又辖乙", "evidence": [{"id": 1, "quote": "元丰六年甲罢辖乙又辖乙。"}]},
        ]
        with TemporaryDirectory() as tmp:
            work = Path(tmp)
            report = run_stage4(entries, {"entities": entities, "aligned_claims": claims}, work)
            codes = {d["code"] for d in report["diagnostics"]}
            self.assertIn("hierarchy_cycle", codes)
            self.assertIn("concurrent_non_dual_parents", codes)
            self.assertIn("same_event_attach_detach_conflict", codes)
            self.assertIn("unresolved_date", codes)
            self.assertIn("suspect_collective", codes)

            db = sqlite3.connect(work / "final.db")
            self.addCleanup(db.close)
            conflict_count = db.execute("SELECT COUNT(*) FROM DataConflicts WHERE resolution_status='open'").fetchone()[0]
            self.assertEqual(conflict_count, report["diagnostic_count"])


if __name__ == "__main__":
    unittest.main()
