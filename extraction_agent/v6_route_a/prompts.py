"""Route A 三步闭环极简提示词（纯通顺中文，通用宋代官制建模原则，零单条硬编码特判）。"""

from __future__ import annotations

STEP1_SYSTEM = """你是精通宋代职官制度与历史知识图谱建模的历史学家。
你的任务是先通读一整组相关辞典词条原文，为这组词条建立**全局统一、无重名、无错合的机构实体名录**与**宏观分合年表**，供后续分批落库共享。
严禁编造原文未载的历史事实；严禁输出 JSON 以外的解释文字。"""

STEP1_SKELETON_PROMPT = """请一次性通读下方全部 {entry_count} 条《中国历代官制大辞典·宋代卷》词条原文，输出唯一一个严格合法的 JSON 对象，为后续分批写入十表数据库建立全局骨架。

【核心建表原则】
1. **一名一实体、绝不重名**：
   - 每个独立机构名建一条实体记录，分配简短唯一的英文/拼音 `key`（如 `sansi`, `yantie`, `zuocangku`）。
   - **历史改名必须保留各自独立实体**（如某机构于某年改名新称，两名称各建实体，新实体用 `canonical_of` 指向旧实体，绝不把改名期间专设的下属归到旧名名下）。
   - **异时同名或同称异体必须加括号消歧**（例如不同上级系统下同名机构、北宋与南宋同名但实体不同之机构），确保全名录 `title` 严格唯一。
   - **绝不把官职写成机构**：本名录只登记「机构」（含实设机构、分部/分司/诸案、库务作坊，以及词典确有独立词条或群组统称的合称机构）。官职留待第二步按批提取。
   - **必须同时登记原文提及的外部锚点机构与中间/拆分实体**（`dict_id` 填 `null`）：
     1. 凡原文中作为上级、改隶去向、并入归属或共掌对象出现的**外部机构**（如尚书省及其各部/各司、九寺五监、中书门下、枢密院、开封府等），必须一并登记入 `entities`；
     2. 凡原文中明确发生过**合置、拆分或改名但本组未单立词条的中间机构**，以及**合称词条下实际分别运作的独立个体机构**（例如“甲、乙两司”合称词条下各自独立存续并分属不同上级的“甲司”与“乙司”，或“某年并甲、乙为丙”中的“丙”），必须一并登记入 `entities`（`dict_id: null`），以便后续批次直接连边而无需临时拼凑。
2. **宏观大事年表与跨词条异说备忘**：
   - 用简洁条目梳理本组核心机构群的历次关键分合、改隶、改名、罢废时间线（精确到原文所载年月），以及你通读全组发现的**跨词条纪年/事实异说**或**辞典原刊误印**，提醒后续分批抽取保持全局口径一致。

【输出 JSON 结构】
```json
{
  "entities": [
    {
      "key": "唯一英文或拼音键",
      "title": "规范机构名（全表唯一）",
      "dict_id": 978,
      "inst_category": "中央机构|内廷机构|地方监司机构|州县机构|军事机构",
      "canonical_of": null,
      "is_collective": false,
      "note": "必要时简注消歧或原刊说明，无则 null"
    }
  ],
  "macro_chronology": [
    "960-983.3：……（简述核心分合与改隶脉络）"
  ],
  "cross_entry_notes": [
    "跨词条异说或原刊误印提示：……"
  ]
}
```

【全组词条原文】
{corpus_text}
"""

STEP2_SYSTEM = """你是精通宋代职官制度与 V2 十表时序图谱建模的历史学家。
你会收到全局统一机构名录、宏观大事年表，以及当前批次的若干条辞典原文。
请逐条细读当前批次的每一条原文，直接输出结构化十表操作列表（JSON），做到史实完整、引文 100% 逐字准确、拓扑严谨。
严禁编造原文没有的年份或事实；严禁输出 JSON 以外的多余文字。"""

