# 前端重构架构与验收边界

代码范围：`vis/ch1t12-design-vis/`；维护入口为主目录当前分支 `refactor/frontend-architecture`。本文描述源码职责，不把构建成功或历史测试结果等同于本轮功能、视觉验收。

## 1. 入口与调用关系

`App.vue` 负责数据入口、路由、全局修订及跨视图事件。`app/use_application_data.js` 管理数据请求、详情去重、版本竞态及旧官职深链回退；`app/view_registry.js` 按需加载活跃视图，让层级与编制共享 `DesignTemplateCanvas` 组件实例，并将未知或已下线的 `evolution` 模式回退到 `hierarchy`。

```text
App.vue
  ├─ use_application_data → 服务 API / 详情补载 / 旧 evolution 深链回退
  ├─ state/route + navigation_store → URL / 撤回历史
  └─ view_registry（活跃模式：hierarchy / composition；未知或旧 evolution → hierarchy）
       └─ DesignTemplateCanvas → 层级 / 编制 / 机构沿革宿主
            ├─ DesignStage → SVG 与原生 HTML 共用设计坐标
            ├─ CanvasPanels → 搜索 / 时间线容器 / 详情 / 原文侧栏
            ├─ hierarchy feature → 数据森林 / 布局 / 节点 / 交互
            ├─ canvas_composition → 就地编制卡 / 独立编制视图
            └─ SansiHost → public/sansi-direct/direct.html（机构沿革）
```

独立的“官职四层演变页”（`views/evolution/EvolutionView.vue` / `CoarseTimelineCanvas.vue`）已按产品决定取消下线，不再注册为运行期视图，也不把官职塞入机构沿革 iframe：
- 旧 `?view=evolution&entity=<官职ID>` URL 与旧 `localStorage` 中 `viewMode: "evolution"` 自动归一为 `hierarchy`（同步规范化地址栏并保留选中官职）；
- 选中官职时顶部“演变视图”控件呈禁用态（`aria-disabled="true"`），点击仅提示在详情与编制视图中查看，不切换离开当前视图；
- 机构沿革 iframe（`public/sansi-direct/direct.html`）仍保持原通用布局及数据生成协议，不用新的宿主模块替换其算法。

## 2. 模块职责

| 层 | 代表文件 | 负责与不负责 |
| --- | --- | --- |
| 应用装配 | `app/canvas_renderer.js`、`canvas_lifecycle.js` | 首次挂载和更新共用绘制顺序；协调最新渲染提交、监听及资源释放。不得解释史料。 |
| 状态 | `state/canvas_store.js`、`canvas_session.js`、`canvas_data.js` | refs、导航恢复、结构索引与时间截面缓存。详情补载与结构变化分别处理。 |
| 持久化 | `state/persistence.js`、`preferences.js`、`route.js` | 统一浏览器存储访问、偏好及 URL。沿革临时多选状态不写入永久偏好。 |
| 历史语义 | `domain/` | 层级、编制、事件证据、观察对象变化、时间线派生记录。禁止读取浏览器几何或修改 UI。 |
| 布局 | `layout/` | 层级位置、编制卡尺寸、沿革行位置、时间轴映射；接受数据与几何输入，不读写存储。 |
| 视图 | `views/hierarchy/`、`views/composition/`、`views/sansi/` | 绘制、视图内状态与语义交互（已取消的官职四层页不再保留于运行源码目录）。兄弟视图通过应用动作协作，不直接导入彼此组件。 |
| 面板 | `panels/` | 原生 HTML 搜索、详情、时间线、弹窗与 SVG 控件；通过明确动作通知导航。 |
| 舞台 | `stage/` | 设计坐标、客户端坐标与 SVG 锚点转换。面板不自行叠加另一套缩放。 |
| 设计资源 | `design/`、`design/glyphs/` | 具名图形、画板 slots、字体配置。保留既有线条、颜色及字形语汇。 |
| 后台计算 | `workers/`、`app/canvas_change_analysis.js` | 变化计算请求身份、过期响应丢弃、进度、空闲预热及卸载取消。 |

模块接口按功能分组，例如数据读取、选择状态、布局和动作；不将整个组件闭包或万能 `ctx` 传入子模块。需要随年份、数据或侧栏宽度变化的值用 getter 读取，不能在装配时复制成永久快照。

## 3. 关键渲染路径

层级视图的领域模型先得到当年机构与关系，再形成森林和折叠行；布局计算位置，renderer 负责节点、连接和标记。虚拟类别节点只是布局组织，不成为历史关系。移动、点击、双击观察、拖动改隶预览由独立 controller 管理。

编制视图通过 `canvas_composition` 共享领域模型给就地卡与独立编制 renderer。选中官职更新详情，但保留该卡所属机构的主图上下文；关闭编制卡保留步进揭示的关闭状态。官职的编制归属不改写为下属机构关系。

机构沿革由 `use_sansi_host` 管理 iframe 生命周期、版本 key、预热、消息及多选恢复。`protocol` 校验来源窗口与 origin；`navigation` 管理进入、返回和证据事件。数据版本或草稿版本变化可重建 iframe，普通详情补载不应重建布局。横轴 warp 更新只刷新时间轴相关层，避免整图重绘打断聚焦动画。

详情由 `detail_coordinator` 决定优先显示关系、事件、组变化或实体原文；`relation_selection` 提供关系证据，`sansi_event_detail` 生成事件原文段落。多人/多机构聚焦时逐项显示详情及各自加载状态，原始引文不因高亮而改写。

## 4. 保持的语义与功能契约

