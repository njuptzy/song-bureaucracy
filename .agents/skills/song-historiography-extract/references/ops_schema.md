# 纯 V3 解耦时序图入库原语契约

> 所有史官子代理写盘 JSON 格式：`{"stage": "...", "notes": "...", "ops": [ ... ]}`。
> 每条 `op` **必须**包含 `"quotes": [[dict_entry_id, "原文连续逐字子串"]]`，且 `dict_entry_id` 必须属于本批授权词条 ID。

## 零、纯 V3 底层结构与编译期不变量（为什么这套结构更干净）

`materialize_cluster.py` 是**纯 V3 有状态时序图编译器**（表结构唯一定义于 `vis/backend/v3_schema.py`）：
1. **实体状态与关系边彻底解耦**：
   - `TimeExpressions` 统一存规范宋代纪年；
   - `EntityStates` **只记实体自身存废与固有属性**；`collective`（统称）、`hierarchy`（上下级 attach/detach）、`staff`（编制 assign/revoke 机构端）与 `duty`（职掌）直接写入 `Relations` / `DutyAssignments`，**绝不往实体存废表里塞假时间点**。
2. **唯一真源 + 确定性编译**：
   - `DutyAssignments`（强外键）是 `E_D` 唯一真源；`AtomicOperations`（4 轴 5 算子 25 细类）100% 由编译器在 `finalize()` 中从基础表确定性编译生成。
3. **编译期强制拦截 7 类非法图状态（精确报出 `stage | file[idx]`）**：
   - `I1/R1`：实体在某刻已 `deactivate`（罢废/整并/整拆/改置）时，禁止同刻再抽 `#15 ev_duty_transfer`；
   - `I2`：上下级机构统筹监管禁止标为 `#15b is_shared=true` 同级共掌；
   - `I3/R11`：实体自身 `EntityStates(attest/preserve)` 的宽泛区间（如 `北宋 960–1127`）禁止跨过该实体明确最终罢废年；
   - `I4/R8`：同一 `(parent, child)` 已 `detach` 且中间未 `attach` 时，禁止再次重复 `detach`；
   - `I5/R13`：同一实体同一时刻禁止同时 `activate` 与 `deactivate`；
   - `I6/R14/R15`：禁止上下级互为父子循环或同刻双向互指演变死锁；
   - `I7/R11`：明确最终罢废后禁止无复置继续挂载确切年代活动——若属**辞典原文真缺载**（如漏载中间复分/复置年），请如实补记 `conflict(conflict_type="lifecycle_conflict")`，编译器与检核器自动将其识别为合法史料缺口（降级预警而非逼迫编造年份）。
4. **类型化跨阶段接口**：每次编译成功自动产出 `<CLUSTER_DIR>/compiled_skeleton.json`，供 2 号、3 号史官直接读取每个机构的精确设废、终止事件、上级时间表与标准 `raw_time` 串。

---

## 一、实体、别称与集合统称原语（1 号建机构主体；2 号可自主建官职及补充遗漏实体）

- **`entity`**：声明本批新实体（优先复用 `canonical_anchors.json` 的 `key`）
  ```json
  {"op": "entity", "key": "zuozang", "title": "左藏库", "entity_type": "机构", "inst_category": "中央机构", "dict_id": 2957, "canonical_of": null, "note": "元丰前隶三司，元丰后隶太府寺", "quotes": [[2957, "左藏库"]]}
  ```
  - `entity_type`：`"机构" | "官职"`。
  - `inst_category`：机构必填 `"内廷机构" | "中央机构" | "路级机构" | "州县机构" | "军队机构"`；**官职必须为 `null` 或省略**。
- **`alias`**：记录简称/全称/别称/旧称
  ```json
  {"op": "alias", "key": "sansi", "alias": "计省", "kind": "别称", "period": "北宋前期", "quotes": [[978, "又称计省"]]}
  ```
- **`collective`**：记录统称与成员（`统称与实例`，写入 `Relations`，不污染成员存废）
  ```json
  {"op": "collective", "coll": "sanbu", "member": "yantie", "raw_time": "宋初", "summary": "三部统称盐铁、度支、户部", "quotes": [[1004, "三部"]]}
  ```

---

## 二、建制沿革与机构统属原语（1 号「体制与沿革史官」主责：轴 A + 轴 B）

> 同一次复合历史变革在单条原语内原子联动，共享同一个 `event_id`：
> - `ev_add(..., parent=...)`（`#1 + #10`）；`ev_remove(..., detach_parent=...)`（`#2 + #11`）；
> - `ev_rename(..., detach_old_parent=..., attach_new_parent=...)`；
> - `ev_transform(..., detach_parents={...}, attach_parents={...})`。

- **`attest`**：静态见存（仅证明某时期存在，不推论始设或终结）
  ```json
  {"op": "attest", "key": "zuozang", "raw_time": "宋初", "summary": "宋初见存", "duty_state": "full", "quotes": [[2957, "宋初隶三司"]]}
  ```
- **`ev_add`**（`#1 设置`）：
  ```json
  {"op": "ev_add", "key": "zuozang", "parent": "sansi", "raw_time": "宋初", "summary": "宋初置左藏库隶三司", "duty_state": "full", "quotes": [[2957, "宋初置左藏库隶三司"]]}
  ```
- **`ev_remove`**（`#2 罢废`）：
  ```json
  {"op": "ev_remove", "key": "sansi", "raw_time": "元丰五年五月", "summary": "元丰改制罢三司", "quotes": [[978, "元丰五年五月改制罢三司"]]}
  ```
