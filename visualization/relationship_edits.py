"""关系的软删除（可在审查工具里撤销），不物理删除任何行。

设计约束（与仓库约定一致）：

- ``Relationships`` 行永不删除，因此它原有的 ``Citations``（史料引用）与
  ``BuildRecords``（构建理由）全部保留，既能继续核对，也不会产生孤儿引用／
  孤儿构建记录。
- 软删除状态记在同库的 ``RelationshipDeletions`` 追加式日志里，最新一条
  决定当前是否失效；``delete`` 与 ``restore`` 都留痕，所以每次操作都可追溯、
  也可再恢复。
- 结果库若存在 ``TimelineEvents``（ch1t12 主线已有），把由该关系派生的
  事件 ``active`` 置 0；恢复时只复活确实由本次删除停用、且没有被其它仍失效
  关系引用的事件。迁移本身停用的事件不会被误复活。
- 每个服务进程第一次写入前，用 SQLite 在线备份接口留一份文件级检查点。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS RelationshipDeletions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  relationship_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('delete','restore')),
  reason TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  derived_event_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_relationship_deletions_rel
  ON RelationshipDeletions(relationship_id, id);
"""

#: 进程内只备份一次，避免连续点击时反复复制整个结果库。
_backup_lock = threading.Lock()
_backup_path: Optional[Path] = None


class RelationshipEditError(Exception):
  """可预期的操作错误，直接回给页面。"""


def _timestamp() -> str:
  return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _connect(path: Path) -> sqlite3.Connection:
  conn = sqlite3.connect(str(path), timeout=15)
  conn.row_factory = sqlite3.Row
  conn.execute("PRAGMA foreign_keys = ON")
  return conn


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
  row = conn.execute(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
  ).fetchone()
  return row is not None


def _backup_once(entry_db: Path) -> Optional[Path]:
  """在线备份结果库，返回检查点路径；同进程内只做一次。"""
  global _backup_path
  with _backup_lock:
    if _backup_path is not None and _backup_path.exists():
      return _backup_path
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = entry_db.with_name(f"before-relationship-edits-{stamp}.db")
    source = sqlite3.connect(f"file:{entry_db}?mode=ro", uri=True)
    try:
      destination = sqlite3.connect(str(target))
      try:
        source.backup(destination)
      finally:
        destination.close()
    finally:
      source.close()
    _backup_path = target
    return target


def ensure_schema(conn: sqlite3.Connection) -> None:
  conn.executescript(SCHEMA)


def reset_backup_checkpoint() -> None:
  """让下一次写入重新生成文件级检查点（测试用）。"""
  global _backup_path
  with _backup_lock:
    _backup_path = None


def deleted_relationship_ids(conn: sqlite3.Connection) -> set[int]:
  """当前处于失效状态的关系 ID（取每个关系的最新一条日志）。

  只按列序取值，不要求调用方设置 row_factory。
  """
  if not _table_exists(conn, "RelationshipDeletions"):
    return set()
  rows = conn.execute(
    """
    SELECT d.relationship_id
    FROM RelationshipDeletions d
    WHERE d.id = (
      SELECT MAX(x.id) FROM RelationshipDeletions x
      WHERE x.relationship_id = d.relationship_id
    ) AND d.action = 'delete'
    """
  ).fetchall()
  return {int(row[0]) for row in rows}


def deletion_log(conn: sqlite3.Connection) -> list[dict[str, Any]]:
  """按关系返回最新一次操作，供页面列出“已删除关系”。"""
  if not _table_exists(conn, "RelationshipDeletions"):
    return []
  rows = conn.execute(
    """
    SELECT relationship_id, action, reason, actor, derived_event_ids, created_at
    FROM RelationshipDeletions d
    WHERE d.id = (
      SELECT MAX(x.id) FROM RelationshipDeletions x
      WHERE x.relationship_id = d.relationship_id
    )
    ORDER BY relationship_id
    """
  ).fetchall()
  result = []
  for row in rows:
    try:
      event_ids = json.loads(row[4])
    except (TypeError, ValueError):
      event_ids = []
    result.append(
      {
        "relationship_id": int(row[0]),
        "action": row[1],
        "reason": row[2],
        "actor": row[3],
        "derived_event_ids": event_ids if isinstance(event_ids, list) else [],
        "created_at": row[5],
      }
    )
  return result


def _relationship_refs(source_record_ids: Any) -> list[int]:
  """从 source_record_ids JSON 里取出它引用的关系 ID。"""
  try:
    refs = json.loads(source_record_ids or "[]")
  except (TypeError, ValueError):
    return []
  if not isinstance(refs, list):
    return []
  result = []
  for ref in refs:
    if not isinstance(ref, dict) or ref.get("table") != "Relationships":
      continue
    try:
      result.append(int(ref.get("id", -1)))
    except (TypeError, ValueError):
      continue
  return result


def _events_referencing(conn: sqlite3.Connection, relationship_id: int) -> list[sqlite3.Row]:
  """所有把该关系列为来源记录的事件（不论当前是否启用）。

  必须扫描全部事件、而不是只看 active=1：一个事件可能同时由两条关系派生，
  第一条关系删除时已把它停用，第二条关系再删除时就看不到它了。恢复时若只
  依赖各自的删除记录，这种多来源事件会永远停在停用状态。
  """
  if not _table_exists(conn, "TimelineEvents"):
    return []
  return [
    row
    for row in conn.execute("SELECT id, active, source_record_ids FROM TimelineEvents")
    if relationship_id in _relationship_refs(row["source_record_ids"])
  ]


