# Song Bureaucracy 工作指南与项目交接（AI 专用）

最后核查：2026-12-18，代码与架构以主目录 `main` 当前实现及 `doc/宋代官制可视化/03`–`13` 规范文档（含纯 V3 解耦 Schema 文档 `03_数据库字段_V3.md` 与 `13_全库抽取契约与多智能体闭环规范.md`）为准。代码入口统一不代表数据库已落盘提交或后台服务已自动重启。

## 一、工作范围与协作纪律

- **抽取问题先查提示词。** 遇到漏抽、错挂、实体误拆或误合等问题，先定位错误首次出现的阶段，对照原文、模型实际看到的提示词与上下文、工具反馈和提交结果。优先用同一批输入单独测试通用提示词调整，检查目标问题和相邻反例。若证据指向工具、数据或程序，再针对根因修改。避免为单一词条堆叠特判和校验。

- 开始执行 `pwd`、`git status --short --branch`、`git worktree list`，读取目标目录更具体的说明。历史路径、分支名称和旧回复不能代替当前源码、进程参数及数据库证据。
- 唯一代码维护入口为主目录 `main`。旧分支和工作区仅作回滚、对照；不要恢复旧的 hierarchy/timeline 分支分工，也不要假定已移除目录仍存在。
- 并行能节省时间或提高质量时使用 collaboration tools；明确目标、目录、可改文件和验收输出。同一文件或数据库不得由多代理同时写入，主代理负责核查整合。
- Codex 多智能体分工见 [项目工作流](doc/Codex多智能体工作流.md)。简单任务由主代理直接完成；跨模块或涉及历史含义、校订写入、抽取批次、发布的任务先读工作流。主代理按需派发，最多同时 3 个子代理，子代理不再分派。
- 按需先由 `song_architect` 确定接口、`song_historian` 独立判断证据，再按文件分给 `song_visual`、`song_services`、`song_extract`。高风险变更在最后一次改动后由未参与实现的 `song_auditor` 独立验收，阻断项修复后复验，缺少独立验收标待验。角色不可直接调用时按对应 `.codex/agents/*.toml` 传达指令。
- 子代理只用授权材料、隔离夹具、临时库与 mock，不操作业务库（含旁路库）、线上接口、真实模型任务或部署。主代理统一处理获授权的业务操作和回退；正式写入仍须满足下文的备份、核验与人工确认要求。
- 修改前必须有 Git 恢复点。目标文件干净且已保存在 `HEAD` 时记录该提交即可；脏文件先定向保存（如非破坏性 `git stash create` + `git update-ref refs/codex-backups/...`）。使用中文提交信息，不整体 `git add .`，保留无关改动和原暂存状态；禁止以 `git reset --hard` 或整目录清空方式恢复代码。
- 当前维护范围包括 `extraction_agent/`（含 `v2_clean/` 与 `v2_ablation/`）、必要的 `agent_framework/`、`tools/post_extraction/`、当前可视化与人机校订系统（`vis/frontend/`、`vis/backend/`、`vis/shared/`、`vis/tests/`）及 `source_linking/`。删除实验代码不授权删除数据、史料、报告、运行记录、设计资源或密钥。
- 未经用户明确授权，不运行 Playwright 或其他浏览器自动化。报告严格区分已实现、已自动化测试、已目视确认，不能把构建成功写成视觉验收。
- 密钥仅从本地环境或忽略文件（如 `extraction_agent/.env`）读取，严禁写入前端、Git、构建产物或日志。

## 二、代码、服务与数据边界（2026-12-18 现状）

