/**
 * 机构沿革单体详图 · 膨胀交界缝非线性时间轴：
 * 1. 为每个稳态时间片 I_k = (t_{k-1}, t_k) 预留名称排版宽度与事件交界缝过渡宽度；
 * 2. 允许超长静默尾段（如 1084–1279）适度压缩，使密集演变期（如 1072–1084）舒展不左挤；
 * 3. 输出与宿主 `evolution:warp` 协议完全兼容的单调可逆 { years, fr }。
 */
import { GEO } from "./layout.js";

/** 将最小像素密度需求分配至各时间切片，归一化为单调 [0, 1] 累积比例。 */
export function distributeNeeds(needs, [r0, r1], available, d0) {
  if (!needs.some((n) => n.density > d0 + 1e-9)) return { warp: null, fits: true };
  const cuts = [...new Set([r0, r1, ...needs.flatMap((n) => [n.a, n.b])].map((t) => +t.toFixed(6)))].sort((p, q) => p - q);
  const pieces = cuts.slice(0, -1).map((t, i) => ({ a: t, b: cuts[i + 1], need: 0 }));
  for (const piece of pieces) {
    for (const n of needs) {
      if (n.a <= piece.a + 1e-5 && n.b >= piece.b - 1e-5) piece.need = Math.max(piece.need, n.density);
    }
  }
  const len = (p) => p.b - p.a;
  const widthAt = (level) => pieces.reduce((s, p) => s + Math.max(p.need, level) * len(p), 0);
  const floorMin = d0 * 0.025;
  const fits = widthAt(floorMin) <= available;
  let floor = floorMin;
  if (fits) {
    // 精确注水求解 widthAt(floor) = available：富余宽度全部归还给长历史时段背景密度 floor，
    // 严禁因 floor 固定偏低导致 total << available 进而把亚年短切片（如 1 个月过渡片）二次等比暴涨数倍。
    let lo = floorMin, hi = d0 * 2;
    while (widthAt(hi) < available && hi < d0 * 64) hi *= 2;
    for (let it = 0; it < 28; it += 1) {
      const mid = (lo + hi) / 2;
      if (widthAt(mid) <= available) lo = mid;
      else hi = mid;
    }
    floor = lo;
  }
  for (const p of pieces) p.density = Math.max(p.need, floor);
  const total = pieces.reduce((s, p) => s + p.density * len(p), 0);
  const years = [r0];
  const fr = [0];
  let acc = 0;
  for (const p of pieces) {
    acc += p.density * len(p);
    years.push(p.b);
    fr.push(acc / total);
  }
  return { warp: { years, fr }, fits, requiredWidth: total };
}

export const warpAt = (warp, m) => {
  const { years, fr } = warp;
  if (m <= years[0]) return fr[0] + (m - years[0]) * (fr[1] - fr[0]) / ((years[1] - years[0]) || 1);
  for (let i = 1; i < years.length; i += 1) {
    if (m <= years[i]) return fr[i - 1] + (m - years[i - 1]) * (fr[i] - fr[i - 1]) / ((years[i] - years[i - 1]) || 1);
  }
  const n = years.length - 1;
  return fr[n] + (m - years[n]) * (fr[n] - fr[n - 1]) / ((years[n] - years[n - 1]) || 1);
};

export const warpInvert = (warp, f) => {
  const { years, fr } = warp;
  for (let i = 1; i < fr.length; i += 1) {
    if (f <= fr[i]) return years[i - 1] + (f - fr[i - 1]) * (years[i] - years[i - 1]) / ((fr[i] - fr[i - 1]) || 1);
  }
  return years.at(-1);
};

