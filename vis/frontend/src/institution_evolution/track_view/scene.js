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
export const PAL = {
  ink: "#2b1c0e",
  muted: "#64594d",
  paper: "#faf8f2",
  rootContainer: "#eee9df",
  rootHeader: "#e2d8c5",
  rootHeaderLine: "#c8bba4",
  band: "#ebdcb9",
  bandStroke: "#6b471e",
  changeGroup: "#fdfbf6",
  changeGroupStroke: "#8a7965",
  ribbonWash: "#f5e9d2",
  ribbonStroke: "#8a7965",
  peer: "#fdfbf6",
  peerStroke: "#8a7965",
  nestedContainer: "#e3eae5",
  nestedHeader: "#d3dfd8",
  nestedHeaderLine: "#afc2b7",
  nestedContainerStroke: "#536f62",
  nested: "#fdfbf6",
  nestedStroke: "#8a7965",
  hubAccent: "#3b6e82",
  ctxThin: "#bdb3a4",
  pillFill: "#e9f3f7",
  pillStroke: "#4d778c",
  pillText: "#1c4a60",
  pillOpenFill: "#d1e5ee",
  pillOpenStroke: "#2b5b73",
  pillOpenText: "#133547",
  frame: "#dce9f2",
  frameL0: "#c6dae7",
  frameL1: "#dce9f2",
  frameL2: "#edf4f9",
  frameL3: "#f5f9fc",
  frameStroke: "#466a82",
  frameInk: "#1a3548",
  destText: "#256080",
  startOuter: "#7c4e14",
  startInner: "#b88e52",
  stop: "#c0392b",
  duty: "#15687a",
  dutyText: "#0f4e5c",
  staffFill: "#f4e7ef",
  staffStroke: "#873c66",
  staffText: "#52203c",
  clerkFill: "#e9eef2",
  clerkStroke: "#5d7282",
  clerkText: "#2f414f",
  clerkOuterRing: "#435664",
  clerkPossibleFill: "#f4f7f9",
  clerkPresumedFill: "#f1f4f7",
  clerkPresumedStroke: "#97aab8",
  clerkWeakFill: "#f7f9fa",
  clerkWeakStroke: "#bcc9d3",
  bridge: "#9c6b30",
  grid: "#e8e3d9",
  reorgA: "#f5efe1",
  reorgB: "#d4e5f0",
  reorgStroke: "#486e87",
  selectedStroke: "#1b5d78",
  accent: "#c0392b",
};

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

