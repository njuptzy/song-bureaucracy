/**
 * 左栏右边缘整栏调宽把手与内部上下区段分隔线拖拽交互绑定模块。
 */
import { svgElement } from '../design/svg.js';
import { writeLeftColumnExtra, writeSectionSizes } from '../state/preferences.js';
import { clampSectionBoundary } from '../layout/left_section_resize.js';
import {
  LEFT_FRAME_TOP,
  LEFT_FRAME_RIGHT_BASE,
  LEFT_COLUMN_EXTRA_MIN,
  LEFT_COLUMN_EXTRA_DEFAULT,
  LEFT_COLUMN_EXTRA_MAX,
  DETAIL_HEADING_BASE,
  FILTER_SEARCH_BLOCK,
  FILTER_SETTINGS_ROW
} from './left_panel_constants.js';

/**
 * 创建左栏水平拖宽与纵向区段高度调节控制器。
 * @param {object} deps 左栏状态、几何计算器、舞台引用与重绘回调
 * @returns {object} 分隔条渲染、指针事件绑定与清理接口
 */
export function createLeftPanelResize({ state, geometry, viewMode, headerLayout, timelineAbsent, designStageRef, renderTemplate, categoryHeading, position }) {
  const { leftFrameRight, sectionOffset, detailPanelShift, leftColumnFolded, stripTitleY, settingsHeadingY } = geometry;
  let cancelSectionResize = null;
  let cancelColumnResize = null;
  const cancelResize = () => { cancelSectionResize?.(); cancelColumnResize?.(); };
  const saveSectionSizes = () => writeSectionSizes(state.leftSectionSizes);
  function appendLeftColumnResizer(svg) {
    svg.querySelector(".left-column-resizer")?.remove();
    const x = leftFrameRight();
    const handle = svgElement("rect", { class: "left-column-resizer", x: x - 5, y: LEFT_FRAME_TOP, width: 10,
      height: 1024 - LEFT_FRAME_TOP, fill: "transparent", cursor: "col-resize" });
    handle.appendChild(svgElement("title", {}));
    handle.firstChild.textContent = "左右拖动调整左栏宽度，双击恢复默认";
    handle.style.touchAction = "none";
    const toSvgX = (event) => designStageRef.value?.clientToDesign({ x: event.clientX, y: event.clientY })?.x ?? x;
    const clampX = (value) => Math.max(LEFT_FRAME_RIGHT_BASE + LEFT_COLUMN_EXTRA_MIN, Math.min(LEFT_FRAME_RIGHT_BASE + LEFT_COLUMN_EXTRA_MAX, value));
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelResize();
      const guide = svgElement("line", { x1: x, x2: x, y1: LEFT_FRAME_TOP, y2: 1024, stroke: "#563905", "stroke-width": 1, "stroke-dasharray": "4 3", "pointer-events": "none" });
      svg.appendChild(guide);
      const move = (moveEvent) => {
        const next = clampX(toSvgX(moveEvent));
        guide.setAttribute("x1", next);
        guide.setAttribute("x2", next);
      };
      const up = (upEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        guide.remove();
        cancelColumnResize = null;
        state.leftColumnExtra = Math.round(clampX(toSvgX(upEvent)) - LEFT_FRAME_RIGHT_BASE);
        writeLeftColumnExtra(state.leftColumnExtra);
        renderTemplate();
      };
      cancelColumnResize = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        guide.remove(); cancelColumnResize = null;
      };
      // 拖动在窗口上跟踪，指针离开 10 宽的把手也不断
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
    handle.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      state.leftColumnExtra = LEFT_COLUMN_EXTRA_DEFAULT;
      writeLeftColumnExtra(state.leftColumnExtra);
      renderTemplate();
    });
    svg.appendChild(handle);
  }

  function renderLeftSectionResizers(svg) {
    svg.querySelector(".left-section-resizers")?.remove();
    if (!headerLayout().compact || leftColumnFolded() || !["hierarchy", "composition"].includes(viewMode.value)) return;
    const heading = categoryHeading(svg);
    const categoryY = position(heading)?.y ?? 98;
    const filterY = settingsHeadingY(), timelineY = stripTitleY();
    const detailY = DETAIL_HEADING_BASE + detailPanelShift();
    const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0);
    const specs = [
      { key: "category", name: "机构分类与数据筛选", y: filterY, min: categoryY + 135, max: 824 - filterMin,
        enabled: !state.categoryPanelCollapsed && !state.settingsPanelCollapsed },
      { key: "filter", name: "数据筛选与时间线", y: timelineY, min: filterY + filterMin, max: 824,
        enabled: !state.settingsPanelCollapsed && !state.timelinePanelCollapsed && !timelineAbsent() },
      { key: "detail", name: "时间线与详情", y: detailY, min: timelineY + 80, max: 904,
        enabled: !state.timelinePanelCollapsed && !timelineAbsent() && !state.detailPanelCollapsed },
    ];
    const layer = svgElement("g", { class: "left-section-resizers" });
    svg.appendChild(layer);
    for (const spec of specs) {
      if (!spec.enabled || spec.max < spec.min) continue;
      const y = spec.y - 29;
      const group = svgElement("g", { role: "separator", tabindex: "0", cursor: "row-resize",
        "aria-label": `调整${spec.name}高度`, "aria-orientation": "horizontal",
        "aria-valuemin": spec.min, "aria-valuemax": spec.max, "aria-valuenow": spec.y });
      const line = svgElement("line", { x1: 88, x2: leftFrameRight() - 12, y1: y, y2: y,
        stroke: "#918069", "stroke-opacity": 0.2, "stroke-width": 1 });
      group.append(line, svgElement("rect", { x: 84, y: y - 5, width: leftFrameRight() - 92,
        height: 10, fill: "transparent", style: "touch-action:none" }));
      group.addEventListener("mouseenter", () => line.setAttribute("stroke-opacity", "0.75"));
      group.addEventListener("mouseleave", () => line.setAttribute("stroke-opacity", "0.2"));
      const apply = (nextY) => {
        const bounded = clampSectionBoundary(nextY, spec.min, spec.max);
        if (bounded == null) return;
        // 第一次接管第三边界从实际显示位置开始，避免短列表让出的高度突然弹回。
        const base = sectionOffset(spec.key) - (spec.key === "detail" ? state.timelineUnusedHeight : 0);
        state.leftSectionSizes[spec.key] = base + bounded - spec.y;
        saveSectionSizes();
        renderTemplate();
      };
      group.addEventListener("dblclick", event => {
        event.preventDefault(); event.stopPropagation();
        state.leftSectionSizes[spec.key] = spec.key === "detail" ? null : 0;
        saveSectionSizes(); renderTemplate();
      });
      group.addEventListener("keydown", event => {
        if (["ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          apply(spec.y + (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 20 : 5));
        }
      });
      group.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        cancelResize();
        const startPoint = designStageRef.value?.clientToDesign({ x: event.clientX, y: event.clientY });
        if (!startPoint) return;
        const start = startPoint.y;
        let next = spec.y;
        const guide = line.cloneNode(true);
        guide.setAttribute("stroke-opacity", "0.9"); guide.setAttribute("stroke-dasharray", "4 3");
        layer.appendChild(guide);
        const previousCursor = document.body.style.cursor;
        const previousSelect = document.body.style.userSelect;
        document.body.style.cursor = "row-resize"; document.body.style.userSelect = "none";
        const move = pointer => {
          if (pointer.pointerId !== event.pointerId) return;
          const point = designStageRef.value?.clientToDesign({ x: pointer.clientX, y: pointer.clientY });
          if (!point) return;
          next = clampSectionBoundary(spec.y + point.y - start, spec.min, spec.max) ?? spec.y;
          guide.setAttribute("y1", next - 29); guide.setAttribute("y2", next - 29);
        };
        const cleanup = () => {
          window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", cancel); window.removeEventListener("blur", cleanup);
          document.body.style.cursor = previousCursor; document.body.style.userSelect = previousSelect;
          guide.remove(); cancelSectionResize = null;
        };
        const up = pointer => {
          if (pointer.pointerId !== event.pointerId) return;
          move(pointer); cleanup();
          if (Math.abs(next - spec.y) > 0.5) apply(next);
        };
        const cancel = pointer => { if (pointer.pointerId === event.pointerId) cleanup(); };
        cancelSectionResize = cleanup;
        window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel); window.addEventListener("blur", cleanup);
      });
      layer.appendChild(group);
    }
  }
  return { appendLeftColumnResizer, renderLeftSectionResizers, cancelResize };
}
