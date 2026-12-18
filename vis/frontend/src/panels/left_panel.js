import { t } from "../text/dict.js";
import { DESIGN_TOKENS, svgElement } from "../design/tokens.js";
import { clampSectionBoundary } from "../layout/panel_layout.js";
import { writeLeftColumnExtra, writeSectionSizes, readLeftColumnExtra, readSectionSizes } from "../state/persistence.js";
import { shallowReactive } from "vue";
import { svgBoundsInDesign } from "../stage/geometry.js";

/**
 * 左栏（机构分类、数据筛选、实体时间线、词条详情）设计画板基准坐标、折叠阈值与区段最小高度常量定义。
 */

export const DETAIL_PANEL_DESIGN_BOTTOM = DESIGN_TOKENS.detail.designBottom;
export const ENTITY_STRIP_HEIGHT = 128;
export const LEFT_FRAME_TOP = DESIGN_TOKENS.left.top;
export const LEFT_FRAME_LEFT = DESIGN_TOKENS.left.left;
export const LEFT_FRAME_RIGHT_BASE = DESIGN_TOKENS.left.right;
export const LEFT_COLUMN_EXTRA_MIN = DESIGN_TOKENS.left.extraMin;
export const LEFT_COLUMN_EXTRA_DEFAULT = DESIGN_TOKENS.left.extraDefault;
export const LEFT_COLUMN_EXTRA_MAX = DESIGN_TOKENS.left.extraMax;
export const LEFT_COLUMN_NARROW = DESIGN_TOKENS.left.narrow;
export const DETAIL_PANEL_RIGHT = 475.49 - LEFT_COLUMN_NARROW;
export const DETAIL_CONTENT_LEFT_SHIFT = DESIGN_TOKENS.detail.contentLeftShift;
export const DETAIL_CHARS_BASE = DESIGN_TOKENS.detail.charsPerLine;
export const DETAIL_PANEL_BOUNDS = {
  x: 81.77,
  y: 497.57,
  width: 393.72 - LEFT_COLUMN_NARROW,
  height: 1024 - 497.57,
};
export const DETAIL_PANEL_CONTENT_TOP = DESIGN_TOKENS.detail.contentTop;
export const DETAIL_PANEL_FIRST_LABEL_Y = DESIGN_TOKENS.detail.firstLabelY;
export const LEFT_PANEL_SHIFT = DESIGN_TOKENS.left.shift;
export const CATEGORY_BUTTON_SCALE = DESIGN_TOKENS.category.buttonScale;
export const CATEGORY_HEADING_SCALE = DESIGN_TOKENS.category.headingScale;
export const CATEGORY_COLLAPSE = 128 * (1 - CATEGORY_BUTTON_SCALE);
export const LEFT_TAB_WIDTH = DESIGN_TOKENS.left.tabWidth;
export const COLLAPSED_MAIN_LEFT = LEFT_FRAME_LEFT + LEFT_TAB_WIDTH + 12;
export const SECTION_HEADING_STEP = 14.4 + 12 + 18;
export const DETAIL_HEADING_BASE = 459.6;
export const CATEGORY_FOLD = DESIGN_TOKENS.category.fold;
export const FILTER_SEARCH_HEIGHT = 24;
export const FILTER_SEARCH_BLOCK = 89.6;
export const FILTER_SETTINGS_ROW = 32;
export const LEFT_COMPACT = DESIGN_TOKENS.left.compact;
export const LEFT_PANEL_FONT = DESIGN_TOKENS.fonts.display;

/**
 * 左栏动态几何计算器：根据当前拓宽量、紧凑顶栏、区段折叠态与搜索下拉展开态纯函数式推算各子面板精确矩形。
 */

