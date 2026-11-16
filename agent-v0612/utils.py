"""两阶段抽取器数据写入工具函数与实体/引文格式化入口模块。"""

import json
from typing import Any, Dict, List, Optional
from database import Database
from entity_formatting import (
    _escape_inner_quotes,
    load_json_string,
    search_dictionary,
    dict_entry_to_str,
    get_entity,
    format_citations,
    _CITATION_LABEL_RE,
    _extract_citation_label,
    format_citations_compact,
    entity_to_str,
)

def create_entity(db: Database, title: str, type: str, allow_duplicate: bool = False, quotation: Optional[str] = None) -> Dict[str, Any]:
  """
  创建新词条
  
  向 Entities 表中添加项；需要词条名称和类别（机构或官职）；默认会复用同名同类型实体，
  避免重跑词条时重复插入空壳。若确认该词条与现有词条并非指向同一个机构或官职（同名不同体），
  可显式设置 allow_duplicate=True；最好能够在名称上体现区别。
  创建 Entity 项会同步向 Timepoints 中添加一个占位时间点，设置 time 为 "未知" 并设置 event 为 "占位"。
  
  Args:
    db: Database 实例
    title: 词条名称
    type: 词条类型（'机构' 或 '官职'）
    allow_duplicate: 是否允许创建同名同类型实体
    
  Returns:
    创建该词条后，自动调用词条查询功能，返回查询结果
  """
  try:
    # 检查是否已存在同名同类型词条；默认复用最早创建的实体。
    existing = db.get_entity_by_title(title)
    same_type = [entity for entity in existing if entity.get("type") == type]
    if same_type and not allow_duplicate:
      result = get_entity(db, same_type[0]["id"])
      result["created"] = False
      return result

    # 创建新词条
    entity_id = db.insert_entity(title, type, quotation=quotation)

    # 创建占位时间点
    placeholder_id = db.insert_timepoint(
      entity_id=entity_id,
      time="未知",
      event="占位"
    )

    # 返回查询结果，附带占位时间点 ID，供工具层反馈给 LLM（时间点 ID 不可猜测）
    result = get_entity(db, entity_id)
    result["created"] = True
    result["default_timepoint_id"] = placeholder_id
    return result
  except Exception as e:
    return {"error": str(e)}


