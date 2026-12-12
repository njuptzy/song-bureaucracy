import { label as translateLabel, t } from "../../text/dict.js";
import { svgTextLength } from "../../stage/geometry.js";
import { svgElement } from "../../design/tokens.js";
import * as d3 from "d3";
import { buildCompositionModel, staffEdgeStateOf } from "../../domain/composition.js";
import { layoutComposition, fitCompositionBlock, INLINE_COMPOSITION, clampCompositionScroll, compositionSliderGeometry, compositionScrollAfterDrag, layoutInlineComposition, INLINE_TITLE_POLYGON_BOUNDS } from "../../layout/composition_layout.js";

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

/** Render officers and a single opened page; selection/navigation are host actions. */
export function renderInlineStaff({ compositionContent, officialTemplate, pageTemplate,
  geometry, entity, entities, data, snapshot, selection, presentation, actions }) {
  const titleOf = id => entities.get(id)?.title || `#${id}`;
  const selectedOfficial = geometry.selectedIndex >= 0
    ? entities.get(geometry.staff[geometry.selectedIndex].official)
    : null;
  const values = selectedOfficial ? presentation.detailValues(selectedOfficial) : null;
  geometry.staff.forEach((edge, index) => {
    if (!officialTemplate) return;
    const group = officialTemplate.cloneNode(true);
    const label = group.querySelector('[data-glyph-part="staff-label"]');
    const offsetX = geometry.barX(index) - INLINE_COMPOSITION.barX;
    group.setAttribute("transform", `translate(${offsetX} 0)`);
    for (const bar of group.querySelectorAll("rect")) {
      bar.setAttribute("y", String(INLINE_COMPOSITION.barY));
      bar.setAttribute("width", String(INLINE_COMPOSITION.barWidth));
      bar.setAttribute("height", String(INLINE_COMPOSITION.barHeight));
    }
    const officialTitleText = titleOf(edge.official);
    presentation.fitVerticalBarLabel(label, officialTitleText, group.querySelector('[data-glyph-part="staff-frame"]'));
    const quota = group.querySelector('[data-glyph-part="staff-quota"]');
    const person = group.querySelector('[data-glyph-part="staff-person"]');
    presentation.fitQuotaLabel(quota, person, edge, group.querySelector('[data-glyph-part="staff-frame"]'));
    const isSelected = entity.id === selection.expandedDetailId && edge.official === selection.inlineDetailOfficialId;
    label.style.fill = isSelected ? "#866d6d" : "#351704";
    const isJumpTarget = isSelected && edge.official === selection.jumpHighlightOfficialId;
    group.style.cursor = "pointer";
    if (edge.ghostRemoved) {
      // 本步撤去的编制保留虚影样式，也允许点击核对详情。
      group.classList.add("inline-official-ghost");
      group.style.cursor = "pointer";
      group.style.pointerEvents = "auto";
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        // 虚线留给“可能”；撤去的编制只用朱红淡框与“撤”字标出。
        bar.style.opacity = "0.4";
        bar.style.stroke = "#a23a26";
        bar.style.strokeOpacity = "0.6";
        bar.style.strokeDasharray = "";
      }
      label.style.opacity = "0.45";
      if (quota) quota.style.opacity = "0.45";
      if (person) person.style.opacity = "0.45";
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "400";
      tag.style.fill = "#a23a26";
      tag.textContent = translateLabel("撤");
      group.appendChild(tag);
      compositionContent.appendChild(group);
      return;
    }
    const stageMark = edge.deferredYear == null ? presentation.staffMarks(entity.id).get(edge.official) : null;
    if (stageMark) {
      // 本段新增或员额变化的编制：书脊描朱红边框，顶端标“新”/“改”。
      group.classList.add("inline-official-stage-change");
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.stroke = "#a23a26";
        bar.style.strokeWidth = "1.6";
        bar.style.strokeDasharray = "";
      }
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "400";
      tag.style.fill = "#a23a26";
      tag.textContent = translateLabel(stageMark.short);
      group.appendChild(tag);
      const tagTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      tagTitle.textContent = t('host.staffing.stage_mark', {title:officialTitleText,change:translateLabel(stageMark.text)});
      group.appendChild(tagTitle);
    }
    if (edge.deferredYear == null && !edge.ghostRemoved && snapshot) {
      // 编制的确定程度与机构框同一编码：可能画虚线框，推定、弱推定框线淡到 55%、20%；官名与员额保持清晰。
      const state = staffEdgeStateOf(data, snapshot, edge);
      group.dataset.staffState = state;
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        if (state === "possible") bar.style.strokeDasharray = "4 3";
        if (state === "presumed") bar.style.strokeOpacity = "0.55";
        if (state === "weak") bar.style.strokeOpacity = "0.2";
        if (state === "undated") {
          bar.style.strokeDasharray = "1.5 2.5";
          bar.style.strokeOpacity = "0.45";
        }
      }
    }
    if (edge.deferredYear != null) {
      group.classList.add("inline-official-deferred");
      // 只淡化书脊底色与官名，年份提示保持实色，保证小尺寸下可读。
      // 虚线与淡框留给确定程度，占位书脊不画外框，只写“某年始见”。
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.stroke = "none";
        bar.style.opacity = isSelected ? "0.9" : "0.55";
      }
      label.style.opacity = isSelected ? "1" : "0.6";
      const bar = group.querySelector('[data-glyph-part="staff-frame"]');
      const barBottom = Number(bar?.getAttribute("y")) + Number(bar?.getAttribute("height"));
      if (quota && Number.isFinite(barBottom)) {
        presentation.setText(quota, edge.deferredShort ?? String(edge.deferredYear));
        quota.style.fontSize = "9px";
        quota.style.fontWeight = "400";
        quota.style.fill = "#7a3b1e";
        quota.setAttribute("y", String(barBottom - 13));
      }
      if (person && Number.isFinite(barBottom)) {
        presentation.setText(person, translateLabel(edge.deferredSuffix ?? "年始见"));
        person.style.display = "";
        person.style.fontSize = "8px";
        person.style.fill = "#7a3b1e";
        person.setAttribute("y", String(barBottom - 3));
      }
      const hintTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      const date = edge.deferredText ?? t('host.year', {year:edge.deferredYear});
      const quota = edge.staff_quota ? t('host.staffing.quota', {count:edge.staff_quota,type:edge.staff_type ? t('host.staffing.type_suffix', {type:translateLabel(edge.staff_type)}) : ""}) : "";
      hintTitle.textContent = t('host.staffing.first_record', {title:officialTitleText,date,quota})
        + (edge.deferredSuffix === "始见" ? "" : t('host.staffing.date_uncertain'));
      group.appendChild(hintTitle);
    }
    group.classList.toggle("inline-official-selected", isSelected);
    group.setAttribute("aria-pressed", String(isSelected));
    group.setAttribute("role", "button");
    if (isSelected) {
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.fill = "#d9c5a2";
        bar.style.fillOpacity = "1";
        bar.style.stroke = "#795325";
        bar.style.strokeWidth = "2";
        bar.style.opacity = "1";
      }
      label.style.fill = "#563905";
      label.style.fontWeight = "400";
      label.style.opacity = "1";
    }
    d3.select(group).on("click.inline-official", (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.selectOfficial(entity.id, edge.official, isSelected);
    });
    compositionContent.appendChild(group);
    if (isJumpTarget) {
      const bar = group.querySelector('[data-glyph-part="staff-frame"]') || group.querySelector("rect");
      const barX = Number(bar?.getAttribute("x"));
      const box = Number.isFinite(barX)
        ? {
          x: barX,
          y: INLINE_COMPOSITION.barY,
          width: INLINE_COMPOSITION.barWidth,
          height: INLINE_COMPOSITION.barHeight,
        }
        : null;
      if (box) {
        const pulsing = performance.now() - selection.jumpHighlightStartedAt < selection.jumpHighlightPulseMs;
        for (const [className, inset] of [["jump-highlight-halo", 4], ["jump-highlight-ring", 1.5]]) {
          const ring = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          ring.classList.add(className);
          if (pulsing) ring.classList.add("pulsing");
          ring.setAttribute("x", String(box.x - inset));
          ring.setAttribute("y", String(box.y - inset));
          ring.setAttribute("width", String(box.width + inset * 2));
          ring.setAttribute("height", String(box.height + inset * 2));
          ring.setAttribute("rx", String(inset));
          ring.setAttribute("aria-hidden", "true");
          group.appendChild(ring);
        }
      }
    }
  });

  if (selectedOfficial && pageTemplate && values) {
    const pageX = geometry.barX(geometry.selectedIndex) + INLINE_COMPOSITION.pageXOffset;
    pageTemplate.setAttribute("transform", `translate(${pageX - 812.52} 0)`);
    for (const [index, pageRect] of [...pageTemplate.querySelectorAll("rect")].entries()) {
      pageRect.setAttribute("y", String(INLINE_COMPOSITION.barY + (index ? 4 : 0)));
      pageRect.setAttribute("width", String(INLINE_COMPOSITION.pageWidth));
      pageRect.setAttribute("height", String(INLINE_COMPOSITION.barHeight - (index ? 8 : 0)));
    }
    const description = pageTemplate.querySelector('[data-glyph-part="duty-text"]');
    description.setAttribute(
      "transform",
      `translate(${812.52 + INLINE_COMPOSITION.pageWidth - 12} ${INLINE_COMPOSITION.barY + 10})`
    );
    description.style.fontSize = "9px";
    pageTemplate.dataset.inlineOfficialPage = String(selectedOfficial.id);
    presentation.updatePage(pageTemplate);
    compositionContent.appendChild(pageTemplate);
  }


}

