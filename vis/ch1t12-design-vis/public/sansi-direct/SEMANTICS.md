# 三司沿革图的数据语义

本轮修正只作用于三司 direct 图，不修改正式数据库。原图的机构、编制与关系范围保留。

- `intervals.start/end` 是绘图截面范围，不能直接当作机构的确切存续。`displaySpan`、`timeBasis`、`lifecycleEvidence` 分别保存显示范围、纪年依据与自身存废记录。
- `affiliationRecords` 保存关系编号、两端原始纪年与出处键。`displayParents` 仅安排未定年对象的位置，不能作为共时隶属。
- `links.semanticKind` 来自关系自身引文与当次事件的对应，不由入度、出度或目标时间点类别推断。未能核定的关系保留 `unclassified`，不回写数据库。
- `relationEvidence` 保留全部关系引文、引用与构建记录。事件引用不截成两条，详情不截断原文。
- 明确废止、合并终止、分拆终止、改隶与截面退出分别表示。仅从图中消失不能断言撤销。
- 月日用于年内顺序；模糊纪年的计算锚点、据人物任官推定的日期与明确原始纪年分开标识。

## 重新核查生成

从 `vis/ch1t12-design-vis` 运行，填写实际 API 与唯一主库路径：

```sh
node scripts/build_sansi_direct_semantics.mjs \
  --input public/sansi-direct/data.json \
  --core http://127.0.0.1:8150/data/song-bureaucracy-core.json \
  --entries-db /absolute/path/to/song_bureaucracy_entries_ch1t12.db \
  --output /tmp/sansi-direct-reviewed.json
node --test public/sansi-direct/*.test.mjs
```

脚本只读数据库，若 API 与数据库的时间点不一致则拒绝生成。重复运行会从 `sourceDisplaySpans` 恢复原显示段再核查，不累积修补。审核后替换 `data.json` 并同步实际服务的静态文件。该脚本不扩张原案例范围；原基础导出器的输出不能直接替代经过核查的 direct 数据。

修改前恢复提交：`b65135bb`（`refs/codex-recovery/sansi-semantics-20261025-003830/baseline`）。