def _derived_event_ids(conn: sqlite3.Connection, relationship_id: int) -> list[int]:
  """该关系派生、且当前仍启用的事件 ID（删除时要停用的那些）。"""
  return [int(row["id"]) for row in _events_referencing(conn, relationship_id) if row["active"]]


def _relationship_summary(conn: sqlite3.Connection, relationship_id: int) -> dict[str, Any]:
  row = conn.execute(
    """
    SELECT r.id, r.relation_type, r.subject_id, r.object_id,
           es.title AS subject_title, eo.title AS object_title
    FROM Relationships r
    LEFT JOIN Timepoints ts ON ts.id = r.subject_id
    LEFT JOIN Timepoints to_ ON to_.id = r.object_id
    LEFT JOIN Entities es ON es.id = ts.entity_id
    LEFT JOIN Entities eo ON eo.id = to_.entity_id
    WHERE r.id = ?
    """,
    (relationship_id,),
  ).fetchone()
  if row is None:
    raise RelationshipEditError(f"关系 {relationship_id} 不存在")
  return {
    "id": int(row["id"]),
    "relation_type": row["relation_type"],
    "subject_id": row["subject_id"],
    "object_id": row["object_id"],
    "subject_title": row["subject_title"],
    "object_title": row["object_title"],
  }


def _write(path: Path, mutate) -> dict[str, Any]:
  """在单个事务里执行 mutate(conn)，并保证先有文件级检查点。"""
  if not path.is_file():
    raise RelationshipEditError(f"结果库不存在: {path}")
  backup = _backup_once(path)
  conn = _connect(path)
  try:
    ensure_schema(conn)
    with conn:  # 事务：异常自动回滚
      result = mutate(conn)
  except sqlite3.DatabaseError as exc:
    raise RelationshipEditError(f"数据库操作失败: {exc}") from exc
  finally:
    conn.close()
  result["backup"] = str(backup) if backup else ""
  return result


def soft_delete(
  path: Path, relationship_id: int, reason: str, actor: str = "review-ui"
) -> dict[str, Any]:
  reason = (reason or "").strip()
  if not reason:
    raise RelationshipEditError("必须填写删除理由")

  def mutate(conn: sqlite3.Connection) -> dict[str, Any]:
    summary = _relationship_summary(conn, relationship_id)
    if relationship_id in deleted_relationship_ids(conn):
      raise RelationshipEditError(f"关系 {relationship_id} 已经是删除状态")
    event_ids = _derived_event_ids(conn, relationship_id)
    if event_ids:
      conn.executemany(
        "UPDATE TimelineEvents SET active = 0 WHERE id = ?", [(i,) for i in event_ids]
      )
    conn.execute(
      """
      INSERT INTO RelationshipDeletions
        (relationship_id, action, reason, actor, derived_event_ids, created_at)
      VALUES (?, 'delete', ?, ?, ?, ?)
      """,
      (relationship_id, reason, actor, json.dumps(event_ids), _timestamp()),
    )
    return {
      "ok": True,
      "action": "delete",
      "relationship": summary,
      "deactivated_event_ids": event_ids,
    }

  return _write(path, mutate)


def restore(
  path: Path, relationship_id: int, reason: str, actor: str = "review-ui"
) -> dict[str, Any]:
  reason = (reason or "").strip() or "恢复关系"

  def mutate(conn: sqlite3.Connection) -> dict[str, Any]:
    summary = _relationship_summary(conn, relationship_id)
    if relationship_id not in deleted_relationship_ids(conn):
      raise RelationshipEditError(f"关系 {relationship_id} 当前不是删除状态")
    current = next(
      (
        row
        for row in deletion_log(conn)
        if row["relationship_id"] == relationship_id
      ),
      None,
    )
    # 恢复前先把本条摘掉，剩下的失效集合才是“还有没有别的失效关系”的判断依据。
    conn.execute(
      """
      INSERT INTO RelationshipDeletions
        (relationship_id, action, reason, actor, derived_event_ids, created_at)
      VALUES (?, 'restore', ?, ?, '[]', ?)
      """,
      (relationship_id, reason, actor, _timestamp()),
    )
    still_deleted = deleted_relationship_ids(conn)
    revived = []
    if _table_exists(conn, "TimelineEvents"):
      # 重新扫描该关系的全部事件，而不是只看本次删除记录里的 ID：
      # 多来源事件可能在别的关系删除时已被停用，当时没能记进本条日志。
      for row in _events_referencing(conn, relationship_id):
        refs = set(_relationship_refs(row["source_record_ids"]))
        if refs & still_deleted:
          continue
        if row["active"]:
          continue
        conn.execute("UPDATE TimelineEvents SET active = 1 WHERE id = ?", (int(row["id"]),))
        revived.append(int(row["id"]))
    return {
      "ok": True,
      "action": "restore",
      "relationship": summary,
      "reactivated_event_ids": revived,
      "previously_deactivated_event_ids": list(current["derived_event_ids"]) if current else [],
    }

  return _write(path, mutate)
