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

def _env_truthy(name: str, default: Optional[bool] = None) -> Optional[bool]:
  """读取布尔型环境变量并解析为 `True`、`False` 或未显式设置时的默认值。

  Args:
      name: 环境变量名称。
      default: 环境变量未设置或为空字符串时返回的默认值（默认 None）。

  Returns:
      解析得到的布尔值或 `default`。
  """
  raw = os.getenv(name)
  if raw is None or raw == "":
    return default
  return raw.strip().lower() in ("1", "true", "yes", "on")


def _resolve_compact_flags() -> Dict[str, Any]:
  """解析提示词上下文压缩配置开关（含实体索引召回、已加载实体精简渲染、CoT 历史轮数折叠与辞典索引精简）。

  Returns:
      包含各压缩子开关布尔值与 `history_turns` 整数的配置字典。
  """
  master = _env_truthy("SONG_COMPACT_CONTEXT", default=None)

  def child_default(default: bool) -> bool:
    return default if master is None else master

  return {
    "entity_index": _env_truthy(
      "SONG_COMPACT_ENTITY_INDEX", default=child_default(False)
    ),
    "entity_details": _env_truthy(
      "SONG_COMPACT_ENTITY_DETAILS", default=child_default(True)
    ),
    "history": _env_truthy(
      "SONG_COMPACT_HISTORY", default=child_default(True)
    ),
    "history_turns": int(os.getenv("SONG_COMPACT_HISTORY_TURNS", "2") or "2"),
    "dict_index": _env_truthy(
      "SONG_COMPACT_DICT_INDEX", default=child_default(False)
    ),
  }


# 候选实体召回上限
_COMPACT_CANDIDATE_PER_SEED = 8
_COMPACT_CANDIDATE_TOTAL = 40
_MAX_ATOMIC_FACTS_PER_ACTION = 4
_MAX_FACTS2DATA_CALLS_PER_ACTION = 4
# 从 atomic_facts 文本里提取实体名的正则：
# 原子事实里实体行格式形如 "  河北兵马大元帅府, 河北兵马大元帅"（2 空格缩进）
_FACT_ENTITY_LINE_RE = re.compile(r"^  ([^\s].*?)$", re.MULTILINE)

@dataclass
class DictionaryContext:
  """阶段 1 与阶段 2 共享的已查询《宋代官制辞典》词条缓存及格式化文本容器。"""
  entries: Dict[str, Dict[str, Any]] = field(default_factory=dict)
  texts: Dict[str, str] = field(default_factory=dict)

  def new_queried(self, title: str, page: str, entry: Dict[str, Any]) -> None:
    """登记一条新查询到的辞典词条并缓存其渲染文本。

    Args:
        title: 辞典词条标题。
        page: 辞典词条所在页码字符串。
        entry: 数据库查询返回的结构化词条字典。
    """
    key = f"{title}-{page}"
    self.entries[key] = entry
    self.texts[key] = dict_entry_to_str(entry)

  def get_merged_text(self) -> str:
    """按查询顺序拼接当前已加载全部辞典词条的格式化文本。

    Returns:
        换行拼接的辞典词条原文字符串。
    """
    return "\n".join(self.texts.values())

@dataclass
class DataItemContext:
  """阶段 2 当前已加载到上下文中的数据库实体及其完整／精简渲染视图容器。"""
  items: Dict[str, Dict[str, Any]] = field(default_factory=dict)
  texts: Dict[str, str] = field(default_factory=dict)

  def update_item(self, item_id: str, item: Dict[str, Any]) -> None:
    """插入或刷新单个已加载实体的完整结构及默认全量渲染文本。

    Args:
        item_id: 实体主键 ID（字符串或整数）。
        item: 由 `get_entity` 等工具返回的完整实体状态字典。
    """
    self.items[item_id] = item
    self.texts[item_id] = entity_to_str(item)

  def get_merged_text(self) -> str:
    """拼接所有已加载实体的全量详情文本。

    Returns:
        换行拼接的实体全量状态文本。
    """
    return "\n".join(self.texts.values())

  def get_compact_text(self) -> str:
    """在不改动内存完整实体状态的前提下，按 `detail_level='compact'` 重新渲染所有已加载实体的精简视图。

    Returns:
        省略冗长引文正文后的精简实体状态拼接文本。
    """
    return "\n".join(
      entity_to_str(item, detail_level="compact") for item in self.items.values()
    )

