# 主目录 main 整合与清理记录

日期：2026-11-09。按用户要求，保留 agent-v0612 抽取代码及当前系统主代码，删除旧执行代码和演示入口，使用 Git 保留恢复点。

## 结果

- 主目录 main 保留最新 `agent-v0612/`；补取依赖的事务写入器迁为 `agent-v0612/entry_writer.py`。
- 当前 8150 系统的 e77f 源码与未提交改动已合入 main，包含 `source_linking/`、服务后端、实时沿革生成器及测试。
- 移除旧 `agent/`、`agent_v0303/`、`process/` 批次与预处理执行代码、`visualization/`、旧 v2、独立三司实验、年度阅读器、Excel 对照工具及主前端内的实验入口。
- 保留当前系统所需的纪年、分类、事件契约、补取写入及维护工具；这些依赖不因位于 backend 而视为残余代码。
- 移除失效部署脚本；新的本地统一入口是根目录 `run-current.sh`。本次没有向远程服务器发布。
- 前端只构建 main，`dist` 不再跟踪；`node_modules` 移至当前系统目录，修复包链接并生成独立锁文件。legacy 仅留依赖兼容软链，避免历史工作区断链。
- 历史非代码资源保留在 `data/retired-artifacts/20261109/`；逐项移动路径见 `moves.json`。可重建的旧 dist、缓存已清理。原书、正式数据库、当前素材、报告和抽取记录保留。

## Git 恢复点

| 用途 | 引用 | 提交 |
| --- | --- | --- |
| 主目录清理前源码，包括未提交抽取改动 | codex/recovery-20261109-main | fbddb6870c3f6fdd9e8abb984735af4bb1d505be |
| 8150 当前源码，包括 e77f 未提交实现 | codex/recovery-20261109-live | adb137b56bc6cfaf42f0d9d8c6ba12752276ac7f |
| 未跟踪／被忽略的旧源码及 Notebook | codex/recovery-20261109-retired-code | a3cc87539ddcaf8bf3c09c4f1a4cb18d6043b7af |
| 整合当前系统、尚未执行本轮清理 | main 的整合提交 | 2d1449ea8f6541cd28a46297b601d29c3dbe3986 |

整合采用明确的源码范围：保留主目录最新抽取实现，以 e77f 当前系统代码替换对应系统目录，并保留双方 Git 历史；没有把其他分支的实验代码或数据库版本整体覆盖到 main。旧分支／工作区保留用于恢复与数据承载，不再运行独立功能服务。

清理提交的标题为 `清理：仅保留抽取与当前系统，统一main入口并保存恢复路径`。用下面命令查找实际提交，再检查工作区并执行 `git revert <该提交>` 撤销代码清理：

```bash
git log --oneline --grep='清理：仅保留抽取与当前系统'
```

针对单个旧文件可用 `git show codex/recovery-20261109-main:路径` 查看；未跟踪旧源码从 retired-code 恢复分支查看。清理前主目录已有未提交内容，不要使用 `git reset --hard` 或 `git clean` 回滚。非代码历史资源的移动不由 Git 自动撤销，按 `moves.json` 在确认原路径空闲后移回。

## 运行状态与数据边界

8150 已从 e77f 代码切换为 `/Users/zhanyi/Desktop/work/song-bureaucracy/vis/ch1t12-design-vis/server.py`。正式结果库、辞典、修订旁路库、核验缓存与原文关联库仍使用原有 e77f 路径；没有迁移或合并数据库，不可删除 e77f 数据目录。

当前进程启动参数记录在 `data/runtime/main-8150-launch.json`，旧启动参数记录在 `data/runtime/pre-main-8150-launch.json`，日志是 `data/runtime/main-8150.log`。这些运行状态文件不入 Git。

已停用以下旧 macOS 启动项，原 plist 保留：

- com.zhanyi.song-bureaucracy-8050
- com.zhanyi.song-bureaucracy-8060
- com.zhanyi.song-bureaucracy-8650
- com.zhanyi.song-bureaucracy-sansi-atlas（8670）
- com.zhanyi.song-yearly-reader-8774

