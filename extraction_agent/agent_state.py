"""
Agent 运行时状态管理。

职责：
  * 持有 Database 实例，作为长期记忆（辞典数据 + 实体数据表）的统一入口；
  * 整个生命周期中的短期记忆 / 上下文：（外圈上下文）
      - Dict_Index：《辞典》索引：标题-页码；
      - Dict_TODO：《辞典》待处理列表；
  * 单轮处理过程中的短期记忆 / 上下文：（内圈上下文）
      - Loaded_Dict_Entries：已经获取的辞典词条信息；
      - Loaded_Data_Items：已知的（主动获取或更新后的）数据项信息；
      - Atomic_Facts：原子事实列表；
      - CoT： Thought-Action-Observation 思维链记录；
  * 代理状态记录 Logs 记录关键事件

本模块只负责状态结构与更新接口，不直接调用 LLM，方便在 notebook 或脚本中组合使用。
"""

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
from agent_contexts import (
    _env_truthy,
    _resolve_compact_flags,
    DictionaryContext,
    DataItemContext,
    AtomicFactsContext,
    CoTItem,
    CoTContext,
    _summarize_action_text,
    _FACT_ENTITY_LINE_RE,
    _COMPACT_CANDIDATE_PER_SEED,
    _COMPACT_CANDIDATE_TOTAL,
    _MAX_ATOMIC_FACTS_PER_ACTION,
    _MAX_FACTS2DATA_CALLS_PER_ACTION,
    _ENTITY_DEPENDENT_TOOLS,
)
from agent_tool_actions import AgentToolActionsMixin


