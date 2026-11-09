# Song Bureaucracy AGENTS Guide

最后核查：2026-09-10，以本地 `main` 的源码和数据库为基准。其他 worktree 尚未合入的设计、数据工具或修复不代表主线已实现。

## 项目目标

本项目把《宋代官制辞典》的 OCR 文本转成可追溯的宋代官制结构化数据。核心对象分为"机构"和"官职"，需要保留它们的时间变化、相互关系和史料引用。

当前有两条主线：

1. **数据抽取**：`process/extract/` 的逐批提取脚本 + `ew.EntryWriter` 写入累计结果库（现行路线）。
2. **可视化与证据校订**：`vis/ch1t12-design-vis/` 的 SVG 驱动可视化、人工修订工作区和模型证据核验，**这是当前的主要工作方向**。

用户所称 **timeline 视图**是当前应用内 `viewMode === "evolution"` 的四层综合区域：当前机构主线、下属机构、官员／吏员／编制、职责变化。不要误定位到旧版 v2 的 `EntityTimeline.vue`，也不要把底部年份选择器当作整个 timeline 视图。

## 开始工作与并行协作

- 开始时先读本文件及目标目录内更具体的说明，执行 `pwd`、`git status --short --branch`、`git worktree list`，确认正在修改的目录、分支和已有改动。历史 README、任务回复、端口和文件名都不能代替当前源码及运行参数。
- **只要并行能节省时间或提升质量，就使用 collaboration tools 委派任务。** 主动拆分可独立进行的源码查读、数据核查、实现、测试或审查；通过 `spawn_agent` 委派，用 `send_message`、`followup_task` 等同步结果和调整任务，不必等用户再次要求。
- 每个委派任务明确目标、工作目录、可改文件、只读／写入边界和验收输出。依赖前一步结果的操作按顺序执行；主代理同时推进其他独立工作，并负责核查、整合子代理结果，不能直接把子代理结论当作验收完成。
- 同一目录的子代理共享文件；不要同时修改同一文件或数据库。真正需要并行编辑同一模块时使用独立 worktree，完成后显式整合。工具不可用或任务无法有效拆分时直接本地完成，不为形式上的并行增加等待。
- 长期任务使用独立 worktree 和命名分支。当前约定：`main` 留在仓库主目录；`hierarchy-view` 使用 `codex/fix-hierarchy`；`timeline-view` 使用 `codex/fix-timeline`。实际目录用 `git worktree list` 查询，不写死临时 worktree 编号。
- 新 worktree 不会自动带上未跟踪／被忽略的依赖、设计素材和本地旁路库；预览前核对资源与软链是否有效，不能把目录创建成功当作应用已经可运行。
- 分支名称不会隔离同一目录里的未提交文件。不同 worktree 的提交也不会自动合入 `main` 或其他任务；合并／cherry-pick 前核对提交范围、工作区状态和冲突，不自动切换其他任务的分支、搬迁 `main` 或启动另一项长期任务。
- **任何代码、可视化、数据脚本或项目说明修改前都要有 Git 恢复点。** 只对目标文件提交或安全暂存；目标文件已干净且完整保存在 HEAD 时，记录该提交即可。使用中文提交信息，保留无关改动与原暂存状态，不用整体 `git add .` 把数据库、构建产物、截图和其他任务的文件混入提交。
- 代码版本使用 Git 管理，不在服务器额外堆积手工代码备份目录。数据库操作仍遵循下文的一致性备份约定；应用已有的事务检查点与手工代码备份是两回事。
- 修复请求中发现同一范围内的问题，直接修复并验证后汇报；纯解释／审计请求保持只读。报告区分已实现、已测试、已目视确认和待确认需求，不把历史计划或构建通过写成全部验收。
- 未经用户明确授权，不运行 Playwright／无头浏览器自动化；授权测试结束后关闭会话并说明清理情况。

## 先看这里

