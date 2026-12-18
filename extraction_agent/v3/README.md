# SongKG V3

入口是 [run_full_v3.py](run_full_v3.py)。每次运行的记录位于 `output/v3/<run-name>/`，最终候选库为 `song_bureaucracy_v3.db`。本目录保留独立模型客户端、抽取、消歧和审查策略；运行时还需 [共享建图模块](../graph/)。

## 从辞典到可核查的图

```mermaid
flowchart LR
    A[词典原文] --> B[阶段一 · 抽取有出处的事实]
    B --> C[阶段二 · 消歧并构建时序图]
    D[已完成的旧抽取记录] --> C
    C --> E[阶段三 · 核查图上疑点]
    E --> F[带引文和待核记录的候选库]
```

| 阶段 | 核心任务 | 可查记录 |
|---|---|---|
| 1. 证据抽取 | 从单条辞典识别机构和官职，提取关系与变动。核对逐字引文，区分实际事件与制度规定 | `silver/stage1_bundles.jsonl` |
| 2. 时序建图 | 用词条内外证据和同一编制事件核对身份，按每次出现记录决定，再把实体、时间、关系、原子操作及引文写进临时图 | `silver/er_plan.json`、`silver/identity_decisions.jsonl`、`silver/stage2_manifest.json` |
| 3. 一致性核查 | 针对图上高风险关系与变动逐项复核。模型没有充分依据时，保留争议；复核后仍同时存在的改名和上下级关系也进入待核台账 | `silver/judge_verdicts.json`、候选库的 `DataConflicts`、`silver/review_queue.jsonl`、`run_summary.json` |

图上的重叠是核查线索，不足以认定历史事实有误。例如统称与具体成员都记载了编制，可能是同一员额的两种表述。每次运行对一个送审项只做一轮复核，无法确定的交给人工校订。没有第二轮自动撤回。核查后还要通过外键、逐字引文及关系约束等验收，才会生成最终候选库。

## 如何读待核数

新建图时，同一词条已声明类型且原文有效、仅跨词条身份未定的实体会保留为
`Entities.identity_status='local'`，独立编号并记录 `source_entry_id`。同名不等于同一实体。
引用它的本条事实仍须通过原文、参与方和关系校验。详情显示“跨词条身份待核”及来源。
按全局身份计数时，不能将每个局部编号当成不同机构。旧库没有该字段时按原样读取。
已入库的局部主体由 `local_identity_pending` 跟踪，无法定位词条内主体的记录仍为 `identity_unresolved`。

`run_summary.json` 的 `review_queue.open_records` 是原始待核记录数，`review_groups` 是分组后的条数。两者都包含未定提及，不能直接当作史实矛盾数。按 `records_by_category` 或 `groups_by_category` 区分：

- `entity_identity_unknown`：抽取时标为“未详”的提及。
- `identity_unresolved`：无法决定本次出现属于哪个同名实体。
- `identity_reference_unresolved`：词条中已有经消歧改名的声明，但没有足够依据把本次引用接到该身份上。
- `unknown_entity_type`：缺少可用类型声明或声明无效。

`silver/review_queue.jsonl` 每行保留原始 `conflict_ids` 和 `records`。只有同一词条、同一待核主体、候选、引文和时间范围一致的身份疑问才能归组；不同局部编号、多个待核主体分别处理。分组不修改数据库的裁决状态。

## 使用边界

在仓库根目录查看入口参数和运行离线测试：

```bash
python3 -m extraction_agent.v3.run_full_v3 --help
python3 -B -m unittest discover -s extraction_agent/v3 -p 'test_*.py'
```

已有早期 V3 的**完整**第一阶段结果时，在新的运行目录使用 `--legacy-stage1 <stage1_bundles.jsonl>`。这个入口按指定词条范围核对 ID、辞典原文、旧格式和必要字段，保留原始版本标识，跳过第一阶段。它不验证旧提示词，也不把旧抽取当成通过了新版复核。导入后第二阶段起会请求模型。未完成的检查点不能作为完整全库输入。

在同一运行目录继续时，使用 `--run-name` 指定原目录和原来的词条范围，以下参数互斥：

- `--stage1-only`：只抽取并保存词条，不做全局候选分组。
- `--resume-from-silver`：核对现版词条输入指纹，从第二阶段开始。
- `--resume-stage3`：核对第二阶段保存的词条及消歧文件摘要，按已存的身份决定重建临时图，继续第三阶段；不重新请求抽取或消歧。文件不匹配会停止，避免混用不同批次的记录。
- `--review-identities-from <旧批次的 silver 目录>`：指定**新**运行名和相同词条范围。核对旧批次指纹，复用第一阶段及全局消歧方案，只对未确定且有可核对分支的出现位置重新请求身份判断，再建图、执行第三阶段。该入口会调用模型。

第二阶段的逐处复核以当前词条原句和候选分支的原句为依据。只接受本项编号、合法候选、两端逐字引文及相容的时期和局部身份。同一个原句的多条记录可共用判断，仍分别核对关系端点和引文。没有适用依据、未答或存疑的保留待核。回执存在 `er_plan.json` 的 `occurrence_review`，离线重建按问题内容校验。运行汇总的 `identity_review.covered_occurrences` 表示可送审位置数，不能当作已恢复事实数。

[replay_silver.py](replay_silver.py) 离线回放第二阶段，不触发风险复核。在仓库根目录执行 `python3 -m extraction_agent.v3.replay_silver --help` 查看参数。输入为归档的 `silver/`，输出必须是不存在的新库路径。

- 默认和续跑共用 `stage2_manifest.json` 校验，核对 `stage1_bundles.jsonl`、`er_plan.json` 的 SHA-256 以及词条范围和顺序。子集或非默认顺序要按原次序提供 `--entry-ids`。
- 仅缺失清单的历史档可显式加 `--allow-unmanifested`，结果标明 `archive_manifest_verified: false`。已有清单损坏或摘要不符时禁止绕过。只有第一阶段输出时，没有第二阶段摘要可用于证明历史内容未被改写。
- `--staffing-review` 仅用于对照实验，在校验原件后替换内存中的编制复核意见；输出 `staffing_override_sha256` 供核对。保留原始审计记录和候选库。

## 验证记录

本地用 4,300 条旧结果逐条对照辞典验证了导入。选其中 16 条，以模拟模型回执在临时库中建图，回放后 Entities、Timepoints、Relationships、AtomicOperations、Citations 逐行一致。模拟的裁决响应没有给出结论时，7 条送审记录均保留待核。这些检查验证了流程和记录守恒，不能据此推断全库语义准确率或实际费用降幅。