export function buildTrackWarpWithExtent(tm, available, distributeFn = distributeNeeds, textWidth) {
  const [r0, r1] = tm.range;
  if (!(available > 120)) return { warp: null, requiredAvailable: available };
  const d0 = available / Math.max(1e-6, r1 - r0);
  const needs = [];
  const need = (a, b, px, cap = 2400) => {
    const lo = Math.max(r0, a), hi = Math.min(r1, b);
    if (hi - lo < 1e-6) return;
    needs.push({ a: lo, b: hi, density: Math.min(d0 * cap, px / (hi - lo)) });
  };
  const tw = textWidth || ((s, size) => String(s).length * size);

  // 收集全部全局分界点（稳态片边界），确保每个稳态片都能放下交界缝 + 基本标签空间
  const breakSet = new Set([r0, r1]);
  for (const lin of tm.lineages.values()) {
    for (const seg of lin.segments) {
      if (!seg.stub) { breakSet.add(seg.start); breakSet.add(seg.end); }
      else breakSet.add(seg.start);
    }
  }
  for (const tr of tm.transitions) breakSet.add(tr.moment);
  const allBreaks = [...breakSet].filter((t) => t >= r0 - 1e-6 && t <= r1 + 1e-6).sort((a, b) => a - b);
  const sliceCount = Math.max(1, allBreaks.length - 1);
  const minSlicePx = Math.min(GEO.BEND_W + 18, Math.max(GEO.BEND_W + 4, (available * 0.46) / sliceCount));
  for (let i = 0; i < allBreaks.length - 1; i += 1) {
    const a = allBreaks[i], b = allBreaks[i + 1];
    const span = b - a;
    // 亚年短过渡片（如粗细粒度 1126..1126.1 仅差 1 个月）仅预留紧凑交界缝宽度，不再虚占大段画布
    const desired = span < 0.45
      ? Math.min(42, minSlicePx)
      : span < 2.5
        ? Math.min(52, Math.max(42, minSlicePx))
        : minSlicePx;
    need(a, b, desired, 2400);
  }

  // 识别多对多改置汇流时刻（M>=2 且 N>=2），为中轴「改置」束腰预留略宽的舒展走廊
  const reorgByMoment = new Map();
  for (const tr of tm.transitions) {
    if (tr.shape !== "reorganize") continue;
    const key = tr.moment.toFixed(3);
    if (!reorgByMoment.has(key)) reorgByMoment.set(key, { t: tr.moment, srcs: new Set(), tgts: new Set() });
    reorgByMoment.get(key).srcs.add(tr.source);
    reorgByMoment.get(key).tgts.add(tr.target);
  }
  const bundleMoments = [...reorgByMoment.values()].filter((g) => g.srcs.size >= 2 && g.tgts.size >= 2).map((g) => g.t);
  const isBundleMoment = (t) => bundleMoments.some((m) => Math.abs(m - t) < 0.03);

  // 为每条机构的每段连续同名称区间预留全名宽度（多年稳态段兼顾内部常设职事脉线标签宽度）+ 紧凑交界缝退让
  for (const lin of tm.lineages.values()) {
    const segs = lin.segments.filter((seg) => !seg.stub);
    const size = lin.role === "root" ? 12.5 : 11.2;
    const maxDutyW = lin.role !== "frame" && lin.duties?.length
      ? Math.min(84, Math.max(...lin.duties.slice(0, 6).map((d) => tw(d.label || "", 9.4))))
      : 0;
    let i = 0;
    while (i < segs.length) {
      let j = i;
      while (j + 1 < segs.length && segs[j + 1].entityId === segs[i].entityId && Math.abs(segs[j + 1].start - segs[j].end) < 0.05) j += 1;
      const a = segs[i].start, b = segs[j].end;
      const leftGap = a > r0 + 1e-4 ? (isBundleMoment(a) ? 23 : 14) : 4;
      const rightGap = b < r1 - 0.5 ? (isBundleMoment(b) ? 23 : 14) : 6;
      const titleW = Math.ceil(tw(segs[i].label, size));
      const contentW = (b - a >= 1.5 && maxDutyW > titleW) ? Math.max(titleW, Math.ceil(maxDutyW + 24)) : titleW;
      const fullLabelPx = contentW + leftGap + rightGap + 10;
      need(a, b, fullLabelPx, 2400);
      i = j + 1;
    }
    for (const stub of lin.segments.filter((seg) => seg.stub)) {
      const w = Math.min(160, Math.max(76, tw(stub.label, 10.5) + 24)) + 10;
      need(r0, stub.start, w, 2400);
    }
  }
  const dist = distributeFn(needs, [r0, r1], available, d0);
  return { warp: dist?.warp || null, requiredAvailable: available };
}

export function buildTrackWarp(tm, available, distributeFn = distributeNeeds, textWidth) {
  return buildTrackWarpWithExtent(tm, available, distributeFn, textWidth).warp;
}