| 路径 | 用途 |
| --- | --- |
| `extraction_agent/`、`.agents/skills/song-historiography-extract/` | V1 两阶段交互抽取、`v2_clean/`（V2 解耦式并行批抽 → 全局 ER → 物化 → Stage 5 冲突裁决）与 `v2_ablation/`；纯 V3 解耦抽取工作流（三阶段史官子代理 + 确定性编译校验脚本，不兼容旧 V2 语法） |
| `tools/post_extraction/` | 独立补取、存废重判（`rejudge_event_types.py`）、原子操作与机构演变批判、关系去重及复核 |
| `agent_framework/` | 抽取客户端必要依赖 |
| `vis/frontend/` | Vue/SVG 前端：AI 混合动态查询栏（`DynamicQueryBar.vue`）、主画布（层级/编制视图）、单机构稳态沿革画布（`src/institution_evolution/track_view/`，含 `row_packing.js` 带内紧凑合行与 `#16/#17` B2 淡花青托屉、官/吏双色双环起徽、`#24a/b` 员额过渡方案 A、四层同构时间不确定性语法、职事/编制双独立悬停及 `data_checker.js` `R1–R16` 检核器）、多源史料与 `ScribeAgent` 侧栏（`SourceEvidenceSidebar.vue`、`RevisionAgentPanel.vue`、`DictionaryParallelReader.vue`、`CbdbOfficePanel.vue`）及构建/几何审计脚本（`scripts/`） |
| `vis/backend/`、`vis/shared/` | Python 数据服务：V2 载荷组装与**纯 V3 解耦栈**（`v3_schema.py`、`v3_payload_builder.py`、`v3_evolution_evidence.py`、`v3_revision_store.py`、`v3_agent_adapter.py`，通过 `detect_schema_version` 自动分派）、原子修订存储（`revision_store.py`）、史官代理与写前沙盒预检（`revision_agent.py`）、体例与纪年感知一手古籍 RAG（`ancient_rag.py`）、会话与检核结案记忆（`agent_memory.py`）、AI 动态查询编译（`query_planner.py`）、辞典核对与页码 OCR、引文核验、历法规范化与共享存废语义 |
| `vis/tests/` | 可视化后端（含 V2 与 V3 解耦 Schema / 修订 / 代理契约）、`ScribeAgent`、古籍 RAG、查询编译及服务契约全部 Python 单元测试 |
| `source_linking/` | 右栏引文回显原文关联、证据定位查询及测试 |
| `data/`、`doc/`、`vis/resources/`、`vis/reports/` | 古籍史料语料（《宋史》《宋会要辑稿》修订版等）、形式化规范与设计文档（`doc/宋代官制可视化/`）、研究材料；严禁当作构建残余删除 |

### 服务启动与数据库隔离保护
- 使用仓库根目录 `./start_vis_server.sh` 启动系统（当前线上 V2 正式验证实例运行于端口 `8155`，保持原有 V2 数据与静态包不动；纯 V3 试点预览实例运行于端口 `8160`，挂载 `output/v7_full_extract/pilot/ch03_04_sansi_v3_pro_clean/cluster.db` 并实时加载 `vis/frontend/dist/`；必须核实进程实际端口、工作目录和挂载库路径）。
- 因 GPT 接口额度临时切换，`start_vis_server.sh` 当前默认导出 `SONG_PHASE_LLM_MODEL=deepseek-chat` 与 `SONG_AGENT_LLM_PROVIDER=deepseek`（密钥读取自 `extraction_agent/.env`，可通过环境变量切回 OpenAI / `SUB2API`）。
- **当前 V2 主工作区数据（`start_vis_server.sh` 默认优先加载）**：
  - V2 主工作库：`output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.db`
  - 旁路修订草稿库：`output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.revisions.db`（回滚检查点 `*.latest-rollback.db` 必须保留，与 Git 恢复点不是同一种备份）
  - 旁路会话、史学记忆与 `R1–R16` 结案台账库：`output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.agent-memory.db`
  - 引文核验缓存库：`output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.evidence-reviews.db`
  - 一手古籍 RAG 只读旁路索引库：`data/runtime/historical_sources_rag.db`（可通过 `SONG_ANCIENT_RAG_DB` 覆写）
- **严禁写入或破坏的只读保护基线**：
  1. **Case Study 零校订原始基线库**：`output/v2_clean/full_ch1t12_v2_final/case_study_baseline/song_bureaucracy_v2.baseline_before_curation.db`（`0444` 只读封存，专供论文精校前后 Before/After 对比，严禁修改或覆盖）；
  2. **旧版 V1 正式结果库**：`/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db`（及默认 `8150` 端口对照实例）；
  3. **辞典库与右栏原文关联库**：`/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db`（表 `chapter1t12`）与 `/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/source_linking/.runtime/expanded-1020.db`。
- 任何数据库正式写入前必须通过 SQLite 在线备份接口建立一致性文件级备份（勿直接裸拷主文件漏掉 WAL）。破坏性调试只对临时副本执行，严禁对工作主库或只读基线库调用清表逻辑。

## 三、视图定位与历史证据语义

