import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY as H } from "../utils/history_geometry.js";
import {
  formatTimelineEmperor,
  formatTimelineRegnalYear,
  normalizeTimelineEras,
  normalizeTimelineEmperorReigns,
  layoutTimelineEraLabels,
  layoutTimelineEmperorLabels,
} from "../utils/timeline_data.js";

// Reuse the actual project axis, including its rules, type, symbols and events.
// Only x coordinates are adapted; text and glyphs are never stretched.
const HISTORY_URL = new URL("../assets/latest-timeline/hierarchy-history.svg", import.meta.url).href;
const NS = "http://www.w3.org/2000/svg";
export const PROJECT_TIMELINE_HEIGHT = 156;
export const PROJECT_TIMELINE_LABEL_WIDTH = H.startX - H.left;

export function normalizeProjectRange(range, domain = [960, 1279]) {
  let [low, high] = domain.map(Number);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) [low, high] = [960, 1279];
  const values = Array.isArray(range) ? range.map(Number) : [low, high];
  if (values.length < 2 || !values.every(Number.isFinite)) return [low, high];
  let start = Math.max(low, Math.min(high, Math.min(...values)));
  let end = Math.max(low, Math.min(high, Math.max(...values)));
  if (end - start < 1) {
    start = Math.min(start, high - 1);
    end = Math.min(high, start + 1);
  }
  return [start, end];
}

/** Same continuous scale as the lifespan canvas; no label-dependent offsets. */
export function projectTimelineScale(range, width) {
  const [start, end] = range;
  const span = Math.max(1, end - start);
  const size = Math.max(1, Number(width) || 1);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  return {
    x: year => clamp((Number(year) - start) / span, 0, 1) * size,
    year: x => start + clamp(Number(x) / size, 0, 1) * span,
  };
}

export function projectTimelineBrushRange(startX, endX, range, width) {
  const scale = projectTimelineScale(range, width);
  return normalizeProjectRange([
    Math.floor(scale.year(Math.min(startX, endX))),
    Math.ceil(scale.year(Math.max(startX, endX))),
  ], range);
}

// Export the label plan for invariant tests; production uses the same shared
// helpers through bindHierarchyHistory, so the four-year rule stays identical.
export function projectTimelineLabelPlan(meta, range, width) {
  const { x } = projectTimelineScale(range, width);
  return {
    eras: layoutTimelineEraLabels(normalizeTimelineEras(meta?.eras), x, { minYears: 4, fontSize: 10, padding: 0 }),
    reigns: layoutTimelineEmperorLabels(normalizeTimelineEmperorReigns(meta?.emperorReigns), x, { fontSize: 14.26, padding: 0 }),
  };
}

function svgElement(document, tag, attributes, text) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text != null) element.textContent = text;
  return element;
}

function adaptOriginalFrame(svg, width) {
  const ratio = width / (H.endX - H.startX);
  const xOf = x => x <= 191.96 ? x : x === H.right ? H.startX + width : H.startX + (x - H.startX) * ratio;
  for (const element of svg.querySelectorAll("line,rect,text")) {
    for (const attr of ["x1", "x2"]) {
      if (element.hasAttribute(attr)) element.setAttribute(attr, xOf(Number(element.getAttribute(attr))));
    }
    if (element.tagName === "rect" && element.hasAttribute("x")) {
      const x = Number(element.getAttribute("x"));
      const oldWidth = Number(element.getAttribute("width"));
      element.setAttribute("x", xOf(x));
      if (x >= 191.96) element.setAttribute("width", xOf(x + oldWidth) - xOf(x));
    }
    if (element.tagName === "text") {
      const transform = element.getAttribute("transform");
      if (transform) element.setAttribute("transform", transform.replace(
        /translate\(([-.\d]+)[ ,]([-.\d]+)\)/,
        (_, x, y) => `translate(${xOf(Number(x))} ${y})`,
      ));
    }
  }
}

/**
 * width is the shared plot width, excluding the original left labels. The mount
 * must align with the lifespan canvas's plotLeft and leave its label gutter free.
 * A click selects a year; dragging selects a range without moving the year marker.
 */
