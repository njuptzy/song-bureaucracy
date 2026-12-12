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

export const PAL = {
  ink: "#351704",
  muted: "#756156",
  paper: "#f5f3ec",
  band: "#e8dfd1",
  bandStroke: "#785e46",
  nested: "#fbfaf7",
  frame: "#d4e0d5",
  frameL0: "#c1d0c3",
  frameL1: "#d4e0d5",
  frameL2: "#e1eae2",
  frameL3: "#ebf1ec",
  frameStroke: "#5e7062",
  frameInk: "#253328",
  startOuter: "#563905",
  startInner: "#7d6852",
  stop: "#a0432e",
  duty: "#2c556e",
  dutyText: "#1f4257",
  staffFill: "#efe0ec",
  staffStroke: "#6d4c6b",
  staffText: "#3a2338",
  bridge: "#8a7a6a",
  grid: "#e2ddd2",
  reorgA: "#e8dfd1",
  reorgB: "#cdd8ce",
  reorgStroke: "#7a7a72",
  selectedStroke: "#2f5d7c",
  accent: "#a0432e",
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

export function buildScene(tm, geo, { plotLeft, plotRight, width, x, textWidth, selectedIds = new Set() }) {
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
  const fillOf = (lin, nestedFlag) => (lin.role === "frame" ? frameFillOf(lin) : lin.role === "root" ? PAL.band : nestedFlag ? PAL.nested : PAL.band);
  // 改法 1：按所处状态填色（独立或嵌于青绿上级框时统一为 PAL.band，仅嵌在米色主带内部的子机构 c_1 为 PAL.nested）
  const runFillOf = (lin, rg) => {
    if (lin.role === "frame") return frameFillOf(lin);
    if (lin.role === "root" && !rg.pieces.some(p => p.sharedFrame?.child === lin.id)) return PAL.band;
    const realPieces = rg.pieces.filter((p) => !p.stub);
    if (!realPieces.length) return PAL.band;
    const anyNested = realPieces.some((p) => p.isNested);
    const anyOuter = realPieces.some((p) => !p.isNested);
    if (!anyNested) return PAL.band;
    if (!anyOuter) return PAL.nested;
    stateGradSeq += 1;
    const gid = `tv-state-fill-${stateGradSeq}`;
    const spanW = Math.max(1, rg.x1 - rg.x0);
    const pct = (px) => `${Math.max(0, Math.min(100, ((px - rg.x0) / spanW) * 100)).toFixed(2)}%`;
    const colorOf = (nested) => (nested ? PAL.nested : PAL.band);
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
  const strokeOf = (lin) => (lin.role === "frame" ? PAL.frameStroke : PAL.bandStroke);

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

  for (const rg of ordered) {
    const lin = rg.band.lineage;
    const run = rg.run;
    const fill = runFillOf(lin, rg);
    const stroke = strokeOf(lin);
    const sw = lin.role === "frame" ? 1.05 : lin.role === "root" ? 1.1 : 1.0;
    const first = rg.pieces[0], last = rg.pieces.at(-1);
    const fade = run.continuesRight && !run.endOpen && !run.endReorg && !run.abolished;
    const nodes = [];
    const selected = rg.pieces.some((p) => selectedIds.has(p.seg.entityId));

    // 填充
    nodes.push(el("path", { d: rg.fillD, fill, stroke: "none", class: "tv-fill" }));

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

    layers.bands.push(g({
      class: `band tv-band tv-role-${lin.role}${selected ? " is-selected" : ""}`,
      "data-lineage": lin.id,
      "data-entity-id": first.seg.entityId,
      "data-start": !run.hasStub && !run.startOpen && (run.startReorg || run.startSplitInd || first.seg.restored || (first.seg.startAttested && !run.clippedLeft)) ? "activate" : null,
      "data-end": !run.endOpen && (run.abolished || run.endReorg) ? "deactivate" : null,
      mask: fade ? "url(#tv-right-fade)" : null,
    }, nodes, {
      entityId: first.seg.entityId,
      lineageId: lin.id,
      external: lin.role === "frame",
      pieces: rg.pieces.map((p) => ({ x0: p.x0, x1: p.x1, entityId: p.seg.entityId, label: p.seg.label, t0: p.t0, t1: p.t1 })),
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
      layers.labels.push(el("text", {
        x: lab.cx,
        y: lab.y + boxH / 2 + size * 0.36,
        "text-anchor": "middle",
        "font-size": size,
        "font-weight": lin.role === "root" ? 600 : null,
        fill: lin.role === "frame" ? PAL.frameInk : PAL.ink,
        "font-family": FONT,
        class: "tv-label",
        "pointer-events": "none",
      }, { text }));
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
        fill: "#fcfaf5",
        stroke,
        "stroke-width": 0.9,
        "stroke-dasharray": sm.inferred ? "2.2 1.6" : null,
      }),
      el("text", {
        class: "rename-badge-text",
        x: sm.x,
        y: sm.y0 + (isCompact ? 2.7 : 2.9),
        "text-anchor": "middle",
        "font-size": isCompact ? 7.8 : 8.2,
        fill: sm.role === "frame" ? PAL.frameInk : PAL.ink,
        "font-family": FONT,
        "pointer-events": "none",
      }, { text: isCompact ? "→" : "改名" }),
    );
    layers.labels.push(g({ class: "tv-rename-chevron norm-rename-badge" }, nodes, {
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
        const bg = lin?.role === "root" ? PAL.band : (lp.isNested ? PAL.nested : PAL.band);
        nodes.push(el("rect", { x: lp.x - lw / 2, y: lp.y - 6.4, width: lw, height: 12.4, fill: bg, "fill-opacity": 0.96 }));
        nodes.push(el("text", { x: lp.x, y: lp.y + 3.3, "text-anchor": "middle", "font-size": 9.4, fill: PAL.dutyText, "font-family": FONT }, { text }));
      }
    }
    layers.labels.push(g({
      class: "norm-duty-vein tv-vein",
      "data-lineage": v.lineageId,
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
  for (const rb of geo.ribbons) {
    if (rb.kind === "port_flow") {
      const { xs, xe, sTop, sBot, tTop, tBot, flowSubtype } = rb;
      const fillLin = lineages.get(rb.fillLineage);
      const bodyFill = fillLin?.role === "frame" ? PAL.frame : PAL.band;
      const topD = sCurveD(xs, sTop, xe, tTop);
      const botD = sCurveD(xs, sBot, xe, tBot);
      const fillPath = `M${xs - 0.6},${sTop} L${xs},${sTop} ${topD} L${xe + 0.6},${tTop} L${xe + 0.6},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, xs, sBot)} L${xs - 0.6},${sBot} Z`;
      const srcName = rb.tr.sourceEntity != null ? tm.titleOf(rb.tr.sourceEntity) : "";
      const tgtName = rb.tr.targetEntity != null ? tm.titleOf(rb.tr.targetEntity) : "";
      const tipText = rb.tr.text
        ? `${rb.tr.label} ${srcName && tgtName ? `${srcName} → ${tgtName}：` : ""}${rb.tr.text}`
        : `${rb.tr.label} ${srcName} → ${tgtName}`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-port-flow tv-${flowSubtype || "flow"}` }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
      ], { tip: tipText }));
      used.add("merge");
    } else if (rb.kind === "merge_fusion") {
      const { xs, xe, cuspX, sTop, sBot, yOld, yNew, fromBelow = true } = rb;
      const targetLin = lineages.get(rb.fillLineage);
      const bodyFill = targetLin?.role === "frame" ? PAL.frame : PAL.band;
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
      layers.ribbons.push(g({ class: "tv-ribbon tv-merge_into tv-merge-fusion" }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}（并入加厚）${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "split_fusion") {
      const { xs, xe, cuspX, yOld, yNew, tTop, tBot, toBelow = true } = rb;
      const targetLin = lineages.get(rb.fillLineage);
      const bodyFill = targetLin?.role === "frame" ? PAL.frame : PAL.band;
      const topStart = rb.pTop || (toBelow ? [cuspX, yOld] : [xs, yNew]);
      const botStart = rb.pBot || (toBelow ? [xs, yNew] : [cuspX, yOld]);
      const topD = sCurveD(topStart[0], topStart[1], xe, tTop);
      const botD = sCurveD(botStart[0], botStart[1], xe, tBot);
      const coverY = rb.coverY ?? (toBelow ? (Math.min(yOld, yNew) - 1.5) : (Math.max(yOld, yNew) + 1.5));
      const fillPath = toBelow
        ? `M${botStart[0] - 0.8},${botStart[1]} L${botStart[0]},${botStart[1]} L${botStart[0]},${coverY} L${topStart[0]},${coverY} L${topStart[0]},${topStart[1]} ${topD} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, botStart[0], botStart[1])} Z`
        : `M${topStart[0] - 0.8},${topStart[1]} L${topStart[0]},${topStart[1]} L${topStart[0]},${coverY} L${botStart[0]},${coverY} L${botStart[0]},${botStart[1]} ${botD} L${xe + 0.8},${tBot} L${xe + 0.8},${tTop} L${xe},${tTop} ${sCurveD(xe, tTop, topStart[0], topStart[1])} Z`;
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out tv-split-fusion" }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${topStart[0]},${topStart[1]} ${topD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
        el("path", { d: `M${botStart[0]},${botStart[1]} ${botD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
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
      const targetLin = lineages.get(rb.fillLineage);
      const bodyFill = targetLin?.role === "frame" ? PAL.frame : PAL.band;
      const inset = fromBelow ? -1.5 : 1.5;
      const samples = rb.edgeSamples || [[landL, yL], [landR, yR]];
      const orderedSamples = fromBelow ? samples : [...samples].reverse();
      const capPoly = orderedSamples.map(([px, py]) => `L${px},${py + inset}`).join(" ");
      const fill = isPartial
        ? `M${xs},${sTop} ${topD} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} Z`
        : `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} ${capPoly} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}` }, [
        el("path", { d: fill, fill: isPartial ? (fromBelow ? "url(#tv-flow-up)" : "url(#tv-flow-down)") : bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": isPartial ? 0.9 : 1.0, "stroke-dasharray": isPartial ? "3 2" : null }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": isPartial ? 0.9 : 1.0, "stroke-dasharray": isPartial ? "3 2" : null }),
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
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out" }, [
        el("path", { d: fill, fill: flowFill, stroke: "none" }),
        el("path", { d: `M${depTop},${yTop} ${topD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
        el("path", { d: `M${depBot},${yBot} ${botD}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "merge_synth" || rb.kind === "split_whole") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      const upper = sCurveD(xs, sTop, xe, tTop);
      const lower = sCurveD(xe, tBot, xs, sBot);
      const fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${upper} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${lower} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}` }, [
        el("path", { d: fillPath, fill: PAL.band, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${upper} M${xe},${tBot} ${lower}`, fill: "none", stroke: PAL.bandStroke, "stroke-width": 1.0 }),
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
        el("text", { x: w.cx, y: w.cy - 2.5, "text-anchor": "middle", "font-size": 8.4, fill: "#4e5f52", "font-family": FONT, "pointer-events": "none" }, { text: "改" }),
        el("text", { x: w.cx, y: w.cy + 8.5, "text-anchor": "middle", "font-size": 8.4, fill: "#4e5f52", "font-family": FONT, "pointer-events": "none" }, { text: "置" }),
      );
      const srcStr = (rb.tr.sourceNames || []).join("、");
      const tgtStr = (rb.tr.targetNames || []).join("、");
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize tv-reorg-bundle" }, nodes, {
        tip: `${rb.tr.label} 整体改置：${srcStr} → ${tgtStr}`,
      }));
      used.add("reorganize");
    } else if (rb.kind === "reorganize") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize" }, [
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
      layers.ribbons.push(g({ class: `tv-connector tv-${rb.kind}` }, children, {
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
    layers.ruler.push(el("line", { x1: tk.px, y1: rulerY - 3, x2: tk.px, y2: rulerY + 3, stroke: PAL.muted, "stroke-width": 0.8 }));
    layers.ruler.push(el("text", { x: tk.px, y: rulerY - 6, "text-anchor": tk.t === r1 ? "end" : tk.t === r0 ? "start" : "middle", "font-size": 10, fill: PAL.muted, "font-family": YEAR_FONT }, { text: label }));
    layers.grid.push(el("line", { x1: tk.px, y1: rulerY + 4, x2: tk.px, y2: geo.contentBottom + 6, stroke: PAL.grid, "stroke-width": 0.7, "stroke-dasharray": "2 3" }));
  }

  // ── 8. 事件注记（带垂直对齐引导虚线 + 8 类官方矢量微标）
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
    + `<linearGradient id="tv-flow-up" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#d4bf9f" stop-opacity="0.72"/><stop offset="1" stop-color="#d4bf9f" stop-opacity="0.28"/></linearGradient>`
    + `<linearGradient id="tv-flow-down" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4bf9f" stop-opacity="0.72"/><stop offset="1" stop-color="#d4bf9f" stop-opacity="0.28"/></linearGradient>`
    + `<linearGradient id="tv-reorg-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${PAL.reorgA}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.reorgB}" stop-opacity="0.88"/></linearGradient>`
    + `<marker id="tv-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.bridge}"/></marker>`
    + `<marker id="tv-arrow-duty" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.duty}"/></marker>`
    + extraDefs;
}

/** 底部图例（仅列出本图实际用到的编码）。 */
export function buildLegend(used, { plotLeft, plotRight, y, textWidth }) {
  const items = [
    ["start", "始置 / 重设"],
    ["abolish", "罢废 / 暂止"],
    ["rename", "改名"],
    ["bend", "进出上级"],
    ["shared", "两上级共同统辖"],
    ["unframed", "隶属时间未定"],
    ["merge", "并入 / 分出流带"],
    ["reorganize", "改置"],
    ["duty", "职事脉线"],
    ["staff", "编制"],
    ["possible", "起止未载"],
    ["link", "其他关联"],
  ].filter(([key]) => used.has(key));
  const nodes = [];
  if (!items.length) return nodes;
  let lx = plotLeft + 2;
  nodes.push(el("text", { x: lx, y: y + 11, "font-size": 10, fill: PAL.muted, "font-family": FONT }, { text: "编码图例：" }));
  lx += textWidth("编码图例：", 10) + 6;
  for (const [key, label] of items) {
    const w = 24 + textWidth(label, 9.6) + 14;
    if (lx + w > plotRight - 4) break;
    const sx = lx, sy = y + 4;
    if (key === "start") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band }), el("line", { x1: sx + 1, y1: sy, x2: sx + 1, y2: sy + 10, stroke: PAL.startOuter, "stroke-width": 2 }), el("line", { x1: sx + 4, y1: sy, x2: sx + 4, y2: sy + 10, stroke: PAL.startInner, "stroke-width": 0.9 }));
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
