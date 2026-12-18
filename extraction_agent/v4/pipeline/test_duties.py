import sqlite3
import unittest

from extraction_agent.v2_clean.schema_v2 import SCHEMA_V2_SQL
from vis.backend.evolution_atomic import duty_transfers, read_atomic_operations
from .duties import write_duties


class DutyTest(unittest.TestCase):
    def setUp(self):
        self.db = db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript(SCHEMA_V2_SQL)
        db.executemany("INSERT INTO Entities(title,type) VALUES(?,?)",
                       [(s, "机构" if i < 3 else "官职") for i, s in enumerate("甲乙丙丁戊")])
        db.executemany("INSERT INTO Events(id,raw_time,summary) VALUES(?, '未载','职事变动')",
                       [(i,) for i in range(1, 6)])

    def record(self, action, a, b=None, event=None, duty="审核账籍"):
        def point(holder):
            return self.db.execute("""INSERT INTO Timepoints(entity_id,event_id,raw_time,summary)
                VALUES(?,?,'未载',?)""", (holder, event, duty)).lastrowid
        return (dict(kind="职事", action=action, summary=duty, evidence=[action]),
                point(a), point(b) if b is not None else None)

    def cite(self, table, key, quotes):
        self.db.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
            VALUES(?,?,1,'模拟词条',?)""", (table, key, quotes[0]))

    def test_transfer_reaches_reader_with_its_own_evidence(self):
        records = [self.record("attest", 1), self.record("attest", 3),
                   self.record("transfer", 1, 2, 1), self.record("transfer", 4, 5, 1)]
        write_duties(self.db, records, self.cite)
        ops = read_atomic_operations(self.db)
        flows = list(duty_transfers(ops))
        self.assertEqual([(f["source"], f["target"], f["subtypeCode"]) for f in flows],
                         [(1, 2, 15), (4, 5, 17)])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM Duties").fetchone(), (3,))
        self.assertEqual(self.db.execute("""SELECT COUNT(*) FROM Citations
            WHERE target_table='AtomicOperations' AND quotation='transfer'""").fetchone(), (4,))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM Relationships").fetchone(), (0,))

    def test_share_join_exit_and_static_attestation(self):
        records = [self.record("share", 1, 2, 1), self.record("share", 1, 3, 1),
                   self.record("unshare", 1, 2, 2), self.record("attest", 4, 5),
                   self.record("unshare", 4, 5, 3)]
        write_duties(self.db, records, self.cite)
        ops = read_atomic_operations(self.db)
        self.assertEqual([(o["sourceIds"][0], o["op"], o["subtypeCode"]) for o in ops],
                         [(2, "Assign", 15), (3, "Assign", 15),
                          (2, "Revoke", 15), (5, "Revoke", 17)])
        self.assertEqual(len({o["targetIds"][0] for o in ops[:3]}), 1)
        self.assertFalse(list(duty_transfers(ops)))
        self.assertEqual(self.db.execute("""SELECT COUNT(*) FROM DutyAssignments
            WHERE event_id IS NULL AND action='attest' AND is_shared=1""").fetchone(), (2,))

    def test_separate_changes_are_not_transfers(self):
        records = [self.record("revoke", 1, event=1), self.record("assign", 2, event=1),
                   self.record("assign", 4, event=1), self.record("revoke", 5, event=1)]
        write_duties(self.db, records, self.cite)
        ops = read_atomic_operations(self.db)
        self.assertEqual([o["subtypeCode"] for o in ops], [14, 14, 16, 16])
        self.assertFalse(list(duty_transfers(ops)))