- **三视图协同与路由**：当前核心视图为**层级（`hierarchy`）**、**编制（`composition`）**和**单机构沿革（`institution-evolution`）**。机构沿革经 `BureaucracyCanvas.vue` 的 `enterInstitutionEvolutionView` 进入 `/institution-evolution/evolution.html` iframe（由 Vite 多入口与 `src/institution_evolution/` 构建，支持 `?view=institution-evolution&entity=<机构ID>` 并兼容旧 `?view=sansi` 别名）；旧官职独立四层演变页已下线，`?view=evolution&entity=<官职ID>` 安全回退至层级视图并保留选中实体。
- **三视图对称衔接 `ScribeAgent`**：层级与编制视图左栏详情（机构、官职、树连线、关系条带）及沿革视图检核单/事件均接通一键 **「史官核查」** 与右侧共享 `SourceEvidenceSidebar`；草稿态（`applyPreview`）与正式态、`CheckerAdjudications` 结案态均须同步验证，不得用正式响应覆盖未提交草稿。
- **结构与布局边界**：官职通过编制归属（`机构 → 官职`）关联机构，绝不能冒充下属机构；五大门类与虚拟“制度分组”导航容器不冒充历史统属关系；图形宽高不自动代表规模、员额或确切存续；空间避让（层级逐层真实右轮廓避让、沿革稳态时间片 $S_k$ 与膨胀交界缝 $\Delta_k$ 端口流）严格基于真实几何，严禁为特定机构或年份硬编码像素偏移。
- **认识论与引文红线**：
  - 精确纪年（`exact`）、模糊区间锚点（`bounded`）、原文未载（`⊥`）、解析失败、证据冲突与模型判断必须严格区分；保留原始纪年、年号、帝号及来源，不把 `bounded` 计算锚点当作精确发生年。
  - **缺少记录 ≠ 罢废；治所相同 ≠ 隶属或演变；静态首次见存（`attest`）≠ 始设或改隶**。
  - 关系边必须保留自身引文、出处及来源记录，不能用主体整条原文代替关系证据；引文 100% 逐字保存，不为润色或高亮篡改原字；新增《宋史》/《宋会要》引文必须经会话内 `read_ancient_passage` 真实原文逐字校验（`ANCIENT_QUOTE_UNGROUNDED`）。
  - 模型核验与 `ScribeAgent` 提案均为待审意见，不自动越过人类确认直写正式库；单元测试一律使用 mock，不为健康检查触发真实外部模型调用或写接口。

## 四、V2 / V3 数据 Schema 与写入边界

V2 正式库以 [03_数据库字段.md](doc/宋代官制可视化/03_数据库字段.md) 为准，纯 V3 解耦试点库以 [03_数据库字段_V3.md](doc/宋代官制可视化/03_数据库字段_V3.md) 为准（`TimeExpressions` / `EntityStates` / `Relations` / `Duties` 解耦，后端按 `SchemaMeta.schema_version` 自动分派，V3 不背负 V2 旧语法），不把旧 V1 的 `TimelineEvents` 或 30 细类旧文档当作现状：

- **V2 10+1 表单一权威真源架构**：
  - **4 张一等事实与证据原子基表**（`RevisionStore` 与 `ScribeAgent` 显式编辑的 $4 \times 3 = 12$ 原子原语）：`Entities`（机构 $V_I$ / 官职 $V_O$）、`Timepoints`（时序状态点）、`Relationships`（连接两端时间点：上下级机构为 `上级 → 下级`，编制隶属为 `机构 → 官职`，前后演变为 `来源 → 后继`，兼管为 `兼管方 → 被兼管方`）、`Citations`（逐字引文）。
  - **6 张确定性派生与辅助表**（由 `RevisionStore` 自动联动维护一致性）：`Events`（同次复合历史变革的一等分组 `event_id`）、`NormalizedTimes`（与 `Timepoints` 严格 1:1 历法换算与精度源）、`AtomicOperations`（**四轴五类原子操作与 25 细类唯一权威源**）、`EntityAliases`、`Duties / DutyAssignments / DutyEvolutions`（职事层 $V_D, E_D$）、`DataConflicts`（冲突共存台账），另附 `SchemaMeta`。