/**
 * @file 内嵌编制详情卡片横向滚动与滑块交互绑定模块。
 * 为卡片内部的裁剪视口绑定滚轮事件、滑块轨道点击定位与滑块拖拽平移，所有监听器随卡片 DOM 生命周期自动销毁。
 */

/**
 * 为内嵌编制卡片绑定横向滚动控制（滚轮、滑块点击与滑块拖拽），并同步更新内容组平移与滑块位置。
 * 事件处理器仅挂载在当前卡片 DOM 节点上，随卡片卸载而自然释放。
 *
 * @param {object} options - 滚动绑定参数
 * @param {SVGGElement} options.card - 内嵌详情卡片根 SVG 组元素
 * @param {object} options.geometry - 内嵌编制面板几何参数（含 `panelWidth`、`totalContentWidth`、`scrollOffset`、`maxScroll`）
 * @param {SVGRectElement|null} options.panelRect - 卡片背景面板矩形元素
 * @param {SVGElement|null} options.panelTrack - 底部滚动条轨道元素
 * @param {SVGElement|null} options.panelProgress - 底部滚动条滑块元素
 * @param {SVGGElement} options.compositionContent - 承载官职书脊与书页的可平移内容组
 * @param {SVGGElement} options.compositionViewport - 施加裁剪路径的内嵌编制视口组
 * @param {Function} options.onScroll - 滚动偏移更新时的回调，接收裁剪后的最新偏移量
 * @returns {void}
 */
