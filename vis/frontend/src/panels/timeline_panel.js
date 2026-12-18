import { label as translateLabel, t } from "../text/dict.js";
import * as d3 from "d3";
import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { svgElement } from "../design/tokens.js";
import { primaryChangeKind } from "../domain/change_analysis.js";
import { nodeChangeGlyph, NODE_CHANGE_AXIS_Y, drawIntraYearStages, drawNodeChangeCard, drawNodeChangeCaption } from "./change_controls.js";
import { drawSelectedYearHeader } from "./top_controls.js";
import { formatTimelineSelectionHeader, createEntityTimelineCache, compareTimelineEvents, timelineChainPositions, groupTimelineRecords } from "../domain/timeline.js";
import { hierarchyMonthLabel } from "../domain/hierarchy_model.js";
import { renderTimepointEditor, timepointFormValues } from "./timepoint_editor.js";
import { filterTimelineEvents, renderTimelineKindFilter, timelineKindOptions } from "./timeline_filter.js";
import {
  caseChangeFilterOptions,
  displayEventClassification,
  filterCaseChanges,
  formatJudgmentDetails,
  isTimelineEventPending,
  renderCaseChangeFilter,
  renderCaseChangesList,
  renderJudgmentDisclosure,
} from "./timeline_changes.js";
import { buildTimepointEdit, buildTimepointDelete, EVENT_TYPE_LABELS } from "../domain/relation.js";

const bindTimelineAxis = bindTimelineRange;

/**
 * 底部全局宋代纪年时间轴（960–1279）D3 刷选器、帝号色带、主次年份刻度与拖拽年份手柄交互模块。
 */

/**
 * 在主 SVG 底部挂载或更新年份比例尺、朝代/帝王分段标尺及单年/区间刷选交互。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} options 时间元数据、比例尺、几何范围、当前选择与提交回调
 */
export function bindTimelineRange(svg, { meta, yearScale, yearMin, yearMax, scaleEnd,
  geometry, selection, selectionLimits, onCommit }) {
  const [YEAR_MIN, YEAR_MAX] = selectionLimits;
  const { min: TIMELINE_X_MIN, max: TIMELINE_X_MAX, yearWidth: TIMELINE_YEAR_WIDTH } = geometry;
  const { active: timelineSelectionActive, pending: pendingRange } = selection;
  const templates = bindHierarchyHistory(svg, {meta, yearScale, YEAR_MIN: yearMin,
    YEAR_MAX: yearMax, TIMELINE_SCALE_END: scaleEnd, preserveDesignAxis: true});
  if (!templates) return;
  const {originalTriangle, originalYear} = templates;
  const timelineLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  timelineLayer.classList.add("timeline-range-control");
  svg.appendChild(timelineLayer);

  const brush = d3.brushX()
    .extent([[TIMELINE_X_MIN, 909.73], [TIMELINE_X_MAX, 1042]])
    .handleSize(18);
  const brushLayer = d3.select(timelineLayer)
    .append("g")
    .attr("class", "timeline-range-brush")
    .call(brush);
  brushLayer.select(".overlay")
    .attr("fill", "transparent")
    .attr("cursor", "crosshair");
  brushLayer.select(".selection")
    .attr("fill", "transparent")
    .attr("stroke", "none")
    .attr("cursor", "grab");
  brushLayer.selectAll(".handle")
    .attr("fill", "transparent")
    .attr("stroke", "none")
    .attr("cursor", "ew-resize");

  const rangeLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
  rangeLine.classList.add("timeline-selected-range");
  rangeLine.setAttribute("y1", "1024");
  rangeLine.setAttribute("y2", "1024");
  rangeLine.setAttribute("stroke", "#563905");
  rangeLine.setAttribute("stroke-width", "3");
  rangeLine.setAttribute("pointer-events", "none");
  timelineLayer.appendChild(rangeLine);

  const handleGroups = [0, 1].map((index) => {
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.classList.add("timeline-range-handle");
    group.setAttribute("pointer-events", "none");

    const guide = document.createElementNS("http://www.w3.org/2000/svg", "line");
    guide.setAttribute("y1", "909.73");
    guide.setAttribute("y2", "1024");
    guide.setAttribute("stroke", "#351704");
    guide.setAttribute("stroke-width", "0.81");
    guide.setAttribute("stroke-dasharray", "2.1 2.1");
    guide.setAttribute("pointer-events", "none");

    const triangle = originalTriangle.cloneNode(true);
    triangle.style.removeProperty("display");
    triangle.setAttribute("pointer-events", "none");

    const label = originalYear.cloneNode(true);
    label.style.removeProperty("display");
    label.setAttribute("pointer-events", "none");

    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = index === 0 ? t('host.timeline.panel.first_year_of_the_selected_range') : t('host.timeline.panel.last_year_of_the_selected_range');

    group.append(guide, triangle, label, title);
    timelineLayer.appendChild(group);
    return { group, guide, triangle, label, title, index };
  });


  const renderRange = (range) => {
    const selectionVisible = timelineSelectionActive.value;
    rangeLine.style.display = selectionVisible ? "" : "none";
    handleGroups.forEach((handle) => {
      handle.group.style.display = selectionVisible ? "" : "none";
    });
    if (!selectionVisible) return;
    const [start, end] = range;
    const years = [start, end];
    rangeLine.setAttribute("x1", String(yearScale(start)));
    rangeLine.setAttribute("x2", String(yearScale(end)));
    rangeLine.style.display = start === end ? "none" : "";
    for (const handle of handleGroups) {
      const year = years[handle.index];
      const x = yearScale(year);
      const isDuplicate = handle.index === 1 && start === end;
      handle.group.style.display = isDuplicate ? "none" : "";
      handle.guide.setAttribute("x1", String(x));
      handle.guide.setAttribute("x2", String(x));
      handle.triangle.setAttribute("transform", `translate(${x - 837.69} 0)`);
      handle.label.setAttribute("transform", `translate(${x + 7} 1035.22)`);
      handle.label.replaceChildren(document.createTextNode(t('host.year', {year})));
      handle.title.textContent = handle.index === 0 ? t('host.timeline.range_start', {year}) : t('host.timeline.range_end', {year});
    }
  };

  const rangeFromPointer = (event) => {
    const x = d3.pointer(event.sourceEvent, timelineLayer)[0];
    const year = Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(yearScale.invert(x))));
    return [year, year];
  };

  const moveBrush = (range) => {
    if (range[0] === range[1]) {
      const center = yearScale(range[0]);
      brushLayer.call(brush.move, [
        Math.max(TIMELINE_X_MIN, center - TIMELINE_YEAR_WIDTH / 2),
        Math.min(TIMELINE_X_MAX, center + TIMELINE_YEAR_WIDTH / 2),
      ]);
      return;
    }
    brushLayer.call(brush.move, [yearScale(range[0]), yearScale(range[1])]);
  };

  brush.on("brush", (event) => {
    if (!event.sourceEvent || !event.selection) return;
    const nextRange = rangeFromPointer(event);
    timelineSelectionActive.value = true;
    pendingRange.value = nextRange;
    renderRange(nextRange);
  });
  brush.on("end", (event) => {
    if (!event.sourceEvent) return;
    const nextRange = rangeFromPointer(event);
    pendingRange.value = nextRange;
    moveBrush(nextRange);
    onCommit(nextRange);
  });

  // 取消选中当前机构：只清掉选中与其就地详情，年份选择、展开状态都保持不变。

  svg.__syncTimelineSelectionStyle = () => renderRange(pendingRange.value);
  svg.__moveTimelineSelection = () => {
    if (timelineSelectionActive.value) moveBrush(pendingRange.value);
    else brushLayer.call(brush.move, null);
  };
  renderRange(pendingRange.value);
  if (timelineSelectionActive.value) moveBrush(pendingRange.value);
}

/**
 * 底部时间轴观察机构历年变化刻度点与交互热区图层绘制模块。
 */

/**
 * 重绘时间轴上当前观察机构的历年变化图元、连接线、底部图例与悬停/固定详情卡。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} state 观察主体、年份比例尺、变化点数组、固定状态与点击激活回调
 */
export function drawTimelineChangeMarks(svg, {visible, subject, yearMin: YEAR_MIN, yearMax: YEAR_MAX,
  yearScale, singleYear, pinnedChange, caption, card, lines, onActivate}) {
  if (!svg) return;
  svg.querySelector(".timeline-node-changes")?.remove();
  if (!visible) return;
  if (!subject) return;

  const layer = svgElement("g", { class: "timeline-node-changes", "aria-label": t('host.timeline.structure_changes', {title:subject.title}) });
  svg.appendChild(layer);
  const changes = subject.changes
    ? subject.changes.filter((change) => change.year >= YEAR_MIN && change.year <= YEAR_MAX)
    : null;
  caption(layer, subject, changes);
  if (!changes?.length) return;

  const pinned = pinnedChange?.key === subject.key && pinnedChange.year === singleYear
    ? changes.find((change) => change.year === singleYear) || null
    : null;
  const marks = svgElement("g", { class: "node-change-marks" });
  layer.appendChild(marks);
  const pixelsPerYear = Math.abs(yearScale(YEAR_MIN + 1) - yearScale(YEAR_MIN));
  const hitWidth = Math.max(4, Math.min(10, pixelsPerYear));
  for (const change of changes) {
    const x = yearScale(change.year);
    const group = svgElement("g", {
      class: "node-change-mark",
      role: "button",
      tabindex: 0,
      "aria-label": t('host.timeline.year_change', {year:change.year,details:lines(change, subject).map((line) => line.text).join("；")}),
    });
    if (change.year === singleYear) {
      group.appendChild(svgElement("circle", {
        cx: x,
        cy: NODE_CHANGE_AXIS_Y,
        r: 6.6,
        fill: "none",
        stroke: "#563905",
        "stroke-width": 0.9,
        "pointer-events": "none",
      }));
    }
    group.appendChild(nodeChangeGlyph(primaryChangeKind(change), x, NODE_CHANGE_AXIS_Y));
    // 命中区按一年的宽度切分，相邻年份的点也能分别悬停。
    group.appendChild(svgElement("rect", {
      x: x - hitWidth / 2, y: NODE_CHANGE_AXIS_Y - 8, width: hitWidth, height: 16, fill: "transparent",
    }));
    group.style.cursor = "pointer";
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onActivate(subject, change);
    };
    d3.select(group)
      .on("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
      .on("mouseenter", () => card(layer, subject, change, { pinned: false }))
      .on("mouseleave", () => card(layer, subject, pinned, { pinned: true }))
      .on("click", activate)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });
    marks.appendChild(group);
  }
  card(layer, subject, pinned, { pinned: true });
}

