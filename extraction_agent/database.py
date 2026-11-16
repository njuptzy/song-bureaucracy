"""两阶段官制抽取系统的 SQLite 数据库管理层，封装《宋代官制辞典》只读检索与实体、时间点、关系、引文、补抽事实／别称及构建溯源的事务化 CRUD。
"""

import sqlite3
import json
from database_relations import DatabaseRelationsMixin
import re
from contextlib import contextmanager
from typing import Optional, Dict, List, Any, Tuple


class Database(DatabaseRelationsMixin):
  """
  数据库管理类，负责管理《辞典》数据库和结构化数据数据库
  """

  def __init__(self, dict_db_path: str, dict_table: str, entry_db_path: str):
    """
    初始化 Database 实例

    Args:
      dict_db_path: 《辞典》数据库路径
      dict_table: 《辞典》数据表名
      entry_db_path: 结构化数据数据库路径（包含 Entities, Timepoints, Relationships, Citations 表）
    """
    self.dict_db_path = dict_db_path
    self.dict_table = dict_table
    self.entry_db_path = entry_db_path
    self._transaction_depth = 0
    self._savepoint_counter = 0

    # 建立数据库连接
    self._dict_conn = sqlite3.connect(self.dict_db_path)
    self._entry_conn = sqlite3.connect(self.entry_db_path)

    # 启用外键约束（SQLite 默认关闭）
    self._entry_conn.execute("PRAGMA foreign_keys = ON")

    # 初始化结构化数据表
    self._init_tables()

  def _commit(self):
    """Commit immediately unless an outer entry transaction is active."""
    if self._transaction_depth == 0:
      self._entry_conn.commit()

  def _rollback(self):
    """Rollback immediately unless an outer entry transaction owns rollback."""
    if self._transaction_depth == 0:
      self._entry_conn.rollback()

  @contextmanager
  def entry_transaction(self):
    """将单个辞典词条的全部数据库写入包裹在同一个外层 SQLite 事务（嵌套调用自动降级为 `SAVEPOINT`）中。

    原子 CRUD 方法通过 `_commit()`/`_rollback()` 协作，确保只有词条整体抽取成功时才真正落盘提交。

    Yields:
        当前激活事务作用域（供 `with db.entry_transaction():` 使用）。
    """
    outermost = self._transaction_depth == 0
    savepoint_name = None
    if outermost:
      self._entry_conn.execute("BEGIN")
    else:
      self._savepoint_counter += 1
      savepoint_name = f"entry_nested_{self._savepoint_counter}"
      self._entry_conn.execute(f"SAVEPOINT {savepoint_name}")
    self._transaction_depth += 1
    try:
      yield
      self._transaction_depth -= 1
      if outermost:
        self._entry_conn.commit()
      else:
        self._entry_conn.execute(f"RELEASE SAVEPOINT {savepoint_name}")
    except Exception:
      self._transaction_depth -= 1
      if outermost:
        self._entry_conn.rollback()
      else:
        self._entry_conn.execute(f"ROLLBACK TO SAVEPOINT {savepoint_name}")
        self._entry_conn.execute(f"RELEASE SAVEPOINT {savepoint_name}")
      raise

  def close(self):
    """关闭所有数据库连接"""
    if self._dict_conn is not None:
      self._dict_conn.close()
      self._dict_conn = None
    if self._entry_conn is not None:
      self._entry_conn.close()
      self._entry_conn = None

  def __enter__(self):
    """进入上下文管理器并返回当前 `Database` 实例。

    Returns:
        当前 `Database` 实例自身。
    """
    return self

  def __exit__(self, exc_type, exc_val, exc_tb):
    """退出上下文管理器时关闭辞典库与结果库连接。

    Args:
        exc_type: 异常类型或 None。
        exc_val: 异常实例或 None。
        exc_tb: 异常回溯栈或 None。
    """
    self.close()

  def _recreate_tables(self):
    """重建结构化数据表（Entities, Timepoints, Relationships, Citations）"""
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute("DROP TABLE IF EXISTS TimepointFacts")
      cursor.execute("DROP TABLE IF EXISTS EntityAliases")
      cursor.execute("DROP TABLE IF EXISTS BuildRecords")
      cursor.execute("DROP TABLE IF EXISTS Citations")
      cursor.execute("DROP TABLE IF EXISTS Relationships")
      cursor.execute("DROP TABLE IF EXISTS Timepoints")
      cursor.execute("DROP TABLE IF EXISTS Entities")
      self._init_tables()
      self._commit()
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def _init_tables(self):
    """初始化结构化数据表（Entities, Timepoints, Relationships, Citations）"""
    if not self._entry_conn.in_transaction:
      self._entry_conn.execute("BEGIN")
    cursor = self._entry_conn.cursor()
    try:
      # Entities 表
      cursor.execute("""
        CREATE TABLE IF NOT EXISTS Entities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          type TEXT
        )
      """)

      # Timepoints 表
      cursor.execute("""
        CREATE TABLE IF NOT EXISTS Timepoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_id INTEGER NOT NULL,
          time TEXT,
          event TEXT,
          event_type TEXT NOT NULL DEFAULT 'record',
          lifecycle_effect TEXT NOT NULL DEFAULT 'preserve',
          prev_id INTEGER,
          succ_id INTEGER,
          attr_category TEXT,
          attr_officer_type TEXT,
          attr_grade TEXT,
          FOREIGN KEY (entity_id) REFERENCES Entities(id),
          FOREIGN KEY (prev_id) REFERENCES Timepoints(id),
          FOREIGN KEY (succ_id) REFERENCES Timepoints(id)
        )
      """)

      # Relationships 表
      cursor.execute("""
        CREATE TABLE IF NOT EXISTS Relationships (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL,
          object_id INTEGER NOT NULL,
          relation_type TEXT,
          staff_quota INTEGER,
          staff_type TEXT,
          FOREIGN KEY (subject_id) REFERENCES Timepoints(id),
          FOREIGN KEY (object_id) REFERENCES Timepoints(id)
        )
      """)

      # Citations 表
      cursor.execute("""
        CREATE TABLE IF NOT EXISTS Citations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_table TEXT NOT NULL,
          target_id INTEGER NOT NULL,
          citation TEXT,
          quotation TEXT,
          note TEXT,
          conflict_flag INTEGER DEFAULT 0
        )
      """)

      # Additive migration: opening an old extraction output retains every old column.
      additions = {
        "Entities": {"quotation": "TEXT"},
        "Timepoints": {"attr_nature": "TEXT", "attr_system": "TEXT", "quotation": "TEXT",
                       "event_type": "TEXT NOT NULL DEFAULT 'record'",
                       "lifecycle_effect": "TEXT NOT NULL DEFAULT 'preserve'"},
        "Relationships": {"staff_role": "TEXT", "quota_text": "TEXT",
                          "relation_subtype": "TEXT", "quotation": "TEXT"},
      }
      for table, fields in additions.items():
        existing = {row[1] for row in cursor.execute(f"PRAGMA table_info({table})")}
        for name, definition in fields.items():
          if name not in existing:
            cursor.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
      cursor.execute("""CREATE TABLE IF NOT EXISTS TimepointFacts (
        id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL REFERENCES Entities(id),
        timepoint_id INTEGER REFERENCES Timepoints(id), context_org TEXT, raw_time TEXT,
        fact_type TEXT NOT NULL CHECK(fact_type IN ('duty','appointment','staffing_total')),
        content TEXT NOT NULL, quotation TEXT NOT NULL)""")
      cursor.execute("""CREATE TABLE IF NOT EXISTS EntityAliases (
        id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL REFERENCES Entities(id),
        alias TEXT NOT NULL, alias_kind TEXT NOT NULL, raw_time TEXT, quotation TEXT NOT NULL,
        context_org TEXT, time_role TEXT DEFAULT 'unknown', scope TEXT DEFAULT 'unknown')""")
      for name, definition in {"context_org": "TEXT", "time_role": "TEXT DEFAULT 'unknown'",
                               "scope": "TEXT DEFAULT 'unknown'"}.items():
        if name not in {r[1] for r in cursor.execute("PRAGMA table_info(EntityAliases)")}:
          cursor.execute(f"ALTER TABLE EntityAliases ADD COLUMN {name} {definition}")
      cursor.execute("""CREATE TABLE IF NOT EXISTS BuildRecords (
        id INTEGER PRIMARY KEY, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
        source_entry TEXT, source_page TEXT, decision TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
      self._expand_target_table_check(cursor, "BuildRecords")
      self._expand_target_table_check(cursor, "Citations")
      self._commit()
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def _expand_target_table_check(self, cursor, table):
    """在初始化当前抽取输出库事务内，保留旧表数据与索引的同时无损扩展 `Citations`/`BuildRecords` 的 `target_table` CHECK 白名单。

    Args:
        cursor: 当前结果库初始化游标。
        table: 需要检查并扩展约束的表名（`'Citations'` 或 `'BuildRecords'`）。
    """
    row = cursor.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
    if not row or not row[0]:
      return
    old_sql = row[0]
    pattern = re.compile(r"(CHECK\s*\(\s*[\"`\[]?target_table[\"`\]]?\s+IN\s*\()([^)]*)(\)\s*\))", re.I)
    changed = False

    def extend(match):
      nonlocal changed
      body = match.group(2)
      present = re.findall(r"['\"]([^'\"]+)['\"]", body)
      missing = [name for name in ("TimepointFacts", "EntityAliases") if name not in present]
      if not missing:
        return match.group(0)
      changed = True
      body = body.rstrip() + (", " if body.strip() else "") + ", ".join("'" + name + "'" for name in missing)
      return match.group(1) + body + match.group(3)

    expanded = pattern.sub(extend, old_sql)
    if not changed:
      return
    temp = "_supplement_migrate_" + table
    if cursor.execute("SELECT 1 FROM sqlite_master WHERE name=?", (temp,)).fetchone():
      raise ValueError("Migration temporary table already exists: " + temp)
    # Replace only the CREATE TABLE identifier; preserve every old column/check.
    expanded = re.sub(r'^(CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?:"[^".]+"|`[^`.]+`|\[[^]\.]+\]|[^\s(]+)',
                      lambda m: m.group(1) + '"' + temp + '"', expanded, count=1, flags=re.I)
    dependents = [r[0] for r in cursor.execute(
      "SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL", (table,))]
    columns = [r[1] for r in cursor.execute(f'PRAGMA table_xinfo("{table}")') if r[6] == 0]
    quoted_columns = ",".join('"' + name.replace('"', '""') + '"' for name in columns)
    cursor.execute(expanded)
    cursor.execute(f'INSERT INTO "{temp}" ({quoted_columns}) SELECT {quoted_columns} FROM "{table}"')
    cursor.execute(f'DROP TABLE "{table}"')
    cursor.execute(f'ALTER TABLE "{temp}" RENAME TO "{table}"')
    for statement in dependents:
      cursor.execute(statement)

  # ========== 查询《辞典》索引 ==========

  def get_dictionary_index(self) -> List[Dict[str, Any]]:
    """按词条主键顺序读取《宋代官制辞典》全表 `'title-page'` 索引列表。

    Returns:
        `'词条名-页码'` 字符串列表（查询异常时返回含 `error` 键的字典）。
    """
    cursor = self._dict_conn.cursor()
    try:
      cursor.execute(f"SELECT id, title, page FROM {self.dict_table} ORDER BY id")
      rows = cursor.fetchall()
      entries = [f"{title}-{page}" for (id, title, page) in rows]
      return entries
    except Exception as e:
      self._dict_conn.rollback()
      return {"error": str(e)}
    finally:
      cursor.close()

  # ========== 查询《辞典》原始文献 ==========

  def search_dictionary(self, title: str, page: str) -> Dict[str, Any]:
    """
    查询《辞典》原始文献

    Args:
      title: 词条名称
      page: 页码

    Returns:
      词条对象结构，如果未找到则返回 {"error": "..."}
    """
    cursor = self._dict_conn.cursor()
    try:
      cursor.execute(
        f"""
        SELECT id, title, catalog, page, text, fields
        FROM {self.dict_table}
        WHERE title = ? AND page = ?
        """,
        (title, str(page))
      )
      row = cursor.fetchone()
      if row is None:
        return {"error": f"未找到《辞典》条目: {title} (页码: {page})"}

      return {
        "id": str(row[0]),
        "title": row[1],
        "catalog": row[2],
        "page": row[3],
        "text": row[4],
        "fields": json.loads(row[5]) if row[5] else {}
      }
    except Exception as e:
      self._dict_conn.rollback()
      return {"error": str(e)}
    finally:
      cursor.close()

  # ========== 获取条目表索引 ==========

  def get_entities_index(self) -> List[str]:
    """按主键升序导出当前结果库中所有实体的 `'ID=... | title=... | type=...'` 索引行列表。

    Returns:
        格式化后的实体索引字符串列表（异常时返回含 `error` 键的字典）。
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(f"SELECT id, title, type FROM Entities ORDER BY id")
      rows = cursor.fetchall()
      entries = [
        f"ID={entity_id} | title={title} | type={entity_type or '未知'}"
        for (entity_id, title, entity_type) in rows
      ]
      return entries
    except Exception as e:
      self._rollback()
      return {"error": str(e)}
    finally:
      cursor.close()

  def get_entities_index_filtered(self, ids) -> List[str]:
    """按给定 id 集合返回实体索引行，用于上下文压缩时只发候选实体。

    Args:
      ids: 可迭代的 entity_id；空集合直接返回 []。
    Returns:
      与 get_entities_index 相同的字符串列表（不存在的 id 自动忽略）。
    """
    id_list = list({int(x) for x in ids if x is not None})
    if not id_list:
      return []
    cursor = self._entry_conn.cursor()
    try:
      placeholders = ",".join("?" * len(id_list))
      cursor.execute(
        f"SELECT id, title, type FROM Entities WHERE id IN ({placeholders}) ORDER BY id",
        id_list,
      )
      rows = cursor.fetchall()
      return [
        f"ID={entity_id} | title={title} | type={entity_type or '未知'}"
        for (entity_id, title, entity_type) in rows
      ]
    except Exception:
      self._rollback()
      return []
    finally:
      cursor.close()

  def get_entities_id_by_title_pattern(self, pattern: str, limit: int = 8) -> List[int]:
    """按 title 子串/前缀宽松匹配返回 entity_id，用于候选实体召回扩展。

    Args:
      pattern: title 子串（不含通配符，由本方法负责包成 %pattern%）；空串返回 []。
      limit: 单次召回上限，按 id ASC 截断。
    Returns:
      命中实体的 id 列表（可能为空）。
    """
    pattern = (pattern or "").strip()
    if not pattern:
      return []
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        "SELECT id FROM Entities WHERE title LIKE ? ORDER BY id LIMIT ?",
        (f"%{pattern}%", int(limit)),
      )
      return [row[0] for row in cursor.fetchall()]
    except Exception:
      self._rollback()
      return []
    finally:
      cursor.close()

  # ========== 原子操作：Entities 表 ==========

  def insert_entity(self, title: str, type: Optional[str] = None, quotation: Optional[str] = None) -> int:
    """
    向 Entities 表插入一条新记录

    Args:
      title: 词条名称
      type: 词条类型（'机构' 或 '官职'）

    Returns:
      新插入记录的 id
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        "INSERT INTO Entities (title, type, quotation) VALUES (?, ?, ?)",
        (title, type, quotation)
      )
      self._commit()
      return cursor.lastrowid
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def update_entity(self, entity_id: int, title: Optional[str] = None, type: Optional[str] = None, quotation: Optional[str] = None) -> bool:
    """
    更新 Entities 表中的记录

    Args:
      entity_id: 词条 id
      title: 新的词条名称（可选）
      type: 新的词条类型（可选）

    Returns:
      是否更新成功
    """
    cursor = self._entry_conn.cursor()
    try:
      updates = []
      params = []
      if title is not None:
        updates.append("title = ?")
        params.append(title)
      if type is not None:
        updates.append("type = ?")
        params.append(type)

      if quotation is not None:
        updates.append("quotation = ?")
        params.append(quotation)

      if not updates:
        return True

      params.append(entity_id)
      cursor.execute(
        f"UPDATE Entities SET {', '.join(updates)} WHERE id = ?",
        params
      )
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def delete_entity(self, entity_id: int) -> bool:
    """
    删除 Entities 表中的记录（注意：会级联删除相关的 Timepoints）

    Args:
      entity_id: 词条 id

    Returns:
      是否删除成功
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute("DELETE FROM Entities WHERE id = ?", (entity_id,))
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def get_entity_by_id(self, entity_id: int) -> Optional[Dict[str, Any]]:
    """
    根据 id 查询 Entities 表中的记录

    Args:
      entity_id: 词条 id

    Returns:
      词条对象，如果未找到则返回 None
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        "SELECT id, title, type, quotation FROM Entities WHERE id = ?",
        (entity_id,)
      )
      row = cursor.fetchone()
      if row is None:
        return None
      return {
        "id": row[0],
        "title": row[1],
        "type": row[2], "quotation": row[3]
      }
    finally:
      cursor.close()

  def get_entity_by_title(self, title: str) -> List[Dict[str, Any]]:
    """
    根据 title 查询 Entities 表中的记录

    Args:
      title: 词条名称

    Returns:
      匹配的词条列表
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        "SELECT id, title, type, quotation FROM Entities WHERE title = ? ORDER BY id",
        (title,)
      )
      rows = cursor.fetchall()
      return [
        {"id": row[0], "title": row[1], "type": row[2], "quotation": row[3]}
        for row in rows
      ]
    finally:
      cursor.close()

  @staticmethod
  def _validate_officer_attributes(attr_nature, attr_system):
    """校验显式传入的 `attr_nature` 与 `attr_system` 是否属于受控枚举值（不改写历史遗留分类）。

    Args:
        attr_nature: 官员性质枚举值或 None。
        attr_system: 官员体系枚举值或 None。
    """
    choices = {
      "attr_nature": ("寄禄官", "职事官", "差遣", "职名", "加衔", "吏职", "其他"),
      "attr_system": ("文官", "武官", "内侍", "女官", "吏人", "军职", "技术官", "宗室", "僧道", "其他"),
    }
    for field, value in (("attr_nature", attr_nature), ("attr_system", attr_system)):
      if value is not None and value not in choices[field]:
        raise ValueError(field + "仅允许：" + "/".join(choices[field]) + "；未知请留空，不自动映射原词")

  # ========== 原子操作：Timepoints 表 ==========

  def insert_timepoint(
    self,
    entity_id: int,
    time: Optional[str] = None,
    event: Optional[str] = None,
    prev_id: Optional[int] = None,
    succ_id: Optional[int] = None,
    attr_category: Optional[str] = None,
    attr_officer_type: Optional[str] = None,
    attr_grade: Optional[str] = None,
    attr_nature: Optional[str] = None,
    attr_system: Optional[str] = None,
    event_type: Optional[str] = None,
    lifecycle_effect: Optional[str] = None,
    quotation: Optional[str] = None
  ) -> int:
    """
    向 Timepoints 表插入一条新记录

    Args:
      entity_id: 关联的词条 id
      time: 时间点
      event: 事件描述
      prev_id: 前一个时间点 id（可选）
      succ_id: 后一个时间点 id（可选）
      attr_category: 属性：细节分类
      attr_officer_type: 属性：官职分类
      attr_grade: 属性：品阶

    Returns:
      新插入记录的 id
    """
    self._validate_officer_attributes(attr_nature, attr_system)
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """INSERT INTO Timepoints
           (entity_id, time, event, prev_id, succ_id, attr_category, attr_officer_type, attr_grade, attr_nature, attr_system, event_type, lifecycle_effect, quotation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (entity_id, time, event, prev_id, succ_id, attr_category, attr_officer_type, attr_grade, attr_nature, attr_system, event_type or "record", lifecycle_effect or "preserve", quotation)
      )
      self._commit()
      return cursor.lastrowid
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def update_timepoint(
    self,
    timepoint_id: int,
    time: Optional[str] = None,
    event: Optional[str] = None,
    prev_id: Optional[int] = None,
    succ_id: Optional[int] = None,
    attr_category: Optional[str] = None,
    attr_officer_type: Optional[str] = None,
    attr_grade: Optional[str] = None,
    attr_nature: Optional[str] = None,
    attr_system: Optional[str] = None,
    event_type: Optional[str] = None,
    lifecycle_effect: Optional[str] = None,
    quotation: Optional[str] = None
  ) -> bool:
    """
    更新 Timepoints 表中的记录

    Args:
      timepoint_id: 时间点 id
      time: 时间点（可选）
      event: 事件描述（可选）
      prev_id: 前一个时间点 id（可选，设置为 -1 表示清空）
      succ_id: 后一个时间点 id（可选，设置为 -1 表示清空）
      attr_category: 属性：细节分类（可选）
      attr_officer_type: 属性：官职分类（可选）
      attr_grade: 属性：品阶（可选）

    Returns:
      是否更新成功
    """
    self._validate_officer_attributes(attr_nature, attr_system)
    cursor = self._entry_conn.cursor()
    try:
      updates = []
      params = []
      if time is not None:
        updates.append("time = ?")
        params.append(time)
      if event is not None:
        updates.append("event = ?")
        params.append(event)
      if prev_id is not None:
        if prev_id == -1:
          updates.append("prev_id = NULL")
        else:
          updates.append("prev_id = ?")
          params.append(prev_id)
      if succ_id is not None:
        if succ_id == -1:
          updates.append("succ_id = NULL")
        else:
          updates.append("succ_id = ?")
          params.append(succ_id)
      if attr_category is not None:
        updates.append("attr_category = ?")
        params.append(attr_category)
      if attr_officer_type is not None:
        updates.append("attr_officer_type = ?")
        params.append(attr_officer_type)
      if attr_grade is not None:
        updates.append("attr_grade = ?")
        params.append(attr_grade)

      for name, value in (("attr_nature", attr_nature), ("attr_system", attr_system),
                          ("event_type", event_type), ("lifecycle_effect", lifecycle_effect),
                          ("quotation", quotation)):
        if value is not None:
          updates.append(name + " = ?")
          params.append(value)

      if not updates:
        return True

      params.append(timepoint_id)
      cursor.execute(
        f"UPDATE Timepoints SET {', '.join(updates)} WHERE id = ?",
        params
      )
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def delete_timepoint(self, timepoint_id: int) -> bool:
    """
    删除 Timepoints 表中的记录（注意：会级联删除相关的 Relationships 和 Citations，并更新相邻时间点的指针）

    Args:
      timepoint_id: 时间点 id

    Returns:
      是否删除成功
    """
    cursor = self._entry_conn.cursor()
    try:
      # 先获取要删除的时间点信息
      timepoint = self.get_timepoint_by_id(timepoint_id)
      if timepoint is None:
        return False

      prev_id = timepoint.get("prev_id")
      succ_id = timepoint.get("succ_id")

      # 先删除相关的 Citations
      cursor.execute(
        "DELETE FROM Citations WHERE target_table = 'Timepoints' AND target_id = ?",
        (timepoint_id,)
      )
      # 删除相关的 Relationships（作为 subject 或 object）
      cursor.execute(
        "DELETE FROM Relationships WHERE subject_id = ? OR object_id = ?",
        (timepoint_id, timepoint_id)
      )

      # 更新相邻时间点的指针
      if prev_id is not None:
        # 更新前一个时间点的 succ_id
        cursor.execute(
          "UPDATE Timepoints SET succ_id = ? WHERE id = ?",
          (succ_id, prev_id)
        )
      if succ_id is not None:
        # 更新后一个时间点的 prev_id
        cursor.execute(
          "UPDATE Timepoints SET prev_id = ? WHERE id = ?",
          (prev_id, succ_id)
        )

      # 删除 Timepoint
      cursor.execute("DELETE FROM Timepoints WHERE id = ?", (timepoint_id,))
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def get_timepoint_by_id(self, timepoint_id: int) -> Optional[Dict[str, Any]]:
    """
    根据 id 查询 Timepoints 表中的记录

    Args:
      timepoint_id: 时间点 id

    Returns:
      时间点对象，如果未找到则返回 None
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id, entity_id, time, event, prev_id, succ_id, attr_category, attr_officer_type, attr_grade, attr_nature, attr_system, event_type, lifecycle_effect, quotation
           FROM Timepoints WHERE id = ?""",
        (timepoint_id,)
      )
      row = cursor.fetchone()
      if row is None:
        return None
      return {
        "id": row[0],
        "entity_id": row[1],
        "time": row[2],
        "event": row[3],
        "prev_id": row[4],
        "succ_id": row[5],
        "attr_category": row[6],
        "attr_officer_type": row[7],
        "attr_grade": row[8],
        "attr_nature": row[9], "attr_system": row[10], "event_type": row[11],
        "lifecycle_effect": row[12], "quotation": row[13]
      }
    finally:
      cursor.close()

  def get_timepoints_by_entity_id(self, entity_id: int) -> List[Dict[str, Any]]:
    """
    根据 entity_id 查询所有相关的 Timepoints

    Args:
      entity_id: 词条 id

    Returns:
      时间点列表，按 prev_id 链式顺序排序（从 prev_id 为 NULL 的开始）
    """
    cursor = self._entry_conn.cursor()
    try:
      # 先获取所有时间点
      cursor.execute(
        """SELECT id, entity_id, time, event, prev_id, succ_id, attr_category, attr_officer_type, attr_grade, attr_nature, attr_system, event_type, lifecycle_effect, quotation
           FROM Timepoints WHERE entity_id = ?""",
        (entity_id,)
      )
      rows = cursor.fetchall()
      timepoints = [
        {
          "id": row[0],
          "entity_id": row[1],
          "time": row[2],
          "event": row[3],
          "prev_id": row[4],
          "succ_id": row[5],
          "attr_category": row[6],
          "attr_officer_type": row[7],
          "attr_grade": row[8],
        "attr_nature": row[9], "attr_system": row[10], "event_type": row[11],
        "lifecycle_effect": row[12], "quotation": row[13]
        }
        for row in rows
      ]

      # 如果没有时间点，直接返回
      if not timepoints:
        return []

      # 按 prev_id 链式顺序排序：找到 prev_id 为 None 的作为起点，然后按 succ_id 链式遍历
      # 如果链式结构不完整，则按 time 和 id 排序作为后备方案
      result = []
      visited = set()

      # 找到所有 prev_id 为 None 的时间点（链的起点）
      heads = [tp for tp in timepoints if tp["prev_id"] is None]

      if heads:
        # 从每个起点开始遍历链
        for head in heads:
          current = head
          while current and current["id"] not in visited:
            result.append(current)
            visited.add(current["id"])
            if current["succ_id"] is not None:
              # 找到下一个时间点
              current = next((tp for tp in timepoints if tp["id"] == current["succ_id"]), None)
            else:
              current = None

      # 添加未访问的时间点（可能是孤立节点或链式结构不完整）
      for tp in timepoints:
        if tp["id"] not in visited:
          result.append(tp)

      # 如果链式结构不完整，按 time 和 id 排序作为后备
      if len(result) != len(timepoints) or not all(tp["id"] in visited for tp in timepoints):
        # 重新按 time 和 id 排序
        result = sorted(timepoints, key=lambda x: (x["time"] or "", x["id"]))

      return result
    finally:
      cursor.close()

  def get_prev_timepoint_id(self, entity_id: int, timepoint_id: int) -> Optional[int]:
    """
    获取指定时间点的前一个时间点 id（从 prev_id 字段获取）

    Args:
      entity_id: 词条 id（保留参数以保持向后兼容，但不再使用）
      timepoint_id: 当前时间点 id

    Returns:
      前一个时间点 id，如果不存在则返回 None
    """
    timepoint = self.get_timepoint_by_id(timepoint_id)
    if timepoint is None:
      return None
    return timepoint.get("prev_id")

  def get_succ_timepoint_id(self, entity_id: int, timepoint_id: int) -> Optional[int]:
    """
    获取指定时间点的后一个时间点 id（从 succ_id 字段获取）

    Args:
      entity_id: 词条 id（保留参数以保持向后兼容，但不再使用）
      timepoint_id: 当前时间点 id

    Returns:
      后一个时间点 id，如果不存在则返回 None
    """
    timepoint = self.get_timepoint_by_id(timepoint_id)
    if timepoint is None:
      return None
    return timepoint.get("succ_id")
