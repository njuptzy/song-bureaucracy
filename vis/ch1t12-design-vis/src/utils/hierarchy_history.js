// Shared original hierarchy SVG binding. Keep the two views on the same renderer.
import {adaptiveHistoryTicks, historyNameFits} from './history_labels.js';
import {MAJOR_EVENTS, STATIC_MAJOR_EVENT_TITLES, normalizeMajorEvents, layoutMajorEventLabels, majorEventTooltip} from './major_events.js';
import {normalizeTimelineEras, normalizeTimelineEmperorReigns, layoutTimelineEmperorLabels, layoutTimelineEraLabels} from './timeline_data.js';
function normalizeText(element) { return (element.textContent || '').replace(/\s+/g, '').trim(); }
function position(element) { const m=/translate\(([-.\d]+)[ ,]([-.\d]+)/.exec(element.getAttribute('transform')||''); return m ? {x:+m[1],y:+m[2]} : null; }
function bindMajorEvents(svg, {yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, preserveDesignAxis}) {
  const labelBaseY = 928.02;
  const labelRowGap = 13;
  const staticTitleSet = new Set(STATIC_MAJOR_EVENT_TITLES);
  const staticLabels = [...svg.querySelectorAll("text")].filter((text) => {
    const point = position(text);
    return point
      && Math.abs(point.y - 931.02) < 0.2
      && staticTitleSet.has(normalizeText(text));
  });
  const staticPointLines = [...svg.querySelectorAll("line")].filter((line) => (
    Math.abs(Number(line.getAttribute("y1")) - 909.59) < 0.1
    && Math.abs(Number(line.getAttribute("y2")) - 916.43) < 0.1
  ));
  const staticRangeBars = [...svg.querySelectorAll("rect")].filter((rect) => {
    const y = Number(rect.getAttribute("y"));
    const height = Number(rect.getAttribute("height"));
    return Math.abs(height - 2.95) < 0.1
      && (Math.abs(y - 909.83) < 0.1 || Math.abs(y - 913.58) < 0.1);
  });

  const labelTemplate = staticLabels[0]?.cloneNode(true);
  const pointTemplate = staticPointLines.find((line) => (
    (line.getAttribute("class") || "").split(/\s+/).includes("cls-26")
  ))?.cloneNode(true) || staticPointLines[0]?.cloneNode(true);
  const rangeTemplate = staticRangeBars.find((rect) => Math.abs(Number(rect.getAttribute("y")) - 909.83) < 0.1)
    ?.cloneNode(true);
  if (!labelTemplate || !pointTemplate || !rangeTemplate) return;

  staticLabels.forEach((element) => element.style.setProperty("display", "none"));
  staticPointLines.forEach((element) => element.style.setProperty("display", "none"));
  staticRangeBars.forEach((element) => element.style.setProperty("display", "none"));

  const eventLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  eventLayer.classList.add("timeline-major-events");
  eventLayer.setAttribute("data-source", "src/utils/major_events.js");
  eventLayer.setAttribute("aria-label", "依据史料时间绑定的重大事件");

  const events = normalizeMajorEvents(MAJOR_EVENTS, { yearMin: YEAR_MIN, yearMax: YEAR_MAX });
  const labelLayouts = layoutMajorEventLabels(events, yearScale);
  for (const [eventIndex, event] of events.entries()) {
    const titleText = majorEventTooltip(event);
    if (event.kind === "range") {
      const bar = rangeTemplate.cloneNode(true);
      bar.style.removeProperty("display");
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
      const marker = pointTemplate.cloneNode(true);
      marker.style.removeProperty("display");
      const x = yearScale(event.startYear);
      marker.setAttribute("x1", String(x));
      marker.setAttribute("x2", String(x));
      marker.setAttribute("pointer-events", "none");
      const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
      title.textContent = titleText;
      marker.replaceChildren(title);
      eventLayer.appendChild(marker);
    }

    const label = labelTemplate.cloneNode(true);
    label.style.removeProperty("display");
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

export function bindHierarchyHistory(svg, {meta, yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END = YEAR_MAX + 1, yearLabels, preserveDesignAxis = false}) {
  const tickPlan=adaptiveHistoryTicks([YEAR_MIN,YEAR_MAX],yearScale(YEAR_MAX)-yearScale(YEAR_MIN));
  // 刻度密度跟随可用轴宽；preserveDesignAxis 只保留帝号、年号与事件样式。
  const tickLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  tickLayer.classList.add("timeline-year-ticks");
  const tickTemplate=svg.querySelector('line[y1="1018"]')?.cloneNode(true);
  for(const line of svg.querySelectorAll('line')){
    if(+line.getAttribute('y2')===1023.75 && +line.getAttribute('x1')===+line.getAttribute('x2'))line.remove();
  }
  if(tickTemplate)for(const year of tickPlan.ticks){
    const line=tickTemplate.cloneNode(true),x=yearScale(year);
    line.setAttribute('x1',x);line.setAttribute('x2',x);
    line.setAttribute('y1',tickPlan.labels.includes(year)?'1015.56':'1018');
    line.setAttribute('data-year-tick',year);tickLayer.appendChild(line);
  }
  svg.appendChild(tickLayer);
  const originalTriangle = [...svg.querySelectorAll("path")].find(
    (path) => (path.getAttribute("d") || "").startsWith("M837.34,1027.81")
  );
  const originalYear = [...svg.querySelectorAll("text")].find(
    (text) => normalizeText(text) === "1109年" && Math.abs((position(text)?.y ?? 0) - 1035.22) < 1
  );
  const originalGuideLine = [...svg.querySelectorAll("line")].find(
    (line) => Math.abs(Number(line.getAttribute("x1")) - 838.19) < 0.1
      && Math.abs(Number(line.getAttribute("y1")) - 913.08) < 0.1
      && Math.abs(Number(line.getAttribute("y2")) - 1021.73) < 0.1
  );
  if (!originalTriangle || !originalYear) return;
  const timelineTextAtY = (y, predicate = () => true) => [...svg.querySelectorAll("text")].find((text) => {
    const point = position(text);
    return point && Math.abs(point.y - y) < 1 && predicate(normalizeText(text));
  });
  const yearTickClass = timelineTextAtY(1008.07, (value) => /^\d+年$/.test(value))
    ?.getAttribute("class") || originalYear.getAttribute("class") || "cls-39";
  const emperorClass = timelineTextAtY(964.71)?.getAttribute("class") || "cls-58";
  const eraClass = timelineTextAtY(982.24)?.getAttribute("class") || "cls-44";
  const emperorSeparatorClass = [...svg.querySelectorAll("line")]
    .find((line) => Math.abs(Number(line.getAttribute("y1")) - 951.49) < 0.1
      && Math.abs(Number(line.getAttribute("y2")) - 969.8) < 0.1)
    ?.getAttribute("class") || "cls-26";
  const eraSeparatorClass = [...svg.querySelectorAll("line")]
    .find((line) => Math.abs(Number(line.getAttribute("y1")) - 973.55) < 0.1
      && Math.abs(Number(line.getAttribute("y2")) - 984.96) < 0.1)
    ?.getAttribute("class") || "cls-36";
  originalTriangle.style.display = "none";
  originalYear.style.display = "none";
  const eraRecords = normalizeTimelineEras(meta?.eras);
  const emperorRecords = normalizeTimelineEmperorReigns(meta?.emperorReigns);
  if (eraRecords.length) {
    // 原 SVG 中的年份、年号是设计示意，不是运行数据。只有在服务端提供
    // 完整年号表时才隐藏它们，避免旧 API 暂时缺字段时出现空时间轴。
    [...svg.querySelectorAll("text")].forEach((text) => {
      const point = position(text);
      const value = normalizeText(text);
      const isStaticYear = Math.abs((point?.y ?? 0) - 1008.07) < 3
        && /^\d+年$/.test(value);
      const isStaticEra = Math.abs((point?.y ?? 0) - 982.24) < 3;
      if (isStaticYear || isStaticEra) text.style.display = "none";
    });
    // cls-36 是原稿示意年号的分隔竖线；它们与真实年号起点不一致，
    // 必须和示意文字一起移除，后面再按 ERA_YEARS 重新绘制。
    [...svg.querySelectorAll("line")].forEach((line) => {
      const y1 = Number(line.getAttribute("y1"));
      const y2 = Number(line.getAttribute("y2"));
      if (Math.abs(y1 - 973.55) < 0.1
        && Math.abs(y2 - 984.96) < 0.1) {
        line.style.display = "none";
      }
    });
  }
  if (emperorRecords.length) {
    // 设计稿中的帝王名称及分隔线仅为示意，按完整在位数据重新绘制。
    [...svg.querySelectorAll("text")].forEach((text) => {
      const point = position(text);
      if (Math.abs((point?.y ?? 0) - 964.71) < 1) {
        text.style.display = "none";
      }
    });
    [...svg.querySelectorAll("line")].forEach((line) => {
      const y1 = Number(line.getAttribute("y1"));
      const y2 = Number(line.getAttribute("y2"));
      if (Math.abs(y1 - 951.49) < 0.1
        && Math.abs(y2 - 969.8) < 0.1) {
        line.style.display = "none";
      }
    });
  }
  // 设计稿的 1109 年标记由三段竖线和上下端帽组成，需与静态三角一起隐藏。
  originalGuideLine?.parentElement?.parentElement?.style.setProperty("display", "none");

  bindMajorEvents(svg, {yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, preserveDesignAxis});

  if (eraRecords.length || emperorRecords.length) {
    const timelineDataLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    timelineDataLayer.classList.add("timeline-data-labels");
    const timelineSources = [];
    if (emperorRecords.length) timelineSources.push("normalize_times.SONG_EMPEROR_REIGNS");
    if (eraRecords.length) timelineSources.push("normalize_times.ERA_YEARS");
    timelineDataLayer.setAttribute("data-source", timelineSources.join(","));
    timelineDataLayer.setAttribute("aria-label", "依据完整帝王在位与年号数据绘制的时间轴");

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
        title.textContent = `${reign.name}${personalName}：${reign.start}—${reign.end}年`;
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
        label.textContent = `${year}年`;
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
        title.textContent = `${era.name}：${era.start}—${era.end}年`;
        label.appendChild(title);
        timelineDataLayer.appendChild(label);
      }
    }

    // 让范围选择控件位于数据标签之上，但不改变数据标签的位置。
    svg.appendChild(timelineDataLayer);
  }

  return {originalTriangle, originalYear, eraRecords, emperorRecords};
}
