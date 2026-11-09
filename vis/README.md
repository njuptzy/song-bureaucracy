# 当前官制可视化

维护基线：2026-11-09。唯一维护入口是仓库主目录 `main` 的 `ch1t12-design-vis/`。历史独立前端、实验系统和旧分支不再作为运行入口；不要照历史文档启动已移除目录。

从仓库根目录使用 `./run-current.sh`。脚本显式连接现有正式数据与原文关联库；代码整合不迁移数据库，也不证明旧服务已经切换。检查实际进程路径、端口及 API 后再报告运行状态。

## 当前链路

- 层级／编制：`ch1t12-design-vis/src/components/DesignTemplateCanvas.vue` 及当前 utils。
- 机构沿革：按钮进入 `ch1t12-design-vis/public/sansi-direct/direct.html`，由 `sansi_ribbon.js` 等绘制，服务及 `scripts/` 生成数据。不要把保留的 CoarseTimelineCanvas 官职事件路径当作所有机构的默认视图。
- 数据与修订：`ch1t12-design-vis/server.py`、`revision_store.py`；引文核验为 `evidence_review.py`，原文关联在根目录 `source_linking/`。
- 依赖模块：`backend/`、`shared/`；服务测试在 `tests/`，各功能目录还有独立 Python／Node 测试。

正式结果库仍是 e77f 工作区的唯一主库，其他同名库仅保留。具体绝对路径、写入与备份边界、验证命令见根目录 [AGENTS.md](../AGENTS.md)。史料、设计文件、报告、数据库与运行记录保留。

前端源码修改后需构建才会更新 `dist/`。`pnpm dev` 启动 Python 并托管已有构建，`pnpm dev:vite` 才是 Vite 开发入口；代理目标需核实。构建通过不等于视觉验收，未经明确授权不运行浏览器自动化。