- **`ev_rename`**（`#22 机构改名` / `#23 官职改称`）：
  ```json
  {"op": "ev_rename", "old_key": "ranfang", "new_key": "ranyuan", "raw_time": "雍熙年间", "summary": "染坊改名染院", "quotes": [[1102, "改为染院"]]}
  ```
- **`ev_transform`**（`3` 改置 / `4` 分出独立 [`source_survives=true`] / `5` 整体拆分 / `7` 并入既有 [`target_preexists=true`] / `8` 合成新机构；官职 `6` 分拆 / `9` 合并）：
  ```json
  {"op": "ev_transform", "sources": ["zuofang"], "targets": ["nan_zuofang", "bei_zuofang"], "subtype_code": 5, "source_survives": false, "target_preexists": false, "raw_time": "咸平年间", "summary": "作坊分置南北作坊", "quotes": [[1108, "分为南北作坊"]]}
  ```
- **`ev_update_attr`**（`#24` 员额 / `#25` 虚实品级性质，`attr_kind`: `"duty_state" | "grade" | "office_role" | "personnel_track" | "quota" | "nature"`）：
  ```json
  {"op": "ev_update_attr", "key": "hubu", "raw_time": "元丰五年五月", "attr_kind": "duty_state", "old_value": "none", "new_value": "full", "duty_state": "full", "summary": "尚书省户部元丰改制举职实掌", "quotes": [[1757, "元丰五年五月改制举职实掌"]]}
  ```
- **`hierarchy`**（静态隶属见存）与 **`ev_hierarchy`**（`#10` 仅 `new_parent`；`#11` 仅 `old_parent`；`#12` 同时填 `old_parent` 与 `new_parent`；`#13a` `control_mode="dual"`）：
  ```json
  {"op": "ev_hierarchy", "old_parent": "sansi", "new_parent": "taifu", "children": ["zuozang"], "raw_time": "元丰五年五月", "summary": "左藏库由三司改隶太府寺", "quotes": [[2957, "元丰五年五月改隶太府寺"]]}
  ```
- **`concurrent`** / **`ev_concurrent`**（`#13b` 机构兼管或 `#20a` 官职兼领机构）：
  ```json
  {"op": "ev_concurrent", "holder": "canzhi", "target": "sansi", "action": "assign", "raw_time": "端拱年间", "summary": "参知政事兼领三司", "quotes": [[985, "端拱年间曾以参知政事兼领三司"]]}
  ```

---

## 三、职官编制、员额与职掌权责原语（2 号「编制与职掌史官」主责：轴 C + 轴 D）

- **`staff`**（静态编制隶属 `机构→官职`）与 **`ev_staff`**（`#18 增置职位` `action="assign"`；`#19 省罢职位` `action="revoke"`；`#24 员额增减` `is_quota_update=true`）：
  ```json
  {"op": "staff", "org": "sansi", "office": "sansi_shi", "raw_time": "宋初", "staff_role": "长官", "office_role": "差遣", "personnel_track": "文官", "grade": "正三品", "quota_min": 1, "quota_max": 1, "quota_text": "定员一人", "quota_scope": "per_office", "appointment_note": "以侍从以上官充", "summary": "三司置三司使一人", "quotes": [[985, "定员一人"]]}
  ```
  - 枚举：`staff_role`（`长官|副贰|属官|吏人|兵匠`）、`office_role`（`职事官|差遣|寄禄官|职名|勋爵|吏役`）、`personnel_track`（`文官|武官|内侍|吏人|技术官|女官|宗室|僧道`）、`quota_scope`（`per_office|institution_total|per_sub_unit|indeterminate|unrecorded`）。
- **`ev_staff_transfer`**（`#21` 官职归属变更）：`{"op": "ev_staff_transfer", "old_org": "...", "new_org": "...", "office": "...", "raw_time": "...", "quotes": [...]}`。
- **`office_hierarchy`**（`官职→官职`）、**`office_concurrent`** / **`ev_office_concurrent`**（`#20b 官职兼任`，`官职→官职`）。
- **`duty`**（静态职掌，9 类 `category`：`财赋|综合政务|军政|礼乐|文书机要|宫禁供奉|司法监察|铨选|营造`）：
  ```json
  {"op": "duty", "key": "sansi", "duty_name": "掌邦国财用大计", "category": "财赋", "raw_time": "宋初", "is_shared": false, "scope_note": "统筹盐铁度支户部", "summary": "三司总掌全国财赋", "quotes": [[978, "掌邦国财用之大计"]]}
  ```
- **`ev_duty_assign`**（`#14` 机构 / `#16` 官职职事增减：`action="assign" | "revoke"`）。
- **`ev_duty_transfer`**（`#15a` 局部移交 `is_shared=false`，严格限两司均续存；`#15b` 并列同级共掌 `is_shared=true`，严禁上下级统筹误标；官职 `#17`）：
  ```json
  {"op": "ev_duty_transfer", "from_keys": ["zuozang"], "to_keys": ["shiyi"], "duty_name": "茶税收纳", "category": "财赋", "is_shared": false, "raw_time": "熙宁年间", "summary": "左藏库移交茶税收纳予市易务", "quotes": [[2957, "熙宁年间曾将部分茶税收纳移交市易务"]]}
  ```
- **`ev_duty_evolve`**（职事本身分拆/合并：`op_type="split" | "merge"`）。

---

## 四、通用冲突与史料缺口原语（`conflict`）

```json
{"op": "conflict", "entity_key": "gouyuan", "conflict_type": "lifecycle_conflict", "summary": "辞典 1003 并为都勾院后直接跳至 1074 三部勾院复并，漏载中间复分之年", "quotes": [[1067, "..."]]}
```
- `conflict_type`：`"date_conflict" | "lifecycle_conflict" | "fact_conflict"`。