export function bindInlineScroll({ card, geometry, panelRect, panelTrack, panelProgress,
  compositionContent, compositionViewport, onScroll }) {
  const panelWidth = geometry.panelWidth;
  let cardScrollOffset = geometry.scrollOffset;
  const slider = compositionSliderGeometry({
    panelWidth,
    totalContentWidth: geometry.totalContentWidth,
    scrollOffset: geometry.scrollOffset,
    maxScroll: geometry.maxScroll,
  });
  const sliderEnabled = slider.enabled;
  const { thumbWidth, thumbTravel } = slider;
  const updateCompositionScroll = (nextOffset) => {
    cardScrollOffset = clampCompositionScroll(nextOffset, geometry.maxScroll);
    onScroll(cardScrollOffset);
    compositionContent.setAttribute(
      "transform",
      `translate(${-cardScrollOffset} 0)`
    );
    if (panelProgress && sliderEnabled) {
      const thumbX = INLINE_COMPOSITION.panelX
        + compositionSliderGeometry({
          panelWidth,
          totalContentWidth: geometry.totalContentWidth,
          scrollOffset: cardScrollOffset,
          maxScroll: geometry.maxScroll,
        }).thumbOffset;
      panelProgress.setAttribute("x", String(thumbX));
    }
  };

  if (panelTrack) {
    panelTrack.removeAttribute("transform");
    panelTrack.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    panelTrack.setAttribute("y", String(INLINE_COMPOSITION.trackY));
    panelTrack.setAttribute("width", String(panelWidth));
    panelTrack.setAttribute("height", "2.77");
    panelTrack.style.display = sliderEnabled ? "" : "none";
  }
  if (panelProgress) {
    panelProgress.removeAttribute("transform");
    panelProgress.setAttribute("y", String(INLINE_COMPOSITION.trackY - 0.7));
    panelProgress.setAttribute("width", String(thumbWidth));
    panelProgress.setAttribute("height", "4.2");
    panelProgress.setAttribute("rx", "2.1");
    panelProgress.style.display = sliderEnabled ? "" : "none";
    panelProgress.style.cursor = sliderEnabled ? "grab" : "default";
  }
  if (sliderEnabled && panelProgress) {
    const sliderHitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    sliderHitArea.classList.add("inline-composition-slider-hit-area");
    sliderHitArea.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    sliderHitArea.setAttribute("y", String(INLINE_COMPOSITION.trackY - 5));
    sliderHitArea.setAttribute("width", String(panelWidth));
    sliderHitArea.setAttribute("height", "12");
    sliderHitArea.setAttribute("fill", "transparent");
    sliderHitArea.style.cursor = "ew-resize";
    card.insertBefore(sliderHitArea, panelProgress);
    d3.select(sliderHitArea).on("click.inline-composition-slider", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const [pointerX] = d3.pointer(event, card);
      const desiredThumbOffset = Math.max(
        0,
        Math.min(thumbTravel, pointerX - INLINE_COMPOSITION.panelX - thumbWidth / 2)
      );
      updateCompositionScroll(desiredThumbOffset / Math.max(1, thumbTravel) * geometry.maxScroll);
    });
  }
  updateCompositionScroll(geometry.scrollOffset);


  const scrollComposition = (event) => {
    if (!sliderEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;
    updateCompositionScroll(cardScrollOffset + delta);
  };
  compositionViewport.addEventListener("wheel", scrollComposition, { passive: false });
  panelRect?.addEventListener("wheel", scrollComposition, { passive: false });
  if (panelProgress && sliderEnabled) {
    d3.select(panelProgress).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          panelProgress.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          updateCompositionScroll(compositionScrollAfterDrag({
            currentOffset: cardScrollOffset,
            deltaX: event.dx,
            maxScroll: geometry.maxScroll,
            thumbTravel,
          }));
        })
        .on("end", () => {
          panelProgress.style.cursor = "grab";
        })
    );
  }

}

