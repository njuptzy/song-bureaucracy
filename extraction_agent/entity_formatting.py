"""JSON 容错解析、词典格式化与实体详情文本序列化模块。"""

"""两阶段抽取代理的辅助工具集，涵盖 LLM JSON 容错解析、辞典与实体详情文本格式化以及实体／时间点／关系的原子与复合写入封装。"""

from typing import Optional, Dict, Any, List
from database import Database
import json
import re

def _escape_inner_quotes(json_str: str) -> str:
  r"""前瞻扫描并修复大模型输出 JSON 字符串值内部未转义的英文双引号。

  Args:
      json_str: 待修复的原始 JSON 字符串。

  Returns:
      将字符串内部非结构双引号转义为 `\"` 后的 JSON 字符串。
  """
  out = []
  in_string = False
  stack = []  # 括号上下文栈：'{' 或 '['
  i = 0
  n = len(json_str)
  while i < n:
    ch = json_str[i]
    if not in_string:
      if ch == '"':
        in_string = True
      elif ch in '{[':
        stack.append(ch)
      elif ch in '}]' and stack:
        stack.pop()
      out.append(ch)
    elif ch == '\\':
      out.append(ch)
      if i + 1 < n:
        out.append(json_str[i + 1])
        i += 1
    elif ch == '"':
      j = i + 1
      while j < n and json_str[j] in ' \t\r\n':
        j += 1
      if j >= n or json_str[j] in ':}]':
        in_string = False
        out.append(ch)
      elif json_str[j] == ',':
        # `",` 既可能是真正的字符串结束，也可能是值内部的伪代码，如
        # create_entity("都督", "官职")（first20 批跑中 8 轮因此解析失败）。
        # 数组上下文中元素间逗号是常态，按结束处理；对象上下文中向前看
        # 逗号后的 token：必须是后跟冒号的 "key"（或可作键的字面量开头）
        # 才视为真正的字符串结束。
        is_close = True
        if not stack or stack[-1] == '{':
          k = j + 1
          while k < n and json_str[k] in ' \t\r\n':
            k += 1
          if k < n and json_str[k] == '"':
            m = k + 1
            while m < n and json_str[m] != '"':
              if json_str[m] == '\\':
                m += 1
              m += 1
            m += 1
            while m < n and json_str[m] in ' \t\r\n':
              m += 1
            if m < n and json_str[m] != ':':
              is_close = False
          else:
            # 对象中逗号后只能是 "key"；其他字符说明这是值内的伪代码逗号
            is_close = False
        if is_close:
          in_string = False
          out.append(ch)
        else:
          out.append('\\"')
      else:
        out.append('\\"')
    else:
      out.append(ch)
    i += 1
  return ''.join(out)


def load_json_string(input: str):
  """从模型输出（支持提取 ```json 围栏块）解析 JSON 对象，首次失败时自动尝试修复内部未转义双引号后再解析。

  Args:
      input: 模型输出的原始字符串。

  Returns:
      反序列化得到的 Python 对象（通常为思维链字典）。
  """
  pattern = r'```json\s*\n(.*?)\n\s*```'
  matches = re.findall(pattern, input, re.DOTALL)
  json_str = ""
  if len(matches) >= 1:
    json_str = matches[0]
  else:
    json_str = input

  try:
    return json.loads(json_str)
  except json.JSONDecodeError:
    # v0612 批跑中约 31 轮因字符串值内的未转义引号解析失败，先修复再试一次
    return json.loads(_escape_inner_quotes(json_str))

def search_dictionary(db: Database, title: str, page: str) -> Dict[str, Any]:
  """
  查询《辞典》原始文献
  
  Args:
    db: Database 实例
    title: 词条名称
    page: 页码
    
  Returns:
    词条对象结构，如果出错则返回 {"error": "..."}
  """
  return db.search_dictionary(title, page)

def dict_entry_to_str(entry: Dict[str, Any]) -> str:
  """
  将《辞典》词条对象转为结构化文本
  
  Args:
    entry: 词条对象
    
  Returns:
    格式化后的文本字符串
  """
  fields_texts = []
  for key, value in entry.get("fields", {}).items():
    fields_texts.append(f"{key}: {value}")
  
  return f"""# {entry["title"]}
文本来源：{entry["catalog"]} {entry["page"]}页
基本介绍：{entry["text"]}
{"\n".join(fields_texts)}
"""

