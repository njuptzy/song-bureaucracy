# 当前宋代官制系统

代码已统一到主目录 main。使用仓库根目录 `./start_vis_server.sh` 构建并启动（当前常用 V2 正式实例 `8155` 与纯 V3 试点实时预览 `8160`，历史 V1 对照端口 `8150` 仍指向 e77f 独立路径）。详见根目录 README.md 和 AGENTS.md。

## 主代码

- `src/App.vue`、`src/components/BureaucracyCanvas.vue`、`src/domain/`、`src/layout/`、`src/state/`：层级、编制、领域模型、几何排版与状态导航前端模块。
- `institution-evolution/evolution.html`、`src/institution_evolution/`：通用机构沿革图 Vite 多入口子页面与模块化源码，核心单机构渲染引擎位于 `src/institution_evolution/track_view/`（`track_model.js`、`focus_context.js`、`row_packing.js`、`slice_thickness.js`、`time_axis.js`、`layout.js`、`shape_builder.js`、`rule_marks.js`、`scene.js`、`view.js`、`pipeline.js`，基于稳态时间片 $S_k$ + 膨胀交界缝 $\Delta_k$、Port-Flow 路由、带内非重叠区间紧凑合行、`#16/#17` B2 下挂托屉、官/吏双色实边与双环起徽、`#24a/b` 员额方案 A、四层同构时间不确定性语法与 `data_checker.js` `R1–R16` 检核器；详见 `../../doc/宋代官制可视化/09_官制演变建模与视觉编码规范.md` 与 `10_单机构沿革渲染模型与布局规范.md`）。
- `tests/`：集中管理的前端 Node 单元测试（按 `app/`、`domain/`、`layout/`、`state/`、`panels/`、`institution_evolution/`、`scripts/` 镜像分层）。
- 官职四层演变页已下线并从源码目录清理；旧链接回到层级视图，机构沿革由 `/institution-evolution/evolution.html` 提供（同时兼容旧 `?view=sansi` 深链）。
- `scripts/build_institution_evolution.mjs`、`scripts/build_evolution_semantics.mjs`、`scripts/render_track_view.mjs`、`scripts/render_evolution_rule_gallery.mjs`、`scripts/audit_evolution_geometry.mjs`、`scripts/lib/`：实时沿革数据构建、离线 SVG 渲染、25 细类规则对照画廊与 53 样例 / 159 场景几何审计脚本。
- Python 服务端与测试已独立分层至上级目录：
  - `../backend/`：`server.py`、`http_server.py`、`payload_builder.py`、`v3_schema.py`、`v3_payload_builder.py`、`v3_evolution_evidence.py`、`v3_revision_store.py`、`v3_agent_adapter.py`（纯 V3 解耦栈自动分派）、`dictionary_entries.py`、`composite_events.py`、`revision_store.py`、`revision_agent.py`（贯穿层级/编制/沿革三视图的 `ScribeAgent` 史官问答与沙盒校订引擎）、`ancient_rag.py`（《宋史》+《宋会要辑稿》体例感知古籍 RAG 旁路检索）、`agent_memory.py`、`evidence_review.py` 等。
  - `../tests/`：全部可视化后端与服务契约 Python 单元测试。

源码与运行脚本必须一起保留。服务还依赖根目录 `source_linking/`、`vis/shared/`、辞典原书及设计资源。

## 多语言规范

所有前端组件（含层级、编制和机构沿革子页）的界面文案统一通过 `dict` 模块按键读取。按钮、提示、空状态、无障碍标签和图表标注都使用字典，带变量的文案由字典插值。史料引文保留原文。

每种语言维护一份 JSON 字典，各语言使用相同的键。当前支持中文和英文，两份字典由 `dict` 静态导入并随应用打包，启动时即可使用，切换时无需额外请求。

后续新增语言由 `dict` 按需异步加载，字典加载成功后再切换当前语言。组件和应用层只使用统一的文案读取和语言切换接口，动态导入、缓存和加载失败处理全部封装在 `dict` 内部。

## 开发与验证

`node_modules` 已迁到本目录；旧 legacy 路径仅保留兼容软链。依赖不入 Git，使用本目录 package.json 与 pnpm-lock.yaml 管理，不依赖旧系统的 package.json。日常不要执行安装覆盖共享依赖；锁文件调整可用 `pnpm install --lockfile-only`。

```bash
pnpm test
pnpm build
python3 -m unittest discover -s ../tests -p 'test_*.py'
```

`pnpm dev` 只启动 Python 托管已有 dist；`pnpm dev:vite` 才是 Vite 开发服务器。Vite API 代理使用 8150。dist 是可重建生成物，不再纳入版本管理。生产构建仅保留主入口，不再生成旧演示页。

模型测试使用 mock，数据测试使用临时库。模型意见不等于史实确认；引用保留原文。构建通过不代表完成浏览器验收。