- 当前活跃开发：`vis/ch1t12-design-vis/`（可视化主线）和 `process/extract/`（提取主线）。
- 主线数据源：`data/database/song_bureaucracy_entries_ch1t12.db` + `data/database/song_bureaucracy_dictionary_ch1t12.db`，辞典表为 `chapter1t12`。运行时可由启动参数覆盖，必须核实实际路径。
- 唯一主库（2026-10-23 起）：e77f 工作区 `~/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db`（8150 服务所用）。主目录与其他工作区的同名库只是备份，不再使用、不再修改；改库只改这一份。
- 2026-09-10 本地只读核查：7107 实体、15792 时间点、12789 关系、39047 引用、90550 条 BuildRecords；合并辞典 5252 条。数量是核查快照，不作为后续测试的永久常量。
- 分编辞典及 ch1t7／ch1t10 等中间累计库也在 `data/database/`。需要处理某编时查实际表、条目 ID 和 BuildRecords，不根据旧文档中的总数推断提取进度。
- 设计依据：`vis/resources/宋代职官可视化设计.pdf` + `vis/宋代职官体系可视化打包文件 /`（目录名末尾有空格，命令中必须完整引用；含两张 SVG 画板及字体）。
- 数据库改动前必须有一致性文件级备份；运行中的 SQLite 使用在线备份接口，不能随手复制主文件而漏掉 WAL。正式库已被 Git 跟踪，只有任务实际修改的库随批提交；备份和旁路缓存不要混入代码提交。
- `db._recreate_tables()` 会清空结构化结果表，只允许对临时数据库副本执行。

## 目录地图

| 路径 | 用途 | 维护建议 |
| --- | --- | --- |
| `process/extract/` | **现行提取实现**：`ew.py`（EntryWriter 写入辅助）+ 逐批 `extract_<编组>_<起>_<止>.py`，SQLite 核心四表 + BuildRecords 同事务 | 新批次仿照最近批次并核实源库、目标库和实体复用规则 |
| `agent-v0612/` | 两阶段 LLM agent 抽取实现（辞典 → 原子事实 → 四表）、`run.sh` 版本化批跑 | 历史路线，保留可用；源码已纳入 git |
| `agent-v0612/records/<标签>/` | 两阶段管线的批跑产物 | 生成物，不要手工编辑 |
| `agent_framework/` | 共享的 OpenRouter 客户端（`llm.py`） | 稳定 |
| `prompts/` | `song_bureaucracy_entry_extraction_prompt.md`：逐条提取标准，**是 process/extract 脚本路线的事实规范**（ew.py 的保证即按此实现） | 提取路线的规范来源 |
| `vis/ch1t12-design-vis/` | **可视化主线**：Vue 3 + D3／SVG 动态层级、编制和 timeline；Python 数据服务、持久修订与证据核验 | 默认端口 8650；本地 8050 是显式运行配置 |
| `vis/ch1t12-design-vis/src/utils/` | 快照、模型、布局、纪年、原文证据、导航上下文和修订补丁 | 保持模型／布局与 DOM 绘制职责分开 |
| `vis/ch1t12-design-vis/src/renderers/`、`vis/ch1t12-design-vis/src/styles/evolution.css` | timeline 的 SVG 绘制、交互和集中样式 | 模型、renderer 与相关测试共同核对 |
| `vis/ch1t12-design-vis/revision_store.py`、`vis/ch1t12-design-vis/evidence_review.py` | 人工数据修订、模型证据核验与各自旁路持久库 | 数据修订历史、Git 历史、模型缓存是三种不同状态 |
| `vis/song-bureaucracy-visualization-v2/` | 前一版可视化（Vue 3 + Vite）：时序事件 / 层级结构 / 年表三视图，数据源仍是 v0620 系 8–10 编库 | 仍维护，共享快照语义 |
| `vis/shared/entity_lifecycle.js` | 两个前端共用的实体存废语义：建置/罢废动词分类、演变互斥、复归与断档判定 | 改动会影响两个前端，须同步测试 |
| `vis/backend/` | 时间标准化、离线导出、实时只读服务、`institution_categories.py`（五大类 + 制度组分类）、`repair_ch2t7_1080_*.py`（1080 元丰改制专项修复，幂等） | 修改后必跑 `vis/tests/` |
| `vis/tests/` | 数据标准化、类别、实时数据、主线服务契约和修订存储测试 | 后端变更运行相关测试；核验服务还有目录内独立测试 |
| `vis/shangshu-excel-comparison/` | Excel 数据对照工具，复用主前端 `dist/`，有独立服务和测试 | 不与 ch1t12 数据库主线混为一谈 |
| `deploy/song-site/` | 历史发布／同步脚本和 systemd／Caddy 配置 | 使用前核实实际部署方式、上传清单及数据路径，不能照旧脚本盲目发布 |
| `vis/docs/` / `vis/reports/` / `vis/resources/` | 流程说明、运行报告、设计 PDF 与参考资源 | 不放业务代码 |
| `vis/legacy/CBDB-Migration-Map/` | v2 复制改造前的独立旧项目，也是各前端 `node_modules` 的共享来源 | 只读参考 |
| `visualization/` | 逐条审查工具（`server.py` + 静态页）。读取一律只读；唯一写入口是关系软删除：`relationship_edits.py` 在结果库追加 `RelationshipDeletions` 日志，`Relationships` 行与它的引用／构建记录都保留，可恢复；`--read-only` 关闭该入口 | 历史工具，仍可用；写入口只软删除，禁止改为物理删除 |
| `process/ocr-results/` | OCR 清洗与各编切分建库脚本 | 输入预处理层 |
| `data/` | 外部数据（辞典库、结果库、备份）；`data/database/` 正式库显式跟踪 | 只入不删 |
| `agent/`、`agent_v0303/` | 当前仍保留的历史抽取版本 | 追溯思路用，不要同步修改；其他历史版本名不代表当前存在同名目录 |
| `doc/`、`plans/` | 设计文档与演进记录 | 阅读时注意版本号 |

