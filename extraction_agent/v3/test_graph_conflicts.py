import json
import unittest

from extraction_agent.v3.graph_conflicts import record_graph_conflicts
from extraction_agent.v3.test_temporal_contract import materialize


class GraphConflictsTests(unittest.TestCase):
    def graph(self, source, target, op="Rename"):
        quote = "元丰五年，甲院改名乙院。"
        structure = f"旧制，{target}隶{source}。"
        conn, _ = materialize(quote + structure, [("甲院", "机构"), ("乙院", "机构")], [
            {"op": op, "source": "甲院", "target": "乙院", "quote": quote},
        ], static={"relations_attest": [
            {"subject": source, "object": target, "relation_type": "上下级机构", "quote": structure},
        ]})
        self.addCleanup(conn.close)
        return conn, quote, structure

    def test_both_directions_preserve_independent_sources_and_expert_decision(self):
        for pair in (("甲院", "乙院"), ("乙院", "甲院")):
            with self.subTest(pair=pair):
                conn, quote, structure = self.graph(*pair)
                self.assertEqual(record_graph_conflicts(conn), 1)
                self.assertTrue(conn.in_transaction)
                cid, status, raw = conn.execute(
                    "SELECT id, resolution_status, sources_json FROM DataConflicts ORDER BY id DESC LIMIT 1"
                ).fetchone()
                self.assertEqual(status, "open")
                sources = json.loads(raw)
                self.assertEqual([r["citations"][0]["quotation"] for r in sources["relations"]],
                                 [quote, structure])
                conn.execute("UPDATE DataConflicts SET resolution_status='resolved' WHERE id=?", (cid,))
                self.assertEqual(record_graph_conflicts(conn), 0)
                self.assertEqual(conn.execute("SELECT resolution_status FROM DataConflicts WHERE id=?",
                                              (cid,)).fetchone()[0], "resolved")

    def test_conversion_is_not_rename_even_if_quotation_contains_rename_text(self):
        conn, _, _ = self.graph("乙院", "甲院", "Convert")
        self.assertEqual(conn.execute("SELECT count(*) FROM Relationships").fetchone()[0], 2)
        self.assertEqual(record_graph_conflicts(conn), 0)