@dataclass
class AtomicFactsContext:
  """阶段 1 提取并维护的编号原子事实集合容器。"""
  index: int = 0
  facts: Dict[str, str] = field(default_factory=dict)

  def new_fact(self, fact: str) -> str:
    """分配递增编号并新增一条原子事实。

    Args:
        fact: 原子事实描述文本。

    Returns:
        新分配的字符串形式 `fact_id`。
    """
    self.index += 1
    fact_id = str(self.index)
    self.facts[fact_id] = fact
    return fact_id

  def update_fact(self, fact_id: str, fact: str) -> None:
    """覆盖更新指定编号的原子事实内容。

    Args:
        fact_id: 目标原子事实编号。
        fact: 更新后的原子事实描述文本。
    """
    self.facts[fact_id] = fact

  def remove_fact(self, fact_id: str) -> None:
    """从当前集合中删除指定编号的原子事实。

    Args:
        fact_id: 待删除的原子事实编号。
    """
    del self.facts[fact_id]

  def get_merged_text(self) -> str:
    # 按 fact_id 数值顺序拼接，方便人工阅读和模型定位
    """按 `fact_id` 数值升序拼接全部当前原子事实文本。

    Returns:
        换行拼接的有序原子事实文本。
    """
    sorted_items = sorted(self.facts.items(), key=lambda kv: int(kv[0]))
    return "\n".join(v for _, v in sorted_items)

class CoTItem(TypedDict):
  """单条思维链（Thought / Action / Observation / Error）记录项的类型字典定义。"""
  role: str
  type: str
  content: str

@dataclass
class CoTContext:
  """当前阶段多轮 Thought/Action/Observation 思维链轨迹容器（支持全量导出与历史轮次摘要折叠）。"""
  chain: List[CoTItem] = field(default_factory=list)

  def add_item(self, item: CoTItem) -> None:
    """向思维链末尾追加一条记录项。

    Args:
        item: 含 `role`、`type`、`content` 的思维链记录项。
    """
    self.chain.append(item)

  def get_merged_text(self) -> str:
    """导出带序号标题的完整未折叠思维链历史文本。

    Returns:
        格式化后的全量思维链历史字符串。
    """
    contexts = []
    for idx, item in enumerate(self.chain):
      contexts.append(f"#{idx+1:>5d}: {item["role"]}'s {item["type"]}\n{item["content"]}\n")
    return "\n".join(contexts)

  def get_compact_text(self, recent_turns: int = 2) -> str:
    """将较早轮次折叠为“首句思考+工具关键参数”摘要、仅保留最近若干轮完整原文以控制提示词长度。

    Args:
        recent_turns: 保留完整原文的最近轮次数（默认 2）。

    Returns:
        混合了早期轮次摘要与近期完整记录的思维链文本。
    """
    if recent_turns < 0:
      recent_turns = 0
    # 把 chain 切成 turn 块：每个 turn 以 thought 起、到下一个 thought 之前结束
    turns: List[List[CoTItem]] = []
    cur: List[CoTItem] = []
    for item in self.chain:
      if item["type"] == "thought" and cur:
        turns.append(cur)
        cur = [item]
      else:
        cur.append(item)
    if cur:
      turns.append(cur)

    if not turns:
      return ""

    head = turns[:-recent_turns] if recent_turns > 0 else turns
    tail = turns[-recent_turns:] if recent_turns > 0 else []
    if recent_turns == 0:
      head = turns
      tail = []

    pieces: List[str] = []
    for idx, turn in enumerate(head):
      pieces.append(self._summarize_turn(idx + 1, turn))

    # 最近 recent_turns 轮：原文输出，沿用 get_merged_text 风格但只针对 tail
    base_idx = len(head)
    for offset, turn in enumerate(tail):
      for sub_offset, item in enumerate(turn):
        absolute = base_idx + offset + 1
        # 子项编号沿用全局位置参考，保持人类可读
        pieces.append(
          f"#{absolute:>5d}.{sub_offset}: {item['role']}'s {item['type']}\n{item['content']}\n"
        )

    return "\n".join(pieces)

  @staticmethod
  def _summarize_turn(turn_no: int, turn: List[CoTItem]) -> str:
    """将单个历史轮次（`thought -> action -> observation`）压缩为 1–2 行摘要并舍弃已入库的引文长文本。

    Args:
        turn_no: 从 1 开始的轮次编号。
        turn: 该轮包含的 `CoTItem` 列表。

    Returns:
        单轮紧凑摘要字符串。
    """
    thought_summary = ""
    action_summary = ""
    for item in turn:
      content = item.get("content", "")
      if item["type"] == "thought" and not thought_summary:
        # 取首句 / 前 40 字
        first_seg = re.split(r"[。！？\n]", content, maxsplit=1)[0]
        thought_summary = first_seg.strip()[:40]
      elif item["type"] == "action":
        # 从工具调用文本里抽出 'tool(关键参数)' 简要形式
        action_summary = _summarize_action_text(content)
    head_line = f"#{turn_no} thought: {thought_summary}" if thought_summary else f"#{turn_no}"
    if action_summary:
      return f"{head_line} → {action_summary}"
    return head_line


