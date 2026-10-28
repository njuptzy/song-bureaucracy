// 小型年份轴的可见范围：默认取数据自身的最早到最晚年份，两端各留约 4%，跨度至少 8 年；
// 缩放与平移都不越出这个默认范围（与左栏机构时间线当初的规则一致，不强行拉到 960–1279）。
const PAD_RATIO = 0.04;
const MIN_EXTENT = 8;
const MIN_SPAN = 3;

export function yearExtent(years) {
  const valid = years.filter((year) => Number.isFinite(year));
  if (!valid.length) return null;
  let lo = Math.min(...valid), hi = Math.max(...valid) + 1;
  const pad = Math.max((hi - lo) * PAD_RATIO, (MIN_EXTENT - (hi - lo)) / 2, 0);
  return [lo - pad, hi + pad];
}

function clampWindow(start, end, extent) {
  const span = Math.min(Math.max(end - start, Math.min(MIN_SPAN, extent[1] - extent[0])), extent[1] - extent[0]);
  const from = Math.min(Math.max(start, extent[0]), extent[1] - span);
  return [from, from + span];
}

// factor < 1 放大；anchor 为光标所在年份，缩放前后它在轴上的位置不变。
export function zoomWindow(view, extent, factor, anchor) {
  const ratio = (anchor - view[0]) / (view[1] - view[0]);
  const span = (view[1] - view[0]) * factor;
  return clampWindow(anchor - span * ratio, anchor - span * ratio + span, extent);
}

export function panWindow(view, extent, years) {
  return clampWindow(view[0] + years, view[1] + years, extent);
}

export function isFullWindow(view, extent) {
  return view[0] <= extent[0] + 1e-6 && view[1] >= extent[1] - 1e-6;
}

// 刻度：取 1、2、5 的十进倍数中使刻度不多于 maxTicks 个的最小步长。
export function yearTicks(view, maxTicks = 4) {
  const span = view[1] - view[0];
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200].find((value) => span / value <= maxTicks) || 200;
  const ticks = [];
  for (let year = Math.ceil(view[0] / step) * step; year <= view[1]; year += step) ticks.push(year);
  return ticks;
}

// 任职区间逐条排到不重叠的行里（贪心，先到先占最上面一行）；超过 maxLanes 的叠在最后一行。
export function assignLanes(spans, maxLanes = 8) {
  const ends = [];
  return spans.map(({ start, end }) => {
    let lane = ends.findIndex((last) => last < start);
    if (lane < 0) lane = ends.length < maxLanes ? ends.length : maxLanes - 1;
    ends[lane] = Math.max(ends[lane] ?? -Infinity, end);
    return lane;
  });
}