def create_timepoint(
  db: Database,
  entity_id: int,
  succ_timepoint_id: Optional[int],
  time: str,
  event: str,
  citation: Optional[str] = None,
  quotation: Optional[str] = None,
  attr_nature: Optional[str] = None,
  attr_system: Optional[str] = None,
  event_type: Optional[str] = None,
  lifecycle_effect: Optional[str] = None,
) -> Dict[str, Any]:
  """
  创建词条时间点
  
  创建指定词条的时间点，需要指定该时间点的插入位置（在指定的时间点之前，如果留空在插入在最后）。
  如果当前词条的时间点仅包含占位时间点（即 time="未知", event="占位"）则将替换该时间点，并继承原占位时间点的其他属性值。
  
  Args:
    db: Database 实例
    entity_id: 词条 id
    succ_timepoint_id: 后一个时间点 id，如果为 None 则插入到最后面
    time: 时间点文本
    event: 事件描述
    citation: 引文出处（可选）
    quotation: 史料原文内容（可选）
    
  Returns:
    创建该时间点后，查询该词条并返回结果
  """
  try:
    # 验证词条是否存在
    entity = db.get_entity_by_id(entity_id)
    if entity is None:
      return {"error": f"未找到词条 id={entity_id}"}
    
    # 获取所有时间点
    timepoints = db.get_timepoints_by_entity_id(entity_id)
    
    # 检查是否只有占位时间点
    if len(timepoints) == 1 and timepoints[0]["time"] == "未知" and timepoints[0]["event"] == "占位":
      # 替换占位时间点，继承原属性值
      placeholder_id = timepoints[0]["id"]
      placeholder = timepoints[0]
      db.update_timepoint(
        timepoint_id=placeholder_id,
        time=time,
        event=event,
        prev_id=placeholder.get("prev_id"),
        succ_id=placeholder.get("succ_id")
      )
      # 添加引用依赖（如果有）
      if citation or quotation:
        db.insert_citation(
          target_table="Timepoints",
          target_id=placeholder_id,
          citation=citation,
          quotation=quotation
        )
      # 保留原有的属性值（attr_category, attr_officer_type, attr_grade）
      # 复用占位时间点：新时间点 ID 即原占位时间点 ID，必须显式带回，
      # LLM 无法按自增规律猜出这个 ID
      db.update_timepoint(placeholder_id, attr_nature=attr_nature, attr_system=attr_system, event_type=event_type, lifecycle_effect=lifecycle_effect, quotation=quotation)
      result = get_entity(db, entity_id)
      result["new_timepoint_id"] = placeholder_id
      return result
    
    # 确定新时间点的前后指针
    prev_id = None
    succ_id = None
    
    if succ_timepoint_id is None:
      # 插入到最后面：找到最后一个时间点（succ_id 为 None 的）
      last_tp = None
      for tp in timepoints:
        if tp.get("succ_id") is None:
          last_tp = tp
          break
      
      if last_tp:
        # 新时间点的 prev_id 指向最后一个时间点
        prev_id = last_tp["id"]
        # 插入新时间点
        timepoint_id = db.insert_timepoint(
          entity_id=entity_id,
          time=time,
          event=event,
          prev_id=prev_id,
          succ_id=None
        )
        # 更新最后一个时间点的 succ_id
        db.update_timepoint(
          timepoint_id=prev_id,
          succ_id=timepoint_id
        )
        # 添加引用依赖（如果有）
        if citation or quotation:
          db.insert_citation(
            target_table="Timepoints",
            target_id=timepoint_id,
            citation=citation,
            quotation=quotation
          )
      else:
        # 如果没有找到最后一个时间点（链式结构不完整），直接插入
        timepoint_id = db.insert_timepoint(
          entity_id=entity_id,
          time=time,
          event=event,
          prev_id=None,
          succ_id=None
        )
        # 添加引用依赖（如果有）
        if citation or quotation:
          db.insert_citation(
            target_table="Timepoints",
            target_id=timepoint_id,
            citation=citation,
            quotation=quotation
          )
    else:
      # 在指定时间点之前插入
      # 验证后一个时间点是否存在
      succ_tp = db.get_timepoint_by_id(succ_timepoint_id)
      if succ_tp is None:
        return {"error": f"未找到后一个时间点 id={succ_timepoint_id}"}
      if succ_tp["entity_id"] != entity_id:
        return {"error": f"后一个时间点不属于该词条"}
      
      # 新时间点的 succ_id 指向 succ_timepoint_id
      succ_id = succ_timepoint_id
      # 新时间点的 prev_id 指向 succ_tp 的 prev_id
      prev_id = succ_tp.get("prev_id")
      
      # 插入新时间点
      timepoint_id = db.insert_timepoint(
        entity_id=entity_id,
        time=time,
        event=event,
        prev_id=prev_id,
        succ_id=succ_id
      )
      
      # 更新 succ_tp 的 prev_id 指向新时间点
      db.update_timepoint(
        timepoint_id=succ_timepoint_id,
        prev_id=timepoint_id
      )
      
      # 如果 prev_id 不为 None，更新前一个时间点的 succ_id
      if prev_id is not None:
        db.update_timepoint(
          timepoint_id=prev_id,
          succ_id=timepoint_id
        )
      
      # 添加引用依赖（如果有）
      if citation or quotation:
        db.insert_citation(
          target_table="Timepoints",
          target_id=timepoint_id,
          citation=citation,
          quotation=quotation
        )
    
    db.update_timepoint(timepoint_id, attr_nature=attr_nature, attr_system=attr_system, event_type=event_type, lifecycle_effect=lifecycle_effect, quotation=quotation)
    # 返回查询结果，附带新时间点 ID，供工具层反馈给 LLM
    result = get_entity(db, entity_id)
    result["new_timepoint_id"] = timepoint_id
    return result
  except Exception as e:
    return {"error": str(e)}


