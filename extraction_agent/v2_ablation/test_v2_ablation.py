#!/usr/bin/env python3
"""Unit tests for v2_ablation benchmark, schema builder, evaluator, and guardrails."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from extraction_agent.v2_ablation import evaluator, gold_checklist, guardrails, llm_runner, schema_builder


class TestV2AblationCore(unittest.TestCase):
    def test_gold_checklist_quotes_are_100_percent_verbatim(self) -> None:
        entries = json.loads(gold_checklist.BENCHMARK_PATH.read_text(encoding="utf-8"))
        gold = json.loads(gold_checklist.GOLD_PATH.read_text(encoding="utf-8"))
        by_id = {e["entry_id"]: e for e in entries}
        self.assertEqual(len(entries), 25)
        self.assertGreaterEqual(len(gold["positive_facts"]), 50)
        self.assertEqual(len(gold["negative_traps"]), 16)
        for fact in gold["positive_facts"]:
            self.assertIn(fact["entry_id"], by_id)
            self.assertIn(fact["evidence_quote"], by_id[fact["entry_id"]]["full_text"])

    def test_schema_builder_and_evaluator_on_synthetic_db(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "test.db"
            conn = schema_builder.init_db(db)
            try:
                cur = conn.cursor()
                cur.execute("INSERT INTO Entities (title, type) VALUES ('御药院', '机构')")
                e_yy = cur.lastrowid
                cur.execute("INSERT INTO Entities (title, type) VALUES ('内药局', '机构')")
                e_ny = cur.lastrowid
                cur.execute("UPDATE Entities SET canonical_entity_id = id")

                cur.execute(
                    "INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '宋至道三年(997)', '始置', 'establish', 'activate')",
                    (e_yy,),
                )
                cur.execute(
                    "INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '崇宁二年五月九日', '诏改御药院为内药局', 'rename', 'preserve')",
                    (e_yy,),
                )
                tp_yy = cur.lastrowid
                cur.execute(
                    "INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '崇宁二年五月九日', '由御药院改称内药局', 'rename', 'activate')",
                    (e_ny,),
                )
                tp_ny = cur.lastrowid
                cur.execute(
                    "INSERT INTO Relationships (subject_id, object_id, relation_type, relation_subtype) VALUES (?, ?, '前后演变', '演变·改称')",
                    (tp_yy, tp_ny),
                )
                r_id = cur.lastrowid
                cur.execute(
                    "INSERT INTO Citations (target_table, target_id, citation, quotation) VALUES ('Relationships', ?, '《宋代官制辞典》第293页「内药局」条', '崇宁二年五月九日，诏改御药院为内药局')",
                    (r_id,),
                )
                cur.execute(
                    "INSERT INTO EntityAliases (entity_id, alias, kind, quotation) VALUES (?, '御药', '简称', '①御药。')",
                    (e_yy,),
                )
                conn.commit()
                schema_builder.populate_normalized_times(conn)
                schema_builder.link_timepoint_chains(conn)
            finally:
                conn.close()

            res = evaluator.evaluate_database(db, label="synthetic")
            self.assertEqual(res["layer_a"]["quote_strict_verbatim_rate"], 1.0)
            self.assertEqual(res["layer_a"]["fk_violations"], 0)
            self.assertEqual(res["layer_a"]["pre_song_cross_count"], 0)
            # P01 (establish 997), P04 (御药院->内药局 演变·改称 1103), P13 (御药 alias) must all hit strict!
            missed_ids = {m["id"] for m in res["layer_b"]["missed_strict_facts"]}
            self.assertNotIn("P01", missed_ids)
            self.assertNotIn("P04", missed_ids)
            self.assertNotIn("P13", missed_ids)
            # T03 (not reorganize) must pass
            t03 = [t for t in res["layer_b"]["traps"] if t["id"] == "T03"][0]
            self.assertTrue(t03["passed"])

    def test_evaluator_catches_traps_and_presong_cross(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "bad.db"
            conn = schema_builder.init_db(db)
            try:
                cur = conn.cursor()
                cur.execute("INSERT INTO Entities (title, type) VALUES ('太常礼院', '机构')")
                e_tc = cur.lastrowid
                cur.execute("INSERT INTO Entities (title, type) VALUES ('审官西院', '机构')")
                e_sg = cur.lastrowid
                cur.execute("UPDATE Entities SET canonical_entity_id = id")

                cur.execute("INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '唐开元十九年（731）四月四日', '始置', 'establish', 'activate')", (e_tc,))
                tp_tang = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '宋初', '沿置', 'establish', 'activate')", (e_tc,))
                tp_song = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect) VALUES (?, '熙宁三年', '审官西院', 'establish', 'activate')", (e_sg,))
                tp_sg = cur.lastrowid
                # Two intentional traps: pre_song -> Song cross-link (T04) & 太常礼院->审官西院 evolve (T05)
                cur.execute("INSERT INTO Relationships (subject_id, object_id, relation_type, relation_subtype) VALUES (?, ?, '前后演变', '演变·改置')", (tp_tang, tp_song))
                cur.execute("INSERT INTO Relationships (subject_id, object_id, relation_type, relation_subtype) VALUES (?, ?, '前后演变', '演变·改置')", (tp_song, tp_sg))
                conn.commit()
                schema_builder.populate_normalized_times(conn)
            finally:
                conn.close()

            res = evaluator.evaluate_database(db, label="bad")
            traps = {t["id"]: t["passed"] for t in res["layer_b"]["traps"]}
            self.assertFalse(traps["T04"])
            self.assertFalse(traps["T05"])
            self.assertFalse(traps["T14"])

    def test_jaccard_stability(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p1 = Path(td) / "r1.db"
            p2 = Path(td) / "r2.db"
            for p, extra in ((p1, False), (p2, True)):
                conn = schema_builder.init_db(p)
                conn.execute("INSERT INTO Entities (title, type) VALUES ('御药院', '机构')")
                if extra:
                    conn.execute("INSERT INTO Entities (title, type) VALUES ('内药局', '机构')")
                conn.commit()
                conn.close()
            st = evaluator.jaccard_stability([p1, p2])
            self.assertAlmostEqual(st["entities_jaccard"], 0.5)

    def test_guardrails_verbatim_collective_and_presong_blocking(self) -> None:
        src = "熙宁五年七月五日，改榷货务为市易务下界，并入在京市易务。"
        # Punctuation drift gets re-anchored verbatim
        anchored = guardrails.anchor_verbatim_quote("熙宁五年七月五日,改榷货务为市易务下界", src)
        self.assertIn(anchored, src)
        self.assertEqual(anchored, "熙宁五年七月五日，改榷货务为市易务下界")

        # Collective member detection
        self.assertTrue(guardrails.is_collective_member_pair("东、西八作司", "东八作司"))
        self.assertTrue(guardrails.is_collective_member_pair("东、西八作司", "西八作司"))
        self.assertFalse(guardrails.is_collective_member_pair("东、西八作司", "街道司"))

        # JSON extraction helper
        self.assertEqual(llm_runner.extract_json_object('```json\n{"a": 1}\n```'), {"a": 1})

        # Symbolic guardrails on synthetic DB
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "guard.db"
            conn = schema_builder.init_db(db)
            try:
                cur = conn.cursor()
                cur.execute("INSERT INTO Entities (title, type) VALUES ('东、西八作司', '机构')")
                e_coll = cur.lastrowid
                cur.execute("INSERT INTO Entities (title, type) VALUES ('东八作司', '机构')")
                e_east = cur.lastrowid
                cur.execute("INSERT INTO Entities (title, type) VALUES ('勾当御药院', '官职')")
                e_off = cur.lastrowid
                cur.execute("INSERT INTO Entities (title, type) VALUES ('御药院', '机构')")
                e_yy = cur.lastrowid

                cur.execute("INSERT INTO Timepoints (entity_id, time, event) VALUES (?, '太平兴国二年', '分东、西八作司')", (e_coll,))
                tp_c = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event) VALUES (?, '太平兴国二年', '分置东八作司')", (e_east,))
                tp_e = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event) VALUES (?, '唐开元十九年', '唐置')", (e_yy,))
                tp_pre = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event) VALUES (?, '至道三年', '始置')", (e_yy,))
                tp_song = cur.lastrowid
                cur.execute("INSERT INTO Timepoints (entity_id, time, event) VALUES (?, '宋初', '置')", (e_off,))
                tp_off = cur.lastrowid

                # Collective parent -> must drop
                cur.execute("INSERT INTO Relationships (subject_id, object_id, relation_type) VALUES (?, ?, '上下级机构')", (tp_c, tp_e))
                # Pre-Song -> Song -> must drop
                cur.execute("INSERT INTO Relationships (subject_id, object_id, relation_type) VALUES (?, ?, '前后演变')", (tp_pre, tp_song))
                # Reversed staffing 官职 -> 机构 -> must flip to 机构 -> 官职
                cur.execute("INSERT INTO Relationships (subject_id, object_id, relation_type) VALUES (?, ?, '编制隶属')", (tp_off, tp_song))
                conn.commit()
                schema_builder.populate_normalized_times(conn)

                stats = guardrails.enforce_symbolic_guardrails(conn)
                self.assertEqual(stats["dropped_collective_parent"], 1)
                self.assertEqual(stats["dropped_presong_cross"], 1)
                self.assertEqual(stats["repaired_staff_direction"], 1)
                rem = conn.execute("SELECT subject_id, object_id, relation_type FROM Relationships").fetchall()
                self.assertEqual(rem, [(tp_song, tp_off, "编制隶属")])
            finally:
                conn.close()


if __name__ == "__main__":
    unittest.main()