# 阶段 2 中需要保留的关键参数 key（其余如 citation/quotation/note 在摘要中省略）
_ACTION_KEEP_PARAMS = (
  "entity_id", "timepoint_id", "timepoint_id_1", "timepoint_id_2",
  "target_table", "target_id", "succ_timepoint_id",
  "title", "type", "relation_type", "staff_quota", "staff_type",
  "attr_key", "fact_id", "subject_title", "subject_type", "subject_time",
  "object_title", "object_type", "object_time", "subject_event", "object_event",
  "fact_type", "alias", "alias_kind", "context_org", "raw_time",
)

_ENTITY_DEPENDENT_TOOLS = {
  "get_entity",
  "create_timepoint",
  "update_timepoint_attr",
  "create_timepoints_relationship",
  "append_citation",
  "create_fact",
  "create_alias",
}

def _summarize_action_text(content: str) -> str:
  """从 `call_tool` 生成的动作记录文本中提取 `tool(关键参数)` 简写形式。

  Args:
      content: Action 记录原始字符串。

  Returns:
      提取并截断长参数后的工具调用简写字符串。
  """
  if content == "Tasks All Finished":
    return "Tasks All Finished"
  out_calls: List[str] = []
  for line in content.splitlines():
    line = line.strip()
    if not line.startswith("调用工具："):
      continue
    # "调用工具：xxx(k1=v1, k2=v2, ...)"
    after = line[len("调用工具："):]
    m = re.match(r"([^\(]+)\((.*)\)\s*$", after)
    if not m:
      out_calls.append(after[:40])
      continue
    name = m.group(1).strip()
    params_blob = m.group(2)
    # 粗解析：按 ", " 切，每个再按 = 切。citation/quotation 等长字符串很容易包含 ", "，
    # 但只关心 keep_params 的简单值，遇到截断也无所谓。
    kept = []
    for p in params_blob.split(", "):
      if "=" not in p:
        continue
      k, v = p.split("=", 1)
      k = k.strip()
      if k in _ACTION_KEEP_PARAMS:
        kept.append(f"{k}={v.strip()[:30]}")
    out_calls.append(f"{name}({', '.join(kept)})")
  return "; ".join(out_calls) if out_calls else content[:60]