def get_entity(db: Database, entity_id: int) -> Dict[str, Any]:
  """
  查询数据项：获取一个词条下的全部信息
  
  从数据库中获取：
  - Entities 表中对应的条目信息
  - Timepoints 中以对应 id 为关联的所有时间点数据项
  - Relationships 中以上述时间点为关联的所有关系数据项
  - Citations 中以上述时间点和关系为关联的所有引用依赖数据项
  
  按照时间点组织信息，即当前词条在每个时间点发生了什么变化，依赖引用信息是什么。
  
  Args:
    db: Database 实例
    entity_id: 词条 id
    
  Returns:
    格式化的词条信息，如果出错则返回 {"error": "..."}
  """
  try:
    # 获取词条基本信息
    entity = db.get_entity_by_id(entity_id)
    if entity is None:
      return {"error": f"未找到词条 id={entity_id}"}
    
    # 获取所有时间点
    timepoints = db.get_timepoints_by_entity_id(entity_id)
    
    # 构建结果结构
    result = {
      "entity": entity,
      "timepoints": [],
      "facts": db.get_facts_by_entity_id(entity_id),
      "aliases": db.get_aliases_by_entity_id(entity_id)
    }
    
    # 为每个时间点收集相关信息
    for tp in timepoints:
      timepoint_id = tp["id"]
      
      # 获取该时间点的关系
      relationships = db.get_relationships_by_timepoint_id(timepoint_id)
      
      # 获取该时间点的引用
      citations = db.get_citations_by_target("Timepoints", timepoint_id)
      
      # 构建时间点信息（包含继承的属性）
      tp_info = {
        "id": timepoint_id,
        "time": tp["time"],
        "event": tp["event"],
        "attributes": {},
        "relationships": [],
        "citations": []
      }
      
      # 收集属性（只记录非空的属性，表示在该时间点发生了变化）
      if tp["attr_category"] is not None:
        tp_info["attributes"]["attr_category"] = tp["attr_category"]
      if tp["attr_officer_type"] is not None:
        tp_info["attributes"]["attr_officer_type"] = tp["attr_officer_type"]
      if tp["attr_grade"] is not None:
        tp_info["attributes"]["attr_grade"] = tp["attr_grade"]
      
      for key in ("attr_nature", "attr_system", "event_type", "lifecycle_effect", "quotation"):
        if tp.get(key) is not None: tp_info["attributes"][key] = tp[key]
      # 收集关系信息
      for rel in relationships:
        rel_id = rel["id"]
        # 获取关系的引用
        rel_citations = db.get_citations_by_target("Relationships", rel_id)
        
        # 获取相关实体的信息
        other_timepoint_id = rel["object_id"] if rel["subject_id"] == timepoint_id else rel["subject_id"]
        other_tp = db.get_timepoint_by_id(other_timepoint_id)
        other_entity = None
        if other_tp:
          other_entity = db.get_entity_by_id(other_tp["entity_id"])
        
        rel_info = {
          "id": rel_id,
          "subject_id": rel["subject_id"],
          "object_id": rel["object_id"],
          "relation_type": rel["relation_type"],
          "staff_quota": rel["staff_quota"],
          "staff_type": rel["staff_type"],
          "staff_role": rel.get("staff_role"), "quota_text": rel.get("quota_text"),
          "relation_subtype": rel.get("relation_subtype"), "quotation": rel.get("quotation"),
          "citations": rel_citations,
          "other_entity_id": other_entity["id"] if other_entity else None,
          "other_entity_title": other_entity["title"] if other_entity else None
        }
        tp_info["relationships"].append(rel_info)
      
      # 收集引用信息
      tp_info["citations"] = citations
      
      result["timepoints"].append(tp_info)
    
    return result
  except Exception as e:
    return {"error": str(e)}


def format_citations(citations: List[Dict[str, Any]], indent: str = "  ") -> List[str]:
  """
  格式化引用信息列表为文本行

  Args:
    citations: 引用信息列表
    indent: 缩进字符串，默认为 "  "

  Returns:
    格式化后的文本行列表
  """
  lines = []
  for citation in citations:
    citation_text = citation.get("citation", "")
    quotation_text = citation.get("quotation", "")
    note_text = citation.get("note", "")
    conflict_mark = " [冲突]" if citation.get("conflict_flag") else ""

    # 构建引用信息字符串
    citation_info_parts = []
    if quotation_text:
      citation_info_parts.append(f"原文：{quotation_text}")
    if citation_text:
      citation_info_parts.append(f"({citation_text})。")
    if note_text:
      citation_info_parts.append(f"备注：{note_text}")

    citation_info = " ".join(citation_info_parts)
    lines.append(f"{indent}* {citation_info}{conflict_mark}")

  return lines


_CITATION_LABEL_RE = re.compile(
  r'(\d+)\s*页[^“”"]*[“"]?([^“”"]+?)[”"]?\s*词条\s*[“"]?([^“”"]+?)[”"]?\s*标签'
)


