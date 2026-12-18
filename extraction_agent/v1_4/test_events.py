import sqlite3
import unittest

from extraction_agent.graph.contract import hard_errors
from extraction_agent.graph.schema import schema_sql
from extraction_agent.v1_4.events import finalize_entry


class EventProjectionTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(schema_sql(local_identity=True))

    def project(self, points, edges):
        for i, (kind, effect) in enumerate(points, 1):
            self.db.execute("INSERT INTO Entities(title,type,source_entry_id) VALUES (?,'机构',1)", (str(i),))
            self.db.execute("""INSERT INTO Timepoints(entity_id,raw_time,summary,lifecycle_effect)
                            VALUES (?,'未载','测试',?)""", (i, effect))
            self.db.execute("INSERT INTO NormalizedTimes(timepoint_id,time_type) VALUES (?,'undated')", (i,))
        for a, b, action in edges:
            self.db.execute("""INSERT INTO Relationships(subject_tp_id,object_tp_id,relation_type,edge_action)
                            VALUES (?,?,?,?)""", (a, b, "前后演变" if action == "evolve" else "上下级机构", action))
        for table in ("Entities", "Timepoints", "Relationships"):
            self.db.execute(f"""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
                            SELECT ?,id,1,'出处',? || id FROM {table}""", (table, table))
        finalize_entry(self.db, {i: k for i, (k, _) in enumerate(points, 1)},
                       dict.fromkeys(range(1, len(edges) + 1)))
        self.assertFalse(any(hard_errors(self.db).values()))
        return [r[0] for r in self.db.execute("SELECT subtype_code FROM AtomicOperations ORDER BY id")]

    def test_attested_edges_do_not_create_events(self):
        self.assertEqual(self.project([("record", "attest")] * 2, [(1, 2, "attest")]), [])
        self.assertEqual(self.db.execute("SELECT count(*) FROM Events").fetchone()[0], 0)

    def test_reparent_and_unrelated_establishment(self):
        points = [("affiliation_change", "preserve")] * 3 + [("establish", "activate")]
        self.assertEqual(self.project(points, [(1, 3, "detach"), (2, 3, "attach")]), [12, 12, 1])
        self.assertEqual(self.db.execute("SELECT count(*) FROM Events").fetchone()[0], 2)
        self.db.rollback()
        self.assertEqual(self.db.execute("SELECT count(*) FROM Events").fetchone()[0], 0)

    def test_split_preserves_distinct_edge_evidence(self):
        points = [("split", "deactivate"), ("split", "activate"), ("split", "activate")]
        self.assertEqual(self.project(points, [(1, 2, "evolve"), (1, 3, "evolve")]), [5])
        quotes = self.db.execute("SELECT quotation FROM Citations WHERE target_table='AtomicOperations'")
        self.assertEqual({r[0] for r in quotes}, {"Relationships1", "Relationships2"})

    def test_duty_transfer_does_not_terminate_holder(self):
        self.assertEqual(self.project([("duty_transfer", "preserve")] * 2, [(1, 2, "evolve")]), [])
