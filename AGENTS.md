# Song Bureaucracy 工作指南

最后核查：2026-11-09，代码以主目录 `main` 的当前实现为准。代码入口统一不代表数据库迁移或服务已重启。

## 工作范围与协作

- 开始执行 `pwd`、`git status --short --branch`、`git worktree list`，读取目标目录更具体的说明。历史路径、分支名称和旧回复不能代替当前源码、进程参数及数据库证据。
- 唯一代码维护入口为主目录 `main`。旧分支和工作区仅作回滚、对照；不要恢复旧的 hierarchy/timeline 分支分工，也不要假定已移除目录仍存在。
- 并行能节省时间或提高质量时使用 collaboration tools；明确目标、目录、可改文件和验收输出。同一文件或数据库不得由多代理同时写入，主代理负责核查整合。
- 修改前必须有 Git 恢复点。目标文件干净且已保存在 HEAD 时记录该提交即可；脏文件先定向保存。使用中文提交信息，不整体 `git add .`，保留无关改动和原暂存状态。
- 当前范围是 `extraction_agent/` 及必要的 `agent_framework/`、当前可视化系统与 `source_linking/`。删除实验代码不授权删除数据、史料、报告、运行记录、设计资源或密钥。
- 未经用户明确授权，不运行 Playwright 或其他浏览器自动化。报告区分已实现、已测试、已目视确认，不能把构建成功写成视觉验收。

## 代码与数据入口

| 路径 | 用途 |
| --- | --- |
| `extraction_agent/` | 两阶段抽取、提示词和测试 |
| `tools/post_extraction/` | 独立补取、存废重判、关系复核、候选缓存与应用 |
| `agent_framework/` | 抽取客户端必要依赖 |
| `vis/frontend/` | 当前 Vue/SVG 前端、机构沿革画布与实时沿革构建脚本 |
| `vis/backend/`、`vis/shared/` | 当前 Python 数据服务、人工修订、证据核验、数据规范化与共享存废语义 |
| `vis/tests/` | 可视化后端及服务契约全部 Python 单元测试 |
| `source_linking/` | 原文关联、证据查询及测试 |
| `data/`、`doc/`、`vis/resources/`、`vis/reports/` | 数据、史料、设计与研究材料；不作为可随意删除的构建残余 |

从主目录使用 `./start_vis_server.sh` 启动当前系统；参数与行为以实际脚本为准。必须核实进程实际路径、端口、加载的词典和结果库。

唯一正式结果库仍为 `/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db`。主目录及其他工作区同名库不是主库，不修改。原文关联库仍为 `/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/source_linking/.runtime/expanded-1020.db`。本次仅整理代码，不迁移或清理这些路径。

数据库写入前必须有一致性文件级备份。运行中的 SQLite 使用在线备份接口，不直接复制主文件漏掉 WAL。修订服务已有的 `latest-rollback` 检查点应保留；它与 Git 恢复点不是同一种备份。破坏性调试只对临时副本执行，禁止对正式库调用清表逻辑。

## 视图定位与证据语义

- 当前视图是层级、编制和沿革。机构沿革按钮经 `BureaucracyCanvas.vue` 的 `enterInstitutionEvolutionView` 进入 `/institution-evolution/evolution.html` iframe（由 Vite 多入口 `institution-evolution/evolution.html` 与 `src/institution_evolution/` 构建，支持 `?view=institution-evolution&entity=<机构ID>` 并兼容旧 `?view=sansi` 别名）；官职独立四层演变页已下线，旧官职 `?view=evolution&entity=<官职ID>` 链接安全回退至层级视图并保留选中实体。
- 沿革 iframe 的模型、绘制、数据生成分别检查 `src/institution_evolution/` 与 `scripts/` 及服务入口；草稿和正式态都要验证，不能用正式响应覆盖草稿。
- 官职通过编制归属关联机构，不能冒充下属机构。虚拟分组和布局容器不冒充历史关系；图形宽高不自动代表规模、员额或确切存续。
- 时间范围、计算锚点、原文未载、解析失败、证据冲突与模型判断必须区分。保留原始纪年、年号、帝号及来源；不把 `bounded` 计算锚点当作精确发生年。
- 缺少记录不等于罢废；地点相同不等于隶属；首次见存不等于始设。关系必须保留自身引文、出处及来源记录，不能用主体的整条原文代替关系证据。
- 引文逐字保存，不为润色或高亮改写原文。引用核验是模型意见，不自动批准修改。测试用 mock，不能为健康检查触发真实模型调用。
- 保留现有设计素材、字体、线条和交互语汇；事件选择与主动前往该年区分。空间避让基于真实几何，不为某个机构或年份硬编码空隙。

