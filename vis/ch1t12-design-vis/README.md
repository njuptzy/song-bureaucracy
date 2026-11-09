# 当前宋代官制系统

代码已统一到主目录 main。使用仓库根目录 `./run-current.sh` 构建并启动；默认端口 8150，正式数据仍使用 e77f 的独立路径。详见根目录 README.md 和 AGENTS.md。

## 主代码

- `src/App.vue`、`src/components/DesignTemplateCanvas.vue`：层级、编制与导航。
- `public/sansi-direct/`：机构沿革图，按机构 ID 读取实时数据。
- `src/components/CoarseTimelineCanvas.vue`：官职四层 timeline；选中官职后点击演变视图进入，支持地址刷新恢复及按当前年份返回层级归属。
- `server.py`：静态资源、数据查询、人工修订、原文关联及模型核验 API。
- `revision_store.py`：草稿及正式提交；`evidence_review.py` 与 `phase_summary.py`：模型辅助证据核验与阶段分析。
- `scripts/build_institution_direct.mjs`、`build_sansi_direct_semantics.mjs`、`scripts/lib/`：实时沿革数据构建。

源码与运行脚本必须一起保留。服务还依赖根目录 `source_linking/`、`vis/backend/`、`vis/shared/`、辞典原书及设计资源。

## 开发与验证

`node_modules` 已迁到本目录；旧 legacy 路径仅保留兼容软链。依赖不入 Git，使用本目录 package.json 与 pnpm-lock.yaml 管理，不依赖旧系统的 package.json。日常不要执行安装覆盖共享依赖；锁文件调整可用 `pnpm install --lockfile-only`。

```bash
pnpm test
pnpm build
python3 -m unittest discover -s . -p 'test_*.py'
```

`pnpm dev` 只启动 Python 托管已有 dist；`pnpm dev:vite` 才是 Vite 开发服务器。Vite API 代理使用 8150。dist 是可重建生成物，不再纳入版本管理。生产构建仅保留主入口，不再生成旧演示页。

模型测试使用 mock，数据测试使用临时库。模型意见不等于史实确认；引用保留原文。构建通过不代表完成浏览器验收。