/** Side-effect-free design geometry. State is owned by the panel controller. */
export function createLeftPanelGeometry({ state, viewMode, headerLayout, timelineAbsent }) {
  const contentShift = () => headerLayout().contentShift || 0;
  const leftExtra = () => (headerLayout().compact && !leftColumnFolded() ? state.leftColumnExtra : 0);
  const leftFrameRight = () => LEFT_FRAME_RIGHT_BASE + leftExtra();
  const dynamicQueryExtra = () => (
    viewMode.value === "hierarchy" && !state.settingsPanelCollapsed
      ? Math.max(0, Number(state.dynamicQueryHeight) || 0)
      : 0
  );
  const sectionOffset = (key) => {
    if (!headerLayout().compact) return 0;
    const baseTimeline = 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0);
    const baseFilter = baseTimeline - leftOptionsRow();
    const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0) + dynamicQueryExtra();
    if (key === "category") {
      if (state.categoryPanelCollapsed || state.settingsPanelCollapsed) return 0;
      return clampSectionBoundary(state.leftSectionSizes.category, -26.8, 824 - filterMin - baseFilter) ?? 0;
    }
    if (key === "filter") {
      if (state.settingsPanelCollapsed || state.timelinePanelCollapsed || timelineAbsent()) return 0;
      return clampSectionBoundary(state.leftSectionSizes.filter,
        baseFilter + sectionOffset("category") + filterMin - baseTimeline, 824 - baseTimeline) ?? 0;
    }
    if (state.timelinePanelCollapsed || timelineAbsent() || state.detailPanelCollapsed) return 0;
    const baseDetail = DETAIL_HEADING_BASE + leftColumnShift() + leftCompact("detail") + ENTITY_STRIP_HEIGHT + filterReleasedHeight();
    return clampSectionBoundary(state.leftSectionSizes.detail ?? 0,
      baseTimeline + sectionOffset("filter") + 80 - baseDetail, 904 - baseDetail) ?? 0;
  };
  const detailPanelShift = () => (headerLayout().compact && timelineAbsent()
    ? stripTitleY() - DETAIL_HEADING_BASE
    : headerLayout().compact && state.timelinePanelCollapsed
    ? stripTitleY() + SECTION_HEADING_STEP - DETAIL_HEADING_BASE
    : leftColumnShift() + leftCompact("detail") + (headerLayout().compact ? ENTITY_STRIP_HEIGHT : 0) + filterReleasedHeight() + sectionOffset("detail") - (headerLayout().compact ? state.timelineUnusedHeight : 0));
  const detailPanelBottom = () => 1024 - detailPanelShift();
  const detailPanelExtension = () => detailPanelBottom() - DETAIL_PANEL_DESIGN_BOTTOM;
  const detailPanelViewportBottom = () => 872 + detailPanelExtension();
  const detailPanelRight = () => DETAIL_PANEL_RIGHT + leftExtra();
  const leftColumnFolded = () => headerLayout().compact && state.leftColumnCollapsed;
  const mainAreaLeft = () => (leftColumnFolded() ? COLLAPSED_MAIN_LEFT : 500 - LEFT_COLUMN_NARROW + leftExtra());
  const stripTitleY = () => 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0) + sectionOffset("filter");
  const categoryFolded = () => headerLayout().compact && state.categoryPanelCollapsed;
  const settingsButtonWidth = () => Math.min(122 * 0.68, (371 + leftExtra() - 3 * 6) / 4);
  const settingsButtonX = (index) => 88 + index * (settingsButtonWidth() + 6);
  const filterSectionActive = () => headerLayout().compact && ["hierarchy", "composition"].includes(viewMode.value);
  const leftOptionsRow = () => (filterSectionActive()
    ? (state.settingsPanelCollapsed
      ? SECTION_HEADING_STEP
      : FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0) + dynamicQueryExtra())
    : 0);
  const filterReleasedHeight = () => filterSectionActive() && state.settingsPanelCollapsed
    ? FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0) - SECTION_HEADING_STEP
    : 0;
  const leftSettingsVisible = () => !leftColumnFolded() && !state.settingsPanelCollapsed && !state.entitySearchListOpen;
  const settingsHeadingY = () => stripTitleY() - sectionOffset("filter") - leftOptionsRow() + sectionOffset("category");
  const settingsControlY = () => (headerLayout().compact
    ? settingsHeadingY() + 14.4 + 10 + FILTER_SETTINGS_ROW
    : headerLayout().settingsY);
  const leftColumnShift = () => (headerLayout().compact ? contentShift() - CATEGORY_COLLAPSE + leftOptionsRow() : 0);
  const leftCompact = (key) => (headerLayout().compact ? LEFT_COMPACT[key] : 0);
  const detailCharsPerLine = () => DETAIL_CHARS_BASE + Math.floor(leftExtra() / 13.4);
  return { leftExtra, leftFrameRight, sectionOffset, detailPanelShift, detailPanelBottom, detailPanelExtension, detailPanelViewportBottom, detailPanelRight, leftColumnFolded, mainAreaLeft, stripTitleY, categoryFolded, settingsButtonWidth, settingsButtonX, filterSectionActive, leftOptionsRow, filterReleasedHeight, leftSettingsVisible, settingsHeadingY, settingsControlY, leftColumnShift, leftCompact, detailCharsPerLine };
}

