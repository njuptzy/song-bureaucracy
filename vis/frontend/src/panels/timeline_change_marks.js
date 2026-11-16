/**
 * 底部时间轴观察机构历年变化刻度点与交互热区图层绘制模块。
 */
import * as d3 from 'd3';
import { svgElement } from '../design/svg.js';
import { primaryChangeKind } from '../domain/node_change_marks.js';
import { nodeChangeGlyph, NODE_CHANGE_AXIS_Y } from './node_change_renderer.js';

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