- **正交分类轴**：`Timepoints.lifecycle_effect`（存续副作用）、`Relationships.relation_type / edge_action` 与 `AtomicOperations`（四轴 25 细类）职责正交；两机构均续存下的局部职责划拨归职事移交（`#15a`），绝不能无条件推导原机构废止。
- **双终态与零静默丢证写入门禁**：
  - `/api/revisions/*` 与 `ScribeAgent` 的 `propose_revision` 仅写入旁路草稿库（`*.revisions.db`），须通过 `R1–R16` 写前沙盒零回归预检、引文零丢失守恒（`PROVENANCE_REMAINING`：删记录前必须先显式无损迁移或显式删除其 `Citations`）与古籍引文逐字防伪校验，并经人类确认；仅显式调用 `commit` / `rollback` 方可写主工作库（提交时强制校验外键、标准化时间 1:1 双射、层级无环及七张事实表零孤儿引文 + `AtomicOperations` 孤儿非增）。
  - 查尽辞典与古籍库确属史料缺载、同年先后月日未载或异说并存时，通过 `propose_adjudication` 写入旁路 `*.agent-memory.db` 的 `CheckerAdjudications` 表，严禁篡改史料表或编造日期。

## 五、验证与构建命令

从仓库根目录按改动范围选择执行（不能把任何测试目标指向正式库或只读基线库）：

```bash
python3 -m compileall -q extraction_agent agent_framework tools/post_extraction source_linking vis/backend vis/tests
bash -n extraction_agent/start_extraction.sh start_vis_server.sh vis/frontend/start_frontend.sh
python3 -m unittest discover -s extraction_agent -p 'test_*.py'
python3 -m unittest discover -s tools/post_extraction -p 'test_*.py'
python3 -m unittest discover -s vis/tests -p 'test_*.py'
python3 -m unittest discover -s source_linking/tests -p 'test_*.py'
# 运行全部前端与共享模块 Node 单测（当前共 1,354 项）
find vis/frontend/tests vis/shared -name '*.test.mjs' -print0 | xargs -0 node --test
# 沿革几何无穿模/端口守恒审计（修改 track_view 时必跑，离线 53 样例 / 159 场景）
node vis/frontend/scripts/audit_evolution_geometry.mjs --fixtures
# 前端生产构建（若当前 shell 无全局 pnpm，直接使用本地 vite 二进制）
(cd vis/frontend && ./node_modules/.bin/vite build)
git diff --check
```

没有 `pnpm lint`，不要声称运行不存在的检查；纯文档修改核对路径、命令与 `git diff --check` 即可，无需构建；不要盲目执行 `pnpm install` 或改动锁文件。

---

## 六、IEEE VIS 论文定位、项目进度与摘要写作交接（供 GPT / AI 撰写论文使用）

本节汇总截至 2026-12-10 已讨论定型的论文框架、学术文献坐标与全部已落地量化事实，供 GPT 直接撰写 **Abstract / Introduction / 贡献定位**。

### 6.1 核心研究动机（Core Motivation）与未定项红线
1. **核心研究动机（已定稿）**：
   - *历史制度复杂性*：两宋三百余年（960–1279，历经宋初集权、元丰改制、崇宁政和变制、南渡省并）官僚体系经历了密集的机构分合、跨层改隶、职事移交与官额调整。
   - *线性文献的碎片化瓶颈*：传统政书（《宋会要辑稿》）、正史（《宋史·职官志》）与《中国历代官制大辞典·宋代卷》均受限于线性词目分条体例，机构的纵向统属、内部编制与百年沿革被打散在数千独立条目中，研究者极难跨文本拼合全局横截面格局与连续演变轨迹。
   - *LLM 时序建图的可靠性鸿沟*：LLM 虽能将线性辞典抽取为大规模时序知识图谱，但史料天然的纪年/员额缺省（约 44% 机构无明确设废起止年、约 2/3 官职无确定数字员额）以及**跨词条合流后涌现的全局拓扑冲突**（官职误作上级机构、并列双上级错位、隐含隶属漏抽）潜伏在表级数据中会严重误导下游分析；而无约束自动修复又面临编造史实（幻觉）与破坏级联拓扑不变量的双重风险。
2. **未定项硬约束**：**论文具体的 `Task Abstraction` 与 `Design Requirements` 尚未最终定稿**——撰写摘要（Abstract）或导言草案时，**严禁自行预设或绑死固定的 `T1–T6` / `DR1–DR6` 编号列表**。