## 数据管线

### A. 逐批脚本提取（`process/extract/`，现行路线）

每个批次一个脚本（如 `extract_11t12_602_605.py`），按 `prompts/song_bureaucracy_entry_extraction_prompt.md` 的标准把辞典条目直接写入累计结果库：

- 写入统一走 `ew.py` 的 `EntryWriter`：核心四表 + BuildRecords 同事务；实体复用要求 `title` 和 `type` 一致；新建实体、真实时间点和关系必须有 `quotation`；同实体、同 `time` 的时间点优先复用。无真实时间点时可用 `ensure_placeholder()` 创建 `time="未知", event="占位"` 的承载节点，不能把占位文本当史料证据。
- 显式依据原文设置 `event_type`、`lifecycle_effect`。EntryWriter 不会自动从事件文本推断正确类别，未传入时新时间点默认 `record`／`preserve`。
- 现行辅助方法是 `EntryWriter.citation()`，按目标、出处、引文去重；不要把历史路线的 `append_citation()` 当作现行接口。引用追加和冲突说明遵循提取 prompt。
- 目标库用环境变量 `SONG_ENTRY_DB` 指定，默认写累计库（近期批次默认 `song_bureaucracy_entries_ch1t12.db`）；同编组脚本通过 `importlib` 复用前一批的辅助函数。
- 执行前备份将修改的数据库；一批一提交，只纳入该批实际修改的脚本和数据库。不能把已存在的其他批次脏数据顺带提交。

### B. 两阶段 LLM 抽取（`agent-v0612/`，历史路线）

辞典条目逐条进入两阶段循环，每阶段最多 10 轮，模型输出 `"Tasks All Finished"` 结束：阶段 1（`prompt_input2facts.py`）辞典 → 原子事实；阶段 2（`prompt_facts2data.py`）原子事实 → 四表更新。批跑入口 `run.sh`，产物按标签隔离到 `records/<标签>/`。详见 `agent-v0612/README.md` 与 `run.sh --help`。

### C. 全量重生成与 BuildRecords