def _extract_citation_label(citation_text: str) -> str:
  """从长 `citation` 字符串中提取 `'页码·词条·分栏'` 形式的紧凑短标签供精简提示词渲染使用。

  Args:
      citation_text: 原始引文出处文本。

  Returns:
      提取出的短标签或去前缀截断后的前 30 字字符串。
  """
  if not citation_text:
    return ""
  m = _CITATION_LABEL_RE.search(citation_text)
  if m:
    return f"{m.group(1)}页·{m.group(2)}·{m.group(3)}"
  # fallback：去掉常见前缀后取前 30 字
  trimmed = citation_text
  for prefix in ("《宋代官制辞典》", "《辞典》"):
    if trimmed.startswith(prefix):
      trimmed = trimmed[len(prefix):]
      break
  return trimmed[:30].strip() or citation_text[:30]


def format_citations_compact(citations: List[Dict[str, Any]], indent: str = "  ") -> List[str]:
  """将一组引文记录折叠渲染为单行紧凑摘要（省略冗长 `quotation` 原文并保留 `[含冲突]` 警示标记）。

  Args:
      citations: 引文记录字典列表。
      indent: 行首缩进字符串（默认两个空格）。

  Returns:
      包含单行汇总文本的字符串列表（无引文时返回空列表）。
  """
  if not citations:
    return []
  labels = []
  has_conflict = False
  for c in citations:
    if c.get("conflict_flag"):
      has_conflict = True
    labels.append(_extract_citation_label(c.get("citation", "")))
  conflict_mark = " [含冲突]" if has_conflict else ""
  return [f"{indent}* 引用 ({len(citations)}): {'; '.join(labels)}{conflict_mark}"]


