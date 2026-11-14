# 阶段 2：统一设计舞台与 HTML 面板

日期：2026-11-14。代码位于 `refactor/frontend-architecture`，重构前恢复点为 `034def65`。原有未提交文件已经按任务要求保存；文件备份见 `.runtime/backups/frontend-refactor-20261114-180419/`。

## 已实现

- `stage/DesignStage.vue`：固定1920×1080设计空间，外层统一CSS缩放、居中，SVG和HTML共用同一画板。提供设计坐标／屏幕坐标转换，保留外置iframe定位。
- `panels/EntitySearchPanel.vue`：稳定的Vue输入框与候选列表，保留中文输入、清除、鼠标选择、方向键和回车。SVG重建不再销毁输入框。
- `panels/entity_timeline.js`：迁移逐条记载列表及滚动；事件排序、日期语义、关系选择、沿革联动和时间线给详情让出空间的决策仍使用现有逻辑。
- `panels/DetailPanel.vue`：HTML正文、原文来源链接、复核按钮及原生滚动。所有详情分支（普通实体、多选、关系、沿革事件、组内变化、返回提示）输出统一sections；SVG保留标题、类型徽标、边框和查看原图操作。
- `text/highlight.js`：逐字高亮区段，使用HTML mark，不再通过SVG文字测量构建黄色背景。保留传入正文的空白、换行、标点和Unicode字符。
- 原文侧栏直接挂在HTML图层，保持组件实例；官职展开页通过 `stage/SvgHtmlAnchors.vue` 跟随原SVG几何锚点，保留局部变换、祖先透明度、裁剪和渐隐。
- 修复迁移中的两处遗漏：年份动画副本复制HTML正文数据并禁止接管点击；点击新HTML面板仍关闭月份／比较浮层。

`src/` 中原有嵌入HTML的SVG容器已全部清除。未修改布局算法、历史数据、后端接口或沿革iframe内部代码。

## 文件规模

`DesignTemplateCanvas.vue`：12,805 → 11,708行，减少1,097行。它仍是迁移中的主组件，不宣称已完成全部拆分。

新增应用模块共900行，单个文件最多249行：DesignStage88、geometry30、SvgHtmlAnchors168、anchor_geometry40、EntitySearchPanel249、entity_timeline159、DetailPanel127、highlight39。实际行数以当前文件为准。

## 已测试

- `pnpm --dir vis/ch1t12-design-vis test`：1,064项通过。
- `node --test vis/shared/*.test.mjs`：8项通过。
- `pnpm --dir vis/ch1t12-design-vis build`：通过。主JS807.51 kB，gzip262.18 kB；重构前814.56 kB／gzip262.23 kB。CSS132.18 kB／gzip22.98 kB。
- `git diff --check`：通过。
- 桌面1728×1000，Chromium/WebKit各21个场景，42项行为场景全部通过；覆盖年份点击、实体选择、机构折叠、虚拟节点、左栏折叠与拖宽、编制视图、官职沿革、机构沿革、搜索、撤回、URL刷新。
- 1440×900、390×844、768×1024，各测默认页、搜索列表和实际鼠标选择，双内核18项通过。这是当前版本快照，不冒称补齐了重构前所有视口的基准。
- 另外在两个内核实际点击官职书脊展开正文、打开／收起原文侧栏、打开月份后点击HTML搜索框关闭；均通过。HTML正文与SVG锚点的屏幕位置和尺寸差小于1px。
- 以上浏览器检查拦截模型与修订请求，未调用写接口；测试context与浏览器均已关闭。

## 截图与目视核对

- 重构前小基准：`tmp/visual-check/2026-11-14T10-26-35-667Z/index.html`。
- 搜索回归：`tmp/visual-check/phase2-search/index.html`（8张，行为失败0）。
- 桌面回归：`tmp/visual-check/phase2-desktop/index.html`（42张，行为失败0）。
- 其余尺寸：`tmp/visual-check/phase2-responsive/index.html`（18张，失败0）。
- 展开页与原文侧栏：`tmp/visual-check/phase2-panels/report.json`及同目录PNG。

已目视核对桌面搜索列表、机构详情、拖宽左栏、三司沿革、390×844搜索并排图、768×1024详情并排图，以及WebKit官职展开页和原文侧栏。没有把未目视的每一张截图写成已人工确认。

### 可解释差异

| 差异 | 分类与原因 |
| --- | --- |
| WebKit候选框不再向右下偏移，鼠标选择有效 | 预期修复，原有SVG内HTML换成同坐标普通HTML |
| 正文黄色背景仅覆盖匹配文字，来源链接保持可点 | 预期修复，使用mark及精确区段 |
| 正文换行、段距与滚动条略有变化 | 预期变化，原SVG逐行排字及模拟滚动改为原生HTML；没有改写输入原文 |
| 图形边缘少量像素不同 | 统一外层CSS缩放改变了部分亚像素栅格化；主布局仍使用原函数 |
| 窄屏画板整体缩小且居中 | 保留既有固定设计尺寸策略，本阶段未进行移动端重新排版 |

像素差报告仍保留原始数字与“待确认”条目；行为通过不表示逐像素相同。官职展开页测试第一次选用了当年不在机构编制中的官职，未生成正文；改为实际点击当年绘出的官职后验证通过，未为测试修改业务数据或布局。

## 范围与下一阶段

这一阶段完成舞台和HTML迁移。尚未完成设计常量／字体集中、store和持久化集中、各视图拆分、删除运行时设计稿修改或完整布局纯函数化。动画副本已修正数据传递，但尚未做逐帧性能和所有改年动画的完整视觉评估。

按用户给定流程，在此停下供本阶段核对；下一阶段是设计常量与字体。未发布服务器，未写数据库。
