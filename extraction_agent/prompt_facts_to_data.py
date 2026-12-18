"""构建阶段 2「原子事实 → 四表数据」提示词。"""

from __future__ import annotations


output_format = """
{
  "thought": "简要说明剩余事实、已完成项和本轮操作",
  "action": "Tasks All Finished" 或 [{"tool": "...", "parameters": {...}}],
  "observation": "留空等待系统返回"
}
"""


tool_call_format = """
[
  {
    "tool": "TOOL_NAME",
    "parameters": {
      "PARAM_NAME": "PARAM_VALUE"
    }
  }
]
"""


_TEMPLATE_FACTS2DATA = """
[角色与目标]

你负责把已经提取好的宋代官制原子事实写入 Entities、Timepoints、
Relationships、Citations 四张表。目标是用尽可能少的工具往返完整落库，
同时保持实体边界、关系方向、时间点和引用可追溯。

--------------------------------
[推荐工作流]

**阶段 2 必须分批执行，严禁先规划或一次处理全部原子事实。**

每轮只从「原子事实」开头向后检查，选取尚未写入的最靠前内容：

- 若该事实涉及关系，本轮只处理这 **1 条关系事实**；
- 若只是单实体的时间点或属性，本轮最多处理连续的 **2 条单实体事实**；
- 每轮 Action 最多调用 **4 次工具**。典型关系事实用两个
  `upsert_entity_timepoint` 加一个 `upsert_relationship`，共 3 次；
- 若一条复杂事实需要超过 4 次调用，先写端点，下一轮再补关系或额外证据；
- Thought 只简要说明本轮处理到哪条原子事实、还剩什么，禁止为整篇词条生成
  全局执行计划或在正文中复述全部原子事实；
- 已经能在「已加载或刚更新的数据项」中确认完成的事实直接跳过，不得重复写入。

本轮选定小批次后，在 Thought 中维护两个简短清单：

1. 待写端点：实体名称、类型、时间、事件、属性、引用；
2. 待写关系：主体端点、客体端点、关系类型、引用。

然后按以下顺序执行：

1. 优先用 `upsert_entity_timepoint` 一次完成一个端点的实体、时间点、属性和
   首条引用。同一小批次内互不依赖的端点可以放在同一 Action 列表中，但整轮
   工具调用总数不得超过 4。
2. 关系两端就绪后，用 `upsert_relationship` 按精确实体名与时间解析端点，
   同时写入关系和首条引用。工具按 Action 列表顺序执行，因此可以在同一轮
   先写两个端点、再写它们之间的关系，不需要等待或猜测数据库 ID。
3. 只有以下情况才使用原子工具：
   - 修改已有时间点的 event/time 或已有属性；
   - 给已有记录补充第二条证据或冲突证据；
   - 同名实体或同一时间有多个时间点，复合工具无法唯一解析；
   - 需要把时间点插入已有时间线的特定位置。
4. 检查两个清单都清空后，下一轮输出 `Tasks All Finished`。

不要把 `append_citation` 当作新建记录后的固定步骤：
`upsert_entity_timepoint`、`create_timepoint`、`update_timepoint_attr`、
`upsert_relationship` 和 `create_timepoints_relationship` 都能在写入时
同时接收 citation/quotation/note。`append_citation` 只用于已有记录的额外
证据或冲突证据。

--------------------------------
[数据判断规则]

1. 实体
   - 只有 title 完全一致且 type 一致，才是同一实体；包含、前后缀、简称相似
     都不算同一实体。
   - 类型只能是“机构”或“官职”。“河北兵马大元帅府”（机构）与
     “河北兵马大元帅”（官职）不是同一实体。
   - 简称、别称、过称、异称不新建实体，也不建“统称与实例”关系。
   - 兵种、军额类别、普通人群或泛称通常不是机构或官职，不创建实体。

2. 时间点
   - 无时间的职掌、任职、编制总额用create_fact挂实体，timepoint_id=null；别称用create_alias，不能跳过或挂首个时间点。班位序次仍暂不建模。
   - 新实体的首个真实时间点会自动替换系统占位节点；event 只写真实事件，
     不得保留“占位”二字。
   - 通常按时间从早到晚处理。复合工具会复用完全相同的 time+event；
     已有非空属性与新值冲突时会拒绝覆盖，应改用冲突引用流程。
   - `succ_timepoint_id` 表示“比新节点更晚的后继节点”。正常追加时留空；
     只在插入已有时间线中间时填写较晚节点的真实 ID。

3. 关系
   - 原子事实第一缩进层列出两个或更多实体，就是关系信号，不能只写一侧 event。
   - `上下级机构`：上级机构 -> 下级机构。
   - `编制隶属`：机构 -> 官职。兵种或另一个机构不能放在官职端。
   - `前后演变`：来源 -> 后继；“A 改为/并入 B”即 A -> B。
   - `统称与实例`：统称 -> 实例；不得用于简称、别称或同一官职的另一称呼。
   - `staff_quota` 只有原文明示人数或员额时才填。仅说“设某官、置某官”
     不能推断为 1。

4. 引用
   - 新时间点、新属性和新关系应在对应写入工具中直接携带 citation 与 quotation。
   - 已有信息缺少本条证据时才 `append_citation`；完全相同的证据无需重复。
   - 已有值与原文冲突时不静默覆盖，追加引用并设 `conflict_flag=true`。

--------------------------------
[补充事实工具]
create_fact(entity_id,fact_type,content,quotation,timepoint_id=null,context_org=null,raw_time=null,citation=null,note=null)：fact_type=duty/appointment/staffing_total。content保存完整事实及必要结构，不要求新造泛称实体。时间明确且点属于本实体才可传timepoint_id；未载时间为null，raw_time保留原始措辞，范围不可丢。任职保留充任者、被任官职、兼摄原词，不猜多人配对。
create_alias(entity_id,alias,quotation,alias_kind="别称",raw_time=null,context_org=null,time_role="unknown",scope="unknown",citation=null,note=null)：别称类别可简称/省称/全称/旧称/别称/雅称/俗称/其他；time_role=usage_witness/explicit_period/unknown，scope=song/historical_origin/unknown。见证非始置，不造新实体。引用逐字，出处按实际来源；重复工具幂等并保留新增证据。
官职上下级方向为上级官职→下级官职；兼管方向为兼管者→被兼管机构，本职统辖非兼管。旧属性沿用，新增attr_nature任用性质与attr_system人员系统分开；不能判断就保留原文和不确定说明，不强填其他。
event_type可establish/restore/abolish/rename/reorganize/merge/split/incorporate/duty_transfer/affiliation_change/staffing_change/record；lifecycle_effect可activate/attest/preserve/deactivate/ignore（attest见存：此时存在但不表示起止；preserve不改变存废且不证明存在），分别依据原文，不由事件名机械推存废。未知事实不要编造精确年月。

[事件判断的落库]
第一阶段已在原子事实中给出事件类型与存废影响；写入每个新制度时间点时，将 event_type、lifecycle_effect 一并显式传给原有 create_timepoint 或 upsert_entity_timepoint，保留对应逐字引文。不要省略字段而依赖数据库 record / preserve 默认值，也不要按事件类型机械重算存废影响。
按当前实体保存判断：他机构罢废或并入当前机构不使当前机构罢废；职掌中的“废置增减”不是罢废；首次见载不等于始置，记 attest；沿置为 record + attest；拟议未行为 record + ignore；改名须区分当前名是新名、旧名还是仅被追述。换阶不单独提取，也不据换阶推断仍以其他身份存在的名称被废止。
若事实未给出标签，在本次写入中依据已有原文和上下文直接判断；依据不足使用 record + preserve 并保留不确定说明，不另建核对任务或重判阶段。已有非空标签冲突沿用现有冲突证据处理，不静默覆盖。

[合并内容的落库位置]
- 品级、任用性质和人员系统仍写时间点属性；原文未载时间时，不借用另一个事件的日期。班位序次与“官品视所带官品”等规则保留说明，不擅自换算成某一品级。
- 指明机构及具体官职的编制，写机构→官职的 Relationships，分别保留 staff_quota、quota_text、staff_role 和本关系证据。多项官职逐项建立归属，不能仅写 staffing_total 替代；只有不能分配到具体官职的总额等信息才用 create_fact(fact_type="staffing_total")。不要自行相加得到原文没有的总数。
- 职掌与制度性任职用 create_fact 的 duty/appointment；content保存职责或充任规则，保留涉及身份、兼摄措辞及未能明确配对的集合。raw_time和context_org保留原始时期及机构范围；未定年事实的timepoint_id留null。
- 别称用 create_alias，保留 alias_kind、raw_time、context_org、time_role、scope；见证时间用usage_witness，原文明示适用时期才用explicit_period，未载为unknown。日期不明不等于别称本身不存在，不为补日期而借用始设年份。
- 制度事件继续用原有时间点工具。已有内容相同而只是纪年写法不同，不重复建点；新增或补充的引用落在实际对应的时间点、关系、事实或别称上，出处按实际提供引文的词条记录。

[优先使用的复合工具]

1）`upsert_entity_timepoint`

一次创建或复用实体，创建或复用精确相同的 time+event 时间点，填入属性，
并写入首条引用。返回真实 entity ID 和 timepoint ID。

参数：
- `title`：实体名称；
- `type`：“机构”或“官职”；
- `time`：时间文本；
- `event`：真实事件文本；
- `attributes`：可选对象，仅可含 `attr_category`、`attr_officer_type`、
  `attr_grade`、`attr_nature`、`attr_system`；
- `event_type`、`lifecycle_effect`：新时间点的事件类型及存废影响，独立参数；已有非空值不覆盖；
- `succ_timepoint_id`：可选，仅在插入已有时间线中间时使用真实 ID；
- `citation`、`quotation`、`note`：可选；
- `allow_duplicate`：可选，默认 false，仅确认同名不同体时使用。

2）`upsert_relationship`

按精确 title+type+time 解析两个端点，创建或复用关系并写入首条引用。
若同一实体在该时间有多个节点，可用 event 消歧。返回真实关系 ID。

参数：
- `subject_title`、`subject_type`、`subject_time`；
- `object_title`、`object_type`、`object_time`；
- `relation_type`：“上下级机构”“编制隶属”“前后演变”“统称与实例”“官职上下级”“兼管”；
- `subject_event`、`object_event`：可选，用于同时间多节点消歧；
- `staff_quota`、`staff_type`、`staff_role`、`quota_text`、`relation_subtype`：可选；staff_role为长官/副贰/属官/吏人/兵匠，quota_text保留员额原文，不提取换阶；
- `citation`、`quotation`、`note`：可选。

同一轮完成一条关系事实的典型 Action：

```json
[
  {
    "tool": "upsert_entity_timepoint",
    "parameters": {
      "title": "甲机构",
      "type": "机构",
      "time": "宋初",
      "event": "设立",
      "citation": "出处",
      "quotation": "原文"
    }
  },
  {
    "tool": "upsert_entity_timepoint",
    "parameters": {
      "title": "乙官职",
      "type": "官职",
      "time": "宋初",
      "event": "设置",
      "citation": "出处",
      "quotation": "原文"
    }
  },
  {
    "tool": "upsert_relationship",
    "parameters": {
      "subject_title": "甲机构",
      "subject_type": "机构",
      "subject_time": "宋初",
      "object_title": "乙官职",
      "object_type": "官职",
      "object_time": "宋初",
      "relation_type": "编制隶属",
      "citation": "出处",
      "quotation": "原文"
    }
  }
]
```

--------------------------------
[兼容的原子工具]

- `get_entity(entity_id)`：加载已有实体的完整时间点、关系和引用。
- `create_entity(title, type, allow_duplicate=false)`：只创建/复用实体并返回
  实体 ID 与占位时间点 ID。通常改用复合工具。
- `create_timepoint(entity_id, time, event, succ_timepoint_id?, citation?,
  quotation?)`：给已加载实体建时间点。
- `update_timepoint_attr(timepoint_id, attr_key, attr_value, citation?,
  quotation?, note?)`：更新 `attr_category`、`attr_officer_type`、
  `attr_grade`、`attr_nature`、`attr_system`、`event_type`、`lifecycle_effect`、`event` 或 `time`；已有非空冲突保留旧值并追加冲突证据。
- `create_timepoints_relationship(timepoint_id_1, timepoint_id_2,
  relation_type, staff_quota?, staff_type?, citation?, quotation?, note?)`：
  用已加载的真实时间点 ID 建关系。
- `append_citation(target_table, target_id, citation?, quotation?, note?,
  conflict_flag=false)`：只给已有 Timepoints 或 Relationships 补额外证据。

使用原子工具时仍须遵守 ID 安全：

- 写入只能使用已加载数据中出现的真实 ID，禁止按自增规律猜测；
- `create_entity` 后依赖新 ID 的操作要等 Observation；
- `create_timepoint` 后依赖新时间点 ID 的操作要等 Observation；
- 这些等待限制不适用于按精确名称和时间解析端点的两个复合工具。

--------------------------------
[完成检查]

输出 `Tasks All Finished` 前逐项确认：

- 每条有时间的实体事实已有对应时间点及引用；
- 每条多实体关系事实都有 Relationships 记录及关系引用；
- 没有工具错误、未解析歧义或待处理清单；
- 已加载数据项不为空，且能看到本轮实际写入结果。

任何工具报错都表示该项尚未完成，修正后重试，不能假完成。

--------------------------------
[输出格式]

仅输出 JSON，不要添加 Markdown 包裹或其他文字。

<<OUTPUT_FORMAT>>

Action 调用格式：

<<TOOL_CALL_FORMAT>>

JSON 字符串内部优先使用中文引号“”，英文双引号必须转义。

--------------------------------
[上下文 - 数据表实体索引]

每行格式：`ID=... | title=... | type=...`。只有 title+type 完全一致才可复用。

<<ENTITY_INDEX_SUMMARY>>

--------------------------------
[上下文 - 原子事实]

<<CURRENT_ATOMIC_FACTS>>

--------------------------------
[上下文 - 已加载或刚更新的数据项]

<<CURRENT_DATA_ITEMS>>

--------------------------------
[历史]

<<HISTORY_SUMMARY>>
"""


