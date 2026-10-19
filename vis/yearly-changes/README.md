# 宋代官制逐年文字阅读器

独立只读页面；不修改原有 8050 应用和数据库。按年阅读机构、官职的变化，支持文本筛选、分类、按需展开引文、分页，以及导出全部当前筛选结果为 Markdown。

## 运行

从仓库根目录运行，无额外依赖：

```bash
python3 vis/yearly-changes/server.py --port 8774
```

打开 <http://127.0.0.1:8774/>。默认源为 `data/database/song_bureaucracy_entries_ch1t12.db`，可用 `--db` 指定。启动时以只读 SQLite 事务建立内存快照；重新启动读取最新数据。静态资源仅允许明确列出的文件，数据端点只读，不提供数据库下载或修改入口。

本机已注册独立 launchd 服务 `com.zhanyi.song-yearly-reader-8774`，不会替换 8050。刷新本机快照可执行 `launchctl kickstart -k gui/$(id -u)/com.zhanyi.song-yearly-reader-8774`。配置位于用户 Library/LaunchAgents；只监听回环地址。

可选导出完整 JSON 文件（证据单独输出）：

```bash
python3 vis/yearly-changes/export_data.py --output-dir vis/yearly-changes/snapshot
```

## 数据口径

- 默认仅展示具体变化类型的 `Timepoints` 或有明确人工变化分类的 `Relationships`。静态关系、一般记载、占位和辅助记录不进入列表、年份计数或导出。记录数不是去重历史事件数，也不是“改革次数”。
- 基础文本与类型以当前主表为准；`TimelineEvents` 只提供明确的 `field_overrides` 人工覆盖，不能用旧派生文本覆盖新数据。不再重复展示 E/X 派生记录。
- 可选“变化及待核线索”仅补充未分类但有变化动词或启用／停用字段的记录，明确标为待核。它们默认不展示；文字线索不自动修正事件类型。已有类型也不代表史实已经逐条核验。
- 用现行纪年解析器读取原始时间，不依赖可能过期的 `NormalizedTimes`。明确年份按年归档，跨年、模糊、未知和宋代范围外分别显示。年月日为原始历法排序，不转成公历月日。
- 导出层额外检查“某年前／后”、未完整解析的区间及括注年份冲突，遇到这些情况保守转为待核；不修改共享纪年解析器或数据库。
- 关系仅在两端同一确切宋代年份或有明确人工时间覆盖时归年；两端年代不一致不擅自决定发生年，不把跨度当作存续期。同年归档也不表示关系在该年新增。
- 关系引用仅取关系自身及其人工事件引用；端点事件作为背景单独列出。没有引文明确标注缺失，不用实体整条原文代替。
- 只按主表 ID 区分记录，不做推测性的历史事件聚合。某年没有记录不表示历史上没有变化。

## 验证

```bash
python3 -m unittest discover -s vis/yearly-changes -p 'test_*.py'
node --test vis/yearly-changes/model.test.mjs
node --input-type=module --check < vis/yearly-changes/app.js
```

修改前恢复点：`14e048913076234618ef3d566adcac9b286b553c`。此目录为新增文件，不涉及其他工作区的未提交改动。