def update_timepoint_attr(
  db: Database,
  timepoint_id: int,
  attr_key: str,
  attr_value: str,
  citation: Optional[str] = None,
  quotation: Optional[str] = None,
  note: Optional[str] = None
) -> Dict[str, Any]:
  """
  更新时间点属性
  
  更新时间点上的属性值，同时需要写入引用依赖信息。
  
  Args:
    db: Database 实例
    timepoint_id: 时间点 id
    attr_key: 属性键（'attr_category', 'attr_officer_type', 'attr_grade', 'event', 'time'）
    attr_value: 属性值。更新 'event'/'time' 时为整体覆盖，需传入完整的新文本
    citation: 引文出处
    quotation: 史料原文内容
    note: 考证说明或备注

  Returns:
    更新该时间点后，查询该词条并返回结果
  """
  try:
    # 验证时间点是否存在
    timepoint = db.get_timepoint_by_id(timepoint_id)
    if timepoint is None:
      return {"error": f"未找到时间点 id={timepoint_id}"}

    entity_id = timepoint["entity_id"]

    # 验证属性键。v0612 起允许更新 event/time：职掌、任期等描述性信息
    # 没有专属 attr 列，归宿就是 event 文本（v0612 批跑中 LLM 多次因此被拒）
    valid_attrs = ["attr_category", "attr_officer_type", "attr_grade", "attr_nature", "attr_system", "event_type", "lifecycle_effect", "event", "time"]
    if attr_key not in valid_attrs:
      return {"error": f"无效的属性键: {attr_key}，必须是 {valid_attrs} 之一"}
    
    # 更新属性
    update_params = {attr_key: attr_value}
    db.update_timepoint(timepoint_id, **update_params)
    
    # 添加引用依赖
    if citation or quotation or note:
      db.insert_citation(
        target_table="Timepoints",
        target_id=timepoint_id,
        citation=citation,
        quotation=quotation,
        note=note
      )
    
    # 返回查询结果
    return get_entity(db, entity_id)
  except Exception as e:
    return {"error": str(e)}


def create_timepoints_relationship(
  db: Database,
  timepoint_id_1: int,
  timepoint_id_2: int,
  relation_type: str,
  staff_quota: Optional[int] = None,
  staff_type: Optional[str] = None,
  citation: Optional[str] = None,
  quotation: Optional[str] = None,
  note: Optional[str] = None,
  staff_role: Optional[str] = None,
  quota_text: Optional[str] = None,
  relation_subtype: Optional[str] = None,
) -> Dict[str, Any]:
  """
  添加时间点关系
  
  添加时间点之间的关系信息，同时需要写入引用依赖信息。
  
  Args:
    db: Database 实例
    timepoint_id_1: 主体时间点 id
    timepoint_id_2: 客体时间点 id
    relation_type: 关系类型
    staff_quota: 编制关系中的官职人数（可选）
    staff_type: 编制关系中的职位类别（可选）
    citation: 引文出处
    quotation: 史料原文内容
    note: 考证说明或备注
    
  Returns:
    更新该关系后，同时查询两个相关词条，并返回结果
  """
  try:
    # 验证时间点是否存在
    tp1 = db.get_timepoint_by_id(timepoint_id_1)
    tp2 = db.get_timepoint_by_id(timepoint_id_2)
    
    if tp1 is None:
      return {"error": f"未找到时间点 id={timepoint_id_1}"}
    if tp2 is None:
      return {"error": f"未找到时间点 id={timepoint_id_2}"}
    
    entity_id_1 = tp1["entity_id"]
    entity_id_2 = tp2["entity_id"]
    entity_1_meta = db.get_entity_by_id(entity_id_1)
    entity_2_meta = db.get_entity_by_id(entity_id_2)
    if entity_1_meta is None:
      return {"error": f"未找到主体时间点所属实体 id={entity_id_1}"}
    if entity_2_meta is None:
      return {"error": f"未找到客体时间点所属实体 id={entity_id_2}"}

    valid_relation_types = {"上下级机构", "编制隶属", "前后演变", "统称与实例", "官职上下级", "兼管"}
    if relation_type not in valid_relation_types:
      return {"error": f"无效的关系类型: {relation_type}，必须是 {sorted(valid_relation_types)} 之一"}

    if relation_type == "编制隶属":
      if entity_1_meta["type"] != "机构" or entity_2_meta["type"] != "官职":
        return {
          "error": (
            "编制隶属关系必须是“机构 -> 官职”。"
            f"当前主体为 {entity_1_meta['title']}({entity_1_meta['type']}), "
            f"客体为 {entity_2_meta['title']}({entity_2_meta['type']})。"
            "请不要把兵种、军额类别或机构当作编制隶属的官职端。"
          )
        }

    if relation_type == "上下级机构":
      if entity_1_meta["type"] != "机构" or entity_2_meta["type"] != "机构":
        return {
          "error": (
            "上下级机构关系必须是“机构 -> 机构”。"
            f"当前主体为 {entity_1_meta['title']}({entity_1_meta['type']}), "
            f"客体为 {entity_2_meta['title']}({entity_2_meta['type']})。"
          )
        }
    
    if relation_subtype == "换阶": return {"error": "本次不提取换阶关系"}
    if relation_type == "官职上下级" and (entity_1_meta["type"] != "官职" or entity_2_meta["type"] != "官职"):
      return {"error": "官职上下级必须为上级官职→下级官职"}
    if relation_type == "兼管" and entity_2_meta["type"] != "机构":
      return {"error": "兼管客体必须是被兼管机构"}
    existing_relationship = db.find_relationship(
      timepoint_id_1,
      timepoint_id_2,
      relation_type,
      staff_quota,
      staff_type, staff_role=staff_role, quota_text=quota_text, relation_subtype=relation_subtype, quotation=quotation
    )
    created = existing_relationship is None

    # 创建或复用关系
    relationship_id = db.insert_relationship(
      subject_id=timepoint_id_1,
      object_id=timepoint_id_2,
      relation_type=relation_type,
      staff_quota=staff_quota,
      staff_type=staff_type, staff_role=staff_role, quota_text=quota_text, relation_subtype=relation_subtype, quotation=quotation
    )
    
    # 添加引用依赖
    if citation or quotation or note:
      db.insert_citation(
        target_table="Relationships",
        target_id=relationship_id,
        citation=citation,
        quotation=quotation,
        note=note
      )
    
    # 返回两个相关词条的查询结果
    entity_1 = get_entity(db, entity_id_1)
    entity_2 = get_entity(db, entity_id_2)
    
    return {
      "entity_1": entity_1,
      "entity_2": entity_2,
      "relationship_id": relationship_id,
      "created": created
    }
  except Exception as e:
    return {"error": str(e)}