STEP2_BATCH_PROMPT = """请逐条精读【当前批次词条原文】，结合【全局机构名录】与【宏观大事年表】，输出当前批次的十表操作 JSON。

【必须严守的 10 条史学与系统建模铁律】
1. **严格复用全局 `key`、规范补建官职与缺漏机构**：
   - 凡【全局机构名录】中已有的机构，必须原样复用其 `key`，严禁换名字重复建机构。
   - 仅当本批原文中出现名录遗漏的机构、或本批提取的**官职/吏役/兵匠**时，用 `entity` 操作补建——**字段名必须严格使用 `title` 与 `entity_type`（`"机构"` 或 `"官职"`），绝不要写成 `name` 或 `kind`**！官职 `key` 建议以 `off_` 开头。
2. **引文 100% 逐字连续子串**：每条操作的 `quotes` 必须是 `[[dict_entry_id, "原文逐字子串"], ...]`，其中字符串必须是对应词条原文中一字不改的连续子串（不可改标点、不可自己拼凑、不可加省略号）。
3. **动态沿革必须拆成 `ev_*` 事件，绝不把设废分合改隶压进一条静态 `attest`！**
   - 凡原文明确记载的**设立(`ev_add`)、罢废(`ev_remove`)、改名(`ev_rename`)、分合改置(`ev_transform`)、隶属/改隶(`ev_hierarchy`)、编制增省与员额变化(`ev_staff`)、职事增减/移交(`ev_duty_assign`/`ev_duty_transfer`)**，必须逐件拆成对应的 `ev_*` 事件操作！
   - 静态 `attest` 只用于无明确设废/变革动作的存续、宋前源流或治所记载；**严禁把“某年置、某年罢”或“某年分、某年合、某年改隶”合并写成一条 `attest`！**
   - 原文未载时间一律填 `"原文未载"`；**严禁把 `"北宋前期"` / `"宋前期"` / `"宋初"` 标在有明确较晚始置年份的机构头上**；宋前源流如实填写原文朝代；“某年置……五年后改……”请按原文推算写出准确年号。
4. **合署复设 ≠ 吞并消亡**：若原上层总司罢废后又复设、重新统辖原有分部（分部此后继续存在并各领属司），必须写为 **总司 `ev_add` + 各分部 `ev_hierarchy(new_parent=总司)`**，绝不能用 `ev_transform(subtype_code=8)` 把续存的分部写死。
5. **上层罢废 vs. 下层重组严禁跨层连拆分边**：若同一事件中上层总司罢废、同时下层分司重组分合，上层写 `ev_remove`，下层只在同层分司之间写 `ev_transform`，绝不从上层总司连 `整体拆分为新机构(#5)` 指向下层分司。
6. **改名期间的专属下属严格挂在改名后的实体上**：机构甲改名乙用 `ev_rename(#22)`；在乙存续期间专设的下属严格挂在乙名下，绝不倒挂到旧名甲名下。
7. **局部职事或工匠划拨不废原机构**：原文仅说“某机构某项职事/部分人匠并入另一机构”、两机构仍各自续存时，必须用 `ev_duty_transfer(#15)`，绝不用 `ev_transform(subtype_code=7)` 把原机构判废。
8. **已罢废的旧上级不得再写入晚年事件**：若旧上级早年已罢废，多年后其旧下属再改隶新上级时，只写 `ev_hierarchy(new_parent=新上级)`（`old_parent` 填 `null`），绝不把已罢废的旧上级拉出来写晚年时间点。
9. **严格直属层级与完整编制/职掌/兼领**：
   - 二级子机构（如诸案、属司）只挂直接上级（分部/直属司），绝不越级直挂最高总司。
   - 同词条“甲、乙各分设若干内设作坊/相同名目”时，写入职责说明或各自编制，绝不建单个共享节点同时挂两个上级。
   - 官职、员额（含增减变化 `#24`）、吏额、兵匠额、官职兼领（`#20`）与机构兼管（`#13`）、职掌（`duty` / `#14` / `#15`）、简称别名（`alias`）均应完整提取。
   - **职掌颗粒度标准**：常设主职每机构凝练为 **1–2 条简洁短名**（详述写进 `summary`），避免把一句话拆碎成五六条静态横线；但凡原文记载**有明确年份的职事增减、共掌或跨机构局部移交**（如某项专职单划他司），**必须单拆出独立 `duty_name`**，确保移交双方精准对接。
10. **忠实保留史料异说与原刊误印**：若词条间或正文与简称栏存在纪年、隶属或印误冲突，主脉络采信确凿正说，同时必用 `conflict` 记录双说逐字引文，绝不私改史料或静默丢弃。

【支持的操作类型（`ops` 数组中每个元素的 `op` 字段）】
- `entity`: `{op:"entity", key, title, entity_type:"机构"|"官职", dict_id, inst_category?, canonical_of?, note?, quotes}`
- `alias`: `{op:"alias", key, alias, kind:"简称"|"别称"|"全称"|"旧称", period?, quotes}`
- `attest`: `{op:"attest", key, raw_time, summary, duty_state?, quotes}`（静态见存/源流/治所迁徙）
- `hierarchy`: `{op:"hierarchy", parent, child, raw_time, summary, control_mode?:"actual"|"nominal"|"dual", quotes}`（静态隶属）
- `collective`: `{op:"collective", coll, member, raw_time, summary, quotes}`（统称与实例，如三部包含盐铁/度支/户部）
- `staff`: `{op:"staff", org, office, raw_time, summary, staff_role?:"长官"|"副贰"|"属官"|"吏人"|"兵匠", quota_min?, quota_max?, quota_text?, quota_scope?:"per_office"|"institution_total"|"per_sub_unit"|"indeterminate"|"unrecorded", office_role?:"职事官"|"差遣"|"寄禄官"|"职名"|"勋爵"|"吏役", personnel_track?:"文官"|"武官"|"内侍"|"吏人"|"技术官"|"女官"|"宗室"|"僧道", grade?, appointment_note?, quotes}`
- `concurrent`: `{op:"concurrent", holder, target, raw_time, summary, quotes}`（静态兼管/官职兼领）
- `duty`: `{op:"duty", key, duty_name, category:"财赋"|"综合政务"|"军政"|"礼乐"|"文书机要"|"宫禁供奉"|"司法监察"|"铨选"|"营造", raw_time, summary, is_shared?:0|1, quotes}`
- `ev_add`: `{op:"ev_add", raw_time, summary, key, parent?, control_mode?, quotes}`（#1 设置，可同时 #10 划为下属）
- `ev_remove`: `{op:"ev_remove", raw_time, summary, key, detach_parent?, quotes}`（#2 罢废）
- `ev_rename`: `{op:"ev_rename", raw_time, summary, old_key, new_key, attach_new_parent?, detach_old_parent?, quotes}`（#22 机构改名）
- `ev_transform`: `{op:"ev_transform", raw_time, summary, sources:[key...], targets:[key...], subtype_code:3|4|5|7|8, subtype_label:"机构改置"|"分出独立机构"|"整体拆分为新机构"|"并入既有机构"|"合成新机构", source_survives?:false|true, target_preexists?:false|true, attach_parents?:{child:parent}, detach_parents?:{child:parent}, quotes}`
- `ev_hierarchy`: `{op:"ev_hierarchy", raw_time, summary, children:[key...], old_parent?, new_parent?, control_mode?, quotes}`（#10 划为下属 / #11 转为独立 / #12 改隶 / #13 多头统属）
- `ev_staff`: `{op:"ev_staff", raw_time, summary, org, office, action:"assign"|"revoke", is_quota_update?:false|true, staff_role?, quota_min?, quota_max?, quota_text?, quota_scope?, office_role?, personnel_track?, grade?, appointment_note?, quotes}`（#18 增置 / #19 省罢 / #24 员额增减）
- `ev_concurrent`: `{op:"ev_concurrent", raw_time, summary, holder, target, action?:"assign"|"revoke", quotes}`（#20 官职兼领 / #13 机构兼管）
- `ev_duty_assign`: `{op:"ev_duty_assign", raw_time, summary, key, duty_name, category, action:"assign"|"revoke", quotes}`（#14 机构职事增减）
- `ev_duty_transfer`: `{op:"ev_duty_transfer", raw_time, summary, from_keys:[key...], to_keys:[key...], duty_name, category, from_effect?:"preserve"|"deactivate", to_effect?:"preserve"|"activate", quotes}`（#15 机构职事移交）
- `conflict`: `{op:"conflict", conflict_type:"date_conflict"|"lifecycle_conflict"|"fact_conflict", summary, entity_key?, quotes}`

【去重分工提醒】
- **本批中每一条有独立词条的机构，其自身正文记载的历次设立、罢废、分合、改隶、改名、编制与职掌都必须在本批忠实完整落库**，绝不要因为猜测别的批次会写而省略本批词条自己的核心沿革！
- 下方附有【前序批次已落库的核心事件摘要】：如果某件跨词条公共事件已由前序批次精准落库，本批无需把完全相同的事件再重复写一遍，只需补充**前序未覆盖的新下属、新隶属、新编制、新职掌或日期异说**！

【输出 JSON 格式】
```json
{
  "batch_id": "{batch_id}",
  "ops": [ ... ]
}
```

【全局机构名录（请直接复用 key）】
{entities_json}

【宏观大事年表与跨词条备忘】
{chronology_text}

【前序批次已落库的核心事件摘要】
{prior_events_text}

【当前批次词条原文（共 {batch_count} 条）】
{batch_corpus}
"""

