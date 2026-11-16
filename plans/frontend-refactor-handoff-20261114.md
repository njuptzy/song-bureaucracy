# 前端重构交接（2026-11-14）

> 2026-11-15 目录清理已完成：官职四层页及独占依赖共30个文件已从源码移除，恢复副本及清单在 `.runtime/backups/frontend-directory-cleanup-20261115/`。下文“待归档”描述是历史状态。清理后前端1185/1185测试通过，production build通过；未新增浏览器检查，未部署。


## 可直接交给下一个 agent 的指令

继续 `/Users/zhanyi/Desktop/work/song-bureaucracy` 的前端重构收尾。先读根 AGENTS.md、本文件和 `plans/frontend-refactor-architecture.md`。保持当前 `refactor/frontend-architecture` 分支，不去旧 worktree 修改代码。用户要求尽快结束、少做重复测试，优先整合。用户最后明确：截图中的“官职四层演变页”不要了；不要再修复/恢复该页面。机构沿革（三司 iframe）、层级和编制继续保留。

先核实当前差异、备份和构建，不从头拆分，不重新设计布局。核对下线页面所有入口、旧URL与持久化状态，再更新少量相关契约测试；完成一次构建和必要的只读交互验收即可。不要触发模型调用/数据库写入，不发布线上。不要删除共享算法、字体、设计资源或数据。所有未提交重构代码需要保留，不能reset/stash或整体覆盖。

## 已完成

- 主组件 DesignTemplateCanvas.vue 从 12,805 行降到 644 行。领域数据、状态、布局、渲染、面板、导航、Worker生命周期、沿革iframe分别模块化。
- App 路由懒加载、统一 DesignStage 坐标、HTML面板与SVG同舞台。主层级/编制不再运行期读取整张设计稿再查找元素。
- 最后修复详情模块漏传 yearMin/yearMax；调用方和模块均已补。
- 退役官职页之前：前端 1205/1205、共享 8/8通过；production build通过。
- Chromium/WebKit默认固定数据均46节点，无console/pageerror。
- 两内核层级控件/折叠/时间拖动、三司多选与详情联动通过。变化hover候选在所测截面不存在，未验证该项。
- 五场景桌面矩阵：默认/编制/机构沿革/搜索两内核通过，官职四层页失败，截图有缺失图标与双重时间轴。用户已明确取消此页面，因此不再修它。

## 最新页面下线修改（已写代码）

- App.vue：移除官职四层动态页面分支、独占 RevisionWorkspace 和专用布局/字段编辑绑定；保留共享修订/关系侧栏/层级编辑。
- app/view_registry.js：删除 evolution loader，未知/旧模式 fallback 到 hierarchy。
- utils/canvas_state.js：旧 evolution 持久化模式归一为 hierarchy。
- app/use_application_data.js：官职旧 `?view=evolution&entity=...` 恢复为 hierarchy，保留选中实体。
- app/canvas_navigation.js：官职入口不再切换 evolution；保留选中和说明。机构照常进入三司样式沿革。
- app/view_registry.test.mjs 已按退役契约调整。
- 历史四层源码/资源未物理删除，不再注册加载；后续确认无共享依赖后才可定向归档，不能全目录盲删。

退役后最新验证：production build通过（仍有大于500KB chunk警告）；路由与模块边界4/4通过；git diff --check通过。未再运行全量测试或退役后的浏览器验收。

## 尚待收尾

1. 核实下线后的最后构建与模块检查日志（下列路径），不要拿下线前1205通过当最新全量结果。
2. 少量旧测试仍期待官职独立演变，需要改为“旧URL/缓存回层级、机构沿革不受影响”，主要 `use_application_data`、`canvas_state`、`officer_timeline_entry` 相关测试。不要删除其他断言。
3. `scripts/lib/visual_scenarios.mjs` 旧 official-evolution/official-url-reload 场景改成退役回退检查，不再把被取消页面列入功能矩阵。
4. 检查官职侧栏是否还有引向旧页的按钮，可移除或明确禁用；不要把官职当机构塞进机构沿革。
5. 用已获本轮授权的只读浏览器检查旧URL、旧缓存和机构沿革；必须拦截模型与写入，检查后关闭。无需重新跑巨大全矩阵。
6. 更新 `plans/frontend-refactor-architecture.md` 中仍写官职四层活跃入口的过时描述和验收表。本文件最新决定优先。
7. 用户未要求部署；本轮无提交无推送。交付时明确本地已构建/线上未更新。不要以仅编译成功声称所有交互视觉一致。

## 恢复与证据

- 当前 Git 恢复点：5abe1460；重构改动仍未提交。
- 原备份：`.runtime/backups/frontend-refactor-20261114-180419/`。
- 时间轴专项：`.runtime/backups/history-timeline-glyph-20261114/before.tar.gz`。
- 页面下线备份：`.runtime/backups/retire-official-evolution-20261114/app-before.tar.gz`、`navigation-before.tar.gz`。
- 退役前单测：`/tmp/refactor-final-tests.log`、`/tmp/refactor-shared-tests.log`。
- 退役后构建/局部测试：`/tmp/refactor-retire-build.log`、`/tmp/refactor-retire-tests.log`。
- 桌面五场景报告：`tmp/visual-check/refactor-final-core/index.html`、`report.json`（含已取消页的失败，不可写成全过）。
- 交互结果：`tmp/visual-check/refactor-final-interactions/report.json`。
- 固定基准：`tmp/visual-check/phase2-comparison-reference/`。
- 本地8150服务使用主目录dist；本轮构建已更新本地，未部署线上、未改数据库。

## 不应继续做的事

不要继续为了行数把644行装配壳拆碎；不要为已取消的官职四层页恢复图标或时间轴；不要擅自压缩/换字体、改布局算法；不要把输出目录里与重构无关的报告/史料当垃圾删掉。
