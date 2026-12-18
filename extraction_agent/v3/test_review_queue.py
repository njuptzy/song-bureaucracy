import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from extraction_agent.v3.review_queue import write_review_queue


def pending(entry=8, quote="元丰五年置甲院。", **changes):
    decision = {
        "source_entry_id": entry, "original_name": "甲院", "candidates": ["甲院一", "甲院二"],
        "path": ["entities", 0, "title"], "status": "unresolved", "era_scope": "", "raw_time": "",
        "evidence": [{"entry_id": entry, "quotation": quote}], **changes,
    }
    return {
        "review_scope": "entity_admission", "reason": "identity_unresolved",
        "dict_entry_id": entry, "quotation": quote, "record_kind": "Entities",
        "path": ["entities", 0], "record": {"type": "机构", "local_id": "e1"},
        "identity_decisions": [decision],
    }


class ReviewQueueTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.execute("CREATE TABLE DataConflicts (id INTEGER PRIMARY KEY, summary, sources_json, resolution_status)")
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "review_queue.jsonl"

    def insert(self, source, status="open"):
        self.conn.execute("INSERT INTO DataConflicts VALUES(NULL,'待核',?,?)", (json.dumps(source), status))

    def export(self):
        self.conn.execute("PRAGMA query_only=ON")
        stats = write_review_queue(self.conn, self.path)
        return stats, [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]

    def test_only_open_and_keeps_each_original_record(self):
        entity = pending()
        self.insert(entity)
        self.insert(entity, "coexist")
        self.insert({"reason": "entity_identity_unknown"})
        self.insert(entity, "resolved")
        path = ["static_attestations", "relations_attest", 2]
        relation = pending(path=path + ["object"], candidates=["甲院二", "甲院一"])
        relation.update(path=path, record_kind="Relationships(attest)",
                        record={"object_type": "机构", "local_refs": {"object": "e1", "subject": "e2"}})
        self.insert(relation)
        self.insert({"review_scope": "stage3"})
        stats, groups = self.export()
        self.assertEqual([g["conflict_ids"] for g in groups], [[1, 5], [3], [6]])
        self.assertEqual([r["source"] for r in groups[0]["records"]], [entity, relation])
        self.assertEqual(stats["open_records"], 4)
        self.assertEqual(stats["review_groups"], 3)
        self.assertEqual(stats["records_by_category"], {"identity_unresolved": 2,
                         "entity_identity_unknown": 1, "stage3": 1})
        self.assertEqual(stats["groups_by_category"]["identity_unresolved"], 1)
        self.assertTrue(self.conn.in_transaction)

    def test_split_different_scopes_and_never_group_missing_or_ambiguous_evidence(self):
        multiple = pending()
        multiple["identity_decisions"].append(pending(original_name="乙院")["identity_decisions"][0])
        for source in [pending(), pending(entry=9), pending(quote="甲院之设，始于元丰。"),
                       pending(raw_time="元丰五年"), pending(era_scope="pre_song"), pending(candidates=["甲院二"]),
                       dict(pending(), record={"local_id": "e2", "type": "机构"}),
                       dict(pending(), record={"local_id": "e1", "type": "官职"}),
                       dict(pending(), event={"raw_time": "元丰三年"}), multiple, multiple,
                       pending(quote=""), pending(quote=""), pending(evidence=[]), pending(evidence=[])]:
            self.insert(source)
        stats, groups = self.export()
        self.assertEqual(stats["review_groups"], 15)
        self.assertEqual([g["conflict_ids"] for g in groups], [[i] for i in range(1, 16)])

    def test_malformed_sources_remain_addressable(self):
        malformed = dict(pending(), record={"type": ["机构"]})
        for item in (malformed, malformed, {"reason": []}, []):
            self.insert(item)
        self.conn.execute("INSERT INTO DataConflicts VALUES(NULL,'待核','{','open')")
        stats, groups = self.export()
        self.assertEqual(stats["review_groups"], 5)
        self.assertEqual(stats["records_by_category"]["unclassified"], 3)
        self.assertEqual(groups[-1]["records"][0]["source"], "{")