## 数据与写入边界

以实际 schema 为准，不把旧文档中的计数或字段限制当作现状。

- 核心表 `Entities`、`Timepoints`、`Relationships`、`Citations`；关系连接时间点。机构层级为上级→下级，编制归属为机构→官职，前后演变为来源→后继。
- `event_type`、`lifecycle_effect`、`relation_type` 是不同分类轴。职责移交不能无条件推导机构废止。兼容读取某个字段不等于正式库已完成迁移。
- `TimelineEvents`、构建来源与原文关联等辅助表由当前 schema 和代码决定。存在记录不代表其内容已人工确认；草稿、模型核验缓存和正式事实分开处理。
- `/api/revisions/*` 的草稿写入旁路库，显式提交／恢复可写正式库；删除最新修订不是普通撤回。不得用这些写接口做健康检查。
- 保存修改理由和证据，使用事务与基线检查。新增或删除数据后检查孤儿时间点、关系、引用及 SQLite 完整性。
- 密钥仅从本地环境或忽略文件读取，不放前端、Git、构建产物或日志。

## 抽取与验证

`extraction_agent/` 自带提示词、数据库操作和批跑入口。独立旧补取位于 `tools/post_extraction/`，不接入两阶段入口；其 `--llm-helper` 动态加载 `tools/post_extraction/rejudge_event_types.py`，该模块还依赖当前证据服务，不能作为旧工具误删。默认输出及环境变量见其 README 和 config；不能把测试目标指向正式主库。

从仓库根目录按改动范围选择：

```bash
python3 -m compileall -q extraction_agent agent_framework tools/post_extraction source_linking vis/backend
bash -n extraction_agent/start_extraction.sh start_vis_server.sh vis/frontend/start_frontend.sh
python3 -m unittest discover -s extraction_agent -p 'test_*.py'
python3 -m unittest discover -s tools/post_extraction -p 'test_*.py'
python3 -m unittest discover -s vis/tests -p 'test_*.py'
python3 -m unittest discover -s source_linking/tests -p 'test_*.py'
# 发现当前主系统和共享模块中的所有 Node 测试，避免遗漏新增目录
find vis/frontend/tests vis/shared -name '*.test.mjs' -print0 | xargs -0 node --test
pnpm --dir vis/frontend build
git diff --check
```

`pnpm test` 覆盖 `vis/frontend/tests/`（含 `app/`、`domain/`、`layout/`、`state/`、`panels/`、`institution_evolution/` 和 `scripts/`）全部前端测试；共享模块另外运行 `node --test vis/shared/*.test.mjs`。没有 `pnpm lint`，不要声称运行不存在的检查。纯文档修改核对路径、命令与差异即可，不需要构建。依赖必须核实当前 `node_modules` 路径，不依赖已删除实验目录；不要盲目重装依赖或执行 `pnpm install`，依赖变更另行检查锁文件及任务授权。

发布前核实源码、工作目录、服务参数和版本。代码发布不能覆盖正式数据库、词典、修订库、证据缓存或原文关联库。恢复方法见根 README；禁止以 `git reset --hard` 或整目录清空方式恢复代码。
