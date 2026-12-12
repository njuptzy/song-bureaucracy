/**
 * 主画布底部时间轴朝代分界、帝王在位色带、年号刻度与宋代重大政治官制事件图层绑定工具。
 */
// Data-driven timeline renderer. Artwork glyphs carry style, never historical facts.
import { createHistoryGlyph } from '../design/tokens.js';
import { t } from '../text/dict.js';
import {adaptiveHistoryTicks, historyNameFits} from "../layout/timeline_layout.js";
import { MAJOR_EVENTS, STATIC_MAJOR_EVENT_TITLES, normalizeMajorEvents, layoutMajorEventLabels, majorEventTooltip, normalizeTimelineEras, normalizeTimelineEmperorReigns, layoutTimelineEmperorLabels, layoutTimelineEraLabels } from "../domain/timeline.js";

/**
 * 清理独立时间轴 SVG 原稿中的静态示意刻度、年份、年号、帝号与事件节点。
 * @param {SVGSVGElement} svg 目标 SVG 元素
 * @param {{ hasEras: boolean, hasEmperors: boolean }} options 是否有完整年号与帝王数据
 */
function hideLegacyArtboardAxis(svg, { hasEras, hasEmperors }) {
  if (svg.getAttribute?.('data-canvas-shell') === '1') return;
  const norm = (el) => (el.textContent || '').replace(/\s+/g, '').trim();
  const pos = (el) => {
    const m = /translate\(([-.\d]+)[ ,]([-.\d]+)/.exec(el.getAttribute?.('transform') || '');
    return m ? { x: +m[1], y: +m[2] } : null;
  };
  const staticTitles = new Set(STATIC_MAJOR_EVENT_TITLES);
  for (const line of svg.querySelectorAll('line')) {
    const y1 = +line.getAttribute('y1');
    const y2 = +line.getAttribute('y2');
    if (y2 === 1023.75 && +line.getAttribute('x1') === +line.getAttribute('x2') && !line.getAttribute('data-year-tick')) {
      line.style.display = 'none';
    } else if (Math.abs(y1 - 909.59) < 0.1 && Math.abs(y2 - 916.43) < 0.1) {
      line.style?.setProperty?.('display', 'none');
    } else if (hasEras && Math.abs(y1 - 973.55) < 0.1 && Math.abs(y2 - 984.96) < 0.1) {
      line.style.display = 'none';
    } else if (hasEmperors && Math.abs(y1 - 951.49) < 0.1 && Math.abs(y2 - 969.8) < 0.1) {
      line.style.display = 'none';
    } else if (Math.abs(+line.getAttribute('x1') - 838.19) < 0.1 && Math.abs(y1 - 913.08) < 0.1 && Math.abs(y2 - 1021.73) < 0.1) {
      line.parentElement?.parentElement?.style?.setProperty?.('display', 'none');
    }
  }
  for (const rect of svg.querySelectorAll('rect')) {
    const y = +rect.getAttribute('y');
    const h = +rect.getAttribute('height');
    if (Math.abs(h - 2.95) < 0.1 && (Math.abs(y - 909.83) < 0.1 || Math.abs(y - 913.58) < 0.1)) {
      rect.style?.setProperty?.('display', 'none');
    }
  }
  for (const path of svg.querySelectorAll('path')) {
    if ((path.getAttribute('d') || '').startsWith('M837.34,1027.81')) path.style.display = 'none';
  }
  for (const text of svg.querySelectorAll('text')) {
    const pt = pos(text);
    const val = norm(text);
    if (!pt) continue;
    if (Math.abs(pt.y - 931.02) < 0.2 && staticTitles.has(val)) text.style?.setProperty?.('display', 'none');
    else if (val === '1109年' && Math.abs(pt.y - 1035.22) < 1) text.style.display = 'none';
    else if (hasEras && ((Math.abs(pt.y - 1008.07) < 3 && /^\d+年$/.test(val)) || Math.abs(pt.y - 982.24) < 3)) text.style.display = 'none';
    else if (hasEmperors && Math.abs(pt.y - 964.71) < 1) text.style.display = 'none';
  }
}
/**
 * 在时间轴上方排布并绘制宋代重大历史官制事件标记与防重叠多行标签。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} options 年份比例尺、起止年份边界与轴保留选项
 */
function bindMajorEvents(svg, {yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, preserveDesignAxis}) {
  const labelBaseY = 928.02;
  const labelRowGap = 13;
  const eventLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  eventLayer.classList.add("timeline-major-events");
  eventLayer.setAttribute("data-source", "src/utils/major_events.js");
  eventLayer.setAttribute("aria-label", t('app.history.events'));

  const events = normalizeMajorEvents(MAJOR_EVENTS, { yearMin: YEAR_MIN, yearMax: YEAR_MAX });
  const labelLayouts = layoutMajorEventLabels(events, yearScale);
  for (const [eventIndex, event] of events.entries()) {
    const titleText = majorEventTooltip(event);
    if (event.kind === "range") {
      const bar = createHistoryGlyph(svg, 'event-range');
      const startX = yearScale(event.startYear);
      const endX = yearScale(Math.min(TIMELINE_SCALE_END, event.endYear + 1));
      bar.setAttribute("x", String(startX));
      bar.setAttribute("width", String(Math.max(0, endX - startX)));
      bar.setAttribute("pointer-events", "none");
      const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
      title.textContent = titleText;
      bar.replaceChildren(title);
      eventLayer.appendChild(bar);
    } else {
      const marker = createHistoryGlyph(svg, 'event-point');
      const x = yearScale(event.startYear);
      marker.setAttribute("x1", String(x));
      marker.setAttribute("x2", String(x));
      marker.setAttribute("pointer-events", "none");
      const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
      title.textContent = titleText;
      marker.replaceChildren(title);
      eventLayer.appendChild(marker);
    }

    const label = createHistoryGlyph(svg, 'event-label');
    const labelLayout = labelLayouts[eventIndex];
    // The event band has room for two text rows; never spill into emperor labels.
    if (!preserveDesignAxis && labelLayout.row > 1) continue;
    label.setAttribute(
      "transform",
      `translate(${labelLayout.x} ${labelBaseY + labelLayout.row * labelRowGap})`,
    );
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("pointer-events", "none");
    const tspan = label.querySelector("tspan");
    if (tspan) {
      tspan.setAttribute("x", "0");
      tspan.setAttribute("y", "0");
      tspan.textContent = event.title;
    } else {
      label.textContent = event.title;
    }
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = titleText;
    label.appendChild(title);
    eventLayer.appendChild(label);
  }

  svg.appendChild(eventLayer);
}

/**
 * 根据当前时间轴比例尺与可用宽度重绘自适应年份刻度、帝王在位条带及重大事件层。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} options 时间元数据、比例尺、年份范围与自定义标签选项
 */
export function bindHierarchyHistory(svg, {meta, yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END = YEAR_MAX + 1, yearLabels, preserveDesignAxis = false}) {
  const tickPlan=adaptiveHistoryTicks([YEAR_MIN,YEAR_MAX],yearScale(YEAR_MAX)-yearScale(YEAR_MIN));
  // 刻度密度跟随可用轴宽；preserveDesignAxis 只保留帝号、年号与事件样式。
  const tickLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  tickLayer.classList.add("timeline-year-ticks");
  for(const year of tickPlan.ticks){
    const line=createHistoryGlyph(svg, 'tick'),x=yearScale(year);
    line.setAttribute('x1',x);line.setAttribute('x2',x);
    line.setAttribute('y1',tickPlan.labels.includes(year)?'1015.56':'1018');
    line.setAttribute('data-year-tick',year);tickLayer.appendChild(line);
  }
  svg.appendChild(tickLayer);
  const originalTriangle = createHistoryGlyph(svg, 'triangle');
  const originalYear = createHistoryGlyph(svg, 'year');
  const yearTickClass = createHistoryGlyph(svg, 'year-label').getAttribute('class');
  const emperorClass = createHistoryGlyph(svg, 'emperor-label').getAttribute('class');
  const eraClass = createHistoryGlyph(svg, 'era-label').getAttribute('class');
  const emperorSeparatorClass = createHistoryGlyph(svg, 'emperor-separator').getAttribute('class');
  const eraSeparatorClass = createHistoryGlyph(svg, 'era-separator').getAttribute('class');
  const eraRecords = normalizeTimelineEras(meta?.eras);
  const emperorRecords = normalizeTimelineEmperorReigns(meta?.emperorReigns);
  hideLegacyArtboardAxis(svg, { hasEras: eraRecords.length > 0, hasEmperors: emperorRecords.length > 0 });

  bindMajorEvents(svg, {yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, preserveDesignAxis});

  if (eraRecords.length || emperorRecords.length) {
    const timelineDataLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    timelineDataLayer.classList.add("timeline-data-labels");
    const timelineSources = [];
    if (emperorRecords.length) timelineSources.push("normalize_times.SONG_EMPEROR_REIGNS");
    if (eraRecords.length) timelineSources.push("normalize_times.ERA_YEARS");
    timelineDataLayer.setAttribute("data-source", timelineSources.join(","));
    timelineDataLayer.setAttribute("aria-label", t('app.history.axis'));

    if (emperorRecords.length) {
      const emperorLabels = layoutTimelineEmperorLabels(
        emperorRecords,
        (year) => yearScale(Math.min(YEAR_MAX + 1, year)),
        { fontSize: 14.26, padding: 0 },
      );
      const boundaryXs = emperorLabels.map((reign) => reign.startX);
      const finalBoundaryX = emperorLabels.at(-1)?.endX;
      if (Number.isFinite(finalBoundaryX)) boundaryXs.push(finalBoundaryX);

      for (const x of [...new Set(boundaryXs)]) {
        const separator = document.createElementNS("http://www.w3.org/2000/svg", "line");
        separator.setAttribute("class", emperorSeparatorClass);
        separator.setAttribute("x1", String(x));
        separator.setAttribute("x2", String(x));
        separator.setAttribute("y1", "951.49");
        separator.setAttribute("y2", "969.8");
        separator.setAttribute("pointer-events", "none");
        timelineDataLayer.appendChild(separator);
      }

      for (const reign of emperorLabels) {
        if (!reign.labelVisible || (!preserveDesignAxis && !historyNameFits(reign.name, reign.slotWidth, 14.26, 6))) continue;
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("class", emperorClass);
        label.setAttribute("x", String(reign.labelX));
        label.setAttribute("y", "964.71");
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("pointer-events", "none");
        label.textContent = preserveDesignAxis ? reign.labelText : reign.name;
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        const personalName = reign.personalName ? `（${reign.personalName}）` : "";
        title.textContent = t('app.history.span', { name: `${reign.name}${personalName}`, start: reign.start, end: reign.end });
        label.appendChild(title);
        timelineDataLayer.appendChild(label);
      }
    }

    if (eraRecords.length) {
      // 比例尺分段变形（三司图聚焦鱼眼）时，压窄段的年份标签会挤在一起：从左往右放，离上一个不足 MIN_GAP 的不写，末年始终保留
      const MIN_GAP = 40;
      const shown = [];
      for (const year of yearLabels ?? tickPlan.labels) {
        if (shown.length && yearScale(year) - yearScale(shown.at(-1)) < MIN_GAP) continue;
        shown.push(year);
      }
      const lastYear = (yearLabels ?? tickPlan.labels).at(-1);
      if (lastYear != null && shown.at(-1) !== lastYear) {
        if (shown.length > 1 && yearScale(lastYear) - yearScale(shown.at(-1)) < MIN_GAP) shown.pop();
        shown.push(lastYear);
      }
      for (const year of shown) {
        const x = yearScale(year);
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("class", yearTickClass);
        label.setAttribute("x", String(x));
        label.setAttribute("y", "1008.07");
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("pointer-events", "none");
        label.textContent = t('app.history.year', { year });
        timelineDataLayer.appendChild(label);
      }

      // 年号区间和起始竖线全部保留；按当前映射后的格宽显示完整名称。
      // 鱼眼拉宽的短年号及时补出，压窄后放不下的隐藏，文字不跨相邻年号。
      const labelY = 982.24;
      const labelFontSize = 10;
      const eraLabels = layoutTimelineEraLabels(
        eraRecords,
        (year) => yearScale(Math.min(YEAR_MAX + 1, year)),
        { fontSize: labelFontSize, padding: 2 },
      );

      for (const era of eraLabels) {
        const { startX } = era;
        // 竖线是年号区间的分隔符，x 必须绑定真实起始年，不能跟随避让后的文字。
        const separator = document.createElementNS("http://www.w3.org/2000/svg", "line");
        separator.setAttribute("class", eraSeparatorClass);
        separator.setAttribute("x1", String(startX));
        separator.setAttribute("x2", String(startX));
        separator.setAttribute("y1", "973.55");
        separator.setAttribute("y2", "984.96");
        separator.setAttribute("pointer-events", "none");
        timelineDataLayer.appendChild(separator);

        if (!era.labelVisible || !historyNameFits(era.name, era.labelSlotWidth, labelFontSize, 0)) continue;

        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("class", eraClass);
        label.setAttribute("x", String(era.labelX));
        label.setAttribute("y", String(labelY));
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("pointer-events", "none");
        label.textContent = preserveDesignAxis ? era.labelText : era.name;
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = t('app.history.span', { name: era.name, start: era.start, end: era.end });
        label.appendChild(title);
        timelineDataLayer.appendChild(label);
      }
    }

    // 让范围选择控件位于数据标签之上，但不改变数据标签的位置。
    svg.appendChild(timelineDataLayer);
  }

  return {originalTriangle, originalYear, eraRecords, emperorRecords};
}
