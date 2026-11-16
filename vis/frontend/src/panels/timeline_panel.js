import * as d3 from "d3";
import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { svgElement } from "../design/tokens.js";
import { primaryChangeKind } from "../domain/change_analysis.js";
import { nodeChangeGlyph, NODE_CHANGE_AXIS_Y, drawIntraYearStages, drawNodeChangeCard, drawNodeChangeCaption } from "./change_controls.js";
import { drawSelectedYearHeader } from "./top_controls.js";
import { formatTimelineSelectionHeader, createEntityTimelineCache, compareTimelineEvents, timelineChainPositions, CONTRACT_EVENT_LABELS } from "../domain/timeline.js";
import { hierarchyMonthLabel } from "../domain/hierarchy_queries.js";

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
    title.textContent = index === 0 ? "所选时段起始年份" : "所选时段结束年份";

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
      handle.label.replaceChildren(document.createTextNode(`${year}年`));
      handle.title.textContent = `${handle.index === 0 ? "所选时段起始" : "所选时段结束"}：${year}年`;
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

  const layer = svgElement("g", { class: "timeline-node-changes", "aria-label": `${subject.title}的结构变化点` });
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
      "aria-label": `${change.year}年：${lines(change, subject).map((line) => line.text).join("；")}`,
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
 * 画布时间轴关联图层门面模块：统一封装年份主标题、年内阶段条、时间轴刷选器与历年变化标记的更新入口。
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
export function createTimelineLayers({getData,getIndex,selection,observation,calendar,geometry,actions}) {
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
        range: [change.year, change.year], rangeLabel: `${change.year}年`,
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns });
      // Group evidence comes from an actual changed member; the group has no independent source.
      const source = subject.isGroup
        ? [...(change.childrenAdded || []), ...(change.childrenRemoved || [])]
          .map(id => ({ id, text: nodeChangeEvidence(id, change.year) })).find(item => item.text)
        : { id: subject.entityId, text: nodeChangeEvidence(subject.entityId, change.year) };
      model = { kind: primaryChangeKind(change), markerX: yearScale(change.year),
        heading: `${subject.title} · ${header}`, lines: nodeChangeLines(change, subject),
        evidence: source?.text ? `${subject.isGroup ? `依据（${titleOf(source.id)}）：` : '依据：'}${source.text}` : '' };
    }
    drawNodeChangeCard(layer, model, { pinned, minX: geometry.state.min,
      onDismiss: () => { pinnedNodeChange.value = null; renderNodeChangeMarks(layer.ownerSVGElement); } });
  }

  function renderNodeChangeCaption(layer, subject, changes) {
    const progress = observation.progress();
    drawNodeChangeCaption(layer, {
      pending: !changes,
      progressText: progress == null ? '' : `正在推算${subject.title}的变化点… ${Math.round(progress * 100)}%`,
      text: changes?.length
        ? `${subject.title}${subject.isGroup ? '（分组）' : ''} · ${changes.length} 处${subject.isGroup ? '成员' : '结构'}变化`
        : `${subject.title} · 各年无结构变化`,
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

  function renderSelectedYearHeader(svg) {
    drawSelectedYearHeader(svg, {
      yearLabel: formatTimelineSelectionHeader({ selectionActive: timelineSelectionActive.value,
        range: selectedRange.value, rangeLabel: selectedRangeLabel(),
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns }),
      stageLabel: stageContaining(currentIntraYearStages(), activeIntraYearMoment() ?? Infinity)?.label || '',
      layout: headerLayout(),
    });
  }
  return {renderNodeChangeCard,renderNodeChangeCaption,renderNodeChangeMarks,renderIntraYearStages,
    bindTimelineRange,renderSelectedYearHeader};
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
  onMeasure, onScroll, onEventActivate, onEventFocus, onEventHover, onRelation, onLinkedEntity,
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
  if (!entity) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;padding-top:6px;', '点选一个机构，这里列出它的逐条记载'));
    measure();
    return { viewport, scroll };
  }
  if (!events.length) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;', '没有记载'));
    measure();
    return { viewport, scroll };
  }

  const [rangeStart, rangeEnd] = selectedRange;
  const LINE_X = 6, ROW_INDENT = 20, DOT = 9, DOT_CENTER_Y = 11;
  const list = html('div', `position:relative;padding-left:${ROW_INDENT}px;`);
  scroll.appendChild(list);
  let focusRow = null;
  let scrollState = null;
  const remember = (focusKey) => {
    scrollState = { entityId: entity.id, top: scroll.scrollTop, focusKey };
    onScroll?.(scrollState);
  };
  events.forEach((event, index) => {
    const isFocused = Boolean(focused && focused.ids.includes(event.id)) || Boolean(eventFocused?.ids.includes(Number(event.id)));
    const inYear = yearActive && event.year != null && Math.round(event.year) >= rangeStart && Math.round(event.year) <= rangeEnd;
    const dated = event.year != null;
    const rowYear = dated ? Math.round(event.year) : null;
    const first = index === 0, last = index === events.length - 1;
    const row = html('div', `position:relative;padding:3px 6px 6px;border-radius:0;${dated ? 'cursor:pointer;' : ''}`
      + (isFocused ? 'background:#91806914;box-shadow:inset 1px 0 #91806980;' : inYear ? 'background:#9180690a;' : ''));
    // 首条与末条分别截断竖线，保持逐条记载的原有编码。
    if (!(first && last)) {
      row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;width:1.5px;background:#918069;opacity:.55;`
        + (first ? `top:${DOT_CENTER_Y}px;bottom:0;` : last ? `top:0;height:${DOT_CENTER_Y}px;` : 'top:0;bottom:0;')));
    }
    row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - DOT / 2}px;top:${DOT_CENTER_Y - DOT / 2}px;`
      + `width:${DOT}px;height:${DOT}px;border-radius:50%;box-sizing:border-box;`
      + (isFocused || inYear ? 'background:#563905;' : 'background:#918069;')));
    const raw = String(event.item.raw_time || '').trim();
    const yearText = dated ? `${rowYear}年` : '未详年份';
    const date = html('div', 'font-size:13px;line-height:16px;color:#918069;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;');
    date.appendChild(html('span', 'font-weight:700;', yearText));
    if (raw && raw !== yearText) date.appendChild(html('span', 'margin-left:8px;', raw));
    row.appendChild(date);
    const body = html('div', 'margin-top:3px;font-size:12.5px;line-height:1.6;color:#563905;');
    body.appendChild(html('span', 'display:inline-block;background:#563905;color:#fff;font-size:11px;line-height:17px;padding:0 4px;border-radius:2px;margin-right:6px;vertical-align:1px;', eventLabels[event.kind] || '记载'));
    body.appendChild(document.createTextNode(String(event.item.event || '未载事件').trim()));
    row.appendChild(body);
    const inherited = event.item.inheritedFrom ? entityMap.get(event.item.inheritedFrom.collectiveId) : null;
    if (inherited) {
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', '随统称'));
      const name = html('span', 'color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;', inherited.title);
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        onLinkedEntity?.(inherited.id);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    for (const relation of relationsByTimepoint.get(event.id) || []) {
      const other = entityMap.get(relation.otherId);
      if (!other) continue;
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', relation.label));
      const selectedRelation = selectedRelationId === relation.relation?.id;
      if (selectedRelation) sub.style.background = '#e6dcd4b3';
      const name = html('span', `color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;${selectedRelation ? 'font-weight:600;' : ''}`, `${relation.outgoing ? '→ ' : '← '}${other.title}`);
      name.title = '查看这条关系：层级展开到两端，详情显示依据';
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        onRelation?.(relation.relation, rowYear);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    row.dataset.timepointId = String(event.id);
    if (evolutionActive) {
      row.addEventListener('mouseenter', () => onEventHover?.(event, true));
      row.addEventListener('mouseleave', () => onEventHover?.(event, false));
      // 保留捕获阶段：先联动沿革事件，再由有纪年的行执行主动跳年。
      row.addEventListener('click', () => {
        remember(`${event.id}`);
        onEventFocus?.(event, rowYear);
      }, { capture: true });
    }
    if (dated) {
      row.addEventListener('mouseenter', () => { if (!isFocused) row.style.background = '#91806918'; });
      row.addEventListener('mouseleave', () => { if (!isFocused) row.style.background = inYear ? '#9180690a' : ''; });
      row.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        onEventActivate?.(event, rowYear);
      });
    }
    if (!focusRow && (isFocused || inYear)) focusRow = row;
    list.appendChild(row);
  });
  measure();
  const focusKey = eventFocused ? `event:${eventFocused.ids.join(',')}` : focused ? focused.ids.join(',') : yearActive ? `${rangeStart}-${rangeEnd}` : '';
  const keep = previousScroll?.entityId === entity.id ? previousScroll : null;
  scroll.scrollTop = keep?.top ?? 0;
  if (focusRow && keep?.focusKey !== focusKey) {
    // 两个 offset 均在 HTML 列表自己的坐标系内，不依赖画布的屏幕缩放。
    const target = list.offsetTop + focusRow.offsetTop - 8;
    const visible = target >= scroll.scrollTop && target + focusRow.offsetHeight <= scroll.scrollTop + scroll.clientHeight;
    if (!visible) scroll.scrollTop = target;
  }
  remember(focusKey);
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
export function createEntityTimelinePanel({ getMount, data, selection, layout, actions, svgElement }) {
  const cache = createEntityTimelineCache(data.get);
  let stripScroll = null;
function stripFocusFor(entity) {
  if (!entity || selection.focus()?.entityId !== entity.id) return null;
  const [start, end] = selection.range();
  return selection.timeActive() && start === selection.focus().year && end === selection.focus().year ? selection.focus() : null;
}

function renderEntityTimelineStrip(svg) {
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
  if (!absent) sectionHeading("时间线", titleY);
  sectionHeading("详情", detailTitleY);
  const detailHeadingNodes = [...layer.children].slice(-2);
  svg.appendChild(layer);
  if (!absent) {
    layer.appendChild(layout.foldToggle({
      name: "时间线", baseline: titleY, arrowX: 156, collapsed: layout.state.timelinePanelCollapsed,
      onFlip: () => { layout.state.timelinePanelCollapsed = !layout.state.timelinePanelCollapsed; },
    }));
  }
  layer.appendChild(layout.foldToggle({
    name: "详情", baseline: detailTitleY, arrowX: 136, collapsed: layout.state.detailPanelCollapsed,
    onFlip: () => { layout.state.detailPanelCollapsed = !layout.state.detailPanelCollapsed; },
  }));
  detailHeadingNodes.push(layer.lastElementChild);
  const detailGroup = svg.querySelector(".detail-panel-group");
  detailGroup?.setAttribute("transform", `translate(0 ${layout.detailShift()})`);
  detailGroup?.classList.toggle("is-section-collapsed", layout.state.detailPanelCollapsed);
  if (layout.state.timelinePanelCollapsed || absent) return;
  const entity = selection.entity();
  const yearOf = (item) => (item.year_start == null || item.year_start === '' || !Number.isFinite(Number(item.year_start)) ? null : Number(item.year_start));
  const ownPoints = entity ? data.get().timepoints[String(entity.id)] || [] : [];
  const chainPositions = timelineChainPositions(ownPoints);
  const events = entity ? [...ownPoints, ...(cache.inherited().get(entity.id) || [])]
    .map((item) => ({ id: item.id, year: yearOf(item), kind: item.event_type, item }))
    .sort((a, b) => compareTimelineEvents(a, b, chainPositions)) : [];
  const [rangeStart, rangeEnd] = selection.range();
  const yearActive = selection.timeActive() && !(rangeStart === selection.yearMin && rangeEnd === selection.yearMax);
  renderEntityTimelineContent({
    mount: getMount(),
    bounds: { x: left - 2, y: listTop, width: right - left + 4, height: listBottom - listTop },
    fontFamily: layout.font,
    entity, events, entityMap: data.entities(),
    focused: stripFocusFor(entity),
    eventFocused: selection.institutionEvolutionActive() && selection.eventFocus()?.entityId === entity?.id ? selection.eventFocus() : null,
    selectedRange: selection.range(),
    yearActive,
    relationsByTimepoint: cache.relations(),
    eventLabels: CONTRACT_EVENT_LABELS,
    selectedRelationId: selection.relationId(),
    previousScroll: stripScroll,
    evolutionActive: selection.institutionEvolutionActive(),
    onMeasure: (contentHeight) => {
      if (layout.state.detailPanelCollapsed || layout.state.leftSectionSizes.detail !== null) return;
      const available = listBottom - listTop;
      layout.state.timelineUnusedHeight = timelineSpareHeight(available, contentHeight);
      for (const node of detailHeadingNodes) {
        const original = node.getAttribute('transform') || '';
        node.setAttribute('transform', `translate(0 ${-layout.state.timelineUnusedHeight}) ${original}`);
      }
      detailGroup?.setAttribute('transform', `translate(0 ${layout.detailShift()})`);
      return Math.max(0, available - layout.state.timelineUnusedHeight);
    },
    onScroll: (state) => { stripScroll = state; },
    onLinkedEntity: (id) => actions.selectEntity(id),
    onRelation: (relation, year) => actions.selectRelation(relation, year),
    onEventHover: (event, active) => actions.postEventLink('evolution:event-highlight', active ? [Number(event.id)] : [], active && event.year != null ? Math.round(event.year) : null),
    onEventFocus: (event, year) => actions.focusEvent(entity, event, year),
    onEventActivate: (event, year) => actions.activateEvent(entity, event, year),
  });
}
return { render: renderEntityTimelineStrip, dispose() { stripScroll = null; cache.dispose(); getMount()?.replaceChildren(); } };
}
