import json
import tempfile
import unittest
from pathlib import Path

from extraction_agent.v2_clean import contract, pipeline_v2, schema_v2, stage5_conflict_adjudicator as stage5


class PublicationContractTest(unittest.TestCase):
    def test_publication_rejects_lost_event_structure_and_operation_evidence(self):
        text = "甲署置乙署为属。"
        entry = {"entry_id": 1, "title": "甲署", "page": "1", "full_text": text}
        bundle = {"entry": entry, "compiled": {
            "entities": [{"title": title, "type": "机构", "quote": text} for title in ("甲署", "乙署")],
            "events": [{"raw_time": "原文未载", "summary": text, "quote": text,
                        "atomic_ops": [{"op": "Attach", "parent": "甲署", "child": "乙署"}]}],
        }}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "candidate.db"
            conn, _ = pipeline_v2.materialize_v2_db(path, [bundle], {"甲署": [entry]},
                                                    blocked_pairs=[], conflicts=[], extra_aliases=[])
            self.addCleanup(conn.close)
            def accept():
                pipeline_v2.require_acceptance(pipeline_v2.verify_acceptance(path, {1: entry}))
            accept()
            changes = [
                ("DELETE FROM Citations WHERE target_table='AtomicOperations'", "operations_without_citations"),
                ("UPDATE Events SET participants_json='[1]'", "invalid_event_participants"),
                ("UPDATE Relationships SET event_id=NULL", "dynamic_relations_without_event"),
            ]
            for mutation, _ in changes:
                self.assertGreater(conn.execute(mutation).rowcount, 0)
            conn.commit()
            with self.assertRaises(ValueError) as rejected:
                accept()
            for _, error in changes:
                self.assertIn(error, str(rejected.exception))

    def test_fk_valid_wrong_relation_is_rejected_and_preserved_for_review(self):
        text = "甲官领乙官。"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.db"
            conn = schema_v2.init_v2_db(path)
            try:
                for n, name in enumerate(("甲官", "乙官"), 1):
                    conn.execute("INSERT INTO Entities(id,title,type) VALUES (?,?,'官职')", (n, name))
                    conn.execute("INSERT INTO Timepoints(id,entity_id,raw_time,summary) VALUES (?,?,'原文未载',?)", (n, n, text))
                    for table in ("Entities", "Timepoints"):
                        conn.execute("INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation) "
                                     "VALUES(?,?,7,'测试',?)", (table, n, text))
                conn.execute("""INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action)
                                VALUES (1,1,2,'上下级机构','attest')""")
                conn.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
                                VALUES ('Relationships',1,7,'测试',?)""", (text,))
                schema_v2.populate_normalized_times(conn)
                conn.commit()
                self.assertFalse(conn.execute("PRAGMA foreign_key_check").fetchall())
                report = pipeline_v2.verify_acceptance(path, {7: {"full_text": text}})
                with self.assertRaisesRegex(ValueError, "relation_endpoints"):
                    pipeline_v2.require_acceptance(report)
                contract.quarantine_relations(conn, contract.invalid_relations(conn))
                conn.commit()
                pipeline_v2.require_acceptance(pipeline_v2.verify_acceptance(path, {7: {"full_text": text}}))
                saved, = conn.execute("SELECT sources_json FROM DataConflicts").fetchone()
                self.assertEqual(json.loads(saved)["citations"][0]["quotation"], text)
                self.assertEqual(stage5.collect_conflict_cases(conn, {}, {}), [])
                with self.assertRaises(FileExistsError):
                    schema_v2.init_v2_db(path)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM Entities").fetchone()[0], 2)
            finally:
                conn.close()
