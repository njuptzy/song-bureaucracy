import { svgTextLength } from "../../stage/svg_geometry.js";
import { svgElement } from "../../design/tokens.js";
import * as d3 from "d3";
import { buildCompositionModel } from "../../domain/composition.js";
import { layoutComposition, fitCompositionBlock } from "../../layout/composition_layout.js";

/**
 * 独立编制视图横向多行文本折行与省略号截断绘制工具。
 */

// Width is measured only for line wrapping; it never feeds back into the area layout.
/**
 * 在给定矩形框内按字号自动折行绘制横向 SVG 文本，超出最大行数时末尾追加省略号。
 * @param {Element} parent 父级 SVG 容器
 * @param {{ rect: { x: number, y: number, width: number, height: number }, text: string, cls?: string, fontSize: number, entityId?: number|null }} options 矩形框、文本与字号参数
 * @returns {{ height: number, width: number }} 实际占用的文本宽高
 */
export function stampHorizontalText(parent, { rect, text, cls, fontSize, entityId = null }) {
  const lineHeight = fontSize * 1.25;
  const maxLines = Math.floor(rect.height / lineHeight);
  if (!text || rect.width <= 0 || maxLines < 1) return { height: 0, width: 0 };
  const element = svgElement("text", {
    class: cls, transform: `translate(${rect.x} ${rect.y + fontSize})`,
  });
  element.style.writingMode = "horizontal-tb";
  element.style.textOrientation = "mixed";
  element.style.fontSize = `${fontSize}px`;
  if (entityId != null) element.dataset.entityId = String(entityId);
  parent.appendChild(element);
  const measure = (value) => {
    element.textContent = value;
    return svgTextLength(element);
  };
  const chars = Array.from(String(text));
  const lines = [];
  let offset = 0;
  while (offset < chars.length && lines.length < maxLines) {
    let line = "";
    while (offset < chars.length && measure(line + chars[offset]) <= rect.width) {
      line += chars[offset++];
    }
    if (!line) break;
    if (lines.length === maxLines - 1 && offset < chars.length) {
      while (line && measure(line + "…") > rect.width) line = Array.from(line).slice(0, -1).join("");
      if (measure(line + "…") <= rect.width) line += "…";
    }
    lines.push(line);
  }
  if (!lines.length) { element.remove(); return { height: 0, width: 0, truncated: true }; }
  const truncated = offset < chars.length;
  const width = Math.max(...lines.map(measure));
  element.textContent = "";
  lines.forEach((line, index) => {
    const span = svgElement("tspan", { x: 0, y: index * lineHeight });
    span.textContent = line;
    element.appendChild(span);
  });
  return { height: lines.length * lineHeight, width, element, truncated };
}

/**
 * 独立官职编制视图（`composition`）SVG 渲染器：构建机构-官职编制矩阵块、员额视觉编码与选中交互绑定。
 */

