# V5 抽取管线：辞典锚定、四阶段正交、零兜底架构

`extraction_agent/v5/` 是一套职责边界严格正交、彻底去除下游兜底修复（无 `synthesis`/`review`/`reconcile` 改写层）的新抽取管线，完整保留四轴 25 细类的原语抽取与确定性派生契约，并以《宋代官制辞典》5,252 条权威词目及正文内容为实体消歧骨架。

## 总流程一览

```mermaid
flowchart LR
    D["宋代官制辞典 chapter1t12"] --> S1A["Stage 1A：逐字切分 + 纪年锚点 + 提及登记"]
    S1A --> S1B["Stage 1B：存续 / 层级 / 编制 / 职事 四轴并行"]
    S1B -->|"01_extract.json"| S2A["Stage 2A：逐词条辞典锚定（看候选正文与上级）"]
    D -.->|"多路召回 + 完整正文"| S2A
    S2A --> Gate["确定性结构准入门槛（留辞典锚定 + 有实质边未立条）"]
    Gate --> S2B["Stage 2B：轻量收口（rename / 同上级小桶 / 职事归一）"]
    S2B -->|"02_resolve.json"| S3["Stage 3：分桶去重 + 复合变革绑事件（纯索引）"]
    S3 -->|"03_align.json"| S4["Stage 4（零 LLM）：建 V2 库 + 25 细类推导 + 全图诊断"]
    S4 --> Out["final.db + 04_diagnostics.json"]
```

## 目录与文件索引

| 层级 | 路径 | 职责边界 |
| --- | --- | --- |
| 总编排与 CLI | `v5/pipeline.py`、`v5/__main__.py` | 串联 `S1 -> S2 -> S3 -> S4`，管理代码/提示词指纹与汇总产物 `summary.json` |
| 领域内核 | `v5/core/` | 纯确定性逻辑（零 LLM、零 IO）：`models.py`（枚举契约）、`validator.py`（全阶段零兜底硬校验）、`spans.py`（逐字引文定位与覆盖率）、`calendar.py`（宋代历法与相对纪年锚定）、`taxonomy.py`（四轴 25 类与职事统一派生，直连 `graph/atomic_deriver.py`） |
| 执行引擎 | `v5/runtime/` | 无业务规则的通用引擎：`dict_ref.py`（辞典只读索引、2,156 条简称解析、上级感知多路召回与正文预览）、`llm.py`（单 JSON 严格解析）、`runner.py`（断点续跑、并发限流、逐轮日志） |
| 提示词 | `v5/prompts/` | 全部面向人工审核的自然中文提示词：`common.txt`、`s1_ground.txt`、`s1_claims_base.txt`、`s1_axis_{存续,层级,编制,职事}.txt`、`s2_link.txt`、`s2_resolve.txt`、`s3_align.txt` |
| 四个正交阶段 | `v5/stages/` | 阶段间**零相互导入**，只通过不可变 JSON 产物交接：`s1_extract.py`、`s2_resolve.py`、`s3_align.py`、`s4_materialize.py` |

## 四阶段严格分工（零兜底原则）

1. **Stage 1 (`stages/s1_extract.py`) → `01_extract.json`**：
   - `1A`：逐词条做连续逐字切分（`excerpts ∪ skipped` 覆盖率校验）、相对纪年锚点（`time_anchor_id`）、局部实体登记（`org` / `office` / `collective` / `generic`）与明确异体对（`cannot_link`）。
   - `1B`：按路由到的四轴（`存续 / 层级 / 编制 / 职事`）并行抽取低层正交原语事实（不输出 1–25 编号），由 `core/validator.py` 严格校验，并按 `entry_id:axis:key` 隔离局部事件号。
   - **不可变承诺**：Stage 1 保留下来的事实语义与引文，下游阶段绝不篡改、增删或拆写。
2. **Stage 2 (`stages/s2_resolve.py`) → `02_resolve.json`**：
   - 跳过零事实提及；
   - `2A`（`s2_link.txt`）：按词条并行，结合同条直接上级与 `dict_ref.py` 召回的候选词条**完整制度正文（最多 500 字）**判定该对象锚定到具体 `dict_entry_id`（严防分部子司被总司误吸），还是属于辞典未单独立条的 `unlisted` 节点（并记录 `scope_parent_mention_id`）；
   - **确定性结构准入门槛**：锚定到辞典词条的实体全部保留；`unlisted` 对象仅当与辞典锚定实体存在实质结构边（`上下级机构 / 编制隶属 / 前后演变 / 兼管 / 统称与实例 / 双边职事`）时才准予补建，其余孤立背景提及透明记录进 `dropped_mentions` / `dropped_claims`；
   - `2B`（`s2_resolve.txt`）：同 `dict_entry_id` 自动合流，仅对 `rename` 桥接词条、同上级 `unlisted` 小桶及多职责变体调 LLM 收口（硬校验禁止同簇拆开重名），最后对保留事实做纯编号映射投影。
3. **Stage 3 (`stages/s3_align.py`) → `03_align.json`**：
   - 按“共享规范实体 + 兼容时间窗口”及“同年月 + 静态上下级/编制直连”做确定性分桶，仅输出纯索引分组 `dedup_groups`（去重合并全部逐字引文并保留最精纪年）和 `event_groups`（绑定跨条/跨轴同一次动态变革）。
   - 严格校验闰月/月日/年份兼容性，拒绝传递合并跨期，绝不允许改写事实内容。
4. **Stage 4 (`stages/s4_materialize.py`) → `final.db` + `04_diagnostics.json`**：
   - **纯 Python 零 LLM** 单事务写入全新 V2 SQLite 库（锚定实体 `source_entry_id` 写入辞典 `dict_entry_id`，未立条节点在 `identity_note` 标明 `unlisted`），通过 `core/taxonomy.py` 确定性派生全部 25 细类及子变体。
   - 执行全图确定性诊断（完整有向环、非 `dual` 同期双上级［豁免同事件 `#12` 改隶］、同事件反向 `attach/detach` 冲突、同日存废矛盾、未解析纪年、上游审计标记），透明写入 `DataConflicts` 与 `04_diagnostics.json`，最后以 `hard_errors()` + `PRAGMA foreign_key_check` 门禁收口。

## 运行与验证命令

```bash
# 编译与离线单元测试
python3 -m compileall -q extraction_agent/v5
python3 -m unittest discover -s extraction_agent/v5/tests -p 'test_*.py' -v

# 运行指定词条（示例：16 条三司核心群）
python3 -m extraction_agent.v5 \
  --ids 978 982 983 984 985 1002 1004 1005 1006 1007 1010 1070 1072 1074 1076 1078 \
  --output output/v5/sansi_16_run \
  --model gpt-6-sol \
  --workers 6
```