/**
 * 底部时间轴动态查询按年高亮机构数柱状图（Scented Histogram）与查询时间窗底衬图层绘制函数。
 * 每一年的柱高严格 = 点到该年时上方当前大类层级树实际高亮的机构个数（按机构去重，遵循当前存续口径）。
 * 平时无激活查询时不绘制任何节点，保持宣纸时间轴零打扰。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} options 命中分布数组、当前大类、柱图口径模式、查询时间窗、当前选中年与点击跳转回调
 */
export function drawDynamicQueryHistogram(svg, {
  visible,
  histogram = [],
  selectedCategory = null,
  histogramMode = "event",
  yearRange = null,
  compareSpan = null,
  yearMin = 960,
  yearMax = 1279,
  yearScale,
  singleYear = null,
  auditMode = false,
  onSelectYear,
}) {
  if (!svg) return;
  svg.querySelector(".timeline-query-histogram")?.remove();
  if (!visible) return;

  const layer = svgElement("g", {
    class: "timeline-query-histogram",
    "aria-label": t("vue.dynamicQuery.histogramAria"),
  });

  // 1. 查询时间窗或双年对照跨度底衬（宣纸暖赭淡洗，绝不引入刺眼冷色，不干扰 D3 刷选拖拽）
  const activeSpan = compareSpan && compareSpan.baseYear != null && compareSpan.targetYear != null
    ? [Math.min(compareSpan.baseYear, compareSpan.targetYear), Math.max(compareSpan.baseYear, compareSpan.targetYear)]
    : (Array.isArray(yearRange) && yearRange.length === 2 ? yearRange : null);
  if (activeSpan) {
    const start = Math.max(yearMin, Math.min(yearMax, activeSpan[0]));
    const end = Math.max(start, Math.min(yearMax, activeSpan[1]));
    const x1 = yearScale(start);
    const x2 = yearScale(Math.min(yearMax + 1, end + 1));
    const width = Math.max(2, x2 - x1);
    const bandColor = auditMode ? "#a23a26" : (compareSpan ? "#c4a676" : "#8c6d3f");
    layer.appendChild(svgElement("rect", {
      class: "timeline-query-window-band",
      x: x1,
      y: 909.73,
      width,
      height: 114.27,
      fill: bandColor,
      "fill-opacity": compareSpan ? 0.16 : 0.09,
      "pointer-events": "none",
    }));
    for (const bx of [x1, x1 + width]) {
      layer.appendChild(svgElement("line", {
        x1: bx,
        x2: bx,
        y1: 909.73,
        y2: 1024,
        stroke: auditMode ? "#a23a26" : "#918069",
        "stroke-opacity": 0.45,
        "stroke-width": 0.8,
        "stroke-dasharray": "2 2",
        "pointer-events": "none",
      }));
    }
  }

  // 1b. 双年对照基准年标记线与轴底标牌（沿用系统朱砂印红 #a23a26，与深墨对比年自然呼应）
  if (compareSpan && compareSpan.baseYear != null) {
    const baseYear = Math.max(yearMin, Math.min(yearMax, compareSpan.baseYear));
    const baseX = yearScale(baseYear);
    layer.appendChild(svgElement("line", {
      class: "timeline-query-compare-base-line",
      x1: baseX,
      x2: baseX,
      y1: 864.5,
      y2: 1024,
      stroke: "#a23a26",
      "stroke-opacity": 0.72,
      "stroke-width": 1.05,
      "stroke-dasharray": "2.5 2",
      "pointer-events": "none",
    }));
    layer.appendChild(svgElement("polygon", {
      class: "timeline-query-compare-base-tri",
      points: `${baseX},1024 ${baseX - 3.6},1029.8 ${baseX + 3.6},1029.8`,
      fill: "#a23a26",
      "pointer-events": "none",
    }));
    const flipAnchor = compareSpan.targetYear == null || baseYear <= compareSpan.targetYear;
    const baseTag = svgElement("text", {
      class: "timeline-query-compare-base-label",
      x: flipAnchor ? (baseX - 7) : (baseX + 7),
      y: 1035.22,
      "text-anchor": flipAnchor ? "end" : "start",
      fill: "#a23a26",
      stroke: "#f5f3ec",
      "stroke-width": "3",
      "paint-order": "stroke",
      "font-size": "10.5",
      "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
      "pointer-events": "none",
    });
    baseTag.textContent = t("vue.dynamicQuery.compareBaseAxisLabel", { year: baseYear });
    layer.appendChild(baseTag);
  }

  // 2. 按年柱状图：利用滚动条下沿至时间轴上沿（y = 864.5..908.5，44px）给柱高，留 2px 避开上方横向滚动条
  const baselineY = 908.5;
  const maxBarHeight = 44;
  const ceilingY = baselineY - maxBarHeight;
  const leftX = yearScale(yearMin);
  const rightX = yearScale(yearMax + 1);
  const categoryLabel = selectedCategory ? translateLabel(selectedCategory) : t("vue.dynamicQuery.allCategories");

  const filtered = histogram.filter((item) => item.year >= yearMin && item.year <= yearMax && item.count > 0);
  const maxCount = filtered.length ? Math.max(...filtered.map((item) => item.count)) : 0;

  layer.appendChild(svgElement("line", {
    class: "timeline-query-histogram-baseline",
    x1: leftX,
    x2: rightX,
    y1: baselineY,
    y2: baselineY,
    stroke: "#918069",
    "stroke-opacity": 0.36,
    "stroke-width": 0.7,
    "pointer-events": "none",
  }));

  if (filtered.length && maxCount > 0) {
    layer.appendChild(svgElement("line", {
      class: "timeline-query-histogram-ceiling",
      x1: leftX,
      x2: rightX,
      y1: ceilingY,
      y2: ceilingY,
      stroke: "#918069",
      "stroke-opacity": 0.22,
      "stroke-width": 0.6,
      "stroke-dasharray": "2 3",
      "pointer-events": "none",
    }));

    // 纵轴数值标尺与短刻度（贴在时间轴左端留白内，清晰与首根柱子拉开距离）
    const appendAxisTick = (text, tickY, textY, cls) => {
      layer.appendChild(svgElement("line", {
        x1: leftX - 3.5,
        x2: leftX,
        y1: tickY,
        y2: tickY,
        stroke: "#918069",
        "stroke-opacity": 0.55,
        "stroke-width": 0.7,
        "pointer-events": "none",
      }));
      const el = svgElement("text", {
        class: cls,
        x: leftX - 6,
        y: textY,
        "text-anchor": "end",
        fill: "#756156",
        "font-size": "9.5",
        "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
        "pointer-events": "none",
      });
      el.textContent = String(text);
      layer.appendChild(el);
    };
    appendAxisTick(maxCount, ceilingY, ceilingY + 4, "timeline-query-axis-max");
    appendAxisTick(0, baselineY, baselineY + 0.5, "timeline-query-axis-min");

    const pixelsPerYear = Math.abs(yearScale(yearMin + 1) - yearScale(yearMin));
    const barWidth = Math.max(2.2, Math.min(7, pixelsPerYear * 0.72));
    const hitWidth = Math.max(5.5, Math.min(11, pixelsPerYear));
    let selectedBarInfo = null;
    let selectedPillEl = null;

    const spanLo = activeSpan ? Math.min(activeSpan[0], activeSpan[1]) : null;
    const spanHi = activeSpan ? Math.max(activeSpan[0], activeSpan[1]) : null;
    const compareModeLabel = compareSpan?.mode
      ? t(`vue.dynamicQuery.compareMode_${compareSpan.mode}`)
      : t("vue.dynamicQuery.compareMode_changed");

    const estimatePillWidth = (text, fontSize = 10) => {
      let units = 0;
      for (const ch of String(text || "")) {
        units += /[\u2e80-\uffff]/.test(ch) ? 1.02 : 0.56;
      }
      return Math.ceil(units * fontSize + 12);
    };

    const createPaperPill = (cls, { borderColor = "#8c6d3f", textColor = "#351704", fontSize = 10, height = 16 } = {}) => {
      const g = svgElement("g", { class: cls, "pointer-events": "none" });
      const bg = svgElement("rect", {
        class: `${cls}-bg`,
        y: 0,
        height,
        rx: 2,
        fill: "#fbf8f1",
        "fill-opacity": 0.96,
        stroke: borderColor,
        "stroke-width": 0.85,
      });
      const labelEl = svgElement("text", {
        class: `${cls}-text`,
        y: height / 2 + 0.5,
        "text-anchor": "middle",
        "dominant-baseline": "central",
        fill: textColor,
        "font-size": String(fontSize),
        "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
      });
      g.append(bg, labelEl);
      return { g, bg, labelEl, height, fontSize };
    };

    const placePill = (pill, anchorX, topY, text) => {
      pill.labelEl.textContent = text;
      let measured = 0;
      try {
        measured = pill.labelEl.getComputedTextLength?.() || 0;
      } catch {
        measured = 0;
      }
      const width = Math.max(24, Math.ceil(measured > 0 ? measured + 12 : estimatePillWidth(text, pill.fontSize)));
      const clampedLeft = Math.max(leftX + 1, Math.min(rightX - width - 1, anchorX - width / 2));
      pill.bg.setAttribute("x", String(clampedLeft));
      pill.bg.setAttribute("y", String(topY));
      pill.bg.setAttribute("width", String(width));
      pill.labelEl.setAttribute("x", String(clampedLeft + width / 2));
      pill.labelEl.setAttribute("y", String(topY + pill.height / 2 + 0.4));
    };

    // 悬停细朱砂导引线 + 宣纸底圆角信息条（浮于柱区顶端，绝不压进柱纹也不遮挡下方帝王年号）
    const hoverGuide = svgElement("line", {
      class: "timeline-query-hover-guide",
      display: "none",
      y1: ceilingY,
      y2: baselineY,
      stroke: "#a23a26",
      "stroke-opacity": 0.65,
      "stroke-width": 0.85,
      "pointer-events": "none",
    });
    const hoverPill = createPaperPill("timeline-query-hover-pill", {
      borderColor: "#a23a26",
      textColor: "#351704",
      fontSize: 10.5,
      height: 17,
    });
    hoverPill.g.setAttribute("display", "none");

    for (const bucket of filtered) {
      const x = yearScale(bucket.year);
      const ratio = bucket.count / maxCount;
      const height = Math.max(2.5, ratio * maxBarHeight);
      const isSelected = bucket.year === singleYear;
      const inSpan = spanLo != null && bucket.year >= spanLo && bucket.year <= spanHi;
      const isPendingPeak = auditMode && bucket.pendingCount > 0;
      // 柔和宣纸浅褐柱身，保证选中年（深墨 #351704）与悬停年（朱砂 #a23a26）一眼清晰脱颖而出
      const fill = isSelected
        ? "#351704"
        : isPendingPeak
          ? "#a23a26"
          : inSpan
            ? "#8c6d3f"
            : "#b8a58b";
      const opacity = isSelected ? 1 : (isPendingPeak ? 0.82 : inSpan ? 0.78 : (0.52 + ratio * 0.26));

      const sampleList = (bucket.sampleTitles || []).slice(0, 3);
      const sampleStr = sampleList.join("、");
      const sampleSuffix = sampleStr ? `（${sampleStr}${bucket.count > sampleList.length ? "等" : ""}）` : "";
      const hoverText = compareSpan?.baseYear != null
        ? t("vue.dynamicQuery.histogramHoverCompare", {
          year: bucket.year,
          base: compareSpan.baseYear,
          mode: compareModeLabel,
          count: bucket.count,
          entities: sampleSuffix,
        })
        : t("vue.dynamicQuery.histogramHoverNormal", {
          year: bucket.year,
          category: categoryLabel,
          count: bucket.count,
          entities: sampleSuffix,
        });

      const group = svgElement("g", {
        class: `timeline-query-bar${isSelected ? " is-selected" : ""}`,
        role: "button",
        tabindex: 0,
        "aria-label": t("vue.dynamicQuery.histogramBarAria", {
          year: bucket.year,
          category: categoryLabel,
          count: bucket.count,
          entities: sampleStr || String(bucket.count),
        }),
      });
      group.style.cursor = "pointer";

      const barW = isSelected ? Math.max(barWidth + 0.8, 3.2) : barWidth;
      const barRect = svgElement("rect", {
        class: "timeline-query-bar-rect",
        x: x - barW / 2,
        y: baselineY - height,
        width: barW,
        height,
        rx: 0.6,
        fill,
        "fill-opacity": opacity.toFixed(2),
        "pointer-events": "none",
      });
      group.appendChild(barRect);

      group.appendChild(svgElement("rect", {
        x: x - hitWidth / 2,
        y: ceilingY,
        width: hitWidth,
        height: maxBarHeight + 1,
        fill: "transparent",
        "pointer-events": "all",
      }));

      const activate = (event) => {
        event.preventDefault();
        event.stopPropagation();
        onSelectYear?.(bucket.year);
      };
      const showHover = () => {
        group.classList.add("is-hovered");
        barRect.setAttribute("fill", "#a23a26");
        barRect.setAttribute("fill-opacity", "0.96");
        hoverGuide.setAttribute("x1", String(x));
        hoverGuide.setAttribute("x2", String(x));
        hoverGuide.setAttribute("y1", String(ceilingY + 15));
        hoverGuide.removeAttribute("display");
        hoverPill.g.removeAttribute("display");
        placePill(hoverPill, x, ceilingY - 1, hoverText);
        selectedPillEl?.setAttribute("display", "none");
      };
      const hideHover = () => {
        group.classList.remove("is-hovered");
        barRect.setAttribute("fill", fill);
        barRect.setAttribute("fill-opacity", opacity.toFixed(2));
        hoverGuide.setAttribute("display", "none");
        hoverPill.g.setAttribute("display", "none");
        selectedPillEl?.removeAttribute("display");
      };
      d3.select(group)
        .on("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        })
        .on("mouseenter", showHover)
        .on("mouseleave", hideHover)
        .on("focus", showHover)
        .on("blur", hideHover)
        .on("click", activate)
        .on("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") activate(event);
        });
      layer.appendChild(group);

      if (isSelected) {
        selectedBarInfo = { year: bucket.year, x, height, count: bucket.count };
      }
    }

    // 当前选中年精确数值小纸牌（宣纸实底深墨细框，哪怕四周全是高柱也 100% 清晰可读）
    if (selectedBarInfo) {
      const pill = createPaperPill("timeline-query-selected-pill", {
        borderColor: "#351704",
        textColor: "#351704",
        fontSize: 10,
        height: 15,
      });
      const pillTop = Math.max(ceilingY - 1, Math.min(baselineY - 17, baselineY - selectedBarInfo.height - 2));
      layer.appendChild(pill.g);
      placePill(pill, selectedBarInfo.x, pillTop, String(selectedBarInfo.count));
      selectedPillEl = pill.g;
    }
    layer.appendChild(hoverGuide);
    layer.appendChild(hoverPill.g);
  }

  svg.appendChild(layer);
}

