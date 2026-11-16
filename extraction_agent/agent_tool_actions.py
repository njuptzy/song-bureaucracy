"""AgentState 工具动作执行混入类（词典检索、原子事实维护、实体/时间点/关系/引文/别名入库操作）。"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
import re
from typing import Any, Dict, List, Optional, TypedDict, Callable

from database import Database
from utils import (
  search_dictionary,
  dict_entry_to_str,
  get_entity,
  entity_to_str,
  create_entity,
  create_timepoint,
  update_timepoint_attr,
  create_timepoints_relationship,
  upsert_entity_timepoint,
  upsert_relationship,
  append_citation,
  load_json_string
)
from prompt_input_to_facts import build_input_to_facts_prompt
from prompt_facts_to_data import build_facts_to_data_prompt


# ============================================================================
# 上下文压缩开关
#
# 整套压缩只影响"发给模型的 prompt"，不影响落盘 records 字段。
# 主开关 SONG_COMPACT_CONTEXT=1 时，所有子开关默认随主开关；
# 任何子开关可以单独显式覆盖（"0" 或 "1"）。
# ============================================================================


class AgentToolActionsMixin:
  """提供 AgentState 各工具动作（tool_*）的具体入库与状态更新实现。"""


  def tool_search_dictionary(self, title: str, page: str):
    """阶段 1 工具：按词条标题与页码查询《宋代官制辞典》并将结果载入上下文。

    Args:
        title: 辞典词条标题。
        page: 词条所在页码字符串。

    Returns:
        二元组 `(result_or_error, None)`。
    """
    entry = self.db.search_dictionary(title, page)
    if "error" in entry:
      print(f"Error: {entry['error']}")
      return {"error": entry["error"]}, None
    self.loaded_dict_entries.new_queried(title, page, entry)
    return f"查询到《辞典》词条: {title}-{page}", None

  def tool_add_atomic_fact(self, context: str):
    # 内容级去重：批跑中 LLM 会每轮把同一批事实重新添加一遍（南道都总管词条
    # 同样 4 条事实被加了 3 轮），重复内容直接拒绝并提醒收尾
    """阶段 1 工具：对内容做空白规范化去重后新增一条原子事实。

    Args:
        context: 原子事实正文字符串。

    Returns:
        二元组 `(status_message, None)`。
    """
    normalized = "".join(context.split())
    for existing_id, existing_fact in self.atomic_facts.facts.items():
      if "".join(existing_fact.split()) == normalized:
        return (
          f"未新增：该原子事实与已有的 #{existing_id} 内容完全相同。"
          "请勿重复添加；若所有事实均已提取完毕，请直接输出 \"Tasks All Finished\" 结束本阶段。"
        ), None
    fact_id = self.atomic_facts.new_fact(context)
    return f"新增原子事实: #{fact_id}", None

  def tool_remove_atomic_fact(self, fact_id: str):
    """阶段 1 工具：按编号删除一条已记录的原子事实。

    Args:
        fact_id: 待删除的原子事实编号。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    fact_id = str(fact_id)
    if fact_id not in self.atomic_facts.facts:
      return {"error": f"原子事实不存在: #{fact_id}"}, None
    self.atomic_facts.remove_fact(fact_id)
    return f"删除原子事实: #{fact_id}", None

  def tool_update_atomic_fact(self, fact_id: str, context: str):
    """阶段 1 工具：按编号更新一条已有原子事实的内容。

    Args:
        fact_id: 目标原子事实编号。
        context: 更新后的原子事实文本。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    fact_id = str(fact_id)
    if fact_id not in self.atomic_facts.facts:
      return {"error": f"原子事实不存在: #{fact_id}"}, None
    self.atomic_facts.update_fact(fact_id, context)
    return f"更新原子事实: #{fact_id}", None

  def tool_get_entity(self, entity_id: str):
    # 已加载实体的重复查询不会带来新信息（其状态每轮都注入「已加载数据项」），
    # 在反馈中明确指出，避免 LLM 用"再查一次"代替决策
    """阶段 2 工具：按实体 ID 查询数据库中的完整实体状态（含时间点、关系与引文）并载入 `loaded_data_items`。

    Args:
        entity_id: 目标实体主键 ID。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    already_loaded = any(str(k) == str(entity_id) for k in self.loaded_data_items.items)
    response = get_entity(self.db, entity_id)
    if "error" in response:
      return response, None
    self.loaded_data_items.update_item(entity_id, response)
    if already_loaded:
      return (
        f"实体 #{entity_id} 已在上下文中，其完整信息见提示词「已加载数据项」部分。"
        "请勿重复查询，直接基于该信息决策并执行下一步操作。"
      ), None
    return f"查询到实体信息: #{entity_id}", None

  def tool_create_entity(self, title: str, type: str, allow_duplicate: bool = False,
                         quotation: Optional[str] = None):
    """阶段 2 工具：创建或按同名同类型复用实体，登记 `BuildRecords` 构建溯源并将实体载入上下文。

    Args:
        title: 实体标准名称。
        type: 实体类型（`'机构'` 或 `'官职'`）。
        allow_duplicate: 确属不同制度同名实体时是否允许新建重复同名实体（默认 False）。
        quotation: 支持该实体存在的原文引文。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    response = create_entity(self.db, title, type, allow_duplicate=allow_duplicate,
                             quotation=quotation)
    if "error" in response:
      return response, None
    # 取出附加字段后再存入上下文，loaded_data_items 中只保留实体状态本身
    created = response.pop("created", None)
    default_timepoint_id = response.pop("default_timepoint_id", None)
    entity_id = response["entity"]["id"]
    self._record_build("Entities", entity_id, quotation, "创建或复用实体")
    if created and default_timepoint_id is not None:
      self._record_build("Timepoints", default_timepoint_id, None,
                         "随新实体创建占位承载点；不是史料中的真实时间事件")
    self.loaded_data_items.update_item(entity_id, response)
    if created and default_timepoint_id is not None:
      return (
        f"创建实体: #{entity_id}（自带默认时间点 #{default_timepoint_id}，"
        f"可直接对该时间点更新属性或建立关系）"
      ), None
    return f"复用已有实体: #{entity_id}", None

  def tool_create_timepoint(
    self,
    entity_id: str,
    time: str,
    event: str,
    succ_timepoint_id: Optional[str] = None,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    attr_nature: Optional[str] = None,
    attr_system: Optional[str] = None,
    event_type: Optional[str] = None,
    lifecycle_effect: Optional[str] = None,
  ):
    """阶段 2 工具：为已加载实体创建时间点并维护时间点前后继链表、存废属性与引文。

    Args:
        entity_id: 已加载的目标实体 ID。
        time: 原始纪年文本。
        event: 事件概述文本。
        succ_timepoint_id: 插入位置之后的后继时间点 ID（插到链尾传 None）。
        citation: 引文出处说明。
        quotation: 逐字原文引文。
        attr_nature: 可选官员性质枚举值。
        attr_system: 可选官员体系枚举值。
        event_type: 可选事件类型。
        lifecycle_effect: 可选存废效应。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    error = self._require_loaded_entity(entity_id, "create_timepoint")
    if error is not None:
      return error, None
    if succ_timepoint_id is not None:
      error, succ_tp = self._require_loaded_timepoint(succ_timepoint_id, "create_timepoint 的 succ_timepoint_id")
      if error is not None:
        return error, None
      if str(succ_tp["entity_id"]) != str(entity_id):
        return {"error": "create_timepoint 被拒绝：succ_timepoint_id 不属于当前 entity_id"}, None
    response = create_timepoint(
      self.db, entity_id, succ_timepoint_id, time, event, citation, quotation,
      attr_nature=attr_nature, attr_system=attr_system,
      event_type=event_type, lifecycle_effect=lifecycle_effect,
    )
    if "error" in response:
      return response, None
    # 新时间点 ID 必须明确反馈：占位复用机制使 ID 不可按自增规律预测，
    # v0304 批跑中 LLM 因猜错 ID 反复触发"未找到时间点"失败
    new_timepoint_id = response.pop("new_timepoint_id", None)
    if new_timepoint_id is not None:
      self._record_build("Timepoints", new_timepoint_id, quotation,
                         f"创建或复用时间点：{time}；{event}")
    self.loaded_data_items.update_item(entity_id, response)
    if new_timepoint_id is not None:
      return f"向实体 #{entity_id} 插入时间点 #{new_timepoint_id}", None
    return f"向实体 #{entity_id} 插入时间点", None

  def tool_update_timepoint_attr(
    self,
    timepoint_id: str,
    attr_key: str,
    attr_value: str,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
  ):
    """阶段 2 工具：为已加载时间点补充属性值与对应引文（若与已有非空值冲突则拒绝覆盖并提示走冲突记录）。

    Args:
        timepoint_id: 目标时间点 ID。
        attr_key: 待更新的时间点属性列名。
        attr_value: 属性目标值。
        citation: 引文出处说明。
        quotation: 逐字原文引文。
        note: 可选备注说明。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    error, timepoint = self._require_loaded_timepoint(timepoint_id, "update_timepoint_attr")
    if error is not None:
      return error, None
    existing = timepoint.get(attr_key)
    if existing not in (None, "") and existing != attr_value:
      return {"error": f"属性冲突：时间点 #{timepoint_id} 的 {attr_key} 已为 {existing!r}，保留原值；请记录冲突而非覆盖。"}, None
    response = update_timepoint_attr(self.db, timepoint_id, attr_key, attr_value, citation, quotation, note)
    if "error" in response:
      return response, None
    self._record_build("Timepoints", timepoint_id, quotation,
                       f"补充或确认属性 {attr_key}={attr_value}")
    self.loaded_data_items.update_item(response["entity"]["id"], response)
    return f"更新实体 #{response["entity"]["id"]} 时间点属性", None

  def tool_create_timepoints_relationship(
    self,
    timepoint_id_1: str,
    timepoint_id_2: str,
    relation_type: str,
    staff_quota: Optional[int] = None,
    staff_type: Optional[str] = None,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    staff_role: Optional[str] = None,
    quota_text: Optional[str] = None,
    relation_subtype: Optional[str] = None,
  ):
    """阶段 2 工具：在两个已加载时间点之间创建上下级机构、编制隶属或前后演变关系并写入自身引文与溯源。

    Args:
        timepoint_id_1: 主体时间点 ID。
        timepoint_id_2: 客体时间点 ID。
        relation_type: 关系类型（`'上下级机构'`、`'编制隶属'` 或 `'前后演变'`）。
        staff_quota: 可选定额人数整数。
        staff_type: 可选编制类型。
        citation: 关系证据出处说明。
        quotation: 支持该关系的逐字原文引文。
        note: 可选关系备注。
        staff_role: 可选编制角色。
        quota_text: 可选原文员额表述。
        relation_subtype: 前后演变关系的细分子类型。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    error, _ = self._require_loaded_timepoint(timepoint_id_1, "create_timepoints_relationship 的主体 timepoint_id_1")
    if error is not None:
      return error, None
    error, _ = self._require_loaded_timepoint(timepoint_id_2, "create_timepoints_relationship 的客体 timepoint_id_2")
    if error is not None:
      return error, None
    response = create_timepoints_relationship(
      self.db,
      timepoint_id_1,
      timepoint_id_2,
      relation_type,
      staff_quota,
      staff_type,
      citation,
      quotation,
      note,
      staff_role=staff_role,
      quota_text=quota_text,
      relation_subtype=relation_subtype,
    )
    if "error" in response:
      return response, None
    relationship_id = response.pop("relationship_id", None)
    created = response.pop("created", None)
    if relationship_id is not None:
      self._record_build("Relationships", relationship_id, quotation,
                         f"创建或复用关系：{relation_type}")
    self.loaded_data_items.update_item(response["entity_1"]["entity"]["id"], response["entity_1"])
    self.loaded_data_items.update_item(response["entity_2"]["entity"]["id"], response["entity_2"])
    if relationship_id is not None:
      action = "创建" if created else "复用"
      return (
        f"{action}关系 #{relationship_id}：实体 #{response['entity_1']['entity']['id']} "
        f"和 #{response['entity_2']['entity']['id']} 之间的关系"
      ), None
    return f"更新实体 #{response['entity_1']['entity']['id']} 和 #{response['entity_2']['entity']['id']} 之间的关系", None

  def tool_upsert_entity_timepoint(
    self,
    title: str,
    type: str,
    time: str,
    event: str,
    attributes: Optional[Dict[str, str]] = None,
    succ_timepoint_id: Optional[str] = None,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    allow_duplicate: bool = False,
    attr_nature: Optional[str] = None,
    attr_system: Optional[str] = None,
    event_type: Optional[str] = None,
    lifecycle_effect: Optional[str] = None,
  ):
    """阶段 2 复合工具：一次完成实体、时间点、属性及首条引文的创建或幂等复用，并同步刷新已加载上下文。

    Args:
        title: 实体名称。
        type: 实体类型（`'机构'` 或 `'官职'`）。
        time: 时间点原始纪年字符串。
        event: 时间点事件描述。
        attributes: 可选附加属性字典。
        succ_timepoint_id: 可选后继时间点 ID。
        citation: 引文出处说明。
        quotation: 逐字原文引文。
        note: 可选引文备注。
        allow_duplicate: 是否允许新建同名同类型实体（默认 False）。
        attr_nature: 可选官员性质。
        attr_system: 可选官员体系。
        event_type: 可选事件类型。
        lifecycle_effect: 可选存废效应。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    response = upsert_entity_timepoint(
      self.db,
      title,
      type,
      time,
      event,
      attributes,
      succ_timepoint_id,
      citation,
      quotation,
      note,
      allow_duplicate,
      attr_nature=attr_nature,
      attr_system=attr_system,
      event_type=event_type,
      lifecycle_effect=lifecycle_effect,
    )
    if "error" in response:
      return response, None
    entity_created = response.pop("entity_created")
    timepoint_created = response.pop("timepoint_created")
    timepoint_id = response.pop("timepoint_id")
    entity_id = response["entity"]["id"]
    self._record_build("Entities", entity_id, quotation, "按标题和类型创建或复用实体")
    self._record_build("Timepoints", timepoint_id, quotation,
                       f"按明确时间创建或复用时间点：{time}；{event}")
    self.loaded_data_items.update_item(entity_id, response)
    entity_action = "创建实体" if entity_created else "复用实体"
    timepoint_action = "创建时间点" if timepoint_created else "复用时间点"
    return (
      f"{entity_action} #{entity_id}；{timepoint_action} #{timepoint_id}；"
      "属性与首条引用已在同一工具调用中处理"
    ), None

  def tool_upsert_relationship(
    self,
    subject_title: str,
    subject_type: str,
    subject_time: str,
    object_title: str,
    object_type: str,
    object_time: str,
    relation_type: str,
    subject_event: Optional[str] = None,
    object_event: Optional[str] = None,
    staff_quota: Optional[int] = None,
    staff_type: Optional[str] = None,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    staff_role: Optional[str] = None,
    quota_text: Optional[str] = None,
    relation_subtype: Optional[str] = None,
  ):
    """阶段 2 复合工具：按精确的“名称+类型+时间（+可选事件）”选择器定位主客体时间点并创建或复用关系。

    Args:
        subject_title: 主体实体名称。
        subject_type: 主体实体类型。
        subject_time: 主体时间点原始纪年。
        object_title: 客体实体名称。
        object_type: 客体实体类型。
        object_time: 客体时间点原始纪年。
        relation_type: 关系类型。
        subject_event: 主体同时间多事件时的消歧事件描述。
        object_event: 客体同时间多事件时的消歧事件描述。
        staff_quota: 可选定额整数。
        staff_type: 可选编制类型。
        citation: 关系引文出处。
        quotation: 关系逐字原文引文。
        note: 可选备注。
        staff_role: 可选编制角色。
        quota_text: 可选员额原文。
        relation_subtype: 可选前后演变子类型。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    response = upsert_relationship(
      self.db,
      subject_title,
      subject_type,
      subject_time,
      object_title,
      object_type,
      object_time,
      relation_type,
      subject_event,
      object_event,
      staff_quota,
      staff_type,
      citation,
      quotation,
      note,
      staff_role=staff_role,
      quota_text=quota_text,
      relation_subtype=relation_subtype,
    )
    if "error" in response:
      return response, None
    relationship_id = response.pop("relationship_id")
    created = response.pop("created")
    subject_entity_id = response.pop("subject_entity_id")
    subject_timepoint_id = response.pop("subject_timepoint_id")
    object_entity_id = response.pop("object_entity_id")
    object_timepoint_id = response.pop("object_timepoint_id")
    self._record_build("Relationships", relationship_id, quotation,
                       f"创建或复用关系：{relation_type}")
    for eid, tid, role in ((subject_entity_id, subject_timepoint_id, "主体"),
                           (object_entity_id, object_timepoint_id, "客体")):
      self._record_build("Entities", eid, quotation, f"关系{role}实体的创建或复用")
      self._record_build("Timepoints", tid, quotation, f"关系{role}时间点的创建或复用")
    self.loaded_data_items.update_item(subject_entity_id, response["entity_1"])
    self.loaded_data_items.update_item(object_entity_id, response["entity_2"])
    action = "创建" if created else "复用"
    return (
      f"{action}关系 #{relationship_id}："
      f"实体 #{subject_entity_id} 时间点 #{subject_timepoint_id} -> "
      f"实体 #{object_entity_id} 时间点 #{object_timepoint_id}；引用已同时处理"
    ), None

  def _record_build(self, table, target_id, quotation, action):
    """以当前输入主词条作为唯一权威来源，向 `BuildRecords` 表追加一条幂等构建溯源记录。

    Args:
        table: 目标表名。
        target_id: 目标记录主键 ID。
        quotation: 本次调用提供的原文依据或 None。
        action: 构建动作简述。

    Returns:
        新增或复用的 `BuildRecords` 行主键 ID。
    """
    source = self._supplement_source()
    decision = action
    if quotation:
      decision += "；调用提供的原文依据：" + str(quotation)
    else:
      decision += "；本调用未单独提供原文引文，不作为史实核验通过的证明。"
    return self.db.add_build_record(
      table, target_id, source["source_entry"], source["source_page"], decision,
    )

  def _supplement_source(self):
    """从当前首个加载的主词条提取不可由模型篡改的 `source_entry` 与 `source_page` 溯源元数据。

    Returns:
        含 `source_entry` 与 `source_page` 键的字典。
    """
    entry = next(iter(self.loaded_dict_entries.entries.values()), {})
    return {"source_entry": entry.get("id"), "source_page": entry.get("page")}

  def _refresh_supplement_entity(self, entity_id):
    """重新拉取目标实体的核心状态连同 `TimepointFacts` 与 `EntityAliases` 补抽列表，刷新 `loaded_data_items`。

    Args:
        entity_id: 目标实体主键 ID。
    """
    response = get_entity(self.db, entity_id)
    if "error" not in response:
      response["facts"] = self.db.get_facts_by_entity_id(entity_id)
      response["aliases"] = self.db.get_aliases_by_entity_id(entity_id)
      self.loaded_data_items.update_item(entity_id, response)

  def tool_create_fact(
    self, entity_id: str, fact_type: str, content: str, quotation: str,
    timepoint_id: Optional[str] = None, context_org: Optional[str] = None,
    raw_time: Optional[str] = None, citation: Optional[str] = None,
    note: Optional[str] = None,
  ):
    """阶段 2 工具：为已加载实体新增或复用带原文证据的职掌、任职形态或总员额事实（未定年事实保持 `timepoint_id=None`）。

    Args:
        entity_id: 已加载的目标实体 ID。
        fact_type: 事实类型（`'duty'`、`'appointment'` 或 `'staffing_total'`）。
        content: 事实内容文本或结构。
        quotation: 逐字原文引文。
        timepoint_id: 显式有纪年事实关联的时间点 ID；未定年传 None。
        context_org: 可选场景关联机构名称。
        raw_time: 原始时间文本。
        citation: 引文出处说明。
        note: 可选备注。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    error = self._require_loaded_entity(entity_id, "create_fact")
    if error is not None:
      return error, None
    if timepoint_id is not None:
      error, tp = self._require_loaded_timepoint(timepoint_id, "create_fact")
      if error is not None:
        return error, None
      if str(tp["entity_id"]) != str(entity_id):
        return {"error": "create_fact 被拒绝：时间点不属于所选实体。"}, None
      if raw_time is None or not str(raw_time).strip():
        return {"error": "create_fact 被拒绝：未定年事实应保留 timepoint_id=null，不得借现有时间点定年。"}, None
    fact_id = self.db.create_fact(
      entity_id=entity_id, fact_type=fact_type, content=content,
      quotation=quotation, timepoint_id=timepoint_id, context_org=context_org,
      raw_time=raw_time, citation=citation, note=note,
      decision="由原两阶段代理按当前词条证据补充事实；保留原始时间与适用机构。",
      **self._supplement_source(),
    )
    self._refresh_supplement_entity(entity_id)
    return f"保存或复用实体 #{entity_id} 的事实 #{fact_id}", None

  def tool_create_alias(
    self, entity_id: str, alias: str, quotation: str, alias_kind: str = "别称",
    raw_time: Optional[str] = None, context_org: Optional[str] = None,
    time_role: str = "unknown", scope: str = "unknown",
    citation: Optional[str] = None, note: Optional[str] = None,
  ):
    """阶段 2 工具：为已加载实体记录带原文证据的简称、别称或旧称（不另建重复制度实体）。

    Args:
        entity_id: 已加载的目标实体 ID。
        alias: 别称文本。
        quotation: 逐字原文引文。
        alias_kind: 别称类别（默认 `'别称'`）。
        raw_time: 可选原始纪年文本。
        context_org: 可选语境机构。
        time_role: 时间角色枚举（默认 `'unknown'`）。
        scope: 时代范围枚举（默认 `'unknown'`）。
        citation: 引文出处说明。
        note: 可选备注。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    error = self._require_loaded_entity(entity_id, "create_alias")
    if error is not None:
      return error, None
    alias_id = self.db.create_alias(
      entity_id=entity_id, alias=alias, quotation=quotation, alias_kind=alias_kind,
      raw_time=raw_time, context_org=context_org, time_role=time_role, scope=scope,
      citation=citation, note=note,
      decision="由原两阶段代理按当前词条证据补充别称，不另建制度实体。",
      **self._supplement_source(),
    )
    self._refresh_supplement_entity(entity_id)
    return f"保存或复用实体 #{entity_id} 的别称 #{alias_id}", None

  def tool_append_citation(
    self,
    target_table: str,
    target_id: str,
    citation: Optional[str] = None,
    quotation: Optional[str] = None,
    note: Optional[str] = None,
    conflict_flag: bool = False,
  ):
    """阶段 2 工具：为已加载的时间点、关系或实体追加支持引文或冲突证据（`conflict_flag`）。

    Args:
        target_table: 目标表名（`'Entities'`、`'Timepoints'` 或 `'Relationships'`）。
        target_id: 目标记录主键 ID。
        citation: 引文出处说明。
        quotation: 逐字原文引文。
        note: 可选备注或冲突说明。
        conflict_flag: 是否标记为与现有记载冲突的证据（默认 False）。

    Returns:
        二元组 `(status_or_error, None)`。
    """
    if target_table == "Timepoints":
      error, _ = self._require_loaded_timepoint(target_id, "append_citation")
      if error is not None:
        return error, None
    elif target_table == "Relationships":
      error, _ = self._require_loaded_relationship(target_id, "append_citation")
      if error is not None:
        return error, None
    response = append_citation(self.db, target_table, target_id, citation, quotation, note, conflict_flag)
    if "error" in response:
      return response, None
    if target_table == "Timepoints":
      self.loaded_data_items.update_item(response["entity"]["id"], response)
      return f"追加实体 #{response["entity"]["id"]} 时间点属性引用依赖", None
    else:
      self.loaded_data_items.update_item(response["entity_1"]["entity"]["id"], response["entity_1"])
      self.loaded_data_items.update_item(response["entity_2"]["entity"]["id"], response["entity_2"])
      return f"追加实体 #{response["entity_1"]["entity"]["id"]} 和 #{response["entity_2"]["entity"]["id"]} 之间的关系引用依赖", None
