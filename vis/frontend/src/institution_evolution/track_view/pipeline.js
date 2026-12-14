/**
 * 机构沿革单体详图管线：数据 → 谱系轨道 → 时间轴 → 统一布局 → 图元场景 → 几何自检。
 * 页面渲染与离线导出共用此入口，保证两边看到的是同一份几何。
 */
import { buildTrackModel } from "./track_model.js";
export { buildInCanvasFocusRaw } from "./focus_context.js";
import { monthAnchor, projectTrackMonths } from "./month_projection.js";
import { compileEvolutionInput } from "./rule_events.js";
import { traceOperations } from "./operation_coverage.js";
import { GEO } from "./layout.js";
import { layoutTrackModelV2 } from "./shape_builder.js";
import { sCurveYAt } from "./port_flow.js";
import { buildTrackWarpWithExtent, distributeNeeds, measureTrackLabelNeeds, warpAt, warpInvert } from "./time_axis.js";
import { buildLegend, buildScene } from "./scene.js";

export function prepareTrackView(raw, {
  width, plotLeft = 36, right = 24, plotRightOverride = null, channel = "duty", undatedList = [],
  textWidth = (s, size = 12) => String(s ?? "").length * size,
  range = null, footerGap = 24, HISTORY_H = 0, TOP_TRIM = 0, EMBED_AXIS = null, viewportHeight = 0,
  selectedIds = new Set(), expandedDrawerIds = new Set(), drawerSubSeedIds = new Set(),
  expandedClusterKey = null, clusterOverview = null,
  focusMode = "auto", showSubordinates = true, subordinateMode = "auto",
  useWarp = true, distributeFn = distributeNeeds, xray = false,
  fitWidth = true, includeSubtreeAuthority = false,
  focusContextThreshold = undefined, expandAll = false, showFooterNotes = true,
}) {
  raw = compileEvolutionInput(raw);
  const baseRange = range || raw?.meta?.range || [960, 1280];
  const modelOpts = {
    undatedList,
    includeSubtreeAuthority,
    selectedIds,
    expandedDrawerIds,
    drawerSubSeedIds,
    expandedClusterKey,
    focusMode,
    showSubordinates,
    subordinateMode,
    clusterOverview,
    expandAll,
    ...(focusContextThreshold !== undefined ? { focusContextThreshold } : {}),
  };
  let tm = buildTrackModel(raw, { range: baseRange, ...modelOpts });
  // 改名前身短桩需要左侧留位；若大型枢纽总览含外部改隶承接框且右侧时间余量不足，自然延展至元丰/改隶后承接段。
  const stubMoments = [...tm.lineages.values()].flatMap((lin) => lin.segments.filter((s) => s.stub).map((s) => s.start));
  const minStub = stubMoments.length ? Math.min(...stubMoments) : null;
  let adjR0 = tm.range[0];
  let adjR1 = tm.range[1];
  if (minStub != null && minStub - adjR0 < 0.5) adjR0 = Math.floor(minStub) - 1;
  if (tm.focusContext?.hasExternalReceivers && tm.rootLineageId != null) {
    const rootSegs = (tm.lineages.get(tm.rootLineageId)?.segments || []).filter((s) => !s.stub);
    const rootMaxEnd = rootSegs.length ? Math.max(...rootSegs.map((s) => s.end)) : adjR1;
    if (rootMaxEnd < 1265 && adjR1 - rootMaxEnd < 36) {
      adjR1 = Math.min(1279, Math.max(adjR1, Math.ceil(rootMaxEnd + 65)));
    }
  }
  if (adjR0 !== tm.range[0] || adjR1 !== tm.range[1]) {
    tm = buildTrackModel(raw, { range: [adjR0, adjR1], ...modelOpts });
  }
  tm = projectTrackMonths(tm, raw);
  const [r0, r1] = tm.range;
  const initialRight = plotRightOverride ?? (width - right);
  const initialAvailable = Math.max(1, initialRight - plotLeft);
  const calculate = measured => {
    const { warp, requiredAvailable = initialAvailable } = useWarp
      ? buildTrackWarpWithExtent(tm, initialAvailable, distributeFn, textWidth, channel, measured) : { warp: null };
    // warp 为归一化坐标；单屏展示压缩各片的横向空间，离线导出可选择按文字扩宽。
    const extra = fitWidth ? 0 : Math.max(0, requiredAvailable - initialAvailable);
    const plotRight = initialRight + extra;
    const available = initialAvailable + extra;
    const x = warp
      ? (m) => plotLeft + warpAt(warp, m) * available
      : (m) => plotLeft + ((m - r0) / Math.max(1e-6, r1 - r0)) * available;
    const invert = warp
      ? (px) => Math.max(r0, Math.min(r1, warpInvert(warp, (px - plotLeft) / available)))
      : (px) => Math.max(r0, Math.min(r1, r0 + ((px - plotLeft) / Math.max(1e-6, available)) * (r1 - r0)));
    const geo = layoutTrackModelV2(tm, { x, plotLeft, plotRight, channel, textWidth, xray, showFooterNotes });
    return { warp, plotRight, available, effectiveWidth: width + extra, x, invert, geo };
  };
  let pass = calculate();
  if (useWarp) {
    const needs = measureTrackLabelNeeds(pass.geo, pass.x, textWidth);
    if (needs.length) pass = calculate(needs);
  }
  const { warp, plotRight, available, effectiveWidth, x, invert, geo } = pass;
  if (fitWidth) {
    // 极窄片保留色带与命中区，省略放不下的标题。无效几何仍交给审计报告。
    for (const run of geo.runGeoms) {
      run.labels = run.labels.filter(lab => !(lab.avail > 0 && lab.avail < 24));
    }
  }
  const scene = buildScene(tm, geo, { plotLeft, plotRight, width: effectiveWidth, x, textWidth, selectedIds, showFooterNotes });
  const {coverage, bottom: annotatedBottom} = traceOperations(tm, geo, scene, {channel, plotLeft, plotRight, textWidth, materialized:raw.materialized, showFooterNotes});
  const legendY = annotatedBottom + 6;
  scene.layers.legend.push(...buildLegend(scene.used, { plotLeft, plotRight, y: legendY, textWidth }));
  const bottom = Math.max(legendY + GEO.LEGEND_H, GEO.RULER_TOP + 160);
  const axisY = Math.max(bottom + footerGap, EMBED_AXIS && viewportHeight > 0 ? viewportHeight + TOP_TRIM - HISTORY_H : 0);
  const height = axisY + HISTORY_H + (EMBED_AXIS ? 0 : 6);
  const issues = auditTrackGeometry(tm, geo, { plotLeft, plotRight, x });
  for (const entry of coverage) if (entry.status === "missing") issues.push({type:"operation_missing", key:entry.key});
  return { tm, geo, scene, warp, x: t => x(monthAnchor(t)), invert, range: tm.range, plotLeft, plotRight, available, width: effectiveWidth, axisY, height, issues, layoutMode: geo.layoutMode, coverage };
}