export function createProjectTimeline(container, {
  data,
  onRangeChange = () => {},
  onYearSelect = () => {},
  labelWidth = PROJECT_TIMELINE_LABEL_WIDTH,
} = {}) {
  const document = container.ownerDocument;
  const window = document.defaultView;
  // Lifespan intervals use an exclusive end: 1280 is the boundary after 1279.
  const lastYear = Number(data?.meta?.yearMax ?? 1279);
  const sourceDomain = [Number(data?.meta?.yearMin ?? 960), lastYear + 1];
  const domain = normalizeProjectRange(sourceDomain, sourceDomain);
  const controller = new AbortController();
  let state = { range: domain, year: null, width: Math.max(1, container.clientWidth) };
  let source = null;
  let svg = null;
  let templates = null;
  let drag = null;
  let destroyed = false;
  const originalTouchAction = container.style.touchAction;
  const originalCursor = container.style.cursor;
  container.style.touchAction = "none";
  container.style.cursor = "crosshair";
  container.setAttribute("aria-label", "项目历史时间轴：单击选择年份，拖动选择时段，双击恢复全宋");

  function drawSelection() {
    if (!svg || !templates) return;
    svg.querySelector(".overview-history-selection")?.remove();
    const layer = svgElement(document, "g", { class: "overview-history-selection", "pointer-events": "none" });
    const scale = projectTimelineScale(state.range, state.width);
    if (drag?.moved) {
      layer.append(svgElement(document, "rect", {
        x: H.startX + Math.min(drag.startX, drag.endX), y: H.top,
        width: Math.abs(drag.endX - drag.startX), height: H.bottom - H.top,
        fill: "#918069", "fill-opacity": 0.16, stroke: "#563905", "stroke-width": 0.8,
      }));
    }
    if (state.year != null && state.year >= state.range[0] && state.year <= state.range[1]) {
      const x = H.startX + scale.x(state.year);
      layer.append(svgElement(document, "line", {
        x1: x, x2: x, y1: H.top, y2: H.bottom,
        stroke: "#351704", "stroke-width": 0.81, "stroke-dasharray": "2.1 2.1",
      }));
      const triangle = templates.originalTriangle.cloneNode(true);
      triangle.style.removeProperty("display");
      triangle.setAttribute("transform", `translate(${x - 837.69} 0)`);
      layer.append(triangle);
      const labelX = x > H.startX + state.width - 80 ? x - 78 : x + 7;
      const labels = [
        `${Math.round(state.year)}年`,
        formatTimelineEmperor(state.year, data?.meta?.emperorReigns),
        formatTimelineRegnalYear(state.year, data?.meta?.eras),
      ];
      labels.forEach((text, index) => {
        const label = templates.originalYear.cloneNode(true);
        label.style.removeProperty("display");
        label.setAttribute("transform", `translate(${labelX} ${1035.22 + index * 11})`);
        label.replaceChildren(document.createTextNode(text));
        if (index) label.style.fontSize = index === 1 ? "9.5px" : "9px";
        layer.append(label);
      });
    }
    svg.append(layer);
  }

  function render() {
    if (!source || destroyed) return;
    const parsed = new window.DOMParser().parseFromString(source, "image/svg+xml");
    if (parsed.querySelector("parsererror")) throw new Error("项目时间轴 SVG 资源格式无效");
    const next = document.importNode(parsed.documentElement, true);
    next.setAttribute("viewBox", `${H.startX - labelWidth} ${H.top} ${state.width + labelWidth} ${PROJECT_TIMELINE_HEIGHT}`);
    next.setAttribute("width", String(state.width + labelWidth));
    next.setAttribute("height", String(PROJECT_TIMELINE_HEIGHT));
    next.setAttribute("tabindex", "0");
    next.setAttribute("role", "group");
    next.setAttribute("aria-label", "历史时间轴，左右方向键选择相邻年份");
    next.style.cssText = `display:block;overflow:visible;max-width:none;margin-left:-${labelWidth}px`;
    adaptOriginalFrame(next, state.width);
    const scale = projectTimelineScale(state.range, state.width);
    templates = bindHierarchyHistory(next, {
      meta: data?.meta,
      yearScale: year => H.startX + scale.x(year),
      YEAR_MIN: state.range[0], YEAR_MAX: state.range[1],
      TIMELINE_SCALE_END: state.range[1],
    });
    // Font sizes are inherited from the original SVG; keep edge labels inside
    // their year-domain without displacing any tick or institution lifespan.
    for (const label of next.querySelectorAll(".timeline-data-labels text")) {
      if (!/^\d+年$/.test(label.textContent || "")) continue;
      const x = Number(label.getAttribute("x"));
      if (Math.abs(x - H.startX) < 0.01) label.setAttribute("text-anchor", "start");
      if (Math.abs(x - H.startX - state.width) < 0.01) label.setAttribute("text-anchor", "end");
    }
    const hadFocus = svg && (document.activeElement === svg || svg.contains(document.activeElement));
    svg = next;
    container.replaceChildren(svg);
    drawSelection();
    if (hadFocus) svg.focus({ preventScroll: true });
  }

  function plotX(event) {
    const rect = container.getBoundingClientRect();
    return Math.max(0, Math.min(state.width, (event.clientX - rect.left) * state.width / Math.max(1, rect.width)));
  }
  function down(event) {
    if (event.button !== 0 || event.clientX < container.getBoundingClientRect().left) return;
    const x = plotX(event);
    drag = { pointerId: event.pointerId, startX: x, endX: x, moved: false };
    container.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.endX = plotX(event);
    drag.moved ||= Math.abs(drag.endX - drag.startX) >= 4;
    drawSelection();
  }
  function up(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const finished = drag;
    finished.endX = plotX(event);
    drag = null;
    if (container.hasPointerCapture?.(event.pointerId)) container.releasePointerCapture(event.pointerId);
    drawSelection();
    if (finished.moved) {
      onRangeChange(projectTimelineBrushRange(finished.startX, finished.endX, state.range, state.width));
    } else {
      onYearSelect(Math.min(lastYear, Math.round(projectTimelineScale(state.range, state.width).year(finished.endX))));
    }
  }
  function cancel() { drag = null; drawSelection(); }
  function reset(event) { if (event.clientX >= container.getBoundingClientRect().left) onRangeChange([...domain]); }
  function keyboard(event) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = state.year ?? Math.round((state.range[0] + state.range[1]) / 2);
    const year = event.key === "Home" ? state.range[0] : event.key === "End" ? state.range[1]
      : current + (event.key === "ArrowRight" ? 1 : -1);
    onYearSelect(Math.min(lastYear, Math.round(Math.max(state.range[0], Math.min(state.range[1], year)))));
  }
  const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel, dblclick: reset, keydown: keyboard };
  for (const [type, listener] of Object.entries(listeners)) container.addEventListener(type, listener);
  const ready = fetch(HISTORY_URL, { signal: controller.signal }).then(response => {
    if (!response.ok) throw new Error(`项目时间轴资源加载失败：${response.status}`);
    return response.text();
  }).then(text => { source = text; render(); }).catch(error => {
    if (error.name === "AbortError" || destroyed) return;
    container.textContent = "项目时间轴暂时无法加载，请刷新重试。";
    throw error;
  });
  return {
    ready,
    update(next = {}) {
      const previous = state;
      state = {
        range: next.range ? normalizeProjectRange(next.range, domain) : previous.range,
        year: Object.hasOwn(next, "year") ? next.year : previous.year,
        width: Math.max(1, Number(next.width) || previous.width),
      };
      const changed = state.width !== previous.width || state.range.some((value, index) => value !== previous.range[index]);
      if (changed || !svg) render(); else drawSelection();
    },
    destroy() {
      destroyed = true;
      controller.abort();
      for (const [type, listener] of Object.entries(listeners)) container.removeEventListener(type, listener);
      container.replaceChildren();
      container.style.touchAction = originalTouchAction;
      container.style.cursor = originalCursor;
      drag = null;
      svg = null;
    },
  };
}