/** 绘制 2026.11.24.md 规定的 8 类官方矢量微标。 */
function renderVectorIcon(kind, cx, cy) {
  switch (kind) {
    case "establish": // ○ 始置
      return [el("circle", { cx, cy, r: 3.1, fill: PAL.paper, stroke: PAL.startOuter, "stroke-width": 1.3 })];
    case "abolish": // ■ 废止
      return [el("rect", { x: cx - 2.9, y: cy - 2.9, width: 5.8, height: 5.8, fill: PAL.stop })];
    case "restore": // ◎ 暂罢复置
      return [
        el("circle", { cx, cy, r: 3.4, fill: PAL.paper, stroke: PAL.startOuter, "stroke-width": 1.15 }),
        el("circle", { cx, cy, r: 1.4, fill: PAL.startOuter }),
      ];
    case "merge": // ▼ 合并
      return [el("polygon", { points: `${cx},${cy + 3.4} ${cx - 3.4},${cy - 2.6} ${cx + 3.4},${cy - 2.6}`, fill: PAL.stop })];
    case "reparent": // ▶ 改隶 / 统属
      return [el("polygon", { points: `${cx + 3.3},${cy} ${cx - 2.7},${cy - 3.3} ${cx - 2.7},${cy + 3.3}`, fill: PAL.frameStroke })];
    case "duty": // ◇ 职事变化
      return [el("polygon", { points: `${cx},${cy - 3.5} ${cx + 3.3},${cy} ${cx},${cy + 3.5} ${cx - 3.3},${cy}`, fill: PAL.paper, stroke: PAL.duty, "stroke-width": 1.25 })];
    case "staff": // ◆ 编制变化
      return [el("polygon", { points: `${cx},${cy - 3.5} ${cx + 3.3},${cy} ${cx},${cy + 3.5} ${cx - 3.3},${cy}`, fill: PAL.staffStroke })];
    case "rename": // ◐ 改名 / 改置
    default:
      return [
        el("circle", { cx, cy, r: 3.2, fill: PAL.paper, stroke: PAL.stop, "stroke-width": 1.15 }),
        el("path", { d: `M${cx},${cy - 3.2} A3.2,3.2 0 0,0 ${cx},${cy + 3.2} Z`, fill: PAL.stop }),
      ];
  }
}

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
    const hasStartCap = !run.hasStub && !run.startOpen && (run.startReorg || run.startSplitInd || first.seg.restored || (first.seg.startAttested && !run.clippedLeft));
    const startBounded = hasStartCap ? first.seg.startBounded : null;
    const endBounded = (!run.endOpen && (run.abolished || run.endReorg)) ? last.seg.endBounded : null;
    const uncertainStart = !run.hasStub && !run.startOpen && !run.startReorg && !hasStartCap &&
      (first.seg.startUncertain || (run.clippedLeft && !first.seg.startAttested));
    const leftFuzzy = Boolean(run.hasStub || uncertainStart);
    const rightFuzzyOpen = !run.endOpen && !run.abolished && !run.endReorg && !fade;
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
        const fillOf = (st) => (st === "weak" ? "#f7f4ec" : st === "presumed" ? "#f2ead8" : fill);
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
              const targetFill = isTailDecay ? (s.state === "weak" ? "#f7f4ec" : "#f3ede0") : fillOf(s.state);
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
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-start",
            x: rg.x0 + 0.5, y: ly0 + 0.5,
            width: Math.max(10, winX1 - rg.x0 - 0.5),
            height: Math.max(2, ly1 - ly0 - 1),
            fill: "#faf4e8", "fill-opacity": 0.72,
            stroke: PAL.startOuter, "stroke-width": 0.95, "stroke-dasharray": "2.6 1.8",
            "pointer-events": "none",
          }));
        }
      }
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw, "stroke-dasharray": sDash }));
    } else if (uncertainStart) {
      // 敞口羽化淡入，不画阻断虚线墙
      used.add("fuzzy_fade");
    } else {
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw }));
    }

    // 右端帽（汇入流带敞口衔接；确切罢废打朱砂竖线 |；区间模糊罢废用方案 B 浅朱砂虚边端窗 + 虚红竖线；未载端平滑羽化淡出）
    const ry0 = last.y, ry1 = last.y + last.h;
    if (run.endOpen) {
      // 光滑汇入流带，不画阻断竖墙（fig06 #11 / #10 / #07）
    } else if (run.abolished || run.endReorg) {
      const stopUncertain = Boolean(endBounded || last.seg.endUncertain);
      if (stopUncertain) used.add("bounded");
      if (endBounded) {
        bandBoundedRanges.push({ ...endBounded, label: endBounded.rawTime || `${endBounded.t0}–${endBounded.t1}`, kind: "stop" });
        const bandW = rg.x1 - rg.x0;
        if (bandW >= 22) {
          const rawX0 = endBounded.oneSided ? (rg.x1 - 16) : x(endBounded.t0);
          const maxW = Math.min(64, Math.max(14, bandW * 0.35));
          const winX0 = Math.min(rg.x1 - 12, Math.max(rg.x1 - maxW, rawX0));
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-stop",
            x: winX0, y: ry0 + 0.5,
            width: Math.max(10, rg.x1 - winX0 - 0.5),
            height: Math.max(2, ry1 - ry0 - 1),
            fill: "#fdf1ef", "fill-opacity": 0.76,
            stroke: PAL.stop, "stroke-width": 0.95, "stroke-dasharray": "2.6 1.8",
            "pointer-events": "none",
          }));
        }
      }
      nodes.push(el("line", { x1: rg.x1 - 1, y1: ry0, x2: rg.x1 - 1, y2: ry1, stroke: PAL.stop, "stroke-width": 2.15, "stroke-dasharray": stopUncertain ? "3.2 1.8" : null }));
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
      const mGradId = "tv-bmask-g-" + extraDefs.length;
      const mId = "tv-bmask-" + extraDefs.length;
      const mx0 = Math.max(0, rg.x0 - 2);
      const mx1 = fade ? Math.max(rg.x1 + 2, plotRight + 2) : (rg.x1 + 2);
      const mSpan = Math.max(1, mx1 - mx0);
      const mStops = [];
      if (lFadeW > 0) {
        mStops.push({ offset: 0, color: "#1c1c1c" });
        mStops.push({ offset: Math.min(0.45, (rg.x0 + lFadeW - mx0) / mSpan), color: "#ffffff" });
      } else {
        mStops.push({ offset: 0, color: "#ffffff" });
      }
      if (rFadeW > 0) {
        const rStart = fade ? (plotRight - 34) : (rg.x1 - rFadeW);
        mStops.push({ offset: Math.max(lFadeW > 0 ? 0.5 : 0, Math.min(0.98, (rStart - mx0) / mSpan)), color: "#ffffff" });
        mStops.push({ offset: 1, color: fade ? "#000000" : "#1c1c1c" });
      } else {
        mStops.push({ offset: 1, color: "#ffffff" });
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
      "data-end": !run.endOpen && (run.abolished || run.endReorg) ? "deactivate" : null,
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
    const stroke = sm.role === "frame" ? PAL.frameStroke : PAL.bandStroke;
    const seamTop = Math.min(sm.y1 - 1, sm.y0 + badgeH / 2);
    const nodes = [];
    if (sm.y1 - 1 > seamTop + 1) {
      nodes.push(el("line", {
        class: "rename-seam-line",
        x1: sm.x,
        y1: seamTop,
        x2: sm.x,
        y2: sm.y1 - 1,
        stroke,
        "stroke-width": 0.95,
        "stroke-opacity": 0.52,
        "stroke-dasharray": sm.inferred ? "1.8 2.4" : "2.6 2.4",
      }));
    }
    nodes.push(
      el("rect", {
        class: "rename-badge-bg",
        x: sm.x - badgeW / 2,
        y: sm.y0 - badgeH / 2,
        width: badgeW,
        height: badgeH,
        rx: badgeH / 2,
        ry: badgeH / 2,
        fill: sm.role === "frame" ? "#f2f7fa" : "#fff8ed",
        stroke: sm.role === "frame" ? PAL.frameStroke : "#9a6528",
        "stroke-width": 0.9,
        "stroke-dasharray": sm.inferred ? "2.2 1.6" : null,
      }),
      el("text", {
        class: "rename-badge-text",
        x: sm.x,
        y: sm.y0 + (isCompact ? 2.7 : 2.9),
        "text-anchor": "middle",
        "font-size": isCompact ? 7.8 : 8.2,
        "font-weight": 600,
        fill: sm.role === "frame" ? PAL.frameInk : "#6e4212",
        "font-family": FONT,
        "pointer-events": "none",
      }, { text: isCompact ? "→" : "改名" }),
    );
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

  // ── 4. 职事脉线（带内一律绘花青实线 + 字坐线上不断底；同构复置两段实线之间以花青虚线续连；均带独立悬停高亮与结构化浮窗）
  const fmtMoment = (t) => (Number.isFinite(t) ? (tm.tickLabelOf || tm.labelOf)(t) : "");
  const fmtSpan = (t0, t1) => {
    const a = fmtMoment(t0), b = fmtMoment(t1);
    if (a && b && a !== b) return `${a}—${b}`;
    return a || b || "";
  };
  const dutyStatsByKey = new Map();
  const ensureDutyStat = (rawLabel) => {
    const k = String(rawLabel || "").trim();
    if (!k) return null;
    if (!dutyStatsByKey.has(k)) {
      dutyStatsByKey.set(k, { count: 0, minT: Infinity, maxT: -Infinity, orgs: [], orgSet: new Set(), hostLineages: new Set(), hasFlow: false });
    }
    return dutyStatsByKey.get(k);
  };
  for (const v of geo.veins) {
    const st = ensureDutyStat(v.label);
    if (!st) continue;
    st.count += 1;
    if (Number.isFinite(v.t0)) st.minT = Math.min(st.minT, v.t0);
    if (Number.isFinite(v.t1)) st.maxT = Math.max(st.maxT, v.t1);
    const orgName = v.entityId != null ? tm.titleOf(v.entityId) : "";
    if (orgName && !st.orgSet.has(orgName)) { st.orgSet.add(orgName); st.orgs.push(orgName); }
    if (v.lineageId != null) st.hostLineages.add(String(v.lineageId));
  }
  for (const rb of geo.ribbons) {
    if (rb.kind !== "duty" && rb.kind !== "duty_shared") continue;
    const st = ensureDutyStat(rb.tr?.dutyName);
    if (!st) continue;
    st.hasFlow = true;
    for (const eid of [rb.tr.sourceEntity, rb.tr.targetEntity]) {
      const nm = eid != null ? tm.titleOf(eid) : "";
      if (nm && !st.orgSet.has(nm)) { st.orgSet.add(nm); st.orgs.push(nm); }
    }
    for (const lid of [rb.tr.source, rb.tr.target]) {
      if (lid != null) st.hostLineages.add(String(lid));
    }
  }
  const buildDutySummaryLine = (stat) => {
    if (!stat || (stat.count <= 1 && !stat.hasFlow)) return "";
    const spanTxt = Number.isFinite(stat.minT) && Number.isFinite(stat.maxT) ? `（${fmtSpan(stat.minT, stat.maxT)}）` : "";
    const orgTxt = stat.orgs.length ? ` · 涉 ${stat.orgs.slice(0, 4).join("、")}${stat.orgs.length > 4 ? ` 等${stat.orgs.length}司` : ""}` : "";
    return `全图共 ${stat.count} 段${spanTxt}${orgTxt}`;
  };

  for (const vb of geo.veinBridges || []) {
    const lin = lineages.get(vb.lineageId);
    const dutyKey = String(vb.label || "").trim();
    const stat = dutyStatsByKey.get(dutyKey);
    const orgName = vb.entityId != null ? tm.titleOf(vb.entityId) : "";
    const bridgeNodes = [];
    for (const d of vb.paths) {
      bridgeNodes.push(
        el("path", {
          class: "tv-vein-hit",
          d,
          fill: "none",
          stroke: "transparent",
          "stroke-width": 11,
          "stroke-dasharray": "9999 0",
        }),
        el("path", {
          class: "tv-vein-line",
          d,
          fill: "none",
          stroke: PAL.duty,
          "stroke-width": 1.25,
          "stroke-linecap": "round",
          "stroke-dasharray": "4 3",
          "stroke-opacity": 0.72,
        }),
      );
    }
    const gapSpan = fmtSpan(vb.t0, vb.t1);
    const summaryLine = buildDutySummaryLine(stat);
    layers.labels.push(g({
      class: "norm-duty-vein-bridge tv-vein-bridge",
      "data-lineage": vb.lineageId,
      "data-host-lineage": vb.lineageId,
      "data-duty-key": dutyKey || null,
      "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(vb.lineageId) : null,
    }, bridgeNodes, {
      title: vb.label || "职事续连",
      tip: `原职续连 · ${orgName}${gapSpan ? `（跨越 ${gapSpan}）` : ""}`,
      tipLines: summaryLine ? [summaryLine] : [],
      dutyHover: dutyKey ? { keys: [dutyKey] } : null,
    }));
    used.add("duty_cont");
  }
  for (const v of geo.veins) {
    const lin = lineages.get(v.lineageId);
    const isCont = Boolean(v.labelSuppressed);
    const dutyKey = String(v.label || "").trim();
    const stat = dutyStatsByKey.get(dutyKey);
    const orgName = v.entityId != null ? tm.titleOf(v.entityId) : "";
    const spanTxt = fmtSpan(v.t0, v.t1);
    const veinStroke = v.isUndated ? "#6494a0" : v.broadAttest ? "#458695" : PAL.duty;
    const veinSw = v.isUndated ? 1.25 : v.broadAttest ? 1.38 : 1.65;
    const veinBaseOp = v.isUndated ? 0.68 : v.broadAttest ? 0.82 : 1.0;
    const veinOpenLeft = !v.startDot && Number.isFinite(v.x0) && Number.isFinite(v.x1) && (v.x1 - v.x0) >= 24;
    let veinStrokeAttr = veinStroke;
    let veinOpAttr = veinBaseOp < 1 ? veinBaseOp : null;
    if (veinOpenLeft) {
      const vgId = "tv-vein-g-" + extraDefs.length;
      const vFadeW = Math.min(20, Math.max(8, (v.x1 - v.x0) * 0.14));
      const vStops = [
        { offset: 0, color: veinStroke, opacity: 0.08 },
        { offset: Math.min(0.45, vFadeW / (v.x1 - v.x0)), color: veinStroke, opacity: veinBaseOp },
        { offset: 1, color: veinStroke, opacity: veinBaseOp },
      ];
      extraDefs.push(makeHorizGradientDef(vgId, v.x0, v.x1, vStops));
      veinStrokeAttr = `url(#${vgId})`;
      veinOpAttr = null;
      used.add("fuzzy_fade");
    }
    const veinBoundedRanges = [];
    const nodes = [
      el("path", {
        class: "tv-vein-hit",
        d: v.d,
        fill: "none",
        stroke: "transparent",
        "stroke-width": 12,
        "stroke-linecap": "round",
      }),
      el("path", {
        class: "tv-vein-line",
        d: v.d,
        fill: "none",
        stroke: veinStrokeAttr,
        "stroke-width": veinSw,
        "stroke-opacity": veinOpAttr,
        "stroke-linecap": "round",
      }),
    ];
    const veinSpanPx = (Number.isFinite(v.x0) && Number.isFinite(v.x1)) ? Math.max(0, v.x1 - v.x0) : 0;
    if (v.startDot && Number.isFinite(v.x0) && Number.isFinite(v.y0)) {
      if (v.startBounded) {
        const rawW = v.startBounded.oneSided ? 14 : Math.max(12, x(v.startBounded.t1) - v.x0);
        const winW = Math.min(44, Math.max(12, Math.min(veinSpanPx * 0.35, rawW)));
        if (veinSpanPx >= 20) {
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-start",
            x: v.x0 - 4, y: v.y0 - 4.2, width: winW + 4, height: 8.4, rx: 4.2,
            fill: "#edf6f8", stroke: PAL.duty, "stroke-width": 0.85, "stroke-dasharray": "2.2 1.4",
            "pointer-events": "none",
          }));
        }
        const dotX = veinSpanPx >= 20 ? (v.x0 - 2 + (winW + 2) / 2) : v.x0;
        nodes.push(el("circle", { class: "tv-vein-dot tv-vein-dot-bounded", cx: dotX, cy: v.y0, r: 2.7, fill: PAL.paper, stroke: PAL.duty, "stroke-width": 1.25 }));
        used.add("bounded");
        veinBoundedRanges.push({ ...v.startBounded, label: v.startBounded.rawTime || `${v.startBounded.t0}–${v.startBounded.t1}`, kind: "start" });
      } else {
        nodes.push(el("circle", { class: "tv-vein-dot", cx: v.x0, cy: v.y0, r: 2.5, fill: PAL.duty }));
      }
    }
    if (v.endStop && Number.isFinite(v.x1) && Number.isFinite(v.y1)) {
      if (v.endBounded) {
        const rawW = v.endBounded.oneSided ? 14 : Math.max(12, v.x1 - x(v.endBounded.t0));
        const winW = Math.min(44, Math.max(12, Math.min(veinSpanPx * 0.35, rawW)));
        if (veinSpanPx >= 20) {
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-stop",
            x: v.x1 - winW, y: v.y1 - 4.2, width: winW + 4, height: 8.4, rx: 4.2,
            fill: "#fdf1ef", stroke: PAL.stop, "stroke-width": 0.85, "stroke-dasharray": "2.2 1.4",
            "pointer-events": "none",
          }));
        }
        const stopX = veinSpanPx >= 20 ? (v.x1 - winW / 2 + 1) : v.x1;
        nodes.push(el("line", { class: "tv-vein-stop tv-vein-stop-bounded", x1: stopX, y1: v.y1 - 3.6, x2: stopX, y2: v.y1 + 3.6, stroke: PAL.stop, "stroke-width": 1.85, "stroke-dasharray": "2.2 1.4" }));
        used.add("bounded");
        veinBoundedRanges.push({ ...v.endBounded, label: v.endBounded.rawTime || `${v.endBounded.t0}–${v.endBounded.t1}`, kind: "stop" });
      } else {
        nodes.push(el("line", { class: "tv-vein-stop", x1: v.x1, y1: v.y1 - 4.2, x2: v.x1, y2: v.y1 + 4.2, stroke: PAL.stop, "stroke-width": 2.0 }));
      }
    }
    if (v.broadAttest && v.boundedRange) {
      used.add("fuzzy_fade");
      veinBoundedRanges.push({ ...v.boundedRange, label: v.boundedRange.rawTime || `${v.boundedRange.t0}–${v.boundedRange.t1}`, kind: "attest" });
    }
    const labelPlacements = v.labels?.length
      ? v.labels
      : [{ x: v.labelX, y: v.labelY, avail: v.labelAvail, isNested: v.isNested }];
    if (!isCont) {
      for (const lp of labelPlacements) {
        const avail = Math.max(0, lp.avail ?? 0);
        const baseFs = 8.8;
        const minFs = 7.2;
        const fullW = tw(v.label, baseFs);
        const fs = fullW > avail && fullW > 0
          ? Math.max(minFs, Math.floor((baseFs * ((avail - 0.5) / fullW)) * 20) / 20)
          : baseFs;
        const text = clip(v.label, fs, avail, tw);
        if (text && (text === v.label || text.length >= 3)) {
          // 职事名直接坐落于完整贯通的花青脉线正上方，不再用白底遮罩截断线条
          nodes.push(el("text", { class: "tv-vein-label", x: lp.x, y: lp.y - 3.2, "text-anchor": "middle", "font-size": fs, fill: PAL.dutyText, "fill-opacity": v.isUndated ? 0.72 : (v.broadAttest ? 0.86 : null), "font-family": FONT }, { text }));
        }
      }
    }
    const edgeTags = [];
    if (v.startDot) edgeTags.push(v.startBounded ? `始掌·${v.startBounded.rawTime || `${v.startBounded.t0}–${v.startBounded.t1}`}` : "始见/增设");
    if (v.endStop) edgeTags.push(v.endBounded ? `罢掌·${v.endBounded.rawTime || `${v.endBounded.t0}–${v.endBounded.t1}`}` : "撤回/罢废");
    if (v.broadAttest) edgeTags.push(`模糊时期见存${v.rawTime ? `·${v.rawTime}` : ""}`);
    if (v.isUndated) edgeTags.push("职事时间未载");
    if (v.fadeRight) edgeTags.push("续存至图末");
    if (isCont) edgeTags.push("同前延续");
    const tipLines = [];
    const summaryLine = buildDutySummaryLine(stat);
    if (summaryLine) tipLines.push(summaryLine);
    if (v.overflow.length) tipLines.push(`同带另有：${v.overflow.join("、")}`);
    layers.labels.push(g({
      class: `norm-duty-vein tv-vein${v.broadAttest ? " is-duty-bounded-attest" : ""}${v.isUndated ? " is-duty-undated" : ""}`,
      "data-lineage": v.lineageId,
      "data-host-lineage": v.lineageId,
      "data-duty-key": dutyKey || null,
      "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(v.lineageId) : null,
      mask: v.fadeRight ? "url(#tv-right-fade)" : null,
    }, nodes, {
      title: v.label || "职事",
      tip: `${orgName || "机构"}${spanTxt ? ` · ${spanTxt}` : ""}${edgeTags.length ? `（${edgeTags.join(" · ")}）` : ""}`,
      tipLines,
      factInspect: buildDutyVeinFact(tm, v),
      dutyHover: dutyKey ? { keys: [dutyKey] } : null,
      ...(veinBoundedRanges.length ? { boundedHover: veinBoundedRanges } : {}),
    }));
    used.add("duty");
  }

  // ── 5. 编制胶囊（方案 C · 对称圆徽印 + 同机构虚线续连 + 复置窄段瘦身去省略号 + 同机构悬停联动）
  const staffKeyOf = (hostLinId, officialId) => (hostLinId != null ? `${hostLinId}:${officialId}` : String(officialId));
  const staffStatsByKey = new Map();
  const sortedCapsForStat = [...geo.capsules].sort((a, b) => (a.t0 ?? a.span.start ?? 0) - (b.t0 ?? b.span.start ?? 0));
  for (const c of sortedCapsForStat) {
    const sk = staffKeyOf(c.host?.id, c.item.official);
    if (!staffStatsByKey.has(sk)) {
      staffStatsByKey.set(sk, { count: 0, minT: Infinity, maxT: -Infinity, orgs: [], orgSet: new Set(), quotas: [] });
    }
    const st = staffStatsByKey.get(sk);
    st.count += 1;
    const ct0 = c.t0 ?? c.span.start, ct1 = c.t1 ?? c.span.end;
    if (Number.isFinite(ct0)) st.minT = Math.min(st.minT, ct0);
    if (Number.isFinite(ct1)) st.maxT = Math.max(st.maxT, ct1);
    const orgName = c.item.org != null ? tm.titleOf(c.item.org) : "";
    if (orgName && !st.orgSet.has(orgName)) { st.orgSet.add(orgName); st.orgs.push(orgName); }
    const q = c.span.quota;
    if (q != null && q !== "" && st.quotas.at(-1) !== String(q)) st.quotas.push(String(q));
  }
  const buildStaffSummaryLines = (stat) => {
    const lines = [];
    if (stat && stat.count > 1) {
      const totalSpan = Number.isFinite(stat.minT) && Number.isFinite(stat.maxT) ? `（${fmtSpan(stat.minT, stat.maxT)}）` : "";
      lines.push(`本司共 ${stat.count} 段${totalSpan}`);
    }
    if (stat && stat.quotas.length > 1) {
      if (stat.quotas.length <= 4) {
        lines.push(`员额演变：${stat.quotas.map((q) => `${q}员`).join(" → ")}`);
      } else {
        const uniqQuotas = [...new Set(stat.quotas)];
        lines.push(`各段员额：${uniqQuotas.map((q) => `${q}员`).join(" / ")}`);
      }
    }
    return lines;
  };
  for (const sb of geo.staffBridges || []) {
    const staffKey = staffKeyOf(sb.lineageId, sb.official);
    const stat = staffStatsByKey.get(staffKey);
    if (sb.kind === "same_org") {
      const lin = lineages.get(sb.lineageId);
      const orgName = sb.org != null ? tm.titleOf(sb.org) : "";
      const gapSpan = fmtSpan(sb.t0, sb.t1);
      const bridgeNodes = [];
      for (const d of sb.paths) {
        bridgeNodes.push(
          el("path", {
            class: "tv-staff-hit",
            d,
            fill: "none",
            stroke: "transparent",
            "stroke-width": 11,
            "stroke-dasharray": "9999 0",
          }),
          el("path", {
            class: "tv-staff-bridge-line",
            d,
            fill: "none",
            stroke: sb.isClerk ? PAL.clerkStroke : PAL.staffStroke,
            "stroke-width": 1.25,
            "stroke-linecap": "round",
            "stroke-dasharray": "4 3",
            "stroke-opacity": 0.68,
          }),
        );
      }
      layers.labels.push(g({
        class: `tv-staff-bridge tv-staff-bridge-same${sb.isClerk ? " is-clerk" : ""}`,
        "data-lineage": sb.lineageId,
        "data-host-lineage": sb.lineageId,
        "data-staff-key": staffKey,
        "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(sb.lineageId) : null,
      }, bridgeNodes, {
        title: sb.title || "同职续连",
        tip: `同职续连 · ${orgName}${gapSpan ? `（跨越 ${gapSpan}）` : ""}`,
        tipLines: buildStaffSummaryLines(stat),
        entityId: sb.official,
        staff: true,
        staffHover: { keys: [staffKey] },
      }));
      used.add("staff_cont");
    }
  }
  for (const c of geo.capsules) {
    const w = c.strokeWidth ?? 10.2;
    const linecap = c.openStart || c.openEnd ? "butt" : "round";
    const staffKey = staffKeyOf(c.host?.id, c.item.official);
    const stat = staffStatsByKey.get(staffKey);
    const orgName = c.item.org != null ? tm.titleOf(c.item.org) : "";
    const spanTxt = fmtSpan(c.t0 ?? c.span.start, c.t1 ?? c.span.end);
    const hasOneCap = Boolean(c.openStart) !== Boolean(c.openEnd);
    const capX = c.openStart ? c.x1 : c.x0, capY = c.openStart ? c.yEnd : c.y;
    const capEx = c.existence || [];
    const capDur = Math.max(1e-4, (c.t1 ?? c.span.end) - (c.t0 ?? c.span.start));
    const exDur = (st) => capEx.filter((e) => e.state === st).reduce((s, e) => s + (e.end - e.start), 0);
    const isPurePossibleCap = capEx.length > 0 && exDur("certain") < 1e-4 && exDur("possible") >= capDur * 0.65 && !c.startAttested && !c.endAbolished;
    const capPresumedRanges = !isPurePossibleCap
      ? capEx.filter((e) => e.state === "presumed" || e.state === "weak").sort((a, b) => a.start - b.start)
      : [];
    const capPossibleRanges = !isPurePossibleCap && !c.bends
      ? capEx.filter((e) => e.state === "possible").sort((a, b) => a.start - b.start)
      : [];
    const isClerk = Boolean(c.isClerk);
    const cStroke = isClerk ? PAL.clerkStroke : PAL.staffStroke;
    const cFill = isClerk ? PAL.clerkFill : PAL.staffFill;
    const cText = isClerk ? PAL.clerkText : PAL.staffText;
    const cOuterRing = isClerk ? PAL.clerkOuterRing : "#4e2f4c";
    const cPossibleText = isClerk ? "#4a5d6b" : "#6d425a";
    const cBoundedWinFill = isClerk ? "#f6f9fb" : "#fcf7fa";
    const cBoundedWinStroke = isClerk ? "#7c92a2" : "#a66f8e";
    const badgeChar = isClerk ? "吏" : "官";
    const rCap = w / 2 + 0.45;
    const yTop = c.y - rCap;
    const yBot = c.y + rCap;
    const capNodes = [
      el("path", { class: "tv-staff-hit", d: c.d, fill: "none", stroke: "transparent", "stroke-width": Math.max(16, w + 6), "stroke-linecap": "round" }),
      ...(Math.abs(c.x1 - c.x0) < 2 ? [el("circle", { class: "tv-staff-hit", cx: c.x0, cy: c.y, r: 8, fill: "transparent" })] : []),
    ];

    const canUseStraightModel = !c.bends && (c.x1 - c.x0) >= 2;
    let startWinX1 = null;
    let endWinX0 = null;
    let handledRightFade = false;
    let capBodyExistence = null;

    if (canUseStraightModel) {
      const spanPx = c.x1 - c.x0;
      const hasStartWin = !c.openStart && c.startAttested && Boolean(c.startBounded) && spanPx >= 22;
      const hasEndWin = !c.openEnd && c.endAbolished && Boolean(c.endBounded) && spanPx >= 22;
      if (hasStartWin) {
        const rawX1 = c.startBounded.oneSided ? (c.x0 + 16) : x(c.startBounded.t1);
        const maxX1 = c.x1 - (hasEndWin ? 34 : 18);
        if (maxX1 >= c.x0 + 13) {
          startWinX1 = Math.max(c.x0 + 13, Math.min(maxX1, Math.min(c.x0 + 56, rawX1)));
        }
      }
      if (hasEndWin) {
        const rawX0 = c.endBounded.oneSided ? (c.x1 - 16) : x(c.endBounded.t0);
        const minX0 = startWinX1 != null ? (startWinX1 + 16) : (c.x0 + 18);
        if (minX0 <= c.x1 - 13) {
          endWinX0 = Math.min(c.x1 - 13, Math.max(minX0, Math.max(c.x1 - 56, rawX0)));
        }
      }

      const leftUnattested = !c.openStart && !c.startAttested;
      const decayStartT = capPresumedRanges.length ? Math.min(...capPresumedRanges.map((s) => s.start)) : null;
      const decayEndT = capPresumedRanges.length ? Math.max(...capPresumedRanges.map((s) => s.end)) : null;
      const hasTailDecay = Boolean(decayEndT != null && !c.endAbolished && !c.openEnd && x(decayEndT) >= c.x1 - 6);
      const rightOpenFade = !c.openEnd && !c.endAbolished && (hasTailDecay || Boolean(c.fadeRight));
      if (rightOpenFade) handledRightFade = true;

      const leftShape = startWinX1 != null ? "flat" : (c.openStart || leftUnattested) ? "open" : "round";
      const rightShape = endWinX0 != null ? "flat" : (c.openEnd || rightOpenFade) ? "open" : "round";
      const bodyX0 = startWinX1 != null ? startWinX1 : c.openStart ? c.x0 : leftUnattested ? (c.x0 - rCap) : c.x0;
      const bodyX1 = endWinX0 != null ? endWinX0 : c.openEnd ? c.x1 : rightOpenFade ? (c.x1 + rCap) : c.x1;
      const visX0 = leftShape === "round" ? (bodyX0 - rCap) : bodyX0;
      const visX1 = rightShape === "round" ? (bodyX1 + rCap) : bodyX1;
      const visW = Math.max(1, visX1 - visX0);

      // 已由方案 B 起始浅窗覆盖的 possible 区间不再重复淡化
      const residualPossible = capPossibleRanges
        .map((seg) => [Math.max(visX0, x(seg.start)), Math.min(visX1, x(seg.end))])
        .filter(([a, b]) => b - a >= 5);
      const decayX0 = decayStartT != null ? Math.max(visX0, Math.min(visX1, x(decayStartT))) : null;
      const weakSeg = capPresumedRanges.find((s) => s.state === "weak");
      const weakX0 = weakSeg ? Math.max(visX0, Math.min(visX1, x(weakSeg.start))) : null;

      if (isPurePossibleCap || leftUnattested || rightOpenFade || residualPossible.length || capPresumedRanges.length) {
        used.add("fuzzy_fade");
      }
      if (capPresumedRanges.length) {
        capBodyExistence = capPresumedRanges.some((s) => s.state === "presumed") ? "presumed" : "weak";
      } else if (isPurePossibleCap || residualPossible.length) {
        capBodyExistence = "possible";
      }

      const needsGradient = isPurePossibleCap || leftUnattested || rightOpenFade || residualPossible.length > 0 || capPresumedRanges.length > 0;
      let bodyFillAttr = cFill;
      let bodyStrokeAttr = cStroke;

      if (needsGradient && visW > 1) {
        const fadeInW = leftUnattested ? Math.min(24, Math.max(9, visW * 0.15)) : 0;
        const fadeOutW = (c.fadeRight && !hasTailDecay) ? Math.min(26, Math.max(10, visW * 0.18)) : 0;
        const leftRamp = (px) => (fadeInW > 0 ? Math.max(0, Math.min(1, (px - visX0) / fadeInW)) : 1);
        const rightRamp = (px) => (fadeOutW > 0 ? Math.max(0, Math.min(1, (visX1 - px) / fadeOutW)) : 1);

        const stateAlpha = (px) => {
          if (isPurePossibleCap) return { f: 0.78, s: 0.70 };
          if (capPresumedRanges.length && decayX0 != null && px >= decayX0 - 0.5) {
            if (hasTailDecay) {
              const decaySpan = Math.max(1, visX1 - decayX0);
              const t = Math.max(0, Math.min(1, (px - decayX0) / decaySpan));
              const attestedAtLeft = Boolean(c.openStart || c.startAttested);
              const startF = (decayX0 <= visX0 + 2 && !attestedAtLeft) ? 0.62 : 0.98;
              const startS = (decayX0 <= visX0 + 2 && !attestedAtLeft) ? 0.58 : 0.96;
              if (weakSeg) {
                const endF = 0.06, endS = 0.14;
                const midT = (weakX0 != null && weakX0 > decayX0 + 6 && weakX0 < visX1 - 6)
                  ? (weakX0 - decayX0) / decaySpan
                  : 0.52;
                if (t <= midT) {
                  const u = midT > 0 ? t / midT : 1;
                  return { f: startF + (0.48 - startF) * u, s: startS + (0.46 - startS) * u };
                }
                const u = midT < 1 ? (t - midT) / (1 - midT) : 1;
                return { f: 0.48 + (endF - 0.48) * u, s: 0.46 + (endS - 0.46) * u };
              }
              return { f: startF + (0.26 - startF) * t, s: startS + (0.34 - startS) * t };
            }
            const inSeg = capPresumedRanges.find((seg) => px >= x(seg.start) - 0.5 && px <= x(seg.end) + 0.5);
            if (inSeg) return inSeg.state === "weak" ? { f: 0.24, s: 0.28 } : { f: 0.54, s: 0.52 };
          }
          for (const [pa, pb] of residualPossible) {
            if (px >= pa - 0.5 && px <= pb + 0.5) return { f: 0.78, s: 0.70 };
          }
          return { f: 1.0, s: 1.0 };
        };

        const rawPts = [visX0, visX1];
        if (fadeInW > 0) rawPts.push(visX0 + fadeInW);
        if (fadeOutW > 0) rawPts.push(visX1 - fadeOutW);
        for (const [pa, pb] of residualPossible) {
          rawPts.push(pa, Math.max(visX0, pa - 7), Math.min(visX1, pa + 7), Math.max(visX0, pb - 7), pb, Math.min(visX1, pb + 7));
        }
        if (decayX0 != null) rawPts.push(Math.max(visX0, decayX0 - 4), decayX0);
        if (weakX0 != null) rawPts.push(weakX0);
        if (!hasTailDecay) {
          for (const seg of capPresumedRanges) {
            const sa = x(seg.start), sb = x(seg.end);
            rawPts.push(Math.max(visX0, sa - 6), sa, Math.min(visX1, sa + 6), Math.max(visX0, sb - 6), sb, Math.min(visX1, sb + 6));
          }
        }
        const pts = [...new Set(rawPts.map((p) => Math.max(visX0, Math.min(visX1, p))).map((p) => Math.round(p * 10) / 10))].sort((a, b) => a - b);
        const fStops = [];
        const sStops = [];
        for (const px of pts) {
          const off = (px - visX0) / visW;
          const lr = leftRamp(px);
          const rr = rightRamp(px);
          const st = stateAlpha(px);
          fStops.push({ offset: off, color: cFill, opacity: lr * st.f * rr });
          sStops.push({ offset: off, color: cStroke, opacity: lr * st.s * rr });
        }
        const fgId = "tv-cap-fg-" + extraDefs.length;
        extraDefs.push(makeHorizGradientDef(fgId, visX0, visX1, fStops));
        const sgId = "tv-cap-sg-" + extraDefs.length;
        extraDefs.push(makeHorizGradientDef(sgId, visX0, visX1, sStops));
        bodyFillAttr = `url(#${fgId})`;
        bodyStrokeAttr = `url(#${sgId})`;
      }

      const rightArc = rightShape === "round" ? `A${rCap},${rCap} 0 0 1 ${bodyX1},${yBot}` : `L${bodyX1},${yBot}`;
      const leftArc = leftShape === "round" ? `A${rCap},${rCap} 0 0 1 ${bodyX0},${yTop} Z` : "Z";
      const fillD = `M${bodyX0},${yTop} L${bodyX1},${yTop} ${rightArc} L${bodyX0},${yBot} ${leftArc}`;
      let strokeD;
      if (leftShape === "round" && rightShape === "round") {
        strokeD = fillD;
      } else if (leftShape === "round") {
        strokeD = `M${bodyX1},${yTop} L${bodyX0},${yTop} A${rCap},${rCap} 0 0 0 ${bodyX0},${yBot} L${bodyX1},${yBot}`;
      } else if (rightShape === "round") {
        strokeD = `M${bodyX0},${yTop} L${bodyX1},${yTop} A${rCap},${rCap} 0 0 1 ${bodyX1},${yBot} L${bodyX0},${yBot}`;
      } else {
        strokeD = `M${bodyX0},${yTop} L${bodyX1},${yTop} M${bodyX0},${yBot} L${bodyX1},${yBot}`;
      }

      // 1) 主体色带（单条连续填充 + 边线，零蚂蚁虚线、零硬切竖墙）
      capNodes.push(
        el("path", {
          class: `tv-staff-body-fill${isPurePossibleCap ? " tv-staff-faded" : ""}`,
          d: fillD,
          fill: bodyFillAttr,
          stroke: "none",
          "data-existence": capBodyExistence,
        }),
        el("path", {
          class: `tv-staff-border${isPurePossibleCap ? " tv-staff-faded" : ""}`,
          d: strokeD,
          fill: "none",
          stroke: bodyStrokeAttr,
          "stroke-width": 1.05,
          "data-existence": capBodyExistence,
        }),
      );
      // 末次确载点微圆标（仅在底边轻点提示衰减起点，不画打断色带的硬竖线）
      if (hasTailDecay && decayX0 != null && decayX0 > visX0 + 18 && decayX0 < visX1 - 18) {
        capNodes.push(el("circle", {
          class: "tv-staff-decay-anchor",
          cx: decayX0, cy: yBot, r: 1.45,
          fill: cStroke, "fill-opacity": 0.55,
          "pointer-events": "none",
        }));
      }

      // 2) 方案 B · 起始模糊区间浅窗端帽（实段 + 浅梅/浅灰虚边设窗）
      if (startWinX1 != null) {
        const swD = `M${c.x0},${yTop} L${startWinX1},${yTop} L${startWinX1},${yBot} L${c.x0},${yBot} A${rCap},${rCap} 0 0 1 ${c.x0},${yTop} Z`;
        capNodes.push(
          el("path", {
            class: "tv-bounded-window tv-bounded-window-start",
            d: swD,
            fill: cBoundedWinFill,
            stroke: cBoundedWinStroke,
            "stroke-width": 1.0,
            "stroke-dasharray": "2.4 1.6",
          }),
          el("line", {
            x1: startWinX1, y1: yTop, x2: startWinX1, y2: yBot,
            stroke: cStroke, "stroke-width": 0.85, "stroke-opacity": 0.42,
            "pointer-events": "none",
          }),
        );
      }

      // 3) 方案 B · 终止模糊区间浅窗端帽（实段 + 浅朱砂虚边罢窗）
      if (endWinX0 != null) {
        const ewD = `M${endWinX0},${yTop} L${c.x1},${yTop} A${rCap},${rCap} 0 0 1 ${c.x1},${yBot} L${endWinX0},${yBot} Z`;
        capNodes.push(
          el("path", {
            class: "tv-bounded-window tv-bounded-window-stop",
            d: ewD,
            fill: "#fdf1ef",
            stroke: PAL.stop,
            "stroke-width": 1.0,
            "stroke-dasharray": "2.4 1.6",
          }),
          el("line", {
            x1: endWinX0, y1: yTop, x2: endWinX0, y2: yBot,
            stroke: PAL.stop, "stroke-width": 0.85, "stroke-opacity": 0.4,
            "pointer-events": "none",
          }),
        );
      }
    } else {
      // 弯折胶囊或极短点锚：延续厚描边几何，并对其中的推定续存段使用连续渐变淡化
      let bStrokeAttr = cStroke;
      let bFillAttr = cFill;
      if (isPurePossibleCap || capPresumedRanges.length) {
        used.add("fuzzy_fade");
        capBodyExistence = capPresumedRanges.length
          ? (capPresumedRanges.some((s) => s.state === "presumed") ? "presumed" : "weak")
          : "possible";
        if (c.x1 - c.x0 > 2 && capPresumedRanges.length) {
          const bx0 = c.x0 - (c.openStart ? 0 : rCap);
          const bx1 = c.x1 + (c.openEnd ? 0 : rCap);
          const d0 = Math.max(bx0, x(capPresumedRanges[0].start));
          const span = Math.max(1, bx1 - bx0);
          const t0 = Math.max(0, Math.min(0.95, (d0 - bx0) / span));
          const endOp = capPresumedRanges.some((s) => s.state === "weak") ? 0.18 : 0.38;
          const sgId = "tv-bcap-sg-" + extraDefs.length;
          extraDefs.push(makeHorizGradientDef(sgId, bx0, bx1, [
            { offset: 0, color: cStroke, opacity: 1 },
            { offset: t0, color: cStroke, opacity: 1 },
            { offset: 1, color: cStroke, opacity: endOp },
          ]));
          const fgId = "tv-bcap-fg-" + extraDefs.length;
          extraDefs.push(makeHorizGradientDef(fgId, bx0, bx1, [
            { offset: 0, color: cFill, opacity: 1 },
            { offset: t0, color: cFill, opacity: 1 },
            { offset: 1, color: cFill, opacity: endOp },
          ]));
          bStrokeAttr = `url(#${sgId})`;
          bFillAttr = `url(#${fgId})`;
        }
      }
      capNodes.push(
        el("path", { class: "tv-staff-border", d: c.d, fill: "none", stroke: bStrokeAttr, "stroke-width": w + 2, "stroke-linecap": linecap, "stroke-opacity": isPurePossibleCap ? 0.72 : null, "data-existence": capBodyExistence }),
        ...(hasOneCap ? [el("circle", { class: "tv-staff-border", cx: capX, cy: capY, r: w / 2 + 1, fill: bStrokeAttr })] : []),
        el("path", { class: "tv-staff-fill", d: c.d, fill: "none", stroke: bFillAttr, "stroke-width": w, "stroke-linecap": linecap, "stroke-opacity": isPurePossibleCap ? 0.8 : null }),
        ...(hasOneCap ? [el("circle", { class: "tv-staff-fill", cx: capX, cy: capY, r: w / 2, fill: bFillAttr })] : []),
      );
    }
    const nodes = capNodes;
    const capBoundedRanges = [];
    // #18 增置起徽：确切用实双环「官/吏」；bounded 区间模糊用方案 B 浅窗居中虚外环「官/吏」
    if (!c.openStart && c.startAttested) {
      if (c.startBounded) {
        used.add("bounded");
        capBoundedRanges.push({ ...c.startBounded, label: c.startBounded.rawTime || `${c.startBounded.t0}–${c.startBounded.t1}`, kind: "start" });
        const startBadgeX = startWinX1 != null
          ? Math.max(c.x0 + 0.5, Math.min(startWinX1 - 6.5, ((c.x0 - rCap * 0.4) + startWinX1) / 2))
          : (c.x0 + 0.5);
        nodes.push(
          el("circle", { class: "tv-staff-start-bounded", cx: startBadgeX, cy: c.y, r: 5.9, fill: "#fcfaf5", stroke: cStroke, "stroke-width": 1.1, "stroke-dasharray": "2.2 1.3" }),
          el("circle", { cx: startBadgeX, cy: c.y, r: 3.9, fill: cStroke, "fill-opacity": 0.92 }),
          el("text", { x: startBadgeX, y: c.y + 2.0, "text-anchor": "middle", "font-size": 5.3, fill: "#fff", "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
        );
      } else {
        nodes.push(
          el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 6.1, fill: "#fcfaf5", stroke: cOuterRing, "stroke-width": 1.35 }),
          el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 4.3, fill: cStroke }),
          el("text", { x: c.x0 + 0.5, y: c.y + 2.2, "text-anchor": "middle", "font-size": 5.6, fill: "#fff", "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
        );
      }
    } else if (!c.openStart) {
      // 起年未载 / 既存胶囊：左端自然淡入，内嵌单实心圆「官/吏」身份标（与 #18 双环「官/吏」增置起徽区分）
      const idX = c.x0 + 2.0;
      nodes.push(
        el("circle", { cx: idX, cy: c.y, r: 4.5, fill: cStroke, "fill-opacity": isPurePossibleCap ? 0.78 : 0.92 }),
        el("text", { x: idX, y: c.y + 2.3, "text-anchor": "middle", "font-size": 5.7, fill: "#fff", "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
      );
    }
    // #19 省罢止徽：确切用实红圆白 ×；bounded 区间模糊用方案 B 浅朱砂虚边罢窗 + 居中空心红环 ×
    if (!c.openEnd && c.endAbolished) {
      const ex = c.x1 - 0.5;
      const ey = c.yEnd ?? c.y;
      if (c.endBounded) {
        used.add("bounded");
        capBoundedRanges.push({ ...c.endBounded, label: c.endBounded.rawTime || `${c.endBounded.t0}–${c.endBounded.t1}`, kind: "stop" });
        const stopBadgeX = endWinX0 != null
          ? Math.min(c.x1 - 0.5, Math.max(endWinX0 + 6.2, (endWinX0 + (c.x1 + rCap * 0.4)) / 2))
          : ex;
        nodes.push(
          el("circle", { class: "tv-staff-stop-bounded", cx: stopBadgeX, cy: ey, r: 4.7, fill: "#fcfaf5", stroke: PAL.stop, "stroke-width": 1.15 }),
          el("path", { d: `M${stopBadgeX - 1.85},${ey - 1.85} L${stopBadgeX + 1.85},${ey + 1.85} M${stopBadgeX + 1.85},${ey - 1.85} L${stopBadgeX - 1.85},${ey + 1.85}`, fill: "none", stroke: PAL.stop, "stroke-width": 1.25, "stroke-linecap": "round" }),
        );
      } else {
        nodes.push(
          el("circle", { cx: ex, cy: ey, r: 4.5, fill: PAL.stop }),
          el("path", { d: `M${ex - 1.9},${ey - 1.9} L${ex + 1.9},${ey + 1.9} M${ex + 1.9},${ey - 1.9} L${ex - 1.9},${ey + 1.9}`, fill: "none", stroke: "#fff", "stroke-width": 1.25, "stroke-linecap": "round" }),
        );
      }
    }
    let capAvail = Math.max(0, c.labelAvail ?? (c.x1 - c.x0 - 12));
    let capLabelX = c.labelX ?? ((c.x0 + c.x1) / 2 + 3);
    if (startWinX1 != null || endWinX0 != null) {
      const effL = startWinX1 != null ? (startWinX1 + 4) : (c.x0 + (c.openStart ? 1.5 : (c.startAttested ? 7.4 : 6.4)));
      const effR = endWinX0 != null ? (endWinX0 - 4) : (c.x1 - (c.openEnd ? 1.5 : (c.fadeRight ? 22 : (c.endAbolished ? 7.0 : -1.5))));
      capAvail = Math.max(0, Math.min(capAvail, effR - effL - 1));
      capLabelX = (effL + effR) / 2;
    }
    const quotaSuffix = c.span.quota ? ` ${c.span.quota}员` : "";
    const quotaOnly = c.span.quota ? `${c.span.quota}员` : "";
    const fullCapText = `${c.item.title}${quotaSuffix}`;
    const capBaseFs = Math.min(9, Math.max(7.4, Math.floor((w - 0.6) * 20) / 20));
    const capMinFs = 6.6;
    const fitShort = (txt) => {
      if (!txt || !(capAvail > 4)) return { text: "", fs: capBaseFs };
      const w0 = tw(txt, capBaseFs);
      const fs = w0 > capAvail && w0 > 0
        ? Math.max(capMinFs, Math.floor((capBaseFs * ((capAvail - 0.5) / w0)) * 20) / 20)
        : capBaseFs;
      if (tw(txt, fs) <= capAvail + 1.5) return { text: txt, fs };
      return { text: clip(txt, fs, capAvail, tw), fs };
    };
    let capFs = capBaseFs;
    let label = "";
    if (c.labelCompact) {
      // 方案 C · 同机构虚线串起的窄段：优先干爽显示员额（1员 / 3员）；无员额时保留 2 字简称，避免留空白胶囊
      if (quotaOnly) {
        const fitted = fitShort(quotaOnly);
        label = fitted.text;
        capFs = fitted.fs;
      } else if (capAvail >= 11) {
        const stem = String(c.item.title || "").slice(0, capAvail >= 16 ? 2 : 1);
        const fitted = fitShort(stem);
        label = fitted.text;
        capFs = fitted.fs;
      }
    } else {
      const fullCapW = tw(fullCapText, capBaseFs);
      capFs = fullCapW > capAvail && fullCapW > 0
        ? Math.max(7.2, Math.floor((capBaseFs * ((capAvail - 0.5) / fullCapW)) * 20) / 20)
        : capBaseFs;
      label = clip(fullCapText, capFs, capAvail, tw);
      if (quotaSuffix && label !== fullCapText) {
        const qW = tw(quotaSuffix, capFs);
        const titleBudget = capAvail - qW;
        const clippedTitle = titleBudget > capFs * 2.2 ? clip(c.item.title, capFs, titleBudget, tw) : "";
        if (clippedTitle) label = `${clippedTitle}${quotaSuffix}`;
      }
      // 极窄首段若放不下「官名 + 省略号」，有员额必退回显示「N员」，无员额退回 1-2 字简称，绝不留空壳胶囊
      if (!label && quotaOnly) {
        const fitted = fitShort(quotaOnly);
        label = fitted.text;
        capFs = fitted.fs;
      } else if (!label && capAvail >= 11) {
        const stem = String(c.item.title || "").slice(0, capAvail >= 16 ? 2 : 1);
        const fitted = fitShort(stem);
        label = fitted.text;
        capFs = fitted.fs;
      }
    }
    if (label) nodes.push(el("text", { class: "tv-staff-label", x: capLabelX, y: (c.labelY ?? c.y) + capFs * 0.35, "text-anchor": "middle", "font-size": capFs, fill: isPurePossibleCap ? cPossibleText : cText, "font-family": FONT }, { text: label }));
    const stateTags = [];
    if (isClerk) stateTags.push("吏员");
    if (c.startAttested) stateTags.push(c.startBounded ? `增置·${c.startBounded.rawTime || `${c.startBounded.t0}–${c.startBounded.t1}`}` : "增置");
    if (c.endAbolished) stateTags.push(c.endBounded ? `省罢·${c.endBounded.rawTime || `${c.endBounded.t0}–${c.endBounded.t1}`}` : "省罢");
    if (isPurePossibleCap) stateTags.push("模糊时期见存");
    else if (capPresumedRanges.length) stateTags.push("含推定续存段");
    if (c.fadeRight) stateTags.push("续存至图末");
    if (c.labelCompact) stateTags.push("同职续连");
    const tipLines = buildStaffSummaryLines(stat);
    layers.labels.push(g({
      class: `tv-staff${isClerk ? " is-clerk" : ""}${isPurePossibleCap ? " is-staff-possible" : ""}`,
      "data-entity-id": c.item.official,
      "data-staff-key": staffKey,
      "data-host-lineage": c.host?.id ?? null,
      "data-gather-unit": c.host && c.host.role !== "root" && c.host.role !== "frame" ? String(c.host.id) : null,
      mask: (c.fadeRight && !handledRightFade) ? "url(#tv-right-fade)" : null,
    }, nodes, {
      title: `${c.item.title}${c.span.quota ? ` · ${c.span.quota}员` : ""}`,
      tip: `${orgName || "机构"}${spanTxt ? ` · ${spanTxt}` : ""}${stateTags.length ? `（${stateTags.join(" · ")}）` : ""}`,
      tipLines,
      entityId: c.item.official,
      staff: true,
      factInspect: buildStaffCapsuleFact(tm, c, { part: "body" }),
      staffHover: { keys: [staffKey] },
      ...(capBoundedRanges.length ? { boundedHover: capBoundedRanges } : {}),
    }));
    used.add(isClerk ? "clerk" : "staff");
  }

  // ── 6. 跨谱系 Flow 流带（严格对齐 fig05 视觉编码：#10 上下双向实色同体并入、#05 实色敞口析出、#07/#12 实色端对端拆合、#11 部分并入）
  const seenPortInnerEdges = new Set();
  for (const rb of geo.ribbons) {
    const rbUnits = ribbonUnits(rb).join(",") || null;
    if (rb.kind === "port_flow") {
      const { xs, xe, sTop, sBot, tTop, tBot, flowSubtype } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      const topD = sCurveD(xs, sTop, xe, tTop);
      const botD = sCurveD(xs, sBot, xe, tBot);
      const fillPath = `M${xs - 0.6},${sTop} L${xs},${sTop} ${topD} L${xe + 0.6},${tTop} L${xe + 0.6},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, xs, sBot)} L${xs - 0.6},${sBot} Z`;
      const srcName = rb.tr.sourceEntity != null ? tm.titleOf(rb.tr.sourceEntity) : "";
      const tgtName = rb.tr.targetEntity != null ? tm.titleOf(rb.tr.targetEntity) : "";
      const tipText = rb.tr.text
        ? `${rb.tr.label} ${srcName && tgtName ? `${srcName} → ${tgtName}：` : ""}${rb.tr.text}`
        : `${rb.tr.label} ${srcName} → ${tgtName}`;
      const rbNodes = [el("path", { d: fillPath, fill: bodyFill, stroke: "none" })];
      const pushPortEdge = (sy, ty, segD, fadeL, fadeR) => {
        const isInner = Boolean(fadeL || fadeR);
        if (isInner) {
          const ek = `${xs.toFixed(1)},${sy.toFixed(1)}->${xe.toFixed(1)},${ty.toFixed(1)}`;
          if (seenPortInnerEdges.has(ek)) return;
          seenPortInnerEdges.add(ek);
        }
        rbNodes.push(el("path", {
          class: isInner ? "tv-ribbon-edge tv-ribbon-inner-edge" : "tv-ribbon-edge",
          d: `M${xs},${sy} ${segD}`,
          fill: "none",
          stroke: ribbonEdgeStrokeOf(xs, xe, fadeL, fadeR),
          "stroke-width": isInner ? 0.88 : 0.96,
          "stroke-linecap": "round",
        }));
      };
      pushPortEdge(sTop, tTop, topD, Boolean(rb.sTopInternal), Boolean(rb.tTopInternal));
      pushPortEdge(sBot, tBot, botD, Boolean(rb.sBotInternal), Boolean(rb.tBotInternal));
      layers.ribbons.push(g({ class: `tv-ribbon tv-port-flow tv-${flowSubtype || "flow"}`, "data-ribbon-units": rbUnits }, rbNodes, { tip: tipText, factInspect: buildRibbonFact(tm, rb) }));
      used.add("merge");
    } else if (rb.kind === "merge_fusion") {
      const { xs, xe, cuspX, sTop, sBot, yOld, yNew, fromBelow = true } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      let topD, botD, fillPath, topEnd, botEnd;
      if (fromBelow) {
        topEnd = [cuspX, yOld];
        botEnd = [xe, yNew];
        topD = sCurveD(xs, sTop, cuspX, yOld);
        botD = sCurveD(xs, sBot, xe, yNew);
        const coverY = Math.min(yOld, yNew) - 1.5;
        fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} L${cuspX},${coverY} L${xe + 0.8},${coverY} L${xe + 0.8},${yNew} L${xe},${yNew} ${sCurveD(xe, yNew, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      } else {
        topEnd = [xe, yNew];
        botEnd = [cuspX, yOld];
        topD = sCurveD(xs, sTop, xe, yNew);
        botD = sCurveD(xs, sBot, cuspX, yOld);
        const coverY = Math.max(yOld, yNew) + 1.5;
        fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} L${xe + 0.8},${yNew} L${xe + 0.8},${coverY} L${cuspX},${coverY} L${cuspX},${yOld} ${sCurveD(cuspX, yOld, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      }
      void topEnd; void botEnd;
      layers.ribbons.push(g({ class: "tv-ribbon tv-merge_into tv-merge-fusion", "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}（并入加厚）${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "split_fusion") {
      const { xs, xe, cuspX, yOld, yNew, tTop, tBot, toBelow = true } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      const topStart = rb.pTop || (toBelow ? [cuspX, yOld] : [xs, yNew]);
      const botStart = rb.pBot || (toBelow ? [xs, yNew] : [cuspX, yOld]);
      const topD = sCurveD(topStart[0], topStart[1], xe, tTop);
      const botD = sCurveD(botStart[0], botStart[1], xe, tBot);
      const coverY = rb.coverY ?? (toBelow ? (Math.min(yOld, yNew) - 1.5) : (Math.max(yOld, yNew) + 1.5));
      const fillPath = toBelow
        ? `M${botStart[0] - 0.8},${botStart[1]} L${botStart[0]},${botStart[1]} L${botStart[0]},${coverY} L${topStart[0]},${coverY} L${topStart[0]},${topStart[1]} ${topD} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, botStart[0], botStart[1])} Z`
        : `M${topStart[0] - 0.8},${topStart[1]} L${topStart[0]},${topStart[1]} L${topStart[0]},${coverY} L${botStart[0]},${coverY} L${botStart[0]},${botStart[1]} ${botD} L${xe + 0.8},${tBot} L${xe + 0.8},${tTop} L${xe},${tTop} ${sCurveD(xe, tTop, topStart[0], topStart[1])} Z`;
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out tv-split-fusion", "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${topStart[0]},${topStart[1]} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${botStart[0]},${botStart[1]} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${rb.tr.text || `${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}`}` }));
      used.add("merge");
    } else if (rb.kind === "merge_into" || rb.kind === "merge_partial") {
      const { xs, xe, sTop, sBot, yEdge, fromBelow } = rb;
      const mouth = Math.min(22, Math.max(12, (xe - xs) * 0.58));
      const landL = rb.landL ?? (xe - mouth);
      const landR = rb.landR ?? xe;
      const yL = rb.yEdgeL ?? yEdge;
      const yR = rb.yEdgeR ?? yEdge;
      const landTop = fromBelow ? landL : landR;
      const landBot = fromBelow ? landR : landL;
      const yTop = fromBelow ? yL : yR;
      const yBot = fromBelow ? yR : yL;
      const topD = sCurveD(xs, sTop, landTop, yTop);
      const botD = sCurveD(xs, sBot, landBot, yBot);
      const isPartial = rb.kind === "merge_partial";
      const bodyFill = ribbonBodyFillOf(rb);
      const inset = fromBelow ? -1.5 : 1.5;
      const samples = rb.edgeSamples || [[landL, yL], [landR, yR]];
      const orderedSamples = fromBelow ? samples : [...samples].reverse();
      const capPoly = orderedSamples.map(([px, py]) => `L${px},${py + inset}`).join(" ");
      const fill = isPartial
        ? `M${xs},${sTop} ${topD} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} Z`
        : `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} ${capPoly} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}`, "data-ribbon-units": rbUnits }, [
        el("path", { d: fill, fill: isPartial ? (fromBelow ? "url(#tv-flow-up)" : "url(#tv-flow-down)") : bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": isPartial ? 0.95 : 1.05, "stroke-dasharray": isPartial ? "3 2" : null }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": isPartial ? 0.95 : 1.05, "stroke-dasharray": isPartial ? "3 2" : null }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "split_out") {
      const { xs, xe, tTop, tBot, yEdge, toBelow } = rb;
      const mouth = Math.min(22, Math.max(12, (xe - xs) * 0.58));
      const depL = rb.depL ?? xs;
      const depR = rb.depR ?? (xs + mouth);
      const yL = rb.yEdgeL ?? yEdge;
      const yR = rb.yEdgeR ?? yEdge;
      const depTop = toBelow ? depR : depL;
      const depBot = toBelow ? depL : depR;
      const yTop = toBelow ? yR : yL;
      const yBot = toBelow ? yL : yR;
      const topD = sCurveD(depTop, yTop, xe, tTop);
      const botD = sCurveD(depBot, yBot, xe, tBot);
      const flowFill = toBelow ? "url(#tv-flow-down)" : "url(#tv-flow-up)";
      const samples = rb.edgeSamples || [[depL, yL], [depR, yR]];
      const orderedSamples = toBelow ? samples : [...samples].reverse();
      const capPoly = orderedSamples.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px},${py}`).join(" ");
      const fill = `${capPoly} L${depTop},${yTop} ${topD} L${xe},${tTop} L${xe},${tBot} ${sCurveD(xe, tBot, depBot, yBot)} Z`;
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out", "data-ribbon-units": rbUnits }, [
        el("path", { d: fill, fill: flowFill, stroke: "none" }),
        el("path", { d: `M${depTop},${yTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${depBot},${yBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "merge_synth" || rb.kind === "split_whole") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      const upper = sCurveD(xs, sTop, xe, tTop);
      const lower = sCurveD(xe, tBot, xs, sBot);
      const fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${upper} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${lower} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}`, "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: ribbonBodyFillOf(rb), stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${upper} M${xe},${tBot} ${lower}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}` }));
      used.add("merge");
    } else if (rb.kind === "reorg_bundle") {
      const nodes = [];
      for (const st of [...rb.incoming, ...rb.outgoing]) {
        const up = sCurveD(st.xs, st.sTop, st.xe, st.tTop);
        const lo = sCurveD(st.xe, st.tBot, st.xs, st.sBot);
        nodes.push(
          el("path", { d: `M${st.xs},${st.sTop} ${up} L${st.xe},${st.tBot} ${lo} Z`, fill: "url(#tv-reorg-grad)", "fill-opacity": 0.86, stroke: "none" }),
          el("path", { d: `M${st.xs},${st.sTop} ${up}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.9, "stroke-dasharray": "2.8 2.0" }),
          el("path", { d: `M${st.xs},${st.sBot} ${sCurveD(st.xs, st.sBot, st.xe, st.tBot)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.9, "stroke-dasharray": "2.8 2.0" }),
        );
      }
      const w = rb.waist;
      nodes.push(
        el("rect", {
          x: w.x, y: w.y, width: w.w, height: w.h, rx: 4.5, ry: 4.5,
          fill: "#fbfaf5", stroke: PAL.reorgStroke, "stroke-width": 1.05, "stroke-dasharray": "2.8 1.8",
        }),
        el("text", { x: w.cx, y: w.cy - 2.5, "text-anchor": "middle", "font-size": 8.4, fill: PAL.frameInk, "font-family": FONT, "pointer-events": "none" }, { text: "改" }),
        el("text", { x: w.cx, y: w.cy + 8.5, "text-anchor": "middle", "font-size": 8.4, fill: PAL.frameInk, "font-family": FONT, "pointer-events": "none" }, { text: "置" }),
      );
      const srcStr = (rb.tr.sourceNames || []).join("、");
      const tgtStr = (rb.tr.targetNames || []).join("、");
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize tv-reorg-bundle", "data-ribbon-units": rbUnits }, nodes, {
        tip: `${rb.tr.label} 整体改置：${srcStr} → ${tgtStr}`,
      }));
      used.add("reorganize");
    } else if (rb.kind === "reorganize") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize", "data-ribbon-units": rbUnits }, [
        el("path", { d: `M${xs},${sTop} ${sCurveD(xs, sTop, xe, tTop)} L${xe},${tBot} ${sCurveD(xe, tBot, xs, sBot)} Z`, fill: "url(#tv-reorg-grad)", stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${sCurveD(xs, sTop, xe, tTop)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.95, "stroke-dasharray": "3 2.2" }),
        el("path", { d: `M${xs},${sBot} ${sCurveD(xs, sBot, xe, tBot)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.95, "stroke-dasharray": "3 2.2" }),
      ], { tip: `${rb.tr.label} 改置：${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}` }));
      used.add("reorganize");
    } else {
      const d = `M${rb.xs},${rb.sy} ${sCurveD(rb.xs, rb.sy, rb.xe, rb.ty)}`;
      const isDuty = rb.kind === "duty" || rb.kind === "duty_shared";
      const color = isDuty ? PAL.duty : PAL.bridge;
      const dutyKey = isDuty ? String(rb.tr?.dutyName || "").trim() : "";
      const children = [
        ...(isDuty ? [el("path", {
          class: "tv-duty-hit",
          d,
          fill: "none",
          stroke: "transparent",
          "stroke-width": 11,
          "stroke-linecap": "round",
        })] : []),
        el("path", {
          class: isDuty ? "tv-duty-line" : null,
          d,
          fill: "none",
          stroke: color,
          "stroke-width": isDuty ? 1.5 : 1.0,
          "stroke-linecap": isDuty ? "round" : null,
          "stroke-dasharray": rb.kind === "duty_shared" ? "3.2 2.2" : (!isDuty ? "3 2.4" : null),
          "marker-end": isDuty && rb.isVeinFlow ? null : (isDuty ? "url(#tv-arrow-duty)" : "url(#tv-arrow)"),
        }),
      ];
      if (isDuty && rb.isVeinFlow) {
        const u = Number.isFinite(rb.arrowU) ? rb.arrowU : 0.5;
        const v = 1 - u;
        const dx = rb.xe - rb.xs;
        const cx = rb.xs + u * dx;
        const cy = v * v * v * rb.sy + 3 * v * v * u * rb.sy + 3 * v * u * u * rb.ty + u * u * u * rb.ty;
        const dy = 6 * v * u * (rb.ty - rb.sy);
        const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        children.push(el("polygon", {
          class: "tv-duty-arrow",
          points: "-3.6,-2.7 3.8,0 -3.6,2.7",
          fill: color,
          transform: `translate(${cx.toFixed(2)},${cy.toFixed(2)}) rotate(${deg.toFixed(1)})`,
        }));
      }
      const srcName = tm.titleOf(rb.tr.sourceEntity);
      const tgtName = tm.titleOf(rb.tr.targetEntity);
      const dutyStat = dutyKey ? dutyStatsByKey.get(dutyKey) : null;
      const summaryLine = buildDutySummaryLine(dutyStat);
      const kindTitle = rb.kind === "duty_shared" ? "职事共掌" : "职事移交";
      layers.ribbons.push(g({
        class: `tv-connector tv-${rb.kind}`,
        "data-ribbon-units": rbUnits,
        "data-duty-key": dutyKey || null,
      }, children, isDuty ? {
        title: dutyKey ? `${kindTitle} · ${dutyKey}` : kindTitle,
        tip: `${rb.tr.label} · ${srcName} → ${tgtName}${rb.tr.text ? `：${rb.tr.text}` : ""}`,
        tipLines: summaryLine ? [summaryLine] : [],
        dutyHover: dutyKey ? { keys: [dutyKey] } : null,
      } : {
        tip: `${rb.tr.label} ${srcName} → ${tgtName}${rb.tr.text ? `：${rb.tr.text}` : ""}`,
      }));
      used.add(isDuty ? "duty" : "link");
    }
  }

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

  // ── 7b. 多下级机构原位 Context 细带层（宋韵叠卡总览、微型拓扑端口微标、原位单簇凹盘、汝窑青外部承接框与泛期网格）
  if (geo.contextLayout && (geo.contextLayout.items.length || geo.contextLayout.clusterTracks?.length || geo.contextLayout.broadChipBlock)) {
    const ctx = geo.contextLayout;
    const isThin = Boolean(ctx.isCompressed ?? ctx.hasSubFocus);

    // ── 7b-0. 叠卡分流总览：右侧青绿外部承接上级框（PAL.frameL1 汝窑淡石青）与等高无缝衔接改隶通道
    // 统一渲染单个无缝延续流带：左端紧贴实条右端 (sx, sy0..sy1)，等高滑入右框内延续条 (barX0..barX1, by0..by1)，零掐腰台阶、零双竖缝。
    const pushSeamlessOutflow = ({ sx, sy0, sy1, barX0, barX1, by0, by1, label, isClusterStack = false }) => {
      const barH = Math.max(8, by1 - by0);
      const barW = Math.max(18, barX1 - barX0);
      const isLevel = Math.abs(sy0 - by0) < 0.8 && Math.abs(sy1 - by1) < 0.8;
      const topCurve = isLevel ? `L${barX0},${by0}` : sCurveD(sx, sy0, barX0, by0);
      const botCurve = isLevel ? `L${sx},${sy1}` : sCurveD(barX0, by1, sx, sy1);
      const r = 2;
      const bridgeFillD = `M${sx},${sy0} ${topCurve} L${barX0},${by1} ${botCurve} Z`;
      const contBarFillD = `M${barX0},${by0} L${barX1 - r},${by0} Q${barX1},${by0} ${barX1},${by0 + r} L${barX1},${by1 - r} Q${barX1},${by1} ${barX1 - r},${by1} L${barX0},${by1} Z`;
      // 连续上下轨道线一路贯通（从源条右端经流桥直接延续到右框内条带右封口，中间零竖缝）
      const topRailD = `M${sx},${sy0} ${topCurve} L${barX1 - r},${by0} Q${barX1},${by0} ${barX1},${by0 + r} L${barX1},${by1 - r} Q${barX1},${by1} ${barX1 - r},${by1} L${barX0},${by1} ${botCurve}`;
      const ribbonChildren = [];
      if (isClusterStack) {
        ribbonChildren.push(
          el("rect", {
            x: barX0 + 2, y: by0 + 4.4, width: Math.max(12, barW - 4), height: barH, rx: 2,
            fill: "#ebe6dc", stroke: "#b5a998", "stroke-width": 0.7, "pointer-events": "none",
          }),
          el("rect", {
            x: barX0 + 1, y: by0 + 2.2, width: Math.max(14, barW - 2), height: barH, rx: 2,
            fill: "#f5f2eb", stroke: "#9c8f7d", "stroke-width": 0.78, "pointer-events": "none",
          }),
        );
      }
      ribbonChildren.push(
        el("path", { d: bridgeFillD, fill: "url(#tv-ov-bridge-grad)", stroke: "none", "pointer-events": "none" }),
        el("path", { d: contBarFillD, fill: PAL.nested, stroke: "none", "pointer-events": "none" }),
        el("path", { d: topRailD, fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.92, "pointer-events": "none" }),
      );
      if (label && barH >= 11.5) {
        const fs = Math.min(10.2, Math.max(9.2, barH - 6.5));
        ribbonChildren.push(el("text", {
          x: barX0 + 6, y: by0 + barH / 2 + fs * 0.35,
          "font-size": fs, fill: PAL.ink, "font-family": FONT, "pointer-events": "none",
        }, { text: clip(label, fs, barW - 10, tw) }));
      }
      layers.ribbons.push(g({ class: "tv-ov-flow-ribbon" }, ribbonChildren));
    };

    for (const rf of ctx.receiverFrames || []) {
      const rw = Math.max(48, rf.x1 - rf.x0);
      const rh = Math.max(30, rf.yBot - rf.yTop);
      const boxNodes = [
        el("rect", {
          x: rf.x0, y: rf.yTop, width: rw, height: rh, rx: 3, ry: 3,
          fill: PAL.frameL1, stroke: PAL.frameStroke, "stroke-width": 1.05,
          class: "tv-ov-receiver-box",
        }),
        el("text", {
          x: rf.x0 + 8, y: rf.yTop + (rf.isExpanded ? 15.5 : 12.2),
          "font-size": rf.isExpanded ? 11 : 10.2, "font-weight": 600, fill: PAL.frameInk, "font-family": FONT,
          "pointer-events": "none",
        }, { text: clip(rf.destTitle, rf.isExpanded ? 11 : 10.2, rw - 14, tw) }),
      ];

      const barX0 = rf.x0 + 6;
      const barX1 = rf.x1 - 6;

      if (rf.isExpanded && rf.members?.length) {
        // 展开外部簇：右框内每个成员与左侧实条严格同 y、同高度，彻底水平对齐，零倾斜、零底部空框
        boxNodes.push(el("line", {
          x1: rf.x0 + 6, y1: rf.yTop + 24, x2: rf.x1 - 6, y2: rf.yTop + 24,
          stroke: "rgba(88, 113, 133, 0.22)", "stroke-width": 0.8, "pointer-events": "none",
        }));
        for (const m of rf.members) {
          const by0 = Math.max(rf.yTop + 26, Math.min(rf.yBot - 6 - (m.y1 - m.y0), m.y0));
          const by1 = by0 + (m.y1 - m.y0);
          pushSeamlessOutflow({
            sx: m.srcX,
            sy0: m.y0,
            sy1: m.y1,
            barX0,
            barX1,
            by0,
            by1,
            label: m.label,
            isClusterStack: false,
          });
        }
      } else {
        const s0 = rf.srcY0 ?? (rf.yTop + 16);
        const s1 = rf.srcY1 ?? (rf.yBot - 5);
        const h = Math.max(14, s1 - s0);
        const by0 = Math.max(rf.yTop + 16, Math.min(rf.yBot - (rf.isCluster ? 7 : 5) - h, s0));
        const by1 = by0 + h;
        pushSeamlessOutflow({
          sx: rf.srcX,
          sy0: s0,
          sy1: s1,
          barX0,
          barX1,
          by0,
          by1,
          label: rf.barLabel || `改隶${rf.destTitle}`,
          isClusterStack: Boolean(rf.isCluster),
        });
      }

      layers.bands.push(g({
        class: "band tv-ov-receiver-frame",
        "data-entity-id": rf.destEntityId ?? "",
        "data-cluster-key": rf.clusterKey,
        "data-linked-tracks": (rf.linkedTrackKeys || [rf.clusterKey]).join(","),
      }, boxNodes, {
        entityId: rf.destEntityId,
        external: true,
        linkedTrackKeys: rf.linkedTrackKeys || [rf.clusterKey],
        title: `${rf.destTitle}（外部承接上级 · 真实转入 ${rf.count} 司）`,
        tip: "悬停高亮关联来路与前身 · 单击查看详情 · 双击切入其沿革图",
      }));
      used.add("frame");
    }

    // ── 7b-0. 原位原生 Port-Flow 变化群 / 抽屉内二级跨部演变中槽导览（严禁画封闭填色框冒充历史上级，仅用极轻上下细界与收起胶囊）
    if (ctx.topologyFocusBay) {
      const bay = ctx.topologyFocusBay;
      const w = Math.max(80, bay.x1 - bay.x0);
      const isDrawerSub = Boolean(bay.isDrawerSubFocus);
      const pillText = isDrawerSub
        ? `返回${bay.hostDrawerTitle || "抽屉"}${bay.hostDrawerCount ? `（${bay.hostDrawerCount}司）` : ""} ▴`
        : `收起 ×${bay.count} ▴`;
      const pillW = Math.ceil(tw(pillText, 9.6) + 14);
      const pillH = 15.5;
      const pillX = bay.x1 - pillW - 2;
      const pillY = bay.yTop + (bay.headerH - pillH) / 2;
      layers.bands.push(g({
        class: "tv-ov-topology-bay",
        "data-cluster-key": bay.clusterKey,
      }, [
        el("line", {
          x1: bay.x0, y1: bay.yTop + 0.5, x2: bay.x1, y2: bay.yTop + 0.5,
          stroke: "rgba(92, 67, 38, 0.24)", "stroke-width": 0.85,
        }),
        el("rect", {
          x: bay.x0, y: bay.yTop + 4, width: 2.5, height: 12, rx: 1,
          fill: "rgba(92, 67, 38, 0.52)",
        }),
        el("line", {
          x1: bay.x0, y1: bay.yBot, x2: bay.x1, y2: bay.yBot,
          stroke: "rgba(92, 67, 38, 0.20)", "stroke-width": 0.75, "stroke-dasharray": "2.4 3.4",
        }),
      ]));
      const cleanTitle = String(bay.title || "").replace(/^变化群\s*·\s*/, "");
      const captionText = isDrawerSub
        ? `原位展开 · ${cleanTitle}（共 ${bay.count} 司 · 双击任意条带进入独立聚焦详图）`
        : `展开变化群 · ${cleanTitle}（${bay.memberCount && bay.memberCount > bay.count ? `本群 ${bay.count} 司，含同层过渡共 ${bay.memberCount} 司` : `共 ${bay.count} 司`}）`;
      layers.labels.push(el("text", {
        x: bay.x0 + 8, y: bay.yTop + 14.2,
        "font-size": 9.8, "font-weight": 500, fill: PAL.muted, "font-family": FONT,
        "pointer-events": "none",
      }, { text: clip(captionText, 9.8, w - pillW - 18, tw) }));
      layers.labels.push(g({
        class: "tv-ov-cluster-pill is-open",
        "data-cluster-key": bay.clusterKey,
      }, [
        el("rect", {
          x: pillX, y: pillY, width: pillW, height: pillH, rx: 3, ry: 3,
          fill: PAL.pillOpenFill, stroke: PAL.pillOpenStroke, "stroke-width": 0.85,
        }),
        el("text", {
          x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.2,
          "text-anchor": "middle", "font-size": 9.6, "font-weight": 600, fill: PAL.ink, "font-family": FONT,
          "pointer-events": "none",
        }, { text: pillText }),
      ], isDrawerSub
        ? {
          clearDrawerSubSeed: true,
          title: `返回「${bay.hostDrawerTitle || "部门"}」全部下辖`,
          tip: "单击收起当前跨部流带，回到完整部门抽屉列表",
        }
        : {
          toggleOverviewClusterKey: bay.clusterKey,
          title: `收起「${bay.title}」`,
          tip: "单击合拢本变化群，回到叠卡总览",
        }));
    }

    // ── 7b-1. 叠卡分流总览：展开分组仅用极轻左侧导航括线（严禁画封闭填色框冒充历史统属上级）与折叠态叠卡簇带
    for (const trk of ctx.clusterTracks || []) {
      if (trk.isExpanded) {
        const w = Math.max(40, trk.x1 - trk.x0);
        const pillText = `收起 ×${trk.count} ▴`;
        const pillW = Math.ceil(tw(pillText, 9.6) + 14);
        const pillH = 15.5;
        const pillX = trk.x1 - pillW - 4;
        const pillY = trk.y + (trk.headerH - pillH) / 2;
        const yTopLine = trk.y + 3;
        const yBotLine = trk.y + trk.h - 2;
        const bx = trk.x0 + 1;
        // 严格守住「框套框 = 真实历史统属」铁律：虚拟聚合组展开后绝不画封闭填色底框，
        // 展开成员直接落在真实母机构底板上，仅以左侧极轻导航括线 `[` 与淡点线底界标示分组范围
        layers.bands.push(g({
          class: "tv-ov-cluster-tray",
          "data-cluster-key": trk.key,
        }, [
          el("path", {
            d: `M${bx + 7},${yTopLine} H${bx} V${yBotLine} H${bx + 7}`,
            fill: "none", stroke: "rgba(92, 67, 38, 0.36)", "stroke-width": 1.35, "stroke-linecap": "round",
          }),
          el("line", {
            x1: bx + 9, y1: yBotLine, x2: trk.x1 - 4, y2: yBotLine,
            stroke: "rgba(92, 67, 38, 0.16)", "stroke-width": 0.75, "stroke-dasharray": "2 3.5",
          }),
        ]));
        layers.labels.push(el("text", {
          x: bx + 10, y: trk.y + 15.2,
          "font-size": 9.8, "font-weight": 500, fill: PAL.muted, "font-family": FONT,
          "pointer-events": "none",
        }, { text: clip(`展开分组 · ${trk.title}（${trk.count} 司）`, 9.8, w - pillW - 22, tw) }));
        layers.labels.push(g({
          class: "tv-ov-cluster-pill is-open",
          "data-cluster-key": trk.key,
        }, [
          el("rect", {
            x: pillX, y: pillY, width: pillW, height: pillH, rx: 3, ry: 3,
            fill: PAL.pillOpenFill, stroke: PAL.pillOpenStroke, "stroke-width": 0.85,
          }),
          el("text", {
            x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.2,
            "text-anchor": "middle", "font-size": 9.6, "font-weight": 600, fill: PAL.ink, "font-family": FONT,
            "pointer-events": "none",
          }, { text: pillText }),
        ], {
          toggleOverviewClusterKey: trk.key,
          title: `收起「${trk.title}」`,
          tip: "单击合拢本簇，回到宏观叠卡总览",
        }));
      } else if (trk.isCluster) {
        // 12 方案 §2 & §3.2 严格保真叠卡：
        // 1) 按真实 cardSegs 分段绘制（保留共同断口如总计司期 993.8–995.0、东西八作司 1007.5–1023.4、东西窑务 1007.6–1009.4）；
        // 2) 错峰入场/离场区间画浅虚线包络翼，仅全体共存期画实卡；
        // 3) 叠卡作为聚合容器绝不画个体始置双线与朱砂罢废红帽！
        const h = trk.faceH;
        const isDiv = trk.kind === "cluster_divisions" || trk.kind === "cluster_coupled_short";
        const segs = trk.cardSegs?.length
          ? trk.cardSegs
          : [{ x0: trk.x0, x1: Math.max(trk.x0 + 14, trk.x1), y: trk.y, h, staggerStartX1: null, staggerEndX0: null }];
        const pillText = `×${trk.count} ▸`;
        const pillW = Math.ceil(tw(pillText, 10) + 12);
        const pillH = 15.5;
        const cardNodes = [];
        const mainSeg = segs.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), segs[0]);

        for (const sg of segs) {
          const sw = Math.max(12, sg.x1 - sg.x0);
          const inset1 = Math.min(2, sw * 0.12);
          const inset2 = Math.min(4, sw * 0.22);
          // 错边纸卡底牌（仅向下微收、绝不向右突出越过真实终止时间）
          if (sw >= 18) {
            cardNodes.push(
              el("rect", {
                x: sg.x0 + inset2, y: sg.y + 4.2, width: Math.max(8, sw - inset2 * 2), height: h, rx: 2.3, ry: 2.3,
                fill: "#ebe6dc", stroke: "#b5a998", "stroke-width": 0.72,
              }),
            );
          }
          cardNodes.push(
            el("rect", {
              x: sg.x0 + inset1, y: sg.y + 2.1, width: Math.max(8, sw - inset1 * 2), height: h, rx: 2.3, ry: 2.3,
              fill: "#f5f2eb", stroke: "#9c8f7d", "stroke-width": 0.82,
            }),
          );

          // 若存在错峰入场/离场包络（如 陆续增置同属 970→1025）：左/右渐进段画浅暖底与虚线外框，共存核心段画纯白底与实线外框，
          // 交界处绝不画生硬竖墙压断文字，只以底色与上下外框虚实过渡诚实表达“陆续增置 → 全体共存”
          const hasStagger = (sg.staggerStartX1 != null && sg.staggerStartX1 - sg.x0 >= 8)
            || (sg.staggerEndX0 != null && sg.x1 - sg.staggerEndX0 >= 8);
          if (hasStagger) {
            const coreX0 = sg.staggerStartX1 ?? sg.x0;
            const coreX1 = sg.staggerEndX0 ?? sg.x1;
            const y0 = sg.y;
            const y1 = sg.y + h;
            const coreStroke = isDiv ? PAL.bandStroke : PAL.nestedStroke;
            const coreSw = isDiv ? 1.05 : 0.98;
            // 底色拼接（无描边，彻底杜绝中间竖线切字）
            cardNodes.push(
              el("rect", {
                x: sg.x0, y: y0, width: sw, height: h, rx: 2.4, ry: 2.4,
                fill: "#f5f1e8", stroke: "none", class: "tv-ov-card-stagger",
              }),
            );
            if (coreX1 - coreX0 >= 14) {
              cardNodes.push(
                el("rect", {
                  x: coreX0, y: y0 + 0.4, width: coreX1 - coreX0 - 0.4, height: h - 0.8, rx: 1.8, ry: 1.8,
                  fill: isDiv ? "#faf7f0" : PAL.nested, stroke: "none", class: "tv-ov-card-face",
                }),
              );
            }
            // 左/右错峰段：外框虚线
            if (coreX0 > sg.x0 + 1) {
              cardNodes.push(el("path", {
                d: `M${coreX0},${y0} H${sg.x0 + 2.4} Q${sg.x0},${y0} ${sg.x0},${y0 + 2.4} V${y1 - 2.4} Q${sg.x0},${y1} ${sg.x0 + 2.4},${y1} H${coreX0}`,
                fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.9, "stroke-dasharray": "3.6 2.4",
              }));
            }
            if (coreX1 < sg.x1 - 1) {
              cardNodes.push(el("path", {
                d: `M${coreX1},${y0} H${sg.x1 - 2.4} Q${sg.x1},${y0} ${sg.x1},${y0 + 2.4} V${y1 - 2.4} Q${sg.x1},${y1} ${sg.x1 - 2.4},${y1} H${coreX1}`,
                fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.9, "stroke-dasharray": "3.6 2.4",
              }));
            }
            // 全体共存核心段：外框实线（仅画外沿，不画贯穿文字的内竖线）
            if (coreX1 - coreX0 >= 8) {
              const leftClosed = coreX0 <= sg.x0 + 1;
              const rightClosed = coreX1 >= sg.x1 - 1;
              if (leftClosed && rightClosed) {
                cardNodes.push(el("rect", { x: sg.x0, y: y0, width: sw, height: h, rx: 2.4, ry: 2.4, fill: "none", stroke: coreStroke, "stroke-width": coreSw }));
              } else if (!leftClosed && rightClosed) {
                cardNodes.push(el("path", {
                  d: `M${coreX0},${y0} H${sg.x1 - 2.4} Q${sg.x1},${y0} ${sg.x1},${y0 + 2.4} V${y1 - 2.4} Q${sg.x1},${y1} ${sg.x1 - 2.4},${y1} H${coreX0}`,
                  fill: "none", stroke: coreStroke, "stroke-width": coreSw,
                }));
              } else if (leftClosed && !rightClosed) {
                cardNodes.push(el("path", {
                  d: `M${coreX1},${y0} H${sg.x0 + 2.4} Q${sg.x0},${y0} ${sg.x0},${y0 + 2.4} V${y1 - 2.4} Q${sg.x0},${y1} ${sg.x0 + 2.4},${y1} H${coreX1}`,
                  fill: "none", stroke: coreStroke, "stroke-width": coreSw,
                }));
              } else {
                cardNodes.push(
                  el("line", { x1: coreX0, y1: y0, x2: coreX1, y2: y0, stroke: coreStroke, "stroke-width": coreSw }),
                  el("line", { x1: coreX0, y1: y1, x2: coreX1, y2: y1, stroke: coreStroke, "stroke-width": coreSw }),
                );
              }
            }
            used.add("fuzzy_fade");
          } else {
            cardNodes.push(
              el("rect", {
                x: sg.x0, y: sg.y, width: sw, height: h, rx: 2.4, ry: 2.4,
                fill: isDiv ? "#faf7f0" : PAL.nested,
                stroke: isDiv ? PAL.bandStroke : PAL.nestedStroke,
                "stroke-width": isDiv ? 1.05 : 0.98,
                "stroke-dasharray": trk.uncertainStart ? "4.2 2.4" : null,
                class: "tv-ov-card-face",
              }),
            );
            if (trk.uncertainStart) used.add("possible");
          }
          if (isDiv) {
            cardNodes.push(el("rect", {
              x: sg.x0, y: sg.y, width: 3.0, height: h, rx: 1.2,
              fill: PAL.bandStroke, "pointer-events": "none",
            }));
          }
        }

        // 同组共缺口极简细虚线桥（如 东/西八作司 1007.5–1023.4 暂合、东/西窑务 1007.6–1009.4）
        const cardToggleKey = trk.toggleKey || trk.key;
        for (const gp of trk.cardGapsPx || []) {
          layers.ribbons.push(g({ class: "tv-ov-hiatus-bridge" }, [
            el("line", { x1: gp.x0, y1: gp.yMid, x2: gp.x1, y2: gp.yMid, stroke: PAL.bridge, "stroke-width": 1.1, "stroke-opacity": 0.78, "stroke-dasharray": "3.4 2.8" }),
            el("rect", { x: gp.x0, y: gp.yMid - 5, width: gp.x1 - gp.x0, height: 10, fill: "#000", "fill-opacity": 0 }),
          ], {
            toggleOverviewClusterKey: cardToggleKey,
            title: `${trk.title} · 期间暂合/断档`,
            tip: gp.tip,
          }));
        }

        const mainW = mainSeg.x1 - mainSeg.x0;
        const subSuffix = trk.totalSubChildren > 0 && (isDiv || trk.kind === "cluster_steady") ? ` · 含 ${trk.totalSubChildren} 二级司` : "";
        const labelFull = `${trk.title}${subSuffix}`;
        const pillY = trk.y + (h - pillH) / 2;

        const needInlineW = pillW + Math.min(tw(trk.title, 11), 108) + 22;
        const canPlaceInside = segs.length > 1
          ? mainW >= pillW + 52
          : mainW >= needInlineW;
        if (canPlaceInside) {
          // 常规宽叠卡：胶囊嵌在最宽段右端，标题写在段内左端；若有多段且其他段也够宽，在次段补写简名
          const pillX = mainSeg.x1 - pillW - 6;
          cardNodes.push(
            el("rect", {
              x: pillX, y: pillY, width: pillW, height: pillH, rx: 3.2, ry: 3.2,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.85,
              class: "tv-ov-pill-bg",
            }),
            el("text", {
              x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.4,
              "text-anchor": "middle", "font-size": 9.8, "font-weight": 600, fill: PAL.startOuter, "font-family": FONT,
              "pointer-events": "none",
            }, { text: pillText }),
          );
          const titleLeft = mainSeg.x0 + (isDiv ? 8.5 : 8);
          const titleBudget = Math.max(22, pillX - titleLeft - 7);
          cardNodes.push(el("text", {
            x: titleLeft, y: trk.y + h / 2 + 3.8,
            "font-size": 11, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
            "pointer-events": "none",
          }, { text: clip(labelFull, 11, titleBudget, tw) }));
          const secTitle = String(trk.title || "").replace(/^变化群\s*·\s*/, "");
          for (const sg of segs) {
            if (sg === mainSeg) continue;
            const sw = sg.x1 - sg.x0;
            if (sw >= 54) {
              const sLeft = sg.x0 + (isDiv ? 8 : 7);
              cardNodes.push(el("text", {
                x: sLeft, y: sg.y + h / 2 + 3.8,
                "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
                "pointer-events": "none",
              }, { text: clip(secTitle, 10.6, sw - 14, tw) }));
            }
          }
        } else {
          // 真实窄短叠卡（如 左计司、右计司 993.8–995.0 或 粮料院、在京粮料院 960–980.1）：
          // 卡片严守真实起止宽度不拉宽，胶囊与名称顺放在紧邻右侧空闲区内（绝不截断、绝不越界碰撞）
          const freeR = (trk.freeRight ?? (plotRight - 10));
          const rightSpace = freeR - mainSeg.x1 - 6;
          const pillInside = mainW >= pillW + 8;
          const pillX = pillInside ? (mainSeg.x0 + (mainW - pillW) / 2) : (mainSeg.x1 + 5);
          cardNodes.push(
            el("rect", {
              x: pillX, y: pillY, width: pillW, height: pillH, rx: 3.2, ry: 3.2,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.85,
              class: "tv-ov-pill-bg",
            }),
            el("text", {
              x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.4,
              "text-anchor": "middle", "font-size": 9.8, "font-weight": 600, fill: PAL.startOuter, "font-family": FONT,
              "pointer-events": "none",
            }, { text: pillText }),
          );
          const sideLabelX = pillInside ? (mainSeg.x1 + 6) : (pillX + pillW + 6);
          const sideBudget = freeR - sideLabelX - 4;
          if (sideBudget >= 24) {
            cardNodes.push(el("text", {
              x: sideLabelX, y: trk.y + h / 2 + 3.8,
              "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
              "pointer-events": "none",
            }, { text: clip(labelFull, 10.6, sideBudget, tw) }));
          } else if (rightSpace < 24 && mainSeg.x0 - (trk.freeLeft ?? plotLeft) >= 36) {
            const leftBudget = mainSeg.x0 - (trk.freeLeft ?? plotLeft) - 8;
            cardNodes.push(el("text", {
              x: mainSeg.x0 - 6, y: trk.y + h / 2 + 3.8,
              "text-anchor": "end", "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
              "pointer-events": "none",
            }, { text: clip(labelFull, 10.6, leftBudget, tw) }));
          }
        }

        const memberListStr = trk.members.slice(0, 8).map((m) => m.shortLabel).join("、") + (trk.members.length > 8 ? " 等" : "");
        const spanHint = segs.map((s) => `${tm.labelOf(s.start)}—${tm.labelOf(s.end)}`).join("，");
        layers.bands.push(g({
          class: "band tv-ov-cluster-card",
          "data-cluster-key": trk.key,
          "data-toggle-key": cardToggleKey,
          "data-lineage": trk.key,
        }, cardNodes, {
          toggleOverviewClusterKey: cardToggleKey,
          title: `${trk.title}（共 ${trk.count} 司 · ${spanHint}）`,
          tip: trk.expandMode === "topology"
            ? `包含：${memberListStr} ｜ 单击原位展开本变化群完整并分拓扑`
            : `包含：${memberListStr} ｜ 单击原位展开本分组全部 ${trk.count} 司`,
        }));
      }
    }

    // ── 7b-2. 展开簇内部竖向分束演变连线（早期直属版 sansi_ribbon.js 风格：竖直落在演变时刻，来源圆点 ●、目标箭头 ▾/▴；合并实线、分拆虚线、改置石青虚线）
    for (const vb of ctx.clusterVerticalBundles || []) {
      const isReorg = vb.kind === "reorg";
      const isSplit = vb.kind === "split";
      const col = isReorg ? PAL.reorgStroke : isSplit ? "#1e6878" : "#9a6324";
      const dash = isReorg ? "2.6 2" : isSplit ? "3.2 2.2" : null;
      const layout = verticalGeometry(vb);
      const bNodes = [
        // 透明悬停命中带（便于悬停查看演变详情并高亮整束）
        el("rect", {
          x: vb.px - 6, width: 12, ...layout.hit,
          fill: "#000", "fill-opacity": 0,
        }),
        el("path", {
          d: layout.shaftPath,
          fill: "none",
          stroke: col, "stroke-width": 1.35, "stroke-dasharray": dash,
          class: "tv-ov-vlink-shaft",
        }),
      ];
      for (const [i, d] of vb.dots.entries()) {
        bNodes.push(el("circle", {
          cx: layout.dotXs[i], cy: layout.dots[i], r: d.hollow ? 2.1 : 2.5,
          fill: d.hollow ? "#f5f2eb" : col,
          stroke: d.hollow ? col : "#f5f2eb",
          "stroke-width": d.hollow ? 1.15 : 0.85,
          class: "tv-ov-vlink-dot",
        }));
      }
      for (const d of layout.paths) {
        bNodes.push(el("path", {
          d,
          fill: col,
          class: "tv-ov-vlink-arrow",
        }));
      }
      // 悬停时在竖线左侧显现单字「合 / 分 / 改」，默认不占位不压字
      bNodes.push(el("text", {
        x: vb.px - 9, y: layout.tagY,
        "text-anchor": "middle", "font-size": 10.2, "font-weight": 600,
        fill: isReorg ? PAL.frameInk : PAL.bandStroke, "font-family": FONT,
        class: "tv-ov-vlink-tag", "pointer-events": "none",
      }, { text: vb.tag }));

      // 置于 ribbons 层（bands 之上、labels 之下）：圆点与箭头紧贴条带边缘清晰可见，且绝不压盖任何机构文字
      const vbSelected = vb.lineages.some((lid) => {
        const lObj = lineages.get(lid);
        return lObj && lObj.members.some((eid) => selectedIds.has(eid));
      });
      layers.ribbons.push(g({
        class: `tv-ov-vlink-bundle is-${vb.kind}${vbSelected ? " is-vlink-strong" : ""}`,
        "data-cluster-key": vb.clusterKey,
        "data-link-lineages": vb.lineages.join(","),
        "data-link-tracks": (vb.trackKeys || [vb.clusterKey]).join(","),
      }, bNodes, {
        title: vb.title,
        tip: vb.tip,
        vbundle: vb,
      }));
      if (vb.kind === "merge") used.add("ov_merge");
      else if (vb.kind === "split") used.add("ov_split");
      else if (vb.kind === "reorg") used.add("ov_reorg");
    }

    for (const bundle of ctx.destBundles) {
      if (bundle.targetFrameBox) {
        const tb = bundle.targetFrameBox;
        const yMidSrc = (bundle.yTop + bundle.yBot) / 2;
        const yMidTgt = Math.min(tb.y1 - 6, Math.max(tb.y0 + 18, yMidSrc));
        const halfH = Math.min(8, Math.max(2, (bundle.yBot - bundle.yTop) * 0.32));
        const d = `M${bundle.xRight},${bundle.yTop + 1} ${sCurveD(bundle.xRight, bundle.yTop + 1, tb.x0, yMidTgt - halfH)} L${tb.x0},${yMidTgt + halfH} ${sCurveD(tb.x0, yMidTgt + halfH, bundle.xRight, bundle.yBot - 1)} Z`;
        layers.ribbons.push(el("path", {
          d,
          fill: PAL.frameL1,
          "fill-opacity": 0.34,
          stroke: PAL.frameStroke,
          "stroke-width": 0.75,
          "stroke-opacity": 0.38,
          "stroke-dasharray": "3 2",
          class: "tv-ctx-bundle-stream",
          "data-dest-group": bundle.destKey,
          "pointer-events": "none",
        }));
      } else if (plotRight - ctx.rootRightX >= 72 && Math.abs(ctx.rootRightX - bundle.xRight) <= 18) {
        const tagText = `→ ${bundle.destTitle} ×${bundle.items.length}`;
        const tagY = (bundle.yTop + bundle.yBot) / 2;
        const tagX = ctx.rootRightX + 8;
        const maxTagW = plotRight - tagX - 4;
        const clipped = clip(tagText, 10, maxTagW, tw);
        if (clipped) {
          const sampleId = bundle.items[0]?.entityId ?? null;
          layers.labels.push(g({
            class: "tv-ctx-dest-badge",
            "data-dest-group": bundle.destKey,
            "data-entity-id": sampleId ?? "",
          }, [
            el("line", { x1: bundle.xRight, y1: tagY, x2: tagX - 2, y2: tagY, stroke: PAL.frameStroke, "stroke-width": 0.85, "stroke-opacity": 0.55, "stroke-dasharray": "2.5 2" }),
            el("text", { x: tagX, y: tagY + 3.5, "font-size": 10, fill: PAL.frameInk, "font-family": FONT }, { text: clipped }),
          ], {
            entityId: sampleId,
            title: `改隶${bundle.destTitle}（未展开 ${bundle.items.length} 司）`,
            tip: `${bundle.items.map((it) => it.shortLabel).join("、")} ｜ 单击聚焦展开代表机构`,
          }));
        }
      }
    }

    // ── 6a. 宏观总览顶带：在位直属司局规模折面曲线（Macro Sparkline）＋ 密集变革年份脉冲
    if (ctx.macroSparkline) {
      const sp = ctx.macroSparkline;
      const sum = sp.summary;
      const maxC = Math.max(1, sum.maxCount);
      const hSpan = Math.max(8, sp.botY - sp.topY);
      const yOf = (c) => sp.botY - (c / maxC) * (hSpan - 2);
      const clampX = (t) => Math.max(sp.x0, Math.min(sp.x1, x(t)));
      const stepPts = [];
      for (let i = 0; i < sum.series.length; i += 1) {
        const cur = sum.series[i];
        const px = clampX(cur.t);
        if (i > 0) {
          const prevY = yOf(sum.series[i - 1].count);
          stepPts.push([px, prevY]);
        }
        stepPts.push([px, yOf(cur.count)]);
      }
      if (stepPts.length >= 2) {
        const lineD = stepPts.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
        const areaD = `M${stepPts[0][0].toFixed(1)},${sp.botY.toFixed(1)} `
          + stepPts.map(([px, py]) => `L${px.toFixed(1)},${py.toFixed(1)}`).join(" ")
          + ` L${stepPts.at(-1)[0].toFixed(1)},${sp.botY.toFixed(1)} Z`;
        const spNodes = [
          el("line", {
            x1: sp.x0, y1: sp.botY, x2: sp.x1, y2: sp.botY,
            stroke: "rgba(92, 67, 38, 0.24)", "stroke-width": 0.75,
          }),
          el("path", {
            d: areaD, fill: "rgba(92, 67, 38, 0.095)", stroke: "none",
          }),
          el("path", {
            d: lineD, fill: "none", stroke: "#7a6b59", "stroke-width": 1.05,
          }),
        ];
        // 密集变革年份脉冲竖刻（青黛色，提示 980 / 991-997 / 1003 等重组高峰）
        const maxBurst = Math.max(2, ...sum.bursts.map((b) => b.count));
        let lastBurstX = -Infinity;
        for (const b of sum.bursts) {
          const bx = clampX(b.t);
          if (bx - lastBurstX < 5) continue;
          lastBurstX = bx;
          const bh = 3.5 + (b.count / maxBurst) * 4.5;
          spNodes.push(g({ class: "tv-macro-burst" }, [
            el("line", {
              x1: bx, y1: sp.botY - bh, x2: bx, y2: sp.botY + 0.5,
              stroke: PAL.duty, "stroke-width": 1.5, "stroke-linecap": "round",
            }),
            el("circle", { cx: bx, cy: sp.botY - bh, r: 1.4, fill: PAL.duty }),
            el("rect", {
              x: bx - 4, y: sp.topY, width: 8, height: sp.botY - sp.topY + 2,
              fill: "transparent",
            }),
          ], {
            title: `${b.year} 年直属机构变革脉冲（${b.count} 项：${b.kinds}）`,
            tip: `涉及：${b.sample}${b.count > 4 ? " 等" : ""}`,
          }));
        }
        const caption = `在位直属规模：${sum.startCount} → 峰值 ${sum.maxCount} 司（${Math.floor(sum.peakT)}） → ${sum.endCount} 司`;
        if (tw(caption, 8.8) < (sp.x1 - sp.x0) * 0.65) {
          spNodes.push(el("text", {
            x: sp.x1 - 2,
            y: sp.topY + 7.5,
            "text-anchor": "end",
            "font-size": 8.8,
            fill: PAL.muted,
            "font-family": FONT,
            "pointer-events": "none",
          }, { text: caption }));
        }
        layers.labels.push(g({ class: "tv-macro-sparkline" }, spNodes));
      }
    }

    // ── 6b. 4 区结构分区分隔线与淡墨区标（核心分署 / 活跃演替群 / 后期改隶外流 / 常设直属司库）
    for (const sec of ctx.sectionHeaders || []) {
      const labelTxt = `${sec.sectionLabel}（${sec.count}）`;
      const labelW = tw(labelTxt, 9.2);
      const lineY = sec.y + sec.h * 0.55;
      layers.grid.push(el("line", {
        x1: Math.min(sec.x1, sec.x0 + labelW + 8),
        y1: lineY,
        x2: sec.x1,
        y2: lineY,
        stroke: "rgba(92, 67, 38, 0.24)",
        "stroke-width": 0.75,
        "stroke-dasharray": "2.5 2.5",
      }));
      layers.labels.push(el("text", {
        x: sec.x0 + 2,
        y: sec.y + 11.2,
        "font-size": 9.2,
        "font-weight": 600,
        fill: sec.sectionKey === "reaffiliated" ? PAL.frameInk : PAL.bandStroke,
        "font-family": FONT,
        class: "tv-ctx-section-title",
        "pointer-events": "none",
      }, { text: labelTxt }));
    }

    for (const entry of ctx.items) {
      const { item, pieces, h } = entry;
      const isThin = Boolean(entry.isCompressed ?? ctx.isCompressed ?? ctx.hasSubFocus);
      const children = [];
      // 将同轨紧邻的改名分段合并为连续外框（避免在「改名」缝处画死两条实心竖墙，与主带单轨不断裂语义统一）
      const drawRuns = [];
      for (const pc of pieces) {
        const w = pc.x1 - pc.x0;
        const center = (pc.x0 + pc.x1) / 2;
        const hitW = Math.max(w, 7);
        children.push(el("rect", {
          x: center - hitW / 2,
          y: pc.y - 2.2,
          width: hitW,
          height: h + 4.4,
          fill: "#000",
          "fill-opacity": 0,
          class: "tv-ctx-hit",
        }));
        if (pc.monthOnly) {
          children.push(el("circle", {
            cx: center, cy: pc.y + h / 2, r: Math.min(h / 2, 3),
            fill: PAL.nested, stroke: PAL.nestedStroke, "stroke-width": 1.2,
            "data-month": pc.t0, class: "tv-ctx-month",
          }));
          continue;
        }
        const prevRun = drawRuns.at(-1);
        if (prevRun && Math.abs(pc.x0 - prevRun.x1) <= 3 && Math.abs(pc.y - prevRun.y) < 1 && Boolean(pc.uncertain) === Boolean(prevRun.uncertain)) {
          prevRun.x1 = Math.max(prevRun.x1, pc.x1);
          prevRun.t1 = pc.t1;
          prevRun.abolished = prevRun.abolished || Boolean(pc.abolished);
        } else {
          drawRuns.push({
            x0: pc.x0, x1: pc.x1, y: pc.y,
            t0: pc.t0, t1: pc.t1,
            uncertain: Boolean(pc.uncertain),
            abolished: Boolean(pc.abolished),
          });
        }
      }
      for (const run of drawRuns) {
        const w = run.x1 - run.x0;
        const center = (run.x0 + run.x1) / 2;
        if (w < 1) {
          children.push(el("line", {
            x1: center, x2: center, y1: run.y, y2: run.y + h,
            stroke: PAL.nestedStroke, "stroke-width": 1, class: "tv-ctx-narrow",
          }));
          continue;
        }
        children.push(el("rect", {
          x: run.x0,
          y: run.y,
          width: w,
          height: h,
          rx: isThin ? 1 : 1.4,
          fill: isThin ? PAL.ctxThin : (run.uncertain ? "#faf7f0" : PAL.nested),
          "fill-opacity": isThin ? 0.56 : 1,
          stroke: isThin ? "none" : PAL.nestedStroke,
          "stroke-width": isThin ? null : 0.95,
          "stroke-opacity": !isThin && run.uncertain ? 0.56 : null,
          "data-t0": Number.isFinite(run.t0) ? run.t0.toFixed(4) : null,
          "data-t1": Number.isFinite(run.t1) ? run.t1.toFixed(4) : null,
          class: "tv-ctx-bar",
        }));
        if (!isThin && run.uncertain) used.add("fuzzy_fade");
        if (run.abolished) {
          children.push(el("line", {
            x1: run.x1 - 0.6,
            y1: run.y,
            x2: run.x1 - 0.6,
            y2: run.y + h,
            stroke: PAL.stop,
            "stroke-width": isThin ? 1.4 : 1.8,
            "stroke-opacity": isThin ? 0.5 : 0.9,
            class: "tv-ctx-stop",
          }));
          used.add("abolish");
        }
      }

      // 相邻异名分段（#22 改名点）：与主带 100% 统一样式（连续不断裂外框 + 顶边骑缝「改名」微徽 + 单条淡暖灰虚线），并绑定点击溯源
      if (!isThin && pieces.length >= 2) {
        let lastRenameSx = -Infinity;
        for (let i = 1; i < pieces.length; i += 1) {
          const prev = pieces[i - 1], cur = pieces[i];
          if (prev.label && cur.label && prev.label !== cur.label && Math.abs(cur.x0 - prev.x1) <= 3 && Math.abs(cur.y - prev.y) < 1) {
            const sx = (prev.x1 + cur.x0) / 2;
            if (sx - lastRenameSx < 26) continue;
            lastRenameSx = sx;
            const badgeW = 24;
            const badgeH = 11.2;
            const seamTop = Math.min(cur.y + h - 1, cur.y + badgeH / 2);
            const rNodes = [];
            if (cur.y + h - 1 > seamTop + 1) {
              rNodes.push(el("line", {
                class: "rename-seam-line",
                x1: sx, y1: seamTop, x2: sx, y2: cur.y + h - 1,
                stroke: PAL.bandStroke, "stroke-width": 0.95, "stroke-opacity": 0.52, "stroke-dasharray": "2.6 2.4",
              }));
            }
            rNodes.push(
              el("rect", {
                class: "rename-badge-bg",
                x: sx - badgeW / 2, y: cur.y - badgeH / 2, width: badgeW, height: badgeH,
                rx: badgeH / 2, ry: badgeH / 2,
                fill: "#fff8ed", stroke: "#9a6528", "stroke-width": 0.9,
              }),
              el("text", {
                class: "rename-badge-text",
                x: sx, y: cur.y + 2.7, "text-anchor": "middle",
                "font-size": 7.8, "font-weight": 600, fill: "#6e4212", "font-family": FONT, "pointer-events": "none",
              }, { text: "改名" }),
            );
            const tMoment = Number.isFinite(cur.t0) ? cur.t0 : prev.t1;
            const tLabel = Number.isFinite(tMoment) ? (tm.tickLabelOf || tm.labelOf)(tMoment) : "";
            const smObj = {
              lineageId: item.lineageId,
              role: "sub",
              entityIdBefore: prev.entityId ?? item.entityId,
              entityIdAfter: cur.entityId ?? item.entityId,
              fromTitle: prev.label,
              toTitle: cur.label,
              t: tMoment,
              label: tLabel,
            };
            layers.labels.push(g({
              class: "tv-rename-chevron norm-rename-badge",
              "data-lineage": item.lineageId ?? null,
            }, rNodes, {
              tip: `${tLabel ? `${tLabel} ` : ""}改名：${prev.label} → ${cur.label}`,
              factInspect: buildRenameSeamFact(tm, smObj),
              ...(Number.isFinite(sx) && Number.isFinite(tMoment) ? {
                snapMoment: { x: sx, moment: tMoment, label: tLabel },
              } : {}),
            }));
            used.add("rename");
          }
        }
      }

      // 同机构并分断档：清晰琥珀赭黄细虚线桥 + 两端小锚点，直观标示暂并/暂分恢复轨迹
      if (!isThin && entry.hiatusBridges?.length) {
        for (const br of entry.hiatusBridges) {
          const gw = br.x1 - br.x0;
          const bNodes = [
            el("line", { x1: br.x0, y1: br.yMid, x2: br.x1, y2: br.yMid, stroke: PAL.bridge, "stroke-width": 1.25, "stroke-opacity": 0.86, "stroke-dasharray": "3.6 2.6" }),
            el("circle", { cx: br.x0 + 0.5, cy: br.yMid, r: 1.8, fill: PAL.bridge }),
            el("circle", { cx: br.x1 - 0.5, cy: br.yMid, r: 1.8, fill: PAL.bridge }),
            el("rect", { x: br.x0, y: br.yMid - 5, width: gw, height: 10, fill: "#000", "fill-opacity": 0 }),
          ];
          layers.ribbons.push(g({ class: "tv-ov-hiatus-bridge" }, bNodes, {
            entityId: item.entityId,
            title: `${item.shortLabel} · 期间并分`,
            tip: br.tip,
          }));
        }
      }

      // Overview 全景未聚焦态：确保每一条定年下属都写出清晰机构名（改名分段各自写本段名、外流去向用石青字色呼应外框）
      const ctxUnitKey = gatherUnitKeyOf(item.lineageId, entry.hostLinId, tm.rootLineageId);
      let fullInlineShown = false;
      if (!isThin && pieces.length) {
        const widestPc = pieces.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), pieces[0]);
        const rightmostPc = pieces.reduce((best, cur) => (cur.x1 > best.x1 ? cur : best), pieces[0]);
        const bestW = widestPc.x1 - widestPc.x0;
        const fs = Math.min(10.8, Math.max(9.6, h - 4.4));
        const hasSplitRenames = pieces.length >= 2 && (item.renameMoments?.length || 0) > 0;
        const primaryName = hasSplitRenames ? (widestPc.label || item.shortLabel) : item.label;
        const destSuffix = item.destTitle && !entry.hideInlineDest ? ` →${item.destTitle}` : "";
        const displayTitle = hasSplitRenames && widestPc !== rightmostPc ? primaryName : `${primaryName}${destSuffix}`;
        const rightFlowPad = Math.max(entry.hasInternalOutFlow ? 16 : 5, entry.rightGlyphPad || 0);
        const leftGlyphPad = Math.max(5, entry.leftGlyphPad || 0);
        const rightRoom = (entry.freeRight ?? widestPc.hostRight) - (entry.x1 + rightFlowPad);
        const leftRoom = (entry.x0 - leftGlyphPad) - (entry.freeLeft ?? widestPc.hostLeft);

        const hasDrill = item.foldedCount > 0;
        const pillText = hasDrill ? `展开${item.foldedCount}司 ▾` : "";
        const pillFs = 9.2;
        const pillW = hasDrill ? Math.ceil(tw(pillText, pillFs) + 10) : 0;
        const pillH = Math.min(13.4, Math.max(11.5, h - 2.4));
        const pushOverviewDrillPill = (px, py) => {
          if (!hasDrill) return;
          layers.labels.push(g({
            class: "tv-drill-pill is-ctx-pill",
            "data-lineage": item.lineageId,
            "data-gather-unit": ctxUnitKey,
            "data-drawer-entity-id": item.entityId,
          }, [
            el("rect", {
              x: px, y: py, width: pillW, height: pillH, rx: 2.8, ry: 2.8,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.8,
            }),
            el("text", {
              x: px + pillW / 2, y: py + pillH / 2 + 3.1,
              "text-anchor": "middle", "font-size": pillFs, "font-weight": 600,
              fill: PAL.pillText, "font-family": FONT, "pointer-events": "none",
            }, { text: pillText }),
          ], {
            toggleDrawerEntityId: item.entityId,
            entityId: item.entityId,
            title: `${item.shortLabel}（下辖 ${item.foldedCount} 司）`,
            tip: `单击在原位置像抽屉一样平滑撑开「${item.shortLabel}」的 ${item.foldedCount} 个下辖（不跳转页面）`,
          }));
        };
        const pushInlineLabel = (tx, ty, nameTxt, destTxt, entityId, budgetW, extraCls = "") => {
          const full = `${nameTxt}${destTxt}`;
          if (!destTxt || tw(full, fs) > budgetW) {
            const clipped = clip(full, fs, budgetW, tw);
            if (!clipped) return false;
            layers.labels.push(el("text", {
              x: tx, y: ty, "font-size": fs, fill: PAL.ink, "font-family": FONT,
              class: `tv-label tv-ctx-inline-label${extraCls}`,
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: clipped }));
            return clipped === full;
          }
          layers.labels.push(
            el("text", {
              x: tx, y: ty, "font-size": fs, fill: PAL.ink, "font-family": FONT,
              class: `tv-label tv-ctx-inline-label${extraCls}`,
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: nameTxt }),
            el("text", {
              x: tx + tw(nameTxt, fs) + 2, y: ty, "font-size": fs - 0.4, "font-weight": 600,
              fill: PAL.destText, "font-family": FONT,
              class: "tv-label tv-ctx-dest-inline",
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: destTxt }),
          );
          return true;
        };

        if (bestW >= tw(displayTitle, fs) + pillW + (hasDrill ? 18 : 10) || (bestW >= 48 + pillW && bestW >= rightRoom)) {
          const leftPad = widestPc.startAttested ? 6.5 : 5;
          const textBudget = bestW - leftPad - 4 - (hasDrill ? pillW + 6 : 0);
          const showDestHere = (!hasSplitRenames || widestPc === rightmostPc) ? destSuffix : "";
          fullInlineShown = pushInlineLabel(
            widestPc.x0 + leftPad,
            widestPc.y + h / 2 + fs * 0.35,
            primaryName,
            showDestHere,
            widestPc.entityId,
            textBudget,
          );
          if (hasDrill) {
            pushOverviewDrillPill(widestPc.x1 - pillW - 4, widestPc.y + (h - pillH) / 2);
          }
          // 跨断档（如 993–994 总计司左右两半或改名分段）的其余可见片段亦逐段标出本段名
          const labeledPos = new Set([`${Math.round(widestPc.x0)}@${Math.round(widestPc.y)}`]);
          const sortedPcs = [...pieces].sort((a, b) => a.x0 - b.x0);
          for (let pi = 0; pi < sortedPcs.length; pi += 1) {
            const pc = sortedPcs[pi];
            if (pc === widestPc) continue;
            const posKey = `${Math.round(pc.x0)}@${Math.round(pc.y)}`;
            if (labeledPos.has(posKey)) continue;
            const pcW = pc.x1 - pc.x0;
            const segName = pc.label || item.shortLabel || item.label;
            const segDest = hasSplitRenames && pc === rightmostPc ? destSuffix : "";
            if (pcW >= 24) {
              labeledPos.add(posKey);
              pushInlineLabel(
                pc.x0 + (pc.startAttested ? 6.5 : 5),
                pc.y + h / 2 + fs * 0.35,
                segName,
                segDest,
                pc.entityId,
                pcW - 8,
                " tv-ctx-piece-label",
              );
            } else if (segName) {
              const hasBridgeAfter = (entry.hiatusBridges || []).some((b) => Math.abs(b.x0 - pc.x1) < 3);
              const hasRightStubHere = (entry.topoStubs || []).some((s) => s.placement === "right" && Math.abs(s.x - pc.x1) < 3);
              if (!hasBridgeAfter) {
                const startSideX = pc.x1 + (hasRightStubHere ? 13 : 4.5);
                const nextPc = sortedPcs.slice(pi + 1).find((q) => Math.abs(q.y - pc.y) < 1);
                const rightLim = nextPc ? nextPc.x0 - 8 : ((entry.freeRight ?? pc.hostRight) - 4);
                const gapRight = rightLim - startSideX;
                if (gapRight >= tw(segName, fs) + 4) {
                  labeledPos.add(posKey);
                  layers.labels.push(el("text", {
                    x: startSideX,
                    y: pc.y + h / 2 + fs * 0.35,
                    "font-size": fs - 0.3,
                    fill: PAL.muted,
                    "font-family": FONT,
                    class: "tv-label tv-ctx-piece-label",
                    "data-lineage": item.lineageId,
                    "data-gather-unit": ctxUnitKey,
                    "data-entity-id": pc.entityId,
                    "pointer-events": "none",
                  }, { text: segName }));
                }
              }
            }
          }
        } else if (rightRoom >= 28) {
          const textBudget = Math.max(24, rightRoom - (hasDrill ? pillW + 6 : 0));
          const sideTxt = clip(displayTitle, fs, textBudget, tw);
          if (sideTxt) {
            fullInlineShown = sideTxt === displayTitle;
            layers.labels.push(el("text", {
              x: entry.x1 + rightFlowPad,
              y: entry.y + h / 2 + fs * 0.35,
              "font-size": fs,
              fill: PAL.ink,
              "font-family": FONT,
              class: "tv-label tv-ctx-inline-label",
              "data-lineage": item.lineageId,
              "data-gather-unit": ctxUnitKey,
              "data-entity-id": widestPc.entityId,
              "pointer-events": "none",
            }, { text: sideTxt }));
            if (hasDrill && rightRoom >= tw(sideTxt, fs) + pillW + 6) {
              pushOverviewDrillPill(entry.x1 + 8 + tw(sideTxt, fs), entry.y + (h - pillH) / 2);
            }
          }
        } else if (leftRoom >= 28) {
          const sideTxt = clip(displayTitle, fs, leftRoom, tw);
          if (sideTxt) {
            fullInlineShown = sideTxt === displayTitle;
            layers.labels.push(el("text", {
              x: entry.x0 - 4.5,
              y: entry.y + h / 2 + fs * 0.35,
              "text-anchor": "end",
              "font-size": fs,
              fill: PAL.ink,
              "font-family": FONT,
              class: "tv-label tv-ctx-inline-label",
              "data-lineage": item.lineageId,
              "data-gather-unit": ctxUnitKey,
              "data-entity-id": widestPc.entityId,
              "pointer-events": "none",
            }, { text: sideTxt }));
          }
        }
      }

      if (isThin || !fullInlineShown) {
        const firstPc = pieces[0];
        const baseHover = item.foldedCount > 0 ? `${item.label}［辖${item.foldedCount}司］` : item.label;
        const hoverTitle = item.destTitle ? `${baseHover} → ${item.destTitle}` : baseHover;
        const hoverW = tw(hoverTitle, 11.5);
        const hoverX = Math.max(plotLeft + 4, Math.min(firstPc.x0 + 2, plotRight - hoverW - 8));
        layers.callouts.push(el("text", {
          x: hoverX,
          y: firstPc.y + h / 2 + 4,
          "font-size": 11.5,
          "font-weight": 700,
          fill: PAL.ink,
          "font-family": FONT,
          class: "tv-ctx-hover-label",
          style: "display:none",
          "data-ctx-lineage": item.lineageId,
          "data-gather-unit": ctxUnitKey,
          "pointer-events": "none",
        }, { text: hoverTitle }));
      }

      const isCtxSelected = Boolean(
        selectedIds.has(item.entityId)
        || (item.members || []).some((eid) => selectedIds.has(eid)),
      );
      const isInsideSubDrawer = entry.hostLinId != null && entry.hostLinId !== tm.rootLineageId;
      if (!isThin && isCtxSelected && pieces.length && ctx.clusterTracks?.length) {
        // 12 方案 §5.2：总览态/抽屉内单击先选中查详情，在选中条带右端呈现轻巧「详图 ↗」入口，点此或双击才切入蓝色独立聚焦
        const focusAnchor = pieces.reduce((best, cur) => (cur.x1 > best.x1 ? cur : best), pieces[0]);
        const fpText = "详图 ↗";
        const fpW = Math.ceil(tw(fpText, 9.2) + 10);
        const fpH = Math.min(13.6, Math.max(11.5, h - 2.4));
        const fpX = (focusAnchor.x1 - focusAnchor.x0 >= fpW + 38 && item.foldedCount === 0)
          ? (focusAnchor.x1 - fpW - 4)
          : Math.min(plotRight - fpW - 6, focusAnchor.x1 + 5);
        const fpY = focusAnchor.y + (h - fpH) / 2;
        layers.callouts.push(g({
          class: "tv-ov-focus-pill",
          "data-lineage": item.lineageId,
          "data-gather-unit": ctxUnitKey,
          "data-entity-id": item.entityId,
        }, [
          el("rect", {
            x: fpX, y: fpY, width: fpW, height: fpH, rx: 2.8, ry: 2.8,
            fill: PAL.selectedStroke, stroke: PAL.selectedStroke, "stroke-width": 0.7,
          }),
          el("text", {
            x: fpX + fpW / 2, y: fpY + fpH / 2 + 3.1,
            "text-anchor": "middle", "font-size": 9.2, "font-weight": 600,
            fill: "#fcfbf8", "font-family": FONT, "pointer-events": "none",
          }, { text: fpText }),
        ], {
          focusSubEntityId: isInsideSubDrawer ? null : item.entityId,
          focusDrawerSubEntityId: isInsideSubDrawer ? item.entityId : null,
          entityId: item.entityId,
          title: `进入「${item.shortLabel}」独立聚焦详图`,
          tip: "在原画布平滑切换至该机构完整单机构沿革与分合流带",
        }));
      }

      const spanSummary = item.firstStart === item.lastEnd && pieces.some(p => p.monthOnly)
        ? `${tm.labelOf(item.firstStart)}（月内起止）`
        : `${tm.labelOf(item.firstStart)}—${tm.labelOf(item.lastEnd)}`;
      const destNote = item.destTitle ? ` · 后期改隶${item.destTitle}` : "";
      const clusterNote = item.clusterSize >= 2
        ? ` · 同簇分合关联（${item.clusterSize} 司：${item.clusterMemberLabels.slice(0, 5).join("、")}${item.clusterSize > 5 ? "等" : ""}）`
        : item.structEvents?.length
          ? ` · 含 ${item.structEvents.length} 处并分/改置演变`
          : "";
      const clickHint = isInsideSubDrawer
        ? "单击原位展开本司跨部演变 · 双击或点「详图 ↗」进蓝色独立聚焦详图"
        : (!isThin && ctx.clusterTracks?.length)
          ? "单击选中查原文并高亮连线 · 双击或点「详图 ↗」进独立聚焦详图"
          : "单击原位切入单体聚焦视图";
      layers.bands.push(g({
        class: `band tv-ctx-item${isThin ? " is-thin-ctx" : " is-overview-ctx"}${isCtxSelected ? " is-selected" : ""}`,
        "data-lineage": item.lineageId,
        "data-gather-unit": ctxUnitKey,
        "data-entity-id": item.entityId,
        "data-dest-group": item.destKey,
        "data-cluster-id": item.clusterId || null,
      }, children, {
        entityId: item.entityId,
        lineageId: item.lineageId,
        gatherUnitKey: ctxUnitKey,
        clusterId: item.clusterId || null,
        contextHostLinId: entry.hostLinId ?? tm.rootLineageId,
        isContext: true,
        isOverviewCardMember: Boolean(!isThin && ctx.clusterTracks?.length && !isInsideSubDrawer),
        title: item.label,
        tip: `${spanSummary}${destNote}${clusterNote} ｜ ${clickHint}`,
        pieces: pieces.map((p) => ({ x0: p.x0, x1: p.x1, entityId: p.entityId, label: p.label, t0: p.t0, t1: p.t1 })),
      }));
    }

    // 母框底部：仅借用母机构泛期（无自身具体起止年月）的紧凑多列虚线名签网格
    if (ctx.broadChipBlock) {
      const blk = ctx.broadChipBlock;
      layers.grid.push(el("line", {
        x1: blk.x0,
        y1: blk.topY + 1,
        x2: blk.x1,
        y2: blk.topY + 1,
        stroke: PAL.bandStroke,
        "stroke-width": 0.7,
        "stroke-opacity": 0.45,
        "stroke-dasharray": "3 2.6",
      }));
      const caption = blk.hasSubFocus
        ? `泛期隶属 · 具体年月未载（${blk.count} 司）：`
        : `泛期隶属 · 具体起止年月未载（共 ${blk.count} 司，不画满宽假色带；单击聚焦核查 / 双击入详图）：`;
      layers.labels.push(el("text", {
        x: blk.x0 + 2,
        y: blk.topY + (blk.hasSubFocus ? 10 : 12.5),
        "font-size": blk.hasSubFocus ? 9.2 : 10,
        fill: PAL.muted,
        "font-family": FONT,
        "pointer-events": "none",
      }, { text: clip(caption, blk.hasSubFocus ? 9.2 : 10, blk.x1 - blk.x0 - 4, tw) }));

      for (const cell of blk.cells) {
        const { item, x: cx, y: cy, w: cw, h: ch, fontSize: cfs } = cell;
        const chipLabel = clip(item.label, cfs, cw - 8, tw);
        layers.bands.push(g({
          class: `band tv-ctx-item tv-ctx-broad-chip${blk.hasSubFocus ? " is-thin-ctx" : " is-overview-ctx"}`,
          "data-lineage": item.lineageId,
          "data-gather-unit": String(item.lineageId),
          "data-entity-id": item.entityId,
        }, [
          el("rect", {
            x: cx,
            y: cy,
            width: cw,
            height: ch,
            rx: 2,
            fill: blk.hasSubFocus ? "rgba(251,250,247,0.52)" : PAL.nested,
            stroke: "#b5a897",
            "stroke-width": 0.85,
            "stroke-opacity": blk.hasSubFocus ? 0.45 : 0.85,
            class: "tv-ctx-bar",
          }),
        ], {
          entityId: item.entityId,
          lineageId: item.lineageId,
          gatherUnitKey: String(item.lineageId),
          isContext: true,
          title: item.label,
          tip: "史料仅载泛期隶属（未载具体起止年月） ｜ 单击展开聚焦核查 · 双击进入该机构详图",
          pieces: [{ x0: cx, x1: cx + cw, entityId: item.entityId, label: item.label, t0: item.firstStart, t1: item.lastEnd }],
        }));
        if (chipLabel) {
          layers.labels.push(el("text", {
            x: cx + cw / 2,
            y: cy + ch / 2 + cfs * 0.35,
            "text-anchor": "middle",
            "font-size": cfs,
            fill: blk.hasSubFocus ? PAL.muted : PAL.ink,
            "font-family": FONT,
            class: "tv-label tv-ctx-chip-label",
            "data-lineage": item.lineageId,
            "data-gather-unit": String(item.lineageId),
            "data-entity-id": item.entityId,
            "pointer-events": "none",
          }, { text: chipLabel }));
        }
        used.add("fuzzy_fade");
      }
    }
  }

  // ── 8. 事件注记（带垂直对齐引导虚线 + 8 类官方矢量微标；交互页面已有左栏时间线与悬停卡，按 showFooterNotes 关停画布底文字墙）
  if (showFooterNotes) {
    for (const c of geo.callouts) {
      const text = clip(c.text, 10, c.maxW, tw);
      const iconX = c.alignRight ? c.cx - 4 : c.cx + 4;
      const textX = c.alignRight ? c.cx - 11 : c.cx + 11;
      const leader = c.anchorY != null && c.y - 8 > c.anchorY + 4
        ? [el("line", { x1: c.cx, y1: c.anchorY + 2, x2: c.cx, y2: c.y - 7, stroke: "#d4cdc0", "stroke-width": 0.75, "stroke-dasharray": "2 2.2" })]
        : [];
      layers.callouts.push(g({ class: "tv-callout" }, [
        ...leader,
        ...renderVectorIcon(c.iconKind, iconX, c.y - 3.3),
        el("text", { x: textX, y: c.y, "text-anchor": c.alignRight ? "end" : "start", "font-size": 10, fill: PAL.ink, "font-family": FONT }, { text }),
      ], { tip: `${c.ev.time || c.ev.label}：${c.ev.text}` }));
    }
  }

  // ── 9. 时间未载托盘（上下级机构 + 编制官职）
  for (const [cards, kind] of [[geo.supCards, "superior"], [geo.subCards, "sub"]]) {
    if (!cards) continue;
    layers.cards.push(el("text", { x: plotLeft + 6, y: cards.top + 14, "font-size": 10.5, fill: PAL.muted, "font-family": FONT }, { text: cards.prefix }));
    for (const cell of cards.cells) {
      const isSup = kind === "superior";
      const label = isSup && cell.item.id != null ? `${cell.item.title} ↗` : cell.item.title;
      layers.cards.push(g({ class: `band tv-undated-${kind}`, "data-entity-id": cell.item.id ?? "" }, [
        el("rect", { x: cell.x, y: cell.y, width: cell.w, height: cell.h, rx: 3, fill: isSup ? "rgba(220,233,242,0.72)" : PAL.nested, stroke: isSup ? "#7894a8" : "#a89984", "stroke-width": 0.9 }),
        el("text", { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 + 3.8, "text-anchor": "middle", "font-size": 11, fill: isSup ? PAL.frameInk : PAL.ink, "font-family": FONT }, { text: label }),
      ], { entityId: cell.item.id, title: cell.item.title, tip: isSup ? `${cell.item.text || ""}（隶属起止年份原文未载）` : `${cell.item.title}（时间未载）`, external: isSup }));
      used.add("undated_tray");
    }
  }
  if (geo.staffCards) {
    const sc = geo.staffCards;
    layers.cards.push(el("text", { x: plotLeft + 6, y: sc.top + 14, "font-size": 10.5, fill: PAL.muted, "font-family": FONT }, { text: sc.prefix }));
    for (const cell of sc.cells) {
      layers.cards.push(g({ class: "band tv-undated-staff", "data-entity-id": cell.item.id ?? "" }, [
        el("rect", { x: cell.x, y: cell.y + 1.5, width: cell.w, height: cell.h - 3, rx: (cell.h - 3) / 2, fill: "#f9f3f6", stroke: "#b58ca3", "stroke-width": 0.9 }),
        el("text", { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 + 3.5, "text-anchor": "middle", "font-size": 10, fill: PAL.staffText, "font-family": FONT }, { text: cell.label }),
      ], {
        entityId: cell.item.id,
        staff: true,
        factInspect: buildUndatedStaffFact(tm, cell.item),
        title: cell.label,
        tip: `${cell.item.orgTitle || "本司"} · 任职起止年份原文未载（年代未载托盘）`,
      }));
    }
    if (sc.morePill) {
      const mp = sc.morePill;
      layers.cards.push(g({ class: "tv-undated-staff-more" }, [
        el("rect", { x: mp.x, y: mp.y + 1, width: mp.w, height: mp.h - 2, rx: (mp.h - 2) / 2, fill: "#f2e5ed", stroke: PAL.staffStroke, "stroke-width": 0.9 }),
        el("text", { x: mp.x + mp.w / 2, y: mp.y + mp.h / 2 + 3.5, "text-anchor": "middle", "font-size": 10, "font-weight": 600, fill: PAL.staffText, "font-family": FONT, "pointer-events": "none" }, { text: mp.text }),
      ], {
        title: `时间未载官职（共 ${mp.total} 职）`,
        tip: "点击原地展开全部无纪年官职清单并可查看原典引文",
        undatedStaffTray: (sc.allItems || []).map((it) => ({
          ...it,
          factInspect: buildUndatedStaffFact(tm, it),
        })),
      }));
    }
    used.add("undated_tray");
  }

  const depictedDuties = new Set(geo.veins.flatMap(v => v.ruleKeys || []));
  // 先绘 #16/#17 下挂花青托屉，再绘 #18/#19/#24 等端徽与调额微标，确保同点双环「官」压在托屉顶缝之上。
  const orderedRuleMarks = [...geo.ruleMarks].sort((a, b) => {
    const aShelf = (a.code === 16 || a.code === 17) ? 0 : 1;
    const bShelf = (b.code === 16 || b.code === 17) ? 0 : 1;
    return aShelf - bShelf;
  });
  for (const mark of orderedRuleMarks) {
    const suppressDutyOverlay = depictedDuties.has(mark.key) || (mark.code === 15 && geo.ribbons.some(({kind,tr}) =>
      kind === (mark.rule.kind === "duty_transfer" ? "duty" : mark.rule.kind) && tr.eventId != null && tr.eventId === mark.eventId &&
      tr.moment === mark.moment && mark.rows.some(r => r.targetIds.includes(tr.dutyId))));
    layers.callouts.push(drawRuleMark(mark, { el, g, palette: PAL, font: FONT, suppressDutyOverlay, tw, clipText: clip, fmtMoment, tm }));
  }
  if (drawConcurrentFrames(tm,geo,layers,{x,el,g,palette:PAL,extraDefs}).size) used.add("shared");

  // ── 10. 模型透视（X-Ray）解剖叠加层：直观展示「稳态片 S_k」与「共享膨胀交界缝 Δ_k = [x⁻, x⁺]」
  if (geo.xray) {
    const xr = geo.xray;
    const SLICE_BG = "rgba(58, 107, 148, 0.05)";
    const SLICE_HEAD = "rgba(58, 107, 148, 0.14)";
    const SLICE_STROKE = "#3a6b94";
    const GAP_BG = "rgba(198, 102, 34, 0.11)";
    const GAP_HEAD = "rgba(198, 102, 34, 0.22)";
    const GAP_STROKE = "#b85818";

    for (const sl of xr.slices) {
      const w = sl.x1 - sl.x0;
      if (w < 1.5) continue;
      layers.grid.push(el("rect", {
        x: sl.x0, y: xr.zoneTop, width: w, height: Math.max(0, xr.zoneBottom - xr.zoneTop),
        fill: SLICE_BG, stroke: "none", class: "tv-xray-slice-bg",
      }));
      const headLabel = w >= 88 ? `稳态片 S${sl.index}（${sl.activeCount}轨平直）` : w >= 30 ? `S${sl.index}` : "";
      const headNodes = [
        el("rect", {
          x: sl.x0 + 0.5, y: xr.barY, width: Math.max(1, w - 1), height: xr.barH, rx: 3,
          fill: SLICE_HEAD, stroke: SLICE_STROKE, "stroke-width": 0.9,
        }),
      ];
      if (headLabel) {
        headNodes.push(el("text", {
          x: (sl.x0 + sl.x1) / 2, y: xr.barY + 13.6, "text-anchor": "middle",
          "font-size": w >= 88 ? 9.6 : 9.2, "font-weight": 600, fill: "#214868", "font-family": FONT,
          "pointer-events": "none",
        }, { text: headLabel }));
      }
      layers.ruler.push(g({ class: "tv-xray-slice-head" }, headNodes, {
        title: `稳态时间片 S${sl.index}（${sl.label0} – ${sl.label1}）`,
        tip: `片内状态四元组恒定（仅画水平方案B套框，零曲线）｜ 在位：${sl.summary}`,
      }));
    }

    for (const gp of xr.gaps) {
      const w = Math.max(2, gp.x1 - gp.x0);
      layers.grid.push(
        el("rect", {
          x: gp.x0, y: xr.zoneTop, width: w, height: Math.max(0, xr.zoneBottom - xr.zoneTop),
          fill: GAP_BG, stroke: "none", class: "tv-xray-gap-bg",
        }),
      );
      // 透视虚线与轻橙色半透覆层置顶，避免被连续外框（如三司）实色填充遮盖
      layers.ruler.push(
        el("rect", {
          x: gp.x0, y: xr.zoneTop, width: w, height: Math.max(0, xr.zoneBottom - xr.zoneTop),
          fill: GAP_STROKE, "fill-opacity": 0.075, stroke: "none", "pointer-events": "none", class: "tv-xray-gap-overlay",
        }),
        el("line", {
          x1: gp.x0, y1: xr.zoneTop, x2: gp.x0, y2: xr.zoneBottom,
          stroke: GAP_STROKE, "stroke-width": 0.95, "stroke-opacity": 0.68, "stroke-dasharray": "3 2.4", "pointer-events": "none",
        }),
        el("line", {
          x1: gp.x1, y1: xr.zoneTop, x2: gp.x1, y2: xr.zoneBottom,
          stroke: GAP_STROKE, "stroke-width": 0.95, "stroke-opacity": 0.68, "stroke-dasharray": "3 2.4", "pointer-events": "none",
        }),
      );
      const headNodes = [
        el("rect", {
          x: gp.x0, y: xr.barY, width: w, height: xr.barH, rx: 3,
          fill: GAP_HEAD, stroke: GAP_STROKE, "stroke-width": 1.0,
        }),
      ];
      if (w >= 16) {
        headNodes.push(el("text", {
          x: (gp.x0 + gp.x1) / 2, y: xr.barY + 13.6, "text-anchor": "middle",
          "font-size": 9.0, "font-weight": 700, fill: "#8f3d08", "font-family": YEAR_FONT,
          "pointer-events": "none",
        }, { text: `Δ${gp.index}` }));
      }
      layers.ruler.push(g({ class: "tv-xray-gap-head" }, headNodes, {
        title: `共享交界缝 Δ${gp.index} = [x⁻, x⁺]（时刻 t_${gp.index} = ${gp.timeLabel}）`,
        tip: gp.ops.length
          ? `缝内统一执行保序 Hermite 过渡与跨轨 Flow：${gp.ops.join("；")}`
          : "分界时刻过渡缝（未变轨道退化为水平直线穿过）",
      }));
    }

    for (const cut of xr.instantCuts || []) {
      layers.ruler.push(el("line", {
        x1: cut.x, y1: xr.zoneTop, x2: cut.x, y2: xr.zoneBottom,
        stroke: SLICE_STROKE, "stroke-width": 0.9, "stroke-opacity": 0.45, "stroke-dasharray": "2 2.5", "pointer-events": "none",
      }));
    }
    for (const pt of xr.tangentDots) {
      layers.ruler.push(el("circle", {
        cx: pt.x, cy: pt.y, r: 2.3,
        fill: "#fff", stroke: GAP_STROKE, "stroke-width": 1.2,
        class: "tv-xray-tangent-dot", "pointer-events": "none",
      }));
    }

    const bannerW = plotRight - plotLeft;
    layers.legend.push(g({ class: "tv-xray-banner" }, [
      el("rect", {
        x: plotLeft, y: xr.bannerY, width: bannerW, height: 19, rx: 3,
        fill: "rgba(58, 107, 148, 0.08)", stroke: "rgba(58, 107, 148, 0.35)", "stroke-width": 0.8,
      }),
      el("text", {
        x: plotLeft + 8, y: xr.bannerY + 13.2, "font-size": 9.8, fill: "#233c52", "font-family": FONT,
      }, {
        text: "【模型透视】 蓝列 S_k = 稳态时间片（四元组恒定，仅排水平方案B套框，高度仅由当前内嵌下属决定） ｜ 橙廊 Δ_k = [x⁻, x⁺] 共享交界缝（所有 S 弯、扩缩框与 Flow 严格约束在缝内，圆点 ● 为水平相切端点）",
      }),
    ]));
  }
  return { layers, used, extraDefs: extraDefs.join("") };
}

export { sCurveYAt };

/** 离线导出：场景 → SVG 字符串。 */
export function sceneToSvgString(scene, { width, height, plotRight }) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const attrs = (a) => Object.entries(a || {}).filter(([, v]) => v != null && v !== "").map(([k, v]) => `${k}="${esc(v).replace(/"/g, "&quot;")}"`).join(" ");
  const node = (n) => {
    if (n.tag === "g") return `<g ${attrs(n.attrs)}>${(n.children || []).map(node).join("")}</g>`;
    if (n.text != null) return `<${n.tag} ${attrs(n.attrs)}>${esc(n.text)}</${n.tag}>`;
    return `<${n.tag} ${attrs(n.attrs)}/>`;
  };
  const order = ["grid", "bands", "ribbons", "labels", "callouts", "cards", "ruler", "legend"];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<defs>${defsMarkup(plotRight, width, scene.extraDefs)}</defs><rect width="${width}" height="${height}" fill="${PAL.paper}"/>`
    + order.map((k) => `<g class="layer-${k}">${scene.layers[k].map(node).join("")}</g>`).join("")
    + "</svg>";
}

export function defsMarkup(plotRight, width, extraDefs = "") {
  return `<linearGradient id="tv-fade-grad" gradientUnits="userSpaceOnUse" x1="${plotRight - 34}" y1="0" x2="${plotRight + 2}" y2="0"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>`
    + `<mask id="tv-right-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="100000"><rect x="0" y="0" width="${plotRight - 34}" height="100000" fill="#fff"/><rect x="${plotRight - 34}" y="0" width="${width - plotRight + 34}" height="100000" fill="url(#tv-fade-grad)"/></mask>`
    + `<linearGradient id="tv-flow-up" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${PAL.ribbonWash}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.ribbonWash}" stop-opacity="0.45"/></linearGradient>`
    + `<linearGradient id="tv-flow-down" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PAL.ribbonWash}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.ribbonWash}" stop-opacity="0.45"/></linearGradient>`
    + `<linearGradient id="tv-reorg-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${PAL.reorgA}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.reorgB}" stop-opacity="0.88"/></linearGradient>`
    + `<linearGradient id="tv-ov-bridge-grad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f2ece0" stop-opacity="0.95"/><stop offset="0.55" stop-color="#f8f5ef" stop-opacity="0.96"/><stop offset="1" stop-color="#ffffff" stop-opacity="1"/></linearGradient>`
    + `<linearGradient id="tv-leg-fade-fill" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAL.staffFill}" stop-opacity="1"/><stop offset="0.38" stop-color="${PAL.staffFill}" stop-opacity="0.92"/><stop offset="1" stop-color="${PAL.staffFill}" stop-opacity="0.04"/></linearGradient>`
    + `<linearGradient id="tv-leg-fade-stroke" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAL.staffStroke}" stop-opacity="1"/><stop offset="0.38" stop-color="${PAL.staffStroke}" stop-opacity="0.9"/><stop offset="1" stop-color="${PAL.staffStroke}" stop-opacity="0.08"/></linearGradient>`
    + `<marker id="tv-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.bridge}"/></marker>`
    + `<marker id="tv-arrow-duty" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.duty}"/></marker>`
    + extraDefs;
}

/** 底部图例（仅列出本图实际用到的编码；凡出现青绿外框或参演伙伴时首部清晰交代底色角色）。 */
export function buildLegend(used, { plotLeft, plotRight, y, textWidth }) {
  const showRoleSwatches = used.has("frame") || used.has("peer");
  const items = [
    ...(showRoleSwatches ? [["focus_role", "当前焦点"]] : []),
    ...(used.has("peer") ? [["peer_role", "参演机构"]] : []),
    ...(used.has("frame") ? [["frame_role", "外部上级"]] : []),
    ["start", "始置 / 重设"],
    ["abolish", "罢废 / 暂止"],
    ["rename", "改名"],
    ["bend", "进出上级"],
    ["shared", "两上级共同统辖"],
    ["unframed", "隶属时间未定"],
    ["merge", "并入 / 分出流带"],
    ["ov_merge", "合并 / 并入"],
    ["ov_split", "分拆 / 分出"],
    ["ov_reorg", "改置"],
    ["reorganize", "改置"],
    ["duty", "职事脉线"],
    ["duty_cont", "原职续连"],
    ["staff", used.has("clerk") ? "官员" : "编制"],
    ["clerk", "吏员"],
    ["staff_cont", "同职续连"],
    ["bounded", "区间模糊"],
    ["fuzzy_fade", "未载 / 推定渐淡"],
    ["undated_tray", "年代未载"],
    ["link", "其他关联"],
  ].filter(([key]) => key.endsWith("_role") || used.has(key));
  const nodes = [];
  if (!items.length) return nodes;
  let lx = plotLeft + 2;
  nodes.push(el("text", { x: lx, y: y + 11, "font-size": 10, fill: PAL.muted, "font-family": FONT }, { text: "编码图例：" }));
  lx += textWidth("编码图例：", 10) + 6;
  for (const [key, label] of items) {
    const w = 24 + textWidth(label, 9.6) + 14;
    if (lx + w > plotRight - 4) break;
    const sx = lx, sy = y + 4;
    if (key === "focus_role") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band, stroke: PAL.bandStroke, "stroke-width": 1.0 }));
    else if (key === "peer_role") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.peer, stroke: PAL.peerStroke, "stroke-width": 0.9 }));
    else if (key === "frame_role") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.frameL1, stroke: PAL.frameStroke, "stroke-width": 0.95 }));
    else if (key === "start") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band }), el("line", { x1: sx + 1, y1: sy, x2: sx + 1, y2: sy + 10, stroke: PAL.startOuter, "stroke-width": 2 }), el("line", { x1: sx + 4, y1: sy, x2: sx + 4, y2: sy + 10, stroke: PAL.startInner, "stroke-width": 0.9 }));
    else if (key === "abolish") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band }), el("line", { x1: sx + 17, y1: sy, x2: sx + 17, y2: sy + 10, stroke: PAL.stop, "stroke-width": 2.1 }));
    else if (key === "restore") nodes.push(el("line", { x1: sx, y1: sy + 3, x2: sx + 18, y2: sy + 3, stroke: PAL.bridge, "stroke-width": 1, "stroke-dasharray": "3 2" }), el("line", { x1: sx, y1: sy + 7, x2: sx + 18, y2: sy + 7, stroke: PAL.bridge, "stroke-width": 1, "stroke-dasharray": "3 2" }));
    else if (key === "rename") nodes.push(
      el("rect", { x: sx, y: sy + 2, width: 22, height: 8.5, rx: 2, fill: PAL.band, stroke: PAL.bandStroke, "stroke-width": 0.8 }),
      el("line", { x1: sx + 11, y1: sy + 4.5, x2: sx + 11, y2: sy + 10, stroke: PAL.bandStroke, "stroke-width": 0.85, "stroke-opacity": 0.55, "stroke-dasharray": "2 1.8" }),
      el("rect", { x: sx + 3, y: sy - 1.5, width: 16, height: 7.6, rx: 3.8, fill: "#fcfaf5", stroke: PAL.bandStroke, "stroke-width": 0.75 }),
      el("text", { x: sx + 11, y: sy + 4.2, "text-anchor": "middle", "font-size": 5.8, fill: PAL.ink, "font-family": FONT }, { text: "改名" }),
    );
    else if (key === "bend") nodes.push(el("path", { d: `M${sx},${sy + 8} C${sx + 10},${sy + 8} ${sx + 10},${sy + 1} ${sx + 20},${sy + 1}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.1 }));
    else if (key === "unframed") nodes.push(el("rect", { x:sx, y:sy, width:18, height:10,
      fill:PAL.band, stroke:PAL.bandStroke, "stroke-dasharray":"2 2" }));
    else if (key === "shared") nodes.push(el("rect", { x:sx, y:sy, width:18, height:10,
      fill:"url(#tv-shared-frame-hatch)", stroke:PAL.frameStroke, "stroke-width":0.8 }));
    else if (key === "merge") nodes.push(
      el("path", { d: `M${sx},${sy + 6} L${sx},${sy + 10} C${sx + 9},${sy + 10} ${sx + 9},${sy + 9} ${sx + 20},${sy + 9} L${sx + 20},${sy + 1} L${sx + 6},${sy + 1} L${sx + 6},${sy + 4} C${sx + 4},${sy + 4} ${sx + 3},${sy + 6} ${sx},${sy + 6} Z`, fill: PAL.band, stroke: PAL.bandStroke, "stroke-width": 0.85 }),
    );
    else if (key === "ov_merge") nodes.push(
      el("circle", { cx: sx + 3, cy: sy + 5, r: 2.2, fill: "#8b6432" }),
      el("line", { x1: sx + 3, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: "#8b6432", "stroke-width": 1.35 }),
      el("path", { d: `M${sx + 13},${sy + 2.2} L${sx + 18.5},${sy + 5} L${sx + 13},${sy + 7.8} Z`, fill: "#8b6432" }),
    );
    else if (key === "ov_split") nodes.push(
      el("circle", { cx: sx + 3, cy: sy + 5, r: 2.2, fill: "#8b6432" }),
      el("line", { x1: sx + 3, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: "#8b6432", "stroke-width": 1.35, "stroke-dasharray": "3 2" }),
      el("path", { d: `M${sx + 13},${sy + 2.2} L${sx + 18.5},${sy + 5} L${sx + 13},${sy + 7.8} Z`, fill: "#8b6432" }),
    );
    else if (key === "ov_reorg") nodes.push(
      el("circle", { cx: sx + 3, cy: sy + 5, r: 2.2, fill: PAL.reorgStroke }),
      el("line", { x1: sx + 3, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: PAL.reorgStroke, "stroke-width": 1.35, "stroke-dasharray": "2.4 1.8" }),
      el("path", { d: `M${sx + 13},${sy + 2.2} L${sx + 18.5},${sy + 5} L${sx + 13},${sy + 7.8} Z`, fill: PAL.reorgStroke }),
    );
    else if (key === "reorganize") nodes.push(el("path", { d: `M${sx},${sy + 2} C${sx + 10},${sy + 2} ${sx + 10},${sy + 9} ${sx + 20},${sy + 9}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 1, "stroke-dasharray": "3 2" }));
    else if (key === "duty") nodes.push(el("line", { x1: sx, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.duty, "stroke-width": 1.65 }));
    else if (key === "duty_cont") nodes.push(
      el("line", { x1: sx, y1: sy + 5, x2: sx + 5, y2: sy + 5, stroke: PAL.duty, "stroke-width": 1.65 }),
      el("line", { x1: sx + 5, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: PAL.duty, "stroke-width": 1.25, "stroke-dasharray": "2.6 2", "stroke-opacity": 0.78 }),
      el("line", { x1: sx + 15, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.duty, "stroke-width": 1.65 }),
    );
    else if (key === "staff") nodes.push(el("rect", { x: sx, y: sy, width: 20, height: 10, rx: 5, fill: PAL.staffFill, stroke: PAL.staffStroke, "stroke-width": 0.9 }));
    else if (key === "clerk") nodes.push(el("rect", { x: sx, y: sy, width: 20, height: 10, rx: 5, fill: PAL.clerkFill, stroke: PAL.clerkStroke, "stroke-width": 0.9 }));
    else if (key === "staff_cont") nodes.push(
      el("rect", { x: sx, y: sy + 1.5, width: 6, height: 7, rx: 3.5, fill: PAL.staffFill, stroke: PAL.staffStroke, "stroke-width": 0.9 }),
      el("line", { x1: sx + 6.2, y1: sy + 5, x2: sx + 13.8, y2: sy + 5, stroke: PAL.staffStroke, "stroke-width": 1.25, "stroke-dasharray": "2.4 1.8", "stroke-opacity": 0.78 }),
      el("rect", { x: sx + 14, y: sy + 1.5, width: 6, height: 7, rx: 3.5, fill: PAL.staffFill, stroke: PAL.staffStroke, "stroke-width": 0.9 }),
    );
    else if (key === "bounded") nodes.push(
      el("path", { d: `M${sx + 5},${sy} L${sx + 10},${sy} L${sx + 10},${sy + 10} L${sx + 5},${sy + 10} A5,5 0 0 1 ${sx + 5},${sy} Z`, fill: PAL.staffFill, stroke: PAL.staffStroke, "stroke-width": 0.9 }),
      el("path", { d: `M${sx + 10},${sy} L${sx + 16.5},${sy} A5,5 0 0 1 ${sx + 16.5},${sy + 10} L${sx + 10},${sy + 10} Z`, fill: "#fdf1ef", stroke: PAL.stop, "stroke-width": 0.9, "stroke-dasharray": "2.0 1.3" }),
      el("path", { d: `M${sx + 13.5},${sy + 3.2} L${sx + 17.1},${sy + 6.8} M${sx + 17.1},${sy + 3.2} L${sx + 13.5},${sy + 6.8}`, fill: "none", stroke: PAL.stop, "stroke-width": 1.1, "stroke-linecap": "round" }),
    );
    else if (key === "fuzzy_fade") nodes.push(
      el("path", { d: `M${sx + 5},${sy} L${sx + 21},${sy} L${sx + 21},${sy + 10} L${sx + 5},${sy + 10} A5,5 0 0 1 ${sx + 5},${sy} Z`, fill: "url(#tv-leg-fade-fill)", stroke: "none" }),
      el("path", { d: `M${sx + 21},${sy} L${sx + 5},${sy} A5,5 0 0 0 ${sx + 5},${sy + 10} L${sx + 21},${sy + 10}`, fill: "none", stroke: "url(#tv-leg-fade-stroke)", "stroke-width": 1.0 }),
    );
    else if (key === "undated_tray") nodes.push(
      el("rect", { x: sx, y: sy - 0.5, width: 21, height: 11, rx: 2.5, fill: "#f5f2eb", stroke: "#d5ccc0", "stroke-width": 0.8 }),
      el("rect", { x: sx + 3, y: sy + 2, width: 15, height: 6, rx: 3, fill: "#f9f3f6", stroke: "#b58ca3", "stroke-width": 0.8 }),
    );
    else nodes.push(el("line", { x1: sx, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.bridge, "stroke-width": 1, "stroke-dasharray": "3 2" }));
    nodes.push(el("text", { x: sx + 24, y: y + 12.5, "font-size": 9.6, fill: PAL.muted, "font-family": FONT }, { text: label }));
    lx += w;
  }
  return nodes;
}