def upsert_entity_timepoint(
  db: Database,
  title: str,
  type: str,
  time: str,
  event: str,
  attributes: Optional[Dict[str, str]] = None,
  succ_timepoint_id: Optional[int] = None,
  citation: Optional[str] = None,
  quotation: Optional[str] = None,
  note: Optional[str] = None,
  allow_duplicate: bool = False,
  attr_nature: Optional[str] = None,
  attr_system: Optional[str] = None,
  event_type: Optional[str] = None,
  lifecycle_effect: Optional[str] = None,
) -> Dict[str, Any]:
  """面向代理阶段 2 的复合写入辅助：单次完成实体、时间点、属性与首条引文的创建或同语义复用。

  Args:
      db: `Database` 实例。
      title: 实体名称。
      type: 实体类型（`'机构'` 或 `'官职'`）。
      time: 原始纪年字符串。
      event: 事件概述文本。
      attributes: 可选附加时间点属性字典。
      succ_timepoint_id: 可选后继时间点整数 ID。
      citation: 可选引文出处。
      quotation: 可选逐字原文引文。
      note: 可选引文备注。
      allow_duplicate: 是否允许新建同名同类型实体（默认 False）。
      attr_nature: 可选官员性质。
      attr_system: 可选官员体系。
      event_type: 可选事件类型。
      lifecycle_effect: 可选存废效应。

  Returns:
      刷新后的完整实体状态字典（或出错时含 `error` 键的字典）。
  """
  valid_types = {"机构", "官职"}
  valid_attrs = {"attr_category", "attr_officer_type", "attr_grade", "attr_nature", "attr_system"}
  attributes = {} if attributes is None else attributes
  if isinstance(attributes, dict):
    attributes = dict(attributes)
    if attr_nature is not None: attributes["attr_nature"] = attr_nature
    if attr_system is not None: attributes["attr_system"] = attr_system

  if type not in valid_types:
    return {"error": f"无效的实体类型: {type}，必须是 {sorted(valid_types)} 之一"}
  if not isinstance(attributes, dict):
    return {"error": "attributes 必须是对象"}
  invalid_attrs = sorted(set(attributes) - valid_attrs)
  if invalid_attrs:
    return {"error": f"无效的 attributes 键: {invalid_attrs}，仅支持 {sorted(valid_attrs)}"}

  try:
    with db.entry_transaction():
      entity_result = create_entity(db, title, type, allow_duplicate=allow_duplicate, quotation=quotation)
      if "error" in entity_result:
        raise ValueError(entity_result["error"])

      entity_created = bool(entity_result.get("created"))
      entity_id = entity_result["entity"]["id"]
      timepoints = db.get_timepoints_by_entity_id(entity_id)
      exact_matches = [
        tp for tp in timepoints
        if tp.get("time") == time and tp.get("event") == event
      ]
      same_time_matches = [tp for tp in timepoints if tp.get("time") == time]

      if len(exact_matches) > 1:
        raise ValueError(
          f"实体 #{entity_id} 存在多个完全相同的时间点 {time!r}/{event!r}，"
          "无法安全选择，请改用原子工具并显式指定时间点 ID"
        )

      if exact_matches:
        timepoint_id = exact_matches[0]["id"]
        timepoint_created = False
      else:
        if same_time_matches:
          existing_events = "；".join(
            f"#{tp['id']} {tp.get('event')!r}" for tp in same_time_matches
          )
          raise ValueError(
            f"实体 #{entity_id} 在 {time!r} 已有其他事件：{existing_events}。"
            "复合工具不会判断应合并还是并列；请先 get_entity，"
            "再用原子工具显式更新或创建"
          )
        timepoint_result = create_timepoint(
          db,
          entity_id,
          succ_timepoint_id,
          time,
          event, quotation=quotation, event_type=event_type, lifecycle_effect=lifecycle_effect,
        )
        if "error" in timepoint_result:
          raise ValueError(timepoint_result["error"])
        timepoint_id = timepoint_result["new_timepoint_id"]
        timepoint_created = True

      current_timepoint = db.get_timepoint_by_id(timepoint_id)
      if current_timepoint is None:
        raise ValueError(f"复合写入后未找到时间点 id={timepoint_id}")

      for field, value in (("event_type", event_type), ("lifecycle_effect", lifecycle_effect)):
        if value is not None and current_timepoint.get(field) != value:
          raise ValueError(f"已有{field}与建议不同，保留已有判断，请追加冲突证据")
      updates: Dict[str, str] = {}
      for key, value in attributes.items():
        if value is None:
          continue
        current_value = current_timepoint.get(key)
        if current_value not in (None, "", value):
          raise ValueError(
            f"时间点 #{timepoint_id} 的 {key} 已有值 {current_value!r}，"
            f"与新值 {value!r} 冲突；未覆盖，请改用 append_citation 标记冲突"
          )
        if current_value != value:
          updates[key] = value
      if updates:
        db.update_timepoint(timepoint_id, **updates)

      if citation or quotation or note:
        db.insert_citation(
          target_table="Timepoints",
          target_id=timepoint_id,
          citation=citation,
          quotation=quotation,
          note=note,
        )

      result = get_entity(db, entity_id)
      result.update({
        "entity_created": entity_created,
        "timepoint_created": timepoint_created,
        "timepoint_id": timepoint_id,
      })
      return result
  except Exception as e:
    return {"error": str(e)}