/**
 * 画布时间轴关联图层门面模块：统一封装年份主标题、年内阶段条、时间轴刷选器、命中密度条与历年变化标记的更新入口。
 */

const NODE_CHANGE_MARKS_VISIBLE = false;
const NODE_CHANGE_LEGEND = [
  ["appear", "新设"],
  ["disappear", "撤销"],
  ["reparent", "改隶"],
  ["childAdded", "下级增"],
  ["childRemoved", "下级减"],
];
const NODE_CHANGE_GROUP_LEGEND = [
  ["appear", "出现"],
  ["disappear", "消失"],
  ["childAdded", "成员增"],
  ["childRemoved", "成员减"],
];

/** Adapts current time and observation state to the independent SVG layer renderers. */
export function createTimelineLayers({getData,getIndex,selection,observation,calendar,geometry,actions,dynamicQuery = () => null}) {
  const {viewMode,timelineSelectionActive,pendingRange,selectedRange,pinnedNodeChange,
    stepReveal,stepDetailsOpen,monthPicker,comparePicker}=selection;
  const {nodeChangeSubject,currentIntraYearStages,currentStageChangeInfo,singleSelectedYear,
    stageContaining,activeIntraYearMoment,observedEntityId,nodeChangeEvidence,nodeChangeLines,
    titleOf,intraYearChangeText}=observation;
  const {yearMin:YEAR_MIN,yearMax:YEAR_MAX,scaleEnd:TIMELINE_SCALE_END,institutionEvolutionActive,evolutionYearRange}=calendar;
  const {scale:yearScale,headerLayout,selectedRangeLabel}=geometry;
  const {commitTimelineRange,openHierarchyMonthPicker,openComparePicker,closeComparePicker,selectIntraYearStage}=actions;
  function renderNodeChangeCard(layer, subject, change, { pinned }) {
    let model = null;
    if (change) {
      const header = formatTimelineSelectionHeader({ selectionActive: true,
        range: [change.year, change.year], rangeLabel: t('host.year', {year:change.year}),
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns });
      // Group evidence comes from an actual changed member; the group has no independent source.
      const source = subject.isGroup
        ? [...(change.childrenAdded || []), ...(change.childrenRemoved || [])]
          .map(id => ({ id, text: nodeChangeEvidence(id, change.year) })).find(item => item.text)
        : { id: subject.entityId, text: nodeChangeEvidence(subject.entityId, change.year) };
      model = { kind: primaryChangeKind(change), markerX: yearScale(change.year),
        heading: `${subject.title} · ${header}`, lines: nodeChangeLines(change, subject),
        evidence: source?.text ? t('host.timeline.evidence', {prefix: subject.isGroup ? t('host.timeline.subject_evidence', {title:titleOf(source.id)}) : t('host.timeline.general_evidence'), text:source.text}) : '' };
    }
    drawNodeChangeCard(layer, model, { pinned, minX: geometry.state.min,
      onDismiss: () => { pinnedNodeChange.value = null; renderNodeChangeMarks(layer.ownerSVGElement); } });
  }

  function renderNodeChangeCaption(layer, subject, changes) {
    const progress = observation.progress();
    drawNodeChangeCaption(layer, {
      pending: !changes,
      progressText: progress == null ? '' : t('host.timeline.progress', {title:subject.title,progress:Math.round(progress*100)}),
      text: changes?.length
        ? (subject.isGroup ? t('host.timeline.members_count', {title:subject.title,count:changes.length}) : t('host.timeline.structure_count', {title:subject.title,count:changes.length}))
        : t('host.timeline.no_changes', {title:subject.title}),
      legend: changes?.length ? (subject.isGroup ? NODE_CHANGE_GROUP_LEGEND : NODE_CHANGE_LEGEND) : [],
    });
  }

  function renderNodeChangeMarks(svg) {
    if (!svg) return;
    drawTimelineChangeMarks(svg, {visible: NODE_CHANGE_MARKS_VISIBLE && viewMode.value === 'hierarchy',
      subject: NODE_CHANGE_MARKS_VISIBLE && viewMode.value === 'hierarchy' ? nodeChangeSubject() : null, yearMin: YEAR_MIN, yearMax: YEAR_MAX, yearScale,
      singleYear: singleSelectedYear(), pinnedChange: pinnedNodeChange.value,
      caption: renderNodeChangeCaption, card: renderNodeChangeCard, lines: nodeChangeLines,
      onActivate: (subject, change) => { pinnedNodeChange.value = {key: subject.key, year: change.year};
        commitTimelineRange([change.year, change.year]); },
    });
  }

  function renderIntraYearStages(svg) {
    if (!svg) return;
    const stages = currentIntraYearStages();
    const changeInfo = stepReveal.value || currentStageChangeInfo();
    const year = singleSelectedYear();
    drawIntraYearStages(svg, {
      stages, active: stageContaining(stages, activeIntraYearMoment() ?? Infinity)?.moment,
      canCompare: year != null && getIndex().entityMap.get(observedEntityId())?.type === '机构',
      canBrowseMonths: year != null && viewMode.value === 'hierarchy',
      monthLabel: year != null && viewMode.value === 'hierarchy' ? hierarchyMonthLabel(getData(), year, activeIntraYearMoment()) : '',
      hasChangeInfo: Boolean(changeInfo), changeText: intraYearChangeText(changeInfo?.changes),
      changePrefix: changeInfo?.prefix, layout: headerLayout(),
    }, {
      toggleMonth: chip => { if (monthPicker.value) monthPicker.value = null; else openHierarchyMonthPicker(chip); },
      toggleCompare: chip => { if (comparePicker.value) closeComparePicker(); else openComparePicker(chip); },
      selectStage: selectIntraYearStage,
      openDetails: () => { stepDetailsOpen.value = true; },
    });
  }

  function bindTimelineRange(svg) {
    bindTimelineAxis(svg, {
      meta: getData()?.meta, yearScale,
      yearMin: institutionEvolutionActive.value ? evolutionYearRange.value[0] : YEAR_MIN,
      yearMax: institutionEvolutionActive.value ? evolutionYearRange.value[1] - 1 : YEAR_MAX,
      scaleEnd: institutionEvolutionActive.value ? evolutionYearRange.value[1] : TIMELINE_SCALE_END,
      geometry: { min: geometry.state.min, max: geometry.state.max, yearWidth: geometry.state.yearWidth },
      selection: { active: timelineSelectionActive, pending: pendingRange },
      selectionLimits: [YEAR_MIN, YEAR_MAX],
      onCommit: commitTimelineRange,
    });
  }

  function renderDynamicQueryHistogram(svg) {
    if (!svg) return;
    const query = dynamicQuery?.();
    const visible = Boolean(query?.active && viewMode.value === "hierarchy" && !institutionEvolutionActive.value);
    const temporal = query?.spec?.temporal;
    const auditMode = Boolean(
      query?.spec?.epistemic?.onlyPendingReview
      || query?.spec?.epistemic?.onlyBounded
      || query?.spec?.epistemic?.onlyUnclassified,
    );
    drawDynamicQueryHistogram(svg, {
      visible,
      histogram: visible ? (query.yearHistogram || []) : [],
      selectedCategory: visible ? (query.selectedCategory || null) : null,
      histogramMode: visible ? (query.stats?.histogramMode || "event") : "event",
      yearRange: visible && temporal?.yearActive ? [temporal.startYear, temporal.endYear] : null,
      compareSpan: visible && query.compare?.active
        ? { baseYear: query.compare.baseYear, targetYear: query.compare.targetYear, mode: query.compare.mode }
        : null,
      yearMin: YEAR_MIN,
      yearMax: YEAR_MAX,
      yearScale,
      singleYear: singleSelectedYear(),
      auditMode,
      onSelectYear: (year) => commitTimelineRange([year, year]),
    });
  }

  function renderSelectedYearHeader(svg) {
    drawSelectedYearHeader(svg, {
      yearLabel: formatTimelineSelectionHeader({ selectionActive: timelineSelectionActive.value,
        range: selectedRange.value, rangeLabel: selectedRangeLabel(),
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns }),
      stageLabel: stageContaining(currentIntraYearStages(), activeIntraYearMoment() ?? Infinity)?.label || '',
      layout: headerLayout(),
    });
  }
  return {renderNodeChangeCard,renderNodeChangeCaption,renderNodeChangeMarks,renderDynamicQueryHistogram,
    renderIntraYearStages,bindTimelineRange,renderSelectedYearHeader};
}

