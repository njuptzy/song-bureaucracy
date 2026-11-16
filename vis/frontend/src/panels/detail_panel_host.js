/**
 * 左栏词条详情区 SVG 标题栏、分页锚点与空状态宿主桥接模块。
 */
import { svgTextLength, svgSubstringLength } from '../stage/svg_text_metrics.js';
import { svgElement } from '../design/svg.js';
import { canvasSlot, canvasSlots } from '../design/canvas_shell.js';
import { svgLocalBounds } from '../stage/svg_geometry.js';
import { detailHeaderLayout } from '../domain/detail_header.js';
import { DESIGN_TOKENS } from '../design/tokens.js';
import { DETAIL_PANEL_RIGHT, DETAIL_PANEL_DESIGN_BOTTOM, DETAIL_CONTENT_LEFT_SHIFT, LEFT_PANEL_FONT } from './left_panel_constants.js';

const DETAIL = DESIGN_TOKENS.detail;
const { titleFontSize: DETAIL_TITLE_FONT_SIZE, iconSize: DETAIL_ICON_SIZE, iconX: DETAIL_ICON_X,
  titleX: DETAIL_TITLE_X, endpointIconGap: ENDPOINT_ICON_GAP } = DETAIL;
/**
 * 安全更新目标 DOM 节点的纯文本内容。
 * @param {Node|null} node 目标节点
 * @param {string|number|null|undefined} value 待写入文本
 */
const setText = (node, value) => { if (node) node.textContent = String(value ?? ''); };