def _resolve_timepoint_by_entity_time(
  db: Database,
  title: str,
  type: str,
  time: str,
  event: Optional[str] = None,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
  """按精确的 `title + type + time`（以及多同时间事件时的 `event`）解析唯一实体与时间点端点，拒绝同名或同时间歧义。

  Args:
      db: `Database` 实例。
      title: 实体名称。
      type: 实体类型。
      time: 时间点原始纪年字符串。
      event: 可选用于消歧的事件文本。

  Returns:
      二元组 `(entity_dict, timepoint_dict)`。
  """
  entities = [
    entity for entity in db.get_entity_by_title(title)
    if entity.get("type") == type
  ]
  if not entities:
    raise ValueError(f"未找到精确实体: title={title!r}, type={type!r}")
  if len(entities) > 1:
    raise ValueError(
      f"实体 title={title!r}, type={type!r} 有 {len(entities)} 个同名实例，"
      "无法安全解析；请改用 create_timepoints_relationship 并显式指定已加载 ID"
    )

  entity = entities[0]
  timepoints = [
    tp for tp in db.get_timepoints_by_entity_id(entity["id"])
    if tp.get("time") == time and (event is None or tp.get("event") == event)
  ]
  if not timepoints:
    event_text = "" if event is None else f", event={event!r}"
    raise ValueError(
      f"实体 #{entity['id']} 未找到精确时间点: time={time!r}{event_text}"
    )
  if len(timepoints) > 1:
    raise ValueError(
      f"实体 #{entity['id']} 在 time={time!r} 下匹配到 {len(timepoints)} 个时间点；"
      "请补充 event 进行消歧，或改用显式 ID 工具"
    )
  return entity, timepoints[0]


def upsert_relationship(
  db: Database,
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
) -> Dict[str, Any]:
  """按精确名称与时间选择器解析主客体时间点，单次创建或复用关系并写入关系引文。

  Args:
      db: `Database` 实例。
      subject_title: 主体实体名称。
      subject_type: 主体实体类型。
      subject_time: 主体时间点原始纪年。
      object_title: 客体实体名称。
      object_type: 客体实体类型。
      object_time: 客体时间点原始纪年。
      relation_type: 关系类型。
      subject_event: 可选主体消歧事件文本。
      object_event: 可选客体消歧事件文本。
      staff_quota: 可选员额整数。
      staff_type: 可选编制类型。
      citation: 可选关系引文出处。
      quotation: 可选关系逐字原文引文。
      note: 可选关系备注。
      staff_role: 可选编制角色。
      quota_text: 可选原文员额表述。
      relation_subtype: 可选演变子类型。

  Returns:
      含新建／复用状态、关系记录及主客体刷新详情的结果字典（或含 `error` 的错误字典）。
  """
  try:
    with db.entry_transaction():
      subject_entity, subject_timepoint = _resolve_timepoint_by_entity_time(
        db, subject_title, subject_type, subject_time, subject_event
      )
      object_entity, object_timepoint = _resolve_timepoint_by_entity_time(
        db, object_title, object_type, object_time, object_event
      )
      result = create_timepoints_relationship(
        db,
        subject_timepoint["id"],
        object_timepoint["id"],
        relation_type,
        staff_quota,
        staff_type,
        citation,
        quotation,
        note, staff_role=staff_role, quota_text=quota_text, relation_subtype=relation_subtype,
      )
      if "error" in result:
        raise ValueError(result["error"])
      result.update({
        "subject_entity_id": subject_entity["id"],
        "subject_timepoint_id": subject_timepoint["id"],
        "object_entity_id": object_entity["id"],
        "object_timepoint_id": object_timepoint["id"],
      })
      return result
  except Exception as e:
    return {"error": str(e)}


def append_citation(
  db: Database,
  target_table: str,
  target_id: int,
  citation: Optional[str] = None,
  quotation: Optional[str] = None,
  note: Optional[str] = None,
  conflict_flag: bool = False
) -> Dict[str, Any]:
  """
  添加引用依赖
  
  当有新的证据可以证实已有的属性或关系时，可以追加引用依赖；
  如果当前引用依赖与现有信息存在冲突，同样可以追加引用依赖；但是目前不对已有的信息进行修改，
  而是标记为可能存在冲突的属性值；留到以后的步骤再检查判断。
  
  Args:
    db: Database 实例
    target_table: 关联的表名（'Timepoints' 或 'Relationships'）
    target_id: 对应表中的行 id
    citation: 引文出处
    quotation: 史料原文内容
    note: 考证说明或备注
    conflict_flag: 是否标记为冲突
    
  Returns:
    查询相关的词条，并返回其值
  """
  try:
    # 验证 target_table
    if target_table not in ["Timepoints", "Relationships"]:
      return {"error": f"无效的 target_table: {target_table}，必须是 'Timepoints' 或 'Relationships'"}
    
    # 验证目标是否存在
    if target_table == "Timepoints":
      target = db.get_timepoint_by_id(target_id)
      if target is None:
        return {"error": f"未找到时间点 id={target_id}"}
      entity_id = target["entity_id"]
    else:  # Relationships
      target = db.get_relationship_by_id(target_id)
      if target is None:
        return {"error": f"未找到关系 id={target_id}"}
      # 获取关系关联的时间点，然后获取词条 id
      tp1 = db.get_timepoint_by_id(target["subject_id"])
      tp2 = db.get_timepoint_by_id(target["object_id"])
      if tp1 is None or tp2 is None:
        return {"error": "关系关联的时间点不存在"}
      entity_id_1 = tp1["entity_id"]
      entity_id_2 = tp2["entity_id"]
    
    # 添加引用依赖
    citation_id = db.insert_citation(
      target_table=target_table,
      target_id=target_id,
      citation=citation,
      quotation=quotation,
      note=note,
      conflict_flag=conflict_flag
    )
    
    # 返回查询结果
    if target_table == "Timepoints":
      return get_entity(db, entity_id)
    else:
      entity_1 = get_entity(db, entity_id_1)
      entity_2 = get_entity(db, entity_id_2)
      return {
        "entity_1": entity_1,
        "entity_2": entity_2
      }
  except Exception as e:
    return {"error": str(e)}