@dataclass
class AgentState(AgentToolActionsMixin):
  """管理两阶段词条抽取全生命周期状态、提示词组装、动作批次防猜 ID 校验与工具分发的代理状态机。"""
  db: Database
  dict_index_text: str
  loaded_dict_entries: Dict[str, Dict[str, Any]]
  loaded_data_items: Dict[str, Dict[str, Any]]
  atomic_facts: Dict[str, Any]
  cot: CoTContext
  """Flag 标记，对应两轮处理：原子事实提取完毕 和 数据项更新完毕"""
  finished_facts: bool = False
  finished_update: bool = False

  def __init__(self, db: Database, dict_index_text: str):
    """绑定底层数据库与全量辞典索引文本，初始化代理状态机。

    Args:
        db: 负责辞典读取与结果库读写的 `Database` 实例。
        dict_index_text: 预拼接的全量《辞典》词条索引文本。
    """
    self.db = db
    self.dict_index_text = dict_index_text
    # 同一阶段内"完全相同的工具调用"计数，用于检测 LLM 决策死循环
    self._repeat_call_counts: Dict[str, int] = {}

  def prepare_new_round(self):
    """
    准备处理新的辞典输入词条
    """
    self.loaded_dict_entries = DictionaryContext()
    self.loaded_data_items = DataItemContext()
    self.atomic_facts = AtomicFactsContext()
    self.cot = CoTContext()
    self.finished_facts = False
    self.finished_update = False
    self._repeat_call_counts = {}

  def prepare_for_update(self):
    """在阶段 1 结束后重置已加载实体、阶段 2 思维链与重复调用计数器，准备进入阶段 2 结构化写库。"""
    self.loaded_data_items = DataItemContext()
    self.cot = CoTContext()
    self.finished_update = False
    self._repeat_call_counts = {}

  """
  以下为 State 内置方法，用于在代理流程的不同阶段修改 State 内容
  本质上是 state = tool(state) 的作用
  """

  def append_input_entry(self, entry_index: str):
    """解析 `'词条名-页码'` 索引并将初始主词条加载进 `loaded_dict_entries`。

    Args:
        entry_index: 形如 `'三司-105'` 的辞典词条唯一索引字符串。
    """
    title, page = entry_index.rsplit("-", 1)
    ret, _ = self.tool_search_dictionary(title, page)
    if "error" in ret:
      raise ValueError(f"初始化辞典条目输入错误: {ret['error']}")

  def build_prompt_input_to_facts(self):
    """根据当前已加载辞典词条、已抽取原子事实与思维链历史构建阶段 1（原文转原子事实）提示词。

    Returns:
        组装完成的阶段 1 提示词字符串。
    """
    flags = _resolve_compact_flags()
    # 阶段 1 辞典索引：默认全量，开启 SONG_COMPACT_DICT_INDEX 时换成精简说明
    if flags["dict_index"]:
      total = self.dict_index_text.count("\n") + 1 if self.dict_index_text else 0
      dict_index_summary = (
        f"《辞典》共 {total} 条词条。若当前主词条原文出现"
        "\"详见 'XX' 条\"等跳转指引，请用 search_dictionary(title, page) 查询。"
        "完整辞典索引不再列出，跳转目标的页码请直接从原文中读取。"
      )
    else:
      dict_index_summary = self.dict_index_text
    # CoT 历史：默认全量，开启 SONG_COMPACT_HISTORY 时只留最近 N 轮原文
    history_text = (
      self.cot.get_compact_text(flags["history_turns"])
      if flags["history"] else self.cot.get_merged_text()
    )
    prompt = build_input_to_facts_prompt(
      dictionary_index_summary=dict_index_summary,
      current_dictionary_texts=self.loaded_dict_entries.get_merged_text(),
      current_atomic_facts=self.atomic_facts.get_merged_text(),
      history_summary=history_text,
    )
    return prompt

  def build_prompt_facts_to_data(self):
    """根据实体索引（全量或按候选召回）、原子事实、已加载数据项与思维链历史构建阶段 2（事实转库表记录）提示词。

    Returns:
        组装完成的阶段 2 提示词字符串。
    """
    flags = _resolve_compact_flags()
    # 实体索引：默认全量；开启 SONG_COMPACT_ENTITY_INDEX 时按候选筛选
    if flags["entity_index"]:
      entities_index_text = self._build_compact_entity_index()
    else:
      entities_index_text = "\n".join(self.db.get_entities_index())
    if entities_index_text == "":
      entities_index_text = "当前没有创建任何实体"
    # 已加载实体详情：开启 SONG_COMPACT_ENTITY_DETAILS 时换 compact 渲染
    data_items_text = (
      self.loaded_data_items.get_compact_text()
      if flags["entity_details"] else self.loaded_data_items.get_merged_text()
    )
    # CoT 历史：同 input_to_facts
    history_text = (
      self.cot.get_compact_text(flags["history_turns"])
      if flags["history"] else self.cot.get_merged_text()
    )
    prompt = build_facts_to_data_prompt(
      entity_index_summary=entities_index_text,
      current_atomic_facts=self.atomic_facts.get_merged_text(),
      current_data_items=data_items_text,
      history_summary=history_text,
    )
    return prompt

  # ============================================================
  # 候选实体筛选（仅在 SONG_COMPACT_ENTITY_INDEX=1 时使用）
  # ============================================================

  def _seed_titles_from_facts(self) -> List[str]:
    """从当前阶段 1 产出的原子事实文本中按出现顺序去重提取候选实体名称列表。

    Returns:
        去重后的候选实体名称字符串列表。
    """
    facts_text = self.atomic_facts.get_merged_text()
    seen: Dict[str, None] = {}
    for line_match in _FACT_ENTITY_LINE_RE.finditer(facts_text):
      raw = line_match.group(1).strip()
      # 行内可能是逗号分隔的多个实体名（关系两端 / 别称组）
      for name in re.split(r"[，,]\s*", raw):
        name = name.strip()
        if name and name not in seen:
          seen[name] = None
    return list(seen.keys())

  def _build_compact_entity_index(self) -> str:
    """基于原子事实实体名与已加载实体从数据库召回相关候选实体索引，并附加强制复用规则提示。

    Returns:
        精简候选实体索引及统计说明文本。
    """
    # 种子来源 1：原子事实文本里出现的实体名
    seed_titles = self._seed_titles_from_facts()
    # 种子来源 2：当前已加载实体（已经 get_entity / create_entity 拿到过的）
    loaded_titles: List[str] = []
    for item in self.loaded_data_items.items.values():
      try:
        title = item.get("entity", {}).get("title")
        if title and title not in seed_titles and title not in loaded_titles:
          loaded_titles.append(title)
      except AttributeError:
        continue

    candidate_ids: Dict[int, None] = {}
    # 已加载实体直接进候选（即使 title 不在库里也无所谓，filtered 会忽略）
    for item in self.loaded_data_items.items.values():
      try:
        eid = int(item.get("entity", {}).get("id"))
        candidate_ids[eid] = None
      except (TypeError, ValueError, AttributeError):
        continue

    # 召回扩展：种子 title 子串匹配
    for seed in seed_titles + loaded_titles:
      for eid in self.db.get_entities_id_by_title_pattern(seed, limit=_COMPACT_CANDIDATE_PER_SEED):
        candidate_ids[eid] = None
        if len(candidate_ids) >= _COMPACT_CANDIDATE_TOTAL:
          break
      if len(candidate_ids) >= _COMPACT_CANDIDATE_TOTAL:
        break

    candidate_lines = self.db.get_entities_index_filtered(list(candidate_ids.keys()))
    total_in_db = len(self.db.get_entities_index())

    if not candidate_lines:
      header = (
        f"[与当前原子事实相关的候选实体：0 个（库内共 {total_in_db} 个实体）]"
      )
      body = "（候选为空。如果你确定要创建新实体，直接调 create_entity；"
      body += "若怀疑应复用某个已有实体，先用 get_entity 验证 ID 后再决定。）"
    else:
      header = (
        f"[与当前原子事实相关的候选实体：{len(candidate_lines)} 个"
        f"（库内共 {total_in_db} 个实体，未列出的实体未必不相关）]"
      )
      body = "\n".join(candidate_lines)

    footer = (
      "[复用 ID 的硬规则不变] 严禁仅凭包含/前缀/简称/相似就复用 ID。"
      "只有 title 完全一致且 type 合理，才可视为同一实体；"
      "其余情况一律按新实体处理。create_entity 在同名同 type 时会自动复用，"
      "请放心调用——若候选列表不全也不会重复创建。"
    )
    return f"{header}\n{body}\n\n{footer}"

  def call_tool(self, call, tools: Dict[str, Callable]):
    """校验并调用单个工具函数，同时格式化生成记入思维链的 Action 摘要与 Observation 反馈。

    Args:
        call: 模型输出的单条工具调用字典（含 `tool` 与 `parameters`）。
        tools: 当前阶段可用工具名称到可调用对象的映射字典。

    Returns:
        二元组 `(tool_result, tool_output)`，分别对应 Action 描述文本与可选 Observation 文本。
    """
    config = {
      "tool": None,
      "parameters": {},
      "status": None,
      "error": None,
      "result": None,
      "output": None,
    }

    def format_param(key: str, value: Any) -> str:
      if key in {"citation", "quotation", "note"}:
        if value in (None, ""):
          return "空"
        return f"<已提供 {len(str(value))} 字>"
      if key == "attributes" and isinstance(value, dict):
        return "{" + ", ".join(sorted(value)) + "}"
      text = str(value)
      return text if len(text) <= 80 else text[:77] + "..."

    def build_return(config):
      result_text = ""
      output_text = ""
      tool_name = config.get("tool", 'unknown')
      params = []
      for key, value in config["parameters"].items():
        params.append(f"{key}={format_param(key, value)}")
      result_text += f"调用工具：{tool_name}({', '.join(params)})\n"
      if config["status"] == "success":
        result_text += "成功"
        if config["result"] is not None:
          result_text += f"：{config['result']}"
      else:
        result_text += "失败"
        if config["error"] is not None:
          result_text += f"：{config['error']}"

      if config.get("repeat_warning"):
        result_text += f"\n{config['repeat_warning']}"

      if config["output"] is not None:
        output_text += f"调用工具：{tool_name}({', '.join(params)}) 输出：\n{config['output']}"

      return [result_text, output_text]

    if not isinstance(call, dict):
      config["status"] = "failed"
      config["error"] = "工具调用格式不正确"
      return build_return(config)

    config["tool"] = call.get("tool", None)
    config["parameters"] = call.get("parameters", {})
    if not config["tool"] or config["tool"] not in tools:
      config["status"] = "failed"
      config["error"] = f"缺少工具名称或工具不存在: {config['tool']}"
      return build_return(config)

    tool_func = tools[config["tool"]]
    try:
      result, output = tool_func(**config["parameters"])
      if isinstance(result, dict) and "error" in result:
        config["status"] = "failed"
        config["error"] = result["error"]
      else:
        config["status"] = "success"
        config["result"] = result
        config["output"] = output
    except Exception as e:
      config["status"] = "failed"
      config["error"] = f"工具调用异常: {str(e)}"

    # 死循环检测：批跑中 LLM 会对模糊判断点反复发起同一调用（如 get_entity
    # 233 次）直到耗尽轮次。对完全相同的调用计数，超过阈值后在反馈中强制提醒。
    try:
      call_key = f"{config['tool']}|{json.dumps(config['parameters'], ensure_ascii=False, sort_keys=True, default=str)}"
    except Exception:
      call_key = f"{config['tool']}|{config['parameters']}"
    count = self._repeat_call_counts.get(call_key, 0) + 1
    self._repeat_call_counts[call_key] = count
    if count >= 3 and config["status"] == "success":
      config["repeat_warning"] = (
        f"【警告】这是你第 {count} 次发起完全相同的调用，重复执行不会带来新信息。"
        "所需信息已在提示词的「已加载数据项」部分，请直接基于现有信息做出决策并执行下一步写入操作；"
        "若确实无法判断，选择最合理的方案并在 note 中说明，不要再重复本调用。"
      )
    return build_return(config)

  def validate_action_batch(self, calls: List[Any], tools: Dict[str, Callable]) -> Optional[str]:
    """拦截同一轮既调用 `create_entity` 又紧跟按猜测数据库 ID 修改实体／时间点／关系的危险动作批次。

    Args:
        calls: 模型单轮输出的 Action 调用列表。
        tools: 当前阶段注册的工具映射字典。

    Returns:
        批次违规时返回拒绝原因说明字符串；合法放行时返回 None。
    """
    tool_names = [
      call.get("tool")
      for call in calls
      if isinstance(call, dict)
    ]

    if "add_atomic_fact" in tools:
      add_fact_count = sum(name == "add_atomic_fact" for name in tool_names)
      if add_fact_count > _MAX_ATOMIC_FACTS_PER_ACTION:
        return (
          f"本轮 Action 被拒绝：一次最多调用 {_MAX_ATOMIC_FACTS_PER_ACTION} 次 "
          f"add_atomic_fact，当前包含 {add_fact_count} 次。"
          "请按原文标签和段落顺序只保留接下来的 1–4 条；"
          "等待 Observation 返回后，下一轮从尚未覆盖的位置继续。"
          "不要重复已经出现在「目前已经提取的原子信息」中的事实。"
        )

    if "upsert_entity_timepoint" in tools and len(tool_names) > _MAX_FACTS2DATA_CALLS_PER_ACTION:
      return (
        f"本轮 Action 被拒绝：阶段 2 每轮最多调用 "
        f"{_MAX_FACTS2DATA_CALLS_PER_ACTION} 次工具，当前包含 {len(tool_names)} 次。"
        "请只处理最靠前的 1 条关系事实，或最多 2 条单实体事实；"
        "复杂事实先写端点，下一轮再补关系或额外证据。"
        "不要在一轮中规划或写入整篇词条。"
      )

    if "create_entity" in tools and "create_entity" in tool_names:
      blocked = [
        name for name in tool_names
        if name in _ENTITY_DEPENDENT_TOOLS
      ]
      if blocked:
        blocked_text = "、".join(blocked)
        return (
          "本轮 Action 被拒绝：同一轮中调用 create_entity 后，不能继续调用 "
          f"{blocked_text}。create_entity 返回的真实实体 ID 必须先出现在 Observation 中，"
          "下一轮再基于该 ID 创建时间点、更新属性、建立关系或追加引用。"
          "严禁使用 entity_id=1、timepoint_id=1 这类猜测 ID。"
        )

    loaded_timepoint_ids = self._loaded_timepoint_ids()
    loaded_relationship_ids = self._loaded_relationship_ids()
    for call in calls:
      if not isinstance(call, dict):
        continue
      tool_name = call.get("tool")
      params = call.get("parameters") or {}
      if not isinstance(params, dict):
        continue

      if tool_name in ("create_fact", "create_alias"):
        if str(params.get("entity_id")) not in self._loaded_entity_ids():
          return f"本轮 Action 被拒绝：{tool_name} 必须使用本轮开始前已加载的实体 ID。"
        timepoint_id = params.get("timepoint_id")
        if timepoint_id is not None and str(timepoint_id) not in loaded_timepoint_ids:
          return f"本轮 Action 被拒绝：{tool_name} 不可引用刚创建或猜测的时间点 ID。"
      elif tool_name == "create_timepoint":
        succ_timepoint_id = params.get("succ_timepoint_id")
        if succ_timepoint_id is not None and str(succ_timepoint_id) not in loaded_timepoint_ids:
          return (
            "本轮 Action 被拒绝：create_timepoint 的 succ_timepoint_id="
            f"{succ_timepoint_id} 在本轮开始时不属于已加载时间点。"
            "插入位置必须基于已加载的旧时间点；不要引用同一 Action 中刚创建或猜测的时间点 ID。"
          )
      elif tool_name == "update_timepoint_attr":
        timepoint_id = params.get("timepoint_id")
        if str(timepoint_id) not in loaded_timepoint_ids:
          return (
            "本轮 Action 被拒绝：update_timepoint_attr 的 timepoint_id="
            f"{timepoint_id} 在本轮开始时不属于已加载时间点。"
            "刚由 create_timepoint 创建的时间点必须等下一轮 Observation 返回后再更新属性。"
          )
      elif tool_name == "create_timepoints_relationship":
        for key in ("timepoint_id_1", "timepoint_id_2"):
          timepoint_id = params.get(key)
          if str(timepoint_id) not in loaded_timepoint_ids:
            return (
              "本轮 Action 被拒绝：create_timepoints_relationship 的 "
              f"{key}={timepoint_id} 在本轮开始时不属于已加载时间点。"
              "关系两端必须都是本轮开始前已加载的旧时间点；不要引用刚创建或猜测的时间点 ID。"
            )
      elif tool_name == "append_citation":
        target_table = params.get("target_table")
        target_id = params.get("target_id")
        if target_table == "Timepoints" and str(target_id) not in loaded_timepoint_ids:
          return (
            "本轮 Action 被拒绝：append_citation 的 Timepoints target_id="
            f"{target_id} 在本轮开始时不属于已加载时间点。"
            "刚由 create_timepoint 创建的时间点必须等下一轮 Observation 返回后再追加引用。"
          )
        if target_table == "Relationships" and str(target_id) not in loaded_relationship_ids:
          return (
            "本轮 Action 被拒绝：append_citation 的 Relationships target_id="
            f"{target_id} 在本轮开始时不属于已加载关系。"
            "刚创建或猜测的关系 ID 必须等下一轮 Observation 返回后再追加引用。"
          )

    return None

  def _loaded_entity_ids(self) -> set[str]:
    """收集当前阶段已加载进 `loaded_data_items` 的全部真实实体 ID 字符串集合。

    Returns:
        已加载实体的字符串 ID 集合。
    """
    ids: set[str] = set()
    for key, item in self.loaded_data_items.items.items():
      ids.add(str(key))
      try:
        entity_id = item.get("entity", {}).get("id")
      except AttributeError:
        entity_id = None
      if entity_id is not None:
        ids.add(str(entity_id))
    return ids

  def _loaded_timepoint_ids(self) -> set[str]:
    """收集当前已加载实体下属的全部时间点 ID 字符串集合。

    Returns:
        已加载时间点的字符串 ID 集合。
    """
    ids: set[str] = set()
    for item in self.loaded_data_items.items.values():
      try:
        timepoints = item.get("timepoints", [])
      except AttributeError:
        continue
      for timepoint in timepoints:
        try:
          timepoint_id = timepoint.get("id")
        except AttributeError:
          continue
        if timepoint_id is not None:
          ids.add(str(timepoint_id))
    return ids

  def _loaded_relationship_ids(self) -> set[str]:
    """收集当前已加载实体时间点上挂载的全部关系 ID 字符串集合。

    Returns:
        已加载关系的字符串 ID 集合。
    """
    ids: set[str] = set()
    for item in self.loaded_data_items.items.values():
      try:
        timepoints = item.get("timepoints", [])
      except AttributeError:
        continue
      for timepoint in timepoints:
        try:
          relationships = timepoint.get("relationships", [])
        except AttributeError:
          continue
        for relationship in relationships:
          try:
            relationship_id = relationship.get("id")
          except AttributeError:
            continue
          if relationship_id is not None:
            ids.add(str(relationship_id))
    return ids

  def _require_loaded_entity(self, entity_id: Any, usage: str) -> Optional[Dict[str, str]]:
    """校验目标实体 ID 是否已在当前会话上下文中显式加载，阻止模型裸填未查询 ID 或猜测 ID 写库。

    Args:
        entity_id: 待校验的目标实体 ID。
        usage: 调用工具名称或用途说明（用于拼装错误提示）。

    Returns:
        未加载时返回含 `error` 键的拒绝字典；已加载时返回 None。
    """
    if str(entity_id) not in self._loaded_entity_ids():
      return {
        "error": (
          f"{usage} 被拒绝：实体 id={entity_id} 不在当前已加载数据项中。"
          "请先用 get_entity 查询该实体，或先 create_entity 并等待 Observation 返回真实 ID；"
          "不要直接使用实体索引里的裸 ID 或猜测 ID 写库。"
        )
      }
    return None

  def _require_loaded_timepoint(self, timepoint_id: Any, usage: str) -> tuple[Optional[Dict[str, str]], Optional[Dict[str, Any]]]:
    """校验目标时间点存在且其所属实体已在当前上下文中加载。

    Args:
        timepoint_id: 待校验的时间点 ID。
        usage: 调用工具名称或用途说明。

    Returns:
        二元组 `(error_dict, timepoint_dict)`；校验通过时 `error_dict` 为 None。
    """
    timepoint = self.db.get_timepoint_by_id(timepoint_id)
    if timepoint is None:
      return {"error": f"{usage} 被拒绝：未找到时间点 id={timepoint_id}"}, None
    error = self._require_loaded_entity(timepoint["entity_id"], f"{usage} 使用时间点 id={timepoint_id}")
    if error is not None:
      return error, None
    return None, timepoint

  def _require_loaded_relationship(self, relationship_id: Any, usage: str) -> tuple[Optional[Dict[str, str]], Optional[Dict[str, Any]]]:
    """校验目标关系存在且其主客体两端时间点所属实体均已在当前上下文中加载。

    Args:
        relationship_id: 待校验的关系 ID。
        usage: 调用工具名称或用途说明。

    Returns:
        二元组 `(error_dict, relationship_dict)`；校验通过时 `error_dict` 为 None。
    """
    relationship = self.db.get_relationship_by_id(relationship_id)
    if relationship is None:
      return {"error": f"{usage} 被拒绝：未找到关系 id={relationship_id}"}, None
    for role, tp_id in (("主体", relationship["subject_id"]), ("客体", relationship["object_id"])):
      error, _ = self._require_loaded_timepoint(tp_id, f"{usage} 使用关系 id={relationship_id} 的{role}时间点")
      if error is not None:
        return error, None
    return None, relationship

  def parse_cot(self, cot_str: str, tools: Dict[str, Callable]):
    """解析模型单轮输出的 JSON 思维链，执行工具调用批次、检测重复死循环并推进思维链状态。

    Args:
        cot_str: 模型返回的原始文本（支持包裹在 ```json 代码块中）。
        tools: 当前阶段允许调用的工具映射字典。

    Returns:
        模型显式输出 `'Tasks All Finished'` 结束当前阶段时返回 True，否则返回 False。
    """
    try:
      cot = load_json_string(cot_str)
    except Exception as e:
      print(f"解析思维链 JSON 失败，可能由于格式错误或超出输出长度限制: {e}")
      self.cot.add_item({
        "role": "system",
        "type": "Error",
        "content": f"解析思维链 JSON 失败，可能由于格式错误或超出输出长度限制: {e}\n上轮输出内容为 {cot_str}"
      })
      return False

    if "thought" in cot:
      self.cot.add_item({
        "role": "assistant",
        "type": "thought",
        "content": cot["thought"]
      })
    if "action" in cot:
      if cot["action"] == "Tasks All Finished":
        if "add_atomic_fact" in tools and not self.atomic_facts.facts:
          self.cot.add_item({
            "role": "system",
            "type": "Error",
            "content": (
              "阶段 1 不能在没有任何原子事实时直接完成。"
              "如果 Thought 中已经识别出需要提取的内容，必须在 Action 中调用 add_atomic_fact；"
              "系统不会在后续步骤自动替你添加事实。请重新阅读当前词条并立即提取原子事实。"
            )
          })
          return False
        if "create_entity" in tools and self.atomic_facts.facts and not self.loaded_data_items.items:
          self.cot.add_item({
            "role": "system",
            "type": "Error",
            "content": (
              "阶段 2 不能在没有任何已查询或已更新数据项时直接完成。"
              "上一轮如果出现 JSON 解析失败或工具参数错误，说明工具没有成功执行；"
              "不要声称“已写入数据库”。请重新输出合法 JSON，并调用 get_entity/create_entity/"
              "create_timepoint/update_timepoint_attr/create_timepoints_relationship 等工具处理原子事实。"
            )
          })
          return False
        self.cot.add_item({
          "role": "assistant",
          "type": "action",
          "content": cot["action"]
        })
        return True
      elif isinstance(cot["action"], list):
        batch_error = self.validate_action_batch(cot["action"], tools)
        if batch_error is not None:
          self.cot.add_item({
            "role": "assistant",
            "type": "action",
            "content": json.dumps(cot["action"], ensure_ascii=False, indent=2)
          })
          self.cot.add_item({
            "role": "system",
            "type": "Error",
            "content": batch_error
          })
          return False
        tool_results = []
        tool_outputs = []
        for call in cot["action"]:
          results, outputs = self.call_tool(call, tools)
          if results:
            tool_results.append(results)
          if outputs:
            tool_outputs.append(outputs)
        self.cot.add_item({
          "role": "assistant",
          "type": "action",
          "content": json.dumps(cot["action"], ensure_ascii=False, indent=2)
        })
        observation_parts = []
        if tool_results:
          observation_parts.append('\n'.join(tool_results))
        if tool_outputs:
          observation_parts.append('\n'.join(tool_outputs))
        observation = '\n'.join(part for part in observation_parts if part)
        if observation != "":
          self.cot.add_item({
            "role": "system",
            "type": "observation",
            "content": observation
          })
      else:
        print(f"解析 Action 失败，调用工具方式可能不正确: {cot['action']}")
        self.cot.add_item({
          "role": "system",
          "type": "Error",
          "content": f"解析 Action 失败，调用工具方式可能不正确: {cot['action']}"
        })
    return False

  """
  以下是内置工具封装，便于 CoT 中的 Action 部分调用
  工具会产生三部分影响：
    * 工具调用结果，用于更新 Action
    * 工具对于 State 的影响，直接修改 State 内容（不在返回值中额外出现）
    * 工具调用输出，用于更新 Observation（可选）
  输出包含两个部分
    * tool_call_result
    * tool_call_output
  """
