# agent-v0612

## 完整字段提取（原两阶段主流程）

普通 `./run.sh` 的阶段1现在覆盖别称、职掌、任职、编制总额和官职类别，不再因旧四表没有位置而跳过；阶段2通过工具直接写入这些字段，无须跑完后手工补丁。

- `Timepoints`：新增任用性质 `attr_nature`、人员系统 `attr_system`；原品级、事件类型、存废影响与引文贯通创建、更新、读回。
- `Relationships`：员额原文 `quota_text`、长贰角色 `staff_role`、细分类别；支持官职上下级和兼管，不提取换阶。
- `TimepointFacts`：职掌、任职、编制总额；允许只挂实体，保留原始时间及机构范围，未定年不挂首点。
- `EntityAliases`：别称类别、时期、见证时间角色、范围与引文；不创建别称实体。
- 新记录保留引用与 `BuildRecords`，原词条事务中统一提交/回滚。旧输出库按需增列及扩展追溯约束，不迁改已有历史关系。

默认辞典为 `chapter1t12`；可用 `SONG_DICT_DB_PATH`、`SONG_DICT_TABLE` 指定来源。普通入口仍应写独立版本输出库，不能把主库当重建目标。字段管线可用不等于每次模型输出与人工校订逐条一致，语义错误仍需审阅。

下方增量补抽模式用于当前已有库的全量补缺：同一完整字段范围，结果先留候选库。它不是替代原两阶段字段能力的旁路补丁。

基于 `agent_v0303` 的当前修复版。目标是继续使用原来的“两阶段 Agent + 四表 Schema”，但把 0304 批跑日志和 v0612 首批试跑中暴露出来的流程问题补齐。

正式批跑以 `run.sh --tag ...` 为入口；结果库和 records 默认按标签隔离在
`records/<tag>/`。

## 已修复的问题

### 1. LLM 调用不再静默返回 None

v0304 里外部 `LLMTool` 可能把失败调用包装成 `None`，notebook 再用多层下标取 `choices[0]`，导致整条词条崩溃。

现在改为 `SimpleLLMClient.chat()` 直接返回非空文本，并内置重试、退避和空内容校验。`agent.py` 与 `agent.ipynb` 均不再使用裸取 `["choices"][0]` 的结构。

### 2. 时间点 ID 和关系 ID 都显式反馈

旧流程里 `create_timepoint` 不返回新时间点 ID，LLM 会按自增规律猜，尤其在占位时间点复用时很容易猜错。

现在：

- `create_entity` 返回默认占位时间点 ID；
- `create_timepoint` 返回实际新时间点 ID；
- `create_timepoints_relationship` 返回实际关系 ID；
- 阶段 2 提示词明确禁止猜 ID，也禁止用 `"待定"` 作为关系引用的 `target_id`。

### 3. 同名实体默认复用

`create_entity(title, type)` 默认复用同名同类型实体，避免重跑词条时继续生成一串空壳实体。只有确认属于“同名不同体”时，才显式传 `allow_duplicate=True`。

### 4. 关系和引用去重

数据库层现在会复用语义相同的关系：

```text
subject_id + object_id + relation_type + staff_quota + staff_type
```

引用也会按以下字段去重：

```text
target_table + target_id + citation + quotation + note + conflict_flag
```

这只会阻止后续重复写入，不会自动清洗已经存在于旧结果库中的重复行。

### 5. 词条级事务回滚

`Database.entry_transaction()` 会把一个词条的写库操作包成一个事务。阶段 1 或阶段 2 达到最大轮次仍未完成、LLM 持续故障、或流程抛异常时，该词条本轮写入会整体回滚，减少半写入实体和空壳残留。

注意：工具调用返回业务错误时会进入下一轮让模型修正；只有流程最终失败并抛异常时才触发整条回滚。

### 6. 最大轮次不再静默进入下一阶段

阶段 1 或阶段 2 在 `MAX_llm_loop_count` 轮内没有输出 `"Tasks All Finished"`，现在会直接抛错并记录到 `save/failed_entries.json`，不会把未完成状态当作成功继续提交。

### 7. `agent.py` 与 notebook 同步

