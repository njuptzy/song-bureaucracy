# 辞典引文与古籍原文关联（第一版）

独立分支 `codex/citation-source-linking`；代码恢复基线 `b4660cf`。
本模块不修改现行可视化、正式辞典／结果库或服务。所有结果写显式指定的独立 SQLite 旁路库。`.runtime/` 中的库、报告和模型均不入 Git。

## 已实现

- 只读导入辞典 `chapter1t12` 的正文及 JSON 字段；记录引用所在字段、原字和半开字符区间。
- 《宋史》《宋会要／宋会要辑稿》别名、章节及“同前书”解析；支持前置／后置引文和嵌套引号；不猜无引号转述。
- 导入已下载 JSON 来源记录，保存原文、源链接、版本标识、哈希；导入时建立内容稳定的章节 ID。
- NFKC、字符级 OpenCC 简繁归一；保留规范化位置到原文位置的映射。
- 字符 2/3-gram 的 FTS5 BM25 候选检索，按书与章节限定；不足时明确标记扩大到同书已收录章节。
- 全引文参与的半全局编辑距离；显式省略号使用有序片段动态规划。当前为单位编辑代价，尚未实现仿射缺口／OCR 混淆字加权。
- 可选本地 Sentence Transformers 向量索引与 RRF 融合；未安装可选依赖不会影响 BM25 基线。没有真实运行混合检索时不得声称已验证模型效果。
- 版本化试跑、候选证据、独立人工确认／驳回日志、左右对照静态 HTML。报告本身不写库，确认使用 CLI。

目前没有生成式 LLM 判断、神经 reranker、浏览器内确认操作或主前端集成。相似分数是启发式指标，不是概率；自动文本匹配不等于人工确认或史实正确。

## 运行

从本 worktree 根目录执行，推荐独立虚拟环境：

```sh
python3 -m venv source_linking/.venv
source_linking/.venv/bin/pip install -r source_linking/requirements.txt
source_linking/.venv/bin/python -m source_linking build \
  --dictionary data/database/song_bureaucracy_dictionary_ch1t12.db \
  --corpus '/Users/zhanyi/Downloads/宋代官制参考古籍/横排文字阅读版' \
  --db source_linking/.runtime/example.db
source_linking/.venv/bin/python -m source_linking match \
  --db source_linking/.runtime/example.db --covered-sample --limit 60
source_linking/.venv/bin/python -m source_linking report \
  --db source_linking/.runtime/example.db --output source_linking/.runtime/example.html
```

`build` 拒绝覆盖任何已有路径。所有写命令校验数据库专用 `application_id`；试跑／审核／向量索引写入前使用 SQLite 在线备份生成 `*.latest-rollback.db`。输入库以 `mode=ro` 打开。

`match --limit 0` 处理全部引用；加 `--covered-sample` 只处理有直接引文且已收录对应章节的引用，哈希顺序使样本分布不局限辞典前几条。这种样本不代表全辞典覆盖率。`--entry 101` 限制词条。

单句检索：

```sh
python3 -m source_linking query --db source_linking/.runtime/pilot.db \
  --book songshi --chapter 161 --quote '宰相之職，佐天子，總百官，平庶政，事無不統。'
```

人工确认（参数从报告中复制；理由必填，确认候选必须属于该次试跑）：

```sh
python3 -m source_linking review --db source_linking/.runtime/pilot.db \
  --run 2 --citation 引用ID --candidate 候选ID --action confirm --reason '已核对原文及章节'
```

记录为追加日志，不覆盖自动结果；再次导出该 run 的报告可看到最新人工状态。

## 可选向量检索

使用本地模型，不向远程推理 API 发送辞典或古籍。模型权重默认仅从本地读取，显式 `--download-model` 才允许下载。模型名称不代表已对古汉语验证。

```sh
source_linking/.venv/bin/pip install -r source_linking/requirements-vector.txt
source_linking/.venv/bin/python -m source_linking embed \
  --db source_linking/.runtime/pilot.db --model /absolute/path/to/local/model
source_linking/.venv/bin/python -m source_linking match \
  --db source_linking/.runtime/pilot.db --covered-sample --limit 60 --hybrid
```

当前保存编码器最大序列长度，但长窗口可能被编码器截断；文本对齐仍读取完整窗口。后续需通过人工金标比较 BM25、向量、融合的 Recall@k 与误确认率后选择默认模型。模型首次应用不自动启动下载或远程付费请求。

## 数据边界与限制

