/**
 * 底部全局宋代纪年时间轴（960–1279）D3 刷选器、帝号色带、主次年份刻度与拖拽年份手柄交互模块。
 */
import * as d3 from 'd3';
import { bindHierarchyHistory } from '../utils/hierarchy_history.js';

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
