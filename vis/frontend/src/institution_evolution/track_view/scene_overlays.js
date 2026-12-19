/**
 * 机构沿革单体详图 · 第 ④ 层子模块：矢量微标、事件注记、未载托盘、透视叠加层、SVG 导出与图例（自 scene.js 机械拆分）。
 */
import { PAL } from "./palette.js";
import { GLYPH_LEGEND_REGISTRY } from "./glyphs.js";
import { drawRuleMark } from "./rule_marks.js";
import { drawConcurrentFrames } from "./concurrent_frames.js";
import { isOfficeDutyCode } from "../evolution_rules.js";
import { buildUndatedStaffFact } from "./fact_provenance.js";

const FONT = "FZQingKeBenYueSongS, Songti SC, serif";
const YEAR_FONT = "\"Times New Roman\", \"Songti SC\", serif";

const el = (tag, attrs = {}, extra = {}) => ({ tag, attrs, ...extra });
const g = (attrs, children, meta = null) => ({ tag: "g", attrs, children, meta });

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

export function renderOverlays({
  tm, geo, plotLeft, plotRight, width, x, tw, layers, used, extraDefs,
  clip, fmtMoment, showFooterNotes,
}) {
  // ── 8. 事件注记（带垂直对齐引导虚线 + 8 类官方矢量微标；交互页面已有左栏时间线与悬停卡，按 showFooterNotes 关停画布底文字墙）
  if (showFooterNotes) {
    for (const c of geo.callouts) {
      const text = clip(c.text, 10, c.maxW, tw);
      const iconX = c.alignRight ? c.cx - 4 : c.cx + 4;
      const textX = c.alignRight ? c.cx - 11 : c.cx + 11;
      const leader = c.anchorY != null && c.y - 8 > c.anchorY + 4
        ? [el("line", { x1: c.cx, y1: c.anchorY + 2, x2: c.cx, y2: c.y - 7, stroke: PAL.borderWarm, "stroke-width": 0.75, "stroke-dasharray": "2 2.2" })]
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
        el("rect", { x: cell.x, y: cell.y, width: cell.w, height: cell.h, rx: 3, fill: isSup ? "rgba(220,233,242,0.72)" : PAL.nested, stroke: isSup ? PAL.frameStrokeSoft : PAL.borderMid, "stroke-width": 0.9 }),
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
        el("rect", { x: cell.x, y: cell.y + 1.5, width: cell.w, height: cell.h - 3, rx: (cell.h - 3) / 2, fill: PAL.staffFillPale, stroke: PAL.staffStrokeSoft, "stroke-width": 0.9 }),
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
        el("rect", { x: mp.x, y: mp.y + 1, width: mp.w, height: mp.h - 2, rx: (mp.h - 2) / 2, fill: PAL.staffFillSoft, stroke: PAL.staffStroke, "stroke-width": 0.9 }),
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

  // 先绘 #16/#17 下挂花青托屉，再绘 #18/#19/#24 等端徽与调额微标，确保同点双环「官」压在托屉顶缝之上。
  const orderedRuleMarks = [...geo.ruleMarks].sort((a, b) => (isOfficeDutyCode(a.code) ? 0 : 1) - (isOfficeDutyCode(b.code) ? 0 : 1));
  for (const mark of orderedRuleMarks) {
    layers.callouts.push(drawRuleMark(mark, { el, g, palette: PAL, font: FONT, suppressDutyOverlay: Boolean(mark.suppressDutyOverlay), tw, clipText: clip, fmtMoment, tm }));
  }
  if (drawConcurrentFrames(tm,geo,layers,{x,el,g,palette:PAL,extraDefs}).size) used.add("shared");

  // ── 10. 模型透视（X-Ray）解剖叠加层：直观展示「稳态片 S_k」与「共享膨胀交界缝 Δ_k = [x⁻, x⁺]」
  if (geo.xray) {
    const xr = geo.xray;
    const SLICE_BG = "rgba(58, 107, 148, 0.05)";
    const SLICE_HEAD = "rgba(58, 107, 148, 0.14)";
    const SLICE_STROKE = PAL.frameAccent;
    const GAP_BG = "rgba(198, 102, 34, 0.11)";
    const GAP_HEAD = "rgba(198, 102, 34, 0.22)";
    const GAP_STROKE = PAL.warnStroke;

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
          "font-size": w >= 88 ? 9.6 : 9.2, "font-weight": 600, fill: PAL.frameInkMid, "font-family": FONT,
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
          "font-size": 9.0, "font-weight": 700, fill: PAL.warnAccent, "font-family": YEAR_FONT,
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
        fill: PAL.white, stroke: GAP_STROKE, "stroke-width": 1.2,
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
        x: plotLeft + 8, y: xr.bannerY + 13.2, "font-size": 9.8, fill: PAL.frameInkDeep, "font-family": FONT,
      }, {
        text: "【模型透视】 蓝列 S_k = 稳态时间片（四元组恒定，仅排水平方案B套框，高度仅由当前内嵌下属决定） ｜ 橙廊 Δ_k = [x⁻, x⁺] 共享交界缝（所有 S 弯、扩缩框与 Flow 严格约束在缝内，圆点 ● 为水平相切端点）",
      }),
    ]));
  }
}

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
  return `<linearGradient id="tv-fade-grad" gradientUnits="userSpaceOnUse" x1="${plotRight - 34}" y1="0" x2="${plotRight + 2}" y2="0"><stop offset="0" stop-color="${PAL.white}"/><stop offset="1" stop-color="${PAL.maskBlack}"/></linearGradient>`
    + `<mask id="tv-right-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="100000"><rect x="0" y="0" width="${plotRight - 34}" height="100000" fill="${PAL.white}"/><rect x="${plotRight - 34}" y="0" width="${width - plotRight + 34}" height="100000" fill="url(#tv-fade-grad)"/></mask>`
    + `<linearGradient id="tv-flow-up" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${PAL.ribbonWash}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.ribbonWash}" stop-opacity="0.45"/></linearGradient>`
    + `<linearGradient id="tv-flow-down" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PAL.ribbonWash}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.ribbonWash}" stop-opacity="0.45"/></linearGradient>`
    + `<linearGradient id="tv-reorg-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${PAL.reorgA}" stop-opacity="0.88"/><stop offset="1" stop-color="${PAL.reorgB}" stop-opacity="0.88"/></linearGradient>`
    + `<linearGradient id="tv-ov-bridge-grad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAL.bandGradL}" stop-opacity="0.95"/><stop offset="0.55" stop-color="${PAL.paperPale}" stop-opacity="0.96"/><stop offset="1" stop-color="${PAL.white}" stop-opacity="1"/></linearGradient>`
    + `<linearGradient id="tv-leg-fade-fill" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAL.staffFill}" stop-opacity="1"/><stop offset="0.38" stop-color="${PAL.staffFill}" stop-opacity="0.92"/><stop offset="1" stop-color="${PAL.staffFill}" stop-opacity="0.04"/></linearGradient>`
    + `<linearGradient id="tv-leg-fade-stroke" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAL.staffStroke}" stop-opacity="1"/><stop offset="0.38" stop-color="${PAL.staffStroke}" stop-opacity="0.9"/><stop offset="1" stop-color="${PAL.staffStroke}" stop-opacity="0.08"/></linearGradient>`
    + `<marker id="tv-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.bridge}"/></marker>`
    + `<marker id="tv-arrow-duty" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${PAL.duty}"/></marker>`
    + extraDefs;
}