BuildRecords 是第五张追溯表：`target_table / target_id / source_entry / source_page / decision / created_at`，`decision` 必须说明"为什么建、依据原文哪句话"，与四表写入同事务。`agent-v0612/database.py` 不创建此表；`ew.EntryWriter` 与重生成/校对 agent 会写。

### D. 可视化（`vis/`）

主线 `vis/ch1t12-design-vis/`（详见其 README.md）：

- 设计稿层级画板 4-01、编制画板 4-02 是视觉底板和样式资源。当前已根据真实数据动态创建层级节点、编制分块、timeline 事件和关系，**展示范围不再受限于固定示例槽位**。保留原稿图标、字体、线条和背景语汇，不擅自另造一套界面风格。
- `src/App.vue` 管数据、视图、导航撤回、草稿预览和校订联动；`DesignTemplateCanvas.vue` 管画板、选中状态、层级／编制绘制和 timeline 集成；`RevisionWorkspace.vue` 是人工校订界面。界面导航撤回、数据库草稿撤回和 Git 回退必须区分。
- timeline 由 `evolution_model.js`、`composite_evolution_model.js`、`evolution_layout.js` 和 `renderers/evolution_renderer.js` 等共同实现。正式态综合事件带使用 `/api/composite-events`；草稿态用已应用修订补丁的客户端模型。修改事件语义时同时检查两条路径，不能让正式数据覆盖草稿预览。
- 当前视图分派为 `hierarchy`、`composition`、`evolution`。存在 `timetree_*` 文件不代表第四个视图已经启用。
- 保持交互约定：timeline 的事件选择更新详情／高亮，不直接移动年份参考线；显式“前往该年”才改变年份。入口上下文限当前前端会话。官职定位层级要使用该年真实有效的编制归属，没有归属明确提示，不制造节点。
- 官职通过编制隶属关联机构，不作为机构层级的子机构；虚拟分组不冒充历史关系。空间不足使用滚动并依据真实几何边界避让，不能针对个别机构／年份 hard-code 空隙或移动量。
- 保存真实原始纪年、年号和帝号；共享年份坐标。事件文字与关系线避让，原文、quotation 和 citation 可核对。未确认的设计草案与已上线功能要分开说明。
- `node_modules` 与 legacy 项目共用软链，**不要在本目录跑 `pnpm install`**。

### E. 数据服务、修订与模型核验

`server.py` 同时托管 `dist/`、设计素材、数据 API、人工修订和模型核验，不能统称为“只读服务”：

| 接口／操作 | 用途与读写边界 |
| --- | --- |
| GET `/data/song-bureaucracy-core.json`、`/api/data` | 首屏轻量数据／完整兼容数据，读取正式库 |
| GET `/api/composite-events?focus_entity_id=…&year=…` | timeline 综合事件带 |
| GET `/api/details/entity/{id}`、`/api/details/relation/{id}` | 按需获取实体／关系详情及来源 |
| GET `/api/health`、`/api/version` | 健康／版本信息；健康响应本身不证明加载了正确数据库 |
| `/api/revisions/*` | 草稿写入 `*.revisions.db`；显式提交、恢复或删除最新修订可修改正式结果库 |
| GET／POST `/api/evidence-review` | GET 读取持久缓存；POST 可能调用模型并写 `*.evidence-reviews.db`，不修改正式辞典／结果库 |

- 应用人工修订要求保留修改理由和证据，正式提交使用事务并检查基线指纹；恢复通常生成反向修订，不等于代码 Git 回退。删除最新修订是另一个破坏性接口，不能当作普通撤回或诊断调用。
- 现有 `revision_store.py` 会在写回前刷新结果库及修订库的 `latest-rollback` 检查点。维护文档时不要把它描述成程序没有备份，也不要因更新文档擅自更改这套恢复机制。
- 引文核验当前使用 DeepSeek 官网 API。后端根据时间点 ID 和引用行 ID 从库里重新取证据；支持／不支持、相关片段、理由及类型／存废建议是模型意见，不等于历史事实已确认，更不自动批准数据修改。
- 核验结果写旁路持久缓存，刷新或重启后可恢复；模型生成后才按结果高亮 quotation 和词条原文。区分逐字保存的原始引文与原文定位时允许的语义对应，不能为高亮而改写数据库原文。
- 密钥从服务环境读取（如 `SONG_EVIDENCE_LLM_API_KEY`／`DEEPSEEK_API_KEY`），不放前端、Git、构建产物或日志。日常测试用 mock，不为验证接口触发真实模型调用。

