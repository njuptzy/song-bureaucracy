/**
 * 左栏综合布局控制器：管理左栏整栏收起/拖宽、三区段高度拖拽分配、折叠按钮同步与 HTML 浮层定位。
 */
import { shallowReactive } from 'vue';
import { svgElement } from '../design/svg.js';
import { svgBoundsInDesign } from '../stage/svg_geometry.js';
import { readLeftColumnExtra, readSectionSizes } from '../state/preferences.js';
import { createLeftPanelGeometry } from './left_panel_geometry.js';
import { createLeftPanelResize } from './left_panel_resize.js';
import {
  LEFT_FRAME_TOP,
  LEFT_FRAME_LEFT,
  CATEGORY_HEADING_SCALE,
  FILTER_SEARCH_HEIGHT,
  LEFT_PANEL_FONT
} from './left_panel_constants.js';

/** Owns sidebar interaction state only, never institution or timeline facts. */
export function createLeftPanelController({ viewMode, headerLayout, timelineAbsent,
    designStageRef, searchBounds, renderTemplate, onSettingsLayout, categoryHeading, position }) {
  const state = shallowReactive({
    leftColumnExtra: readLeftColumnExtra(), leftSectionSizes: readSectionSizes(), timelineUnusedHeight: 0,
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
      name: "机构分类", baseline: position(heading)?.y ?? 98.41, arrowX: 176, collapsed: state.categoryPanelCollapsed,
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
      "aria-label": state.leftColumnCollapsed ? "展开左栏" : "收起左栏", "font-family": LEFT_PANEL_FONT });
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
      "aria-label": `${collapsed ? "展开" : "折起"}${name}` });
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
    for (const selector of [".space-aware-expansion-control", ".hierarchy-animation-control", ".virtual-node-visibility-control"]) {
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
    heading.textContent = "数据筛选";
    layer.appendChild(heading);
    layer.appendChild(svgElement("line", { x1: 88.53, x2: 261.28, y1: headingY + 14.4, y2: headingY + 14.4, stroke: "#351704", "stroke-width": 0.82 }));
    layer.appendChild(sectionFoldToggle({
      name: "数据筛选", baseline: headingY, arrowX: 176, collapsed: state.settingsPanelCollapsed,
      onFlip: () => { state.settingsPanelCollapsed = !state.settingsPanelCollapsed; },
    }));
    svg.appendChild(layer);

  }
  return { state, geometry, emitSettingsLayout, cancelResize, renderLeftSectionResizers, renderCategoryFoldToggle, renderLeftColumnFold, sectionFoldToggle, renderSettingsSection };
}