/** 底部图例（仅列出本图实际用到的编码；凡出现青绿外框或参演伙伴时首部清晰交代底色角色）。 */
export function buildLegend(used, { plotLeft, plotRight, y, textWidth }) {
  const showRoleSwatches = used.has("frame") || used.has("peer");
  const items = GLYPH_LEGEND_REGISTRY
    .map(([key, label]) => (key === "staff" ? [key, used.has("clerk") ? "官员" : "编制"] : [key, label]))
    .filter(([key]) => (key === "focus_role" ? showRoleSwatches : key.endsWith("_role") ? used.has(key.replace("_role", "")) : used.has(key)));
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
    else if (key === "start") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band }), el("line", { x1: sx + 1, y1: sy, x2: sx + 1, y2: sy + 10, stroke: PAL.bandStroke, "stroke-width": 1.6 }));
    else if (key === "abolish") nodes.push(el("rect", { x: sx, y: sy, width: 18, height: 10, fill: PAL.band }), el("line", { x1: sx + 17, y1: sy, x2: sx + 17, y2: sy + 10, stroke: PAL.stop, "stroke-width": 2.1 }));
    else if (key === "rename") nodes.push(
      el("rect", { x: sx, y: sy + 2, width: 22, height: 8.5, rx: 2, fill: PAL.band, stroke: PAL.bandStroke, "stroke-width": 0.8 }),
      el("line", { x1: sx + 11, y1: sy + 4.5, x2: sx + 11, y2: sy + 10, stroke: PAL.bandStroke, "stroke-width": 0.85, "stroke-opacity": 0.55, "stroke-dasharray": "2 1.8" }),
      el("rect", { x: sx + 3, y: sy - 1.5, width: 16, height: 7.6, rx: 3.8, fill: PAL.renameBg, stroke: PAL.renameStroke, "stroke-width": 0.75 }),
      el("text", { x: sx + 11, y: sy + 4.2, "text-anchor": "middle", "font-size": 5.8, fill: PAL.renameText, "font-family": FONT }, { text: "改名" }),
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
      el("circle", { cx: sx + 3, cy: sy + 5, r: 2.2, fill: PAL.ovMerge }),
      el("line", { x1: sx + 3, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: PAL.ovMerge, "stroke-width": 1.35 }),
      el("path", { d: `M${sx + 13},${sy + 2.2} L${sx + 18.5},${sy + 5} L${sx + 13},${sy + 7.8} Z`, fill: PAL.ovMerge }),
    );
    else if (key === "ov_split") nodes.push(
      el("circle", { cx: sx + 3, cy: sy + 5, r: 2.2, fill: PAL.ovSplit }),
      el("line", { x1: sx + 3, y1: sy + 5, x2: sx + 15, y2: sy + 5, stroke: PAL.ovSplit, "stroke-width": 1.35, "stroke-dasharray": "3 2" }),
      el("path", { d: `M${sx + 13},${sy + 2.2} L${sx + 18.5},${sy + 5} L${sx + 13},${sy + 7.8} Z`, fill: PAL.ovSplit }),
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
      el("path", { d: `M${sx + 10},${sy} L${sx + 16.5},${sy} A5,5 0 0 1 ${sx + 16.5},${sy + 10} L${sx + 10},${sy + 10} Z`, fill: PAL.stopWinFill, stroke: PAL.stop, "stroke-width": 0.9, "stroke-dasharray": "2.0 1.3" }),
      el("path", { d: `M${sx + 13.5},${sy + 3.2} L${sx + 17.1},${sy + 6.8} M${sx + 17.1},${sy + 3.2} L${sx + 13.5},${sy + 6.8}`, fill: "none", stroke: PAL.stop, "stroke-width": 1.1, "stroke-linecap": "round" }),
    );
    else if (key === "fuzzy_fade") nodes.push(
      el("path", { d: `M${sx + 5},${sy} L${sx + 21},${sy} L${sx + 21},${sy + 10} L${sx + 5},${sy + 10} A5,5 0 0 1 ${sx + 5},${sy} Z`, fill: "url(#tv-leg-fade-fill)", stroke: "none" }),
      el("path", { d: `M${sx + 21},${sy} L${sx + 5},${sy} A5,5 0 0 0 ${sx + 5},${sy + 10} L${sx + 21},${sy + 10}`, fill: "none", stroke: "url(#tv-leg-fade-stroke)", "stroke-width": 1.0 }),
    );
    else if (key === "undated_tray") nodes.push(
      el("rect", { x: sx, y: sy - 0.5, width: 21, height: 11, rx: 2.5, fill: PAL.paperTray, stroke: PAL.borderSoft, "stroke-width": 0.8 }),
      el("rect", { x: sx + 3, y: sy + 2, width: 15, height: 6, rx: 3, fill: PAL.staffFillPale, stroke: PAL.staffStrokeSoft, "stroke-width": 0.8 }),
    );
    else nodes.push(el("line", { x1: sx, y1: sy + 5, x2: sx + 20, y2: sy + 5, stroke: PAL.bridge, "stroke-width": 1, "stroke-dasharray": "3 2" }));
    nodes.push(el("text", { x: sx + 24, y: y + 12.5, "font-size": 9.6, fill: PAL.muted, "font-family": FONT }, { text: label }));
    lx += w;
  }
  return nodes;
}
