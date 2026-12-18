# 宋代官制：抽取与可视化

维护基线：2026-12-18。当前代码统一维护在主目录的 `main` 分支；旧工作区保留对照数据及恢复用途。

## 保留的系统

- `tools/post_extraction/`：后处理工具（增量补取、存废重判、关系复核及候选应用），不接入两阶段主流程。
- [抽取管线](extraction_agent/README.md) 与 `.agents/skills/song-historiography-extract/`：V1/V2 抽取入口与最新纯 V3 解耦多智能体抽取工作流（三阶段史官子代理 + 确定性编译校验脚本，Schema 规范见 `doc/宋代官制可视化/03_数据库字段_V3.md` 与 `13_全库抽取契约与多智能体闭环规范.md`）。
- `vis/frontend/`：当前层级、编制、单机构稳态沿革（`track_view` 含紧凑合行、B2 托屉、官/吏双色双环起徽、员额方案 A 与四层同构时间不确定性语法）及 `ScribeAgent` 人工校订前端系统。
- `vis/backend/`、`vis/shared/`、`vis/tests/`：当前可视化 Python 服务端（支持 V2 与纯 V3 解耦栈自动分派、原子修订、古籍 RAG、引文核验）、共享存废语义与全部 Python 测试。
- `source_linking/`：原文关联与证据服务。
- `data/`、史料、设计资源、报告及运行记录继续保留。移除旧代码不等于删除历史数据。

旧抽取版本、逐批脚本和独立实验系统不再是维护入口；历史文档中的目录与命令必须先核对是否仍存在。

## 启动与数据

从主目录运行 `./start_vis_server.sh`。该入口显式使用现有正式数据路径；端口、构建及可覆盖参数以脚本和 `--help` 为准。启动前确认端口与现有服务，不能并行抢占端口或未经安排替换运行中的服务。

当前常用启动实例与数据选择规则（详见 [启动脚本](start_vis_server.sh) 与 [项目指南](AGENTS.md)）：

- **V2 正式全量工作区（`SONG_PORT=8155`）**：加载 `output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.db`；
- **纯 V3 试点实时预览（`SONG_PORT=8160`）**：显式传入 `SONG_ENTRIES_DB=output/v7_full_extract/pilot/ch03_04_sansi_v3_pro_clean/cluster.db`，加载最新构建的 `vis/frontend/dist/`，由后端按 `SchemaMeta.schema_version = 3` 自动分派至 V3 解耦读写栈；
- **V1 历史对照入口（`SONG_PORT=8150`）**：加载 `SONG_DATA_ROOT`（默认 `~/.codex/worktrees/e77f/song-bureaucracy`）下的 `data/database/song_bureaucracy_entries_ch1t12.db`；
- 显式指定的 `SONG_ENTRIES_DB` 优先。缺库时停止启动，不跨版本回退。草稿、会话、核验记录及回滚副本随工作库独立保存。
- V3 试点或分批产物不会自动取代正式工作库。恢复与写入边界见 [项目指南](AGENTS.md)。

原文关联库暂仍使用：

```text
/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/source_linking/.runtime/expanded-1020.db
```

主目录中的同名结果库不是新的主库。词典、修订库和核验缓存以启动脚本及实际进程参数为准；不能因代码已迁入 `main` 就删除 e77f 数据目录。2026-11-09 已将 8150 服务切换到本主目录代码，健康接口及静态入口已核对；后续仍须按实际进程路径与参数确认。旧 8050、8060、8650、8670、8774 启动项已停用，配置文件保留以便恢复。

抽取操作参见 `extraction_agent/README.md`。正常测试使用临时库和 mock，不发起真实模型请求。密钥保留在本地环境或被忽略的 `.env`，不纳入 Git。

## 验证

完整约束与按范围验证命令见 [AGENTS.md](AGENTS.md)。前端构建通过只证明可构建，不代表浏览器布局验收。未经用户明确授权不运行浏览器自动化。

## 恢复代码

清理前的恢复分支：`codex/recovery-20261109-main`（`fbddb687`）和 `codex/recovery-20261109-live`（`adb137b5`）；历史源码补充恢复分支为 `codex/recovery-20261109-retired-code`（`a3cc8753`）；当前系统整合提交为 `2d1449ea`。

用 `git show <恢复分支>:<文件路径>` 查看旧文件。需要撤销整合后的清理时，先检查工作区及提交内容，再对**实际清理提交**执行 `git revert <清理提交>`，生成可审查的反向提交。恢复分支不是继续开发的第二入口。

Git 恢复代码与 SQLite 数据恢复是两件事。不要用 `git reset --hard` 或清空工作区的方式回滚；不要让恢复操作覆盖正式库、旁路库、本地密钥及未提交的用户内容。数据库必须使用一致性备份单独恢复。

旧系统剩余的历史数据、记录和素材移到 `data/retired-artifacts/20261109/`，移动清单为其中的 `moves.json`，没有作为源码残余删除。旧 legacy 目录只保留给历史工作区使用的 node_modules 兼容软链。清理验收与运行恢复说明见 `vis/reports/main-consolidation-20261109.md`。