/**
 * Draw the HTML record list inside the existing left-panel geometry.
 * Events, ordering, inherited records and relation semantics are supplied by the host.
 * onMeasure(contentHeight) may return a fitted viewport height; it owns the space
 * shared with the details panel. Navigation callbacks keep selection in the host.
 */
export function renderEntityTimelineContent({
  mount, bounds, fontFamily, entity, events = [], focused = null, eventFocused = null,
  selectedRange, yearActive = false, relationsByTimepoint = new Map(), entityMap,
  eventLabels = {}, selectedRelationId = null, previousScroll = null, evolutionActive = false,
  onMeasure, onScroll, onEventActivate, onEventFocus, onEventHover, onRelation, onLinkedEntity, onEventQuote,
  editor = null, kindFilter = null, citations = {},
  timelineScope = 'entity', caseChanges = null, entityJudgments = null, caseFilter = null,
  onScopeChange = null, onCaseChangeHover = null, onCaseChangeSelect = null, onCaseChangeEditEntity = null,
}) {
  if (!mount) return null;
  const document = mount.ownerDocument;
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  const viewport = html('div', `position:absolute;left:${bounds.x}px;top:${bounds.y}px;width:${bounds.width}px;height:${bounds.height}px;pointer-events:auto;`);
  viewport.className = 'entity-timeline-viewport';
  mount.appendChild(viewport);
  const scroll = html('div', `position:relative;height:100%;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;padding:2px 4px 2px 2px;font-family:${fontFamily};color:#563905;`);
  viewport.appendChild(scroll);
  const measure = () => {
    scroll.style.height = 'auto';
    const contentHeight = Math.ceil(scroll.scrollHeight);
    scroll.style.height = '100%';
    const height = onMeasure?.(contentHeight);
    if (height != null && Number.isFinite(height)) viewport.style.height = `${Math.max(0, height)}px`;
  };
  for (const type of ['wheel', 'pointerdown', 'mousedown', 'dblclick']) {
    scroll.addEventListener(type, (event) => event.stopPropagation());
  }

  const hasCaseChanges = Boolean(evolutionActive && caseChanges?.items?.length);
  const activeScope = hasCaseChanges && timelineScope === 'case' ? 'case' : 'entity';

  // 仅在沿革图有全案变化时，在列表顶部展示轻量宣纸底线切换「本机构 ｜ 全案变化」
  if (hasCaseChanges && onScopeChange) {
    const tabs = html('div', 'display:flex;align-items:baseline;gap:14px;padding:0 4px 5px;margin-bottom:5px;border-bottom:1px solid rgb(145 128 105 / 32%);font-size:12.5px;line-height:1.4;');
    const makeTab = (key, label, countText = '') => {
      const isCurrent = activeScope === key;
      const btn = html(
        'button',
        `border:0;background:none;font:inherit;cursor:pointer;padding:1px 0 3px;margin-bottom:-6px;border-bottom:1.5px solid ${isCurrent ? '#563905' : 'transparent'};color:${isCurrent ? '#563905' : '#918069'};`,
        label,
      );
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(isCurrent));
      if (countText) {
        btn.appendChild(html('span', 'margin-left:4px;font-size:11px;color:#918069;', countText));
      }
      btn.addEventListener('click', (e) => { e.stopPropagation(); onScopeChange(key); });
      return btn;
    };
    const pendingTotal = caseChanges.items.filter((i) => i.reviewState === '待核').length;
    const caseCount = pendingTotal ? t('host.timeline.pending_count', {total:caseChanges.items.length,pending:pendingTotal}) : `${caseChanges.items.length}`;
    tabs.append(
      makeTab('entity', entity?.title || t('host.timeline.panel.this_institution')),
      makeTab('case', t('host.timeline.panel.all_changes'), caseCount),
    );
    scroll.appendChild(tabs);
  }

  // 全案变化模式（合并原沿革图「变化识别」并补全与沿革图、时间轴、辞典对读的联动）
  if (activeScope === 'case') {
    const allItems = caseChanges.items || [];
    const options = caseChangeFilterOptions(allItems);
    const shownItems = caseFilter
      ? filterCaseChanges(allItems, caseFilter.state)
      : allItems;
    if (caseFilter) {
      viewport.appendChild(renderCaseChangeFilter({
        document,
        options,
        filterState: caseFilter.state,
        open: caseFilter.open,
        onOpenChange: caseFilter.onOpenChange,
        onToggleGroup: caseFilter.onToggleGroup,
        onToggleState: caseFilter.onToggleState,
        onToggleOnlyPending: caseFilter.onToggleOnlyPending,
        onReset: caseFilter.onReset,
        top: caseFilter.top,
        right: caseFilter.right,
      }));
    }
    const focusedIdSet = new Set((eventFocused?.ids || []).map(Number));
    const focusedRelSet = new Set((eventFocused?.relationIds || []).map(Number));
    const focusedCaseChangeId = eventFocused?.caseChangeId || null;
    const caseKey = `case:${caseChanges.rootId ?? entity?.id ?? ''}`;
    let caseScrollState = null;
    const rememberCase = (focusKey, fromClick = false) => {
      if (!viewport.isConnected) return;
      caseScrollState = { entityId: caseKey, top: scroll.scrollTop, focusKey, fromClick };
      onScroll?.(caseScrollState);
    };
    const { list: caseList, focusRow: caseFocusRow } = renderCaseChangesList({
      document,
      container: scroll,
      items: shownItems,
      focusedCaseChangeId,
      focusedIds: focusedIdSet,
      focusedRelationIds: focusedRelSet,
      entityMap,
      onHover: onCaseChangeHover,
      onSelect: (item) => {
        rememberCase(`case:${item.id || `${(item.timepointIds || []).join(',')}|${(item.relationIds || []).join(',')}`}`, true);
        onCaseChangeSelect?.(item);
      },
      onSwitchEntity: onCaseChangeEditEntity,
    });
    measure();
    const caseFocusKey = focusedCaseChangeId
      ? `case:${eventFocused?.focusStamp ?? ''}:${focusedCaseChangeId}`
      : eventFocused
        ? `case:${eventFocused.focusStamp ?? ''}:${(eventFocused.ids || []).join(',')}|${(eventFocused.relationIds || []).join(',')}`
        : '';
    const keepCase = previousScroll?.entityId === caseKey ? previousScroll : null;
    scroll.scrollTop = keepCase?.top ?? 0;
    const scrollCaseRowIntoView = () => {
      if (!caseFocusRow || !viewport.isConnected) return;
      let top = 0;
      let cur = caseFocusRow;
      while (cur && cur !== scroll) {
        top += cur.offsetTop || 0;
        cur = cur.offsetParent;
      }
      scroll.scrollTop = Math.max(0, top - 8);
    };
    if (caseList && caseFocusRow && !keepCase?.fromClick && keepCase?.focusKey !== caseFocusKey) {
      scrollCaseRowIntoView();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (!viewport.isConnected) return;
          scrollCaseRowIntoView();
          rememberCase(caseFocusKey, false);
          fadeCaseEdges();
        });
      }
    }
    rememberCase(caseFocusKey, false);
    const fadeCaseEdges = () => {
      const fadeTop = scroll.scrollTop > 1;
      const fadeBottom = scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1;
      const mask = `linear-gradient(to bottom, ${fadeTop ? 'transparent 0, #000 6px' : '#000 0'}, ${fadeBottom ? '#000 calc(100% - 6px), transparent 100%' : '#000 100%'})`;
      scroll.style.maskImage = mask;
      scroll.style.webkitMaskImage = mask;
    };
    fadeCaseEdges();
    scroll.addEventListener('scroll', () => {
      if (!viewport.isConnected) return;
      rememberCase(caseScrollState.focusKey);
      fadeCaseEdges();
    });
    return { viewport, scroll };
  }

  if (!entity) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;padding-top:6px;', t('host.timeline.panel.select_an_institution_to_list_its_records_here')));
    measure();
    return { viewport, scroll };
  }
  if (!events.length) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;', t('host.timeline.panel.no_records')));
    measure();
    return { viewport, scroll };
  }
  // 变化类型与待核筛选只决定列出哪些记载；类型选项按本机构全部记载统计，隐藏的类型不影响其他视图
  const pendingCount = events.filter((ev) => isTimelineEventPending(ev, relationsByTimepoint)).length;
  const onlyPending = Boolean(kindFilter?.onlyPending && pendingCount > 0);
  let shownEvents = kindFilter ? filterTimelineEvents(events, kindFilter.hidden, eventLabels) : events;
  if (onlyPending) {
    shownEvents = shownEvents.filter((ev) => isTimelineEventPending(ev, relationsByTimepoint));
  }
  if (kindFilter) {
    viewport.appendChild(renderTimelineKindFilter({
      document,
      options: timelineKindOptions(events, eventLabels),
      hidden: kindFilter.hidden,
      open: kindFilter.open,
      onOpenChange: kindFilter.onOpenChange,
      onToggle: kindFilter.onToggle,
      onShowAll: kindFilter.onShowAll,
      pendingCount,
      onlyPending,
      onToggleOnlyPending: kindFilter.onToggleOnlyPending,
      top: kindFilter.top,
      right: kindFilter.right,
    }));
  }
  if (!shownEvents.length) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;padding:2px 6px;', t('host.timeline.panel.no_records_match_the_selected_filters')));
    measure();
    return { viewport, scroll };
  }

  const [rangeStart, rangeEnd] = selectedRange;
  const LINE_X = 6, ROW_INDENT = 20, DOT = 9, DOT_CENTER_Y = 11;
  const list = html('div', `position:relative;padding-left:${ROW_INDENT}px;`);
  scroll.appendChild(list);
  let exactFocusRow = null;
  let yearFocusRow = null;
  let scrollState = null;
  const expanded = previousScroll?.entityId === entity.id ? previousScroll.expanded ?? new Set() : new Set();
  const remember = (focusKey, fromClick = false) => {
    if (!viewport.isConnected) return;
    scrollState = { entityId: entity.id, top: scroll.scrollTop, focusKey, fromClick, expanded };
    onScroll?.(scrollState);
  };
  // 已有明确点选的具体记载时，只高亮该条记载，不再把同一年的其他记载一起涂底色、点黑圆点
  const matchesFocus = ev => Boolean(
    focused?.ids?.includes(ev.id)
    || (!ev.isV3Relation && !ev.isV3Duty && eventFocused?.ids?.includes(Number(ev.id)))
    || (ev.relationId != null && (eventFocused?.relationIds || []).map(Number).includes(Number(ev.relationId)))
    || (ev.dutyAssignmentId != null && (eventFocused?.dutyAssignmentIds || []).map(Number).includes(Number(ev.dutyAssignmentId))),
  );
  const matchesYear = ev => !evolutionActive && yearActive && ev.year != null && Math.round(ev.year) >= rangeStart && Math.round(ev.year) <= rangeEnd;
  const hasExactFocus = shownEvents.some(matchesFocus);
  const groups = groupTimelineRecords(shownEvents, citations);
  const mark = (row, index, highlight) => {
    const first = index === 0, last = index === groups.length - 1;
    if (!(first && last)) {
      row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;width:1.5px;background:#918069;opacity:.55;`
        + (first ? `top:${DOT_CENTER_Y}px;bottom:0;` : last ? `top:0;height:${DOT_CENTER_Y}px;` : 'top:0;bottom:0;')));
    }
    row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - DOT / 2}px;top:${DOT_CENTER_Y - DOT / 2}px;`
      + `width:${DOT}px;height:${DOT}px;border-radius:50%;box-sizing:border-box;`
      + (highlight === 'exact'
        ? 'background:#563905;box-shadow:0 0 0 2.5px rgba(86,57,5,0.18);'
        : highlight ? 'background:#563905;' : 'background:#918069;')));
  };
  const yearLabel = ({ year, item }) => {
    if (year == null) return t('host.timeline.panel.year_unknown');
    const start = Number(item.year_start), end = Number(item.year_end);
    return item.time_type === 'bounded' && Number.isFinite(start) && Number.isFinite(end) && end > start
      ? t('host.year_range', {start, end}) : t('host.year', {year:Math.round(year)});
  };
  const renderRecord = (event, index, container) => {
    const isFocused = matchesFocus(event);
    const inYear = matchesYear(event);
    const yearHighlight = inYear && !hasExactFocus;
    const dated = event.year != null;
    const rowYear = dated ? Math.round(event.year) : null;
    const last = index === groups.length - 1;
    // 无纪年的记载不跳年，但点击仍在下方详情原文中定位其引文（沿革图下同时联动事件）
    const row = html('div', `position:relative;padding:4px 7px 6px;border-radius:3px;${dated || evolutionActive || onEventQuote ? 'cursor:pointer;' : ''}`
      + (isFocused
        ? 'background:#efe8d8;box-shadow:inset 2.5px 0 #563905,0 0 0 1px rgba(86,57,5,0.18);'
        : yearHighlight ? 'background:rgba(145,128,105,0.12);box-shadow:inset 2px 0 rgba(86,57,5,0.35);' : ''));
    if (container === list) mark(row, index, isFocused ? 'exact' : (yearHighlight ? 'year' : false));
    const raw = String(event.item.raw_time || '').trim();
    // 原文只给年代区间（如“庆历初”1041–1043）时写整个区间，不写成单一年份，免得读成确定年份
    const yearText = yearLabel(event);
    // 只编辑本机构自己的记载；随统称继承来的记载属于统称，不在这里改
    const editable = Boolean(editor) && !event.item.inheritedFrom;
    const editing = editable && editor.state?.id === event.id;
    // 原始纪年完整显示：放不下就换行，不截成“…”；悬停也能看到全文
    const date = html('div', `font-size:13px;line-height:16px;color:#918069;overflow-wrap:anywhere;${editable ? 'padding-right:30px;' : ''}`);
    date.title = raw && raw !== yearText ? `${yearText}　${raw}` : yearText;
    date.appendChild(html('span', 'font-weight:700;', yearText));
    if (raw && raw !== yearText) date.appendChild(html('span', 'margin-left:8px;', raw));
    row.appendChild(date);
    const body = html('div', 'margin-top:3px;font-size:12.5px;line-height:1.6;color:#563905;');
    const cls = displayEventClassification(event.item, eventLabels);
    body.appendChild(html('span', 'display:inline-block;background:#563905;color:#fff;font-size:11px;line-height:17px;padding:0 4px;border-radius:2px;margin-right:6px;vertical-align:1px;', translateLabel(cls.badge)));
    if (cls.isPending) {
      body.appendChild(html('span', 'font-size:11px;color:#9a493b;margin-right:5px;', translateLabel('待核')));
    } else if (cls.isNonChange) {
      body.appendChild(html('span', 'font-size:11px;color:#918069;margin-right:5px;', translateLabel('非变化')));
    }
    body.appendChild(document.createTextNode(String(event.item.event || t('host.timeline.panel.event_not_recorded')).trim()));
    row.appendChild(body);
    const inherited = event.item.inheritedFrom ? entityMap.get(event.item.inheritedFrom.collectiveId) : null;
    if (inherited) {
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', t('host.timeline.panel.via_collective_entry')));
      const name = html('span', 'color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;', inherited.title);
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        onLinkedEntity?.(inherited.id);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    const dutyState = event.item?.duty_state || '';
    if (dutyState) {
      const dutyLabel = dutyState === 'none' ? t('host.timeline.panel.nominal_only_no_duties')
        : dutyState === 'residual' ? t('host.timeline.panel.nominal_only_residual_duties')
        : dutyState === 'added' ? t('host.timeline.panel.duties_added')
        : dutyState === 'full' ? t('host.timeline.panel.full_duties') : '';
      if (dutyLabel) {
        const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
        sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', dutyLabel));
        row.appendChild(sub);
      }
    }
    for (const relation of relationsByTimepoint.get(event.id) || []) {
      const other = entityMap.get(relation.otherId);
      if (!other) continue;
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', translateLabel(relation.label)));
      const selectedRelation = selectedRelationId === relation.relation?.id;
      if (selectedRelation) sub.style.background = '#e6dcd4b3';
      const name = html('span', `color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;${selectedRelation ? 'font-weight:600;' : ''}`, `${relation.outgoing ? '→ ' : '← '}${other.title}`);
      name.title = t('host.timeline.panel.show_both_institutions_in_the_hierarchy_and_view_the_supporting_evidence');
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        onRelation?.(relation.relation, rowYear);
      });
      sub.appendChild(name);
      if (relation.relation?.change_review_status === '待核') {
        sub.appendChild(html('span', 'font-size:10.5px;color:#9a493b;', translateLabel('待核')));
      }
      row.appendChild(sub);
      // 关系的判定依据各自挂在该关系子行下，不与主时间点的判定依据混并
      const relJudgment = entityJudgments?.relations?.[String(relation.relation?.id)];
      if (relJudgment) {
        const relDetails = formatJudgmentDetails(relJudgment);
        const relDisclosure = renderJudgmentDisclosure(
          document,
          relDetails,
          relDetails.issues.length ? t('host.timeline.relation_assessment_note', {issue:translateLabel(relDetails.issues[0].split('：')[0])}) : t('host.timeline.panel.relationship_assessment'),
        );
        if (relDisclosure) row.appendChild(relDisclosure);
      }
    }
    if (entityJudgments) {
      const tpJudgment = entityJudgments.timepoints?.[String(event.id)];
      const tpDetails = formatJudgmentDetails(tpJudgment || null);
      const disclosure = renderJudgmentDisclosure(
        document,
        tpDetails,
        tpDetails.issues.length ? t('host.timeline.assessment_note', {issue:translateLabel(tpDetails.issues[0].split('：')[0])}) : t('host.timeline.panel.assessment'),
      );
      if (disclosure) row.appendChild(disclosure);
    }
    row.dataset.timepointId = String(event.id);
    if (editable) {
      const edit = html('button', `position:absolute;right:6px;top:3px;border:0;padding:0;background:none;font:inherit;font-size:12px;line-height:16px;cursor:pointer;color:${editing ? '#563905' : '#918069'};border-bottom:1px dotted #918069;opacity:${editing ? 1 : 0};`, editing ? translateLabel('收起') : t('host.timeline.panel.edit'));
      edit.type = 'button';
      edit.className = 'timepoint-edit-action';
      edit.title = t('host.timeline.edit_record', {id:event.id});
      row.addEventListener('mouseenter', () => { edit.style.opacity = '1'; });
      row.addEventListener('mouseleave', () => { if (!editing) edit.style.opacity = '0'; });
      edit.addEventListener('focus', () => { edit.style.opacity = '1'; });
      edit.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        if (editing) editor.onCancel?.(); else editor.onStart?.(event);
      });
      row.appendChild(edit);
    }
    if (evolutionActive) {
      row.addEventListener('mouseenter', () => onEventHover?.(event, true));
      row.addEventListener('mouseleave', () => onEventHover?.(event, false));
    }
    if (dated) {
      row.addEventListener('mouseenter', () => { if (!isFocused) row.style.background = '#91806918'; });
      row.addEventListener('mouseleave', () => { if (!isFocused) row.style.background = yearHighlight ? '#9180690a' : ''; });
    }
    // 统一在冒泡阶段处理行点击：
    // 1. 不拦截行内「判定依据 / 编辑 / 关系链接」的 stopPropagation()；
    // 2. 沿革图下先联动沿革事件（skipUpdate: dated），再由有纪年的行一次性跳年重绘，避免旧 scroll 被先卸载清零。
    if (dated || evolutionActive || onEventQuote) {
      row.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(evolutionActive ? `event:${event.id}` : `${event.id}`, true);
        if (evolutionActive) {
          onEventFocus?.(event, rowYear, { skipUpdate: false });
        } else if (dated) {
          onEventActivate?.(event, rowYear);
        } else if (onEventQuote) {
          onEventQuote(event);
        }
      });
    }
    if (!exactFocusRow && isFocused) exactFocusRow = row;
    if (!yearFocusRow && inYear) yearFocusRow = container === list ? row : container;
    container.appendChild(row);
    if (editing) {
      // 表单放在行外，避免行的点击（沿革事件联动、跳年）被表单内的操作触发；竖线照常接续
      const holder = html('div', `position:relative;padding:0 6px 6px;`);
      if (container === list && !last) holder.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;top:0;bottom:0;width:1.5px;background:#918069;opacity:.55;`));
      holder.appendChild(renderTimepointEditor({ document, state: editor.state, locked: editor.locked,
        onSave: () => editor.onSave?.(), onCancel: () => editor.onCancel?.(), onDelete: () => editor.onDelete?.() }));
      container.appendChild(holder);
      if (!exactFocusRow) exactFocusRow = row;
    }
  };
  groups.forEach((group, index) => {
    if (group.length === 1) return renderRecord(group[0], index, list);
    const key = group[0].id;
    const active = group.some(matchesFocus);
    const highlight = active || (!hasExactFocus && group.some(matchesYear));
    const wrapper = html('div', 'position:relative;');
    mark(wrapper, index, highlight);
    list.appendChild(wrapper);
    const details = html('details', 'padding:3px 6px 6px;');
    details.open = expanded.has(key) || active || group.some(ev =>
      editor?.state?.id === ev.id || (selectedRelationId != null &&
        relationsByTimepoint.get(ev.id)?.some(entry => entry.relation?.id === selectedRelationId)));
    const summary = html('summary', `position:relative;cursor:pointer;font-size:13px;line-height:16px;color:#918069;${highlight ? 'background:#91806914;' : ''}`);
    const dates = new Set(group.flatMap(ev => [yearLabel(ev), ev.item.raw_time || ev.item.time]).filter(Boolean));
    const badges = new Set(group.map(ev => translateLabel(displayEventClassification(ev.item, eventLabels).badge)));
    if (group.some(ev => isTimelineEventPending(ev, relationsByTimepoint))) badges.add(translateLabel('待核'));
    summary.appendChild(html('span', 'font-weight:700;', [...dates].join(' / ')));
    summary.appendChild(html('span', 'margin-left:8px;font-size:12px;', `${[...badges].join(' · ')} × ${group.length}`));
    const texts = new Set(group.map(ev => ev.item.event).filter(Boolean));
    const preview = html('div', 'margin-top:3px;font-size:12.5px;line-height:1.6;color:#563905;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;', [...texts].join(' · '));
    preview.title = preview.textContent;
    summary.appendChild(preview);
    details.appendChild(summary);
    wrapper.appendChild(details);
    group.forEach(ev => renderRecord(ev, index, details));
    details.addEventListener('toggle', () => {
      if (!viewport.isConnected) return;
      if (details.open) expanded.add(key); else expanded.delete(key);
      measure();
      fadeEdges();
    });
  });
  measure();
  const focusRow = exactFocusRow || yearFocusRow;
  const focusKey = eventFocused
    ? `event:${eventFocused.focusStamp ?? ''}:${(eventFocused.ids || []).join(',')}|${(eventFocused.relationIds || []).join(',')}|${(eventFocused.dutyAssignmentIds || []).join(',')}`
    : focused ? focused.ids.join(',') : yearActive ? `${rangeStart}-${rangeEnd}` : '';
  const keep = previousScroll?.entityId === entity.id ? previousScroll : null;
  scroll.scrollTop = keep?.top ?? 0;
  const scrollFocusRowIntoView = () => {
    if (!focusRow || !viewport.isConnected) return;
    let top = 0;
    let cur = focusRow;
    while (cur && cur !== scroll) {
      top += cur.offsetTop || 0;
      cur = cur.offsetParent;
    }
    scroll.scrollTop = Math.max(0, top - 8);
  };
  if (focusRow && !keep?.fromClick && keep?.focusKey !== focusKey) {
    scrollFocusRowIntoView();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!viewport.isConnected) return;
        scrollFocusRowIntoView();
        remember(focusKey, false);
        fadeEdges();
      });
    }
  }
  remember(focusKey, false);
  const fadeEdges = () => {
    const fadeTop = scroll.scrollTop > 1;
    const fadeBottom = scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1;
    const mask = `linear-gradient(to bottom, ${fadeTop ? 'transparent 0, #000 6px' : '#000 0'}, ${fadeBottom ? '#000 calc(100% - 6px), transparent 100%' : '#000 100%'})`;
    scroll.style.maskImage = mask;
    scroll.style.webkitMaskImage = mask;
  };
  fadeEdges();
  scroll.addEventListener('scroll', () => {
    if (!viewport.isConnected) return;
    remember(scrollState.focusKey);
    fadeEdges();
  });
  return { viewport, scroll };
}