### 6.2 单篇完整可视分析系统定位与三大咬合贡献
- **投稿定位**：**IEEE VIS（TVCG / Visual Analytics & Digital Humanities）**，确定**合为 1 篇不拆分**——以“多尺度制度史探索 × 三视图对称视觉拓扑排错 × `ScribeAgent` 就地溯源考证与神经符号沙盒精校”构成首尾咬合的单一闭环（规避单投分析被质疑数据不可信、或单投精校丢失宏观发现入口的软肋）。
- **三大核心贡献**：
  1. **保溯源多层时序图模型与四轴 25 细类正交演变本体**（详见 `09_官制演变建模与视觉编码规范.md`）：
     - 单刻异构有向图 $G(t) = (V_I, V_O, V_D, E_H, E_S, E_D, \ell_t)$ 与跨刻有据演替边 $E_T$；任一历史变革建模为同步图状态转移 $(I_V, D_V, I_E, D_E, U)$ 在**四个正交轴、五类原子算子**上的投影（结合有据承继二分图连通分量 $(m,n,p)$ 与入/出双视角邻接差分完备划分），确定性导出 **25 项单轴正交细类**（严禁把四轴名称写错）：
       - **轴 A · 实体演替**（$V_I, V_O, E_T$）：`Add / Remove`（#1 设置、#2 罢废）与 `Transform(S, T, M)`（仅连有史料依据的承继对 $M$：#3 机构改置、#4 分出独立机构、#5 整拆为新机构、#6 职位分拆、#7 并入既有机构、#8 合成新机构、#9 职位合并）；
       - **轴 B · 层级变动**（$E_H$）：`Attach / Detach`（#10 划为下属、#11 转为独立、#12 改隶、#13a 多头统属增减 / #13b 机构兼管建立与解除；*母机构新设直属下级正交分解为同事件 `#1 + #10` 由父外框扩宽包裹，不画跨轨流带*）；
       - **轴 C · 权责配置**（$E_S, E_D$）：`Assign / Revoke`（#14 机构职事增减、#15a/b 机构职事移交与共掌、#16/#17 官职职事、#18 增置职位、#19 省罢职位、#20a/b 官职兼领与兼任、#21 官职归属变更）；
       - **轴 D · 属性变更**（$\ell$）：`UpdateAttr(x, k)`（#22 机构改名、#23 官职改称、#24 员额增减［含 `24a` 定额数值变化与 `24b` 无常员↔立定额］、#25 品级与性质类别变更［含 `25a` 品级与 `25b` 性质］，主体色带不断裂）；另附正交存续态 `名存实废` 与证据精度态 $\varepsilon \in \{\text{exact}, \text{bounded}, \bot\}$。
  2. **横截面 × 纵轴互补的多尺度协同视觉设计**（详见 `04`、`07`、`08`、`10` 规范文档）：
     - *混合动态查询入口*：外层 AI 编译可审计 `QuerySpec` 与按需动态控件 + 内层 `<100ms` 传统动态查询滑块微调，配合支持宋代闰月次序与双截面对比的全局帝号时间轴。
     - *横截面 `层级视图` 与 `编制视图`*：针对分支中位数 2 vs. 后苑作 82 / 三司 53 的极端极化扁平树，结合五大门类+虚拟制度分组、**变化感知的同行错层叠牌折叠**（`minRun=2`、代表名与底沿 `等N` 墨印分离、展开态横梁 `收起 N` 胶囊不占兄弟列）、**逐层真实右轮廓避让**、跨步**朱红撤销虚影**、机构内嵌官/吏员额胶囊书脊，以及**四级存续确定性视觉编码**（确切深实线 / 模糊深虚线 / 末次记载 30 年内且未跨 1082 元丰改制与 1127 南渡 55% 半淡线 / 弱推定 20% 很淡线）。
     - *纵轴 `单机构稳态时间片沿革视图`*：有界聚焦子图提取 $V_I(v^*)$（前景参演带 $V_{\text{actor}}$ 与纯外部淡石青父框 $V_{\text{frame}}$ 严格差集）；时间轴交替划分为严格水平平直的**稳态时间片 $S_k$** 与独占全部拓扑流转的**膨胀交界缝 $\Delta_k$**；交界缝采用**端口总高守恒切分（Port-Flow）**与两端零斜率三次 Hermite 样条（含 `#4` 顶侧等宽敞口析出与跨带花青职事脉线平行交接）；因果局部求高 + 12 倍防穿带惩罚的泳道交叉最小化（$n \le 7$ 全排列精确搜索，$n > 7$ 2-opt）；针对 `三司(53)` 等大型枢纽设计**按对外改隶去向折叠的三层聚合与原位一次全展**；配套具有四阶段形式化结构完备性证明的 **`R1–R16` 绘前可绘制性不变量**与三层朱砂原位矛盾警示。
     - *三维对称视觉拓扑排错*：层级视图暴露横向孤儿根与错挂；编制视图暴露官职误作机构与漏挂员额；沿革视图暴露存续截断、跨年双上级“深 V 跳变”与隐含隶属缺失。
  3. **三视图对称的史官代理闭环（`ScribeAgent` + 体例感知一手古籍 RAG + 写前沙盒门控）**（详见 `11_溯源校订代理与人机协同工作流.md`）：
     - *命名内涵*：弃用 `ProvAgent`、`ChronoCurator`、`CuraAgent`，定名 **`ScribeAgent`（史官代理）**——`Scribe`（古代史官/校勘官）同时统摄**典章考据问答（Historical Inquiry / Q&A）**与**原典对校精校（Provenance-Grounded Curation）**，严禁将其窄化为仅改数据的表单工具。
     - *对标 `PROVA-GT`（IEEE VIS 2026）的 4 大原创突破*：① **`R1–R16` 写前沙盒神经符号门控**（临时副本库物化自动拦截回归与级联拓扑漂移；`#1860 左藏库` 真实会话后台自动拦截并迫使模型自纠 **14 次** 违规草稿达成零回归，而非纯靠人工肉眼审卡）；② **历史认识论双终态契约（`propose_revision` 四表 12 原语原子修订 vs. `propose_adjudication` 史料未载/月日未载/异说并存合法结案）+ 引文零丢失守恒（`PROVENANCE_REMAINING`）**；③ **二次辞典（含扫描页 OCR 对照 + CBDB 任官）→ 一手正史体例/纪年感知古籍 RAG + 写前逐字引文防伪（`ANCIENT_QUOTE_UNGROUNDED`）**；④ **三视图对称视觉排错触发与实时联动重绘**。