def entity_to_str(entity_data: Dict[str, Any], detail_level: str = "full") -> str:
  """
  将 get_entity 返回的数据格式化为文本字符串
  
  按照时间点组织信息，对于每个时间点，仅包含在这个时间点改变的属性，不考虑前后的继承问题。
  
  Args:
    entity_data: get_entity 返回的数据结构
    
  Returns:
    格式化后的文本字符串

    # 名称 (索引编号)
    类型
    ## 时间点1文本 (索引编号)
    时间点事件
    条目具体类别名称 attr_category
    官制类别 attr_officer_type
    品级信息
    引用
      * 引用文本 (引用信息)
    ### 上下级关系
    上级机构：
      * 机构1名称 (索引编号)
    下级机构：
      * 机构2名称 (索引编号)
    引用
      * 引用文本 (引用信息)
    ### 编制隶属关系
    编制信息：
      * 官职名称 (索引编号) 官职类别 官职人数
    引用
      * 引用文本 (引用信息)
    隶属机构：
      * 机构名称 (索引编号)
    ### 前后演变关系
    源自：
      * 条目名称 (索引编号)
    演化成为：
      * 条目名称 (索引编号)
    引用
      * 引用文本 (引用信息)
    ### 统称与实例关系
    统称模板：
      * 条目名称 (索引编号)
    统称实例：
      * 条目名称 (索引编号)
    引用
      * 引用文本 (引用信息)
  """
  if "error" in entity_data:
    return f"错误：{entity_data['error']}"

  entity = entity_data["entity"]
  timepoints = entity_data["timepoints"]
  entity_type = entity.get('type', '未设置')

  # compact 模式用短标签格式，full 模式保留完整 quotation
  _render_citations = format_citations_compact if detail_level == "compact" else format_citations
  
  # 构建词条基本信息
  lines = [
    f"# {entity['title']} (索引：{entity['id']})",
    f"类型：{entity_type}"
  ]
  
  # 遍历每个时间点
  for tp in timepoints:
    lines.append(f"## 时间点：{tp.get('time', '')} (索引：{tp['id']})")
    lines.append(f"事件：{tp.get('event', '')}")
    
    # 只显示在该时间点改变的属性
    attrs = tp.get("attributes", {})
    
    # 显示所有属性（不区分机构/官职）
    if "attr_category" in attrs and attrs["attr_category"] is not None:
      lines.append(attrs["attr_category"])
    if "attr_officer_type" in attrs and attrs["attr_officer_type"] is not None:
      lines.append(f"官制类别：{attrs['attr_officer_type']}")
    for key in ("attr_nature", "attr_system", "event_type", "lifecycle_effect"):
      if attrs.get(key) is not None: lines.append(f"{key}：{attrs[key]}")
    if "attr_grade" in attrs and attrs["attr_grade"] is not None:
      lines.append(f"品级信息：{attrs['attr_grade']}")
    
    # 时间点的引用
    citations = tp.get("citations", [])
    if citations:
      lines.append("引用")
      lines.extend(_render_citations(citations, indent="  "))
    
    # 按关系类型分组处理
    # 1. 上下级关系
    superiors = []
    subordinates = []
    hierarchy_citations = []
    
    # 2. 编制隶属关系
    staff_info = []  # 机构视角：编制信息
    affiliated = []  # 官职视角：隶属机构
    staff_relation_citations = []
    
    # 3. 前后演变关系
    evolution_prev = []
    evolution_succ = []
    evolution_citations = []
    
    # 4. 统称与实例关系
    template = []
    instance = []
    template_instance_citations = []
    
    # 收集所有关系
    for rel in tp.get("relationships", []):
      rel_type = rel.get("relation_type", "")
      other_entity_title = rel.get("other_entity_title")
      other_entity_id = rel.get("other_entity_id")
      rel_id = rel.get("id")
      rel_citations = rel.get("citations", [])
      
      if rel_type == "上下级机构":
        if rel.get("subject_id") == tp["id"]:
          # 当前时间点是主体，对方是客体（下级）
          if other_entity_title and other_entity_id:
            subordinates.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        else:
          # 当前时间点是客体，对方是主体（上级）
          if other_entity_title and other_entity_id:
            superiors.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        if rel_citations:
          hierarchy_citations.extend(rel_citations)
      
      elif rel_type == "编制隶属":
        if entity_type == "机构":
          # 机构视角：编制信息
          if other_entity_title and other_entity_id:
            staff_type = rel.get("staff_type", "")
            staff_quota = rel.get("staff_quota")
            quota_str = f"{staff_quota}" if staff_quota is not None else ""
            staff_info.append(f"  * {other_entity_title} (索引：{other_entity_id}) 官职类型：{staff_type} 人数：{quota_str}")
        else:
          # 官职视角：隶属机构
          if other_entity_title and other_entity_id:
            affiliated.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        if rel_citations:
          staff_relation_citations.extend(rel_citations)
      
      elif rel_type == "前后演变":
        if rel.get("subject_id") == tp["id"]:
          if other_entity_title and other_entity_id:
            evolution_succ.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        else:
          if other_entity_title and other_entity_id:
            evolution_prev.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        if rel_citations:
          evolution_citations.extend(rel_citations)
      
      elif rel_type == "统称与实例":
        if rel.get("subject_id") == tp["id"]:
          if other_entity_title and other_entity_id:
            instance.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        else:
          if other_entity_title and other_entity_id:
            template.append(f"  * {other_entity_title} (索引：{other_entity_id})")
        if rel_citations:
          template_instance_citations.extend(rel_citations)
    
    # 输出上下级关系
    if superiors or subordinates:
      lines.append("### 上下级关系")
      if superiors:
        lines.append("上级机构：")
        lines.extend(superiors)
      if subordinates:
        lines.append("下级机构：")
        lines.extend(subordinates)
      if hierarchy_citations:
        lines.append("引用")
        lines.extend(_render_citations(hierarchy_citations, indent="  "))
    
    # 输出编制隶属关系
    if staff_info or affiliated or staff_relation_citations:
      lines.append("### 编制隶属关系")
      if staff_info:
        lines.append("编制信息：")
        lines.extend(staff_info)
      if affiliated:
        lines.append("隶属机构：")
        lines.extend(affiliated)
      if staff_relation_citations:
        lines.append("引用")
        lines.extend(_render_citations(staff_relation_citations, indent="  "))
    
    # 输出前后演变关系
    if evolution_prev or evolution_succ or evolution_citations:
      lines.append("### 前后演变关系")
      if evolution_prev:
        lines.append("源自：")
        lines.extend(evolution_prev)
      if evolution_succ:
        lines.append("演化成为：")
        lines.extend(evolution_succ)
      if evolution_citations:
        lines.append("引用")
        lines.extend(_render_citations(evolution_citations, indent="  "))
    
    # 输出统称与实例关系
    if template or instance or template_instance_citations:
      lines.append("### 统称与实例关系")
      if template:
        lines.append("统称模板：")
        lines.extend(template)
      if instance:
        lines.append("统称实例：")
        lines.extend(instance)
      if template_instance_citations:
        lines.append("引用")
        lines.extend(_render_citations(template_instance_citations, indent="  "))
    
    lines.append("")
  
  for label, key in (("补充事实", "facts"), ("别称", "aliases")):
    if entity_data.get(key): lines.append(label + ": " + json.dumps(entity_data[key], ensure_ascii=False))
  return "\n".join(lines)