/** Geometry and action callbacks are supplied by the host. No entities, snapshots or Vue refs are owned here. */
export function createDetailPanelHost({ getGeometry, badgeFor, canCancel, onCancel, onScan,
  computedStyle = element => getComputedStyle(element) }) {
  function setupDetailPanel(svg) {
    const geometry = getGeometry();
    const panelNodes = canvasSlots(svg, 'detail-');
    if (!panelNodes.length) return;
    const panelGroup = svgElement('g', {class: 'detail-panel-group'});
    if (geometry.shift) panelGroup.setAttribute('transform', `translate(0 ${geometry.shift})`);
    svg.insertBefore(panelGroup, panelNodes[0]);
    panelNodes.forEach(node => panelGroup.appendChild(node));
    panelGroup.__topRightBorder = canvasSlot(svg, 'detail-border-right');
    panelGroup.__topLeftBorder = canvasSlot(svg, 'detail-border-left');
    for (const border of [panelGroup.__topRightBorder, panelGroup.__topLeftBorder]) {
      border?.classList.add('detail-panel-frame');
      const points = border?.getAttribute('points') || '';
      border?.setAttribute('points', points.replaceAll(String(DETAIL_PANEL_DESIGN_BOTTOM), String(geometry.bottom))
        .replaceAll(String(DETAIL.originalRight), String(DETAIL_PANEL_RIGHT)));
    }
  }

  function clearTextWidthConstraint(element) {
    if (!element) return;
    element.removeAttribute("textLength");
    element.removeAttribute("lengthAdjust");
  }

  function detailHeaderSlots(svg) {
    return { title: canvasSlot(svg, 'detail-title'), year: canvasSlot(svg, 'detail-year') };
  }

  function detailTypeIcon(letterText, x, centerY, color, ariaLabel) {
    const icon = svgElement("g", {
      class: "detail-entity-type-icon",
      transform: `translate(${-DETAIL_CONTENT_LEFT_SHIFT} 0)`,
      role: "img", "aria-label": ariaLabel,
    });
    icon.appendChild(svgElement("rect", {
      x, y: centerY - DETAIL_ICON_SIZE / 2, width: DETAIL_ICON_SIZE, height: DETAIL_ICON_SIZE, rx: 3, fill: color,
    }));
    const letter = svgElement("text", {
      x: x + DETAIL_ICON_SIZE / 2, y: centerY, "text-anchor": "middle",
      "dominant-baseline": "central", fill: "#fff",
      "font-size": 14, "font-family": LEFT_PANEL_FONT,
    });
    letter.textContent = letterText;
    icon.appendChild(letter);
    return icon;
  }

  function layoutDetailHeader(svg, titleText, yearText, options = {}) {
    const geometry = getGeometry();
    const slots = detailHeaderSlots(svg);
    slots.title?.style.setProperty("font-size", `${DETAIL_TITLE_FONT_SIZE}px`);
    const endpoints = Array.isArray(options.endpoints) && options.endpoints.length === 2 && options.endpoints.every(Boolean)
      ? options.endpoints : null;
    const endpointPrefix = endpoints ? `${endpoints[0].title} → ` : "";
    if (endpoints && slots.title) {
      const tail = svg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "tspan");
      tail.setAttribute("dx", String(ENDPOINT_ICON_GAP));
      tail.textContent = endpoints[1].title;
      slots.title.replaceChildren(svg.ownerDocument.createTextNode(endpointPrefix), tail);
    } else {
      setText(slots.title, titleText);
    }
    setText(slots.year, yearText);
    slots.title?.style.removeProperty("display");
    slots.year?.style.setProperty("display", "none");
    clearTextWidthConstraint(slots.title);
    clearTextWidthConstraint(slots.year);
    if (!slots.title || !slots.year) return { ...slots, contentOffsetY: 0 };

    svg.querySelectorAll(".detail-entity-type-icon").forEach((node) => node.remove());
    const entityType = (endpoints ? endpoints[0] : options.entity)?.type;
    const hasTypeIcon = entityType === "机构" || entityType === "官职";
    if (hasTypeIcon) {
      const titleBox = svgLocalBounds(slots.title) || { x: 0, y: 0, width: 0, height: 0 };
      const centerY = DETAIL.titleY + titleBox.y + titleBox.height / 2;
      const titleColor = computedStyle(slots.title).fill || "#563905";
      const first = endpoints ? endpoints[0] : options.entity;
      const letter = badgeFor(first) || (entityType === "机构" ? "机" : "官");
      slots.title.parentNode.insertBefore(
        detailTypeIcon(letter, DETAIL_ICON_X, centerY, titleColor, letter === "吏" ? "吏" : letter === "统" ? "统称" : entityType),
        slots.title,
      );
      if (endpoints) {
        slots.title.setAttribute("transform", `translate(${DETAIL_TITLE_X - DETAIL_CONTENT_LEFT_SHIFT} ${DETAIL.titleY})`);
        const before = svgSubstringLength(slots.title, 0, endpointPrefix.length);
        const second = endpoints[1];
        const secondLetter = badgeFor(second) || (second.type === "机构" ? "机" : "官");
        slots.title.parentNode.insertBefore(
          detailTypeIcon(secondLetter, DETAIL_TITLE_X + before + (ENDPOINT_ICON_GAP - DETAIL_ICON_SIZE) / 2, centerY, titleColor,
            secondLetter === "吏" ? "吏" : secondLetter === "统" ? "统称" : second.type),
          slots.title,
        );
      }
    }
    slots.title.setAttribute("transform", `translate(${(hasTypeIcon ? DETAIL_TITLE_X : DETAIL_ICON_X) - DETAIL_CONTENT_LEFT_SHIFT} ${DETAIL.titleY})`);
    slots.year.setAttribute("transform", `translate(${DETAIL.yearX} ${DETAIL.yearY})`);
    const layout = detailHeaderLayout({
      titleWidth: svgTextLength(slots.title),
      yearWidth: svgTextLength(slots.year),
      forceStacked: options.forceStacked === true,
      panelRight: geometry.panelRight,
    });
    slots.year.setAttribute("transform", `translate(${layout.yearX} ${layout.yearY})`);

    const panelGroup = svg.querySelector(".detail-panel-group");
    const topRightBorder = panelGroup?.__topRightBorder;
    if (geometry.compact) {
      const frameTop = geometry.frameTop - geometry.shift;
      if (panelGroup && !panelGroup.__frameTopLine) {
        panelGroup.__frameTopLine = svgElement("line", { class: "left-column-top-border", stroke: "#563905", "stroke-width": 1.15 });
        panelGroup.appendChild(panelGroup.__frameTopLine);
      }
      panelGroup?.__frameTopLine?.setAttribute("x1", geometry.frameLeft);
      panelGroup?.__frameTopLine?.setAttribute("x2", geometry.frameRight);
      panelGroup?.__frameTopLine?.setAttribute("y1", frameTop);
      panelGroup?.__frameTopLine?.setAttribute("y2", frameTop);
      panelGroup?.__topLeftBorder?.setAttribute("points", `${geometry.frameLeft} ${frameTop} ${geometry.frameLeft} ${geometry.bottom}`);
      panelGroup?.__topLeftBorder?.style.setProperty("stroke", "#563905");
      panelGroup?.__topLeftBorder?.style.setProperty("stroke-opacity", "0.3");
      topRightBorder?.setAttribute("points", `${geometry.frameLeft} ${geometry.bottom} ${geometry.frameRight} ${geometry.bottom}`);
      topRightBorder?.style.removeProperty("stroke");
      topRightBorder?.style.removeProperty("stroke-opacity");
      if (panelGroup && !panelGroup.__dividerLine) {
        panelGroup.__dividerLine = svgElement("line", { class: "left-column-divider", stroke: "#563905", "stroke-opacity": 0.3, "stroke-width": 1.15 });
        panelGroup.appendChild(panelGroup.__dividerLine);
      }
      panelGroup?.__dividerLine?.setAttribute("x1", geometry.frameRight);
      panelGroup?.__dividerLine?.setAttribute("x2", geometry.frameRight);
      panelGroup?.__dividerLine?.setAttribute("y1", frameTop);
      panelGroup?.__dividerLine?.setAttribute("y2", geometry.bottom);
    } else {
      topRightBorder?.setAttribute(
        "points",
        `${DETAIL.borderStartX} ${geometry.bottom} ${DETAIL_PANEL_RIGHT} ${geometry.bottom} ${DETAIL_PANEL_RIGHT} ${DETAIL.borderY} ${layout.borderStartX} ${DETAIL.borderY}`,
      );
    }
    return {
      ...slots,
      contentOffsetY: 0,
    };
  }


  function placeDetailCancelAction(layer) {
    const action = layer?.querySelector(":scope > .detail-cancel-action");
    if (!action) return;
    const right = getGeometry().actionRight - (layer.querySelector(":scope > .detail-scan-action") ? 76 : 0);
    action.setAttribute("transform", `translate(${right} 0)`);
  }

  function appendDetailCancelAction(layer, labelY) {
    if (!layer || !canCancel()) return;
    const action = svgElement("g", { class: "detail-evidence-action detail-cancel-action", role: "button", tabindex: "0" });
    action.setAttribute("aria-label", "取消选中当前机构，年份保持不变");
    const text = svgElement("text", { class: "detail-cancel-action-text", x: 0, y: labelY, "text-anchor": "end" });
    text.textContent = "× 取消选中";
    const hit = svgElement("rect", { class: "detail-evidence-action-hit", x: -66, y: labelY - 21, width: 66, height: 30 });
    const tip = svgElement("title");
    tip.textContent = "取消选中当前机构，年份保持不变";
    action.append(hit, text, tip);
    action.addEventListener("click", onCancel);
    action.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") onCancel(event);
    });
    layer.appendChild(action);
    placeDetailCancelAction(layer);
  }

  function appendDictionaryScanAction(layer, labelY, entry) {
    const pages = entry?.imagePages || [];
    if (!layer || !pages.length) return;
    const action = svgElement("g", { class: "detail-evidence-action detail-scan-action", role: "button", tabindex: "0" });
    action.setAttribute("aria-label", `查看《${entry.title || "词条"}》原书第${pages.join("、")}页原图`);
    const right = getGeometry().actionRight;
    const hit = svgElement("rect", { class: "detail-evidence-action-hit", x: right - 73, y: labelY - 21, width: 73, height: 30 });
    const surface = svgElement("line", { class: "detail-evidence-action-surface", x1: right - 60, x2: right, y1: labelY + 5, y2: labelY + 5 });
    const text = svgElement("text", { class: "cls-51 detail-evidence-action-text", x: right, y: labelY, "text-anchor": "end" });
    text.textContent = "查看原图";
    action.append(hit, surface, text);
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onScan(entry);
    };
    action.addEventListener("click", activate);
    action.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
    layer.appendChild(action);
    placeDetailCancelAction(layer);
  }
  return { setupDetailPanel, layoutDetailHeader, appendDetailCancelAction, appendDictionaryScanAction };
}

/** Serializable HTML panel binding; scrolling and Vue scheduling remain host responsibilities. */
export function detailContentBinding(payload, geometry) {
  return {
    bounds: geometry.folded ? null : {
      x: DETAIL.contentX, y: DETAIL.contentTop + geometry.shift,
      width: DETAIL.contentWidth - geometry.narrow + geometry.extra,
      height: Math.max(0, DETAIL.contentBottom - DETAIL.contentTop + geometry.extension),
    },
    sections: payload.sections || [],
  };
}