### F. 历史 v2 数据链路

旧线 v2（`vis/song-bureaucracy-visualization-v2/`）数据链路不变：

```text
vis/data/song_bureaucracy_best.db（只读源，v0620 系 8–10 编库）
  -> python3 vis/backend/normalize_times.py -> vis/data/song_bureaucracy_visualization.db
  -> python3 vis/backend/serve_visualization_v2.py（只读实时 API，默认 127.0.0.1:8643）
  -> v2 前端运行时从 /api/data 取数
```

- 数据契约：关系的纪年依据是 `relations[].periods`（离散段列表，空数组 = 时间未明），**不要**改回两端 min/max 合并的连续跨度。
- 年末快照语义（存废沿时间链累积、罢废不自动复活、关系取最近一次归属、年代未明不混入）由 `vis/shared/entity_lifecycle.js` 与各前端 `utils/snapshot.js` 共同实现，两个前端必须保持一致。

时间分类规则（详见 `vis/docs/time-normalization.md`）：`exact` / `range` / `bounded` / `undated` / `pre_song` / `unresolved`。`bounded` 是模糊纪年的计算锚点，例如“元丰改制后”锚定 1082，不能冒充原文给出的精确年份或连续存续期。保留原始时间；月、闰月和日只用于年内排序与详情，不转公历月日。存储的 `NormalizedTimes` 可能早于当前解析规则，必须区分库内缓存与运行时解析结果，不能假定未定年项已经清零。

## 数据模型

以目标 SQLite 的实际 schema 和现行提取 prompt 为准，历史 `agent-v0612/database.py` 不能代表所有新字段。业务核心是四表，当前结果库另有 BuildRecords、MergeSources、NormalizedTimes、TimeNormalizationMetadata 等辅助表。

### 四表

- **Entities**：静态实体（`id`、`title`、`type`：`机构` 或 `官职`、`quotation`）。
- **Timepoints**：实体时间点（`entity_id`、`time`、`event`、`event_type`、`lifecycle_effect`、`prev_id`／`succ_id`、`attr_category`、`attr_officer_type`、`attr_grade`、`quotation`）。已有占位时间点在首次写真实时间时复用；不要伪造明确年月。
- **Relationships**：连接的是**时间点**不是实体。方向约定：`上下级机构` = 上级→下级；`编制隶属` = 机构→官职（可带 `staff_quota`/`staff_type`）；`前后演变` = 来源→后继；`统称与实例` = 统称→实例。
- **Citations**：主要挂在 Timepoints 或 Relationships 上（`target_table`、`target_id`、`citation`、`quotation`、`note`、`conflict_flag`）。实际库已有少量实体引用，读取和孤儿检查需兼容；新提取仍按 prompt 执行，不借兼容历史数据扩张提取规则。

三个分类轴必须分开：

- `event_type`：时间点发生了什么，取 `establish`、`restore`、`abolish`、`rename`、`reorganize`、`merge`、`split`、`incorporate`、`duty_transfer`、`affiliation_change`、`staffing_change`、`record`。
- `lifecycle_effect`：对当前实体存废的影响，取 `activate`、`preserve`、`deactivate`、`ignore`。
- `relation_type`：两个时间点如何连接。2026-09-10 本地主库仍是四大类；其中“前后演变”1670 条，不是全部关系数，也不是 timeline 中所有点的类型。主线点可来自 Timepoints，其他区域还展示关系与编制事件。

