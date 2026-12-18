import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from extraction_agent.v3 import pipeline_v3 as pipe
from extraction_agent.v3.test_scoped_identity import bundle, relation


class LocalIdentityTests(unittest.TestCase):
    def test_partial_identity_decisions_keep_one_id_with_both_citations(self):
        first, second = "甲院置北库。", "甲院北库专收金银。"
        rows = [dict(relation("甲院", "北库", quote), object_type="机构",
                     local_refs={"subject": "L1", "object": "L2"}) for quote in (first, second)]
        b = bundle(1, "甲院", first + second, [("甲院", "机构"), ("北库", "机构")], relations=rows)
        for i, e in enumerate(b["compiled"]["entities"], 1):
            e.update(quote=first, local_id=f"L{i}")
        for plan in ({"homonym_splits": [{"original_title": "北库", "splits": [
                {"new_title": "甲院北库", "evidence": [{"entry_id": 1, "quotation": first}]}]}]},
                     {"synonym_merges": [{"from_title": "北库", "to_title": "甲院北库", "evidence": []}]}):
            conn = self.build([b], plan)
            self.assertEqual(conn.execute("SELECT title FROM Entities WHERE identity_status='local'").fetchall(),
                             [("北库",)])
            citations = conn.execute("SELECT c.quotation FROM Entities e JOIN Timepoints t ON e.id=t.entity_id "
                                     "JOIN Relationships r ON t.id=r.object_tp_id JOIN Citations c ON c.target_id=r.id "
                                     "WHERE e.identity_status='local' AND c.target_table='Relationships'").fetchall()
            self.assertEqual({q for q, in citations}, {first, second})

    def build(self, source, plan):
        original = deepcopy(source)
        rows, blocked, conflicts, aliases = pipe.apply_er_plan(source, plan)
        snapshot = deepcopy(rows)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        conn, _ = pipe.materialize_v3_db(Path(tmp.name) / "test.db", rows, {},
                                        blocked_pairs=blocked, conflicts=conflicts, extra_aliases=aliases)
        self.addCleanup(conn.close)
        self.assertEqual(rows, snapshot)
        self.assertEqual(source, original)
        self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
        return conn

    def test_local_entities_keep_only_their_own_facts_and_original_quotes(self):
        source = []
        for i, parent in enumerate(["甲院", "乙院"], 1):
            quote = f"熙宁三年，{parent}置北库。"
            b = bundle(i, parent, quote, [(parent, "机构"), ("北库", "机构")],
                       relations=[relation(parent, "北库", quote)],
                       events=[dict(quote=quote, raw_time="熙宁三年", era_scope="song",
                                    atomic_ops=[dict(op="Add", target="北库")])])
            for e in b["compiled"]["entities"]:
                e["quote"] = quote
            source.append(b)
        plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": "别处北库", "entity_type": "机构", "evidence": []}]}]}
        conn = self.build(source, plan)
        locals_ = conn.execute("SELECT id,title,source_entry_id,canonical_entity_id FROM Entities "
                               "WHERE identity_status='local' ORDER BY source_entry_id").fetchall()
        self.assertEqual([(s, i) for _, s, i, _ in locals_], [("北库", 1), ("北库", 2)])
        for eid, _, i, canonical in locals_:
            self.assertEqual(eid, canonical)
            parent, quote = conn.execute("""
                SELECT e.title,c.quotation FROM Relationships r
                JOIN Timepoints a ON r.subject_tp_id=a.id JOIN Entities e ON a.entity_id=e.id
                JOIN Timepoints b ON r.object_tp_id=b.id JOIN Citations c ON c.target_id=r.id
                WHERE c.target_table='Relationships' AND b.entity_id=?""", (eid,)).fetchone()
            self.assertEqual((parent, quote), (source[i-1]["entry"]["title"], source[i-1]["entry"]["full_text"]))
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM DataConflicts WHERE entity_id=? AND "
                                          "resolution_status='open'", (eid,)).fetchone()[0], 1)
        ops = conn.execute("SELECT target_ids_json,payload_json FROM AtomicOperations").fetchall()
        self.assertEqual({tuple(json.loads(s)) for s, _ in ops}, {(e[0],) for e in locals_})
        self.assertTrue(all(json.loads(p)["target"] == "北库" for _, p in ops))

    def test_multiple_local_declarations_need_an_unambiguous_reference(self):
        q = "甲院有两处北库。"
        b = bundle(1, "甲院", q, [("甲院", "机构"), ("北库", "机构"), ("北库", "机构")],
                   relations=[relation("甲院", "北库", q)])
        for i, e in enumerate(b["compiled"]["entities"], 1):
            e.update(quote=q, local_id=f"L{i}")
        plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": "旧库", "evidence": []}]}]}
        no_ref = self.build([b], plan)
        self.assertEqual(no_ref.execute("SELECT count(*) FROM Relationships").fetchone(), (0,))
        b["compiled"]["static_attestations"]["relations_attest"][0]["local_refs"] = {"object": "L3"}
        with_ref = self.build([b], plan)
        self.assertEqual(with_ref.execute("SELECT count(*) FROM Relationships").fetchone(), (1,))

    def test_explicit_local_types_preserve_cited_legacy_relationships(self):
        q = "甲院置北库。"
        plan = {"homonym_splits": [{"original_title": "北库", "splits": [
            {"new_title": "乙院北库", "evidence": []}]}]}
        for declarations, fields, expected in [
            ([], {"object_type": "机构"}, 1), ([("北库", "机构")], {}, 1), ([], {}, 0)
        ]:
            row = dict(relation("甲院", "北库", q), **fields)
            b = bundle(1, "甲院", q, [("甲院", "机构"), *declarations], relations=[row])
            conn = self.build([b], plan)
            self.assertEqual(conn.execute("SELECT count(*) FROM Relationships").fetchone()[0], expected)
            self.assertEqual(conn.execute("SELECT count(*) FROM Entities WHERE identity_status='local' "
                                          "AND title='北库'").fetchone()[0], expected)
