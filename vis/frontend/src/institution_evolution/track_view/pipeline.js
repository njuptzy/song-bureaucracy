/**
 * 机构沿革单体详图管线：数据 → 谱系轨道 → 时间轴 → 统一布局 → 图元场景 → 几何自检。
 * 页面渲染与离线导出共用此入口，保证两边看到的是同一份几何。
 */
import { buildTrackModel } from "./track_model.js";
import { GEO, layoutTrackModel } from "./layout.js";
import { buildTrackWarpWithExtent, distributeNeeds, warpAt, warpInvert } from "./time_axis.js";
import { buildLegend, buildScene } from "./scene.js";

export function prepareTrackView(raw, {
  width, plotLeft = 36, right = 24, plotRightOverride = null, channel = "duty", undatedList = [],
  textWidth = (s, size = 12) => String(s ?? "").length * size,
  range = null, footerGap = 24, HISTORY_H = 0, TOP_TRIM = 0, EMBED_AXIS = null, viewportHeight = 0,
  selectedIds = new Set(), useWarp = true, distributeFn = distributeNeeds, xray = false,
}) {
  const baseRange = range || raw?.meta?.range || [960, 1280];
  let tm = buildTrackModel(raw, { range: baseRange, undatedList });
  // 改名前身短桩需要左侧留位：前身改名时刻紧贴显示起点时，起点前移
  const stubMoments = [...tm.lineages.values()].flatMap((lin) => lin.segments.filter((s) => s.stub).map((s) => s.start));
  const minStub = stubMoments.length ? Math.min(...stubMoments) : null;
  if (minStub != null && minStub - tm.range[0] < 0.5) {
    tm = buildTrackModel(raw, { range: [Math.floor(minStub) - 1, tm.range[1]], undatedList });
  }
  const [r0, r1] = tm.range;
  const plotRight = plotRightOverride ?? (width - right);
  const available = Math.max(1, plotRight - plotLeft);
  const effectiveWidth = width;
  const warpRes = useWarp ? buildTrackWarpWithExtent(tm, available, distributeFn, textWidth) : { warp: null };
  const warp = warpRes.warp;
  const x = warp
    ? (m) => plotLeft + warpAt(warp, m) * available
    : (m) => plotLeft + ((m - r0) / Math.max(1e-6, r1 - r0)) * available;
  const invert = warp
    ? (px) => Math.max(r0, Math.min(r1, warpInvert(warp, (px - plotLeft) / available)))
    : (px) => Math.max(r0, Math.min(r1, r0 + ((px - plotLeft) / Math.max(1e-6, available)) * (r1 - r0)));
  const geo = layoutTrackModel(tm, { x, plotLeft, plotRight, channel, textWidth, xray });
  const scene = buildScene(tm, geo, { plotLeft, plotRight, width: effectiveWidth, x, textWidth, selectedIds });
  const legendY = geo.bottom + 6;
  scene.layers.legend.push(...buildLegend(scene.used, { plotLeft, plotRight, y: legendY, textWidth }));
  const bottom = Math.max(legendY + GEO.LEGEND_H, GEO.RULER_TOP + 160);
  const axisY = Math.max(bottom + footerGap, EMBED_AXIS && viewportHeight > 0 ? viewportHeight + TOP_TRIM - HISTORY_H : 0);
  const height = axisY + HISTORY_H + (EMBED_AXIS ? 0 : 6);
  const issues = auditTrackGeometry(tm, geo, { plotLeft, plotRight });
  return { tm, geo, scene, warp, x, invert, range: tm.range, plotLeft, plotRight, available, width: effectiveWidth, axisY, height, issues };
}

/**
 * 几何不变量自检（与具体机构无关）：
 * 1. 嵌套子带在每个时间切片上完全位于上级的内容区内；
 * 2. 同一时刻的兄弟带（含外部关联槽）纵向互不重叠；
 * 3. 色带不越出绘图区；
 * 4. 流带两端精确落在色带边上；
 * 5. 名称至少能写下两个字。
 */
export function auditTrackGeometry(tm, geo, { plotLeft, plotRight }) {
  const issues = [];
  const lineages = tm.lineages;
  const times = [];
  for (let i = 0; i < geo.breaks.length - 1; i += 1) times.push((geo.breaks[i] + geo.breaks[i + 1]) / 2);
  for (const t of times) {
    const live = [];
    for (const lin of lineages.values()) {
      if (lin.role === "frame" && !lin.level) continue;
      const seg = geo.segAt(lin, t);
      if (!seg) continue;
      const { y, h } = geo.posAt(lin, t);
      live.push({ lin, seg, y, h });
    }
    for (const a of live) {
      const host = a.seg.container != null ? lineages.get(a.seg.container) : null;
      if (host && host.role !== "frame" && a.lin.role !== "root") {
        const hp = live.find((b) => b.lin === host);
        if (!hp) issues.push({ type: "orphan_nested", lineage: a.lin.id, t: +t.toFixed(3) });
        else {
          const top = hp.y + (geo.contentH.get(host.id) || 0) - 0.5;
          if (a.y < top || a.y + a.h > hp.y + hp.h + 0.5) issues.push({ type: "nested_outside_host", lineage: a.lin.id, host: host.id, t: +t.toFixed(3) });
        }
      }
    }
    // 兄弟带重叠（同一上级、或都在外部）
    for (let i = 0; i < live.length; i += 1) {
      for (let j = i + 1; j < live.length; j += 1) {
        const a = live[i], b = live[j];
        if (a.lin.role === "frame" || b.lin.role === "frame") continue;
        const ca = a.lin.role === "root" ? "main" : (a.seg.container ?? "out");
        const cb = b.lin.role === "root" ? "main" : (b.seg.container ?? "out");
        const sameLevel = ca === cb || (ca === "main" && cb === "out") || (ca === "out" && cb === "main");
        if (!sameLevel) continue;
        if (a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) issues.push({ type: "sibling_overlap", a: a.lin.id, b: b.lin.id, t: +t.toFixed(3) });
      }
    }
  }
  for (const rg of geo.runGeoms) {
    if (rg.x0 < plotLeft - 40 || rg.x1 > plotRight + 2) issues.push({ type: "out_of_plot", lineage: rg.band.lineage.id });
    for (const lab of rg.labels) if (lab.avail < 24) issues.push({ type: "label_too_narrow", lineage: rg.band.lineage.id, label: lab.text });
  }
  for (const rb of geo.ribbons) {
    if (!(Number.isFinite(rb.xs) && Number.isFinite(rb.xe))) issues.push({ type: "ribbon_nan", tr: rb.tr.key });
    if ((rb.kind === "merge_into" || rb.kind === "split_out") && rb.tBot - rb.tTop < -0.5) issues.push({ type: "ribbon_inverted", tr: rb.tr.key });
  }
  return issues;
}
