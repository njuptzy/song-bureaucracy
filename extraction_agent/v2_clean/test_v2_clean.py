#!/usr/bin/env python3
"""Tests for the V2 schema, 25-class derivation, event traceability and lineage."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from extraction_agent.v2_clean import atomic_deriver, pipeline_v2, schema_v2


class TestV2CleanPipeline(unittest.TestCase):
    def test_staffing_identity_requires_two_grounded_accounts(self) -> None:
        month = "熙宁三年九月"
        office = "检正工房公事"
        canonical, alias = "甲院工房", "内府工房"

        def staffing(entry_id, headword, institution, raw_time, position, *, grounded=True):
            body = f"{raw_time}，{institution}创置{position}二员。"
            return {
                "entry": {"entry_id": entry_id, "title": headword, "page": "90", "full_text": body},
                "compiled": {
                    "entities": [
                        {"title": "甲院", "type": "机构"},
                        {"title": institution, "type": "机构"},
                        {"title": position, "type": "官职"},
                    ],
                    "static_attestations": {"relations_attest": [
                        {"subject": "甲院", "object": institution, "relation_type": "上下级机构"},
                    ]},
                    "events": [{
                        "raw_time": raw_time, "quote": body if grounded else body.replace("二员", "三员"),
                        "atomic_ops": [{"op": "Assign", "edge_kind": "E_S", "inst": institution, "office": position}],
                    }],
                },
            }

        bundles = [
            staffing(1, canonical, canonical, month, office),
            staffing(2, office, alias, month, office),
            staffing(3, "乙院工房", "乙院工房", "熙宁三年十月", office),
            staffing(4, "丙院工房", "丙院工房", month, "检详工房公事"),
            staffing(5, "丁院工房", "丁院工房", month, office, grounded=False),
        ]
        dictionary = {b["entry"]["entry_id"]: b["entry"] for b in bundles}
        bridge = "内府各房统于甲院，甲院工房亦称内府工房。"
        dictionary[6] = {"entry_id": 6, "title": "甲院", "page": "91", "full_text": bridge}
        candidates = pipeline_v2.build_staffing_identity_candidates(bundles, dictionary)
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["direct_entry_ids"], {canonical: [1], alias: [2]})
        self.assertIn(bridge, [source["text"] for source in candidates[0]["sources"]])

        evidence = [{"entry_id": i, "quotation": dictionary[i]["full_text"]} for i in (1, 2, 6)]
        runner = Mock()
        cases = {
            "both sides": evidence,
            "one side": evidence[1:],
            "invented bridge": [*evidence[:2], {"entry_id": 6, "quotation": "这句话在原文中不存在。"}],
            "absent evidence": None,
        }
        for case, excerpts in cases.items():
            with self.subTest(case=case):
                runner.call_json.return_value = {"verdict": "same", "reason": bridge, "evidence": excerpts}
                plan = pipeline_v2.review_staffing_identity_candidates(candidates, runner)
                if case == "both sides":
                    self.assertEqual(plan["synonym_merges"], [
                        {"from_title": alias, "to_title": canonical, "reason": bridge, "evidence": evidence},
                    ])
                else:
                    self.assertEqual(plan["synonym_merges"], [])

    def test_quota_parser(self) -> None:
        self.assertEqual(schema_v2.parse_quota("四员"), (4, 4, "per_office"))
        self.assertEqual(schema_v2.parse_quota("一员或二员"), (1, 2, "per_office"))
        self.assertEqual(schema_v2.parse_quota("共二十职"), (20, 20, "institution_total"))
        self.assertEqual(schema_v2.parse_quota("无常员"), (None, None, "indeterminate"))
        self.assertEqual(schema_v2.parse_quota(""), (None, None, "unrecorded"))

    def test_atomic_derivation_covers_composite_and_subvariants(self) -> None:
        ent_types = {
            "御药院": "机构", "内药局": "机构", "尚药局": "机构", "尚衣局": "机构",
            "在京榷货务": "机构", "在京市易西务下界": "机构", "在京市易务": "机构",
            "户部": "机构", "左藏库": "机构", "提举司": "机构", "修造司": "机构",
            "东、西八作司": "机构", "主簿": "官职", "右仆射": "官职", "中书侍郎": "官职",
        }
        # 1. 御药院: Rename + 2 Duty Transfers in ONE event
        ops1 = [
            {"op": "Rename", "source": "御药院", "target": "内药局"},
            {"op": "Revoke", "edge_kind": "E_D", "holder": "御药院", "duty": "供御汤药"},
            {"op": "Assign", "edge_kind": "E_D", "holder": "尚药局", "duty": "供御汤药"},
        ]
        d1 = atomic_deriver.derive_event_atomic_subtypes(ops1, ent_types)
        self.assertEqual([(x["op"], x["subtype_code"], x["subtype_label"]) for x in d1], [
            ("UpdateAttr", 22, "机构改名"),
            ("Revoke", 15, "机构职事移交"),
            ("Assign", 15, "机构职事移交"),
        ])

        # 2. 多头统属、机构兼管、省罢职位与官职兼任。
        ops2 = [
            {"op": "Attach", "edge_kind": "E_H", "parent": "户部", "child": "左藏库", "is_multi_parent": True},
            {"op": "Attach", "edge_kind": "E_H", "parent": "提举司", "child": "修造司", "is_concurrent": True},
            {"op": "Revoke", "edge_kind": "E_S", "inst": "御药院", "office": "主簿"},
            {"op": "Assign", "edge_kind": "E_S", "inst": "右仆射", "office": "中书侍郎", "relation_type": "官职兼任", "is_concurrent": True},
        ]
        d2 = atomic_deriver.derive_event_atomic_subtypes(ops2, ent_types)
        self.assertEqual([(x["subtype_code"], x["subtype_label"]) for x in d2], [
            (13, "多头统属"),
            (13, "机构兼管"),
            (19, "省罢职位"),
            (20, "官职兼任"),
        ])

    def test_materialize_events_traceability_canonical_and_dedup(self) -> None:
        fake_entry_2304 = {
            "entry_id": 2304, "title": "内药局", "page": "293", "catalog": "第一编 宫廷机构类",
            "full_text": "官司名。崇宁二年五月九日，诏改御药院为内药局，因御药院供御汤药事划归尚药局，供御衣等事划归尚衣局。",
        }
        fake_entry_1621 = {
            "entry_id": 1621, "title": "在京榷货务", "page": "206", "catalog": "第五编 寺监机构类",
            "full_text": "熙宁五年(1072)七月，改为市易西务下界。",
        }
        fake_entry_2994 = {
            "entry_id": 2994, "title": "在京市易西务下界", "page": "371", "catalog": "第五编 寺监机构类",
            "full_text": "熙宁五年七月五日，改榷货务为市易务下界，并入在京市易务。",
        }
        fake_entry_4867 = {
            "entry_id": 4867, "title": "登仕郎", "page": "634", "catalog": "第十一编 官阶类",
            "full_text": "政和六年十一月，改登仕郎阶为修职郎，易假承务郎为登仕郎。",
        }
        by_id = {e["entry_id"]: e for e in (fake_entry_2304, fake_entry_1621, fake_entry_2994, fake_entry_4867)}
        by_title = {e["title"]: [e] for e in by_id.values()}

        bundles = [
            {
                "entry": fake_entry_2304,
                "compiled": {
                    "entities": [
                        {"title": "御药院", "type": "机构", "inst_category": "内廷机构"},
                        {"title": "内药局", "type": "机构", "inst_category": "内廷机构"},
                        {"title": "尚药局", "type": "机构", "inst_category": "内廷机构"},
                        {"title": "尚衣局", "type": "机构", "inst_category": "内廷机构"},
                    ],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [
                        {
                            "raw_time": "崇宁二年五月九日",
                            "era_scope": "song",
                            "summary": "诏改御药院为内药局并划出供御汤药、供御衣二职",
                            "quote": "崇宁二年五月九日，诏改御药院为内药局，因御药院供御汤药事划归尚药局，供御衣等事划归尚衣局。",
                            "atomic_ops": [
                                {"op": "Rename", "source": "御药院", "target": "内药局"},
                                {"op": "Revoke", "edge_kind": "E_D", "holder": "御药院", "duty": "供御汤药", "duty_category": "宫禁供奉"},
                                {"op": "Assign", "edge_kind": "E_D", "holder": "尚药局", "duty": "供御汤药", "duty_category": "宫禁供奉"},
                                {"op": "Revoke", "edge_kind": "E_D", "holder": "御药院", "duty": "供御衣", "duty_category": "宫禁供奉"},
                                {"op": "Assign", "edge_kind": "E_D", "holder": "尚衣局", "duty": "供御衣", "duty_category": "宫禁供奉"},
                            ],
                        }
                    ],
                },
            },
            {
                "entry": fake_entry_1621,
                "compiled": {
                    "entities": [{"title": "在京榷货务", "type": "机构"}, {"title": "在京市易西务下界", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [
                        {
                            "raw_time": "熙宁五年(1072)七月",
                            "era_scope": "song",
                            "summary": "改在京榷货务为在京市易西务下界",
                            "quote": "熙宁五年(1072)七月，改为市易西务下界。",
                            "atomic_ops": [{"op": "Rename", "source": "在京榷货务", "target": "在京市易西务下界"}],
                        }
                    ],
                },
            },
            {
                "entry": fake_entry_2994,
                "compiled": {
                    "entities": [
                        {"title": "在京榷货务", "type": "机构"},
                        {"title": "在京市易西务下界", "type": "机构"},
                        {"title": "在京市易务", "type": "机构"},
                    ],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [
                        {
                            "raw_time": "熙宁五年七月五日",
                            "era_scope": "song",
                            "summary": "改在京榷货务为在京市易西务下界并入在京市易务",
                            "quote": "熙宁五年七月五日，改榷货务为市易务下界，并入在京市易务。",
                            "atomic_ops": [
                                {"op": "Rename", "source": "在京榷货务", "target": "在京市易西务下界"},
                                {"op": "Attach", "edge_kind": "E_H", "parent": "在京市易务", "child": "在京市易西务下界"},
                            ],
                        }
                    ],
                },
            },
            {
                "entry": fake_entry_4867,
                "compiled": {
                    "entities": [
                        {"title": "假承务郎", "type": "官职", "office_role": "寄禄官", "personnel_track": "文官"},
                        {"title": "登仕郎", "type": "官职", "office_role": "寄禄官", "personnel_track": "文官"},
                        {"title": "修职郎", "type": "官职", "office_role": "寄禄官", "personnel_track": "文官"},
                    ],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [
                        {
                            "raw_time": "政和六年十一月",
                            "era_scope": "song",
                            "summary": "改登仕郎为修职郎，易假承务郎为登仕郎",
                            "quote": "政和六年十一月，改登仕郎阶为修职郎，易假承务郎为登仕郎。",
                            "atomic_ops": [
                                {"op": "Rename", "source": "登仕郎", "target": "修职郎"},
                                {"op": "Rename", "source": "假承务郎", "target": "登仕郎"},
                            ],
                        }
                    ],
                },
            },
        ]

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "v2.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(
                db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            try:
                # 1. Coarse 1072.7 vs fine 1072.7.5 deduplicated cleanly!
                self.assertEqual(g_stats["dedup_rels_deleted"], 1)
                # 2. 御药院 & 内药局 share canonical_entity_id EVEN WITH co-occurring duty transfers!
                canons = dict(conn.execute("SELECT title, canonical_entity_id FROM Entities").fetchall())
                self.assertEqual(canons["御药院"], canons["内药局"])
                # 3. 在京榷货务 & 在京市易西务下界 share canonical_entity_id EVEN WITH co-occurring Attach!
                self.assertEqual(canons["在京榷货务"], canons["在京市易西务下界"])
                # 4. Musical chairs: 假承务郎 & 修职郎 MUST NOT share canonical_entity_id!
                self.assertNotEqual(canons["假承务郎"], canons["修职郎"])
                # 5. Single event_id unites Rename + 4 DutyAssignments + 5 AtomicOperations for 御药院!
                ev1 = conn.execute("SELECT id FROM Events WHERE raw_time='崇宁二年五月九日'").fetchone()[0]
                da_cnt = conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE event_id=?", (ev1,)).fetchone()[0]
                ao_cnt = conn.execute("SELECT COUNT(*) FROM AtomicOperations WHERE event_id=?", (ev1,)).fetchone()[0]
                self.assertEqual(da_cnt, 4)
                self.assertEqual(ao_cnt, 5)
                # 6. Coarse 熙宁五年七月 fully consolidated into 熙宁五年七月五日 -> total 3 Events (zero orphans!)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 3)
            finally:
                conn.close()

            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["fk_violations"], 0)
            self.assertTrue(acc["integrity_ok"])
            self.assertEqual(acc["verbatim_exact_rate"], 1.0)
            self.assertEqual(acc["events_without_citations"], 0)
            self.assertEqual(acc["empty_events"], 0)
            self.assertIn("AtomicOperations", acc["tables"])
            self.assertIn("Events", acc["tables"])

    def test_bug1_counterexample_duplicate_event_consolidation(self) -> None:
        """Counterexample 1: Two entries both recording '元丰五年，甲司改为乙司' must consolidate
        into 1 Event carrying BOTH entries' citations (0 citation-less events).
        And when a partially-overlapping event still owns another distinct op, BOTH events
        survive and BOTH keep their own citations intact.
        """
        e_a = {"entry_id": 9001, "title": "甲司", "page": "101", "catalog": "第五编 寺监机构类", "full_text": "官司名。元丰五年，甲司改为乙司。"}
        e_b = {"entry_id": 9002, "title": "乙司", "page": "202", "catalog": "第五编 寺监机构类", "full_text": "官司名。元丰五年，甲司改为乙司。"}
        by_id = {e_a["entry_id"]: e_a, e_b["entry_id"]: e_b}
        by_title = {e["title"]: [e] for e in by_id.values()}

        bundles_exact = [
            {
                "entry": e_a,
                "compiled": {
                    "entities": [{"title": "甲司", "type": "机构"}, {"title": "乙司", "type": "机构"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "元丰五年", "summary": "甲司改为乙司", "quote": "元丰五年，甲司改为乙司。",
                        "atomic_ops": [{"op": "Rename", "source": "甲司", "target": "乙司"}],
                    }],
                },
            },
            {
                "entry": e_b,
                "compiled": {
                    "entities": [{"title": "甲司", "type": "机构"}, {"title": "乙司", "type": "机构"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "元丰五年", "summary": "甲司改为乙司", "quote": "元丰五年，甲司改为乙司。",
                        "atomic_ops": [{"op": "Rename", "source": "甲司", "target": "乙司"}],
                    }],
                },
            },
        ]

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "bug1_exact.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(
                db, bundles_exact, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            try:
                self.assertEqual(g_stats["dedup_rels_deleted"], 1)
                self.assertEqual(g_stats["merged_events_deleted"], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0], 1)
                ev_id = conn.execute("SELECT id FROM Events").fetchone()[0]
                cites = conn.execute(
                    "SELECT dict_entry_id, quotation FROM Citations WHERE target_table='Events' AND target_id=? ORDER BY dict_entry_id",
                    (ev_id,),
                ).fetchall()
                self.assertEqual([c[0] for c in cites], [9001, 9002])
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["fk_violations"], 0)
            self.assertEqual(acc["events_without_citations"], 0)
            self.assertEqual(acc["empty_events"], 0)
            self.assertEqual(acc["verbatim_exact_rate"], 1.0)

        # Sub-case B: Partial overlap (both events have distinct non-overlapping extra ops)
        e_p1 = {
            "entry_id": 9003, "title": "甲司", "page": "101", "catalog": "第五编 寺监机构类",
            "full_text": "元丰五年五月三日，甲司改为乙司，增置主簿。",
        }
        e_p2 = {
            "entry_id": 9004, "title": "乙司", "page": "202", "catalog": "第五编 寺监机构类",
            "full_text": "元丰五年五月，甲司改为乙司，乙司划归丙司。",
        }
        by_id_p = {9003: e_p1, 9004: e_p2}
        by_title_p = {"甲司": [e_p1], "乙司": [e_p2]}
        bundles_partial = [
            {
                "entry": e_p1,
                "compiled": {
                    "entities": [{"title": "甲司", "type": "机构"}, {"title": "乙司", "type": "机构"}, {"title": "主簿", "type": "官职"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "元丰五年五月三日", "summary": "甲司改名并增主簿", "quote": "元丰五年五月三日，甲司改为乙司，增置主簿。",
                        "atomic_ops": [
                            {"op": "Rename", "source": "甲司", "target": "乙司"},
                            {"op": "Assign", "edge_kind": "E_S", "inst": "乙司", "office": "主簿"},
                        ],
                    }],
                },
            },
            {
                "entry": e_p2,
                "compiled": {
                    "entities": [{"title": "甲司", "type": "机构"}, {"title": "乙司", "type": "机构"}, {"title": "丙司", "type": "机构"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "元丰五年五月", "summary": "甲司改名并划归丙司", "quote": "元丰五年五月，甲司改为乙司，乙司划归丙司。",
                        "atomic_ops": [
                            {"op": "Rename", "source": "甲司", "target": "乙司"},
                            {"op": "Attach", "edge_kind": "E_H", "parent": "丙司", "child": "乙司"},
                        ],
                    }],
                },
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "bug1_partial.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(
                db, bundles_partial, by_title_p, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            try:
                self.assertEqual(g_stats["dedup_rels_deleted"], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 2)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 3)
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id_p)
            self.assertEqual(acc["fk_violations"], 0)
            self.assertEqual(acc["events_without_citations"], 0)
            self.assertEqual(acc["empty_events"], 0)

    def test_bug2_counterexample_ungrounded_and_empty_quotes_quarantined(self) -> None:
        """Counterexample 2: Hallucinated quotes NOT in dictionary text and empty quotes ''
        MUST NEVER enter Citations or formal tables (no silent raw fallback, no entry[:40] fabrication).
        They must be quarantined into DataConflicts(resolution_status='open').
        """
        e_x = {
            "entry_id": 9101, "title": "甲司", "page": "305", "catalog": "第五编 寺监机构类",
            "full_text": "官司名。宋初置，掌诸般杂务。元丰五年，甲司改为乙司。",
        }
        by_id = {9101: e_x}
        by_title = {"甲司": [e_x]}
        bundles = [
            {
                "entry": e_x,
                "compiled": {
                    "entities": [{"title": "甲司", "type": "机构"}, {"title": "乙司", "type": "机构"}],
                    "aliases": [
                        {"entity": "甲司", "alias": "伪简称", "kind": "简称", "quote": "原文里根本不存在的简称引文"},
                    ],
                    "static_attestations": {
                        "entities_attest": [
                            {"entity": "甲司", "raw_time": "宋初", "summary": "缺引文见存", "quote": ""},
                        ],
                        "relations_attest": [],
                        "duties_attest": [],
                    },
                    "events": [
                        {
                            "raw_time": "熙宁三年", "summary": "凭空杜撰的事件",
                            "quote": "熙宁三年，甲司改隶三司，原文里完全没有这句话。",
                            "atomic_ops": [{"op": "Attach", "edge_kind": "E_H", "parent": "三司", "child": "甲司"}],
                        },
                        {
                            "raw_time": "元祐元年", "summary": "空引文事件",
                            "quote": "",
                            "atomic_ops": [{"op": "Remove", "target": "甲司"}],
                        },
                        {
                            "raw_time": "元丰五年", "summary": "甲司改为乙司",
                            "quote": "元丰五年，甲司改为乙司。",
                            "atomic_ops": [{"op": "Rename", "source": "甲司", "target": "乙司"}],
                        },
                    ],
                },
            }
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "bug2.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(
                db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            try:
                self.assertEqual(g_stats["ungrounded_quarantined"], 4)
                # Only the 1 grounded Event entered Events; 0 ungrounded aliases / attestations entered
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM EntityAliases").fetchone()[0], 0)
                all_quotes = [r[0] for r in conn.execute("SELECT quotation FROM Citations").fetchall()]
                for q in all_quotes:
                    self.assertIn(q, e_x["full_text"])
                    self.assertNotIn("凭空杜撰", q)
                    self.assertNotIn("不存在的简称", q)
                    # Must not fabricate entry[:40] for empty-quote event
                    self.assertNotEqual(q, e_x["full_text"][:40])
                quarantined = conn.execute(
                    "SELECT COUNT(*) FROM DataConflicts WHERE resolution_status='open' AND sources_json LIKE '%ungrounded_quote%'"
                ).fetchone()[0]
                self.assertEqual(quarantined, 4)
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["fk_violations"], 0)
            self.assertEqual(acc["verbatim_exact_rate"], 1.0)
            self.assertEqual(acc["events_without_citations"], 0)
            self.assertEqual(acc["ungrounded_quarantined"], 4)

    def test_scale_gate_er_blocking_capacity_and_colocation(self) -> None:
        """Scale Gate 5: build_er_blocks strictly bounds entities, events, and serialized chars per block
        while keeping critical alias/abbreviation/homonym pairs co-located in the same block.
        """
        bundles = []
        # Critical known pairs + homonyms
        critical = [
            (1, "在京榷货务", "10", [{"title": "在京榷货务"}, {"title": "榷货务"}], [{"entity": "在京榷货务", "alias": "榷货务"}], []),
            (2, "东、西八作司", "20", [{"title": "东、西八作司"}, {"title": "东西八作司"}], [], []),
            (3, "入内内侍省", "30", [{"title": "入内内侍省"}, {"title": "入内省"}], [], []),
            (4, "登仕郎", "618", [{"title": "登仕郎", "type": "官职"}], [], [{"raw_time": "元丰五年", "summary": "旧登仕郎", "atomic_ops": [{"op": "Add", "target": "登仕郎"}]}]),
            (5, "登仕郎", "634", [{"title": "登仕郎", "type": "官职"}], [], [{"raw_time": "政和六年", "summary": "改登仕郎为修职郎", "atomic_ops": [{"op": "Rename", "source": "登仕郎", "target": "修职郎"}]}]),
        ]
        for eid, title, pg, ents, als, evs in critical:
            bundles.append({
                "entry": {"entry_id": eid, "title": title, "page": pg, "full_text": f"{title}正文。"},
                "compiled": {"entities": ents, "aliases": als, "events": evs},
            })
        # Add 180 additional entities with chained rename events to test oversized component splitting
        for i in range(100, 280):
            evs = []
            if i < 185:
                evs.append({
                    "raw_time": f"熙宁{i%9+1}年",
                    "summary": f"模拟连续演变事件{i}至{i+1}较长描述文本用于压测字符容量限制",
                    "atomic_ops": [{"op": "Rename", "source": f"试测司{i}", "target": f"试测司{i+1}"}],
                })
            bundles.append({
                "entry": {"entry_id": i, "title": f"试测司{i}", "page": str(i), "full_text": f"试测司{i}正文。"},
                "compiled": {"entities": [{"title": f"试测司{i}", "type": "机构"}], "aliases": [], "events": evs},
            })

        blocks, b_stats = pipeline_v2.build_er_blocks(
            bundles, max_entities_per_batch=30, max_events_per_batch=40, max_chars_per_batch=8000
        )
        self.assertGreater(len(blocks), 1)
        self.assertEqual(b_stats["overflow_blocks"], 0)
        self.assertLessEqual(b_stats["max_entities_in_block"], 30)
        self.assertLessEqual(b_stats["max_events_in_block"], 40)
        self.assertLessEqual(b_stats["max_chars_in_block"], 8000)

        # Verify co-location of every critical pair
        ent_to_block = {t: blk["block_id"] for blk in blocks for t in blk["entity_titles"]}
        self.assertEqual(ent_to_block["在京榷货务"], ent_to_block["榷货务"])
        self.assertEqual(ent_to_block["东、西八作司"], ent_to_block["东西八作司"])
        self.assertEqual(ent_to_block["入内内侍省"], ent_to_block["入内省"])
        self.assertEqual(ent_to_block["登仕郎"], ent_to_block["修职郎"])

    def test_dateless_raw_time_stays_undated_never_songdai(self) -> None:
        """Issue 1: Empty raw_time (e.g. quote='分案三') MUST be stored as '原文未载' with
        NormalizedTimes.time_type='undated' (NULL years), NEVER fabricated as '宋代' (960-1279).
        """
        e1 = {"entry_id": 9201, "title": "御药院", "page": "70", "catalog": "第一编 宫廷机构类", "full_text": "官司名。分案三。"}
        by_id = {9201: e1}
        by_title = {"御药院": [e1]}
        bundles = [{
            "entry": e1,
            "compiled": {
                "entities": [{"title": "御药院", "type": "机构"}],
                "aliases": [],
                "static_attestations": {
                    "entities_attest": [{"entity": "御药院", "raw_time": "", "summary": "分案三", "quote": "分案三"}],
                    "relations_attest": [],
                    "duties_attest": [],
                },
                "events": [],
            },
        }]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "undated.db"
            conn, _ = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                row = conn.execute(
                    """
                    SELECT t.raw_time, nt.time_type, nt.year_start, nt.year_end
                    FROM Timepoints t JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                    """
                ).fetchone()
                self.assertEqual(row, ("原文未载", "undated", None, None))
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["dateless_undated_count"], 1)
            self.assertEqual(acc["dateless_wrong_type_count"], 0)
            self.assertEqual(acc["ungrounded_songdai_raw_time"], 0)

    def test_merge_payload_sources_synced_with_source_ids(self) -> None:
        """Issue 2 (Event 20): When two overlapping Merge ops consolidate into one 3-way Merge,
        BOTH source_ids_json AND payload_json['sources'] must list all 3 merging entities.
        """
        e1 = {"entry_id": 3286, "title": "东、西八作司", "page": "408", "catalog": "第五编 寺监机构类", "full_text": "景德四年六月并为东西八作司（含街道司）。"}
        e2 = {"entry_id": 3338, "title": "街道司", "page": "415", "catalog": "第五编 寺监机构类", "full_text": "北宋景德四年(1007)六月,街道司与东、西八作司合为一司。"}
        by_id = {3286: e1, 3338: e2}
        by_title = {"东、西八作司": [e1], "街道司": [e2]}
        bundles = [
            {
                "entry": e1,
                "compiled": {
                    "entities": [{"title": "东八作司", "type": "机构"}, {"title": "西八作司", "type": "机构"}, {"title": "东西八作司", "type": "机构"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "景德四年六月", "summary": "东、西八作司合并", "quote": "景德四年六月并为东西八作司（含街道司）。",
                        "atomic_ops": [{"op": "Merge", "domain": "entity", "sources": ["东八作司", "西八作司"], "target": "东西八作司", "target_preexists": False, "is_partial": False}],
                    }],
                },
            },
            {
                "entry": e2,
                "compiled": {
                    "entities": [{"title": "街道司", "type": "机构"}, {"title": "东八作司", "type": "机构"}, {"title": "西八作司", "type": "机构"}, {"title": "东西八作司", "type": "机构"}],
                    "aliases": [], "static_attestations": {},
                    "events": [{
                        "raw_time": "北宋景德四年(1007)六月", "summary": "街道司与东、西八作司合并", "quote": "北宋景德四年(1007)六月,街道司与东、西八作司合为一司。",
                        "atomic_ops": [{"op": "Merge", "domain": "entity", "sources": ["街道司", "东八作司", "西八作司"], "target": "东西八作司", "target_preexists": False, "is_partial": False}],
                    }],
                },
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "ev20.db"
            conn, _ = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0], 1)
                sj, pj = conn.execute("SELECT source_ids_json, payload_json FROM AtomicOperations").fetchone()
                self.assertEqual(len(json.loads(sj)), 3)
                self.assertEqual(set(json.loads(pj)["sources"]), {"东八作司", "西八作司", "街道司"})
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["op_payload_mismatches"], [])
            self.assertEqual(acc["events_without_citations"], 0)
            self.assertEqual(acc["fk_violations"], 0)

    def test_event28_rank_title_rename_never_deactivates_offices(self) -> None:
        """An extracted rename with uncertain identity does not create an abolition or merge identities."""
        e4867 = {
            "entry_id": 4867, "title": "登仕郎", "page": "634", "catalog": "第十一编 官阶类",
            "full_text": "选人阶名。①北宋徽宗崇宁二年九月二十五日，由试衔知县、知录事参军改名，为崇宁选人新阶之第六阶（《宋会要·职官》56之25）。",
        }
        by_id = {4867: e4867}
        by_title = {"登仕郎": [e4867]}
        bundles = [{
            "entry": e4867,
            "compiled": {
                "entities": [
                    {"title": "登仕郎（选人阶）", "type": "官职", "office_role": "寄禄官"},
                    {"title": "试衔知县", "type": "官职", "office_role": "寄禄官"},
                    {"title": "知录事参军", "type": "官职", "office_role": "寄禄官"},
                ],
                "aliases": [], "static_attestations": {},
                "events": [{
                    "raw_time": "北宋徽宗崇宁二年九月二十五日",
                    "summary": "试衔知县、知录事参军改名为登仕郎。",
                    "quote": "由试衔知县、知录事参军改名，为崇宁选人新阶之第六阶",
                    "atomic_ops": [
                        {"op": "UpdateAttr", "attr_key": "name", "source": source,
                         "target": "登仕郎（选人阶）", "identity_uncertain": True}
                        for source in ("试衔知县", "知录事参军")
                    ],
                }],
            },
        }]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "ev28.db"
            conn, _ = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                deact = conn.execute("SELECT COUNT(*) FROM Timepoints WHERE lifecycle_effect='deactivate'").fetchone()[0]
                self.assertEqual(deact, 0)
                aos = conn.execute("SELECT op, subtype_code, subtype_label FROM AtomicOperations ORDER BY id").fetchall()
                self.assertEqual(aos, [("UpdateAttr", 23, "官职改称"), ("UpdateAttr", 23, "官职改称")])
                # identity_uncertain=True blocks canonical merge and marks 身份待核
                canons = dict(conn.execute("SELECT title, canonical_entity_id FROM Entities").fetchall())
                self.assertNotEqual(canons["试衔知县"], canons["登仕郎（选人阶）"])
                self.assertNotEqual(canons["知录事参军"], canons["登仕郎（选人阶）"])
                notes = dict(conn.execute("SELECT title, identity_note FROM Entities").fetchall())
                self.assertIn("身份待核", notes["试衔知县"] or "")
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["unsupported_deactivations"], 0)
            self.assertEqual(acc["op_payload_mismatches"], [])
            self.assertEqual(acc["fk_violations"], 0)

    def test_resume_from_silver_rejects_mismatched_duplicate_or_missing_ids(self) -> None:
        """Operational Fix 1: validate_stage1_bundles & resume_from_silver=True MUST reject
        missing IDs, extra IDs, or duplicate IDs (e.g. pointing a 5,252-entry run at a 12-entry dir).
        """
        e1 = {"entry_id": 1, "title": "甲司", "page": "1", "full_text": "官司名。"}
        e2 = {"entry_id": 2, "title": "乙司", "page": "2", "full_text": "官司名。"}
        e3 = {"entry_id": 3, "title": "丙司", "page": "3", "full_text": "官司名。"}
        b1 = {"entry": e1, "route": "1step", "compiled": {}}
        b2 = {"entry": e2, "route": "1step", "compiled": {}}
        b3 = {"entry": e3, "route": "1step", "compiled": {}}

        # Exact match succeeds and preserves requested order
        ordered = pipeline_v2.validate_stage1_bundles([b2, b1], [e1, e2])
        self.assertEqual([b["entry"]["entry_id"] for b in ordered], [1, 2])
        # Missing ID raises ValueError
        with self.assertRaises(ValueError):
            pipeline_v2.validate_stage1_bundles([b1], [e1, e2])
        # Extra ID raises ValueError
        with self.assertRaises(ValueError):
            pipeline_v2.validate_stage1_bundles([b1, b2, b3], [e1, e2])
        # Duplicate ID raises ValueError
        with self.assertRaises(ValueError):
            pipeline_v2.validate_stage1_bundles([b1, b1, b2], [e1, e2])

    def test_stage2_gate_aborts_on_overflow_blocks(self) -> None:
        """Operational Fix 2: run_v2_clean(stage1_only=False) MUST abort with RuntimeError
        and NEVER invoke Stage 2 LLM calls if build_er_blocks reports overflow_blocks > 0.
        """
        from unittest import mock

        e1 = {"entry_id": 101, "title": "甲司", "page": "1", "full_text": "官司名。"}
        runner = Mock()
        runner.call_json.side_effect = [
            {"entities": [{"local_id": "L1", "title": "甲司", "type": "机构", "quote": "官司名。"}],
             "non_entity_mentions": []},
            {"events": [], "static_attestations": {}},
            {"changes": [], "pending": []},
        ]

        with tempfile.TemporaryDirectory() as td:
            out_root = Path(td)
            run_name = "overflow_gate_test"
            cfg = pipeline_v2.CleanPipelineConfig(run_name=run_name)
            b1 = pipeline_v2._extract_one(e1, {"甲司": [e1]}, cfg, runner)
            sdir = out_root / run_name / "silver"
            sdir.mkdir(parents=True, exist_ok=True)
            (sdir / "stage1_bundles.jsonl").write_text(json.dumps(b1, ensure_ascii=False) + "\n", encoding="utf-8")

            fake_overflow_stats = {
                "total_entities": 1,
                "active_entities": 1,
                "skipped_singletons": 0,
                "num_blocks": 1,
                "max_entities_in_block": 99,
                "max_events_in_block": 10,
                "max_chars_in_block": 30000,
                "limits": {"max_entities_per_batch": 60, "max_events_per_batch": 80, "max_chars_per_batch": 24000},
                "overflow_blocks": 1,
            }
            fake_blocks = [{"block_id": 0, "entity_titles": ["甲司"], "payload": {}, "chars": 30000}]
            with (
                mock.patch.object(pipeline_v2, "OUT_ROOT", out_root),
                mock.patch.object(pipeline_v2, "load_dictionary_index", return_value=({101: e1}, {"甲司": [e1]})),
                mock.patch.object(pipeline_v2, "LLMRunner", return_value=runner),
                mock.patch.object(pipeline_v2, "build_er_blocks", return_value=(fake_blocks, fake_overflow_stats)),
                mock.patch.object(pipeline_v2, "run_stage2_global_er") as mock_s2,
            ):
                with self.assertRaises(RuntimeError):
                    pipeline_v2.run_v2_clean([e1], cfg, stage1_only=False, resume_from_silver=True)
                mock_s2.assert_not_called()
                self.assertTrue((sdir / "er_blocking_audit.json").exists())

    def test_biography_with_office_mentions_reaches_model(self) -> None:
        body = "（927—976）姓赵，讳匡胤。历任殿前都点检。"
        entry = {"entry_id": 1, "title": "宋太祖", "page": "1", "catalog": "第一编/一、皇帝门", "full_text": body}
        runner = Mock()
        office = {"local_id": "L1", "title": "殿前都点检", "type": "官职", "quote": "历任殿前都点检。"}
        runner.call_json.side_effect = [
            {"entities": [office], "non_entity_mentions": []},
            {"events": [], "static_attestations": {}},
            {"changes": [], "pending": []},
        ]
        bundle = pipeline_v2._extract_one(entry, {}, pipeline_v2.CleanPipelineConfig(), runner)
        self.assertEqual(runner.call_json.call_count, 3)
        for call in runner.call_json.call_args_list:
            self.assertIn(body, call.args[0][1]["content"])
        self.assertEqual(bundle["compiled"]["entities"], [office])

    def test_untyped_actor_is_held_before_derivation(self) -> None:
        pending = []
        op = {"op": "Attach", "parent": "甲", "child": "乙", "is_concurrent": True}
        result = atomic_deriver.derive_event_atomic_subtypes([op], {"乙": "机构"}, unresolved=pending)
        self.assertEqual(result, [])
        self.assertEqual(pending[0][0], op)
        self.assertIn("甲", pending[0][1])

    def test_first_attested_and_personal_appointment_materialize_as_explicit_attestations(self) -> None:
        e1 = {
            "entry_id": 114, "title": "掌簿", "page": "19", "catalog": "第一编/三、尚书内省门",
            "full_text": "宫人女官名。宋朝于仁宗天圣《内命妇品职令》中始见置。",
        }
        e2 = {
            "entry_id": 999, "title": "皇太子", "page": "2", "catalog": "第一编/四、皇太子与东宫官门",
            "full_text": "嘉祐七年立赵曙为皇太子。",
        }
        by_id = {114: e1, 999: e2}
        by_title = {"掌簿": [e1], "皇太子": [e2]}
        bundles = [
            {
                "entry": e1,
                "compiled": {
                    "entities": [{"title": "掌簿", "type": "官职"}],
                    "aliases": [], "static_attestations": {"entities_attest": [{
                        "entity": "掌簿", "raw_time": "仁宗天圣", "summary": "始见置",
                        "quote": "宋朝于仁宗天圣《内命妇品职令》中始见置。",
                    }]},
                    "events": [],
                },
            },
            {
                "entry": e2,
                "compiled": {
                    "entities": [{"title": "皇太子", "type": "官职"}],
                    "aliases": [], "static_attestations": {"entities_attest": [{
                        "entity": "皇太子", "raw_time": "嘉祐七年", "summary": "立赵曙为皇太子",
                        "quote": "嘉祐七年立赵曙为皇太子。",
                    }]},
                    "events": [],
                },
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "attestations.db"
            conn, _ = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 0)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0], 0)
                tps = conn.execute(
                    "SELECT t.raw_time, t.lifecycle_effect, nt.time_type FROM Timepoints t JOIN NormalizedTimes nt ON nt.timepoint_id=t.id ORDER BY t.id"
                ).fetchall()
                self.assertEqual(tps[0][0], "仁宗天圣")
                self.assertEqual(tps[0][1], "attest")
                self.assertNotEqual(tps[0][2], "unresolved")
                self.assertEqual(tps[1][1], "attest")
            finally:
                conn.close()
            acc = pipeline_v2.verify_acceptance(db, by_id)
            self.assertEqual(acc["fk_violations"], 0)
            self.assertEqual(acc["verbatim_exact_rate"], 1.0)

    def test_clean_raw_time_and_bare_ad_bce_normalization(self) -> None:
        self.assertEqual(atomic_deriver.clean_raw_time_text("仁宗天圣《内命妇品职令》中"), "仁宗天圣")
        self.assertEqual(atomic_deriver.clean_raw_time_text("（绍兴）十三年六月"), "绍兴十三年六月")
        # Must NEVER strip '至' from era names 至道 / 至和 / 至德!
        self.assertEqual(atomic_deriver.clean_raw_time_text("至道三年四月十三日"), "至道三年四月十三日")
        self.assertEqual(atomic_deriver.clean_raw_time_text("至和元年"), "至和元年")
        n_zd = schema_v2.normalize_v2_time("至道三年四月十三日")
        self.assertEqual((n_zd.time_type, n_zd.year_start, n_zd.month, n_zd.day), ("exact", 997, 4, 13))
        n_bce = schema_v2.normalize_v2_time("公元前221年")
        self.assertEqual((n_bce.time_type, n_bce.year_start), ("pre_song", -221))
        n_ad = schema_v2.normalize_v2_time("960年")
        self.assertEqual((n_ad.time_type, n_ad.year_start), ("exact", 960))
        n_era = schema_v2.normalize_v2_time("（绍兴）十三年六月")
        self.assertEqual((n_era.time_type, n_era.year_start, n_era.month), ("exact", 1143, 6))

    def test_stage4_staffing_revision_and_vis_export_enforce_direction(self) -> None:
        import sqlite3
        from unittest import mock
        from vis.backend import payload_builder

        e1 = {
            "entry_id": 259,
            "title": "春坊司",
            "page": "31",
            "catalog": "第一编/四、皇太子与东宫官门",
            "full_text": "元丰五年置春坊司，以主管春坊事领其事，又以春坊司辖东宫司。",
        }
        by_id = {259: e1}
        by_title = {"春坊司": [e1]}
        bundles = [
            {
                "entry": e1,
                "compiled": {
                    "entities": [
                        {"title": "春坊司", "type": "机构", "inst_category": "内廷机构"},
                        {"title": "主管春坊事", "type": "官职"},
                        {"title": "东宫司", "type": "机构", "inst_category": "内廷机构"},
                    ],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [
                        {
                            "raw_time": "元丰五年",
                            "summary": "置春坊司并设官",
                            "quote": e1["full_text"],
                            "atomic_ops": [
                                {"op": "Attach", "parent": "主管春坊事", "child": "春坊司", "relation_type": "兼管", "control_mode": "dual"},
                                {"op": "Attach", "parent": "春坊司", "child": "东宫司", "relation_type": "兼管", "control_mode": "dual"},
                            ],
                        }
                    ],
                },
            }
        ]
        with tempfile.TemporaryDirectory() as td:
            v2_db = Path(td) / "v2.db"
            conn, _ = pipeline_v2.materialize_v2_db(v2_db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                ao_ids = [r[0] for r in conn.execute("SELECT id FROM AtomicOperations ORDER BY id").fetchall()]
                fake_runner = mock.MagicMock()
                fake_runner.call_json.return_value = {
                    "verdicts": [
                        {"item_id": f"AO:{aid}", "action": "REVISE", "reason": "fix",
                         "evidence": [{"source_entry_key": "259:春坊司", "quotation": e1["full_text"]}],
                         "revised": {"relation_type": relation_type}}
                        for aid, relation_type in zip(ao_ids, ("编制隶属", "上下级机构"))
                    ]
                }
                pipeline_v2.run_stage4_judge(conn, by_id, fake_runner, blocked_pairs=[])
                rels = conn.execute(
                    """
                    SELECT es.title, es.type, eo.title, eo.type, r.relation_type
                    FROM Relationships r
                    JOIN Timepoints ts ON ts.id=r.subject_tp_id
                    JOIN Timepoints to_ ON to_.id=r.object_tp_id
                    JOIN Entities es ON es.id=ts.entity_id
                    JOIN Entities eo ON eo.id=to_.entity_id
                    ORDER BY r.id
                    """
                ).fetchall()
                self.assertIn(("春坊司", "机构", "主管春坊事", "官职", "编制隶属"), rels)
                self.assertIn(("春坊司", "机构", "东宫司", "机构", "上下级机构"), rels)
                self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
            finally:
                conn.close()

            dict_db = Path(td) / "dict.db"
            dconn = sqlite3.connect(dict_db)
            dconn.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)")
            dconn.execute(
                "INSERT INTO chapter1t12(id, title, catalog, page, text, fields) VALUES (?, ?, ?, ?, ?, ?)",
                (259, e1["title"], e1["catalog"], e1["page"], e1["full_text"], "{}"),
            )
            dconn.commit()
            dconn.close()
            payload = payload_builder.build_payload_from_dbs(
                entries_db=v2_db,
                dict_db=dict_db,
                dict_table="chapter1t12",
                include_details=True,
                source_name="v2.db",
            )
            self.assertEqual(len(payload["staffEdges"]), 1)
            self.assertEqual(len(payload["hierarchyEdges"]), 1)

    def test_scoped_splits_and_cross_block_evidence_boundaries(self) -> None:
        """Only evidence for the individual occurrence may rewrite it."""
        e_ss = {"entry_id": 978, "title": "三司", "page": "125", "catalog": "第三编 四、三司门", "full_text": "三司掌天下财赋，下辖盐铁、三司盐铁、盐铁部。"}
        e_yt = {"entry_id": 1005, "title": "盐铁", "page": "129", "catalog": "第三编 四、三司门", "full_text": "盐铁隶三司。"}
        e_xb = {"entry_id": 1899, "title": "尚书省刑部", "page": "247", "catalog": "第四编 六部门/刑部", "full_text": "尚书省刑部下辖刑部司。"}
        e_xb2 = {"entry_id": 3494, "title": "刑部", "page": "437", "catalog": "第六编 刑部官门", "full_text": "参尚书六部门条。"}
        e_sg1 = {"entry_id": 2001, "title": "史馆", "page": "260", "catalog": "馆阁", "full_text": "建隆元年置史馆。"}
        e_sg2 = {"entry_id": 2002, "title": "史馆", "page": "261", "catalog": "馆阁", "full_text": "绍兴元年复置史馆。"}
        e_yy = {"entry_id": 2304, "title": "内药局", "page": "293", "catalog": "宫廷", "full_text": "崇宁二年改御药院为内药局。"}
        bundles = [
            {
                "entry": e_ss,
                "compiled": {
                    "entities": [
                        {"title": "三司", "type": "机构"},
                        {"title": "三司盐铁", "type": "机构"},
                        {"title": "盐铁部", "type": "机构"},
                        {"title": "盐铁使", "type": "官职"},
                    ],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "三司", "object": "三司盐铁", "relation_type": "上下级机构", "raw_time": "宋初", "quote": "三司掌天下财赋，下辖盐铁、三司盐铁、盐铁部。"},
                            {"subject": "三司", "object": "盐铁部", "relation_type": "上下级机构", "raw_time": "宋初", "quote": "三司掌天下财赋，下辖盐铁、三司盐铁、盐铁部。"},
                        ]
                    },
                    "events": [],
                },
            },
            {
                "entry": e_yt,
                "compiled": {
                    "entities": [{"title": "盐铁", "type": "机构"}, {"title": "三司", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "三司", "object": "盐铁", "relation_type": "上下级机构", "raw_time": "宋初", "quote": "盐铁隶三司。"}
                        ]
                    },
                    "events": [],
                },
            },
            {
                "entry": e_xb,
                "compiled": {
                    "entities": [{"title": "尚书省刑部", "type": "机构"}, {"title": "刑部司", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "尚书省刑部", "object": "刑部司", "relation_type": "上下级机构", "raw_time": "元丰五年", "quote": "尚书省刑部下辖刑部司。"}
                        ]
                    },
                    "events": [],
                },
            },
            {
                "entry": e_xb2,
                "compiled": {
                    "entities": [{"title": "刑部", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [],
                },
            },
            {
                "entry": e_sg1,
                "compiled": {
                    "entities": [{"title": "史馆", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {"entities_attest": [{"entity": "史馆", "raw_time": "建隆元年", "summary": "北宋置", "quote": e_sg1["full_text"]}]},
                    "events": [],
                },
            },
            {
                "entry": e_sg2,
                "compiled": {
                    "entities": [{"title": "史馆", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {"entities_attest": [{"entity": "史馆", "raw_time": "绍兴元年", "summary": "南宋复置", "quote": e_sg2["full_text"]}]},
                    "events": [],
                },
            },
            {
                "entry": e_yy,
                "compiled": {
                    "entities": [{"title": "御药院", "type": "机构"}, {"title": "内药局", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {},
                    "events": [{
                        "raw_time": "崇宁二年", "summary": "改御药院为内药局", "quote": "崇宁二年改御药院为内药局。",
                        "atomic_ops": [{"op": "Rename", "source": "御药院", "target": "内药局"}],
                    }],
                },
            },
        ]
        er_plan = {
            "synonym_merges": [{"from_title": "三司(三衙别称)", "to_title": "三衙", "reason": "别称"}],
            "homonym_splits": [
                {
                    "original_title": "三司",
                    "splits": [
                        {"new_title": "三司(财政机构)", "match_entry_ids": [978, 1005], "match_keywords": ["财赋", "盐铁"]},
                        {"new_title": "三司(三衙别称)", "match_entry_ids": [9999], "match_keywords": ["禁军"]},
                    ],
                },
                {
                    "original_title": "史馆",
                    "splits": [
                        {"new_title": "史馆(北宋旧馆)", "match_entry_ids": [2001], "year_min": 960, "year_max": 1126},
                        {"new_title": "史馆(南宋复置)", "match_entry_ids": [2002], "year_min": 1127, "year_max": 1279},
                    ],
                },
            ],
            "blocked_identity_pairs": [],
            "dictionary_conflicts": [],
        }

        rewritten, blocked, _, extra_aliases = pipeline_v2.apply_er_plan(bundles, er_plan)
        titles_after_2a = pipeline_v2._collect_bundle_entity_titles(rewritten)
        self.assertIn("三司(财政机构)", titles_after_2a)
        self.assertNotIn("三司", titles_after_2a)
        self.assertEqual(er_plan["pruned_singleton_splits"], [])
        # Real multi-bucket split 史馆 survives and is protected!
        self.assertIn("史馆(北宋旧馆)", titles_after_2a)
        self.assertIn("史馆(南宋复置)", titles_after_2a)
        prot = [set(g) for g in er_plan["surviving_split_groups"]]
        self.assertIn({"史馆(北宋旧馆)", "史馆(南宋复置)"}, prot)

        # Pass 2B blocking co-locates 盐铁/三司盐铁/盐铁部 & 刑部/尚书省刑部, skips pure protected 史馆 pair
        blocks, b_stats = pipeline_v2.build_cross_block_canonical_blocks(rewritten, protected_split_groups=prot)
        clusters = [set(e["title"] for e in cl["entities"]) for blk in blocks for cl in blk["payload"]["candidate_clusters"]]
        self.assertTrue(any({"盐铁", "三司盐铁", "盐铁部"}.issubset(cl) for cl in clusters))
        self.assertTrue(any({"刑部", "尚书省刑部"}.issubset(cl) for cl in clusters))
        self.assertFalse(any(cl == {"史馆(北宋旧馆)", "史馆(南宋复置)"} for cl in clusters))

        # The parent-qualified spelling has scoped evidence. The lexical
        # resemblance of the other mentions does not drive a global merge.
        fake_2b = {
            "synonym_merges": [
                {"from_title": "三司盐铁", "to_title": "盐铁", "reason": "同机构冠称"},
                {"from_title": "盐铁部", "to_title": "盐铁", "reason": "同机构加部字"},
                {"from_title": "刑部", "to_title": "尚书省刑部", "reason": "同机构简称"},
                {"from_title": "史馆(北宋旧馆)", "to_title": "史馆(南宋复置)", "reason": "应被拦截"},
                {"from_title": "盐铁使", "to_title": "盐铁", "reason": "跨类型应被拦截"},
                {"from_title": "刑部司", "to_title": "尚书省刑部", "reason": "父子关系应被拦截"},
                {"from_title": "御药院", "to_title": "内药局", "reason": "改名对应被拦截"},
            ]
        }
        rewritten2, _, aliases2, p2b_stats = pipeline_v2.apply_pass2b_merges(
            rewritten, fake_2b, blocked_pairs=blocked, extra_aliases=extra_aliases, protected_split_groups=prot
        )
        self.assertEqual(p2b_stats["accepted"], 1)
        self.assertEqual(p2b_stats["rejected_split_sibling"], 1)
        self.assertEqual(p2b_stats["rejected_cross_type"], 1)
        self.assertEqual(p2b_stats["rejected_parent_child"], 1)
        self.assertEqual(p2b_stats["rejected_rename_pair"], 1)

        titles_after_2b = pipeline_v2._collect_bundle_entity_titles(rewritten2)
        self.assertIn("盐铁", titles_after_2b)
        self.assertNotIn("三司盐铁", titles_after_2b)
        self.assertIn("盐铁部", titles_after_2b)
        self.assertIn("尚书省刑部", titles_after_2b)
        self.assertIn("刑部", titles_after_2b)
        self.assertIn("刑部司", titles_after_2b)
        self.assertEqual(aliases2, [])
        self.assertTrue(any(d["original_name"] == "三司盐铁" and d["resolved_name"] == "盐铁"
                            for d in rewritten2[0]["identity_decisions"]))

    def test_stage3_preserves_collective_type_and_undated_hierarchy(self) -> None:
        """Keep typed hierarchy and collective records distinct, with their own dates."""
        e1 = {
            "entry_id": 1095, "title": "拘收司", "page": "138", "catalog": "第三编 四、三司门",
            "full_text": "官署名，隶三司。咸平四年(1001)八月置。",
        }
        e2 = {
            "entry_id": 978, "title": "三司", "page": "125", "catalog": "第三编 四、三司门",
            "full_text": "三司辖盐铁、拘收司，尚书省自领，六部包含户部。",
        }
        e3 = {
            "entry_id": 5001, "title": "客省", "page": "500", "catalog": "第一编",
            "full_text": "官署名，曾隶台察，又隶中书省。建隆元年见存。",
        }
        by_id = {1095: e1, 978: e2, 5001: e3}
        by_title = {"拘收司": [e1], "三司": [e2], "客省": [e3]}
        bundles = [
            {
                "entry": e1,
                "compiled": {
                    "entities": [{"title": "拘收司", "type": "机构"}, {"title": "三司", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "三司", "object": "拘收司", "relation_type": "上下级机构", "raw_time": "", "quote": "官署名，隶三司。"},
                        ]
                    },
                    "events": [{
                        "raw_time": "咸平四年(1001)八月", "summary": "置拘收司", "quote": "咸平四年(1001)八月置。",
                        "atomic_ops": [{"op": "Add", "target": "拘收司"}],
                    }],
                },
            },
            {
                "entry": e2,
                "compiled": {
                    "entities": [
                        {"title": "三司", "type": "机构"}, {"title": "盐铁", "type": "机构"},
                        {"title": "尚书省", "type": "机构"}, {"title": "六部", "type": "机构"}, {"title": "户部", "type": "机构"},
                    ],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "三司", "object": "盐铁", "relation_type": "上下级机构", "raw_time": "宋初", "quote": "三司辖盐铁、拘收司"},
                            {"subject": "尚书省", "object": "尚书省", "relation_type": "统称与实例", "raw_time": "", "quote": "尚书省自领"},
                            {"subject": "六部", "object": "户部", "relation_type": "统称与实例", "raw_time": "", "quote": "六部包含户部"},
                        ]
                    },
                    "events": [],
                },
            },
            {
                "entry": e3,
                "compiled": {
                    "entities": [{"title": "客省", "type": "机构"}, {"title": "台察", "type": "机构"}, {"title": "中书省", "type": "机构"}],
                    "aliases": [],
                    "static_attestations": {
                        "entities_attest": [
                            {"entity": "客省", "raw_time": "建隆元年", "summary": "见存", "quote": "建隆元年见存。"},
                        ],
                        "relations_attest": [
                            {"subject": "台察", "object": "客省", "relation_type": "上下级机构", "raw_time": "", "quote": "曾隶台察"},
                            {"subject": "中书省", "object": "客省", "relation_type": "上下级机构", "raw_time": "", "quote": "又隶中书省"},
                        ],
                    },
                    "events": [],
                },
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "stage3.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                # An invalid self-loop is held. The other rows retain their evidenced modes.
                self.assertEqual(g_stats["dropped_self_collective"], 1)
                rel_types = {
                    (r[0], r[1]): r[2]
                    for r in conn.execute(
                        """
                        SELECT es.title, eo.title, r.relation_type
                        FROM Relationships r
                        JOIN Timepoints ts ON ts.id=r.subject_tp_id
                        JOIN Timepoints to_ ON to_.id=r.object_tp_id
                        JOIN Entities es ON es.id=ts.entity_id
                        JOIN Entities eo ON eo.id=to_.entity_id
                        """
                    ).fetchall()
                }
                self.assertEqual(rel_types[("三司", "盐铁")], "上下级机构")
                self.assertEqual(rel_types[("六部", "户部")], "统称与实例")
                self.assertNotIn(("尚书省", "尚书省"), rel_types)

                # The establishment of 拘收司 does not date the separate affiliation.
                sub_tt, sub_ys, obj_tt, obj_ys = conn.execute(
                    """
                    SELECT nts.time_type, nts.year_start, nto.time_type, nto.year_start
                    FROM Relationships r
                    JOIN Timepoints ts ON ts.id=r.subject_tp_id
                    JOIN Timepoints to_ ON to_.id=r.object_tp_id
                    JOIN Entities es ON es.id=ts.entity_id
                    JOIN Entities eo ON eo.id=to_.entity_id
                    JOIN NormalizedTimes nts ON nts.timepoint_id=ts.id
                    JOIN NormalizedTimes nto ON nto.timepoint_id=to_.id
                    WHERE es.title='三司' AND eo.title='拘收司'
                    """
                ).fetchone()
                self.assertEqual((sub_tt, sub_ys, obj_tt, obj_ys), ("undated", None, "undated", None))

                # 3. Multi-parent 客省 MUST NOT be anchored (both parents stay undated->undated!)
                kesheng_rows = conn.execute(
                    """
                    SELECT es.title, nts.time_type, nto.time_type, nto.year_start
                    FROM Relationships r
                    JOIN Timepoints ts ON ts.id=r.subject_tp_id
                    JOIN Timepoints to_ ON to_.id=r.object_tp_id
                    JOIN Entities es ON es.id=ts.entity_id
                    JOIN Entities eo ON eo.id=to_.entity_id
                    JOIN NormalizedTimes nts ON nts.timepoint_id=ts.id
                    JOIN NormalizedTimes nto ON nto.timepoint_id=to_.id
                    WHERE eo.title='客省'
                    """
                ).fetchall()
                self.assertEqual(len(kesheng_rows), 2)
                for _, stt, ott, oys in kesheng_rows:
                    self.assertEqual(stt, "undated")
                    self.assertEqual(ott, "undated")
                    self.assertIsNone(oys)
            finally:
                conn.close()

    def test_subordination_merge_reconcile_undated_chain_and_catalog_scope(self) -> None:
        """Verify:
        1) Subordination-merge (1003 三部合归三司 + same-year 上下级机构 三司->盐铁) downgrades deactivate->preserve,
           while destructive merge (A+B->C with no C->A child edge) keeps deactivate.
        2) An ancestor chain leaves both undated affiliation edges undated.
        3) A catalog heading and a book title cannot resolve an office mention.
        """
        e_ss = {
            "entry_id": 978, "title": "三司", "page": "125",
            "catalog": "第三编 北宋前期中枢机构类/四、三司门",
            "full_text": "咸平六年三部重合为一司，盐铁隶三司。三司都磨勘司始置于端拱二年，拘收司隶三司及三司都磨勘司，咸平四年置。甲院与乙院合为丙院。",
        }
        e_hb = {
            "entry_id": 1761, "title": "户部侍郎", "page": "225",
            "catalog": "第四编 元丰正名后中枢机构类之一/三、尚书省六部门/户部",
            "full_text": "元丰五年五月，户部侍郎为户部副部长（《朝野杂记》甲集卷17《三司户部沿革》）。",
        }
        by_title = {"三司": [e_ss], "户部侍郎": [e_hb]}
        bundles = [
            {
                "entry": e_ss,
                "compiled": {
                    "entities": [
                        {"title": "三司", "type": "机构"},
                        {"title": "盐铁", "type": "机构"},
                        {"title": "三司都磨勘司", "type": "机构"},
                        {"title": "拘收司", "type": "机构"},
                        {"title": "甲院", "type": "机构"},
                        {"title": "乙院", "type": "机构"},
                        {"title": "丙院", "type": "机构"},
                    ],
                    "aliases": [],
                    "static_attestations": {
                        "relations_attest": [
                            {"subject": "三司", "object": "三司都磨勘司", "relation_type": "上下级机构", "raw_time": "", "quote": "三司都磨勘司始置于端拱二年"},
                            {"subject": "三司", "object": "拘收司", "relation_type": "上下级机构", "raw_time": "", "quote": "拘收司隶三司及三司都磨勘司"},
                            {"subject": "三司都磨勘司", "object": "拘收司", "relation_type": "上下级机构", "raw_time": "", "quote": "拘收司隶三司及三司都磨勘司"},
                        ]
                    },
                    "events": [
                        {
                            "raw_time": "端拱二年", "summary": "置三司都磨勘司", "quote": "三司都磨勘司始置于端拱二年",
                            "atomic_ops": [{"op": "Add", "target": "三司都磨勘司"}],
                        },
                        {
                            "raw_time": "咸平四年", "summary": "置拘收司", "quote": "拘收司隶三司及三司都磨勘司，咸平四年置。",
                            "atomic_ops": [{"op": "Add", "target": "拘收司"}],
                        },
                        {
                            "raw_time": "咸平六年", "summary": "盐铁合归三司并隶三司", "quote": "咸平六年三部重合为一司，盐铁隶三司。",
                            "atomic_ops": [
                                {"op": "Merge", "domain": "entity", "sources": ["盐铁"], "target": "三司", "target_preexists": True},
                                {"op": "Attach", "edge_kind": "E_H", "parent": "三司", "child": "盐铁"},
                            ],
                        },
                        {
                            "raw_time": "咸平六年", "summary": "甲院与乙院合为丙院", "quote": "甲院与乙院合为丙院。",
                            "atomic_ops": [{"op": "Merge", "domain": "entity", "sources": ["甲院", "乙院"], "target": "丙院", "target_preexists": False}],
                        },
                    ],
                },
            }
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "subord_chain.db"
            conn, g_stats = pipeline_v2.materialize_v2_db(db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[])
            try:
                # 1. 盐铁 subordination-merge downgraded to preserve, 甲院 destructive merge stays deactivate!
                self.assertEqual(g_stats["reconciled_subordination_merges"], 1)
                yt_eff = conn.execute(
                    "SELECT t.lifecycle_effect FROM Timepoints t JOIN Entities e ON e.id=t.entity_id WHERE e.title='盐铁' AND t.raw_time='咸平六年'"
                ).fetchone()[0]
                jy_eff = conn.execute(
                    "SELECT t.lifecycle_effect FROM Timepoints t JOIN Entities e ON e.id=t.entity_id WHERE e.title='甲院' AND t.raw_time='咸平六年'"
                ).fetchone()[0]
                self.assertEqual(yt_eff, "preserve")
                self.assertEqual(jy_eff, "deactivate")
                # Also verify NO contradictory 前后演变 edge remains from 盐铁->三司, while 甲院->丙院 keeps 前后演变!
                yt_evo = conn.execute(
                    "SELECT COUNT(*) FROM Relationships r JOIN Timepoints ts ON ts.id=r.subject_tp_id JOIN Entities es ON es.id=ts.entity_id WHERE es.title='盐铁' AND r.relation_type='前后演变'"
                ).fetchone()[0]
                jy_evo = conn.execute(
                    "SELECT COUNT(*) FROM Relationships r JOIN Timepoints ts ON ts.id=r.subject_tp_id JOIN Entities es ON es.id=ts.entity_id WHERE es.title='甲院' AND r.relation_type='前后演变'"
                ).fetchone()[0]
                self.assertEqual(yt_evo, 0)
                self.assertEqual(jy_evo, 1)

                # The ancestor chain does not date either affiliation.
                chain_rows = {
                    parent: (subject_time, subject_year, object_time, object_year)
                    for parent, subject_time, subject_year, object_time, object_year in conn.execute(
                        """
                        SELECT es.title, nts.time_type, nts.year_start, nto.time_type, nto.year_start
                        FROM Relationships r
                        JOIN Timepoints ts ON ts.id=r.subject_tp_id JOIN Timepoints to_ ON to_.id=r.object_tp_id
                        JOIN Entities es ON es.id=ts.entity_id JOIN Entities eo ON eo.id=to_.entity_id
                        JOIN NormalizedTimes nts ON nts.timepoint_id=ts.id
                        JOIN NormalizedTimes nto ON nto.timepoint_id=to_.id
                        WHERE eo.title='拘收司' AND r.relation_type='上下级机构'
                        """
                    ).fetchall()
                }
                self.assertEqual(chain_rows, {
                    "三司都磨勘司": ("undated", None, "undated", None),
                    "三司": ("undated", None, "undated", None),
                })
            finally:
                conn.close()

        # Catalog headings and a book title do not establish the scope of this mention.
        b_hb = [{
            "entry": e_hb,
            "compiled": {
                "entities": [{"title": "户部", "type": "机构"}, {"title": "户部侍郎", "type": "官职"}],
                "aliases": [],
                "static_attestations": {
                    "relations_attest": [{
                        "subject": "户部", "object": "户部侍郎", "relation_type": "编制隶属",
                        "raw_time": "元丰五年五月",
                        "quote": "元丰五年五月，户部侍郎为户部副部长（《朝野杂记》甲集卷17《三司户部沿革》）。",
                    }]
                },
                "events": [],
            },
        }]
        er_hb = {
            "synonym_merges": [],
            "homonym_splits": [{
                "original_title": "户部",
                "splits": [
                    {"new_title": "户部(尚书省)", "match_entry_ids": [1757], "year_min": None, "year_max": None, "match_keywords": ["尚书省", "元丰新制"]},
                    {"new_title": "户部(三司分部)", "match_entry_ids": [1007], "year_min": None, "year_max": 1082, "match_keywords": ["三司", "盐铁"]},
                ],
            }],
            "blocked_identity_pairs": [],
            "dictionary_conflicts": [],
        }
        rew_hb, _, _, _ = pipeline_v2.apply_er_plan(b_hb, er_hb)
        subj = rew_hb[0]["compiled"]["static_attestations"]["relations_attest"][0]["subject"]
        self.assertIn("待考", subj)
        self.assertEqual(er_hb["pruned_singleton_splits"], [])

    def test_polished_quota_cross_type_alias_signed_office_attrs_and_span_grounding(self) -> None:
        """Regression coverage for 2026-12-11 polish:
        1) parse_quota supports bare integers/ranges and Classical Chinese numerals ('十有二人', '百二十人', '一百十人').
        2) _ground_stage1_span grounds intra-section multi-line / outer-quoted spans while blocking cross-[field] splices.
        3) STAGE1_CONTRACT bundles inherit unambiguous entry-local office_role/personnel_track/grade and keep clean summaries,
           without flattening dual-track offices and without polluting DataConflicts with resolved identity or evidence logs.
        4) Institution-named aliases on offices (e.g. '户房' on '检正中书户房公事') are blocked by entity admission.
        """
        from extraction_agent.v2_ablation.llm_runner import extract_json_object
        import formal_model_api as FMA

        # 1. Quota parser
        self.assertEqual(schema_v2.parse_quota("34"), (34, 34, "per_office"))
        self.assertEqual(schema_v2.parse_quota("2-4"), (2, 4, "per_office"))
        self.assertEqual(schema_v2.parse_quota("十有二人"), (12, 12, "per_office"))
        self.assertEqual(schema_v2.parse_quota("二十有四员"), (24, 24, "per_office"))
        self.assertEqual(schema_v2.parse_quota("百二十人"), (120, 120, "per_office"))
        self.assertEqual(schema_v2.parse_quota("一百十人"), (110, 110, "per_office"))
        self.assertEqual(schema_v2.parse_quota("第34"), (None, None, "indeterminate"))

        # Trailing comma repair in JSON extractor
        self.assertEqual(extract_json_object('{"a": [1, 2,], "b": "ok",}'), {"a": [1, 2], "b": "ok"})

        # 2. Intra-section soft newline vs cross-[field] splice
        multi_line_text = "官名。熙宁三年九月，\n始置检正中书户房公事（简称户房）二员。\n[品阶] 正七品。"
        self.assertEqual(
            pipeline_v2._ground_stage1_span("“熙宁三年九月，始置检正中书户房公事（简称户房）二员。”", multi_line_text),
            "熙宁三年九月，\n始置检正中书户房公事（简称户房）二员。",
        )
        self.assertIsNone(
            pipeline_v2._ground_stage1_span("二员。\n[品阶] 正七品", multi_line_text),
        )

        # 3 & 4. Signed STAGE1_CONTRACT office attributes + cross-type alias block + clean DataConflicts
        e_jz = {
            "entry_id": 8801,
            "title": "检正中书户房公事",
            "page": "100",
            "catalog": "第四编/一、三省门/中书省",
            "full_text": multi_line_text,
        }
        e_dual = {
            "entry_id": 8802,
            "title": "户部尚书",
            "page": "220",
            "catalog": "第四编/三、尚书省六部门/户部",
            "full_text": "阶官名、职事官名。元丰改制前为寄禄官，元丰五年五月改制后为户部长官，正二品。",
        }
        bundles = [
            {
                "entry": e_jz,
                "contract_version": pipeline_v2.STAGE1_CONTRACT,
                "identity_decisions": [
                    {"status": "resolved", "requires_resolution": False, "path": ["entities", 1, "title"],
                     "original_name": "户房", "resolved_name": "中书省户房",
                     "evidence": [{"entry_id": 8801, "quotation": "始置检正中书户房公事（简称户房）二员。"}]},
                ],
                "evidence_audit": {"issues": [{"path": "decomp.items[0]", "reason": "compiler_excluded_evidence"}]},
                "compiled": {
                    "entities": [
                        {"title": "检正中书户房公事", "type": "官职", "office_role": "职事官",
                         "personnel_track": "文官", "grade": "正七品", "quote": "始置检正中书户房公事（简称户房）二员。"},
                        {"title": "户房", "type": "机构", "quote": "始置检正中书户房公事（简称户房）二员。"},
                    ],
                    "aliases": [
                        {"entity": "检正中书户房公事", "alias": "户房", "kind": "简称",
                         "quote": "始置检正中书户房公事（简称户房）二员。"},
                    ],
                    "static_attestations": {},
                    "events": [{
                        "raw_time": "熙宁三年九月",
                        "summary": "中书省户房置检正公事二员",
                        "quote": "熙宁三年九月，\n始置检正中书户房公事（简称户房）二员。",
                        "atomic_ops": [
                            {"op": "Add", "target": "检正中书户房公事", "use_event_quote": True},
                        ],
                    }],
                },
            },
            {
                "entry": e_dual,
                "contract_version": pipeline_v2.STAGE1_CONTRACT,
                "compiled": {
                    "entities": [
                        {"title": "户部尚书", "type": "官职", "office_role": "寄禄官", "personnel_track": "文官",
                         "quote": "元丰改制前为寄禄官"},
                        {"title": "户部尚书", "type": "官职", "office_role": "职事官", "personnel_track": "文官",
                         "grade": "正二品", "quote": "元丰五年五月改制后为户部长官，正二品。"},
                    ],
                    "aliases": [],
                    "static_attestations": {
                        "entities_attest": [
                            {"entity": "户部尚书", "raw_time": "宋初", "summary": "寄禄阶", "quote": "元丰改制前为寄禄官"},
                        ],
                    },
                    "events": [],
                },
            },
        ]
        by_title = {"检正中书户房公事": [e_jz], "户部尚书": [e_dual]}
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "polish.db"
            conn, _ = pipeline_v2.materialize_v2_db(
                db, bundles, by_title, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            try:
                # Institution-named alias '户房' on office '检正中书户房公事' blocked!
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM EntityAliases").fetchone()[0], 0)
                # Signed bundle inherits unambiguous office_role/personnel_track/grade and keeps clean event summary
                tp_jz = conn.execute(
                    "SELECT summary, office_role, personnel_track, grade FROM Timepoints t "
                    "JOIN Entities e ON e.id=t.entity_id WHERE e.title='检正中书户房公事'"
                ).fetchone()
                self.assertEqual(tp_jz, ("中书省户房置检正公事二员", "职事官", "文官", "正七品"))
                # Dual-track office does NOT smear conflicting office_role onto unspecified timepoint, but inherits unanimous 文官
                tp_dual = conn.execute(
                    "SELECT office_role, personnel_track FROM Timepoints t "
                    "JOIN Entities e ON e.id=t.entity_id WHERE e.title='户部尚书'"
                ).fetchone()
                self.assertEqual(tp_dual, (None, "文官"))
                # User-facing conflict resolver hides internal admission diagnostics (only 1 held cross_type_alias in raw table, 0 in UI)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM DataConflicts").fetchone()[0], 1)
                self.assertEqual(FMA.resolve_data_conflicts_from_conn(conn), [])
            finally:
                conn.close()

        # 5. Same-event temporary creation + abolition ('事毕即罢': Add + Remove on same entity) preserves both activate & deactivate
        e_hy = {
            "entry_id": 8803,
            "title": "怀远驿",
            "page": "260",
            "catalog": "第五编 寺监机构类",
            "full_text": "乾道九年，暂以贡院充怀远驿，事毕即罢。",
        }
        b_hy = [{
            "entry": e_hy,
            "contract_version": pipeline_v2.STAGE1_CONTRACT,
            "compiled": {
                "entities": [{"title": "怀远驿", "type": "机构", "quote": "暂以贡院充怀远驿，事毕即罢。"}],
                "aliases": [],
                "static_attestations": {},
                "events": [{
                    "raw_time": "乾道九年",
                    "summary": "暂以贡院充怀远驿，事毕即罢",
                    "quote": "乾道九年，暂以贡院充怀远驿，事毕即罢。",
                    "atomic_ops": [
                        {"op": "Add", "target": "怀远驿", "use_event_quote": True},
                        {"op": "Remove", "target": "怀远驿", "use_event_quote": True},
                    ],
                }],
            },
        }]
        with tempfile.TemporaryDirectory() as td:
            db_hy = Path(td) / "hy.db"
            conn_hy, _ = pipeline_v2.materialize_v2_db(
                db_hy, b_hy, {"怀远驿": [e_hy]}, blocked_pairs=[], conflicts=[], extra_aliases=[]
            )
            conn_hy.close()
            acc_hy = pipeline_v2.verify_acceptance(db_hy, {8803: e_hy})
            pipeline_v2.require_acceptance(acc_hy)
            self.assertEqual(acc_hy["contract_violations"]["creation_wrong_timepoint"], 0)
            self.assertEqual(acc_hy["unsupported_deactivations"], 0)


if __name__ == "__main__":
    unittest.main()
