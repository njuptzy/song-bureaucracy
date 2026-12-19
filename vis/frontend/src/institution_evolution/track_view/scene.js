/**
 * 机构沿革单体详图 · 第 ④ 层：纯图元场景构建器。
 *
 * 严格对齐三层正交建模与 2026.11.24 规范：
 * - 色带外轮廓仅承载「存续 + 方案 B 框套框嵌套」；
 * - 改名采用顶边骑缝「改名」圆角微徽 + 轻柔暖灰细虚线界缝（不挖洞、不撞朱砂红、不压断职事脉）；
 * - 原地暂罢复设采用 | 原轨留空 ||，暂并他司复分走实流汇入与对称敞口实流析回（不画虚线复置桥）；
 * - 跨机构并分采用半透明渐变 Flow 流带 + 落点微标（不篡改目标高度）；
 * - 底部事件注记采用 8 类官方矢量微标 + 垂直对齐引导虚线；
 * - 时间标尺严禁裸标 960 / 1279，统一采用区间刻度。
 */
import { drawRuleMark } from "./rule_marks.js";
import { drawConcurrentFrames } from "./concurrent_frames.js";
import { isOfficeDutyCode } from "../evolution_rules.js";
import { GEO } from "./layout.js";
import { sCurve as sCurveD, sCurveYAt } from "./port_flow.js";
import { gatherUnitKeyOf, ribbonUnits, verticalGeometry } from "./flow_geometry.js";
import {
  buildDutyVeinFact,
  buildHierarchyRampFact,
  buildRenameSeamFact,
  buildRibbonFact,
  buildStaffCapsuleFact,
  buildUndatedStaffFact,
} from "./fact_provenance.js";

/**
 * 统一宋韵语义配色表（IEEE VIS Area-Chroma Law ＋ 蓝黄拮抗 CVD-Safe：淡石青外框 × 低饱和宣纸前景 × 四轴正交功能色）：
 * 0. 面积-色度法则（Maureen Stone / IEEE VIS）：大面积展开容器地板强制极低色度（C* ≤ 4），严禁大面积铺高饱和暖黄；
 * 1. 冷色背景系（汝窑淡石青，V_frame，CIELAB 负 b*）：纯外部上级统属框，由顶层向内逐级变浅（L0→L3）；
 * 2. 暖色前景系（素雅宣纸，V_actor）：按面积与焦点层级精确分级：
 *    - 展开态大容器地板（rootContainer）：#f1eee8（极轻素纸灰米，C*=3.3，67 司展开彻底通透不闷）
 *    - 紧凑聚焦主角带（band）           ：#ebe0cd（温润淡麦宣，C*=10.7，配 1.35px 焦茶边一眼锁定）
 *    - 参演伙伴（peer）                 ：#f8f5ef（轻盈浅宣白，C*=3.2，不随石青框漂移）
 *    - 展开的二级下属抽屉（nestedContainer）：#e7e2d9（柔雅微凹浅灰米，稳托纯白子条）
 *    - 内层叶子辖属（nested）           ：#ffffff（纯净素白）
 * 3. 四类正交功能色（小面积高清晰点缀）：青黛职事、雅梅紫编制、焦茶始置/选中、宋朱砂罢废/警示。
 */
import { PAL, STOP_CAP, EXISTENCE_ALPHA, BOUNDED_STYLE } from "./palette.js";
import { drawRenameSeam, drawStopCap, drawBoundedWindow, GLYPH_LEGEND_REGISTRY } from "./glyphs.js";
export { PAL, STOP_CAP, EXISTENCE_ALPHA, BOUNDED_STYLE, GLYPH_LEGEND_REGISTRY };

const FONT = "FZQingKeBenYueSongS, Songti SC, serif";
const YEAR_FONT = "\"Times New Roman\", \"Songti SC\", serif";

const el = (tag, attrs = {}, extra = {}) => ({ tag, attrs, ...extra });
const g = (attrs, children, meta = null) => ({ tag: "g", attrs, children, meta });

function clip(text, size, maxW, tw) {
  if (!text) return "";
  if (tw(text, size) <= maxW) return text;
  let s = String(text);
  while (s.length > 1 && tw(`${s}…`, size) > maxW) s = s.slice(0, -1);
  return s.length > 1 ? `${s}…` : "";
}

/** 生成单调无重复的水平 userSpaceOnUse 线性渐变（专供同色透明度/宣纸过渡，绝不跨色相混脏）。 */
function makeHorizGradientDef(id, x0, x1, stops) {
  const safeX0 = Number.isFinite(x0) ? x0 : 0;
  const safeX1 = Number.isFinite(x1) && x1 > safeX0 + 0.5 ? x1 : safeX0 + 1;
  const sorted = [...stops]
    .filter((s) => Number.isFinite(s.offset))
    .map((s) => ({ ...s, offset: Math.max(0, Math.min(1, s.offset)) }))
    .sort((a, b) => a.offset - b.offset);
  const stopMarkup = sorted
    .map((s) => {
      const opAttr = s.opacity != null ? ` stop-opacity="${Number(s.opacity).toFixed(3)}"` : "";
      return `<stop offset="${(s.offset * 100).toFixed(2)}%" stop-color="${s.color}"${opAttr}/>`;
    })
    .join("");
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${safeX0.toFixed(2)}" y1="0" x2="${safeX1.toFixed(2)}" y2="0">${stopMarkup}</linearGradient>`;
}

import { renderVeinsAndCapsules } from "./scene_channels.js";
import { renderRibbons } from "./scene_ribbons.js";
import { renderContextScene } from "./scene_context.js";
import { renderOverlays, sceneToSvgString, defsMarkup, buildLegend } from "./scene_overlays.js";
export { sceneToSvgString, defsMarkup, buildLegend };

