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
import { gatherUnitKeyOf } from "./hover_gather.js";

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

/** 在已生成的边线起点处切出一段虚线（起止未载）。 */
function splitLeadingDash(d, x0, len) {
  const m = d.match(/^M([-\d.e]+),([-\d.e]+) H([-\d.e]+)/);
  if (!m) return null;
  const y = Number(m[2]);
  const firstH = Number(m[3]);
  if (firstH - x0 < len + 2) return null;
  return { dash: `M${x0},${y} H${x0 + len}`, rest: d.replace(/^M[-\d.e]+,[-\d.e]+/, `M${x0 + len},${y}`) };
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
      + `<stop offset="100%" stop-color="${cB}"/>`
      + `</linearGradient>`,
    );
    return `url(#${gid})`;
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
    // 为展开容器（母机构与打开的二级抽屉）增添建筑感顶部题签色带，拉开纵向结构层次
    if (containerHostIds.has(lin.id) && (lin.role === "root" || lin.role === "peer")) {
      const hdrH = Math.min(24, Math.max(18, geo.titleHOf(lin)));
      const hdrFill = lin.role === "root" ? PAL.rootHeader : PAL.nestedHeader;
      const hdrLine = lin.role === "root" ? PAL.rootHeaderLine : PAL.nestedHeaderLine;
      const realPcs = rg.pieces.filter((p) => !p.stub && p.h >= hdrH + 14);
      for (const pc of realPcs) {
        const w = pc.x1 - pc.x0;
        if (w < 16) continue;
        nodes.push(
          el("rect", {
            x: pc.x0 + 0.5, y: pc.y + 0.5, width: Math.max(1, w - 1), height: hdrH,
            fill: hdrFill, "fill-opacity": 0.92, "pointer-events": "none", class: "tv-container-header-fill",
          }),
          el("line", {
            x1: pc.x0 + 0.5, y1: pc.y + hdrH + 0.5, x2: pc.x1 - 0.5, y2: pc.y + hdrH + 0.5,
            stroke: hdrLine, "stroke-width": 0.75, "pointer-events": "none",
          }),
        );
      }
    }
    // 含二级下辖但尚未打开的同层变化团核心分署（如户部/盐铁部/度支部）：左端内侧补 2.8px 雅青指示条，一眼识别可展开部门
    if (!containerHostIds.has(lin.id) && tm.focusContext?.drillBadgesByLin?.has(lin.id)) {
      const firstReal = rg.pieces.find((p) => !p.stub && (p.x1 - p.x0) >= 18);
      if (firstReal) {
        const leftOff = firstReal.seg?.entryKind === "establish" ? 5.6 : 0.8;
        nodes.push(el("rect", {
          x: firstReal.x0 + leftOff, y: firstReal.y + 0.8, width: 2.8, height: Math.max(4, firstReal.h - 1.6),
          rx: 0.8, fill: PAL.hubAccent, "fill-opacity": 0.88, "pointer-events": "none",
        }));
      }
    }

    // 上下边线
    const uncertainStart = !run.hasStub && !run.startOpen && !run.startReorg &&
      (first.seg.startUncertain || (run.clippedLeft && !first.seg.startAttested));
    const edgeStart = nodes.length;
    for (const [which, edge] of [["top", rg.top], ["bottom", rg.bottom]]) {
      const dashedList = edge.dashed || (edge.dashedD ? [edge.dashedD] : []);
      const strokeList = edge.strokes || edge.strokeParts || [];
      for (const d of dashedList) {
        nodes.push(el("path", { d, fill: "none", stroke: selected ? PAL.selectedStroke : stroke, "stroke-width": selected ? sw + 0.5 : sw, "stroke-dasharray": "4.2 2.8", class: "tv-edge-uncertain" }));
      }
      strokeList.forEach((d, idx) => {
        if (idx === 0 && uncertainStart) {
          const split = splitLeadingDash(d, rg.x0, 22);
          if (split) {
            nodes.push(el("path", { d: split.dash, fill: "none", stroke: selected ? PAL.selectedStroke : stroke, "stroke-width": selected ? sw + 0.5 : sw, "stroke-dasharray": "4.2 2.8" }));
            nodes.push(el("path", { d: split.rest, fill: "none", stroke: selected ? PAL.selectedStroke : stroke, "stroke-width": selected ? sw + 0.5 : sw, class: `tv-edge tv-edge-${which}` }));
            return;
          }
        }
        nodes.push(el("path", { d, fill: "none", stroke: selected ? PAL.selectedStroke : stroke, "stroke-width": selected ? sw + 0.5 : sw, class: `tv-edge tv-edge-${which}` }));
      });
    }

    // 以证据边界裁剪同一条曲线，避免因确定性变化虚构一次机构分合。
    const ranges = [];
    for (const p of rg.pieces) {
      if (p.stub) continue;
      if (p.unframed) {
        used.add("unframed");
        ranges.push({ left:p.x0, right:p.x1, state:"unframed" });
        continue;
      }
      for (const ex of p.seg.existence || []) {
        if (!["possible", "presumed", "weak"].includes(ex.state)) continue;
        const a = Math.max(p.t0,ex.start), b = Math.min(p.t1,ex.end);
        if (b > a) ranges.push({left:x(a),right:x(b),state:ex.state});
      }
    }
    if (ranges.length) {
      if (ranges.some(r => r.state !== "unframed")) used.add("possible");
      const edges = nodes.splice(edgeStart);
      const clipEdges = (left,right,state) => {
        if (right <= left) return;
        const id = "tv-proof-" + extraDefs.length;
        extraDefs.push(`<clipPath id="${id}"><rect x="${left}" width="${right-left}" height="${geo.bottom}"/></clipPath>`);
        for (const edge of edges) {
          const attrs = {...edge.attrs, "clip-path":"url(#"+id+")"};
          if (state === "unframed") {
            attrs["data-affiliation"] = "unresolved";
            attrs["stroke-dasharray"] = "2 2";
          } else attrs["data-existence"] = state;
          if (state === "possible") attrs["stroke-dasharray"] = "4.2 2.8";
          if (state === "presumed" || state === "weak") attrs.opacity = state === "weak" ? 0.2 : 0.55;
          nodes.push({...edge,attrs});
        }
      };
      let cursor = rg.x0 - 1;
      for (const {left,right,state} of ranges.sort((a,b) => a.left-b.left)) {
        clipEdges(cursor,left,"certain");
        clipEdges(Math.max(cursor,left),right,state);
        cursor = Math.max(cursor,right);
      }
      clipEdges(cursor,rg.x1+1,"certain");
    }
    // 左端帽
    const ly0 = first.y, ly1 = first.y + first.h;
    if (run.hasStub) {
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw, "stroke-dasharray": "4.2 2.8" }));
      used.add("possible");
    } else if (run.startOpen) {
      // 由分拆/合成流带平滑接入
    } else if (run.startReorg || run.startSplitInd || first.seg.restored || (first.seg.startAttested && !run.clippedLeft)) {
      nodes.push(el("line", { x1: rg.x0 + 1, y1: ly0, x2: rg.x0 + 1, y2: ly1, stroke: PAL.startOuter, "stroke-width": 2.0 }));
      nodes.push(el("line", { x1: rg.x0 + 4.1, y1: ly0 + 0.4, x2: rg.x0 + 4.1, y2: ly1 - 0.4, stroke: PAL.startInner, "stroke-width": 0.9 }));
      used.add("start");
    } else if (uncertainStart) {
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw, "stroke-dasharray": "4.2 2.8" }));
      used.add("possible");
    } else {
      nodes.push(el("line", { x1: rg.x0, y1: ly0, x2: rg.x0, y2: ly1, stroke, "stroke-width": sw }));
    }

    // 右端帽（汇入流带时敞口无缝衔接；非流带的罢废 / 暂罢 / 改置旧体打朱砂竖线 |）
    const ry0 = last.y, ry1 = last.y + last.h;
    if (run.endOpen) {
      // 光滑汇入流带，不画阻断竖墙（fig06 #11 / #10 / #07）
    } else if (run.abolished || run.endReorg) {
      nodes.push(el("line", { x1: rg.x1 - 1, y1: ry0, x2: rg.x1 - 1, y2: ry1, stroke: PAL.stop, "stroke-width": 2.15, "stroke-dasharray":last.seg.endUncertain ? "4 2" : null }));
      used.add("abolish");
    } else if (fade) {
      // 延至显示范围末端：右端渐隐遮罩
    } else {
      nodes.push(el("line", { x1: rg.x1, y1: ry0, x2: rg.x1, y2: ry1, stroke, "stroke-width": sw, "stroke-dasharray": "4.2 2.8" }));
      used.add("possible");
    }
    if (rg.joints.some((j) => j.topChange)) used.add("bend");

    const nativeGatherUnit = lin.role !== "root" && lin.role !== "frame" ? String(lin.id) : null;
    layers.bands.push(g({
      class: `band tv-band tv-role-${lin.role}${containerHostIds.has(lin.id) ? " tv-is-container" : ""}${selected ? " is-selected" : ""}`,
      "data-lineage": lin.id,
      "data-gather-unit": nativeGatherUnit,
      "data-entity-id": first.seg.entityId,
      "data-member-ids": lin.members.join(","),
      "data-start": !run.hasStub && !run.startOpen && (run.startReorg || run.startSplitInd || first.seg.restored || (first.seg.startAttested && !run.clippedLeft)) ? "activate" : null,
      "data-end": !run.endOpen && (run.abolished || run.endReorg) ? "deactivate" : null,
      mask: fade ? "url(#tv-right-fade)" : null,
    }, nodes, {
      entityId: first.seg.entityId,
      lineageId: lin.id,
      gatherUnitKey: nativeGatherUnit,
      external: lin.role === "frame",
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

    // 机构名称标签（单屏紧凑切片时优先自适应微缩字号以完整显示全名，仅在极窄片下才截断）
    const titleH = geo.titleHOf(lin);
    for (const lab of rg.labels) {
      const narrow = (lab.rawSpan ?? 999) < 52;
      const baseSize = lab.seg.stub ? 11 : lin.role === "root" ? (narrow ? 11.4 : 13) : (narrow ? 10.2 : 11.5);
      const minSize = lin.role === "root" ? 9.2 : 8.8;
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
    }));
    used.add("rename");
  }

  // ── 4. 职事脉线
  for (const v of geo.veins) {
    const nodes = [el("path", { d: v.d, fill: "none", stroke: PAL.duty, "stroke-width": 1.5, "stroke-linecap": "round" })];
    if (v.startDot && Number.isFinite(v.x0) && Number.isFinite(v.y0)) {
      nodes.push(el("circle", { cx: v.x0, cy: v.y0, r: 2.5, fill: PAL.duty }));
    }
    if (v.endStop && Number.isFinite(v.x1) && Number.isFinite(v.y1)) {
      nodes.push(el("line", { x1: v.x1, y1: v.y1 - 4.2, x2: v.x1, y2: v.y1 + 4.2, stroke: PAL.stop, "stroke-width": 2.0 }));
    }
    const labelPlacements = v.labels?.length
      ? v.labels
      : [{ x: v.labelX, y: v.labelY, avail: v.labelAvail, isNested: v.isNested }];
    const lin = lineages.get(v.lineageId);
    for (const lp of labelPlacements) {
      const text = clip(v.label, 9.4, lp.avail, tw);
      if (text && (text === v.label || text.length >= 4)) {
        const lw = tw(text, 9.4) + 8;
        const bg = lin?.role === "root" ? rootFillOf(lin) : (lp.isNested ? nestedFillOf(lin) : PAL.band);
        nodes.push(el("rect", { x: lp.x - lw / 2, y: lp.y - 6.4, width: lw, height: 12.4, fill: bg, "fill-opacity": 0.96 }));
        nodes.push(el("text", { x: lp.x, y: lp.y + 3.3, "text-anchor": "middle", "font-size": 9.4, fill: PAL.dutyText, "font-family": FONT }, { text }));
      }
    }
    layers.labels.push(g({
      class: "norm-duty-vein tv-vein",
      "data-lineage": v.lineageId,
      "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(v.lineageId) : null,
      mask: v.fadeRight ? "url(#tv-right-fade)" : null,
    }, nodes, { tip: `职掌：${v.label}${v.overflow.length ? `；另有 ${v.overflow.join("、")}` : ""}` }));
    used.add("duty");
  }

  // ── 5. 编制胶囊（方案 B · 对称圆徽印：左双环「官」徽起 + 右内嵌朱砂 ✕ 止徽）
  for (const c of geo.capsules) {
    const w = c.strokeWidth ?? 10.2;
    const linecap = c.openStart || c.openEnd ? "butt" : "round";
    const nodes = [
      el("path", { d: c.d, fill: "none", stroke: PAL.staffStroke, "stroke-width": w+2, "stroke-linecap": linecap }),
      el("path", { d: c.d, fill: "none", stroke: PAL.staffFill, "stroke-width": w, "stroke-linecap": linecap }),
    ];
    if (Boolean(c.openStart) !== Boolean(c.openEnd)) {
      const cx = c.openStart ? c.x1 : c.x0, cy = c.openStart ? c.yEnd : c.y;
      nodes.push(el("circle",{cx,cy,r:w/2+1,fill:PAL.staffStroke}),el("circle",{cx,cy,r:w/2,fill:PAL.staffFill}));
    }
    if (!c.openStart && c.startAttested) {
      nodes.push(
        el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 6.1, fill: "#fcfaf5", stroke: "#4e2f4c", "stroke-width": 1.35 }),
        el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 4.3, fill: PAL.staffStroke }),
        el("text", { x: c.x0 + 0.5, y: c.y + 2.2, "text-anchor": "middle", "font-size": 5.6, fill: "#fff", "font-family": FONT, "font-weight": 700 }, { text: "官" }),
      );
    } else if (!c.openStart) {
      nodes.push(
        el("circle", { cx: c.x0 + 1, cy: c.y, r: 4.6, fill: PAL.staffStroke }),
        el("text", { x: c.x0 + 1, y: c.y + 2.4, "text-anchor": "middle", "font-size": 5.8, fill: "#fff", "font-family": FONT, "font-weight": 700 }, { text: "官" }),
      );
    }
    if (!c.openEnd && c.endAbolished) {
      const ex = c.x1 - 0.5;
      const ey = c.yEnd ?? c.y;
      nodes.push(
        el("circle", { cx: ex, cy: ey, r: 4.5, fill: PAL.stop }),
        el("path", { d: `M${ex - 1.9},${ey - 1.9} L${ex + 1.9},${ey + 1.9} M${ex + 1.9},${ey - 1.9} L${ex - 1.9},${ey + 1.9}`, fill: "none", stroke: "#fff", "stroke-width": 1.25, "stroke-linecap": "round" }),
      );
    }
    const label = clip(`${c.item.title}${c.span.quota ? ` ${c.span.quota}员` : ""}`, 9, c.labelAvail ?? (c.x1 - c.x0 - 18), tw);
    if (label) nodes.push(el("text", { x: c.labelX ?? ((c.x0 + c.x1) / 2 + 4), y: (c.labelY ?? c.y) + 3.1, "text-anchor": "middle", "font-size": 9, fill: PAL.staffText, "font-family": FONT }, { text: label }));
    layers.labels.push(g({
      class: "tv-staff",
      "data-entity-id": c.item.official,
      mask: c.fadeRight ? "url(#tv-right-fade)" : null,
    }, nodes, { tip: `${c.item.title}${c.span.quota ? `（${c.span.quota}员）` : ""}`, entityId: c.item.official, staff: true }));
    used.add("staff");
  }

  // ── 6. 跨谱系 Flow 流带（严格对齐 fig05 视觉编码：#10 上下双向实色同体并入、#05 实色敞口析出、#07/#12 实色端对端拆合、#11 部分并入）
  const ribbonUnitsOf = (rb) => {
    const ids = new Set();
    if (rb.kind === "reorg_bundle" && Array.isArray(rb.group)) {
      for (const tr of rb.group) {
        if (tr.source != null) ids.add(String(tr.source));
        if (tr.target != null) ids.add(String(tr.target));
      }
    } else {
      if (rb.tr?.source != null) ids.add(String(rb.tr.source));
      if (rb.tr?.target != null) ids.add(String(rb.tr.target));
    }
    return ids.size ? [...ids].join(",") : null;
  };
  for (const rb of geo.ribbons) {
    const rbUnits = ribbonUnitsOf(rb);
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
      layers.ribbons.push(g({ class: `tv-ribbon tv-port-flow tv-${flowSubtype || "flow"}`, "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 0.96 }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 0.96 }),
      ], { tip: tipText }));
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
      const children = [
        el("path", {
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
          points: "-3.6,-2.7 3.8,0 -3.6,2.7",
          fill: color,
          transform: `translate(${cx.toFixed(2)},${cy.toFixed(2)}) rotate(${deg.toFixed(1)})`,
        }));
      }
      const dutyTip = rb.tr.dutyName ? `（${rb.tr.dutyName}）` : "";
      layers.ribbons.push(g({ class: `tv-connector tv-${rb.kind}`, "data-ribbon-units": rbUnits }, children, {
        tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${dutyTip}${rb.tr.text ? `：${rb.tr.text}` : ""}`,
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
            used.add("possible");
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
      const head = 5.4;
      const half = 3.0;
      const bNodes = [
        // 透明悬停命中带（便于悬停查看演变详情并高亮整束）
        el("rect", {
          x: vb.px - 6, y: vb.minY - 3, width: 12, height: Math.max(8, vb.maxY - vb.minY + 6),
          fill: "#000", "fill-opacity": 0,
        }),
        el("line", {
          x1: vb.px, y1: vb.minY, x2: vb.px, y2: vb.maxY,
          stroke: col, "stroke-width": 1.35, "stroke-dasharray": dash,
          class: "tv-ov-vlink-shaft",
        }),
      ];
      for (const d of vb.dots || []) {
        bNodes.push(el("circle", {
          cx: vb.px, cy: d.y, r: d.hollow ? 2.1 : 2.5,
          fill: d.hollow ? "#f5f2eb" : col,
          stroke: d.hollow ? col : "#f5f2eb",
          "stroke-width": d.hollow ? 1.15 : 0.85,
          class: "tv-ov-vlink-dot",
        }));
      }
      for (const a of vb.arrows || []) {
        const dir = a.dir || 1;
        bNodes.push(el("path", {
          d: `M${vb.px - half},${a.y - dir * head} L${vb.px},${a.y} L${vb.px + half},${a.y - dir * head} Z`,
          fill: col,
          class: "tv-ov-vlink-arrow",
        }));
      }
      // 悬停时在竖线左侧显现单字「合 / 分 / 改」，默认不占位不压字
      bNodes.push(el("text", {
        x: vb.px - 9, y: vb.labelY + 3.5,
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
      for (const pc of pieces) {
        const w = pc.x1 - pc.x0;
        // 选择热区可加宽，实际时段保持原投影宽度。月内起止以点定位，避免画出日差。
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
        if (w < 1) {
          children.push(el("line", {
            x1: center, x2: center, y1: pc.y, y2: pc.y + h,
            stroke: PAL.nestedStroke, "stroke-width": 1, class: "tv-ctx-narrow",
          }));
          continue;
        }
        children.push(el("rect", {
          x: pc.x0,
          y: pc.y,
          width: w,
          height: h,
          rx: isThin ? 1 : 1.4,
          fill: isThin ? PAL.ctxThin : PAL.nested,
          "fill-opacity": isThin ? 0.56 : 1,
          stroke: isThin ? "none" : PAL.nestedStroke,
          "stroke-width": isThin ? null : 0.95,
          "stroke-dasharray": !isThin && pc.uncertain ? "3.6 2.2" : null,
          "data-t0": Number.isFinite(pc.t0) ? pc.t0.toFixed(4) : null,
          "data-t1": Number.isFinite(pc.t1) ? pc.t1.toFixed(4) : null,
          class: "tv-ctx-bar",
        }));
        // 含二级下辖的平铺枢纽（如左藏库、三司开拆司、六部）：左端内侧补 2.8px 雅青标示条，快速定位可展开抽屉
        if (!isThin && item.foldedCount > 0 && pc === pieces[0] && w >= 12) {
          const leftOff = pc.startAttested ? 4.6 : 0.7;
          children.push(el("rect", {
            x: pc.x0 + leftOff, y: pc.y + 0.7, width: 2.6, height: Math.max(4, h - 1.4),
            rx: 0.7, fill: PAL.hubAccent, "fill-opacity": 0.88, "pointer-events": "none",
          }));
        }
        // 确证始置左端双竖线（与右端朱砂罢废竖线呼应）
        if (!isThin && pc.startAttested && w >= 8) {
          children.push(
            el("line", { x1: pc.x0 + 0.9, y1: pc.y, x2: pc.x0 + 0.9, y2: pc.y + h, stroke: PAL.startOuter, "stroke-width": 1.6, "pointer-events": "none" }),
            el("line", { x1: pc.x0 + 3.2, y1: pc.y + 0.5, x2: pc.x0 + 3.2, y2: pc.y + h - 0.5, stroke: PAL.startInner, "stroke-width": 0.7, "pointer-events": "none" }),
          );
          used.add("start");
        }
        if (pc.abolished) {
          children.push(el("line", {
            x1: pc.x1 - 0.6,
            y1: pc.y,
            x2: pc.x1 - 0.6,
            y2: pc.y + h,
            stroke: PAL.stop,
            "stroke-width": isThin ? 1.4 : 1.8,
            "stroke-opacity": isThin ? 0.5 : 0.9,
            class: "tv-ctx-stop",
          }));
          used.add("abolish");
        }
      }

      // 相邻异名分段（改名点）补绘细竖虚缝提示精确改名年
      if (!isThin && pieces.length >= 2) {
        for (let i = 1; i < pieces.length; i += 1) {
          const prev = pieces[i - 1], cur = pieces[i];
          if (prev.label && cur.label && prev.label !== cur.label && Math.abs(cur.x0 - prev.x1) <= 3 && Math.abs(cur.y - prev.y) < 1) {
            const sx = (prev.x1 + cur.x0) / 2;
            children.push(
              el("line", { x1: sx, y1: cur.y, x2: sx, y2: cur.y + h, stroke: PAL.bandStroke, "stroke-width": 0.95, "stroke-dasharray": "2 1.8", "pointer-events": "none" }),
              el("circle", { cx: sx, cy: cur.y, r: 1.6, fill: PAL.bandStroke, "pointer-events": "none" }),
            );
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
            stroke: PAL.nestedStroke,
            "stroke-width": 0.78,
            "stroke-opacity": blk.hasSubFocus ? 0.45 : 0.85,
            "stroke-dasharray": "3.2 2.2",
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
        used.add("possible");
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

  // ── 9. 时间未载卡片
  for (const [cards, kind] of [[geo.supCards, "superior"], [geo.subCards, "sub"]]) {
    if (!cards) continue;
    layers.cards.push(el("text", { x: plotLeft + 6, y: cards.top + 14, "font-size": 10.5, fill: PAL.muted, "font-family": FONT }, { text: cards.prefix }));
    for (const cell of cards.cells) {
      const isSup = kind === "superior";
      const label = isSup && cell.item.id != null ? `${cell.item.title} ↗` : cell.item.title;
      layers.cards.push(g({ class: `band tv-undated-${kind}`, "data-entity-id": cell.item.id ?? "" }, [
        el("rect", { x: cell.x, y: cell.y, width: cell.w, height: cell.h, fill: isSup ? "rgba(205,216,206,0.55)" : PAL.nested, stroke: isSup ? PAL.frameStroke : PAL.bandStroke, "stroke-width": 0.9, "stroke-dasharray": "4.2 2.8" }),
        el("text", { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 + 3.8, "text-anchor": "middle", "font-size": 11, fill: isSup ? PAL.frameInk : PAL.ink, "font-family": FONT }, { text: label }),
      ], { entityId: cell.item.id, title: cell.item.title, tip: isSup ? `${cell.item.text || ""}（隶属起止年份原文未载）` : `${cell.item.title}（时间未载）`, external: isSup }));
      used.add("possible");
    }
  }

  const depictedDuties = new Set(geo.veins.flatMap(v => v.ruleKeys || []));
  for (const mark of geo.ruleMarks) {
    const suppressDutyOverlay = depictedDuties.has(mark.key) || (mark.code === 15 && geo.ribbons.some(({kind,tr}) =>
      kind === (mark.rule.kind === "duty_transfer" ? "duty" : mark.rule.kind) && tr.eventId != null && tr.eventId === mark.eventId &&
      tr.moment === mark.moment && mark.rows.some(r => r.targetIds.includes(tr.dutyId))));
    layers.callouts.push(drawRuleMark(mark, { el, g, palette: PAL, font: FONT, suppressDutyOverlay }));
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
    ["staff", "编制"],
    ["possible", "起止未载"],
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
    else if (key === "duty") nodes.push(el("line", { x1: sx, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.duty, "stroke-width": 1.6 }));
    else if (key === "staff") nodes.push(el("rect", { x: sx, y: sy, width: 20, height: 10, rx: 5, fill: PAL.staffFill, stroke: PAL.staffStroke, "stroke-width": 0.9 }));
    else if (key === "possible") nodes.push(el("rect", { x: sx, y: sy, width: 20, height: 10, fill: PAL.nested, stroke: PAL.bandStroke, "stroke-width": 0.9, "stroke-dasharray": "3 2" }));
    else nodes.push(el("line", { x1: sx, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.bridge, "stroke-width": 1, "stroke-dasharray": "3 2" }));
    nodes.push(el("text", { x: sx + 24, y: y + 12.5, "font-size": 9.6, fill: PAL.muted, "font-family": FONT }, { text: label }));
    lx += w;
  }
  return nodes;
}