`agent.py` 已同步 `agent.ipynb` 的主流程逻辑，支持不用 notebook 也能审查和运行同一套流程。

### 8. API key 改为本地环境变量

默认 provider 为 OpenCode Go，模型是 `deepseek-v4-flash`，请求端点为
`https://opencode.ai/zen/go/v1/chat/completions`。`.gitignore` 已忽略 `.env`；
在 <https://opencode.ai/auth> 获取 Go API key 后，只需填写
`OPENCODE_GO_API_KEY`。不同 provider 的 key 不再互相回退，避免把一个平台的
凭据误发给另一个平台。OpenCode Go 默认使用 SSE 流式响应，以 120 秒原始
读取超时持续接收推理片段，不通过延长超时掩盖长响应问题。

### 9. 阶段 2 复合写入，减少工具往返

阶段 2 优先使用两个复合工具：

- `upsert_entity_timepoint`：一次完成实体、时间点、属性和首条引用；
- `upsert_relationship`：按精确实体名与时间解析两端，一次完成关系和首条引用。

同一 Action 可以先写多个端点，再顺序建立关系，不再为新实体 ID、时间点
ID 和关系引用各等一轮。旧的原子工具仍保留，专门处理既有记录修改、同名
或同时间歧义、额外证据与冲突证据。每个复合调用在词条事务内部使用独立
savepoint，中途失败不会留下半条写入。

默认批跑保留完整辞典与实体索引，只压缩已加载实体中的长引文和较早 CoT，
避免每一轮重复回灌相同大段文本。records 会额外记录两个阶段各自的轮数。

## 当前日志状态

当前本地 `agent-v0612/nohup.v0612.batch1.log` 对应的是前 50 条试跑，不是全量 1500 条：

```text
开始 50 条
完成 50 条
失败 0 条
JSON 解析失败 0 次
LLM 词条级重试 0 次
主要工具错误：未找到关系 id=待定 9 次
```

`id=待定` 已通过“关系 ID 显式反馈 + 提示词禁止占位 target_id”修复。已有结果库中的重复关系、重复引用属于历史运行结果，代码修复不会原地改库。

## 使用

```bash
cd agent-v0612
cp .env.example .env
# 编辑 .env，填入 OPENCODE_GO_API_KEY
python smoke_test.py
```

默认运行即使用 OpenCode Go / DeepSeek V4 Flash：

```bash
./run.sh --tag opencode-go-v4-flash-test --limit 1
```

切换 FreeModel GPT-5.5：

```bash
# 先在 .env 填 FREEMODEL_API_KEY
./run.sh --provider freemodel --tag freemodel-gpt55-test --limit 1
```

主流程可在 Jupyter 中打开 `agent.ipynb` 顺序执行，也可审查/运行同步后的 `agent.py`。正式批跑前建议先把 `todo_dict_entries` 限制为少量条目。

## 验证

不调用 LLM 的静态检查：

```bash
python3 -m compileall -q agent-v0612
python3 agent-v0612/smoke_test.py
```

结果库检查：

```bash
sqlite3 data/database/song_bureaucracy_entries_v0612.db 'pragma integrity_check;'
sqlite3 data/database/song_bureaucracy_entries_v0612.db '.tables'
```

## 全库增量补抽（候选模式）

入口为 `./run.sh --supplement`，与旧两阶段直接写四表的入口分开。读取完整词条、明确参见的词条、同名实体的现有记录及相邻关系端点；五组分别提取属性、编制、职掌/任职、别称和漏抽时间点。不提取换阶，不重复判断已有事件类型和存废。新增时间点先保留事实，类型与存废仍需后续既有判定流程处理。

```bash
./run.sh --supplement \
  --entries-db /absolute/path/song_bureaucracy_entries_ch1t12.db \
  --dictionary-db /absolute/path/song_bureaucracy_dictionary_ch1t12.db \
  --output /absolute/path/supplement-candidates.db \
  --llm-helper /absolute/path/vis/backend/rejudge_event_types.py \
  --limit 100 --offset 0 --workers 3
```

也可用 `--ids 1513,1536` 选择辞典 ID；`--dry-run` 仅统计任务。`--limit -1` 读取剩余全库。模型连接复用显式指定的现有 helper，密钥由其环境读取，不记录密钥。

