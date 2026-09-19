"""关系软删除测试：用临时库验证，绝不触碰正式结果库。

运行：
    python3 -m unittest visualization.test_relationship_edits
或（从 visualization/ 目录）：
    python3 -m unittest test_relationship_edits
"""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import relationship_edits as edits  # noqa: E402

BASE_SCHEMA = """
CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL, quotation TEXT);
CREATE TABLE Timepoints (
  id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL, time TEXT, event TEXT,
  event_type TEXT, lifecycle_effect TEXT,
  FOREIGN KEY (entity_id) REFERENCES Entities(id)
);
CREATE TABLE Relationships (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject_id INTEGER NOT NULL, object_id INTEGER NOT NULL,
  relation_type TEXT, staff_quota INTEGER, staff_type TEXT, quotation TEXT,
  FOREIGN KEY (subject_id) REFERENCES Timepoints(id),
  FOREIGN KEY (object_id) REFERENCES Timepoints(id)
);
CREATE TABLE Citations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
  citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER DEFAULT 0
);
CREATE TABLE BuildRecords (
  id INTEGER PRIMARY KEY AUTOINCREMENT, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
  source_entry TEXT NOT NULL, source_page TEXT, decision TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
"""

TIMELINE_SCHEMA = """
CREATE TABLE TimelineEvents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_key TEXT NOT NULL UNIQUE,
  entity_id INTEGER NOT NULL, source_entity_id INTEGER, target_entity_id INTEGER,
  relation_type TEXT, lane TEXT, event_type TEXT NOT NULL, time_type TEXT NOT NULL,
  event_time TEXT, review_status TEXT NOT NULL,
  source_record_ids TEXT NOT NULL, event_evidence_ids TEXT NOT NULL,
  field_overrides TEXT NOT NULL DEFAULT '{}', active INTEGER NOT NULL DEFAULT 1
);
"""