当前正式库尚无 `relation_subtype` 列；服务能兼容可选字段不等于数据库已迁移。改名、改置、合并、并入、分拆、析出、职掌移交等细分类别仍需用户确认，不得把讨论草案直接作为既定 schema。若实施细分，同步审查查询过滤、快照存废、前后端事件模型、修订白名单与基线指纹；职责移交不能无条件推导来源机构废止。

关系必须保留自身 quotation／citation 和来源条目，不用当前实体的整条原文代替关系证据。原文按出处、词条、字段结构化分块；quotation 按提取规范逐字保留 OCR 原字，不润色。纯简称／别称不新造制度实体或“统称与实例”关系，详见提取 prompt。

### BuildRecords

第五张追溯表，见上文“全量重生成与 BuildRecords”。分析或可视化脚本不应依赖它一定存在（历史两阶段管线的库没有此表）。有 BuildRecords 只证明存在构建记录，不代表史实、提取完整性或界面都已验收。

## 本地运行与发布

- 主服务默认 `127.0.0.1:8650`；本次核查的本地 8050 服务实际运行 `main` 目录的 `server.py`，并显式指定 ch1t12 两个数据源和 `chapter1t12`。后续以进程命令、监听端口和 API 为准，worktree 文件变化不会自动反映到另一个目录的服务。
- 从仓库根目录可用 `vis/ch1t12-design-vis/run.sh --host 127.0.0.1 --port 8050` 构建并启动；只在端口空闲或已明确安排替换原服务时执行。`python3 vis/ch1t12-design-vis/server.py --help` 可只读查看参数。
- 服务支持 `--entries-db`、`--dict-db`、`--dict-table`、`--revisions-db`、`--evidence-reviews-db`。并行测试使用独立端口和临时数据／旁路库，不能对共享正式库同时写入。
- `pnpm dev` 只启动 Python 并托管已有 `dist/`；`pnpm dev:vite` 才启动 Vite。当前 Vite 的 `/api` 代理指向 8650，不会自动跟随本地 8050。前端源码修改后需构建或使用正确的 Vite 开发地址，不能仅凭源码已修改声称页面已更新。
- 发布前核实服务器实际工作目录、Git 状态、systemd `ExecStart`、数据路径和待发布提交。用户要求服务器代码用 Git 管理；发布／同步应保留可维护源码，不能只剩 `dist/`。
- `deploy/song-site/` 的旧脚本不是当前发布正确性的保证：上传清单未包含现行 `evidence_review.py` 等完整源码依赖，需在部署任务中补齐并核查，不能直接运行。本次指南维护不代表已修复或已部署。
- 代码发布不覆盖正式结果库、辞典库、修订库和核验缓存。按任务验证 systemd、实际监听端口（部署模板为 8650）、`/api/health`、`/api/data`、版本／静态资源与数据库一致性。不要用丢弃草稿、提交或删除接口做“健康检查”。

## 验证方式

以下命令从仓库根目录执行，按改动范围选择；不再硬编码测试数量。纯文档修改核对路径、命令和 `git diff --check` 即可，不需要重建 `dist/`。

```bash
# 提取路线 Python 语法（不执行提取脚本）
python3 -m compileall -q agent-v0612 process/extract
# 可视化后端：含标准化、类别、主线服务契约和修订存储
python3 -m unittest discover -s vis/tests -p 'test_*.py'
# 引文核验：使用临时数据库和 mock
(cd vis/ch1t12-design-vis && python3 -m unittest test_evidence_review)
# 关系软删除（visualization/）：全部使用临时库，不触碰正式结果库
python3 -m unittest visualization.test_relationship_edits
# 完整前端工具与 renderer 测试
node --test vis/ch1t12-design-vis/src/utils/*.test.mjs vis/ch1t12-design-vis/src/renderers/*.test.mjs
# 前端构建
pnpm --dir vis/ch1t12-design-vis build
# 差异空白检查
git diff --check
```

