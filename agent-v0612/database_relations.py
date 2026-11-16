"""Database 关系（Relationships）、引文（Citations）、构建记录与补充事实/别名读写混入模块。"""

import json
from typing import Any, Dict, List, Optional
import sqlite3


class DatabaseRelationsMixin:
  """封装关系、引文及补充事实/别名的增删改查方法。"""

  # ========== 原子操作：Relationships 表 ==========

  def insert_relationship(
    self,
    subject_id: int,
    object_id: int,
    relation_type: Optional[str] = None,
    staff_quota: Optional[int] = None,
    staff_type: Optional[str] = None,
    staff_role: Optional[str] = None,
    quota_text: Optional[str] = None,
    relation_subtype: Optional[str] = None,
    quotation: Optional[str] = None
  ) -> int:
    """
    向 Relationships 表插入一条新记录

    Args:
      subject_id: 主体时间点 id
      object_id: 客体时间点 id
      relation_type: 关系类型
      staff_quota: 编制人数（可选）
      staff_type: 职位类别（可选）

    Returns:
      新插入记录的 id
    """
    if relation_type in ("换阶", "conversion") or relation_subtype in ("换阶", "conversion"):
      raise ValueError("换阶关系不在本轮提取范围")
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id FROM Relationships
           WHERE subject_id = ?
             AND object_id = ?
             AND COALESCE(relation_type, '') = COALESCE(?, '')
             AND COALESCE(staff_quota, -1) = COALESCE(?, -1)
             AND COALESCE(staff_type, '') = COALESCE(?, '')
             AND COALESCE(staff_role, '') = COALESCE(?, '')
             AND COALESCE(quota_text, '') = COALESCE(?, '')
             AND COALESCE(relation_subtype, '') = COALESCE(?, '')
           ORDER BY id
           LIMIT 1""",
        (subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype)
      )
      existing = cursor.fetchone()
      if existing is not None:
        return existing[0]

      cursor.execute(
        """INSERT INTO Relationships
           (subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype, quotation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype, quotation)
      )
      self._commit()
      return cursor.lastrowid
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def find_relationship(
    self,
    subject_id: int,
    object_id: int,
    relation_type: Optional[str] = None,
    staff_quota: Optional[int] = None,
    staff_type: Optional[str] = None,
    staff_role: Optional[str] = None,
    quota_text: Optional[str] = None,
    relation_subtype: Optional[str] = None,
    quotation: Optional[str] = None
  ) -> Optional[Dict[str, Any]]:
    """按主客体时间点、关系类型、员额／编制角色、演变子类型及引文精确查找已存在的同语义关系记录。

    Args:
        subject_id: 主体时间点整数 ID。
        object_id: 客体时间点整数 ID。
        relation_type: 关系类型字符串。
        staff_quota: 可选员额整数。
        staff_type: 可选编制类型。
        staff_role: 可选编制角色。
        quota_text: 可选原文员额文本。
        relation_subtype: 可选演变子类型。
        quotation: 可选关系原文引文。

    Returns:
        匹配到的关系字段字典；不存在时返回 None。
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id, subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype, quotation
           FROM Relationships
           WHERE subject_id = ?
             AND object_id = ?
             AND COALESCE(relation_type, '') = COALESCE(?, '')
             AND COALESCE(staff_quota, -1) = COALESCE(?, -1)
             AND COALESCE(staff_type, '') = COALESCE(?, '')
             AND COALESCE(staff_role, '') = COALESCE(?, '')
             AND COALESCE(quota_text, '') = COALESCE(?, '')
             AND COALESCE(relation_subtype, '') = COALESCE(?, '')
           ORDER BY id
           LIMIT 1""",
        (subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype)
      )
      row = cursor.fetchone()
      if row is None:
        return None
      return {
        "id": row[0],
        "subject_id": row[1],
        "object_id": row[2],
        "relation_type": row[3],
        "staff_quota": row[4],
        "staff_type": row[5],
        "staff_role": row[6], "quota_text": row[7],
        "relation_subtype": row[8], "quotation": row[9]
      }
    finally:
      cursor.close()

  def update_relationship(
    self,
    relationship_id: int,
    relation_type: Optional[str] = None,
    staff_quota: Optional[int] = None,
    staff_type: Optional[str] = None,
    staff_role: Optional[str] = None,
    quota_text: Optional[str] = None,
    relation_subtype: Optional[str] = None,
    quotation: Optional[str] = None
  ) -> bool:
    """
    更新 Relationships 表中的记录

    Args:
      relationship_id: 关系 id
      relation_type: 关系类型（可选）
      staff_quota: 编制人数（可选）
      staff_type: 职位类别（可选）

    Returns:
      是否更新成功
    """
    if relation_type in ("换阶", "conversion") or relation_subtype in ("换阶", "conversion"):
      raise ValueError("换阶关系不在本轮提取范围")
    cursor = self._entry_conn.cursor()
    try:
      updates = []
      params = []
      if relation_type is not None:
        updates.append("relation_type = ?")
        params.append(relation_type)
      if staff_quota is not None:
        updates.append("staff_quota = ?")
        params.append(staff_quota)
      if staff_type is not None:
        updates.append("staff_type = ?")
        params.append(staff_type)

      for name, value in (("staff_role", staff_role), ("quota_text", quota_text),
                          ("relation_subtype", relation_subtype), ("quotation", quotation)):
        if value is not None:
          updates.append(name + " = ?")
          params.append(value)

      if not updates:
        return True

      params.append(relationship_id)
      cursor.execute(
        f"UPDATE Relationships SET {', '.join(updates)} WHERE id = ?",
        params
      )
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def delete_relationship(self, relationship_id: int) -> bool:
    """
    删除 Relationships 表中的记录（注意：会级联删除相关的 Citations）

    Args:
      relationship_id: 关系 id

    Returns:
      是否删除成功
    """
    cursor = self._entry_conn.cursor()
    try:
      # 先删除相关的 Citations
      cursor.execute(
        "DELETE FROM Citations WHERE target_table = 'Relationships' AND target_id = ?",
        (relationship_id,)
      )
      # 删除 Relationship
      cursor.execute("DELETE FROM Relationships WHERE id = ?", (relationship_id,))
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def get_relationship_by_id(self, relationship_id: int) -> Optional[Dict[str, Any]]:
    """
    根据 id 查询 Relationships 表中的记录

    Args:
      relationship_id: 关系 id

    Returns:
      关系对象，如果未找到则返回 None
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id, subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype, quotation
           FROM Relationships WHERE id = ?""",
        (relationship_id,)
      )
      row = cursor.fetchone()
      if row is None:
        return None
      return {
        "id": row[0],
        "subject_id": row[1],
        "object_id": row[2],
        "relation_type": row[3],
        "staff_quota": row[4],
        "staff_type": row[5],
        "staff_role": row[6], "quota_text": row[7],
        "relation_subtype": row[8], "quotation": row[9]
      }
    finally:
      cursor.close()

  def get_relationships_by_timepoint_id(self, timepoint_id: int) -> List[Dict[str, Any]]:
    """
    根据 timepoint_id 查询所有相关的 Relationships（作为 subject 或 object）

    Args:
      timepoint_id: 时间点 id

    Returns:
      关系列表
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id, subject_id, object_id, relation_type, staff_quota, staff_type, staff_role, quota_text, relation_subtype, quotation
           FROM Relationships
           WHERE subject_id = ? OR object_id = ?""",
        (timepoint_id, timepoint_id)
      )
      rows = cursor.fetchall()
      return [
        {
          "id": row[0],
          "subject_id": row[1],
          "object_id": row[2],
          "relation_type": row[3],
          "staff_quota": row[4],
          "staff_type": row[5],
        "staff_role": row[6], "quota_text": row[7],
        "relation_subtype": row[8], "quotation": row[9]
        }
        for row in rows
      ]
    finally:
      cursor.close()

  # ========== 原子操作：Citations 表 ==========

  def insert_citation(
    self,
    target_table: str,
    target_id: int,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    conflict_flag: bool = False
  ) -> int:
    """
    向 Citations 表插入一条新记录

    Args:
      target_table: 关联的表名（'Timepoints' 或 'Relationships'）
      target_id: 对应表中的行 id
      citation: 引文出处
      quotation: 史料原文内容
      note: 考证说明或备注
      conflict_flag: 是否标记为冲突

    Returns:
      新插入记录的 id
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id FROM Citations
           WHERE target_table = ?
             AND target_id = ?
             AND COALESCE(citation, '') = COALESCE(?, '')
             AND COALESCE(quotation, '') = COALESCE(?, '')
             AND COALESCE(note, '') = COALESCE(?, '')
             AND conflict_flag = ?
           ORDER BY id
           LIMIT 1""",
        (target_table, target_id, citation, quotation, note, 1 if conflict_flag else 0)
      )
      existing = cursor.fetchone()
      if existing is not None:
        return existing[0]

      cursor.execute(
        """INSERT INTO Citations
           (target_table, target_id, citation, quotation, note, conflict_flag)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (target_table, target_id, citation, quotation, note, 1 if conflict_flag else 0)
      )
      self._commit()
      return cursor.lastrowid
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def update_citation(
    self,
    citation_id: int,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    conflict_flag: Optional[bool] = None
  ) -> bool:
    """
    更新 Citations 表中的记录

    Args:
      citation_id: 引用 id
      citation: 引文出处（可选）
      quotation: 史料原文内容（可选）
      note: 考证说明或备注（可选）
      conflict_flag: 是否标记为冲突（可选）

    Returns:
      是否更新成功
    """
    cursor = self._entry_conn.cursor()
    try:
      updates = []
      params = []
      if citation is not None:
        updates.append("citation = ?")
        params.append(citation)
      if quotation is not None:
        updates.append("quotation = ?")
        params.append(quotation)
      if note is not None:
        updates.append("note = ?")
        params.append(note)
      if conflict_flag is not None:
        updates.append("conflict_flag = ?")
        params.append(1 if conflict_flag else 0)

      if not updates:
        return True

      params.append(citation_id)
      cursor.execute(
        f"UPDATE Citations SET {', '.join(updates)} WHERE id = ?",
        params
      )
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def delete_citation(self, citation_id: int) -> bool:
    """
    删除 Citations 表中的记录

    Args:
      citation_id: 引用 id

    Returns:
      是否删除成功
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute("DELETE FROM Citations WHERE id = ?", (citation_id,))
      self._commit()
      return cursor.rowcount > 0
    except Exception as e:
      self._rollback()
      raise e
    finally:
      cursor.close()

  def get_citations_by_target(self, target_table: str, target_id: int) -> List[Dict[str, Any]]:
    """
    根据 target_table 和 target_id 查询所有相关的 Citations

    Args:
      target_table: 关联的表名
      target_id: 对应表中的行 id

    Returns:
      引用列表
    """
    cursor = self._entry_conn.cursor()
    try:
      cursor.execute(
        """SELECT id, target_table, target_id, citation, quotation, note, conflict_flag
           FROM Citations
           WHERE target_table = ? AND target_id = ?""",
        (target_table, target_id)
      )
      rows = cursor.fetchall()
      return [
        {
          "id": row[0],
          "target_table": row[1],
          "target_id": row[2],
          "citation": row[3],
          "quotation": row[4],
          "note": row[5],
          "conflict_flag": bool(row[6])
        }
        for row in rows
      ]
    finally:
      cursor.close()

  def _supplement_evidence(self, table, target_id, quotation, citation, note,
                           source_entry, source_page, decision):
    """在共享外层保存点的前提下为补抽事实或别称写入 `Citations` 引文与可选 `BuildRecords` 构建溯源。

    Args:
        table: 目标补抽表名（`'TimepointFacts'` 或 `'EntityAliases'`）。
        target_id: 补抽记录主键 ID。
        quotation: 逐字原文引文。
        citation: 引文出处说明。
        note: 可选备注。
        source_entry: 来源辞典词条 ID 或标题。
        source_page: 来源辞典页码。
        decision: 构建决策说明。
    """
    self.insert_citation(table, target_id, citation=citation, quotation=quotation, note=note)
    if source_entry is not None or source_page is not None or decision is not None:
      self.add_build_record(table, target_id, source_entry, source_page,
                            decision or ("依据原文补充：" + quotation))

  def add_build_record(self, table, target_id, source_entry, source_page, decision):
    """在当前词条事务内向 `BuildRecords` 幂等追加一条目标记录的词条来源与构建决策说明。

    Args:
        table: 目标业务表名。
        target_id: 目标记录主键 ID。
        source_entry: 来源辞典词条标识。
        source_page: 来源辞典页码。
        decision: 非空的构建决策依据说明。

    Returns:
        已存在或新插入的 `BuildRecords` 主键 ID。
    """
    allowed = ("Entities", "Timepoints", "Relationships", "Citations", "TimepointFacts", "EntityAliases")
    if table not in allowed or not isinstance(decision, str) or not decision.strip():
      raise ValueError("Valid target table and decision are required")
    with self.entry_transaction():
      if not self._entry_conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (target_id,)).fetchone():
        raise ValueError("BuildRecords target does not exist")
      values = (table, target_id, source_entry, source_page, decision)
      found = self._entry_conn.execute("""SELECT id FROM BuildRecords WHERE
        target_table=? AND target_id=? AND source_entry IS ? AND source_page IS ?
        AND decision=? LIMIT 1""", values).fetchone()
      if found:
        return found[0]
      return self._entry_conn.execute("""INSERT INTO BuildRecords
        (target_table,target_id,source_entry,source_page,decision) VALUES(?,?,?,?,?)""", values).lastrowid

  def create_fact(self, entity_id, fact_type, content, quotation, timepoint_id=None,
                  context_org=None, raw_time=None, citation=None, note=None,
                  source_entry=None, source_page=None, decision=None):
    """创建或幂等复用一条带原文证据的实体事实记录（支持未定年事实不绑定虚假时间点）。

    Args:
        entity_id: 所属实体主键 ID。
        fact_type: 事实类别（`'duty'`、`'appointment'` 或 `'staffing_total'`）。
        content: 事实正文字符串或可 JSON 序列化结构。
        quotation: 必填逐字原文引文。
        timepoint_id: 可选关联时间点 ID（须属于同一实体）。
        context_org: 可选语境机构名称。
        raw_time: 可选原始纪年文本。
        citation: 可选出处说明。
        note: 可选备注。
        source_entry: 可选构建来源词条。
        source_page: 可选构建来源页码。
        decision: 可选构建说明。

    Returns:
        新建或复用的 `TimepointFacts` 主键 ID。
    """
    if fact_type not in ("duty", "appointment", "staffing_total"):
      raise ValueError("Unsupported fact_type")
    if not isinstance(quotation, str) or not quotation.strip():
      raise ValueError("quotation is required")
    if content is None or content == "":
      raise ValueError("content is required")
    encoded = json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":")) if isinstance(content, (dict, list)) else str(content)
    with self.entry_transaction():
      if timepoint_id is not None:
        tp = self.get_timepoint_by_id(timepoint_id)
        if tp is None or tp["entity_id"] != entity_id:
          raise ValueError("timepoint must belong to entity")
      values = (entity_id, timepoint_id, context_org, raw_time, fact_type, encoded, quotation)
      row = self._entry_conn.execute("""SELECT id FROM TimepointFacts WHERE entity_id=?
        AND timepoint_id IS ? AND context_org IS ? AND raw_time IS ? AND fact_type=?
        AND content=? AND quotation=? ORDER BY id LIMIT 1""", values).fetchone()
      if row:
        target_id = row[0]
      else:
        target_id = self._entry_conn.execute("""INSERT INTO TimepointFacts
          (entity_id,timepoint_id,context_org,raw_time,fact_type,content,quotation)
          VALUES(?,?,?,?,?,?,?)""", values).lastrowid
      self._supplement_evidence("TimepointFacts", target_id, quotation, citation, note,
                                source_entry, source_page, decision)
      return target_id

  def create_alias(self, entity_id, alias, quotation, alias_kind="别称", raw_time=None,
                   context_org=None, time_role="unknown", scope="unknown", citation=None,
                   note=None, source_entry=None, source_page=None, decision=None):
    """创建或幂等复用一条保留具体纪年与语境证明的实体别称记录。

    Args:
        entity_id: 所属实体主键 ID。
        alias: 必填别称字符串。
        quotation: 必填逐字原文引文。
        alias_kind: 别称类型枚举（默认 `'别称'`）。
        raw_time: 可选原始时间文本。
        context_org: 可选语境机构名称。
        time_role: 时间角色枚举（`'usage_witness'`、`'explicit_period'` 或 `'unknown'`）。
        scope: 时代范围枚举（`'song'`、`'historical_origin'` 或 `'unknown'`）。
        citation: 可选出处说明。
        note: 可选备注。
        source_entry: 可选来源词条。
        source_page: 可选来源页码。
        decision: 可选构建说明。

    Returns:
        新建或复用的 `EntityAliases` 主键 ID。
    """
    if not isinstance(alias, str) or not alias.strip():
      raise ValueError("alias is required")
    if not isinstance(quotation, str) or not quotation.strip():
      raise ValueError("quotation is required")
    if alias_kind not in ("简称", "省称", "全称", "旧称", "别称", "雅称", "俗称", "其他"):
      raise ValueError("Unsupported alias_kind")
    if time_role not in ("usage_witness", "explicit_period", "unknown"):
      raise ValueError("Unsupported time_role")
    if scope not in ("song", "historical_origin", "unknown"):
      raise ValueError("Unsupported scope")
    values = (entity_id, alias, alias_kind, raw_time, quotation, context_org, time_role, scope)
    with self.entry_transaction():
      row = self._entry_conn.execute("""SELECT id FROM EntityAliases WHERE entity_id=?
        AND alias=? AND alias_kind=? AND raw_time IS ? AND quotation=?
        AND context_org IS ? AND time_role=? AND scope=? ORDER BY id LIMIT 1""", values).fetchone()
      if row:
        target_id = row[0]
      else:
        target_id = self._entry_conn.execute("""INSERT INTO EntityAliases
          (entity_id,alias,alias_kind,raw_time,quotation,context_org,time_role,scope)
          VALUES(?,?,?,?,?,?,?,?)""", values).lastrowid
      self._supplement_evidence("EntityAliases", target_id, quotation, citation, note,
                                source_entry, source_page, decision)
      return target_id

  def _get_supplement_rows(self, table, entity_id):
    """查询指定实体在给定补抽表中的全部记录，并自动反序列化 `TimepointFacts.content` 中的 JSON 结构。

    Args:
        table: 补抽表名（`'TimepointFacts'` 或 `'EntityAliases'`）。
        entity_id: 目标实体主键 ID。

    Returns:
        按主键升序排列的记录字典列表。
    """
    cursor = self._entry_conn.execute(f"SELECT * FROM {table} WHERE entity_id=? ORDER BY id", (entity_id,))
    keys = [col[0] for col in cursor.description]
    result = [dict(zip(keys, row)) for row in cursor.fetchall()]
    if table == "TimepointFacts":
      for row in result:
        try:
          if isinstance(row["content"], str) and row["content"].lstrip().startswith(("{", "[")):
            row["content"] = json.loads(row["content"])
        except (ValueError, TypeError):
          pass
    return result

  def get_facts_by_entity_id(self, entity_id):
    """查询指定实体的全部 `TimepointFacts` 补抽事实记录。

    Args:
        entity_id: 目标实体主键 ID。

    Returns:
        该实体的补抽事实字典列表。
    """
    return self._get_supplement_rows("TimepointFacts", entity_id)

  def get_aliases_by_entity_id(self, entity_id):
    """查询指定实体的全部 `EntityAliases` 别称记录。

    Args:
        entity_id: 目标实体主键 ID。

    Returns:
        该实体的别称记录字典列表。
    """
    return self._get_supplement_rows("EntityAliases", entity_id)
