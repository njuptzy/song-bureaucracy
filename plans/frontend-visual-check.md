# 截图回归使用说明

本工具只检查本机当前前端，不部署、不写入正式库或修订/模型旁路库。

## 一条命令

先用现有方式运行主系统（默认 `http://127.0.0.1:8150`）。在仓库根目录：

```bash
npm --prefix vis/ch1t12-design-vis run build
npm --prefix vis/ch1t12-design-vis run visual -- --baseline
```

第二条命令生成 21 个场景 × 4 个视口 × 2 个内核的截图、并排图、内核差异图和 HTML 汇总页。输出位于仓库 `tmp/visual-check/<UTC时间戳>/`。这与界面采用的 Asia/Shanghai 时区无关。

后续与指定基准比较：

```bash
npm --prefix vis/ch1t12-design-vis run visual -- --compare /绝对路径/基准目录
```

完整基准所有行为通过后，工具才写 `tmp/visual-check/baseline.txt`；之后不带参数运行 `visual` 会自动与该基准比较。有旧缺陷的候选基准可以显式 `--compare`，但不会静默成为“全通过”的默认基准。

## 环境与选项

- 已授权的新增开发依赖仅 `playwright`，由 `pnpm-lock.yaml` 锁定。图像并排与像素比较使用 Node 内置模块，不引入图像依赖。
- 首次安装浏览器：`pnpm --dir vis/ch1t12-design-vis exec playwright install webkit chromium`。macOS 优先使用 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；可用 `CHROME_EXECUTABLE` 指定，其他环境使用已安装的 Playwright Chromium。
- `--url` 只能指定 `localhost`、`127.0.0.1` 或 `::1`，拒绝公网地址。
- `--entries-db` 或 `SONG_ENTRIES_DB` 指定只读结果库；默认与当前 `run-current.sh` 的 e77f 数据路径一致。仅首次录制机构沿革快照时需要，回放直接使用冻结的响应。
- 定向诊断示例：`--scenes default,search-results --viewports 1728x1000 --engines webkit`。部分矩阵不会提升为正式基准。
- `--out` 可指定全新输出目录。拒绝非空目录以及基准目录内部路径，避免覆盖基准。

## 报告和边界

`index.html` 按场景和视口筛选；左图 Chromium、右图 WebKit。`report.json` 记录源码和包哈希、浏览器版本、数据响应指纹、断言、字体状态、错误、拦截请求和耗时。

退出码：`0` 表示行为/文件核对通过且同内核无未审像素差（基准录制不要求两个不同内核逐像素相同）；`1` 表示失败；`2` 表示与基准存在待人工审核差异。PNG 差异使用白底合成后通道差大于 24 的像素，尺寸不同区域必计入差异；不能把像素一致等同于历史语义正确。

每次使用新 context，固定初始状态。等待导航提交、主 SVG、字体和几何稳定，不使用 `networkidle`。实际界面数据被冻结为正式态；修订是空草稿、模型无结果、CBDB 未接入，报告明确列出这些替代条件。未知 API、外部网络和所有非 GET/HEAD 请求被拒绝。机构快照通过现有只读适配器离线构建，避免沿革 API 顺带访问当前草稿。

首轮录制会核对采集前后的数据版本，变化则基准无效。回放缺少响应或哈希不符会失败，不从当前库静默补齐。首页、JS/CSS 的实际服务响应必须与本地 `dist` 字节一致。报告中的耗时包含加载与稳定等待，仅用于测试诊断，不作为阶段 8 的渲染性能结论。

阶段 1 尚未修改应用结构，基准里保留已有跨内核缺陷。人工目视记录与应用行为失败见 `frontend-refactor-phase-1.md`。
