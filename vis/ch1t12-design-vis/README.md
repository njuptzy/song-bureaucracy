# ch1t12-design-vis · 原 SVG 模板驱动可视化

两张设计师 SVG 画板就是实际界面，不再由前端仿画。Vue 3 保存当前视图、实体与年份；D3 把 SVG 内已有的文字和图形槽位绑定到 ch1t12 的真实实体、关系、编制、时间点与辞典原文。

演变视图自 2026-09-13 起单独使用最新 Figma 四泳道布局，由 Vue 绘制并绑定真实记录；层级和编制视图继续使用原 SVG。详见[四泳道粗分类契约与验收](../docs/timeline-coarse-mapping.md)。直接访问 `/?view=evolution&entity=406` 可查看三司，其他实体使用相同布局。

## 后续设计依据

- [Timeline 第二层：隶属关系存续线与结构详情](../docs/timeline-affiliation-design.md)：2026-09-10 确定的视图分工、端点图形、图中文字与点选联动规则，作为后续实现依据；该记录不代表功能已实现。

## 数据与设计源

- 结构化数据：`data/database/song_bureaucracy_entries_ch1t12.db`（只读）
- 辞典原文：`data/database/song_bureaucracy_dictionary_ch1t12.db`（只读）
- 层级画板：`svg格式/宋代职官体系可视化界面_画板 1 副本 4-01.svg`
- 编制画板：`svg格式/宋代职官体系可视化界面_画板 1 副本 4-02.svg`
- 字体直接读取设计包内 `FZQingKBYSJW-M.TTF` 与 `AdobeSongStd-Light.otf`

## 实现原则

- 标题、机构分类、说明框、机构节点、官职槽位、编制矩形、时间线、图例和纸纹全部来自原 SVG。
- 层级和编制视图只替换 SVG 文字槽位并绑定交互；四泳道演变视图使用 `CoarseTimelineCanvas.vue`，复用从最新 Figma 导出的 glyph、纸纹和原设计字体。
- 点击 SVG 中能匹配数据库的机构或官职，会在原说明框内写入当前年份的真实时间点、编制和下级机构。
- 层级画板保留两个机构级入口：右上角开书图标在当前层级图中就地展开编制关系；先选中机构后，右下角开书图标进入完整编制画板。完整画板只绘制进入时机构及其下级机构的编制数据，顶栏“层级视图”用于返回，不能从顶栏脱离具体机构直接进入。
- 完整编制画板沿用原4-02的连续镶嵌语法：焦点机构的3px总框包住整图，左栏放大号竖排标题与直属编制；焦点的每个直接下级机构（不论数据中有无下级）都同级成为2px块，块内只排列直接下级，更深机构嵌套在自己的父列中；没有下级的块只写名称与编制。图中只表达层级，不另设分组或分类。各层机构按数据原本的顺序排列：先按辞典条目行序，同一条目内再按实体 id（抽取时在原文中的先后），不按名称或制度次序另排。面积编码员额人数：机构面积 = 本机构直属编制员额 + 全部下级员额，员额未载的编制与无编制记录的机构按 1 人计，并在名称栏铺淡斜线；同层机构用只含横条的有序条带树图（Bederson 2002）逐行从左到右排列，保持数据顺序，格宽与行高另有最小值以容下竖排名称（因此最小的机构面积会略大于应得）。各算法的并排比较见 `composition-lab.html`。机构列保留约2px细缝；中心编制只使用原稿8px/7px竖排文字，不额外添加图例方块。
- 五大机构分类与层级画板共用同一份选中状态；进入编制画板不会重新分类或切换类别。
- 时间轴只选择单年，单击或拖动都移动原 SVG 三角指针。选中年份后显示该年的“年末快照”：机构/官职的存废状态沿时间链持续累积，明确设置或恢复时进入，明确罢废时退出，普通记载只更新详情而不把已经罢废的实体自动复活。上下级和编制关系取截至该年最近一次归属；年代未明不混入具体年份快照。点击“× 取消选择”恢复历时全貌。

## 技术栈

- Vue 3：状态与数据加载
- D3.js：SVG DOM 数据绑定、年份映射和交互
- Vite：前端构建
- Python 标准库：SQLite 数据 API、旁路版本工作区与原设计资源服务

## 人工修订与版本

- 系统默认只读；右上角“进入修改”显式开启时间点和“前后演变”关系校订。
- 草稿保存在与结果库同名的 `*.revisions.db`，刷新页面后仍保留，不会改变正式四表或 `/api/data` 指纹。
- 每项人工修改必须填写理由并关联已有引用，或填写新出处和逐字引文。链指针、依赖引用和 `NormalizedTimes` 刷新作为同一操作组的自动联动保存。
- 草稿预览只返回受影响时间点、关系、引用和年份补丁；前端增量应用，不重新下载完整 `/api/data`。
- 提交时使用 SQLite `ATTACH + BEGIN IMMEDIATE` 同事务更新结果库和版本库，并在提交前刷新唯一的 `latest-rollback` 应急检查点。
- 历史恢复采用反向提交，不删除已有提交；外部脚本改变正式库后，工作区会锁定并拒绝自动合并。

## 启动

演变详情中的“引文核验”默认使用 DeepSeek 官方 Chat Completions：