- **9 页正文推荐配比**：Intro & Related Work `~1.5 页`；领域建模与数据底座 `~1.2 页`（**V2 离线 KGC 管线严控在 `0.4–0.5 页`**，仅作标准先抽后融构建交代，**正文不做 V1 vs. V2 离线 NLP 抽取消融**，黄金集消融放补充材料）；多尺度三视图视觉与布局算法 `~3.0 页`（重头在单机构稳态沿革图）；`ScribeAgent` + 古籍 RAG + 沙盒门控 `~1.3 页`；Case Studies（Case 1 三视图联动解析元丰改制 / 三司 6 阶段与 53 属司 9 去向分流；Case 2 `#1860 左藏库` 等视觉发现异常→查《宋史》《会要》→沙盒 14 次拦截自纠→Before/After 拓扑修复）与专家评估 `~2.0 页`（已有 `02_复杂case.md` 12 个标杆复杂案例储备）。

### 6.3 真实量化指标、文献坐标红线与英文摘要（Abstract）写作规范
- **已核实真实量化指标（写摘要与正文严格以此为准）**：
  - V2 零校订基线图谱（《中国历代官制大辞典·宋代卷》全 12 编）：`Entities` **10,009**（较 V1 `+40%`，同名重复从 36 组清零至 **0 组**）、`Timepoints` **46,654**、`Relationships` **12,816**、`AtomicOperations` **8,082**（25 细类）、逐字 `Citations` **92,209**。
  - 一手古籍体例感知 RAG 旁路库（`historical_sources_rag.db`）：**44,614** 条结构化段落——修订版《宋会要辑稿》职官全 79 卷（19,778）、食货全 70 卷（14,320）、选举 34 卷（5,712）、仪制 13 卷（2,326）；《宋史》职官志 12 卷（1,182）、食货志 14 卷（939）、选举志 6 卷（357）。**卷内年号继承状态机**为 **24,623** 条省年号记事还原年份区间（全库 **36,376** 条带年份段落，原文不改一字）。
  - `ScribeAgent` 工具规模：**8 个只读溯源与检核工具 + 2 个双终态人工确认工具**；自动化测试前端/共享 **`1,354 / 1,354`**、后端 **`290 / 290`**、离线沿革几何审计 **`53 / 53`（159 场景）** 全通过。
