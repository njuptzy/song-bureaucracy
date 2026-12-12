"""关系依据须与同一草稿物化结果一致，正式详情保持独立。"""

from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from test_revision_agent import _create_sample_v2_dbs
from payload_builder import _normalized_time_payload, build_relation_details_from_dbs
from revision_store import RevisionStore


class RelationPreviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db, self.dictionary = _create_sample_v2_dbs(self.root)
        with closing(sqlite3.connect(self.dictionary)) as conn:
            conn.execute("INSERT INTO chapter1t12 VALUES (2,'乙','中央机构','124','夹具乙：乙隶甲。','{}')")
            conn.commit()
        with closing(sqlite3.connect(self.db)) as conn:
            conn.executescript("""
                INSERT INTO Relationships(id,event_id,subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES (91,NULL,1001,1002,'上下级机构','attach'),
                       (92,100,1001,1002,'兼管','attach');
                INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation)
                VALUES (33,'Relationships',91,1,'三司','宋初总掌财赋之机构。'),
                       (34,'Events',100,1,'共享事件','事件原文。');
            """)
        self.store = RevisionStore(self.db, _normalized_time_payload, dict_db=self.dictionary)

    def sources(self, db, rid):
        details = build_relation_details_from_dbs(rid, entries_db=db, dict_db=self.dictionary)
        return details["relationshipSources"][str(rid)]

    def revise(self, cid, **fields):
        return self.store.add_group({
            "reason": "夹具更换出处",
            "operations": [{"action": "update", "target_table": "Citations", "target_id": cid, "after": fields}],
        })["preview"]

    def test_replaced_source_matches_draft_copy_and_does_not_change_formal_details(self):
        preview = self.revise(33, dict_entry_id=2, citation="乙", quotation="夹具乙：乙隶甲。")
        copy = self.root / "preview.db"
        self.assertTrue(self.store.write_draft_database(copy))
        self.assertEqual(preview["relationshipSources"], {"91": self.sources(copy, 91)})
        self.assertEqual(preview["relationshipCitations"]["91"][0]["quotation"], "夹具乙：乙隶甲。")
        self.assertEqual(self.sources(self.db, 91)[0]["dictEntryId"], 1)
        self.store.undo()
        self.assertEqual(self.store.preview()["relationshipSources"], {})
        self.store.redo()
        self.assertEqual(self.store.preview()["relationshipSources"], preview["relationshipSources"])
        self.store.discard()
        self.assertEqual(self.store.preview()["relationshipCitations"], {})

    def test_moving_then_deleting_last_direct_citation_restores_event_fallback(self):
        preview = self.revise(33, target_id=92, dict_entry_id=2, citation="乙", quotation="夹具乙：乙隶甲。")
        self.assertEqual(preview["relationshipCitations"]["91"], [])
        self.assertEqual(preview["relationshipSources"]["91"], [])
        self.assertEqual([row["id"] for row in preview["relationshipCitations"]["92"]], [33])
        self.assertEqual(preview["relationshipSources"]["92"][0]["dictEntryId"], 2)
        deleted = self.store.add_group({
            "reason": "夹具删除直接引文",
            "operations": [{"action": "delete", "target_table": "Citations", "target_id": 33}],
        })["preview"]
        self.assertEqual([row["id"] for row in deleted["relationshipCitations"]["92"]], [34])
        self.assertEqual(deleted["relationshipSources"]["92"][0]["dictEntryId"], 1)

    def test_event_source_change_updates_only_linked_relation(self):
        preview = self.revise(34, dict_entry_id=2, citation="乙", quotation="新事件。")
        self.assertEqual(set(preview["relationshipSources"]), {"92"})
        self.assertEqual(preview["relationshipSources"]["92"][0]["dictEntryId"], 2)
        self.assertEqual(preview["relationshipCitations"]["92"][0]["quotation"], "新事件。")

    def test_unavailable_dictionary_keeps_new_citation_and_clears_stale_detail(self):
        self.store.dict_db = self.root / "missing.db"
        preview = self.store.add_group({
            "reason": "夹具新增引文",
            "operations": [{"action": "insert", "target_table": "Citations", "after": {
                "target_table": "Relationships", "target_id": 92,
                "dict_entry_id": 2, "citation": "乙", "quotation": "夹具乙：乙隶甲。",
            }}],
        })["preview"]
        self.assertTrue(preview["relationshipSourcesUnavailable"])
        self.assertEqual(preview["relationshipSources"], {"92": []})
        self.assertTrue(preview["relationshipCitations"]["92"][0]["id"].startswith("tmp:"))
        self.store.dict_db = self.dictionary
        self.assertEqual(self.store.preview()["relationshipSources"]["92"][0]["dictEntryId"], 2)
