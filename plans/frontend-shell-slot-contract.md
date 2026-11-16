# 具名画板槽位与主组件整合

运行时入口为 `src/design/canvas_shell.js` 的 `createCanvasShell(mode, document)`。它只构造 UI 外壳：不请求或解析原始设计稿，不保留示例机构、员额、年号或历史事件。`scripts/extract_design_chrome.py` 是开发期提取器，原稿是其输入。

## 具名槽位

使用 `canvasSlot(svg, name)`；批量使用 `canvasSlots(svg, prefix)`。

| 原检索方式 | 具名槽 |
| --- | --- |
| 中国古代职官体系 | `project-title` |
| 宋朝 | `dynasty` |
| 朝代左右路径、短横线 | `dynasty-previous`、`dynasty-next`、`dynasty-rule` |
| y=122.52 顶栏分隔线 | `header-rule` |
| 机构分类文字、y=319.8 下划线 | `category-heading`、`category-rule` |
| 99.85,505.87 详情标题 | `detail-title`（同时标 `data-detail-header-title`） |
| 189.74,502.91 详情年份 | `detail-year`（同时标 `data-detail-header-year`） |
| 详情左右 polyline | `detail-border-left`、`detail-border-right` |
| 详情内部三个分隔线 | `detail-divider-0`、`detail-divider-1`、`detail-divider-2` |
| 层级／编制文字 | `view-hierarchy-label`、`view-composition-label`（另有 `data-view-mode`） |
| x=1543.53／1688.53 标签矩形 | `view-hierarchy-tab`、`view-composition-tab`（另有 `data-view-tab`） |
| 底部四条横线 | `timeline-rule-0` 至 `timeline-rule-3` |
| 右上时间轴工具符号 | 前缀 `timeline-tool-` |
| 五分类导航 | `categories`；子组 `.shared-category-item[data-category]` |

原稿简介、详情示例正文、旧滚动条、中心示例实体和连线、右侧旧图例从未被构造，无须运行时隐藏或扫描删除。

## 删除与替换

- 删除 `alignCompositionHeader` / `alignCompositionCategoryNavigation`：两视图已在构建时对齐，同一分类glyph共用；保留各视图自己的样式类映射。
- `arrangeLeftPanel` 只需变换 `category-heading`、`category-rule` 与五个分类。分类几何用 `categoryGlyphBounds(category)`，不读取 `getBBox`。
- `setupDetailPanel` 收集 `canvasSlots(svg, 'detail-')` 建 `.detail-panel-group`，再设 `__topRightBorder/__topLeftBorder` 为具名边框。原来的文字/矩形扫描删除全部不需要。
- `detailHeaderSlots` 直接读具名槽，删坐标后备查找。
- `hideCompositionExamples`、`hierarchyTemplates` 的原稿中心隐藏逻辑删除；书脊 donor 来自 `createInstitutionGlyphs`。
- 主组件 `bindTemplateControls` 的视图标签循环改为两个具名label；标签当前文字可改变，不再拿当前文本判断是哪个视图。
- `bindCompactViewTabHover` 直接按 mode 读取对应label。
- 原 `populateHierarchyCenter` / `populateHeaderComposition` 是按原稿示例填槽的旧后备路径，不能继续在空壳上调用；当前动态绘制路径应为唯一入口。
- `template_chrome.js` 已仅按slot变换，不再调用DOM测量或按文字查找。
- `utils/hierarchy_history.js` 已改为 `createHistoryGlyph` 的独立glyph donor；不用在主SVG藏示意年号和事件来供克隆。

## 机构glyph具名部分

`createInstitutionGlyphs(doc)` 返回原书脊与展开卡的脱离DOM模板，内有：

- `[data-glyph-part="institution-label"]`：替代 763.56,196.11 查找。
- `[data-glyph-part="institution-outline"]`：原书脊边界。
- `staff-label`、`duty-text`、`directory-label`：对应展开卡子部件。
- `inline-panel`、`inline-panel-border`：替代x坐标判定。

## 时间轴

`createHistoryGlyph(svg,name)` 支持 `tick`、`triangle`、`year`、`year-label`、`emperor-label`、`era-label`、`emperor-separator`、`era-separator`、`event-label`、`event-point`、`event-range`，按 `data-canvas-mode` 返回正确样式。所有文字内容为空，由实时数据填写。

已有24个时间轴回归测试通过（含鱼眼反复刷新和独立页标签算法一致性）。最终画面仍需主组件整合后双内核验收。