- **相关工作坐标与引用避坑红线**：
  - *历史 VA*：*LiberRoad* (TVCG'23)、*ScrollTimes* (TVCG'24)、*CareerLens* (TVCG'21)、*TimeScape* (TVCG'26) —— 本工作聚焦国家机构制度拓扑、编制与职能演替而非个体仕途或器物流传；
  - *动态层级与渐进折叠*：*SplitStreams* (TVCG'20，最核心视觉参照)、*OntoPlot* (TVCG'19)、*Un/foldables* (CGF'25) —— 本工作正交分离四轴语义、提出大型枢纽按改隶去向三层聚合及带完备性证明的 `R1–R16` 可绘制性不变量；
  - *不确定性与智能体溯源核验*：*Visual Reasoning for Uncertainty* (TVCG'22)、*PROVA-GT* (VIS'26)、*Story Ribbons* (TVCG'25)；LLM-KGC 对照 Pan et al. (*TKDE'24*, `arXiv:2306.08302` Section 3 Fig. 6/7 `Synergized LLMs + KGs`)、Bian (*Oct 2025*, `arXiv:2510.20345` Section 3–5 本体→抽取→融合框架，对齐 *EDC* EMNLP'24 / *AutoSchemaKG* ACL'25 解耦先抽后融路线；**严禁编造称 `arXiv:2510.20345` 设有早期 V1 在线耦合增量查库章节**）。
- **英文摘要（Abstract）五步骨架（建议 160–220 词）与标准术语**：
  1. *Motivation*：跨世纪古代官僚制度演变研究需同时把握横截面统属/编制与历时机构分合流转，但传统政书与官制辞典的线性分条体例将这些时空关联打散在数千条目中。
  2. *Bottleneck*：LLM 虽能从线性辞典构建大规模时序知识图谱，但史料缺省纪年与跨词条合流后涌现的全局拓扑冲突极易潜伏于表级数据误导分析，而无约束自动修复又面临幻觉编造与级联拓扑破坏风险。
  3. *Unified Approach*：提出 `[SystemName]`，一套面向宋代官制演变的可靠性感知多视图可视分析系统，在同一闭环中融合多尺度制度探索与就地溯源考证及受控精校（`in-situ provenance-grounded inquiry and curation`）。
  4. *Visual & Agentic Mechanisms*：基于包含机构、官职、职事与四轴 25 细类正交原子操作（`four-axis orthogonal atomic operations across entity succession, hierarchy shift, mandate/staffing allocation, and attribute update`）的多层时序知识图谱（`provenance-grounded multi-layer Temporal Knowledge Graph`），协同设计 AI 混合动态查询（`hybrid AI-compiled and direct-manipulation dynamic query`）、层级视图（`Hierarchy View` with change-aware stacked-card folding and abolition ghosts）、编制视图（`Staffing Composition View`）与单机构稳态时间片沿革视图（`steady-state time-slice Institution Evolution View` with nested parent frames, height-conserving port flows, destination-grouped three-tier hub aggregation, and four-level persistence uncertainty encoding），支撑横截面×纵轴探索并从三维暴露隐含拓扑与边界异常；嵌入史官代理 **`ScribeAgent`** 连接二次辞典与体例/纪年感知一手古籍 RAG（`structure- and chronology-aware primary-source RAG` over *Song Shi* and *Song Huiyao Jigao* with an intra-volume reign-inheritance state machine），经基于可绘制性不变量 `R1–R16` 的写前神经符号沙盒门控（`pre-flight neuro-symbolic sandbox gate`）、逐字引文防伪与零静默丢证守恒（`verbatim quote grounding and zero-silent-loss provenance conservation`）及认识论双终态契约（`epistemic dual-terminal contract`），在人类学者确认下保障高可信考据问答、零回归图谱修订与三视图实时联动重绘。
  5. *Validation*：基于涵盖两宋三百余年超万实体与九万引文的时序图谱，通过深度制度史探索与多源考证精校案例（如三司财政体系重构与左藏库闭环修复）及领域专家评估验证有效性。