/**
 * @file 层级视图内嵌编制详情卡片控制器模块。
 * 负责维护展开机构卡片的横向滚动偏移，协调内嵌编制几何计算、裁剪视口生成、滚动交互绑定与官职书脊渲染。
 * 所有历史模型与选中状态均经命名只读端口读取，不直接持有或修改业务实体状态。
 */

/**
 * 创建层级视图内嵌编制卡片控制器实例；仅维护卡片滚动偏移，其余历史数据与选中状态通过只读端口读取。
 *
 * @param {object} options - 控制器依赖配置
 * @param {object} options.model - 编制模型，提供机构可显示编制列表与当步变化官职集合
 * @param {Function} options.getData - 读取完整数据集的回调
 * @param {Function} options.getIndex - 读取实体索引表的回调
 * @param {Function} options.getSnapshot - 读取当前时间截面快照的回调
 * @param {Function} options.getSelection - 读取展开卡片、选中官职及跳转高亮状态的回调
 * @param {object} options.presentation - 节点标题排版、行变化标记与卡片装饰呈现接口
 * @param {object} options.actions - 宿主交互动作集合（如收起卡片、选中官职）
 * @returns {object} 内嵌编制几何查询、详情卡片渲染方法及滚动偏移读写访问器
 */
export function createInlineCompositionController({ model, getData, getIndex, getSnapshot,
  getSelection, presentation, actions }) {
  let scrollOffset = 0;
  /**
   * 计算指定机构在内嵌编制面板中的几何布局参数（面板宽度、内容总宽、最大滚动量与书脊横坐标）。
   *
   * @param {number} entityId - 目标机构实体编号
   * @returns {object} 内嵌编制面板与官职书脊的几何布局结果
   */
  function inlineCompositionGeometry(entityId) {
    return layoutInlineComposition({ entityId, staff: model.displayStaffFor(entityId),
      changedOfficials: model.stepCompositionOfficials(entityId), ...getSelection(), scrollOffset });
  }
  /**
   * 克隆设计稿模板并在层级树图层中就地渲染展开的机构编制详情卡片。
   *
   * @param {SVGSVGElement} svg - 根 SVG 画布元素（用于挂载裁剪路径定义）
   * @param {SVGGElement} layer - 层级树动态内容图层
   * @param {SVGGElement|null} templateGroup - 设计稿内嵌详情卡片模板组
   * @param {object|null} layout - 机构节点在设计坐标系中的锚点布局位置
   * @param {object|null} entity - 机构实体对象
   * @param {object|null} [nodeData=null] - 层级树节点附加数据（如虚影标识）
   * @returns {void}
   */
  function renderInlineDetailCard(svg, layer, templateGroup, layout, entity, nodeData = null) {

    if (!templateGroup || !layout || !entity) return;
    const card = templateGroup.cloneNode(true);
    card.classList.add("inline-design-detail", "dynamic-tree-node");
    card.dataset.entityId = String(entity.id);
    card.dataset.layoutId = String(entity.id);
    if (getSelection().reparentChildId === entity.id) card.classList.add("hierarchy-drop-preview");
    card.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);

    const titleLabel = card.querySelector('[data-glyph-part="institution-label"]');
    presentation.fitNodeLabel(titleLabel, entity.title, INLINE_TITLE_POLYGON_BOUNDS);

    const geometry = inlineCompositionGeometry(entity.id);
    const officialGroups = [...card.children].filter(
      (element) => element.tagName.toLowerCase() === "g" && element.querySelector('[data-glyph-part="staff-label"]')
    );
    const officialTemplate = card.querySelector('[data-glyph-part="staff-template"]');
    const pageGroup = card.querySelector('[data-glyph-part="duty-group"]');
    const pageTemplate = pageGroup?.cloneNode(true);
    officialGroups.forEach((group) => group.remove());
    pageGroup?.remove();

    // 设计稿中的七栏摘要在机构详情页重复信息且挤压核心编制视图，整体移除。
    const directoryLabel = card.querySelector('[data-glyph-part="directory-label"]');
    directoryLabel?.parentElement?.remove();

    const panelRect = card.querySelector('[data-glyph-part="inline-panel"]');
    if (panelRect) {
      panelRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
      panelRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
      panelRect.setAttribute("width", String(geometry.panelRight - INLINE_COMPOSITION.panelX));
    }
    const panelBorder = card.querySelector('[data-glyph-part="inline-panel-border"]');
    if (panelBorder) {
      panelBorder.setAttribute("x1", String(geometry.panelRight + 2.42));
      panelBorder.setAttribute("x2", String(geometry.panelRight + 2.42));
      panelBorder.setAttribute("y1", String(INLINE_COMPOSITION.panelY));
      panelBorder.setAttribute("y2", String(INLINE_COMPOSITION.panelY + INLINE_COMPOSITION.panelHeight));
    }
    const panelTrack = card.querySelector('[data-glyph-part="panel-track"]');
    const panelProgress = card.querySelector('[data-glyph-part="panel-progress"]');
    const panelWidth = geometry.panelWidth;

    const clipId = `inline-composition-clip-${String(nodeData?.id ?? entity.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
    clipPath.id = clipId;
    clipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
    const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    clipRect.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    clipRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
    clipRect.setAttribute("width", String(panelWidth));
    clipRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
    clipPath.appendChild(clipRect);
    svg.querySelector("defs")?.appendChild(clipPath);
    const compositionViewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
    compositionViewport.classList.add("inline-composition-scroll-viewport");
    compositionViewport.setAttribute("clip-path", `url(#${clipId})`);
    const compositionContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
    compositionContent.classList.add("inline-composition-scroll-content");
    compositionViewport.appendChild(compositionContent);

    bindInlineScroll({ card, geometry, panelRect, panelTrack, panelProgress,
      compositionContent, compositionViewport,
      onScroll: offset => { if (entity.id === getSelection().expandedDetailId) scrollOffset = offset; },
    });
    renderInlineStaff({ compositionContent, officialTemplate, pageTemplate,
      geometry, entity, entities: getIndex().entityMap, data: getData(), snapshot: getSnapshot(),
      selection: getSelection(), presentation, actions });
    card.appendChild(compositionViewport);

    card.setAttribute("aria-label", t('host.staffing.card', {title:entity.title}));
    d3.select(card)
      .on("click.inline-detail", (event) => event.stopPropagation())
      .on("dblclick.inline-detail", (event) => event.stopPropagation());
    if (titleLabel?.parentElement) {
      titleLabel.parentElement.style.cursor = "zoom-out";
      if (!nodeData?.isGhost) {
        titleLabel.parentElement.setAttribute("tabindex", "0");
        presentation.appendRowChanges(titleLabel.parentElement, INLINE_TITLE_POLYGON_BOUNDS, { id: entity.id, title: entity.title });
      }
      d3.select(titleLabel.parentElement).on("click.inline-detail-close", (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.closeCard(entity.id);
      });
    }
    presentation.decorateCard(card, titleLabel, entity, nodeData);
    layer.appendChild(card);
  }
  return { inlineCompositionGeometry, renderInlineDetailCard,
    get scrollOffset() { return scrollOffset; }, set scrollOffset(value) { scrollOffset = value; } };
}