- 当前来源为维基文库《宋史·职官志》161—172卷及中华典藏《宋会要辑稿·职官》1—54、65—79卷。仅这81个章节；不是全书。出版底本未确认，网络文本含错字、缺字、校注混排。
- “某之某”页码保留在 locator 中，尚未映射到出版版本页码，不能宣称页级核实。
- 保存的是从下载记录构造的连续章节文本（段落用双换行连接），所有 document_spans 以该不可变 raw 字段为准；不是 PDF 页码或 HTML 字节位置。
- 候选窗口1200原文字符，步长600（600字重叠）；引文最多400规范化字符、候选最多1500规范化字符。超限明确待复核；跨窗口很长的节引可能漏召回。
- `auto_matched` 仅允许有确定章节、至少20规范化字符、无歧义警告的完整精确匹配，且候选分差足够、指定章节全文精确出现恰一次。仍需检查来源版本。
- 不识别所有 OCR 书名讹误、无书名号出处、所有破损引号或跨字段“同上”。`locator_only` 也可能意味着引用提取失败，不应解释为原书一定没有引文。
- `corpus_missing` 与 `not_found_in_available_corpus` 分开；后者仍可能由 OCR、节引或检索漏召回造成，不是引用错误判断。
- 报告只展示前五候选；候选重排基于文本覆盖／一致性，尚无统计校准。不把这次试跑计数当作准确率。

## 验证

```sh
python3 -m unittest discover -s source_linking/tests -v
python3 -m compileall -q source_linking
git diff --check
```

测试覆盖位置还原、OCR错漏字、重复歧义、分段顺序、章节缺收、跨章放宽、旁路库保护与安全输出。未运行浏览器自动化；静态报告布局尚未浏览器目视验收。

## 在可视化前端点击引用

在本 worktree 构建前端后，为服务显式指定已完成匹配的旁路库：

```bash
pnpm --dir vis/ch1t12-design-vis build
python3 vis/ch1t12-design-vis/server.py --port 8665 \
  --source-links-db source_linking/.runtime/verified-0922.db \
  --revisions-db source_linking/.runtime/preview.revisions.db \
  --evidence-reviews-db source_linking/.runtime/preview.evidence.db
```

详情正文中带下划线的《宋史》《宋会要辑稿》及《宋会要·职官》等引用可点击，右侧展示辞典引文、古籍文字片段、匹配高亮、候选和来源链接。支持 Enter/空格打开、Esc 关闭。使用最新已完成匹配批次；仅只读查询，不触发模型或修改正式库。缺卷、无匹配、仅出处、歧义和自动匹配分别显示；网络录入本不是经过版本校勘的定本。

接口：`GET /api/source-links?text=当前显示正文&book=songshi或huiyao&locator=点击的出处`。未配置关联库时返回 enabled=false。显示文本已变更而不能精确对应时返回空结果；不会做即时模糊推断。`同前书`等未显式书名的显示文字暂不生成独立点击入口。

### 2026-10-20：仪制、食货补充

新增《宋会要辑稿·仪制三》《食货五十二》的中华典藏文字录入本，分别使用 `huiyao_yizhi`、`huiyao_shihuo` 索引空间，避免与职官同卷号混检。原文保留校勘字和注释，不宣称核实出版底本或“之38”“之13”的原书页码。其它仪制／食货卷次仍显示未收录。

`python3 -m source_linking.supplement OLD NEW JSON_DIRECTORY` 通过 SQLite 在线备份创建全新旁路库、追加来源及索引，重算相关分类的引用结果；旧库不修改，输出已存在则拒绝。补充 JSON 需要 `book, chapter, title, url, paragraphs, edition`。当前本地数据为 `.runtime/supplement-1020/`，扩展库为 `.runtime/expanded-1020.db`。启动时将 `--source-links-db` 指向该扩展库。

只有出处、没有直接引语的记录提供“词条相关段落”或“所引卷正文”浏览。优先定位与词条同名的小目，保留其它提及位置；浏览不产生引文高亮，也不判为自动匹配。两处药蜜库引用已通过 HTTP 校验对应分类、卷次和来源。

## 8150 系统的可折叠右栏

当前工作树由 App 统一管理引用选择，`SourceEvidenceSidebar.vue` 通过 slot 挂载在各画布内部：层级/编制使用 SVG foreignObject，演变使用原生 timeline-stage 容器。SVG 加载完成才挂载右栏；重建 SVG 时复用原阅读组件，不另算屏幕缩放或使用页面浮层。层级/编制详情里的 SVG 引用和演变原文里的 HTML 引用统一打开右栏。点击引用自动展开；收起用 `v-show` 保留内容与滚动位置，展开状态记录在本机 localStorage。右栏使用1920×1080画板坐标，与左栏同顶边、底边和缩放；展开时仅调整中间层级／编制与底部年份轴的可用宽度，不缩小整张画板。演变视图在原证据栏区域展开，收起后恢复原内容。使用现有纸张纹理、方正宋体、棕色细线和原文高亮色。右栏只读，不参与人工修订。

从本工作树根目录启动（替换现有 8150 前先确认进程归属）：

```bash
python3 vis/ch1t12-design-vis/server.py --host 127.0.0.1 --port 8150 \
  --source-links-db source_linking/.runtime/expanded-1020.db
```

其余数据及人工修订参数沿用 8150 原服务配置；不从 8665 复制正式结果库或修订库。该旁路文件是通过 SQLite 在线备份独立复制的，`.runtime` 不纳入 Git。
