# 抽取后补充与复核工具

本目录集中保存后加的增量补取、事件存废重判、关系复核和候选应用代码及测试，与 `extraction_agent/` 两阶段主流程分离。

## 全库增量补抽（候选模式）

这是独立的旧库补缺工具，不属于当前两阶段抽取流程。从仓库根目录运行 `python3 tools/post_extraction/supplement.py`。读取完整词条、明确参见的词条、同名实体的现有记录及相邻关系端点；五组分别提取属性、编制、职掌/任职、别称和漏抽时间点。不提取换阶，不重复判断已有事件类型和存废。新增时间点先保留事实，类型与存废仍需后续既有判定流程处理。

```bash
python3 tools/post_extraction/supplement.py \
  --entries-db /absolute/path/song_bureaucracy_entries_ch1t12.db \
  --dictionary-db /absolute/path/song_bureaucracy_dictionary_ch1t12.db \
  --output /absolute/path/supplement-candidates.db \
  --llm-helper /absolute/path/tools/post_extraction/rejudge_event_types.py \
  --limit 100 --offset 0 --workers 3
```

也可用 `--ids 1513,1536` 选择辞典 ID；`--dry-run` 仅统计任务。`--limit -1` 读取剩余全库。模型连接复用显式指定的现有 helper，密钥由其环境读取，不记录密钥。

输入库只读，输出必须是独立 SQLite。`Requests` 保存完整请求、原始回答、耗时、错误；`Candidates` 保存逐项候选与校验问题。`candidate` 仅表示通过结构和引文检查，不代表史实正确，更不代表已写回。`needs_review` 和 `quarantined` 保留待审或不合格项，不阻塞其他词条。没有自动写回主库的入口。

缓存以模型与完整请求内容为键；相同请求已完成则复用，失败请求重跑。同一输出库有运行锁，使用单进程 `--workers 5` 实现五路模型并发；进度写在输出库旁的 `.progress.json`。批跑可以中断后用原命令恢复，已在飞但未落盘的最多五条可能重新调用。若输入数据、提示词或模型改变，请求键会改变。参见检索和邻接上下文不等于全库实体消歧，候选仍须去重、范围及时间核对。

验证：`python3 -m unittest discover -s tools/post_extraction -p 'test_*.py'`。当前试跑结果在项目 `output/` 下；旧试跑、数据库副本及运行记录已完整压缩到 `data/retired-artifacts/20261109/output-history.tar.gz`，逐文件清单见同目录 `output-history-manifest.json`。未修改正式库。

### 自适应批跑调度

增量模式默认按完整来源和已有上下文长度合并请求，不截断原文或删除任务。短来源（不超过2000字符且完整上下文不超过30000字符）一次覆盖尚未完成的任务；较长来源分属性/别称、编制/职掌任职、漏抽时间点三包；超长来源（超过8000字符或完整上下文超过100000字符）仍逐组请求。`--fixed-groups` 可恢复固定五组。

`Coverage` 记录合并请求覆盖的逻辑分组，已完成旧单组和新合并请求都可复用；只合并剩余任务。合并请求失败自动拆回单组，失败不会记录成功覆盖。SIGINT/SIGTERM停止派发新任务并保存当前在途响应后退出，再用原命令续跑。

## 独立候选应用

`entry_writer.py` 是从旧逐批脚本目录迁入的事务写入辅助组件，由 `tools/post_extraction/apply_supplement_candidates.py` 使用；原 `process/extract` 批次脚本不再维护。补取生成候选本身不自动写回正式库。写入工具应先在一致性副本上试写并核对证据，正式写入仍须备份。


应用候选使用本目录的 `apply_supplement_candidates.py`，显式提供 `--candidates`、`--dictionary`、`--target`、`--report-dir`。该操作会写目标库，运行前必须备份；生成候选和应用候选是两个独立操作。

本目录保留候选库、请求缓存续跑和独立应用流程。应用工具仍复用 `vis/backend/normalize_times.py` 和 `timeline_contract.py`；模型 helper 由 `--llm-helper` 显式指定。这些共享依赖不意味着当前两阶段会运行旧补取。历史数据、缓存和运行记录保持原位置。

## 关系全项复核试跑（只生成候选）

`relation_review.py` 使用显式指定的模型 helper，逐条复核关系实体、方向、类型、时间、证据、同实体对重复和编制。必须显式给出关系 ID；不提供默认全量入口。先查看小样本效果，再决定是否扩大范围。

```bash
python3 tools/post_extraction/relation_review.py \
  --entries-db /absolute/path/entries.db \
  --dictionary-db /absolute/path/dictionary.db \
  --output /absolute/path/relation-review/candidates.db \
  --ids 989,5439 --workers 2 \
  --llm-helper tools/post_extraction/rejudge_event_types.py --execute
```

不加 `--execute` 只保存请求计划。输入库只读；输出库保留完整输入、原始回答、历次回答和候选，旁边的 `results.jsonl`、`progress.json` 表示最近一次运行。更改模型或提示词产生新缓存键，旧回答仍在 SQLite 中。没有正式写回入口。

关系原始端点是时间点 ID，输入同时提供解析后的实体 ID。起止判断区分直接证据、推定、未知和冲突；见存时间与始置、纪年精度与置信度分别保存。置信度仅为模型自评。`completed` 只表示结构及引文字面校验通过，不代表历史判断正确；所有候选仍需审阅。重复检查仅覆盖输入的同实体对记录。

验证：`python3 -m unittest discover -s tools/post_extraction -p 'test_relation*.py'`。

关系复核 v4 增加独立纪年检查：`relation_calendar.py` 只使用现有纪年表换算明确年次与帝号即位，拒绝换算不符及模糊纪年冒充 exact；不会调用可视化的 bounded 锚点计算。无法独立核验的数字标记 `calendar_unverified`，并不视为已验证。纪年参考不证明关系自该年成立。

时间冲突另列待审提示：不同下界可以相容；即使月份不同，也须先核对是否同一事件。多段关系可在每个 episode 内保存 alternatives。编制单职定额与多职共享合计分开；官职上下级的副贰含义放关系子型候选。没有自动校正模型原回答或正式写回。


## 独立存废重判

`rejudge_event_types.py` 按实体完整时间线重判事件类型和存废影响，结果写旁路候选库。可用 `--entries-db`、`--dictionary-db`、`--result-db` 指定路径。默认使用正式结果库和辞典作为只读输入，续跑逐时间点检查已有有效判定。旧版写回脚本已归档到 `archive/db_scripts/post_extraction/apply_event_type_rejudge.py`，仅供核查历史批次。

## 机构变化判定

`batch_judge_institution_changes.py` 批量复核已有机构时间点和前后演变关系，结果输出为 JSON。每条新结果记录输入、证据、提示词和模型的指纹，用于续跑。使用默认输入和模型时，可沿用字段仍匹配的旧结果。使用 `--redo` 可复核这些记录。缺失、错页或改写的引文会标待核。

早期事实决策树和标准答案集已归档，可用以下命令核对决策树与原文。

```bash
python3 archive/db_scripts/legacy_change_facts/change_facts.py \
  --gold archive/db_scripts/legacy_change_facts/change_facts_gold.json \
  --dictionary-db /absolute/path/song_bureaucracy_dictionary_ch1t12.db
```

同目录的 `change_facts_trial.py` 可向模型发送标准答案集的题目，用统一规则比较回答与预期类别，结果写入 `--output` 指定的 JSON。