export function buildScene(tm, geo, { plotLeft, plotRight, width, x, textWidth, selectedIds = new Set(), showFooterNotes = true }) {
  const tw = textWidth;
  const layers = { grid: [], bands: [], ribbons: [], labels: [], callouts: [], cards: [], ruler: [], legend: [] };
  const used = new Set();
  const extraDefs = [];
  let stateGradSeq = 0;
  const lineages = tm.lineages;

  // 外部上级容器按距顶层深度（0 = 最顶层如三司/尚书省，1 = 次层，2 = 第三层...）统一青绿递进
  const frameFillOf = (lin) => {
    const d = lin?.frameDepth ?? 0;
    return d <= 0 ? PAL.frameL0 : d === 1 ? PAL.frameL1 : d === 2 ? PAL.frameL2 : PAL.frameL3;
  };
  // 识别当前承载子机构或抽屉细带的二级容器（如三司内的户部/盐铁部/度支部），赋予柔和浅宣纸 #f2ebe0
  const containerHostIds = new Set();
  for (const rg of geo.runGeoms) {
    for (const p of rg.pieces) {
      if (!p.stub && p.seg?.container != null) containerHostIds.add(p.seg.container);
    }
  }
  for (const [hid, hSpec] of tm.focusContext?.contextByHost || []) {
    if (hSpec?.items?.length) containerHostIds.add(hid);
  }
  const isChangeGroupBand = (lin) => Boolean(
    lin?.role !== "root"
    && lin?.role !== "frame"
    && !containerHostIds.has(lin?.id)
    && tm.focusContext?.changeGroupKeyByLin?.has(lin?.id),
  );
  const rootFillOf = (lin) => (containerHostIds.has(lin?.id) ? PAL.rootContainer : PAL.band);
  const nestedFillOf = (lin) => (
    containerHostIds.has(lin?.id)
      ? PAL.nestedContainer
      : isChangeGroupBand(lin)
        ? PAL.changeGroup
        : PAL.nested
  );
  const peerBaseFillOf = (lin) => (lin?.role === "root" ? rootFillOf(lin) : PAL.peer);
  const pieceFillOf = (lin, isNested) => (
    lin?.role === "frame"
      ? frameFillOf(lin)
      : lin?.role === "root"
        ? rootFillOf(lin)
        : isNested
          ? nestedFillOf(lin)
          : PAL.peer
  );

  // 统一角色填色（严格遵守面积-色度法则）：
  // - 外部上级框（frame）：汝窑淡石青递进（#d2dfe8 → #e3ecf2 → #eef4f8 → #f5f8fb）；
  // - 展开态大容器（root 且承托子司）：极轻素纸灰米 #f1eee8（大面积绝不刺眼）；
  // - 紧凑焦点主角（root 单带）：温润淡麦宣 #ebe0cd + 1.35px 深焦茶边；
  // - 前景参演伙伴（peer）：轻盈浅宣白 #f8f5ef；二级展开抽屉：#e7e2d9；叶子辖属：#ffffff。
  const runFillOf = (lin, rg) => {
    if (lin.role === "frame") return frameFillOf(lin);
    if (lin.role === "root" && !rg.pieces.some(p => p.sharedFrame?.child === lin.id)) return rootFillOf(lin);
    const realPieces = rg.pieces.filter((p) => !p.stub);
    const outerCol = peerBaseFillOf(lin);
    if (!realPieces.length) return outerCol;
    const nestedCol = nestedFillOf(lin);
    const anyNested = realPieces.some((p) => p.isNested);
    const anyOuter = realPieces.some((p) => !p.isNested);
    if (!anyNested) return outerCol;
    if (!anyOuter) return nestedCol;
    stateGradSeq += 1;
    const gid = `tv-state-fill-${stateGradSeq}`;
    const spanW = Math.max(1, rg.x1 - rg.x0);
    const pct = (px) => `${Math.max(0, Math.min(100, ((px - rg.x0) / spanW) * 100)).toFixed(2)}%`;
    const colorOf = (nested) => (nested ? nestedCol : outerCol);
    const stops = [`<stop offset="0%" stop-color="${colorOf(rg.pieces[0].isNested)}"/>`];
    for (const j of rg.joints) {
      if (Boolean(j.a.isNested) !== Boolean(j.b.isNested)) {
        if (j.topChange || j.botChange) {
          stops.push(`<stop offset="${pct(j.wa)}" stop-color="${colorOf(j.a.isNested)}"/>`);
          stops.push(`<stop offset="${pct(j.wb)}" stop-color="${colorOf(j.b.isNested)}"/>`);
        } else {
          const cutX = j.xm;
          stops.push(`<stop offset="${pct(cutX - 0.15)}" stop-color="${colorOf(j.a.isNested)}"/>`);
          stops.push(`<stop offset="${pct(cutX + 0.15)}" stop-color="${colorOf(j.b.isNested)}"/>`);
        }
      }
    }
    stops.push(`<stop offset="100%" stop-color="${colorOf(rg.pieces.at(-1).isNested)}"/>`);
    extraDefs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${rg.x0}" y1="0" x2="${rg.x1}" y2="0">${stops.join("")}</linearGradient>`);
    return `url(#${gid})`;
  };
  const strokeOf = (lin, rg = null) => {
    if (lin.role === "frame") return PAL.frameStroke;
    if (lin.role === "root") return PAL.bandStroke;
    if (containerHostIds.has(lin.id)) return PAL.nestedContainerStroke;
    if (isChangeGroupBand(lin)) return PAL.changeGroupStroke;
    const allNested = rg && rg.pieces.some((p) => !p.stub) && rg.pieces.filter((p) => !p.stub).every((p) => p.isNested);
    return allNested ? PAL.nestedStroke : PAL.peerStroke;
  };

  // 查询某谱系在指定时刻的色带实际底色，确保所有 Port-Flow 流带与两端色带 100% 无缝同色（根除“米褐流带撞纯白方块”）
  const bandFillAtMoment = (linId, moment, side) => {
    const lin = lineages.get(linId);
    if (!lin) return PAL.band;
    if (lin.role === "frame") return frameFillOf(lin);
    if (lin.role === "root") return rootFillOf(lin);
    for (const rg of geo.runGeoms) {
      if (rg.band.lineage.id !== linId) continue;
      const p = rg.pieces.find((pc) => !pc.stub && (
        side === "before"
          ? pc.t0 < moment - 1e-6 && pc.t1 >= moment - 1e-4
          : pc.t0 <= moment + 1e-4 && pc.t1 > moment + 1e-6
      ));
      if (p) return pieceFillOf(lin, Boolean(p.isNested));
    }
    const anyPiece = geo.runGeoms.find((rg) => rg.band.lineage.id === linId)?.pieces.find((pc) => !pc.stub);
    return pieceFillOf(lin, Boolean(anyPiece?.isNested));
  };
  const ribbonBodyFillOf = (rb) => {
    const m = rb.tr?.moment;
    const cA = (m != null && rb.tr?.source != null) ? bandFillAtMoment(rb.tr.source, m, "before") : PAL.band;
    const cB = (m != null && rb.tr?.target != null) ? bandFillAtMoment(rb.tr.target, m, "after") : cA;
    // 流带底色与起止色带 100% 无缝同色过渡（避免中腹人为加暗在平直/窄缝处形成突兀竖向色块）
    if (cA === cB) return cA;
    stateGradSeq += 1;
    const gid = `tv-rb-fill-${stateGradSeq}`;
    const x1 = Number.isFinite(rb.xs) ? rb.xs : 0;
    const x2 = Number.isFinite(rb.xe) && rb.xe > x1 + 1 ? rb.xe : x1 + 24;
    extraDefs.push(
      `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="0" x2="${x2}" y2="0">`
      + `<stop offset="0%" stop-color="${cA}"/>`
      + `<stop offset="14%" stop-color="${cA}"/>`
      + `<stop offset="86%" stop-color="${cB}"/>`
      + `<stop offset="100%" stop-color="${cB}"/>`
      + `</linearGradient>`,
    );
    return `url(#${gid})`;
  };

  // 方案 A · 内分界线水墨渐隐描边（userSpaceOnUse 梯度，避免水平线段零高坍塌）：
  // 外轮廓边保持 100% 实线贯通主框；进入/离开主框内部的共享分界边在汇口末段柔和渐隐，彻底消灭双描边硬断黑刺。
  const edgeFadeGradCache = new Map();
  const ribbonEdgeStrokeOf = (xs, xe, fadeL, fadeR) => {
    if (!fadeL && !fadeR) return PAL.ribbonStroke;
    const x1 = Number.isFinite(xs) ? xs : 0;
    const x2 = Number.isFinite(xe) && xe > x1 + 0.5 ? xe : x1 + 24;
    const mode = `${fadeL ? "L" : ""}${fadeR ? "R" : ""}`;
    const cacheKey = `${x1.toFixed(2)}|${x2.toFixed(2)}|${mode}`;
    if (edgeFadeGradCache.has(cacheKey)) return edgeFadeGradCache.get(cacheKey);
    stateGradSeq += 1;
    const gid = `tv-rb-edge-${stateGradSeq}`;
    const c = PAL.ribbonStroke;
    let stops = "";
    if (fadeL && fadeR) {
      stops = `<stop offset="2%" stop-color="${c}" stop-opacity="0"/>`
        + `<stop offset="20%" stop-color="${c}" stop-opacity="0.72"/>`
        + `<stop offset="80%" stop-color="${c}" stop-opacity="0.72"/>`
        + `<stop offset="98%" stop-color="${c}" stop-opacity="0"/>`;
    } else if (fadeR) {
      stops = `<stop offset="0%" stop-color="${c}" stop-opacity="0.96"/>`
        + `<stop offset="56%" stop-color="${c}" stop-opacity="0.86"/>`
        + `<stop offset="85%" stop-color="${c}" stop-opacity="0.22"/>`
        + `<stop offset="98%" stop-color="${c}" stop-opacity="0"/>`;
    } else {
      stops = `<stop offset="2%" stop-color="${c}" stop-opacity="0"/>`
        + `<stop offset="15%" stop-color="${c}" stop-opacity="0.22"/>`
        + `<stop offset="44%" stop-color="${c}" stop-opacity="0.86"/>`
        + `<stop offset="100%" stop-color="${c}" stop-opacity="0.96"/>`;
    }
    extraDefs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="0" x2="${x2}" y2="0">${stops}</linearGradient>`);
    const url = `url(#${gid})`;
    edgeFadeGradCache.set(cacheKey, url);
    return url;
  };

  // ── 1. 绘制次序：统一按隶属容器深度从外到内绘制（顶层容器在最底，内层容器与子机构依次叠加）
  const depthOf = new Map();
  const depth = (lin, guard = 0) => {
    if (depthOf.has(lin.id)) return depthOf.get(lin.id);
    if (guard > 10) return 0;
    const hosts = lin.segments
      .map((s) => (s.container != null && s.container !== lin.id ? lineages.get(s.container) : null))
      .filter(Boolean);
    const d = hosts.length ? Math.max(...hosts.map((h) => depth(h, guard + 1))) + 1 : 0;
    depthOf.set(lin.id, d);
    return d;
  };
  const ordered = [...geo.runGeoms].sort((a, b) => depth(a.band.lineage) - depth(b.band.lineage)
    || Number(b.band.lineage.role === "frame") - Number(a.band.lineage.role === "frame"));
  const bandTitleLabels = [];
  const placedPills = [];

  for (const rg of ordered) {
    const lin = rg.band.lineage;
    const run = rg.run;
    const fill = runFillOf(lin, rg);
    const stroke = strokeOf(lin, rg);
    const sw = lin.role === "frame" ? 1.05 : lin.role === "root" ? (containerHostIds.has(lin.id) ? 1.15 : 1.35) : 0.96;
    if (lin.role === "frame") used.add("frame");
    else if (lin.role === "peer" && rg.pieces.some((p) => !p.stub && !p.isNested)) used.add("peer");
    const first = rg.pieces[0], last = rg.pieces.at(-1);
    const fade = run.continuesRight && !run.endOpen && !run.endReorg && !run.abolished;
    const nodes = [];
    const selected = rg.pieces.some((p) => selectedIds.has(p.seg.entityId)) && !containerHostIds.has(lin.id);

    // 填充（附带真实时间起止，供二维 FLIP 逐段精确对齐，杜绝多段色带跨屏拉伸）
    const runT0 = first?.t0 ?? run?.start;
    const runT1 = last?.t1 ?? run?.end;
    nodes.push(el("path", {
      d: rg.fillD,
      fill,
      stroke: "none",
      class: "tv-fill",
      "data-t0": Number.isFinite(runT0) ? runT0.toFixed(4) : null,
      "data-t1": Number.isFinite(runT1) ? runT1.toFixed(4) : null,
    }));
    // 仅对大面积平顶展开容器（根容器 / 平铺打开的二级部门抽屉）绘连续顶部题签色带；
    // 跨部 Port-Flow 起伏嵌套父框（如原位展开中的盐铁/户部/度支/左计司/右计司）保持通体纯色，避免上下分色与片间竖缝
    const hasFlatDrawerBody = Boolean(tm.focusContext?.contextByHost?.get(lin.id)?.items?.length);
    const inSubFocusBay = Boolean(tm.focusContext?.overviewTopologyExpansion?.isDrawerSubFocus);
    const drawContainerHeader = containerHostIds.has(lin.id)
      && (lin.role === "root" || (lin.role === "peer" && hasFlatDrawerBody && !inSubFocusBay));
    if (drawContainerHeader) {
      const hdrH = Math.min(24, Math.max(18, geo.titleHOf(lin)));
      const hdrFill = lin.role === "root" ? PAL.rootHeader : PAL.nestedHeader;
      const hdrLine = lin.role === "root" ? PAL.rootHeaderLine : PAL.nestedHeaderLine;
      const realPcs = rg.pieces.filter((p) => !p.stub && p.h >= hdrH + 14);
      // 合并相邻同高切片，杜绝逐片绘制产生的 1px 竖向白缝
      const mergedSpans = [];
      for (const pc of realPcs) {
        const prev = mergedSpans.at(-1);
        if (prev && Math.abs(prev.y - pc.y) < 0.5 && Math.abs(prev.x1 - pc.x0) < 1.5) {
          prev.x1 = pc.x1;
        } else {
          mergedSpans.push({ x0: pc.x0, x1: pc.x1, y: pc.y });
        }
      }
      for (const sp of mergedSpans) {
        const w = sp.x1 - sp.x0;
        if (w < 16) continue;
        nodes.push(
          el("rect", {
            x: sp.x0 + 0.5, y: sp.y + 0.5, width: Math.max(1, w - 1), height: hdrH,
            fill: hdrFill, "fill-opacity": 0.92, "pointer-events": "none", class: "tv-container-header-fill",
          }),
          el("line", {
            x1: sp.x0 + 0.5, y1: sp.y + hdrH + 0.5, x2: sp.x1 - 0.5, y2: sp.y + hdrH + 0.5,
            stroke: hdrLine, "stroke-width": 0.75, "pointer-events": "none",
          }),
        );
      }
    }
    // 上下边线（统一「墨韵锐度」语法：彻底取消整条蚂蚁虚线，改用同色平滑羽化与方案 B 浅窗端帽）
    const hasStartCap = Boolean(run.hasStartCap);
    const startBounded = hasStartCap ? first.seg.startBounded : null;
    const endBounded = run.endCap === "stop" ? last.seg.endBounded : null;
    const uncertainStart = Boolean(run.uncertainStart);
    const leftFuzzy = Boolean(run.hasStub || uncertainStart);
    const rightFuzzyOpen = run.endCap === "fade" && !fade;
    const bandStrokeCol = selected ? PAL.selectedStroke : stroke;
    const bandSw = selected ? sw + 0.5 : sw;
    const edgeStart = nodes.length;
    for (const [which, edge] of [["top", rg.top], ["bottom", rg.bottom]]) {
      const dashedList = edge.dashed || (edge.dashedD ? [edge.dashedD] : []);
      const strokeList = edge.strokes || edge.strokeParts || [];
      // 史前/早期 stub 延伸段不再画蚂蚁虚线，改用柔和实线交由左端平滑羽化遮罩自然淡入
      for (const d of dashedList) {
        nodes.push(el("path", { d, fill: "none", stroke: bandStrokeCol, "stroke-width": bandSw, "stroke-opacity": 0.78, class: "tv-edge-uncertain" }));
      }
      for (const d of strokeList) {
        nodes.push(el("path", { d, fill: "none", stroke: bandStrokeCol, "stroke-width": bandSw, class: `tv-edge tv-edge-${which}` }));
      }
    }

    // 以连续梯度与语义标注表达证据边界：possible 用柔墨实线（零蚂蚁虚线），presumed/weak 用连续平滑渐淡（零生硬竖切），unframed 保留隶属未定细点
    const ranges = [];
    for (const p of rg.pieces) {
      if (p.stub) continue;
      if (p.unframed) {
        used.add("unframed");
        ranges.push({ left: p.x0, right: p.x1, state: "unframed" });
        continue;
      }
      for (const ex of p.seg.existence || []) {
        if (!["possible", "presumed", "weak"].includes(ex.state)) continue;
        const a = Math.max(p.t0, ex.start), b = Math.min(p.t1, ex.end);
        if (b > a) ranges.push({ left: x(a), right: x(b), state: ex.state });
      }
    }
    if (ranges.length) {
      const hasBandFuzzy = ranges.some((r) => r.state === "possible" || r.state === "presumed" || r.state === "weak");
      if (hasBandFuzzy) used.add("fuzzy_fade");
      const unframedRanges = ranges.filter((r) => r.state === "unframed").sort((a, b) => a.left - b.left);
      const exRanges = ranges.filter((r) => r.state !== "unframed").sort((a, b) => a.left - b.left);
      const isWarmFocusBand = lin.role === "root" && !containerHostIds.has(lin.id);
      const edges = nodes.splice(edgeStart);

      // 1) 若存在 presumed/weak 或 possible，构造单条连续平滑的水平渐变（零生硬竖向色阶断层）
      const spanW = Math.max(1, rg.x1 - rg.x0);
      const hasPresumedOrWeak = exRanges.some((r) => r.state === "presumed" || r.state === "weak");
      const hasPossible = exRanges.some((r) => r.state === "possible");
      let edgeStrokeVal = bandStrokeCol;
      let primaryExState = null;
      if (exRanges.length && spanW > 2) {
        const strokeStops = [];
        const fillStops = [];
        const opOf = (st) => (st === "possible" ? 0.72 : st === "presumed" ? 0.48 : st === "weak" ? 0.22 : 1.0);
        const fillOf = (st) => (st === "weak" ? PAL.paperWeak : st === "presumed" ? PAL.bandParchment : fill);
        const addStop = (px, op, fillCol) => {
          const off = Math.max(0, Math.min(1, (px - rg.x0) / spanW));
          strokeStops.push({ offset: off, color: bandStrokeCol, opacity: op });
          if (isWarmFocusBand && hasPresumedOrWeak) fillStops.push({ offset: off, color: fillCol, opacity: 1 });
        };
        // 按区间顺序插入平滑过渡（每个状态边界留 16–28px 柔化带，末端 presumed/weak 拉通平滑淡出）
        const segs = [];
        let cur = rg.x0;
        for (const r of exRanges) {
          const l = Math.max(cur, r.left);
          const rr = Math.min(rg.x1, r.right);
          if (l > cur + 0.5) segs.push({ left: cur, right: l, state: "certain" });
          if (rr > l + 0.5) segs.push({ left: l, right: rr, state: r.state });
          cur = Math.max(cur, rr);
        }
        if (rg.x1 > cur + 0.5) segs.push({ left: cur, right: rg.x1, state: "certain" });
        if (segs.length) {
          const firstSt = segs[0].state;
          addStop(rg.x0, opOf(firstSt), fillOf(firstSt));
          for (let i = 0; i < segs.length; i += 1) {
            const s = segs[i];
            const next = segs[i + 1];
            const wSeg = s.right - s.left;
            if (s.state === "presumed" || s.state === "weak") {
              const isTailDecay = !next && !run.abolished && !run.endReorg;
              const startOp = i === 0 ? opOf(s.state) : opOf(segs[i - 1].state);
              const targetOp = isTailDecay ? (s.state === "weak" ? 0.16 : 0.36) : opOf(s.state);
              const targetFill = isTailDecay ? (s.state === "weak" ? PAL.paperWeak : PAL.paperDecay) : fillOf(s.state);
              if (i > 0 && wSeg > 12) addStop(s.left, startOp, fillOf(segs[i - 1].state));
              addStop(s.right, targetOp, targetFill);
            } else if (next && (next.state === "presumed" || next.state === "weak")) {
              addStop(s.right, opOf(s.state), fillOf(s.state));
            } else if (next) {
              const blend = Math.min(18, wSeg * 0.35, (next.right - next.left) * 0.35);
              addStop(s.right - blend, opOf(s.state), fillOf(s.state));
              addStop(s.right + blend, opOf(next.state), fillOf(next.state));
            } else {
              addStop(s.right, opOf(s.state), fillOf(s.state));
            }
          }
          const egId = "tv-band-ex-s-" + extraDefs.length;
          extraDefs.push(makeHorizGradientDef(egId, rg.x0, rg.x1, strokeStops));
          edgeStrokeVal = `url(#${egId})`;
          if (isWarmFocusBand && fillStops.length >= 2) {
            const fgId = "tv-band-ex-f-" + extraDefs.length;
            extraDefs.push(makeHorizGradientDef(fgId, rg.x0, rg.x1, fillStops));
            nodes.push(el("path", {
              d: rg.fillD,
              fill: `url(#${fgId})`,
              stroke: "none",
              "pointer-events": "none",
            }));
          }
          primaryExState = hasPresumedOrWeak ? (exRanges.some((r) => r.state === "presumed") ? "presumed" : "weak") : (hasPossible ? "possible" : null);
        }
      }

      if (!unframedRanges.length) {
        for (const edge of edges) {
          const attrs = { ...edge.attrs, stroke: edgeStrokeVal };
          if (primaryExState) attrs["data-existence"] = primaryExState;
          nodes.push({ ...edge, attrs });
        }
      } else {
        const clipEdges = (left, right, isUnframed) => {
          if (right <= left) return;
          const id = "tv-proof-" + extraDefs.length;
          extraDefs.push(`<clipPath id="${id}"><rect x="${left}" width="${right - left}" height="${geo.bottom}"/></clipPath>`);
          for (const edge of edges) {
            const attrs = { ...edge.attrs, "clip-path": `url(#${id})` };
            if (isUnframed) {
              attrs["data-affiliation"] = "unresolved";
              attrs["stroke-dasharray"] = "2 2";
            } else {
              attrs.stroke = edgeStrokeVal;
              if (primaryExState) attrs["data-existence"] = primaryExState;
            }
            nodes.push({ ...edge, attrs });
          }
        };
        let cursor = rg.x0 - 1;
        for (const { left, right } of unframedRanges) {
          clipEdges(cursor, left, false);
          clipEdges(Math.max(cursor, left), right, true);
          cursor = Math.max(cursor, right);
        }
        clipEdges(cursor, rg.x1 + 1, false);
      }
    }

    // 左端帽（确切始置用焦茶双竖 ‖；区间模糊用方案 B 暖宣虚边端窗 + 虚双竖；起年未载敞口平滑羽化淡入，不画蚂蚁虚线墙）
    const ly0 = first.y, ly1 = first.y + first.h;
    const bandBoundedRanges = [];
    if (run.hasStub) {
      used.add("fuzzy_fade");
    } else if (run.startOpen) {
      // 由分拆/合成流带平滑接入
    } else if (hasStartCap) {
      const sDash = startBounded ? "3 1.8" : null;
      if (startBounded) {
        used.add("bounded");
        bandBoundedRanges.push({ ...startBounded, label: startBounded.rawTime || `${startBounded.t0}–${startBounded.t1}`, kind: "start" });
        const bandW = rg.x1 - rg.x0;
        if (bandW >= 22) {
          const rawX1 = startBounded.oneSided ? (rg.x0 + 16) : x(startBounded.t1);
          const maxW = Math.min(64, Math.max(14, bandW * 0.35));
          const winX1 = Math.max(rg.x0 + 12, Math.min(rg.x0 + maxW, rawX1));
          nodes.push(drawBoundedWindow(el, {
            kind: "start", x: rg.x0 + 0.5, y: ly0 + 0.5,
            width: winX1 - rg.x0 - 0.5, height: ly1 - ly0 - 1,
          }));
        }
      }
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw, "stroke-dasharray": sDash }));
      used.add("start");
    } else if (uncertainStart) {
      // 敞口羽化淡入，不画阻断虚线墙
      used.add("fuzzy_fade");
    } else {
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw }));
    }

    // 右端帽（汇入流带敞口衔接；确切罢废打朱砂竖线 |；区间模糊罢废用方案 B 浅朱砂虚边端窗 + 虚红竖线；未载端平滑羽化淡出）
    const ry0 = last.y, ry1 = last.y + last.h;
    if (run.endCap === "open") {
      // 光滑汇入流带/改置/并入/整拆敞口衔接，不画阻断竖墙
    } else if (run.endCap === "stop") {
      const stopUncertain = Boolean(endBounded || last.seg.endUncertain);
      if (stopUncertain) used.add("bounded");
      if (endBounded) {
        bandBoundedRanges.push({ ...endBounded, label: endBounded.rawTime || `${endBounded.t0}–${endBounded.t1}`, kind: "stop" });
        const bandW = rg.x1 - rg.x0;
        if (bandW >= 22) {
          const rawX0 = endBounded.oneSided ? (rg.x1 - 16) : x(endBounded.t0);
          const maxW = Math.min(64, Math.max(14, bandW * 0.35));
          const winX0 = Math.min(rg.x1 - 12, Math.max(rg.x1 - maxW, rawX0));
          nodes.push(drawBoundedWindow(el, {
            kind: "stop", x: winX0, y: ry0 + 0.5,
            width: rg.x1 - winX0 - 0.5, height: ry1 - ry0 - 1,
          }));
        }
      }
      nodes.push(drawStopCap(el, { x: rg.x1 - 1, y0: ry0, y1: ry1, width: STOP_CAP.bandWidth, uncertain: stopUncertain }));
      used.add("abolish");
    } else if (fade || rightFuzzyOpen) {
      used.add("fuzzy_fade");
    }
    if (rg.joints.some((j) => j.topChange)) used.add("bend");

    // 组合两端敞口羽化遮罩（仅作用于色带底与边，机构题签与内部子带在独立图层不受影响）
    let bandMaskAttr = fade ? "url(#tv-right-fade)" : null;
    if (leftFuzzy || rightFuzzyOpen) {
      const bandW = Math.max(1, rg.x1 - rg.x0);
      const lFadeW = leftFuzzy ? Math.min(22, Math.max(8, bandW * 0.14)) : 0;
      const rFadeW = fade ? 34 : (rightFuzzyOpen ? Math.min(20, Math.max(8, bandW * 0.14)) : 0);
      stateGradSeq += 1;
      const mGradId = `tv-bmask-g-${stateGradSeq}`;
      const mId = `tv-bmask-${stateGradSeq}`;
      const mx0 = Math.max(0, rg.x0 - 2);
      const mx1 = fade ? Math.max(rg.x1 + 2, plotRight + 2) : (rg.x1 + 2);
      const mSpan = Math.max(1, mx1 - mx0);
      const mStops = [];
      if (lFadeW > 0) {
        mStops.push({ offset: 0, color: PAL.maskDim });
        mStops.push({ offset: Math.min(0.45, (rg.x0 + lFadeW - mx0) / mSpan), color: PAL.white });
      } else {
        mStops.push({ offset: 0, color: PAL.white });
      }
      if (rFadeW > 0) {
        const rStart = fade ? (plotRight - 34) : (rg.x1 - rFadeW);
        mStops.push({ offset: Math.max(lFadeW > 0 ? 0.5 : 0, Math.min(0.98, (rStart - mx0) / mSpan)), color: PAL.white });
        mStops.push({ offset: 1, color: fade ? PAL.maskBlack : PAL.maskDim });
      } else {
        mStops.push({ offset: 1, color: PAL.white });
      }
      extraDefs.push(makeHorizGradientDef(mGradId, mx0, mx1, mStops));
      extraDefs.push(`<mask id="${mId}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="100000"><rect x="${mx0.toFixed(2)}" y="0" width="${mSpan.toFixed(2)}" height="100000" fill="url(#${mGradId})"/></mask>`);
      bandMaskAttr = `url(#${mId})`;
    }

    const nativeGatherUnit = lin.role !== "root" && lin.role !== "frame" ? String(lin.id) : null;
    layers.bands.push(g({
      class: `band tv-band tv-role-${lin.role}${containerHostIds.has(lin.id) ? " tv-is-container" : ""}${selected ? " is-selected" : ""}`,
      "data-lineage": lin.id,
      "data-gather-unit": nativeGatherUnit,
      "data-entity-id": first.seg.entityId,
      "data-member-ids": lin.members.join(","),
      "data-start": hasStartCap ? "activate" : null,
      "data-end": run.endCap === "stop" ? "deactivate" : null,
      mask: bandMaskAttr,
    }, nodes, {
      entityId: first.seg.entityId,
      lineageId: lin.id,
      gatherUnitKey: nativeGatherUnit,
      external: lin.role === "frame",
      ...(bandBoundedRanges.length ? { boundedHover: bandBoundedRanges } : {}),
      pieces: rg.pieces.map((p) => ({
        x0: p.x0,
        x1: p.x1,
        entityId: p.seg.entityId,
        label: p.seg.label,
        t0: p.t0,
        t1: p.t1,
        focusBayPeer: Boolean(p.seg.focusBayPeer),
      })),
    }));

    // 下属机构进出上级斜坡/弧线（#10 划为下属 / #11 转为独立 / #12 改隶）：在 S-curve 过渡段叠加可点击溯源命中层
    for (const j of rg.joints || []) {
      if (j.a.stub || j.half <= 0) continue;
      if (j.a.seg.container === j.b.seg.container) continue;
      if (!j.topChange && !j.botChange) continue;
      const fromParent = j.a.seg.container != null ? tm.lineages.get(j.a.seg.container) || null : null;
      const toParent = j.b.seg.container != null ? tm.lineages.get(j.b.seg.container) || null : null;
      const rampFact = buildHierarchyRampFact(tm, { lin, joint: j, fromParent, toParent });
      if (!rampFact) continue;
      const rampD = `M${j.wa},${j.leftContTop} ${sCurveD(j.wa, j.leftContTop, j.wb, j.rightContTop)} L${j.wb},${j.rightContBot} ${sCurveD(j.wb, j.rightContBot, j.wa, j.leftContBot)} Z`;
      layers.ribbons.push(g({
        class: "tv-hier-ramp",
        "data-fact-key": rampFact.factKey,
        "data-lineage": lin.id,
      }, [
        el("path", {
          d: rampD,
          fill: PAL.bandStroke,
          "fill-opacity": 0.001,
          stroke: "transparent",
          "stroke-width": 1.6,
          class: "tv-hier-ramp-hit",
        }),
      ], {
        title: rampFact.title,
        tip: `${rampFact.summary}（点击溯源）`,
        factInspect: rampFact,
      }));
    }

    // 机构名称标签（单屏紧凑切片时优先自适应微缩字号以完整显示全名，仅在极窄片下才截断）
    const titleH = geo.titleHOf(lin);
    for (const lab of rg.labels) {
      const narrow = (lab.rawSpan ?? 999) < 52;
      const baseSize = lab.seg.stub ? 11 : lin.role === "root" ? (narrow ? 11.4 : 13) : (narrow ? 10.2 : 11.5);
      const minSize = lin.role === "root" ? (narrow ? 8.0 : 9.2) : (narrow ? 7.8 : 8.8);
      const fullW = tw(lab.text, baseSize);
      const size = fullW > lab.avail && fullW > 0
        ? Math.max(minSize, Math.floor((baseSize * ((lab.avail - 0.5) / fullW)) * 20) / 20)
        : baseSize;
      const roleLabel = lab.sharedRole && `${lab.text}（${lab.sharedRole}）`;
      const text = roleLabel && tw(roleLabel, size) <= lab.avail
        ? roleLabel : clip(lab.text, size, lab.avail, tw);
      if (!text) continue;
      const boxH = lab.headerH ?? titleH;
      const labelNode = el("text", {
        x: lab.cx,
        y: lab.y + boxH / 2 + size * 0.36,
        "text-anchor": "middle",
        "font-size": size,
        "font-weight": lin.role === "root" ? 600 : null,
        fill: lin.role === "frame" ? PAL.frameInk : PAL.ink,
        "font-family": FONT,
        class: "tv-label",
        "data-lineage": lin.id,
        "data-gather-unit": nativeGatherUnit,
        "data-entity-id": lab.entityId,
        "pointer-events": "none",
      }, { text });
      layers.labels.push(labelNode);
      bandTitleLabels.push({
        node: labelNode,
        linId: lin.id,
        rg,
        lab,
        text,
        halfW: tw(text, size) / 2,
        yMid: lab.y + boxH / 2,
      });
    }
  }

  // ── 1b. 已展开直属机构上的原位抽屉开合胶囊「[展开 N 司 ▾] / [收起 ▴]」（零跳页原位套盒抽屉）
  if (tm.focusContext?.drillBadgesByLin?.size) {
    for (const [linId, db] of tm.focusContext.drillBadgesByLin) {
      const lin = lineages.get(linId);
      if (!lin) continue;
      const myRuns = geo.runGeoms
        .filter((r) => r.band.lineage.id === linId)
        .map((r) => ({ r, realPieces: r.pieces.filter((p) => !p.seg?.stub) }))
        .filter((x) => x.realPieces.length > 0);
      if (!myRuns.length) continue;
      const bestEntry = myRuns.reduce(
        (best, cur) => ((cur.r.x1 - cur.r.x0) > (best.r.x1 - best.r.x0) ? cur : best),
        myRuns[0],
      );
      const runW = bestEntry.r.x1 - bestEntry.r.x0;
      const runTopY = bestEntry.realPieces.at(-1).y;
      const isOpen = Boolean(db.expanded);
      const pillText = isOpen ? `收起 ${db.count} 司 ▴` : `展开 ${db.count} 司 ▾`;
      const pillFs = 9.8;
      const pillW = Math.ceil(tw(pillText, pillFs) + 13);
      const pillH = 15;
      const titleH = geo.titleHOf(lin);
      if (runW >= pillW + 42) {
        const px = bestEntry.r.x1 - pillW - 7;
        const py = runTopY + Math.max(2.5, (titleH - pillH) / 2);
        placedPills.push({ linId, x0: px - 4, x1: px + pillW + 4, y0: py - 2, y1: py + pillH + 2 });
        layers.labels.push(g({
          class: `tv-drill-pill is-focus-pill${isOpen ? " is-open" : ""}`,
          "data-lineage": linId,
          "data-gather-unit": lin.role !== "root" && lin.role !== "frame" ? String(linId) : null,
          "data-drawer-entity-id": db.entityId,
        }, [
          el("rect", {
            x: px, y: py, width: pillW, height: pillH, rx: 3.2, ry: 3.2,
            fill: isOpen ? PAL.pillOpenFill : PAL.pillFill,
            stroke: isOpen ? PAL.pillOpenStroke : PAL.pillStroke,
            "stroke-width": isOpen ? 0.95 : 0.85,
          }),
          el("text", {
            x: px + pillW / 2, y: py + pillH / 2 + 3.4,
            "text-anchor": "middle", "font-size": pillFs, "font-weight": 600,
            fill: isOpen ? PAL.pillOpenText : PAL.pillText,
            "font-family": FONT, "pointer-events": "none",
          }, { text: pillText }),
        ], {
          toggleDrawerEntityId: db.entityId,
          entityId: db.entityId,
          title: `${db.title}（下辖 ${db.count} 司）`,
          tip: isOpen
            ? `单击原位合拢「${db.title}」的内部下辖抽屉（不离开当前画布）`
            : `单击在原位置像抽屉一样平滑撑开「${db.title}」的 ${db.count} 个内部下辖（不跳转页面）`,
        }));
      }
    }
  }

  // ── 1c. B1 根机构本体顶栏右上角原位辖属开关胶囊「[展开辖属 · N 司 ▾] / [收起辖属 ▴]」
  if (tm.focusContext?.rootSubToggle && tm.focusContext.rootSubToggle.lineageId != null) {
    const rt = tm.focusContext.rootSubToggle;
    const rootLin = lineages.get(rt.lineageId);
    if (rootLin) {
      const rootRuns = geo.runGeoms
        .filter((r) => r.band.lineage.id === rt.lineageId)
        .map((r) => ({ r, realPieces: r.pieces.filter((p) => !p.seg?.stub) }))
        .filter((x) => x.realPieces.length > 0);
      if (rootRuns.length) {
        const bestEntry = rootRuns.reduce(
          (best, cur) => ((cur.r.x1 - cur.r.x0) > (best.r.x1 - best.r.x0) ? cur : best),
          rootRuns[0],
        );
        const runW = bestEntry.r.x1 - bestEntry.r.x0;
        const runTopY = bestEntry.realPieces.at(-1).y;
        const isOpen = Boolean(rt.expanded);
        const pillText = isOpen
          ? "收起辖属 ▴"
          : rt.directCount > 0
            ? `展开辖属 · ${rt.directCount} 司 ▾`
            : `展开未载年辖属 · ${rt.undatedCount} 司 ▾`;
        const pillFs = 10;
        const pillW = Math.ceil(tw(pillText, pillFs) + 14);
        const pillH = 16;
        const titleH = geo.titleHOf(rootLin);
        const titleW = tw(rt.title || "", 13);
        if (runW >= titleW + pillW * 2 + 28) {
          const px = bestEntry.r.x1 - pillW - 8;
          const py = runTopY + Math.max(3, (titleH - pillH) / 2);
          placedPills.push({ linId: rt.lineageId, x0: px - 4, x1: px + pillW + 4, y0: py - 2, y1: py + pillH + 2 });
          const countSummary = [
            rt.directCount > 0 ? `直属定年 ${rt.directCount} 司` : "",
            rt.totalCount > rt.directCount ? `递归共 ${rt.totalCount} 司` : "",
            rt.undatedCount > 0 ? `时间未载 ${rt.undatedCount} 司` : "",
          ].filter(Boolean).join(" · ");
          layers.labels.push(g({
            class: `tv-drill-pill tv-root-sub-toggle${isOpen ? " is-open" : ""}`,
            "data-lineage": rt.lineageId,
            "data-root-sub-toggle": "1",
          }, [
            el("rect", {
              x: px, y: py, width: pillW, height: pillH, rx: 3.4, ry: 3.4,
              fill: isOpen ? PAL.pillOpenFill : PAL.pillFill,
              stroke: isOpen ? PAL.pillOpenStroke : PAL.pillStroke,
              "stroke-width": isOpen ? 0.95 : 0.85,
            }),
            el("text", {
              x: px + pillW / 2, y: py + pillH / 2 + 3.5,
              "text-anchor": "middle", "font-size": pillFs, "font-weight": 600,
              fill: isOpen ? PAL.pillOpenText : PAL.pillText,
              "font-family": FONT, "pointer-events": "none",
            }, { text: pillText }),
          ], {
            toggleRootSubordinates: true,
            entityId: rt.entityId,
            title: `${rt.title} · 辖属机构（${countSummary}）`,
            tip: isOpen
              ? `单击收起全部下属，回到「${rt.title}」纯粹本体沿革视图`
              : `单击在原位平滑展开「${rt.title}」的直属下级全览（${countSummary}）`,
          }));
        }
      }
    }
  }

  // 防止顶栏右上角开合胶囊（如「收起辖属 ▴」或「展开 N 司 ▾」）与同条带末段重复标题碰撞
  if (placedPills.length && bandTitleLabels.length) {
    const removedNodes = new Set();
    for (const pill of placedPills) {
      for (const tl of bandTitleLabels) {
        if (tl.linId !== pill.linId || removedNodes.has(tl.node)) continue;
        if (tl.yMid < pill.y0 - 8 || tl.yMid > pill.y1 + 8) continue;
        const cx = tl.node.attrs.x;
        if (cx + tl.halfW <= pill.x0 || cx - tl.halfW >= pill.x1) continue;
        const shiftedCx = pill.x0 - tl.halfW - 3;
        if (shiftedCx - tl.halfW >= tl.lab.x0 + 4) {
          tl.node.attrs.x = shiftedCx;
        } else {
          const hasTwinInRun = bandTitleLabels.some((other) => (
            other !== tl && other.rg === tl.rg && other.text === tl.text && !removedNodes.has(other.node)
          ));
          if (hasTwinInRun) removedNodes.add(tl.node);
        }
      }
    }
    if (removedNodes.size) {
      for (let idx = layers.labels.length - 1; idx >= 0; idx -= 1) {
        if (removedNodes.has(layers.labels[idx])) layers.labels.splice(idx, 1);
      }
    }
  }

  // ── 2. 顶边骑缝「改名」圆角微徽 + 轻柔暖灰细虚线界缝（不挖外边线、不撞朱砂罢废红）
  for (const sm of geo.renameSeams || []) {
    const h = sm.y1 - sm.y0;
    if (h < 6) continue;
    const isCompact = Boolean(sm.compact || h < 18);
    const badgeW = isCompact ? 14 : 25;
    const badgeH = isCompact ? 10 : 12.4;
    const nodes = drawRenameSeam(el, sm, { font: FONT, compact: isCompact, badgeH });
    layers.labels.push(g({
      class: "tv-rename-chevron norm-rename-badge",
      "data-lineage": sm.lineageId ?? null,
      "data-gather-unit": sm.role !== "root" && sm.role !== "frame" && sm.lineageId != null ? String(sm.lineageId) : null,
    }, nodes, {
      tip: `${sm.label} 改名：${sm.fromTitle} → ${sm.toTitle}`,
      factInspect: buildRenameSeamFact(tm, sm),
      ...(!sm.inferred && Number.isFinite(sm.x) ? {
        snapMoment: { x: sm.x, moment: sm.t, label: sm.label || (Number.isFinite(sm.t) ? (tm.tickLabelOf || tm.labelOf)(sm.t) : "") },
      } : {}),
    }));
    used.add("rename");
  }


  const nextGradId = () => {
    stateGradSeq += 1;
    return stateGradSeq;
  };
  const fmtMoment = (t) => (Number.isFinite(t) ? (tm.tickLabelOf || tm.labelOf)(t) : "");
  const fmtSpan = (t0, t1) => {
    const a = fmtMoment(t0), b = fmtMoment(t1);
    if (a && b && a !== b) return `${a}—${b}`;
    return a || b || "";
  };

  const { dutyStatsByKey, buildDutySummaryLine } = renderVeinsAndCapsules({
    tm, geo, width, x, tw, layers, used, extraDefs, lineages,
    el, g, clip, makeHorizGradientDef, font: FONT,
    fmtMoment, fmtSpan, nextGradId,
  });

  renderRibbons({
    tm, geo, width, x, layers, used,
    el, g, font: FONT,
    ribbonBodyFillOf, ribbonEdgeStrokeOf, dutyStatsByKey, buildDutySummaryLine,
  });

  // ── 7. 顶部时间标尺（严禁裸点 960 / 1279，统一用区间刻度）
  const rulerY = GEO.RULER_TOP + 10;
  layers.ruler.push(el("line", { x1: plotLeft, y1: rulerY, x2: plotRight, y2: rulerY, stroke: PAL.muted, "stroke-width": 0.8 }));
  const ticks = [];
  const [r0, r1] = tm.range;
  // 职事增减、移交等不一定改变机构几何。标尺使用实际时间锚点，不用微标避让后的 symbolX。
  const operationTimes = geo.ruleMarks.filter(mark => {
    if (!Number.isFinite(mark.moment) || Math.abs(x(mark.moment) - mark.x) > 1e-6) return false;
    return mark.rows.every(row => {
      const precision = row.timeBasis?.status ?? row.sourceTime?.time_type ?? row.time_type;
      if (precision && precision !== "exact") return false;
      if (/未载|未详|不详|推定|未定/.test(row.time || "")) return false;
      const anchors = mark.anchors.filter(a => a.row === row);
      return anchors.length > 0 && ["source", "target"].every(side =>
        (row[side + "Ids"] || []).every(id => anchors.some(a => a.role === side && a.id === id)));
    });
  }).map(mark => mark.moment);
  const interiorBreaks = [...new Set([...geo.breaks, ...operationTimes])]
    .filter(t => t > r0 + 1e-6 && t < r1 - 1e-6).sort((a, b) => a - b);
  const candidates = [...new Set([r0, ...interiorBreaks, r1])].sort((a, b) => a - b);
  const formatBoundTick = (tk) => {
    if (Math.abs(tk.t - r1) < 1e-4 && r1 === 1280) {
      const prevYr = interiorBreaks.length ? Math.floor(interiorBreaks.at(-1)) : Math.floor(r0);
      return prevYr < 1279 ? `${prevYr}–1279` : "宋末";
    }
    return (tm.tickLabelOf || tm.labelOf)(tk.t);
  };
  // 端点优先，按实际标签区间避让。无法区分月日的同年刻度只标一次。
  for (const t of candidates) {
    const px = x(t), label = formatBoundTick({t});
    const w = tw(label,10), left = px - (t === r0 ? 0 : t === r1 ? w : w/2);
    if (t === r1) {
      while (ticks.length > 1 && ticks.at(-1).right + 8 > left) ticks.pop();
    } else if (ticks.length && (ticks.at(-1).label === label || ticks.at(-1).right + 8 > left)) continue;
    ticks.push({ t, px, label, right:left+w });
  }
  for (const tk of ticks) {
    const label = tk.label;
    const tKey = tk.t.toFixed(4);
    layers.ruler.push(el("line", { x1: tk.px, y1: rulerY - 3, x2: tk.px, y2: rulerY + 3, stroke: PAL.muted, "stroke-width": 0.8, "data-tick-moment": tKey }));
    layers.ruler.push(el("text", { x: tk.px, y: rulerY - 6, "text-anchor": tk.t === r1 ? "end" : tk.t === r0 ? "start" : "middle", "font-size": 10, fill: PAL.muted, "font-family": YEAR_FONT, "data-tick-moment": tKey }, { text: label }));
    layers.grid.push(el("line", { x1: tk.px, y1: rulerY + 4, x2: tk.px, y2: geo.contentBottom + 6, stroke: PAL.grid, "stroke-width": 0.7, "stroke-dasharray": "2 3", "data-tick-moment": tKey }));
  }

  renderContextScene({
    tm, geo, plotLeft, plotRight, width, x, tw, layers, used, lineages,
    el, g, clip, font: FONT, selectedIds,
  });

  renderOverlays({
    tm, geo, plotLeft, plotRight, width, x, tw, layers, used, extraDefs,
    clip, fmtMoment, showFooterNotes,
  });
  return { layers, used, extraDefs: extraDefs.join("") };
}

export { sCurveYAt };