/**
 * @file 内嵌编制卡片中翻开的官职执掌详情书页更新模块。
 * 按官职详情异步加载状态同步书页内的执掌文本锚点属性与无障碍提示。
 */

/**
 * 更新内嵌编制详情卡片中已翻开的官职书页内容与修订号，驱动外层 HTML 文本叠加层同步重绘。
 *
 * @param {SVGGElement} page - 官职详情书页 SVG 元素
 * @param {object} options - 书页更新依赖配置
 * @param {Function} options.getEntity - 按 ID 获取官职实体对象的函数
 * @param {Function} options.getStatus - 获取详情异步加载状态表的函数
 * @param {Function} options.detailValues - 提取官职执掌等详情字段的函数
 * @param {Function} options.svgElement - 创建 SVG 元素的辅助函数
 * @param {string} options.font - 执掌正文使用的字体族名称
 * @returns {void}
 */
export function updateInlineOfficialPage(page, { getEntity, getStatus, detailValues, svgElement, font }) {
  const official = getEntity(Number(page.dataset.inlineOfficialPage));
  if (!official) return;
  page.querySelector("text.cls-66")?.remove();
  const loaded = !getStatus() || getStatus()[official.id] === "loaded";
  const text = loaded ? detailValues(official).duty : t('host.renderer.loading');
  let content = page.querySelector("[data-inline-duty-anchor]");
  if (!content) {
    content = svgElement("rect", {
      "data-inline-duty-anchor": official.id, x: 822.52, y: INLINE_COMPOSITION.barY + 9,
      width: INLINE_COMPOSITION.pageWidth - 20, height: INLINE_COMPOSITION.barHeight - 18,
      fill: "none", "pointer-events": "none",
    });
    page.appendChild(content);
  }
  content.__htmlText = { text, heading: t('host.renderer.duties'), fontFamily: font };
  content.setAttribute("data-content-revision", String(Number(content.getAttribute("data-content-revision") || 0) + 1));
  let title = page.querySelector(":scope > title");
  if (!title) {
    title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    page.appendChild(title);
  }
  title.textContent = text ? `${official.title}：${text}` : official.title;
}
