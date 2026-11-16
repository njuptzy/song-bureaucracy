# 当前宋代官制系统

代码已统一到主目录 main。使用仓库根目录 `./start_vis_server.sh` 构建并启动；默认端口 8150，正式数据仍使用 e77f 的独立路径。详见根目录 README.md 和 AGENTS.md。

## 主代码

- `src/App.vue`、`src/components/BureaucracyCanvas.vue`、`src/domain/`、`src/layout/`、`src/state/`：层级、编制、领域模型、几何排版与状态导航前端模块。
- `institution-evolution/evolution.html`、`src/institution_evolution/`：通用机构沿革图 Vite 多入口子页面与丝带图模块化源码（`main.js`、`layout.js`、`renderer.js` 等），按机构 ID 读取实时数据。
- `tests/`：集中管理的前端 Node 单元测试（按 `app/`、`domain/`、`layout/`、`state/`、`panels/`、`institution_evolution/`、`scripts/` 镜像分层）。
- 官职四层演变页已下线并从源码目录清理；旧链接回到层级视图，机构沿革由 `/institution-evolution/evolution.html` 提供（同时兼容旧 `?view=sansi` 深链）。
- `scripts/build_institution_evolution.mjs`、`scripts/build_evolution_semantics.mjs`、`scripts/lib/`：实时沿革数据构建与视觉回归脚本。
- Python 服务端与测试已独立分层至上级目录：
  - `../backend/`：`server.py`、`http_server.py`、`payload_builder.py`、`dictionary_entries.py`、`composite_events.py`、`revision_store.py`（及 `revision_schema.py`、`revision_operations.py`、`revision_validation.py`）、`evidence_review.py`、`phase_summary.py` 等。
  - `../tests/`：全部可视化后端与服务契约 Python 单元测试。

源码与运行脚本必须一起保留。服务还依赖根目录 `source_linking/`、`vis/shared/`、辞典原书及设计资源。

## 开发与验证

`node_modules` 已迁到本目录；旧 legacy 路径仅保留兼容软链。依赖不入 Git，使用本目录 package.json 与 pnpm-lock.yaml 管理，不依赖旧系统的 package.json。日常不要执行安装覆盖共享依赖；锁文件调整可用 `pnpm install --lockfile-only`。

```bash
pnpm test
pnpm build
python3 -m unittest discover -s ../tests -p 'test_*.py'
```

`pnpm dev` 只启动 Python 托管已有 dist；`pnpm dev:vite` 才是 Vite 开发服务器。Vite API 代理使用 8150。dist 是可重建生成物，不再纳入版本管理。生产构建仅保留主入口，不再生成旧演示页。

模型测试使用 mock，数据测试使用临时库。模型意见不等于史实确认；引用保留原文。构建通过不代表完成浏览器验收。
