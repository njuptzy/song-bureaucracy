"""timeline 前端读取审查工具关系软删除状态的测试。

审查工具（visualization/）把软删除写进结果库的 RelationshipDeletions 表；
本服务读取同一个库时必须同样隐藏这些关系。全部使用临时库，不触碰正式库。

运行：python3 -m unittest vis.tests.test_relationship_soft_delete
"""

import importlib.util
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER_PATH = ROOT / "vis/ch1t12-design-vis/server.py"
SPEC = importlib.util.spec_from_file_location("ch1t12_design_server_softdelete", SERVER_PATH)
SERVER = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(SERVER)

ENTRIES_SCHEMA = """
CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT);
CREATE TABLE Timepoints (
  id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT, event_type TEXT,
  lifecycle_effect TEXT, prev_id INTEGER, succ_id INTEGER,
  attr_category TEXT, attr_officer_type TEXT, attr_grade TEXT, quotation TEXT
);
CREATE TABLE Relationships (
  id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER,
  relation_type TEXT, staff_quota INTEGER, staff_type TEXT, quotation TEXT
);
CREATE TABLE Citations (
  id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER,
  citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER
);
CREATE TABLE BuildRecords (
  id INTEGER PRIMARY KEY AUTOINCREMENT, target_table TEXT, target_id INTEGER,
  source_entry TEXT, source_page TEXT, decision TEXT, created_at TEXT
);
CREATE TABLE RelationshipDeletions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, relationship_id INTEGER NOT NULL,
  action TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL DEFAULT '',
  derived_event_ids TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
INSERT INTO Entities (id, title, type) VALUES (1, '三司', '机构'), (2, '东、西八作司', '机构');
INSERT INTO Timepoints (id, entity_id, time, event, event_type, lifecycle_effect, quotation)
  VALUES (10, 1, '宋初', '置三司', 'record', 'preserve', 'q1'),
         (11, 2, '宋初', '置东西八作司', 'record', 'preserve', 'q2');
INSERT INTO Relationships (id, subject_id, object_id, relation_type, quotation)
  VALUES (100, 10, 11, '上下级机构', '先后隶三司。'),
         (101, 10, 11, '编制隶属', '编制二人。');
INSERT INTO Citations (id, target_table, target_id, citation, quotation)
  VALUES (900, 'Relationships', 100, '《辞典》第408页', '先后隶三司。'),
         (901, 'Relationships', 101, '《辞典》第125页', '编制二人。');
"""


def soft_delete(connection, relationship_id, reason="审查工具删除"):
    connection.execute(
        "INSERT INTO RelationshipDeletions"
        " (relationship_id, action, reason, actor, derived_event_ids, created_at)"
        " VALUES (?, 'delete', ?, 'review-ui', '[]', '2026-09-19 11:00:00')",
        (relationship_id, reason),
    )


def restore(connection, relationship_id):
    connection.execute(
        "INSERT INTO RelationshipDeletions"
        " (relationship_id, action, reason, actor, derived_event_ids, created_at)"
        " VALUES (?, 'restore', '恢复', 'review-ui', '[]', '2026-09-19 11:05:00')",
        (relationship_id,),
    )


class SoftDeletedRelationshipIdsTest(unittest.TestCase):
    """关系软删除状态的读取。"""

    def setUp(self):
        self.connection = sqlite3.connect(":memory:")
        self.connection.row_factory = sqlite3.Row

    def tearDown(self):
        self.connection.close()

    def test_missing_table_means_nothing_deleted(self):
        self.connection.execute(
            "CREATE TABLE Relationships (id INTEGER PRIMARY KEY)"
        )
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), set())

    def test_latest_action_decides_state(self):
        self.connection.executescript(ENTRIES_SCHEMA)
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), set())

        soft_delete(self.connection, 100)
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), {100})

        restore(self.connection, 100)
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), set())

        soft_delete(self.connection, 100, "再次删除")
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), {100})

    def test_only_deleted_relationships_are_listed(self):
        self.connection.executescript(ENTRIES_SCHEMA)
        soft_delete(self.connection, 100)
        soft_delete(self.connection, 101)
        restore(self.connection, 101)
        self.assertEqual(SERVER.soft_deleted_relationship_ids(self.connection), {100})


class EventRelationshipRefsTest(unittest.TestCase):
    """派生事件里引用了哪些关系，用于兜底过滤。"""

    def test_reads_relationship_refs_and_ignores_other_tables(self):
        event = {
            "source_record_ids": [
                {"table": "Relationships", "id": 100},
                {"table": "Timepoints", "id": 10},
            ]
        }
        self.assertEqual(SERVER._event_relationship_refs(event), {100})

    def test_accepts_json_string_and_malformed_input(self):
        self.assertEqual(
            SERVER._event_relationship_refs(
                {"source_record_ids": '[{"table": "Relationships", "id": 7}]'}
            ),
            {7},
        )
        self.assertEqual(SERVER._event_relationship_refs({"source_record_ids": "not json"}), set())
        self.assertEqual(SERVER._event_relationship_refs({}), set())


class EntityDetailsRespectsSoftDeleteTest(unittest.TestCase):
    """实体详情不应再返回已删除关系的引用。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.entries_db = root / "entries.db"
        connection = sqlite3.connect(str(self.entries_db))
        connection.executescript(ENTRIES_SCHEMA)
        connection.commit()
        self.connection = connection

        dict_db = root / "dictionary.db"
        dictionary = sqlite3.connect(str(dict_db))
        dictionary.executescript(
            "CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT,"
            " page TEXT, text TEXT, fields TEXT);"
            "INSERT INTO chapter1t12 VALUES (1, '三司', '目录', '125', '正文', '{}');"
        )
        dictionary.commit()
        dictionary.close()

        self._previous = (SERVER.ENTRIES_DB, SERVER.DICT_DB, SERVER.DICT_TABLE)
        SERVER.ENTRIES_DB = self.entries_db
        SERVER.DICT_DB = dict_db
        SERVER.DICT_TABLE = "chapter1t12"

    def tearDown(self):
        SERVER.ENTRIES_DB, SERVER.DICT_DB, SERVER.DICT_TABLE = self._previous
        self.connection.close()
        self.tmp.cleanup()

    def _relation_citation_keys(self):
        details = SERVER.build_entity_details(1)
        return {key for key in details["citations"] if key.startswith("R")}

    def test_deleted_relationship_disappears_from_entity_details(self):
        self.assertEqual(self._relation_citation_keys(), {"R100", "R101"})

        soft_delete(self.connection, 100)
        self.connection.commit()

        self.assertEqual(self._relation_citation_keys(), {"R101"})

    def test_restoring_brings_the_relationship_back(self):
        soft_delete(self.connection, 100)
        self.connection.commit()
        restore(self.connection, 100)
        self.connection.commit()

        self.assertEqual(self._relation_citation_keys(), {"R100", "R101"})

    def test_relation_details_rejects_soft_deleted_relationship(self):
        self.assertIn("relationshipSources", SERVER.build_relation_details(100))

        soft_delete(self.connection, 100)
        self.connection.commit()

        with self.assertRaises(ValueError):
            SERVER.build_relation_details(100)
        # 未删除的关系仍可读取
        self.assertIn("relationshipSources", SERVER.build_relation_details(101))


if __name__ == "__main__":
    unittest.main()