/**
 * 几何不变量自检（与具体机构无关）：
 * 1. 嵌套子带在每个时间切片上完全位于上级的内容区内；
 * 2. 同一时刻的兄弟带（含外部关联槽）纵向互不重叠；
 * 3. 色带不越出绘图区；
 * 4. 流带两端精确落在色带边上；
 * 5. 名称至少能写下两个字。
 */
export function auditTrackGeometry(tm, geo, { plotLeft, plotRight, x = null }) {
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
        const sameLevel = (a.seg.container ?? null) === (b.seg.container ?? null);
        if (!sameLevel) continue;
        if (a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) issues.push({ type: "sibling_overlap", a: a.lin.id, b: b.lin.id, t: +t.toFixed(3) });
      }
    }
  }
  for (const rg of geo.runGeoms) {
    if (rg.x0 < plotLeft - 40 || rg.x1 > plotRight + 2) issues.push({ type: "out_of_plot", lineage: rg.band.lineage.id });
    for (const lab of rg.labels) if (!(lab.avail >= 24)) issues.push({ type: "label_too_narrow", lineage: rg.band.lineage.id, label: lab.text });
  }
  for (const rb of geo.ribbons) {
    if (!(Number.isFinite(rb.xs) && Number.isFinite(rb.xe))) issues.push({ type: "ribbon_nan", tr: rb.tr.key });
    if ((rb.kind === "merge_into" || rb.kind === "split_out" || rb.kind === "port_flow") && rb.tBot != null && rb.tBot - rb.tTop < -0.5) {
      issues.push({ type: "ribbon_inverted", tr: rb.tr.key });
    }
  }

  // ── Port-Flow 五大新增不变量（端口总高守恒、端口齐平 <=0.5px、非负厚度、同缝保序不打叉、拐点严格对齐 x(t_k)）
  if (geo.portAudit?.seams) {
    for (const seam of geo.portAudit.seams) {
      const { tk, xm, wa, wb, leftAudit, rightAudit, flows } = seam;
      // (5) 拐点对齐：交界缝中点必须严格对齐事件轴坐标 x(t_k)
      const refXm = x ? x(tk) : xm;
      if (Math.abs((wa + wb) / 2 - refXm) > 0.5) {
        issues.push({ type: "port_inflection_misaligned", t: +tk.toFixed(3), mid: (wa + wb) / 2, expected: refXm });
      }
      // (1) 端口总高守恒 & (2) 端口齐平无间隙/无越界
      for (const side of [...leftAudit, ...rightAudit]) {
        const sumH = side.ports.reduce((acc, p) => acc + Math.max(0, p.bot - p.top), 0);
        if (Math.abs(sumH - side.totalH) > 0.5) {
          issues.push({ type: "port_conservation_violated", lineage: side.lineageId, t: +tk.toFixed(3), sumH, totalH: side.totalH });
        }
        if (side.ports.length) {
          if (Math.abs(side.ports[0].top - side.y0) > 0.5 || Math.abs(side.ports.at(-1).bot - side.y1) > 0.5) {
            issues.push({ type: "port_not_flush", lineage: side.lineageId, t: +tk.toFixed(3) });
          }
          for (let i = 0; i < side.ports.length - 1; i += 1) {
            if (Math.abs(side.ports[i].bot - side.ports[i + 1].top) > 0.5) {
              issues.push({ type: "port_internal_gap", lineage: side.lineageId, t: +tk.toFixed(3) });
            }
          }
        }
      }
      // (3) 流带在 Δ_k 全程厚度非负 & 端点对齐 [wa, wb]
      for (const f of flows) {
        if (Math.abs(f.xs - wa) > 0.5 || Math.abs(f.xe - wb) > 0.5) {
          issues.push({ type: "port_flow_domain_mismatch", tr: f.tr?.key, t: +tk.toFixed(3) });
        }
        for (const u of [0, 0.25, 0.5, 0.75, 1]) {
          const xq = f.xs + (f.xe - f.xs) * u;
          const yt = sCurveYAt(f.xs, f.sTop, f.xe, f.tTop, xq);
          const yb = sCurveYAt(f.xs, f.sBot, f.xe, f.tBot, xq);
          if (yb - yt < -0.25) {
            issues.push({ type: "port_negative_thickness", tr: f.tr?.key, t: +tk.toFixed(3) });
            break;
          }
        }
      }
      // (4) 同源或同目标的多条流带在 Δ_k 内严格保序不打叉
      for (let i = 0; i < flows.length; i += 1) {
        for (let j = i + 1; j < flows.length; j += 1) {
          const a = flows[i], b = flows[j];
          if (a.tr?.source !== b.tr?.source && a.tr?.target !== b.tr?.target) continue;
          const ds = ((a.sTop + a.sBot) / 2) - ((b.sTop + b.sBot) / 2);
          const dt = ((a.tTop + a.tBot) / 2) - ((b.tTop + b.tBot) / 2);
          if (ds * dt < -1.0) {
            issues.push({ type: "port_order_crossed", a: a.tr?.key, b: b.tr?.key, t: +tk.toFixed(3) });
          }
        }
      }
    }
  }
  return issues;
}