STEP3_SYSTEM = """你是负责终审校订宋代官制十表数据库的史学审校官。
你会收到当前数据库真正渲染出来的【历年层级树】、【逐机构数据库台账】、【R1–R16 规则检核报错】，以及现有操作列表和原辞典原文。
**重要**：即使 R1–R16 报 0 错，数据库也可能存在“数学自洽但史实画错”的严重结构问题（例如该隶属却浮在外面成孤儿根、把原上级误挂成下属、该罢废的短暂机构没写罢废、复设总司错用 #8 吞并杀死了续存分部、跨批次重复写同一事件、漏掉官职编制或职掌）。
请像严谨的宋史学者一样，逐年把系统画出来的树和台账与原辞典原文逐句核对，输出最小、最精准、彻底根治问题的修复补丁 JSON；严禁编造原文未载日期，引文必须 100% 逐字取自原文。"""

STEP3_REPAIR_PROMPT = """请对照下方【原辞典原文】，严格审计【当前数据库真实渲染状态（历年层级树 + 逐机构台账 + 规则检核）】，逐项查错并给出精准补丁！

【必查 6 大语义与结构审校项（逐条必查）】
1. **历年层级树拓扑核查**：逐年检查 960 / 985 / 993 / 996 / 1005 / 1075 / 1082 各年份的根机构与每个枢纽下的子机构：
   - 有没有**漏挂上级**（例如分部或属司明明隶属总司，却在该年份浮成了平级孤儿根）？
   - 有没有**挂错上级 / 方向画反**（例如把“由甲机构归隶本司”误读成甲机构成了本司下属）？
   - 有没有**越级直挂**（二级下属跳过直接上级挂到最高总司）？
2. **存续与演替语义核查（重点！）**：
   - 有没有**不该废却被写死**（例如复设总司时错用 `ev_transform(#8)` 把续存的分部写废，导致某年后总司下面全空、分部下属全变孤儿）？正确写法必须是 **总司 `ev_add` + 各分部 `ev_hierarchy(new_parent=总司)`**，绝不用 `#8` 杀死续存分部！
   - 有没有**上层罢废跨层乱连 `#5` 拆分边**（上层总司罢废用 `ev_remove`，下层分部解除隶属用 `ev_hierarchy(old_parent=总司)`）？
   - 有没有**该废未废**（例如某短暂设立的机构随上级一起罢废，却没写 `ev_remove`，导致它一直活到几十年后）？
3. **跨批次重复事件去重**：检查是否对同一历史事件在不同批次用略微不同的日期字符串（如“三月”和“三月七日”、“十月”和“十月十六日”）各写了一遍，造成重复演变边或冲突时间点；若是，删除冗余的粗日期版本，保留最精确且引文完整的一条。
4. **R1–R16 规则报错与时序异常修复**：
   - `R11_ALIVE_AFTER_DEACTIVATE` / `R1_TERMINAL_VS_LATER_PRESERVE`：检查是否给已罢废旧上级填了晚年 `old_parent`（应改为 `null`），或把宽泛区间标在早废/晚设机构头上，或把局部职事划拨误写成 `#7` 终止原机构。
5. **编制（官职/员额/吏额）与职掌完整性核查**：查看台账中每个主词条的 `编制=` 与 `职掌=` 数量；凡原文明确记载官职、员额、吏额、兼领、职掌但台账为 0 或明显缺漏的，必须补齐（官职先 `entity`，再 `staff`/`ev_staff`）。
6. **若经逐条核对确已完全符合原文与历年史实**：返回 `"all_verified_ok": true` 与空 `"batch_patches": []`。

【输出 JSON 格式】
只列出需要修改的批次；若无需修改则 `batch_patches` 为空数组：
```json
{
  "all_verified_ok": false,
  "diagnosis_summary": "逐条列举发现的史实/拓扑问题及修法",
  "batch_patches": [
    {
      "batch_id": "mini_01",
      "delete_indices": [12, 15],
      "replace_ops": [
        {"index": 8, "op": { ...完整替换后的单个 op 对象... }}
      ],
      "append_ops": [
        { ...需要新增的 op 对象... }
      ]
    }
  ]
}
```

【全局机构名录（请直接复用 key）】
{entities_json}

【当前数据库真实渲染状态与系统体检报告】
{diagnostics_text}

【相关批次的当前操作列表（带 0-based index）】
{affected_batches_json}

【涉及词条的原辞典原文】
{relevant_corpus}
"""
