/**
 * 机构沿革单体详图 · 膨胀交界缝非线性时间轴：
 * 1. 为每个稳态时间片 I_k = (t_{k-1}, t_k) 预留名称排版宽度与事件交界缝过渡宽度；
 * 2. 允许超长静默尾段（如 1084–1279）适度压缩，使密集演变期（如 1072–1084）舒展不左挤；
 * 3. 输出与宿主 `evolution:warp` 协议完全兼容的单调可逆 { years, fr }。
 */
import { GEO } from "./layout.js";
import { reorganizationBundles } from "./rule_events.js";

/** 将最小像素密度需求分配至各时间切片，归一化为单调 [0, 1] 累积比例。 */
export function distributeNeeds(needs, [r0, r1], available, d0) {
  if (!needs.some((n) => n.density > d0 + 1e-9)) return { warp: null, fits: true };
  const cuts = [...new Set([r0, r1, ...needs.flatMap((n) => [n.a, n.b])])].sort((p, q) => p - q);
  const pieces = cuts.slice(0, -1).map((t, i) => ({ a: t, b: cuts[i + 1], need: 0 }));
  for (const piece of pieces) {
    for (const n of needs) {
      if (n.a <= piece.a && n.b >= piece.b) piece.need = Math.max(piece.need, n.density);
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

// 每个区间的文字只需在首尾之间放下，无需让整个区间始终保持同一像素密度。
// 给所有 X(b) >= X(a) + w 约束一次从左至右的最长路松弛，求可行的最小轴宽。
function fitOverlappingNeeds(needs, range, available, preferred) {
  const years = [...new Set([...range, ...needs.flatMap(n => [n.a, n.b])])].sort((a, b) => a - b);
  const index = new Map(years.map((y, i) => [y, i]));
  const incoming = years.map(() => []);
  for (const n of needs) incoming[index.get(n.b)].push({ i: index.get(n.a), width: n.minimum });
  const px = [0];
  for (let j = 1; j < years.length; j++) {
    let x = px[j - 1] + 1;
    for (const edge of incoming[j]) x = Math.max(x, px[edge.i] + edge.width);
    px.push(x);
  }
  const minimum = px.at(-1);
  const requiredWidth = Math.max(available, minimum);
  // 可行轴之间作凸组合，尽可能保留舒展布局的比例，绝不挤掉真实时间片。
  const ratio = preferred.requiredWidth > minimum
    ? Math.min(1, (requiredWidth - minimum) / (preferred.requiredWidth - minimum)) : 0;
  const fr = years.map((y, j) => ((1 - ratio) * px[j]
    + ratio * preferred.requiredWidth * warpAt(preferred.warp, y)) / requiredWidth);
  return { warp: { years, fr }, fits: minimum <= available, requiredWidth };
}

export function buildTrackWarpWithExtent(tm, available, distributeFn = distributeNeeds, textWidth, channel = "both", measured = []) {
  const [r0, r1] = tm.range;
  if (!(available > 0) || !(r1 > r0)) return { warp: null, requiredAvailable: available };
  const d0 = available / Math.max(1e-6, r1 - r0);
  const needs = [];
  const need = (a, b, px, minimum = px) => {
    const lo = Math.max(r0, a), hi = Math.min(r1, b);
    if (hi - lo < 1e-6) return;
    needs.push({ a: lo, b: hi, density: px / (hi - lo), minimum });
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
  const showStaff = channel === "staff" || channel === "both";
  const showDuty = channel === "duty" || channel === "both";
  // 同日操作共享真实坐标，按同一宿主上的标记数预留两侧空间。
  const operations = new Map();
  for (const ev of tm.ruleEvents || []) {
    if ((!showStaff && ev.rule.channel === "staff") || (!showDuty && ev.rule.channel === "duty")) continue;
    if (!Number.isFinite(ev.moment)) continue;
    breakSet.add(ev.moment);
    if (!operations.has(ev.moment)) operations.set(ev.moment, new Map());
    const counts = operations.get(ev.moment);
    for (const host of new Set(ev.rows.map(row => row.sourceIds?.[0] ?? row.entityId))) {
      counts.set(host, (counts.get(host) || 0) + 1);
    }
  }
  const radiusAt = (t) => operations.has(t) ? 12 + 8 * Math.max(...operations.get(t).values()) : 0;
  const allBreaks = [...breakSet].filter((t) => t >= r0 && t <= r1).sort((a, b) => a - b);
  const sliceCount = Math.max(1, allBreaks.length - 1);
  // 识别跨框改隶时刻（机构在 tk 前后隶属框发生变化），为大跨度 S 形过渡预留充足左右水平呼吸空间
  const switchContainerMoments = new Set();
  const frameStepMoments = new Set();
  for (const lin of tm.lineages.values()) {
    const segs = lin.segments.filter((s) => !s.stub);
    for (let i = 1; i < segs.length; i += 1) {
      const prev = segs[i - 1], curr = segs[i];
      if (Math.abs(prev.end - curr.start) >= 1e-3) continue;
      if (prev.container !== curr.container) {
        if (prev.container != null && curr.container != null) switchContainerMoments.add(curr.start.toFixed(3));
        else frameStepMoments.add(curr.start.toFixed(3));
      }
    }
  }
  const hasSwitchNear = (t) => switchContainerMoments.has(t.toFixed(3));
  const hasFrameStepNear = (t) => frameStepMoments.has(t.toFixed(3));
  const flowMomentSet = new Set();
  for (const tr of tm.transitions) {
    if (!["merge_into", "merge_synth", "split_whole", "split_out", "reorganize"].includes(tr.shape)) continue;
    if (tm.lineages.has(tr.source) && tm.lineages.has(tr.target)) {
      flowMomentSet.add(tr.moment.toFixed(3));
    }
  }
  const hasFlowNear = (t) => flowMomentSet.has(t.toFixed(3));

  const minSlicePx = Math.min(GEO.BEND_W + 18, Math.max(GEO.BEND_W + 4, (available * 0.46) / sliceCount));
  for (let i = 0; i < allBreaks.length - 1; i += 1) {
    const a = allBreaks[i], b = allBreaks[i + 1];
    const span = b - a;
    // 亚年短过渡片（如粗细粒度 1126..1126.1 仅差 1 个月）默认预留紧凑交界缝宽度；
    // 若紧邻跨框改隶或结构分合端口流，则放宽水平过渡区，避免多条并行流带被挤成陡直竖墙。
    const flowA = hasFlowNear(a), flowB = hasFlowNear(b);
    let desired = span < 0.45
      ? Math.min(42, minSlicePx)
      : span < 2.5
        ? Math.min(52, Math.max(42, minSlicePx))
        : minSlicePx;
    if (hasSwitchNear(a) || hasSwitchNear(b)) {
      desired = Math.max(desired, 76);
    } else if (flowA && flowB) {
      desired = Math.max(desired, 58);
    } else if (hasFrameStepNear(a) || hasFrameStepNear(b)) {
      desired = Math.max(desired, 54);
    } else if (flowA || flowB) {
      desired = Math.max(desired, 44);
    }
    const markerSpace = radiusAt(a) + radiusAt(b);
    const minimum = (hasSwitchNear(a) || hasSwitchNear(b))
      ? 32
      : (flowA && flowB)
        ? 44
        : (flowA || flowB)
          ? 30
          : 18;
    need(a, b, Math.max(desired, markerSpace + 6), Math.max(minimum, markerSpace - 20));
  }

  // 识别多对多改置汇流时刻（M>=2 且 N>=2），为中轴「改置」束腰预留略宽的舒展走廊
  const bundleMoments = new Set(reorganizationBundles(tm.transitions).map(group => group[0].moment));
  const isBundleMoment = (t) => bundleMoments.has(t);
  const flowEnds = new Set(), flowStarts = new Set();
  for (const tr of tm.transitions) {
    if (!["merge_into", "merge_synth", "split_whole", "split_out", "reorganize"].includes(tr.shape)) continue;
    flowEnds.add(JSON.stringify([tr.source, tr.moment]));
    flowStarts.add(JSON.stringify([tr.target, tr.moment]));
  }

  // 为每条机构的每段连续同名称区间预留全名宽度（多年稳态段兼顾内部常设职事脉线标签宽度）+ 紧凑交界缝退让
  for (const lin of tm.lineages.values()) {
    const segs = lin.segments.filter((seg) => !seg.stub);
    const size = lin.role === "root" ? 13 : 11.5;
    const maxDutyW = showDuty && lin.role !== "frame" && lin.duties?.length
      ? Math.max(...lin.duties.slice(0, 6).map((d) => tw(d.label || "", 9.4)))
      : 0;
    let i = 0;
    while (i < segs.length) {
      let j = i;
      while (j + 1 < segs.length && segs[j + 1].entityId === segs[i].entityId
        && segs[j + 1].container === segs[i].container && Math.abs(segs[j + 1].start - segs[j].end) < 1e-6) j += 1;
      const a = segs[i].start, b = segs[j].end;
      const leftGap = a > r0 + 1e-6 ? (isBundleMoment(a) ? 32 : hasSwitchNear(a) ? 28 : 16) : 4;
      const rightGap = b < r1 - 1e-6 ? (isBundleMoment(b) ? 32 : hasSwitchNear(b) ? 28 : 16) : 6;
      const titleW = Math.ceil(tw(segs[i].label, size));
      const contentW = (b - a >= 1.5 && maxDutyW > titleW) ? Math.max(titleW, Math.ceil(maxDutyW + 24)) : titleW;
      const fullLabelPx = Math.max(24, contentW) + leftGap + rightGap + 10;
      // 与 shape_builder 的稳态排字区一致：改名徽半宽 12.5，加 3px 留白；
      // 跨框同时改名时，整个徽章移至弯道之后。端口半宽由 port_flow 限为 28px。
      const prev = segs[i - 1], next = segs[j + 1];
      const renameIn = prev && Math.abs(prev.end - a) < 1e-6 && prev.entityId !== segs[i].entityId;
      const renameOut = next && Math.abs(next.start - b) < 1e-6 && next.entityId !== segs[j].entityId;
      const leftInset = renameIn ? (prev.container !== segs[i].container ? 42 + 30 : 15.5)
        : flowStarts.has(JSON.stringify([lin.id, a])) ? 28 : 0;
      const rightInset = renameOut ? (next.container !== segs[j].container ? 42 : 15.5)
        : flowEnds.has(JSON.stringify([lin.id, b])) ? 28 : 0;
      // 改名后的首个稳态段需完整写出新名，其他段落保留可读缩写和侧距。
      const minLabelPx = Math.max(Math.max(24, titleW) + 14,
        leftInset + rightInset + (renameIn ? Math.max(24, titleW) + 6 : 28));
      need(a, b, Math.max(fullLabelPx, minLabelPx), minLabelPx);
      i = j + 1;
    }
    for (const stub of lin.segments.filter((seg) => seg.stub)) {
      const w = Math.min(160, Math.max(76, tw(stub.label, 10.5) + 24)) + 10;
      need(r0, stub.start, w);
    }
  }
  if (showStaff) {
    for (const item of tm.staff || []) {
      for (const span of item.spans) {
        const label = `${item.title}${span.quota ? ` ${span.quota}员` : ""}`;
        // 两端圆帽、官徽、止徽及图末渐隐区均不可用于排字。
        const pad = 46 + (span.end >= r1 - 1e-6 ? 22 : 0)
          + (hasSwitchNear(span.start) ? 28 : 0) + (hasSwitchNear(span.end) ? 28 : 0);
        const labelWidth = Math.ceil(tw(label, 9));
        need(span.start, span.end, labelWidth + pad, labelWidth + 36);
      }
    }
  }
  for (const { start, end, width } of measured) need(start, end, width);
  // 叠卡分流总览存在右侧外部承接套框时，为母机构终局之后的时间段预留约 24–26% 舒展画幅放置汝窑青承接框与流带
  if (tm.focusContext?.hasExternalReceivers && tm.rootLineageId != null) {
    const rootSegs = (tm.lineages.get(tm.rootLineageId)?.segments || []).filter((s) => !s.stub);
    const rootMaxEnd = rootSegs.length ? Math.max(...rootSegs.map((s) => s.end)) : r1;
    if (r1 - rootMaxEnd > 2) {
      const targetPx = Math.min(270, Math.max(195, available * 0.25));
      need(rootMaxEnd, r1, targetPx, Math.min(targetPx, 175));
    }
  }
  let dist = distributeFn(needs, [r0, r1], available, d0);
  if (dist?.fits === false && dist.warp && dist.requiredWidth > available) {
    dist = fitOverlappingNeeds(needs, [r0, r1], available, dist);
  }
  // 即便展开高密度演替簇（如勾院链）触发压缩，仍保底右侧外部承接区宽度 >= 185px，确保右侧承接框不突然消失
  if (tm.focusContext?.hasExternalReceivers && tm.rootLineageId != null && dist?.warp?.years?.length >= 2) {
    const rootSegs = (tm.lineages.get(tm.rootLineageId)?.segments || []).filter((s) => !s.stub);
    const rootMaxEnd = rootSegs.length ? Math.max(...rootSegs.map((s) => s.end)) : r1;
    if (r1 - rootMaxEnd > 2) {
      const curRootFrac = warpAt(dist.warp, rootMaxEnd);
      const rightSpanPx = (1 - curRootFrac) * available;
      const minRightPx = Math.min(195, available * 0.21);
      if (rightSpanPx < minRightPx && minRightPx < available * 0.42 && curRootFrac > 1e-4) {
        const targetRightFrac = minRightPx / available;
        const leftScale = (1 - targetRightFrac) / curRootFrac;
        const rightScale = targetRightFrac / Math.max(1e-6, 1 - curRootFrac);
        const pts = dist.warp.years.map((t, i) => [t, dist.warp.fr[i]]);
        if (!pts.some(([t]) => Math.abs(t - rootMaxEnd) < 1e-5)) {
          pts.push([rootMaxEnd, curRootFrac]);
          pts.sort((a, b) => a[0] - b[0]);
        }
        const years = [];
        const fr = [];
        for (const [t, u] of pts) {
          years.push(t);
          fr.push(t <= rootMaxEnd + 1e-6 ? u * leftScale : (1 - targetRightFrac) + (u - curRootFrac) * rightScale);
        }
        dist = { ...dist, warp: { years, fr } };
      }
    }
  }
  const requiredAvailable = dist?.fits === false ? Math.max(available, Math.ceil(dist.requiredWidth || 0)) : available;
  return { warp: dist?.warp || null, requiredAvailable };
}

// 分合、改名和套框收放会占去文字空间，需按首轮实际的水平段求宽。
// 每个连续身份只要求一个可读位置。对齐同一对断点的多条带按最宽者共享空间。
export function measureTrackLabelNeeds(geo, x, textWidth) {
  const needs = [];
  for (const run of geo.runGeoms) {
    const best = new Map();
    for (const label of run.labels) {
      if (label.seg.stub) continue;
      const current = best.get(label.entityId);
      if (!current || label.avail > current.avail) best.set(label.entityId, label);
    }
    for (const label of best.values()) {
      const size = run.band.lineage.role === "root" ? 13 : 11.5;
      const title = Math.max(24, Math.ceil(textWidth(label.text, size)));
      if (label.avail >= title) continue;
      const first = run.pieces.find(p => p.seg === label.seg && p.x1 > label.x0 + 1e-6);
      const last = run.pieces.findLast(p => p.seg.entityId === label.entityId && p.x0 < label.x1 - 1e-6);
      if (!first || !last || first.t0 >= last.t1) continue;
      const left = Math.max(0, label.x0 - x(first.t0)), right = Math.max(0, x(last.t1) - label.x1);
      // 水平段变宽时交界缝也可能随之增长，其增长率受 port_flow 限制。
      const missing = title - label.avail;
      const clearance = (inset, joint) => {
        if (inset <= 0 || (joint?.rename && !joint.topChange && !joint.half)) return inset;
        return Math.max(inset, Math.min(42, inset + missing * 0.5 + 3));
      };
      // 外框避让流带须留出两端各 6px 和文字内边距；其余标题在长水平段扣 10px。
      const pad = run.band.lineage.role === "frame" ? 18 : title + 10 >= 72 ? 10 : 6;
      const width = title + pad + clearance(left, run.joints[run.pieces.indexOf(first) - 1])
        + clearance(right, run.joints[run.pieces.indexOf(last)]);
      needs.push({ start: first.t0, end: last.t1, width });
    }
  }
  return needs;
}

export function buildTrackWarp(tm, available, distributeFn = distributeNeeds, textWidth) {
  return buildTrackWarpWithExtent(tm, available, distributeFn, textWidth).warp;
}