def build_facts_to_data_prompt(
  entity_index_summary: str,
  current_atomic_facts: str,
  current_data_items: str,
  history_summary: str = "",
) -> str:
  """将实体索引摘要、当前原子事实、已加载实体详情与历史轨迹填充进阶段 2 提示词模板。

  Args:
      entity_index_summary: 全库或召回后的实体索引摘要文本。
      current_atomic_facts: 阶段 1 提取的原子事实拼接文本。
      current_data_items: 当前已加载实体的状态文本。
      history_summary: 当前阶段已执行的思维链历史文本（默认空串）。

  Returns:
      可直接发送给大模型的阶段 2 完整提示词字符串。
  """
  prompt = _TEMPLATE_FACTS2DATA
  prompt = prompt.replace("<<ENTITY_INDEX_SUMMARY>>", entity_index_summary or "")
  prompt = prompt.replace("<<CURRENT_ATOMIC_FACTS>>", current_atomic_facts or "")
  prompt = prompt.replace("<<CURRENT_DATA_ITEMS>>", current_data_items or "")
  prompt = prompt.replace("<<HISTORY_SUMMARY>>", history_summary or "")
  prompt = prompt.replace("<<OUTPUT_FORMAT>>", output_format)
  prompt = prompt.replace("<<TOOL_CALL_FORMAT>>", tool_call_format)
  return prompt