/**
 * 左栏右边缘整栏调宽把手与内部上下区段分隔线拖拽交互绑定模块。
 */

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
    handle.firstChild.textContent = t('host.left.panel.drag_to_resize_the_left_sidebar_double_click_to_reset');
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
    const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0)
      + (viewMode.value === "hierarchy" && !state.settingsPanelCollapsed ? Math.max(0, Number(state.dynamicQueryHeight) || 0) : 0);
    const specs = [
      { key: "category", name: t('host.left.panel.categories_and_filters'), y: filterY, min: categoryY + 135, max: 824 - filterMin,
        enabled: !state.categoryPanelCollapsed && !state.settingsPanelCollapsed },
      { key: "filter", name: t('host.left.panel.filters_and_timeline'), y: timelineY, min: filterY + filterMin, max: 824,
        enabled: !state.settingsPanelCollapsed && !state.timelinePanelCollapsed && !timelineAbsent() },
      { key: "detail", name: t('host.left.panel.timeline_and_details'), y: detailY, min: timelineY + 80, max: 904,
        enabled: !state.timelinePanelCollapsed && !timelineAbsent() && !state.detailPanelCollapsed },
    ];
    const layer = svgElement("g", { class: "left-section-resizers" });
    svg.appendChild(layer);
    for (const spec of specs) {
      if (!spec.enabled || spec.max < spec.min) continue;
      const y = spec.y - 29;
      const group = svgElement("g", { role: "separator", tabindex: "0", cursor: "row-resize",
        "aria-label": t('host.left.adjust_height', {name:spec.name}), "aria-orientation": "horizontal",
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

/**
 * 左栏综合布局控制器：管理左栏整栏收起/拖宽、三区段高度拖拽分配、折叠按钮同步与 HTML 浮层定位。
 */

/** Owns sidebar interaction state only, never institution or timeline facts. */
export function createLeftPanelController({ viewMode, headerLayout, timelineAbsent,
    designStageRef, searchBounds, renderTemplate, onSettingsLayout, categoryHeading, position }) {
  const state = shallowReactive({
    leftColumnExtra: readLeftColumnExtra(), leftSectionSizes: readSectionSizes(), timelineUnusedHeight: 0,
    dynamicQueryHeight: 0,
    categoryPanelCollapsed: false, timelinePanelCollapsed: false, detailPanelCollapsed: false,
    leftColumnCollapsed: false, settingsPanelCollapsed: false, entitySearchListOpen: false,
  });
  const geometry = createLeftPanelGeometry({ state, viewMode, headerLayout, timelineAbsent });
  const { leftExtra, leftFrameRight, leftColumnFolded, settingsButtonWidth, settingsButtonX, filterSectionActive, leftSettingsVisible, settingsHeadingY, settingsControlY } = geometry;
  const { appendLeftColumnResizer, renderLeftSectionResizers, cancelResize } = createLeftPanelResize({
    state, geometry, viewMode, headerLayout, timelineAbsent, designStageRef, renderTemplate, categoryHeading, position,
  });
  let lastSettingsLayoutKey = '';
  function emitSettingsLayout() {
    const layout = {
      visible: leftSettingsVisible(),
      x: settingsButtonX(3),
      width: settingsButtonWidth(),
      y: settingsControlY(),
    };
    const key = JSON.stringify(layout);
    if (key === lastSettingsLayoutKey) return;
    lastSettingsLayoutKey = key;
    onSettingsLayout(layout);
  }
  function renderCategoryFoldToggle(svg) {
    svg.querySelector(".category-fold-toggle")?.remove();
    if (!headerLayout().compact || leftColumnFolded()) return;
    const heading = categoryHeading(svg);
    if (!heading) return;
    const toggle = sectionFoldToggle({
      name: t('host.left.panel.categories'), baseline: position(heading)?.y ?? 98.41, arrowX: 176, collapsed: state.categoryPanelCollapsed,
      onFlip: () => { state.categoryPanelCollapsed = !state.categoryPanelCollapsed; },
    });
    toggle.classList.add("category-fold-toggle");
    svg.appendChild(toggle);
  }

  function renderLeftColumnFold(svg) {
    svg.querySelector(".left-column-fold")?.remove();
    if (!["hierarchy", "composition"].includes(viewMode.value) || !headerLayout().compact) return;
    const flip = (event) => {
      event.preventDefault();
      event.stopPropagation();
      state.leftColumnCollapsed = !state.leftColumnCollapsed;
      renderTemplate();
    };
    const control = svgElement("g", { class: "left-column-fold", cursor: "pointer", role: "button", tabindex: "0",
      "aria-label": state.leftColumnCollapsed ? t('host.left.panel.expand_left_sidebar') : t('host.left.panel.collapse_left_sidebar'), "font-family": LEFT_PANEL_FONT });
    if (state.leftColumnCollapsed) {
      // 左栏内容（标题栏底线以下、主区左界以左）全部藏起
      for (const element of [...svg.children]) {
        if (["defs", "style"].includes(element.tagName.toLowerCase())) continue;
        const bounds = svgBoundsInDesign(element, svg);
        if (!bounds) continue;
        const box = { left: bounds.x, right: bounds.x + bounds.width, top: bounds.y };
        // 外框竖边从标题栏底线（y=64）起，故以底线为界；标题栏本身的横线向右贯穿全页，不会落入此范围
        if (box.right < 470 && box.left >= 70 && box.top >= LEFT_FRAME_TOP - 4) element.style.display = "none";
      }
      svg.querySelector(".detail-panel-group")?.style.setProperty("display", "none");
    } else {
      appendLeftColumnResizer(svg);
    }
    const centerY = (LEFT_FRAME_TOP + 1024) / 2;
    const buttonX = state.leftColumnCollapsed ? LEFT_FRAME_LEFT : leftFrameRight() - 20;
    control.appendChild(svgElement("rect", {
      x: buttonX, y: centerY - 32, width: 20, height: 64, fill: "transparent",
    }));
    control.appendChild(svgElement("path", {
      d: state.leftColumnCollapsed ? "M6 3 L11 8 L6 13" : "M10 3 L5 8 L10 13",
      transform: `translate(${buttonX + 2} ${centerY - 8})`,
      fill: "none", stroke: "#918069", "stroke-width": 1.4,
      "pointer-events": "none",
    }));
    control.addEventListener("click", flip);
    control.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") flip(event); });
    svg.appendChild(control);
  }

  function sectionFoldToggle({ name, baseline, arrowX, collapsed, onFlip }) {
    const toggle = svgElement("g", { cursor: "pointer", role: "button", tabindex: "0",
      "aria-label": collapsed ? t('host.left.expand', {name}) : t('host.left.collapse', {name}) });
    toggle.appendChild(svgElement("rect", { x: 84, y: baseline - 22, width: arrowX - 84 + 16, height: 28, fill: "transparent" }));
    const arrow = svgElement("text", { x: arrowX, y: baseline - 3, fill: "#918069", "font-size": 13, "font-family": LEFT_PANEL_FONT });
    arrow.textContent = collapsed ? "▸" : "▾";
    toggle.appendChild(arrow);
    const flip = (event) => {
      event.stopPropagation();
      onFlip();
      renderTemplate();
    };
    toggle.addEventListener("click", flip);
    toggle.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") flip(event); });
    return toggle;
  }

  function renderSettingsSection(svg) {
    svg.querySelector(".left-settings-section")?.remove();
    emitSettingsLayout();
    const active = filterSectionActive() && !leftColumnFolded();
    const headingY = settingsHeadingY();
    searchBounds.value = active && !state.settingsPanelCollapsed
      ? { x: 88, y: headingY + 24.4, width: 371 + leftExtra(), height: FILTER_SEARCH_HEIGHT }
      : null;
    for (const selector of [".space-aware-expansion-control", ".hierarchy-animation-control", ".virtual-node-visibility-control", ".undated-node-visibility-control"]) {
      svg.querySelector(selector)?.setAttribute("visibility",
        active && viewMode.value === "hierarchy" && !state.settingsPanelCollapsed ? "visible" : "hidden");
    }
    if (!active) return;
    const layer = svgElement("g", { class: "left-settings-section" });
    const heading = svgElement("text", {
      transform: `translate(86.88 ${headingY}) scale(${CATEGORY_HEADING_SCALE})`,
      fill: "#563905", "font-size": 24.45, "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
      style: "writing-mode:horizontal-tb;",
    });
    heading.textContent = t('host.left.panel.filters');
    layer.appendChild(heading);
    layer.appendChild(svgElement("line", { x1: 88.53, x2: 261.28, y1: headingY + 14.4, y2: headingY + 14.4, stroke: "#351704", "stroke-width": 0.82 }));
    layer.appendChild(sectionFoldToggle({
      name: t('host.left.panel.filters'), baseline: headingY, arrowX: 176, collapsed: state.settingsPanelCollapsed,
      onFlip: () => { state.settingsPanelCollapsed = !state.settingsPanelCollapsed; },
    }));
    svg.appendChild(layer);

  }
  return { state, geometry, emitSettingsLayout, cancelResize, renderLeftSectionResizers, renderCategoryFoldToggle, renderLeftColumnFold, sectionFoldToggle, renderSettingsSection };
}