`pnpm test` 当前只运行 `src/utils/*.test.mjs`，不包含单独的 renderer 测试；项目没有 `pnpm lint` 脚本，不要宣称运行了不存在的检查。修改 `vis/backend/` 后运行后端测试；修改共享存废语义时同时验证主线和 v2；修改模型或 renderer 时运行完整前端测试并构建。构建通过不等于浏览器布局验收。

结果库检查（优先对副本执行）：

```bash
sqlite3 -readonly data/database/song_bureaucracy_entries_ch1t12.db 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
sqlite3 -readonly data/database/song_bureaucracy_entries_ch1t12.db '.schema'
```

新增或删除数据后检查孤儿时间点、孤儿关系和孤儿引用。`database.py` 与 `ew.py` 连接时已启用 `PRAGMA foreign_keys = ON`，仍建议人工复核。

## 修改约定

- Git 恢复、目标文件提交和并行隔离规则见“开始工作与并行协作”。不得未经核对覆盖脏文件；不得擅自强制重置分支，或把其他任务的改动整体提交。
- 提取相关改动落在 `process/extract/`；可视化主线改动落在 `vis/ch1t12-design-vis/`；共享快照语义改动落在 `vis/shared/` 且须同步两个前端。历史目录用于追溯思路，不要同步修改。
- 关系必须明确方向，并为关系本身保存引用（quotation 必填）。
- 数据库改动先做文件级备份；破坏性调试用数据库的临时副本。
- 结果库一批一提交，备份文件不提交（`data/database/` 的 `before-*` 备份是本地安全网）。
- 不要手工编辑 `agent-v0612/records/` 下的批跑产物，除非任务明确针对生成物。

## 已知问题 / 注意事项

1. 各前端（v2 与 ch1t12-design-vis）的 `node_modules` 都是指向 legacy 项目的共享符号链接，**不要跑 `pnpm install`**；依赖变更用 `pnpm install --lockfile-only`。
2. `vis/README.md` 仍把 v2 称为当前前端，主前端 README 中也保留了旧“固定槽位”描述；出现矛盾时以本指南、当前源码及实际运行证据为准，不把旧边界恢复到代码中。
3. 2026-09-10 核查 ch11t12 源表为 605 条，已有 `extract_11t12_602_605.py` 及末条“州助教”的落库记录；旧“只到 521”已失效。这不等于全部条目逐项验收通过。
4. v2 的离线快照 JSON 需手动重跑 `vis/backend/export_visualization_data.py` 才会更新。
5. 历史提取 prompt 记录过 v0620 有条目未被 BuildRecords 覆盖；复查历史库时重新计算覆盖率，不把该旧记录当作现行 ch1t12 的审计结果。
6. 早期 `agent/parse_response.py` 是空实现，不属于当前路径。

## 版本演进

- 历史版本 `agent` → `agent_v0126` → `agent_v0211` → `agent_v0303`：单表方案到四表两阶段管线的演进，部分旧目录已不在当前工作区，需从 Git 历史追溯。
- `agent-v0612/`（2026-06）：v0303 的修复版两阶段 LLM 管线。
- `prompts/` 重生成路线（2026-06）：直接全量重建，引入 BuildRecords 追溯表。
- `process/extract/` 脚本路线（2026-07 起）：按提取 prompt 逐批写确定性脚本，累计库 ch1t7 → ch1t10 → ch1t12；同期完成 ch2t7 库与 1080 年元丰改制专项修复。
- 可视化由 `visualization/` 经历史 v1、`vis/song-bureaucracy-visualization-v2/` 演进到 `vis/ch1t12-design-vis/`（2026-08，SVG 驱动，当前主线）；历史版本不一定保留对应目录。

阅读历史文档时以版本号判断上下文；最终行为以 `process/extract/` 脚本、ch1t12 实际 schema 和 ch1t12-design-vis 源码为准。

更新本指南时标明核查日期，优先保留稳定的路径、数据契约和验证方法；计数、端口、提取进度、已完成项必须有当前证据。不要把其他 worktree 的未合入工作、讨论方案或模型判断写成主线事实。
