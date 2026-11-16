# 当前官制可视化

维护基线：2026-11-15。唯一前端维护入口是仓库主目录 `main` 的 `frontend/`，后端与测试分别位于 `backend/` 与 `tests/`。历史独立前端、实验系统和旧分支不再作为运行入口；不要照历史文档启动已移除目录。

从仓库根目录使用 `./start_vis_server.sh`。脚本显式连接现有正式数据与原文关联库；代码整合不迁移数据库，也不证明旧服务已经切换。检查实际进程路径、端口及 API 后再报告运行状态。

## 当前链路

- 层级／编制：`frontend/src/components/BureaucracyCanvas.vue` 及各领域／布局模块。
- 机构沿革：按钮进入 `/institution-evolution/evolution.html`（由 `frontend/institution-evolution/evolution.html` 与 `frontend/src/institution_evolution/` 多入口构建），服务及 `frontend/scripts/` 生成数据。官职独立四层演变页已下线。
- 数据与修订：`backend/server.py`、`backend/http_server.py`、`backend/payload_builder.py`、`backend/revision_store.py`；引文核验与阶段分析为 `backend/evidence_review.py`、`backend/phase_summary.py`，原文关联在根目录 `source_linking/`。
- 依赖与测试：`backend/`（Python 服务端）、`shared/`（前后端共享存废语义）、`tests/`（全部可视化后端 Python 单元测试）；前端目录另有 Node 测试。

正式结果库仍是 e77f 工作区的唯一主库，其他同名库仅保留。具体绝对路径、写入与备份边界、验证命令见根目录 [AGENTS.md](../AGENTS.md)。史料、设计文件、报告、数据库与运行记录保留。

前端源码修改后需构建才会更新 `dist/`。`pnpm dev` 启动 Python 并托管已有构建，`pnpm dev:vite` 才是 Vite 开发入口；代理目标需核实。构建通过不等于视觉验收，未经明确授权不运行浏览器自动化。