输入库只读，输出必须是独立 SQLite。`Requests` 保存完整请求、原始回答、耗时、错误；`Candidates` 保存逐项候选与校验问题。`candidate` 仅表示通过结构和引文检查，不代表史实正确，更不代表已写回。`needs_review` 和 `quarantined` 保留待审或不合格项，不阻塞其他词条。没有自动写回主库的入口。

缓存以模型与完整请求内容为键；相同请求已完成则复用，失败请求重跑。同一输出库有运行锁，使用单进程 `--workers 5` 实现五路模型并发；进度写在输出库旁的 `.progress.json`。批跑可以中断后用原命令恢复，已在飞但未落盘的最多五条可能重新调用。若输入数据、提示词或模型改变，请求键会改变。参见检索和邻接上下文不等于全库实体消歧，候选仍须去重、范围及时间核对。

验证：`python3 -m unittest discover -s agent-v0612 -p 'test_supplement*.py'`。当前备份与试跑记录在项目 `output/` 下，未修改正式库。

### 自适应批跑调度

增量模式默认按完整来源和已有上下文长度合并请求，不截断原文或删除任务。短来源（不超过2000字符且完整上下文不超过30000字符）一次覆盖尚未完成的任务；较长来源分属性/别称、编制/职掌任职、漏抽时间点三包；超长来源（超过8000字符或完整上下文超过100000字符）仍逐组请求。`--fixed-groups` 可恢复固定五组。

`Coverage` 记录合并请求覆盖的逻辑分组，已完成旧单组和新合并请求都可复用；只合并剩余任务。合并请求失败自动拆回单组，失败不会记录成功覆盖。SIGINT/SIGTERM停止派发新任务并保存当前在途响应后退出，再用原命令续跑。

## 主线整合后的补取写入依赖

`entry_writer.py` 是从旧逐批脚本目录迁入的事务写入辅助组件，由 `vis/backend/apply_supplement_candidates.py` 使用；原 `process/extract` 批次脚本不再维护。补取生成候选本身不自动写回正式库。写入工具应先在一致性副本上试写并核对证据，正式写入仍须备份。

## 关系全项复核试跑（只生成候选）

`relation_review.py` 复用补取的模型连接，逐条复核关系实体、方向、类型、时间、证据、同实体对重复和编制。必须显式给出关系 ID；不提供默认全量入口。先查看小样本效果，再决定是否扩大范围。

```bash
python3 agent-v0612/relation_review.py \
  --entries-db /absolute/path/entries.db \
  --dictionary-db /absolute/path/dictionary.db \
  --output /absolute/path/relation-review/candidates.db \
  --ids 989,5439 --workers 2 \
  --llm-helper vis/backend/rejudge_event_types.py --execute
```

不加 `--execute` 只保存请求计划。输入库只读；输出库保留完整输入、原始回答、历次回答和候选，旁边的 `results.jsonl`、`progress.json` 表示最近一次运行。更改模型或提示词产生新缓存键，旧回答仍在 SQLite 中。没有正式写回入口。

关系原始端点是时间点 ID，输入同时提供解析后的实体 ID。起止判断区分直接证据、推定、未知和冲突；见存时间与始置、纪年精度与置信度分别保存。置信度仅为模型自评。`completed` 只表示结构及引文字面校验通过，不代表历史判断正确；所有候选仍需审阅。重复检查仅覆盖输入的同实体对记录。

验证：`python3 -m unittest discover -s agent-v0612 -p 'test_relation*.py'`。

关系复核 v4 增加独立纪年检查：`relation_calendar.py` 只使用现有纪年表换算明确年次与帝号即位，拒绝换算不符及模糊纪年冒充 exact；不会调用可视化的 bounded 锚点计算。无法独立核验的数字标记 `calendar_unverified`，并不视为已验证。纪年参考不证明关系自该年成立。

时间冲突另列待审提示：不同下界可以相容；即使月份不同，也须先核对是否同一事件。多段关系可在每个 episode 内保存 alternatives。编制单职定额与多职共享合计分开；官职上下级的副贰含义放关系子型候选。没有自动校正模型原回答或正式写回。