```bash
export SONG_EVIDENCE_LLM_API_KEY='...'
# 默认值，只有需要显式覆盖时才设置：
export SONG_EVIDENCE_LLM_BASE_URL='https://api.deepseek.com/chat/completions'
export SONG_EVIDENCE_LLM_MODEL='deepseek-chat'
```

也可以设置 `SONG_EVIDENCE_LLM_ENV_FILE`，从指定环境文件中只读取 `DEEPSEEK_API_KEY`；服务不会加载文件中的其他配置。直接设置 `DEEPSEEK_API_KEY` 同样可用。前端和 Git 构建产物都不会包含密钥。

核验只把当前时间点 ID 和引文行 ID 发送给本地后端；后端从正式只读库重新读取事件和逐字引文。结果分为“支持”“相关但证据不足”“直接冲突”“完全无关”四级：前三类必须返回并高亮逐字相关片段，只有完全无关允许没有片段，并以更高风险显示。调用模型前不预先用整段 quotation 标记词条原文；模型生成后才按返回片段同步标记原文引文与词条原文。核验结果写入独立的 `*.evidence-reviews.db` 旁路缓存，刷新页面或重启服务后会自动恢复；正式辞典库和结构化结果库保持只读。结果仅表示本条引文与该结构化事件的证据关系，不代表史实确认。

```bash
cd vis/ch1t12-design-vis
./run.sh
```

默认地址：`http://127.0.0.1:8650/`

`node_modules` 与 legacy 项目共用，不要在本目录运行 `pnpm install`。

## 主要文件

```text
server.py
src/App.vue
src/components/DesignTemplateCanvas.vue
src/components/CoarseTimelineCanvas.vue
src/utils/coarse_timeline.js
```

## 接口

- `/api/data`：ch1t12 实体、时间点、层级关系、编制关系、引用和辞典原文
- `/api/revisions/state`：当前 HEAD、草稿游标和编辑锁
- `/api/revisions/draft/operations|preview|undo|redo|discard`：持久草稿及增量预览
- `/api/revisions/commit`：原子提交当前草稿
- `/api/revisions/commits[/<hash>]`：线性提交历史与逐项差异
- `DELETE /api/revisions/commits/<hash>`：撤销并永久删除当前最新提交；基线、中间提交或草稿非空时拒绝
- `/api/revisions/restore-preview|restore`：预览并创建恢复提交
- `/api/revisions/normalize-time`：只解析原文纪年，不写数据库
- `POST /api/evidence-review`：按时间点与引文行只读调用 LLM，返回逐条引文支持审核结果
- `/api/design/hierarchy.svg`：原始可编辑层级画板
- `/api/design/composition.svg`：原始可编辑编制画板
- `/api/design/*.ttf|otf`：设计包字体
- `/api/health`：服务状态

## 当前边界

- SVG 中已有的示例机构名称会按数据库同名实体绑定；设计稿没有预留槽位的额外实体不会凭空新增图形。
- 辞典按实体标题精确匹配，标题不一致的实体可能暂时没有辞典正文。


### 时间线区域尺寸调整

四泳道之间的分界线、原文栏左侧分界线、时间未定栏左侧分界线，以及原文／校订／AI 的横向分界线均支持拖动。只重新分配相邻区域的空间，日期坐标、历史时间轴与固定存续主线共同更新。泳道保留最小可读高度；未手动设置时仍按内容自动分配。

手柄悬停高亮；方向键每次调整 8 个设计像素，Shift＋方向键调整 24；Esc 取消当前拖动；双击或 Enter 恢复该类默认尺寸（泳道恢复自动分配）。尺寸保存在本机浏览器 `song-timeline-pane-layout-v1`，切换实体或刷新仍保留，不写入历史数据。校订窗口仅在进入修改或打开修改工作区时出现，对应手柄也随之显示。

### 演变页新字段引文核验

演变页使用 `/api/timeline-evidence-review`，GET/POST 参数为 `timeline_event_id` 和 `citation_row_id`。服务从正式库的 `TimelineEvents` 读取事件描述及字段，验证引文与事件的追溯关联；不接收浏览器自行提供的事实值。

核验项目为事件描述、`entity_id`、`lane`、`event_type`、`time_type`、`event_time`；关系事件增加 `relation_type`、`source_entity_id`、`target_entity_id`；编制事件增加 `staff_type`、`staff_quota`。`review_status` 不由模型自动确认。新提示词使用 exact/range/unknown，range 为事件发生时间范围；不使用旧 lifecycle_effect。核验框按适用字段展示，点击展开依据、理由和建议。

新事件、字段值、引用内容均参与缓存指纹，与旧时间点核验结果隔离。未提交的校订值与服务返回字段不一致时，不展示该结果为当前值的通过状态。原层级页的时间点接口保持独立。

### 词条原书页图

端点词条标题旁的图片按钮读取 `dictionary_pages.json`，页码由 MinerU 的印刷页码与 PDF 页序映射，跨页范围由词条长原文片段匹配生成，不按“下一词条页码”猜测。OCR 与数据库文字差异过大时可能漏掉续页，需要复核并重新生成清单。原始 PDF 不入库，默认从当前仓库或 Git 主仓库的 `data/original` 读取，也可设置 `SONG_DICTIONARY_PDF_DIR`。页图使用本机 `pdftoppm` 渲染并缓存于临时目录。

生成命令：`python3 scripts/build_page_manifest.py <包含original与ocr-results的data目录> <辞典数据库> dictionary_pages.json`。