- 单次选中、多选聚焦、观察对象和事件选择是不同状态；查看证据不等于主动跳年。
- 搜索定位、官职所属机构定位、机构沿革返回层级使用已有历史数据与可见性判断。
- 未定年、模糊边界、精确日期及缺失记录仍分别处理，不把首见年份当作始设或缺失当作废止。
- 草稿与正式数据维持独立版本，详情补载不覆盖草稿，不触发结构重算或模型生成。
- 撤回包含原有导航、展开、多选等会话状态；模型调用仍由用户手动触发。
- 布局、颜色、员额及历史关系编码保持既有含义；本轮没有数据库迁移或正式事实写入。
- 异步渲染、字体就绪、Worker 和 iframe 消息均需在卸载或版本变更后停止旧结果落入新视图。

## 5. 源码核查与最终验收

`src` 中未检出 `foreignObject`；浏览器 `localStorage` 的实际访问集中于 `state/persistence.js`。视图目录的相对 import 扫描未发现兄弟视图互相导入（由 `scripts/module_boundaries.test.mjs` 守护）。

主层级/编制画板由 `design/canvas_shell.js` 创建具名 slots；glyph 从结构化资源生成，不再下载整幅设计稿后按文字定位控件。少量 `cls-*` 清理仍存在于已生成 glyph 的兼容处理，须与“从外部设计稿找元素”的旧方式区分。`design/template_source.js` 未发现非测试调用。

已取消的官职四层页、独占修订工作区、旧 SVG 模板加载器及其独占样式/测试已从运行源码目录清理。恢复副本与清单位于 `.runtime/backups/frontend-directory-cleanup-20261115/`；共享历史数据算法和设计原件保留。

最终整合验收结果（2026-11-15，基于官职四层页下线后的最新代码）：

| 检查 | 最终结果 | 证据路径 |
| --- | --- | --- |
| Node 行为与模块边界测试 | 通过：前端 `1206/1206` 通过、共享 `8/8` 通过（含旧 URL/缓存回退、顶部演变控件官职禁用态及模块边界检查） | `/tmp/refactor-handoff-tests.log`、`/tmp/refactor-handoff-shared-tests.log` |
| Vue 构建 | 通过：`vite build` 生产构建成功并更新本地 `dist/`（保留既有 `DesignTemplateCanvas` 560.93 kB >500 kB chunk 体积提示） | `/tmp/refactor-handoff-build.log`、`vis/ch1t12-design-vis/dist/` |
| 启动与异步时序 | 通过：`use_application_data` / Worker / `sansi` 异步时序与竞态单测通过；画板挂载与延迟字体就绪跨内核检查通过 | `/tmp/refactor-handoff-tests.log`、`tmp/visual-check/surface-final/report.json`、`tmp/visual-check/surface-final-fonts/report.json` |
| 功能对照与跨浏览器视觉 | 退役后核心与回退场景 Chromium + WebKit（`1728x1000`）只读检查 `12/12` 通过（默认层级、秘书省编制、三司沿革及刷新恢复、官职旧缓存与演变按钮禁用提示、官职旧 `?view=evolution` 深链归一与刷新恢复；写请求全拦截，修订与模型接口 mock）；折叠/时间拖动/三司多选联动 `4/4` 通过，1082 截面无命中的变化 hover 候选故该子项未浏览器实测；退役前五场景报告含已取消官职四层页的旧失败，不计为全过 | `tmp/visual-check/refactor-retire-verified/report.json`、`tmp/visual-check/refactor-final-interactions/report.json`、`tmp/visual-check/refactor-final-core/report.json` |
| Git 差异检查 | 通过：`git diff --check` 零空白/冲突标记错误 | 工作区当前 `git diff --check` |

旧 `frontend-refactor-phase-*.md` 和 `frontend-refactor-rendering-boundaries.md` 是阶段快照；其中历史通过结果不替代本次最终整合记录。

## 6. 恢复与发布边界

整体重构前 Git 恢复点为 `034def65`；阶段恢复点包括 `baee18d9`、`5abe1460`（当前 `HEAD`）。工作区定向备份包括：
- 整体重构前备份：`.runtime/backups/frontend-refactor-20261114-180419/`（含 tar、patch 和 recovery 清单）
- 时间轴专项备份：`.runtime/backups/history-timeline-glyph-20261114/before.tar.gz`、`head.txt`
- 官职四层页下线备份：`.runtime/backups/retire-official-evolution-20261114/app-before.tar.gz`、`navigation-before.tar.gz`
- 收尾整合与测试/脚本修订前备份：`.runtime/backups/handoff-finish-20261115/before.tar.gz`、`visual_check.mjs.bak`、`head.txt`

恢复前先保存当前目标文件，再从指定提交或备份定向取回；不运行整仓 `reset --hard`，不整体解包覆盖未核对文件。

正式数据库及旁路修订库不在代码恢复范围。源码恢复不等于数据库恢复，也不等于服务重启或线上回滚。本次没有部署；线上发布须另外核对构建版本、运行目录与静态资源，禁止覆盖数据和密钥。

字体压缩方案见 `frontend-font-compression-proposal.md`：woff2 子集、依赖与字体授权尚待确认，本次不安装额外压缩依赖、不替换原字体、不声称已完成压缩。现有字体加载、真实字重说明和超时/后到处理与压缩任务分开。

## 目录清理验收（2026-11-15）

移除30个已下线页面及其独占依赖文件，清理4处可再生缓存/系统元数据。当前前端1185/1185测试通过，生产构建和差异检查通过；仍有既有560.93 kB chunk提示。本次未执行浏览器自动化。恢复清单见 `.runtime/backups/frontend-directory-cleanup-20261115/removed-files.json`。