class RelationshipEditTests(unittest.TestCase):
  def setUp(self) -> None:
    edits.reset_backup_checkpoint()
    self._tmp = tempfile.TemporaryDirectory()
    self.db = Path(self._tmp.name) / "entries.db"
    conn = sqlite3.connect(str(self.db))
    conn.executescript(BASE_SCHEMA)
    conn.executescript(
      """
      INSERT INTO Entities (id, title, type) VALUES (1, '三司', '机构'), (2, '东、西八作司', '机构');
      INSERT INTO Timepoints (id, entity_id, time, event) VALUES
        (10, 1, '宋初', '置三司'), (11, 2, '宋初', '置东西八作司');
      INSERT INTO Relationships (id, subject_id, object_id, relation_type, quotation)
        VALUES (100, 10, 11, '上下级机构', '先后隶三司。'),
               (101, 11, 10, '上下级机构', '另一条测试关系。');
      INSERT INTO Citations (target_table, target_id, citation, quotation, note)
        VALUES ('Relationships', 100, '《宋代官制辞典》第408页', '先后隶三司。', '原文明载'),
               ('Relationships', 100, '《宋代官制辞典》第408页', '先后隶三司。', NULL);
      INSERT INTO BuildRecords (target_table, target_id, source_entry, decision)
        VALUES ('Relationships', 100, '东、西八作司', '建立三司与东西八作司的上下级关系。');
      """
    )
    conn.commit()
    conn.close()

  def tearDown(self) -> None:
    self._tmp.cleanup()

  # -- 辅助 ---------------------------------------------------------------

  def _add_timeline_table(self, events) -> None:
    conn = sqlite3.connect(str(self.db))
    conn.executescript(TIMELINE_SCHEMA)
    for key, refs in events:
      conn.execute(
        """
        INSERT INTO TimelineEvents
          (source_key, entity_id, source_entity_id, target_entity_id, relation_type,
           lane, event_type, time_type, review_status, source_record_ids, event_evidence_ids)
        VALUES (?, 1, 1, 2, '上下级机构', 'affiliation', 'observed', 'unknown', 'pending', ?, '[]')
        """,
        (key, json.dumps([{"table": "Relationships", "id": r} for r in refs])),
      )
    conn.commit()
    conn.close()

  def _scalar(self, sql: str, params=()):
    conn = sqlite3.connect(f"file:{self.db}?mode=ro", uri=True)
    try:
      return conn.execute(sql, params).fetchone()
    finally:
      conn.close()

  def _counts(self) -> tuple[int, int, int]:
    return (
      self._scalar("SELECT COUNT(*) FROM Relationships")[0],
      self._scalar("SELECT COUNT(*) FROM Citations")[0],
      self._scalar("SELECT COUNT(*) FROM BuildRecords")[0],
    )

  # -- 测试 ---------------------------------------------------------------

  def test_soft_delete_hides_relationship_and_keeps_audit_rows(self):
    before = self._counts()
    result = edits.soft_delete(self.db, 100, "原文只说先后隶，不能证明全程存续")
    self.assertTrue(result["ok"])
    self.assertEqual(result["relationship"]["subject_title"], "三司")
    self.assertEqual(result["relationship"]["object_title"], "东、西八作司")
    conn = sqlite3.connect(str(self.db))
    try:
      self.assertIn(100, edits.deleted_relationship_ids(conn))
    finally:
      conn.close()
    # 物理行、引用与构建记录一条都不许少
    self.assertEqual(self._counts(), before)
    self.assertEqual(self._scalar("SELECT COUNT(*) FROM Citations WHERE target_id=100")[0], 2)
    self.assertEqual(self._scalar("SELECT COUNT(*) FROM BuildRecords WHERE target_id=100")[0], 1)

  def test_delete_requires_reason_and_existing_relationship(self):
    with self.assertRaises(edits.RelationshipEditError):
      edits.soft_delete(self.db, 100, "   ")
    with self.assertRaises(edits.RelationshipEditError):
      edits.soft_delete(self.db, 9999, "不存在的 ID")
    self.assertEqual(self._counts()[0], 2)

  def test_double_delete_is_rejected(self):
    edits.soft_delete(self.db, 100, "第一次")
    with self.assertRaises(edits.RelationshipEditError):
      edits.soft_delete(self.db, 100, "第二次")

  def test_restore_clears_state_and_keeps_history(self):
    edits.soft_delete(self.db, 100, "删除理由")
    edits.restore(self.db, 100, "恢复理由")
    conn = sqlite3.connect(str(self.db))
    try:
      self.assertNotIn(100, edits.deleted_relationship_ids(conn))
      actions = [r[0] for r in conn.execute(
        "SELECT action FROM RelationshipDeletions WHERE relationship_id=100 ORDER BY id"
      )]
      self.assertEqual(actions, ["delete", "restore"])
    finally:
      conn.close()
    with self.assertRaises(edits.RelationshipEditError):
      edits.restore(self.db, 100, "重复恢复")

  def test_delete_deactivates_derived_events_and_restore_revives_them(self):
    self._add_timeline_table([("R100", [100])])
    result = edits.soft_delete(self.db, 100, "级联测试")
    self.assertEqual(result["deactivated_event_ids"], [1])
    self.assertEqual(self._scalar("SELECT active FROM TimelineEvents WHERE source_key='R100'")[0], 0)
    restored = edits.restore(self.db, 100, "级联恢复")
    self.assertEqual(restored["reactivated_event_ids"], [1])
    self.assertEqual(self._scalar("SELECT active FROM TimelineEvents WHERE source_key='R100'")[0], 1)

  def test_event_shared_by_two_relationships_stays_inactive_until_both_restored(self):
    """多来源事件：一条关系还没恢复时，不能提前把它复活。"""
    self._add_timeline_table([("MULTI", [100, 101])])
    edits.soft_delete(self.db, 100, "之一")
    edits.soft_delete(self.db, 101, "之二")
    self.assertEqual(self._scalar("SELECT active FROM TimelineEvents WHERE source_key='MULTI'")[0], 0)
    edits.restore(self.db, 100, "只恢复之一")
    self.assertEqual(self._scalar("SELECT active FROM TimelineEvents WHERE source_key='MULTI'")[0], 0)
    edits.restore(self.db, 101, "恢复之二")
    self.assertEqual(self._scalar("SELECT active FROM TimelineEvents WHERE source_key='MULTI'")[0], 1)

  def test_works_without_timeline_events_table(self):
    result = edits.soft_delete(self.db, 100, "该库没有 TimelineEvents")
    self.assertEqual(result["deactivated_event_ids"], [])
    self.assertTrue(edits.restore(self.db, 100, "恢复")["ok"])

  def test_writes_file_level_checkpoint_before_first_change(self):
    self.assertFalse(list(self.db.parent.glob("before-relationship-edits-*.db")))
    result = edits.soft_delete(self.db, 100, "留下检查点")
    backup = Path(result["backup"])
    self.assertTrue(backup.is_file())
    # 检查点是“改动前”的快照：里面不应有本次才建立的软删除表。
    conn = sqlite3.connect(f"file:{backup}?mode=ro", uri=True)
    try:
      has_table = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='RelationshipDeletions'"
      ).fetchone()
      self.assertIsNone(has_table)
      self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
    finally:
      conn.close()

  def test_database_stays_consistent(self):
    edits.soft_delete(self.db, 100, "完整性")
    conn = sqlite3.connect(f"file:{self.db}?mode=ro", uri=True)
    try:
      self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
      self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
    finally:
      conn.close()


if __name__ == "__main__":
  unittest.main()