/**
 * 左栏中部实体历年大事时间线面板高度预算与滚动视口协调模块。
 */

/**
 * 计算实体时间线可用高度扣除实际内容高度后的富余可让渡像素空间。
 * @param {number} available 分配的可用高度
 * @param {number} contentHeight 内容实际高度
 * @returns {number} 非负富余高度
 */
export function timelineSpareHeight(available, contentHeight) {
  return Math.max(0, available - contentHeight);
}

/** Timeline rendering and local scroll lifetime; navigation is delegated by semantic action. */
export function createEntityTimelinePanel({ getMount, data, selection, layout, actions, svgElement, revision = null }) {
  const cache = createEntityTimelineCache(data.get);
  let stripScroll = null;
  // 行内编辑态跨重绘保留：{ entityId, id, form, reason, error, saving, focusKey }
  let editState = null;
  let lastSvg = null;
  const rerender = () => { if (lastSvg?.isConnected) renderEntityTimelineStrip(lastSvg); };
  // 变化类型筛选：默认全选，只记被取消的类型；切换机构仍保留，便于连看多个机构的同类变化
  const kindHidden = new Set();
  let onlyPending = false;
  let kindFilterOpen = false;
  let timelineScope = 'entity';
  const caseFilterState = { hiddenGroups: new Set(), hiddenStates: new Set(), onlyPending: false };
  const judgmentCache = new Map();
  const pendingJudgmentFetches = new Set();
  const ensureEntityJudgments = (entityId) => {
    if (entityId == null || typeof globalThis.fetch !== 'function') return null;
    const id = String(entityId);
    const version = revision?.version?.() ?? '';
    const key = JSON.stringify([id, version]);
    if (judgmentCache.has(key)) return judgmentCache.get(key);
    if (!pendingJudgmentFetches.has(key)) {
      pendingJudgmentFetches.add(key);
      globalThis.fetch(`/api/change-judgments/entity/${encodeURIComponent(id)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((payload) => {
          judgmentCache.set(key, payload || { timepoints: {}, relations: {} });
          if (String(selection.entity()?.id ?? '') === id && (revision?.version?.() ?? '') === version) rerender();
        })
        .catch(() => {
          judgmentCache.set(key, { timepoints: {}, relations: {} });
        })
        .finally(() => {
          pendingJudgmentFetches.delete(key);
        });
    }
    return null;
  };
  // 勾选列表展开时，点列表外任意处即收起（列表与按钮自身阻止了冒泡）
  const closeKindFilter = () => {
    globalThis.document?.removeEventListener('pointerdown', closeKindFilter);
    if (!kindFilterOpen) return;
    kindFilterOpen = false;
    rerender();
  };
  const setFilterOpen = (open) => {
    kindFilterOpen = open;
    globalThis.document?.removeEventListener('pointerdown', closeKindFilter);
    if (open) globalThis.document?.addEventListener('pointerdown', closeKindFilter);
    rerender();
  };
  const kindFilter = (placement) => ({
    ...placement,
    hidden: kindHidden,
    onlyPending,
    open: kindFilterOpen,
    onOpenChange: setFilterOpen,
    onToggle(kind, shown) {
      if (shown) kindHidden.delete(kind); else kindHidden.add(kind);
      rerender();
    },
    onToggleOnlyPending() {
      onlyPending = !onlyPending;
      rerender();
    },
    onShowAll() { kindHidden.clear(); onlyPending = false; rerender(); },
  });
  const caseFilter = (placement) => ({
    ...placement,
    state: caseFilterState,
    open: kindFilterOpen,
    onOpenChange: setFilterOpen,
    onToggleGroup(group, shown) {
      if (shown) caseFilterState.hiddenGroups.delete(group); else caseFilterState.hiddenGroups.add(group);
      rerender();
    },
    onToggleState(state, shown) {
      if (shown) caseFilterState.hiddenStates.delete(state); else caseFilterState.hiddenStates.add(state);
      rerender();
    },
    onToggleOnlyPending() {
      caseFilterState.onlyPending = !caseFilterState.onlyPending;
      rerender();
    },
    onReset() {
      caseFilterState.hiddenGroups.clear();
      caseFilterState.hiddenStates.clear();
      caseFilterState.onlyPending = false;
      rerender();
    },
  });
  function timepointEditor(entity) {
    if (!revision?.save || !entity) return null;
    if (editState && editState.entityId !== entity.id) editState = null;
    return {
      state: editState,
      locked: Boolean(revision.locked?.()),
      onStart(event) {
        editState = {
          entityId: entity.id,
          id: event.id,
          form: timepointFormValues(event.item, entity.type),
          legacyEventType: String(event.item?.event_type || ''),
          originalChangeGroup: String(event.item?.change_group || ''),
          reason: '',
          error: '',
          saving: false,
          focusKey: 'event',
        };
        rerender();
      },
      onCancel() { editState = null; rerender(); },
      onSave() {
        submit((point, current) => buildTimepointEdit({ point, form: current.form, reason: current.reason, entityType: entity.type, entityTitle: entity.title }));
      },
      onDelete() {
        submit((point, current) => {
          if (!point) throw new Error(t('host.timeline.panel.record_not_found'));
          // 修订服务会连带删除挂在这条记载上的关系及其引用，删除前写明数量
          const relations = (data.get().timelineRelations || []).filter((row) => [row.subject_id, row.object_id].map(String).includes(String(point.id)));
          const tail = relations.length ? t('host.timeline.delete_related', {count: relations.length}) : '';
          if (!globalThis.confirm?.(t('host.timeline.delete_confirm', {id: point.id, time: point.time || point.raw_time || '', event: point.event || '', tail}))) return null;
          return buildTimepointDelete({ point, reason: current.reason, entityTitle: entity.title });
        });
      },
    };
    async function submit(build) {
      const current = editState;
      if (!current || current.saving) return;
      const point = (data.get().timepoints?.[String(entity.id)] || []).find((item) => String(item.id) === String(current.id));
      let payload;
      try {
        payload = build(point, current);
      } catch (reason) {
        current.error = reason.message; rerender(); return;
      }
      if (!payload) return;
      current.saving = true; current.error = ''; rerender();
      const error = await revision.save(payload);
      if (editState !== current) return;
      current.saving = false;
      if (error) { current.error = error; rerender(); return; }
      editState = null; rerender();
    }
  }
function stripFocusFor(entity) {
  if (!entity || selection.focus()?.entityId !== entity.id) return null;
  const [start, end] = selection.range();
  return selection.timeActive() && start === selection.focus().year && end === selection.focus().year ? selection.focus() : null;
}

function renderEntityTimelineStrip(svg) {
  lastSvg = svg;
  layout.state.timelineUnusedHeight = 0;
  getMount()?.replaceChildren();
  svg.querySelector(".entity-timeline-strip")?.remove();
  if (!["hierarchy", "composition"].includes(selection.mode()) || !layout.header().compact || layout.folded()) return;
  const left = 88, right = 444 + layout.extra();
  // 块标题与“机构分类”同一套样式（字号 24.45、墨色，同样缩到 0.82；下划线 0.82 宽深褐线）：
  // 下划线在基线下 14.4，内容从下划线下约 8 开始。
  // 不借用原稿的 cls-41 / cls-5 类名——各画板的类名含义不同（编制画板里 cls-41 是竖排字），一律写明属性。
  const titleY = layout.titleY(), listTop = titleY + 22;
  // “机构详情”标题压在详情框标题（机构名）上方，详情框随 ENTITY_STRIP_HEIGHT 下移
  // Collapsed details dock at the frame bottom, giving their height to the timeline.
  const detailTitleY = layout.state.detailPanelCollapsed
    ? layout.detailBottom() + layout.detailShift() - 28
    : layout.headingBaseline + layout.detailShift();
  // 列表底到“详情”标题字顶（基线上约 18）只留约 8，与标题下划线到内容的间距相当
  const listBottom = detailTitleY - 26;
  const layer = svgElement("g", { class: "entity-timeline-strip", "font-family": layout.font });
  const sectionHeading = (text, baseline) => {
    const heading = svgElement("text", {
      transform: `translate(86.88 ${baseline}) scale(${layout.headingScale})`,
      fill: "#563905", "font-size": 24.45, "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
      style: "writing-mode:horizontal-tb;",
    });
    heading.textContent = text;
    layer.appendChild(heading);
    layer.appendChild(svgElement("line", { x1: 88.53, x2: 261.28, y1: baseline + 14.4, y2: baseline + 14.4, stroke: "#351704", "stroke-width": 0.82 }));
  };
  const absent = layout.absent();
  if (!absent) sectionHeading(t('host.timeline.panel.timeline'), titleY);
  // 选中了某条记载（详情原文正在高亮它的引文）时，标题行右端给出“取消选择”
  const quoteFocus = selection.quoteFocus?.();
  const quoteCancelShown = !absent && !layout.state.timelinePanelCollapsed && quoteFocus && quoteFocus.entityId === selection.entity()?.id;
  if (quoteCancelShown) {
    const cancel = svgElement("g", { class: "detail-evidence-action timeline-quote-cancel", role: "button", tabindex: "0", style: "cursor:pointer;" });
    cancel.setAttribute("aria-label", t('host.timeline.panel.deselect_this_record_and_clear_the_quotation_highlight'));
    const text = svgElement("text", { class: "detail-cancel-action-text", x: right, y: titleY, "text-anchor": "end", fill: "#563905", "font-size": 14 });
    text.textContent = t('host.timeline.panel.deselect');
    const hit = svgElement("rect", { x: right - 80, y: titleY - 21, width: 80, height: 30, fill: "transparent" });
    const tip = svgElement("title");
    tip.textContent = t('host.timeline.panel.deselect_this_record_and_clear_the_quotation_highlight_keep_the_current_year');
    cancel.append(hit, text, tip);
    const run = (event) => { event.preventDefault(); event.stopPropagation(); actions.clearQuote?.(); };
    cancel.addEventListener("click", run);
    cancel.addEventListener("pointerdown", (event) => event.stopPropagation());
    cancel.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") run(event); });
    layer.appendChild(cancel);
  }
  sectionHeading(t('host.timeline.panel.details'), detailTitleY);
  const detailHeadingNodes = [...layer.children].slice(-2);
  svg.appendChild(layer);
  if (!absent) {
    layer.appendChild(layout.foldToggle({
      name: t('host.timeline.panel.timeline'), baseline: titleY, arrowX: 156, collapsed: layout.state.timelinePanelCollapsed,
      onFlip: () => { layout.state.timelinePanelCollapsed = !layout.state.timelinePanelCollapsed; },
    }));
  }
  layer.appendChild(layout.foldToggle({
    name: t('host.timeline.panel.details'), baseline: detailTitleY, arrowX: 136, collapsed: layout.state.detailPanelCollapsed,
    onFlip: () => { layout.state.detailPanelCollapsed = !layout.state.detailPanelCollapsed; },
  }));
  detailHeadingNodes.push(layer.lastElementChild);
  const headingTransforms = detailHeadingNodes.map(node => node.getAttribute('transform') || '');
  const detailGroup = svg.querySelector(".detail-panel-group");
  detailGroup?.setAttribute("transform", `translate(0 ${layout.detailShift()})`);
  detailGroup?.classList.toggle("is-section-collapsed", layout.state.detailPanelCollapsed);
  if (layout.state.timelinePanelCollapsed || absent) return;
  const entity = selection.entity();
  const yearOf = (item) => (item.year_start == null || item.year_start === '' || !Number.isFinite(Number(item.year_start)) ? null : Number(item.year_start));
  // 草稿里删掉的记载、改动前的旧版本仍留在数据中供对照，左栏只列现行记载（与关系的处理一致）
  // 沿革视图下，同一改名谱系（如 三司 ↔ 总计司、御药院 ↔ 内药局）在画布上同属一条连续色带，左栏时间线同步纳入同谱系成员的记载与关系
  const lineageEntityIds = new Set();
  if (entity) {
    lineageEntityIds.add(Number(entity.id));
    if (selection.institutionEvolutionActive()) {
      const renameRels = (data.get().timelineRelations || []).filter(
        (rel) => rel && rel._revision_status !== "deleted" && rel._revision_status !== "before"
          && (rel.evolve_kind === "rename" || String(rel.subtype_code || "") === "22" || rel.relation_subtype === "改名"),
      );
      let grew = true;
      while (grew) {
        grew = false;
        for (const rel of renameRels) {
          const s = Number(rel.subject_entity_id);
          const o = Number(rel.object_entity_id);
          if (lineageEntityIds.has(s) && Number.isSafeInteger(o) && !lineageEntityIds.has(o)) {
            lineageEntityIds.add(o);
            grew = true;
          } else if (lineageEntityIds.has(o) && Number.isSafeInteger(s) && !lineageEntityIds.has(s)) {
            lineageEntityIds.add(s);
            grew = true;
          }
        }
      }
    }
  }
  const ownPoints = entity ? [...lineageEntityIds].flatMap((eid) => (data.get().timepoints[String(eid)] || [])
    .filter((point) => point._revision_status !== "deleted" && point._revision_status !== "before")) : [];
  const chainPositions = timelineChainPositions(ownPoints);
  const ownPointIds = new Set(ownPoints.map((p) => Number(p.id)).filter(Number.isFinite));
  // 纯 V3 解耦关系：凡牵涉本机构（含同改名谱系）且未挂在自身时间点上的关系，直接纳入本机构时间线
  const v3RelEvents = entity
    ? (data.get().timelineRelations || [])
      .filter((rel) => rel
        && rel._revision_status !== "deleted" && rel._revision_status !== "before"
        && (lineageEntityIds.has(Number(rel.subject_entity_id)) || lineageEntityIds.has(Number(rel.object_entity_id)))
        && !ownPointIds.has(Number(rel.subject_id))
        && !ownPointIds.has(Number(rel.object_id)))
      .map((rel) => {
        const tInfo = rel.time || {};
        const yr = tInfo.year_start != null && Number.isFinite(Number(tInfo.year_start)) ? Number(tInfo.year_start) : null;
        const sId = Number(rel.subject_entity_id);
        const oId = Number(rel.object_entity_id);
        const sTitle = data.entities().get(sId)?.title || `#${sId}`;
        const oTitle = data.entities().get(oId)?.title || `#${oId}`;
        const quotaSuffix = rel.staff_quota ? `（${rel.staff_quota}员）` : "";
        const relLabel = rel.subtype_label || rel.evolve_kind || rel.relation_type || "关系";
        const text = String(rel.summary || "").trim() || `${sTitle} → ${oTitle}${quotaSuffix}`;
        return {
          id: `R${rel.id}`,
          relationId: Number(rel.id),
          isV3Relation: true,
          relation: rel,
          year: yr,
          kind: rel.relation_type || "record",
          item: {
            id: `R${rel.id}`,
            relationId: Number(rel.id),
            isV3Relation: true,
            raw_time: tInfo.raw_time || tInfo.time || "",
            time: tInfo.time || tInfo.raw_time || "",
            time_type: tInfo.time_type || "",
            year_start: yr,
            year_end: tInfo.year_end != null && Number.isFinite(Number(tInfo.year_end)) ? Number(tInfo.year_end) : yr,
            sort_order: tInfo.sort_order ?? null,
            event: text,
            event_type: rel.relation_type || "record",
            change_type: relLabel,
            change_review_status: rel.change_review_status || "",
          },
        };
      })
    : [];
  // 纯 V3 职事归属（含同改名谱系机构及其直属编制官职的 #14/#16 职事），纳入时间线以实现全图元 100% 双向定位
  const dutyOwnerIds = new Set(lineageEntityIds);
  if (entity) {
    for (const rel of data.get().timelineRelations || []) {
      if (rel && rel.relation_type === "编制隶属" && lineageEntityIds.has(Number(rel.subject_entity_id))) {
        const offId = Number(rel.object_entity_id);
        if (Number.isSafeInteger(offId)) dutyOwnerIds.add(offId);
      }
    }
  }
  const v3DutyEvents = entity
    ? (data.get().dutyAssignments || [])
      .filter((da) => da && dutyOwnerIds.has(Number(da.entity_id)))
      .map((da) => {
        const tInfo = da.time || {};
        const yr = tInfo.year_start != null && Number.isFinite(Number(tInfo.year_start)) ? Number(tInfo.year_start) : null;
        const ownerId = Number(da.entity_id);
        const ownerEnt = data.entities().get(ownerId);
        const isOfficeDuty = ownerEnt?.type === "官职";
        const ownerPrefix = isOfficeDuty || !lineageEntityIds.has(ownerId) ? `${ownerEnt?.title || `#${ownerId}`} · ` : "";
        const actionTag = da.action === "revoke" ? "罢掌" : da.action === "assign" ? "增掌" : "";
        const label = isOfficeDuty ? "官职职事" : "机构职事";
        const text = String(da.summary || "").trim() || `${ownerPrefix}${actionTag}${da.duty_name || ""}`;
        return {
          id: `DA${da.id}`,
          dutyAssignmentId: Number(da.id),
          isV3Duty: true,
          dutyAssignment: da,
          year: yr,
          kind: label,
          item: {
            id: `DA${da.id}`,
            dutyAssignmentId: Number(da.id),
            isV3Duty: true,
            raw_time: tInfo.raw_time || tInfo.time || "",
            time: tInfo.time || tInfo.raw_time || "",
            time_type: tInfo.time_type || "",
            year_start: yr,
            year_end: tInfo.year_end != null && Number.isFinite(Number(tInfo.year_end)) ? Number(tInfo.year_end) : yr,
            sort_order: tInfo.sort_order ?? null,
            event: text,
            event_type: label,
            change_type: label,
            change_review_status: "",
          },
        };
      })
    : [];
  const events = entity ? [
    ...[...ownPoints, ...(cache.inherited().get(entity.id) || [])]
      .map((item) => ({ id: item.id, year: yearOf(item), kind: item.event_type, item })),
    ...v3RelEvents,
    ...v3DutyEvents,
  ].sort((a, b) => compareTimelineEvents(a, b, chainPositions)) : [];
  const [rangeStart, rangeEnd] = selection.range();
  const yearActive = selection.timeActive() && !(rangeStart === selection.yearMin && rangeEnd === selection.yearMax);
  const filterPlacement = { top: titleY - 13 - listTop, right: quoteCancelShown ? 92 : 2 };
  const activeCaseChanges = selection.institutionEvolutionActive() ? (selection.caseChanges?.() || null) : null;
  const entityJudgments = entity ? ensureEntityJudgments(entity.id) : null;
  renderEntityTimelineContent({
    mount: getMount(),
    bounds: { x: left - 2, y: listTop, width: right - left + 4, height: listBottom - listTop },
    fontFamily: layout.font,
    entity, events, entityMap: data.entities(),
    citations: data.get().citations,
    focused: stripFocusFor(entity),
    eventFocused: selection.institutionEvolutionActive()
      ? (timelineScope === 'case' ? selection.eventFocus() : (selection.eventFocus()?.entityId === entity?.id ? selection.eventFocus() : null))
      : null,
    selectedRange: selection.range(),
    yearActive,
    relationsByTimepoint: cache.relations(),
    eventLabels: EVENT_TYPE_LABELS,
    selectedRelationId: selection.relationId(),
    previousScroll: stripScroll,
    evolutionActive: selection.institutionEvolutionActive(),
    timelineScope,
    caseChanges: activeCaseChanges,
    entityJudgments,
    onScopeChange: (next) => {
      timelineScope = next;
      kindFilterOpen = false;
      rerender();
    },
    onCaseChangeHover: (item, active) => actions.postEventLink(
      'evolution:event-highlight',
      active ? (item.timepointIds || []) : [],
      active && item.year != null ? item.year : null,
      active ? (item.relationIds || []) : [],
    ),
    onCaseChangeSelect: (item) => actions.focusCaseChange?.(item),
    onCaseChangeEditEntity: (entityId, item) => {
      timelineScope = 'entity';
      actions.editCaseChangeEntity?.(entityId, item);
    },
    onMeasure: (contentHeight) => {
      if (layout.state.detailPanelCollapsed || layout.state.leftSectionSizes.detail !== null) return;
      const available = listBottom - listTop;
      layout.state.timelineUnusedHeight = timelineSpareHeight(available, contentHeight);
      detailHeadingNodes.forEach((node, index) =>
        node.setAttribute('transform', `translate(0 ${-layout.state.timelineUnusedHeight}) ${headingTransforms[index]}`));
      detailGroup?.setAttribute('transform', `translate(0 ${layout.detailShift()})`);
      return Math.max(0, available - layout.state.timelineUnusedHeight);
    },
    onScroll: (state) => { stripScroll = state; },
    onLinkedEntity: (id) => actions.selectEntity(id),
    onRelation: (relation, year) => actions.selectRelation(relation, year),
    onEventHover: (event, active) => actions.postEventLink(
      'evolution:event-highlight',
      active && !event.isV3Relation && !event.isV3Duty ? [Number(event.id)] : [],
      active && event.year != null ? Math.round(event.year) : null,
      active && event.relationId != null ? [Number(event.relationId)] : [],
      active && event.dutyAssignmentId != null ? [Number(event.dutyAssignmentId)] : [],
    ),
    onEventFocus: (event, year, options) => actions.focusEvent(entity, event, year, options),
    onEventActivate: (event, year) => actions.activateEvent(entity, event, year),
    onEventQuote: (event) => actions.quoteEvent?.(entity, event),
    editor: timepointEditor(entity),
    // 筛选按钮放在“时间线”标题行右端（与标题同一基线），已有“× 取消选择”时排在它左边
    kindFilter: kindFilter(filterPlacement),
    caseFilter: caseFilter(filterPlacement),
  });
}
return { render: renderEntityTimelineStrip, dispose() {
  stripScroll = null; editState = null; lastSvg = null; kindFilterOpen = false;
  kindHidden.clear(); onlyPending = false; timelineScope = 'entity';
  caseFilterState.hiddenGroups.clear(); caseFilterState.hiddenStates.clear(); caseFilterState.onlyPending = false;
  judgmentCache.clear(); pendingJudgmentFetches.clear();
  globalThis.document?.removeEventListener('pointerdown', closeKindFilter);
  cache.dispose(); getMount()?.replaceChildren();
} };
}
