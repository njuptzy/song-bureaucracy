/**
 * 左栏中部实体历年大事时间线面板高度预算与滚动视口协调模块。
 */
import { createEntityTimelineCache } from '../domain/entity_timeline_cache.js';
import { renderEntityTimelineContent } from './entity_timeline.js';
import { compareTimelineEvents, timelineChainPositions } from '../domain/timeline_order.js';
import { CONTRACT_EVENT_LABELS } from '../domain/event_timeline.js';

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
