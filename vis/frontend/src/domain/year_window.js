/**
 * 局部时间轴（如 CBDB 任官分布条）年份视窗范围计算、缩放平移、自适应刻度与无重叠泳道分配工具。
 */
// 小型年份轴的可见范围：默认取数据自身的最早到最晚年份，两端各留约 4%，跨度至少 8 年；
// 缩放与平移都不越出这个默认范围（与左栏机构时间线当初的规则一致，不强行拉到 960–1279）。
const PAD_RATIO = 0.04;
const MIN_EXTENT = 8;
const MIN_SPAN = 3;

/**
 * 根据有效年份集合计算带两侧边距与最小跨度保底的默认年份总范围。
 * @param {number[]} years 年份数值数组
 * @returns {[number, number]|null} `[lo, hi]` 范围或空输入下的 `null`
 */
export function yearExtent(years) {
  const valid = years.filter((year) => Number.isFinite(year));
  if (!valid.length) return null;
  let lo = Math.min(...valid), hi = Math.max(...valid) + 1;
  const pad = Math.max((hi - lo) * PAD_RATIO, (MIN_EXTENT - (hi - lo)) / 2, 0);
  return [lo - pad, hi + pad];
}

/**
 * 将候选视窗 `[start, end]` 限制在总跨度 `extent` 与最小跨度约束内。
 * @param {number} start 候选起点年份
 * @param {number} end 候选终点年份
 * @param {[number, number]} extent 允许的总范围边界
 * @returns {[number, number]} 裁剪后的合法视窗
 */
function clampWindow(start, end, extent) {
  const span = Math.min(Math.max(end - start, Math.min(MIN_SPAN, extent[1] - extent[0])), extent[1] - extent[0]);
  const from = Math.min(Math.max(start, extent[0]), extent[1] - span);
  return [from, from + span];
}

// factor < 1 放大；anchor 为光标所在年份，缩放前后它在轴上的位置不变。
/**
 * 以锚点年份为不动点按比例缩放当前视窗。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @param {number} factor 缩放倍率
 * @param {number} anchor 锚点年份
 * @returns {[number, number]} 缩放后的视窗
 */
export function zoomWindow(view, extent, factor, anchor) {
  const ratio = (anchor - view[0]) / (view[1] - view[0]);
  const span = (view[1] - view[0]) * factor;
  return clampWindow(anchor - span * ratio, anchor - span * ratio + span, extent);
}

/**
 * 将当前年份视窗平移指定年数并限制在总边界内。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @param {number} years 平移年数
 * @returns {[number, number]} 平移后的视窗
 */
export function panWindow(view, extent, years) {
  return clampWindow(view[0] + years, view[1] + years, extent);
}

/**
 * 判断当前视窗是否已展示完整总跨度（无需启用拖拽平移）。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @returns {boolean} 是否处于全跨度状态
 */
export function isFullWindow(view, extent) {
  return view[0] <= extent[0] + 1e-6 && view[1] >= extent[1] - 1e-6;
}

// 刻度：取 1、2、5 的十进倍数中使刻度不多于 maxTicks 个的最小步长。
/**
 * 为当前视窗挑选规整十进制步长生成不超过上限数量的刻度年份。
 * @param {[number, number]} view 当前视窗
 * @param {number} [maxTicks=4] 最大刻度数量
 * @returns {number[]} 刻度年份列表
 */
export function yearTicks(view, maxTicks = 4) {
  const span = view[1] - view[0];
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200].find((value) => span / value <= maxTicks) || 200;
  const ticks = [];
  for (let year = Math.ceil(view[0] / step) * step; year <= view[1]; year += step) ticks.push(year);
  return ticks;
}

// 任职区间逐条排到不重叠的行里（贪心，先到先占最上面一行）；超过 maxLanes 的叠在最后一行。
/**
 * 按贪心首空轨策略为一组起止年份区间分配不超过最大行数的泳道编号。
 * @param {Array<{ start: number, end: number }>} spans 待排布区间列表
 * @param {number} [maxLanes=8] 泳道数量上限
 * @returns {Array<object>} 附加 `lane` 属性后的区间列表
 */
export function assignLanes(spans, maxLanes = 8) {
  const ends = [];
  return spans.map(({ start, end }) => {
    let lane = ends.findIndex((last) => last < start);
    if (lane < 0) lane = ends.length < maxLanes ? ends.length : maxLanes - 1;
    ends[lane] = Math.max(ends[lane] ?? -Infinity, end);
    return lane;
  });
}