const COMPOSITION_LEVEL_TINT = 'fill: none; stroke-width: 1.15px';
/** Institutions, hierarchy and staff are supplied independently of other views. */
export function createCompositionRenderer({ getSelectedId, getFocus, getIndex,
  childrenFor, staffFor, getBounds, actions }) {
    const titleOf = id => getIndex().entityMap.get(id)?.title || `#${id}`;
  function stampCompositionItem(layer, item, geometry) {
    const { rect } = item;
    const labelRect = item.labelRect || rect;
    const group = svgElement("g", { class: `composition-item composition-${item.kind}` });
    group.style.cursor = "pointer";
    const selected = item.id === getSelectedId();
    group.setAttribute("role", "button");
    group.setAttribute("tabindex", "0");
    group.setAttribute("aria-label", item.title);
    group.setAttribute("aria-pressed", String(selected));
    // 只强调名称栏，避免将整个员额面积铺满选中色。
    const selection = svgElement("rect", {
      class: "composition-selection", x: labelRect.x, y: labelRect.y,
      width: labelRect.width, height: labelRect.height,
      fill: "#918069", "fill-opacity": selected ? 0.08 : 0,
      stroke: "#918069", "stroke-opacity": selected ? 0.45 : 0,
      "stroke-width": 0.8, "pointer-events": "none",
    });
    group.appendChild(selection);
    const emphasize = (active) => selection.setAttribute("fill-opacity", selected ? "0.08" : active ? "0.06" : "0");
    group.addEventListener("mouseenter", () => emphasize(true));
    group.addEventListener("mouseleave", () => emphasize(false));
    group.addEventListener("focus", () => emphasize(true));
    group.addEventListener("blur", () => emphasize(false));
    group.addEventListener("keydown", event => {
      if (event.target !== group || !["Enter", " "].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      actions.selectEntity(item.id);
    });
    // 编制面积按员额：本机构员额未载（或无编制记录）时面积只是 1 人占位，名称栏铺淡斜线提示。
    if (item.quotaMissing) {
      group.appendChild(svgElement("rect", {
        class: "composition-quota-missing",
        x: labelRect.x,
        y: labelRect.y,
        width: labelRect.width,
        height: labelRect.height,
        fill: "url(#composition-missing-hatch)",
        "pointer-events": "none",
      }));
    }
    if (item.kind === "column") {
      const level = Math.min(4, Math.max(3, Number(item.depth || 1) + 2));
      group.appendChild(svgElement("rect", {
        class: `cls-18 composition-institution-border composition-level-${level}`,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        style: COMPOSITION_LEVEL_TINT,
      }));
    } else {
      group.appendChild(svgElement("rect", {
        class: "composition-item-hit-area",
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      }));
    }
    d3.select(group).on("click", (event) => {
      event.stopPropagation();
      actions.selectEntity(item.id);
    });
    const titleClass = item.kind === "focus"
      ? "cls-28"
      : item.kind === "section"
        ? "cls-38"
        : "cls-50";
    const titleFontSize = item.fontSize || (item.kind === "focus"
      ? geometry.focusTitleFontSize
      : item.kind === "section"
        ? geometry.sectionTitleFontSize
        : geometry.columnTitleFontSize);
    // 先挂入 SVG，再按原字体实际宽度换行；不把文字测量反馈给布局。
    layer.appendChild(group);

    // 窄格减少文字边距，原本容得下一字的格子仍能逐字换行。
    const paddingX = Math.min(4, Math.max(0, (labelRect.width - titleFontSize - 1) / 2));
    const textRect = {
      x: labelRect.x + paddingX, y: labelRect.y + 4,
      width: Math.max(0, labelRect.width - paddingX * 2),
      height: Math.max(0, labelRect.height - 8),
    };
    // 层次编码：标题一律用本层固定字号（focus 32 / section 18 / column 14 / nested 12），
    // 不缩字；横排换行放不下时截断，悬停显示全名。
    const levelSizes = geometry.fixedTitleFontSizes || {};
    const levelTitleFontSize = (item.kind === "focus"
      ? levelSizes.focus
      : item.kind === "section"
        ? levelSizes.section
        : (Number(item.depth || 1) > 1 ? levelSizes.nested : levelSizes.column)) || titleFontSize;
    const title = stampHorizontalText(group, {
      rect: textRect, text: item.title, cls: titleClass,
      fontSize: levelTitleFontSize, entityId: item.id,
    });
    if (title.truncated) {
      // 名称被截断时悬停显示全名（与层级图同一张悬停卡）
      group.addEventListener("mouseenter", () => actions.showHover(title.element || group, { title: item.title }));
      group.addEventListener("mouseleave", actions.scheduleHideHover);
      group.addEventListener("pointerdown", actions.hideHover);
    }
    if (item.titlePlateRect && title.element) {
      const plate = svgElement("rect", {
        class: "composition-focus-title-plate",
        fill: "#918069", "fill-opacity": 0.06,
        x: Math.max(labelRect.x, textRect.x - 2), y: textRect.y - 2,
        width: Math.min(labelRect.width, title.width + 4), height: title.height + 4,
      });
      group.insertBefore(plate, title.element);
    }
    const staffTop = title.height + 5;
    stampHorizontalText(group, {
      rect: { ...textRect, y: textRect.y + staffTop, height: Math.max(0, textRect.height - staffTop) },
      text: item.staff?.length ? item.staffText : "",
      cls: `${item.staffClass || "cls-31"} composition-staff-text`,
      fontSize: item.staffFontSize || geometry.staffFontSize,
    });
    for (const child of item.children || []) stampCompositionItem(layer, child, geometry);
  }

  function renderDynamicComposition(svg) {
    svg.querySelector(".dynamic-composition-layer")?.remove();
    const layer = svgElement("g", { class: "dynamic-composition-layer" });
    svg.appendChild(layer);
    if (!svg.querySelector("#composition-missing-hatch")) {
      const defs = svg.querySelector("defs") || svg.insertBefore(svgElement("defs"), svg.firstChild);
      const pattern = svgElement("pattern", {
        id: "composition-missing-hatch", width: 5, height: 5,
        patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)",
      });
      pattern.appendChild(svgElement("line", { x1: 0, y1: 0, x2: 0, y2: 5, stroke: "#756156", "stroke-opacity": 0.62, "stroke-width": 1.1 }));
      defs.appendChild(pattern);
    }
    const focus = getFocus();
    const model = focus && buildCompositionModel({
      focusId: focus.id,
      entityMap: getIndex().entityMap,
      childrenFor,
      staffFor,
      titleOf,
    });
    const contentBounds = getBounds();
    const layout = model && layoutComposition(model, {
      layoutAlgorithm: "squarify-sorted",
      origin: {
        x: contentBounds.x,
        y: contentBounds.y,
      },
      maxWidth: contentBounds.width,
      maxHeight: contentBounds.height,
    });
    if (!layout) return;
    const { geometry } = layout;
    const fitted = fitCompositionBlock(layout.bounds, contentBounds);
    if (!fitted) return;
    const content = svgElement("g", {
      class: "dynamic-composition-fitted-content",
      transform: `translate(${fitted.translateX} ${fitted.translateY}) scale(${fitted.scale})`,
    });
    layer.appendChild(content);

    content.appendChild(svgElement("rect", {
      class: "cls-3 composition-institution-border composition-level-1",
      x: layout.parentRect.x,
      y: layout.parentRect.y,
      width: layout.parentRect.width,
      height: layout.parentRect.height,
    }));
    stampCompositionItem(content, layout.focusLabel, geometry);
    for (const block of layout.blocks) {
      content.appendChild(svgElement("rect", {
        class: "cls-17 composition-institution-border composition-level-2",
        x: block.rect.x,
        y: block.rect.y,
        width: block.rect.width,
        height: block.rect.height,
        style: COMPOSITION_LEVEL_TINT,
      }));
      if (block.label) stampCompositionItem(content, block.label, geometry);
      for (const item of block.items) stampCompositionItem(content, item, geometry);
    }
  }
  return { renderDynamicComposition };
}