若确实要恢复某个旧服务，应先恢复其源码及资源，确认端口空闲，再运行 `launchctl enable gui/$(id -u)/<标签>` 和 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<标签>.plist`。不应在清理后的缺失代码上直接重新启动。当前 8150 与原先一样由进程启动，没有新增登录自动启动项。

回到旧 8150 代码时，先停止 `main-8150-launch.json` 记录的进程，再依据 `pre-main-8150-launch.json` 中的 cwd 和 command 启动；保留相同数据路径，不执行数据库恢复或草稿提交操作。代码回退与 SQLite 恢复是不同操作。

## 验证证据

| 验证范围 | 结果 |
| --- | --- |
| 前端 utils、当前沿革图、运行脚本 | 933 项通过 |
| 共享存废语义 | 8 项通过 |
| agent-v0612 抽取与补取 | 72 项通过 |
| vis/tests 后端与修订契约 | 125 项通过 |
| 主服务独立测试 | 110 项通过 |
| 原文关联模块 | 49 项通过 |
| 前端生产构建 | 通过；仍有大 chunk 提示，不影响构建成功 |
| Shell 语法与 Python 编译 | 通过 |

在线备份正式结果库到临时目录后，以 main 源码启动独立临时服务，验证首页、首屏数据、太府寺详情、太府寺实时沿革、沿革 HTML 与 JS 均返回 HTTP 200；首屏 7,155 个实体，太府寺范围 91 个机构。该测试前后正式结果库 SHA256 相同。临时服务和数据库副本已清理。

随后切换实际 8150，核对进程工作目录和健康接口。未运行浏览器自动化，未进行目视布局验收，未触发真实模型请求。模型测试使用 mock，测试产生的异常日志含预期错误分支，不代表调用了线上模型。

## 后续文档与残余演示清理

用户追加要求删除无用文档后，以 `codex/recovery-20261109-before-docs`（`b1792475`）保存文档清理基线。删除以下 9 份明确过期或空壳文档：

- `doc/Agent文档.0120.md`
- `doc/Agent文档.0126.md`
- `doc/Agent文档.0205.md`
- `doc/Agent文档.0211.md`
- `doc/信息结构化.0117.md`
- `plans/plans.20260209.md`
- `doc/三司数据整理.md`
- `vis/docs/timescape-overview.md`
- `vis/docs/assets/timeline-glyphs/imagegen-attempt.md`

同时删除 `vis/docs/cases/` 中 16 个不再被当前系统引用的旧演示构建脚本、HTML、JS 与 CSS；其数据、逐字证据、人工评估和待核笔记保留。所有被删除文件均已存在于文档清理前的 Git 提交中。

保留根目录三司整理、研究笔记、错误清单、人工结果分析、UI 实测中的正式修订证据和当前契约。更新原文关联模块的 main 集成说明，并为容易误读为现状的四份时间线文档标明适用范围。

文档清理提交标题为 `清理：删除过期设计文档与残余演示，保留史料证据`。回滚本轮文档清理可查找该提交并执行 `git revert`；需要连同前一轮代码清理一起撤销时，按逆序分别 revert 文档清理提交和 `b1792475`。

## reports 目录专项清理

2026-11-09 按用户追加要求清理：10 张旧演变布局截图、2 份 2026-09-13 验证 JSON、1 份 2026-08-01 旧库时间统计报告、5 张已修复 UI 故障或纯布局回归截图，共 18 个文件（约 48.2 MiB 工作区文件）。

删除前全部文件（含原先未跟踪的截图）已保存到 `codex/recovery-20261109-reports`，提交 `4ef977416149f725398f8f8b5c9063fc264f5d48`。使用 `git restore --source=codex/recovery-20261109-reports -- <具体文件路径>` 可按需恢复；恢复前检查目标文件，避免覆盖后续修改。Git 内的恢复对象仍占存储空间，本次不清除 Git 历史。

保留 7 张原书／修订前后／核验截图、三份正式数据修订记录、历史引文和人工核对报告、配套三司研究 JSON、不确定性报告及本记录。相关附件链接已更新。时间标准化命令仍可生成新的运行报告；删除旧报告不改变代码默认输出路径，也未重新运行数据处理。

## tmp 目录专项清理

2026-11-09 按用户追加要求处理项目 tmp。清理前共 838 个普通文件（含 270 个 SQLite 文件，其中一个无扩展名）及 3 个依赖软链，总计 4,922,906,410 字节。删除前两次检查未发现进程打开该目录中的文件；没有触碰正式库。

- 34 份旧脚本、修复 SQL 与补丁存入 Git 恢复分支 `codex/recovery-20261109-tmp-code`，提交 `955491322f1a8570e602e4f8040aa7e8258c2bef`。
- 数据库副本、备份、原始资料、研究文稿中间材料及其他非代码文件压缩到 `data/retired-artifacts/20261109/tmp-data.tar.gz`；Finder 缓存不归档。归档内每个普通文件均已读回验证 SHA256，软链目标也已核对，再删除原件。
- 文件路径、原大小、原 SHA256、存储位置和归档 SHA256 记录在 `data/retired-artifacts/20261109/tmp-manifest.json`。归档大小 849,240,100 字节（约 0.85 GB），净减少约 4.07 GB，未把 4.92 GB 数据写进 Git。
- 项目 `tmp/` 现为空。恢复非代码材料可在确认目标路径空闲后，从项目根执行 `tar -xzf data/retired-artifacts/20261109/tmp-data.tar.gz`；代码按需从上述 Git 分支恢复到原路径。旧依赖软链只作历史记录，不保证已清理的旧系统可以直接运行。
- 本轮在系统 `/tmp` 产生的 12 个日志、清单及临时索引文件已读回校验后归档至同目录的 `cleanup-session-files.tar.gz`，随后移除；没有清空系统 `/tmp` 或删除其他任务文件。

清理后 8150 健康接口正常。此次只处理临时文件和恢复记录，没有修改业务代码，未运行浏览器或调用模型。

## 浏览器产物清理与背景资源修复

2026-11-09 清理主目录及 e77f 的 `.playwright-cli/`，共 106 个文件、16,042,576 字节。删除前确认没有打开目录内文件的进程，逐文件归档并读回校验 SHA256，归档为 `data/retired-artifacts/20261109/playwright-cli.tar.gz`，内部按 `main/`、`e77f/` 区分。未操作其他浏览器进程，归档不纳入 Git。

用户截图反馈沿革图出现纯色底板后，查明 main 缺少 `public/sansi-direct/main-project/paper.png`，原地址返回 HTML 而非图片。补回与 e77f 原件 SHA256 一致的纸纹资源并纳入 Git（`6e9151b0`）；构建通过，8150 地址返回 `200 image/png`、2,990,383 字节。没有改变背景样式，没有运行浏览器自动化，实际刷新后的视觉效果待用户确认。
