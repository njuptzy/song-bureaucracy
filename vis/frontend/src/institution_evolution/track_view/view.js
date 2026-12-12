/**
 * 机构沿革单体详图 · 页面渲染：把管线生成的场景写入页面 SVG，并绑定悬停、点击、双击下钻、
 * 底部历史时间轴与游标。不含任何几何或业务计算。
 */
import { t } from "../../text/dict.js";
import { bindHierarchyHistory } from "../../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../../layout/timeline_layout.js";
import { d3, escapeHtml, hideTooltip, runtime, showTooltip } from "../model.js";
import { GEO } from "./layout.js";
import { defsMarkup } from "./scene.js";

const LAYER_ORDER = ["grid", "bands", "ribbons", "labels", "callouts", "cards", "ruler", "legend"];

function appendNode(parent, node) {
  const sel = parent.append(node.tag);
  for (const [key, value] of Object.entries(node.attrs || {})) if (value != null && value !== "") sel.attr(key, value);
  if (node.text != null) sel.text(node.text);
  for (const child of node.children || []) appendNode(sel, child);
  return sel;
}

/**
 * @param {object} params svg / view（prepareTrackView 输出）/ width / TOP_TRIM / EMBED_AXIS / HISTORY_H / actions
 */
export function renderTrackView({ svg, view, width, TOP_TRIM = 0, EMBED_AXIS = null, HISTORY_H = 0, actions = {} }) {
  const { scene, height, axisY, plotLeft, plotRight, x, invert, range } = view;
  hideTooltip();
  clearTimeout(runtime.reorderTimer);
  runtime.disposeHoverIntent?.();
  svg.classed("is-reordered", false)
    .classed("is-selected-view", false)
    .classed("is-layered-view", true)
    .classed("is-single-entity-view", true)
    .attr("width", width)
    .attr("height", height - TOP_TRIM)
    .attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  svg.selectAll("*").remove();
  svg.append("defs").html(defsMarkup(plotRight, width, scene.extraDefs));

  const root = svg.append("g").attr("class", "chart-zoom single-entity-root track-view-root");
  for (const key of LAYER_ORDER) {
    const layer = root.append("g").attr("class", `tv-layer tv-layer-${key}`);
    for (const node of scene.layers[key]) {
      const sel = appendNode(layer, node);
      const meta = node.meta;
      if (!meta) continue;
      const tip = `<h3>${escapeHtml(meta.title || "")}</h3>${meta.tip ? `<div class="muted">${escapeHtml(meta.tip)}</div>` : ""}`;
      sel.on("mouseenter", (event) => showTooltip(event, pieceTip(meta, event, root, tip, view.tm.boundaryLabelOf)))
        .on("mousemove", (event) => showTooltip(event, pieceTip(meta, event, root, tip, view.tm.boundaryLabelOf)))
        .on("mouseleave", hideTooltip);
      const entityAt = (event) => {
        if (!meta.pieces) return meta.entityId;
        const [px] = d3.pointer(event, root.node());
        return (meta.pieces.find((p) => px >= p.x0 - 1 && px <= p.x1 + 1) || meta.pieces[0]).entityId;
      };
      if (meta.entityId != null && !meta.staff) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            const id = entityAt(event);
            if (meta.external && typeof actions.selectExternalEntity === "function") actions.selectExternalEntity(id);
            else actions.selectOrg?.(id);
          })
          .on("dblclick", (event) => {
            event.stopPropagation();
            hideTooltip();
            actions.drillToDetail?.(entityAt(event), null, null);
          });
      }
    }
  }

  // ── 底部历史时间轴（独立页）+ 游标
  const historyHost = svg.append("g").attr("class", "history-host");
  const paintHistory = (yearScale, h0, h1) => {
    if (!runtime.HISTORY.svg || EMBED_AXIS) return;
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(runtime.HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0), x1 = yearScale(h1);
    const sx = (xo) => {
      if (xo <= H.startX) return x0 - (H.startX - xo);
      if (xo >= H.endX) return x1 + Math.min(8.45, xo - H.endX);
      const yr = 960 + ((xo - H.startX) / (H.endX - H.startX)) * 320;
      return yearScale(Math.max(h0, Math.min(h1, yr)));
    };
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const tr = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : tr ? +tr[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) {
        const rx = +e.getAttribute("x"), rw = +e.getAttribute("width");
        e.setAttribute("x", sx(rx));
        e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx)));
      }
      if (e.tagName === "text") {
        const transform = e.getAttribute("transform");
        if (transform) e.setAttribute("transform", transform.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, {
      meta: runtime.HISTORY.meta, yearScale,
      YEAR_MIN: Math.ceil(h0), YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1), TIMELINE_SCALE_END: h1,
    });
    historyHost.node().appendChild(hist);
  };
  if (!EMBED_AXIS) paintHistory(x, range[0], range[1]);

  const overlay = root.append("g").attr("class", "overlay-layer").style("pointer-events", "none");
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", GEO.RULER_TOP + 10).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", GEO.RULER_TOP + 24);
  const tickLabels = scene.layers.ruler.filter(node => node.tag === "text");
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());
    if (px < plotLeft || px > plotRight || py < GEO.RULER_TOP || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    const tick = tickLabels.find(node => Math.abs(node.attrs.x - px) <= 4);
    cursorLabel.attr("x", px > plotRight - 64 ? -6 : 6).attr("text-anchor", px > plotRight - 64 ? "end" : "start")
      .text(tick?.text || t("evolution.chart.year", { year: Math.floor(invert(px)) }));
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  runtime.zoomCtx = { width, axisY, plotLeft, plotRight, x, invert, root, paintHistory, hint: svg.append("text").style("display", "none") };
  runtime.renderInfo = {
    root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY,
    rows: new Map(), rowOf: () => null, fans: new Map(), rootBody: null,
  };
  return { height, axisY };
}

function pieceTip(meta, event, root, fallback, fmt) {
  if (!meta.pieces) return fallback;
  const [px] = d3.pointer(event, root.node());
  const piece = meta.pieces.find((p) => px >= p.x0 - 1 && px <= p.x1 + 1) || meta.pieces[0];
  return `<h3>${escapeHtml(piece.label)}</h3><div class="muted">${fmt(piece.t0)}—${fmt(piece.t1)}</div>`
    + `<div class="hint">${meta.external ? "外部上级 · " : ""}单击查看左侧详情与时间线 · 双击进入该机构沿革图</div>`;
}
