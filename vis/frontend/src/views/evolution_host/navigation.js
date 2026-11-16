import { computed } from "vue";
import { sanitizeEvolutionViewState } from "../../state/canvas_state.js";
import { searchNavigationYear } from "../../domain/entity_detail.js";
import { svgElement } from "../../design/tokens.js";

/** Pure evidence selection for iframe events; preserves existing source-date matching.
 * Callers validate the selected entity against their current index before applying. */
export function entityTimepointIds(dataset, entityId) {
  return new Set((dataset.timepoints?.[String(entityId)] || []).map((point) => Number(point.id)));
}
// 时间点属于哪个实体（草稿里新建的时间点编号是“tmp:…”字符串，按字符串比对）
/**
 * 在核心数据集 `timepoints` 映射中反查指定时间点所属的实体 ID 字符串。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {string|undefined} 归属实体 ID 字符串
 */
export function timepointOwner(dataset, timepointId) {
  return Object.entries(dataset.timepoints || {})
    .find(([, list]) => list.some((item) => String(item.id) === String(timepointId)))?.[0];
}
/**
 * 筛选指定关系列表中归属于目标实体一侧的全部时间点 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @param {Array<number|string>} [relationIds=[]] 关系 ID 数组
 * @returns {Array<number|string>} 匹配的本实体时间点 ID 列表
 */
export function timepointsOfRelations(dataset, entityId, relationIds = []) {
  const own = entityTimepointIds(dataset, entityId);
  const wanted = new Set(relationIds.map(Number));
  return (dataset.timelineRelations || []).filter((row) => wanted.has(Number(row.id)))
    .flatMap((row) => [row.subject_id ?? row.source_timepoint_id, row.object_id ?? row.target_timepoint_id])
    .map(Number).filter((id) => own.has(id));
}
/**
 * 查询以指定时间点为主体端或客体端的全部关系记录 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {number[]} 关联的关系 ID 列表
 */
export function relationIdsAtTimepoint(dataset, timepointId) {
  return (dataset.timelineRelations || []).filter((row) => Number(row.subject_id ?? row.source_timepoint_id) === Number(timepointId)
    || Number(row.object_id ?? row.target_timepoint_id) === Number(timepointId)).map((row) => Number(row.id));
}
// 详情要列各方原文：职官一方与关系另一端的引文按实体补载（补载后详情自动重画）
/**
 * 收集沿革事件焦点本身及其关联关系两端涉及的全部去重实体 ID。
 * @param {object} dataset 官制核心数据集
 * @param {object} focus 沿革事件焦点描述
 * @returns {number[]} 相关实体 ID 列表
 */
export function evolutionEventEntityIds(dataset, focus) {
  const pointIds = [...(focus.ids || []), ...(focus.others || []).map((item) => item.id)].map(String);
  const relationEnds = (dataset.timelineRelations || [])
    .filter((row) => pointIds.includes(String(row.subject_id)) || pointIds.includes(String(row.object_id)))
    .flatMap((row) => [row.subject_id, row.object_id]).map(id => timepointOwner(dataset, id));
  return [...new Set([focus.entityId, ...(focus.others || []).map((item) => item.owner), ...relationEnds]
    .map(Number).filter(Number.isFinite))];
}
/**
 * 解析沿革图上报的事件点击载荷，对齐本机构当年记载与职官端关联时间点。
 * @param {object} dataset 官制核心数据集
 * @param {object} data iframe 上报的原始事件消息
 * @returns {object} 归一化后的事件焦点对象
 */
export function resolveEvolutionEventFocus(dataset, data) {
  const entityId = Number(data.entityId);
  const own = entityTimepointIds(dataset, entityId);
  // 编制 ◆ 只带关系编号：关系在本机构一端的记载常被几条编制共用，取与图标同年的那条；
  // 都不同年时，取本机构当年的记载；当年没有记载才退回关系端点
  const yearOf = (id) => Number((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)?.year_start);
  const viaRelations = timepointsOfRelations(dataset, entityId, data.relationIds || []);
  const sameYear = data.year == null ? viaRelations : viaRelations.filter((id) => yearOf(id) === Number(data.year));
  // 图标自带职官一方的记载时（如编制 ■ 罢某使），本机构只取与它同一天的记载；同年别的月份是另一件事，不一并列出
  const dateOf = (point) => point?.raw_time || point?.time;
  const iconDates = new Set((data.timepointIds || []).filter((id) => !own.has(Number(id)))
    .map((id) => dateOf(dataset.timepoints?.[timepointOwner(dataset, id)]?.find((point) => String(point.id) === String(id)))).filter(Boolean));
  const sameDate = (id) => !iconDates.size
    || iconDates.has(dateOf((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)));
  const yearPoints = data.year == null ? [] : [...own].filter((id) => yearOf(id) === Number(data.year) && sameDate(id));
  // 当年本机构没有记载的（编制变化只记在职官一方），时间线不硬选别年的条目，详情改列职官一方那条记载
  // 图标自己记着本机构的哪条记载时就只取那条，不再按年份补别的记载
  const iconOwn = (data.timepointIds || []).some((id) => own.has(Number(id)));
  const related = iconOwn ? [] : sameYear.length ? sameYear : yearPoints;
  const ids = [...new Set([...(data.timepointIds || []).map(Number).filter((id) => own.has(id)), ...related])];
  // 职官一方的记载：图标自带的（编制 ◆ 记下职位自己的置、复置、罢），加上关系另一端与图标同年（相差一年内）的；
  // 详情把机构与职官两侧的记载一并列出
  const yearOfPoint = (item) => Number(dataset.timepoints?.[String(item.owner)]?.find((point) => String(point.id) === String(item.id))?.year_start);
  const near = (item) => data.year == null || Math.abs(yearOfPoint(item) - Number(data.year)) <= 1;
  const others = [...new Map([
    ...(data.timepointIds || []).filter((id) => !own.has(Number(id))).map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })),
    ...(dataset.timelineRelations || [])
      .filter((row) => (data.relationIds || []).map(Number).includes(Number(row.id)))
      .flatMap((row) => [row.subject_id, row.object_id]).filter((id) => !own.has(Number(id)))
      .map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })).filter(near),
  ].filter((item) => item.owner).map((item) => [String(item.id), item])).values()];
  if (!ids.length && !others.length) return null;
  // 详情只列图标本身所记的那条（左栏时间线仍可定位到本机构同日的记载）；
  // 编制图标只带关系时，所记的是职官一方的那条
  const primary = (data.timepointIds?.length ? data.timepointIds : others.map((item) => item.id)).map(String);
  return { entityId, ids, others, primary, relationIds: (data.relationIds || []).map(Number) };
}

/**
 * 机构沿革视图进出导航与跨视图消息路由控制器：处理入口机构判定、返回层级定位及沿革事件/外部关系联动。
 */

/**
 * 创建机构沿革视图导航协调器。
 * @param {{ host: object, data: object, selection: object, actions: object }} deps 宿主控制器、数据源、选中状态与画布动作依赖
 * @returns {object} 沿革视图进出与消息处理接口
 */
export function createEvolutionNavigation({ host, data, selection, actions }) {
function evolutionEntryEntity(entityId = null) {
  // 只使用明确选择；层级页面不能借用旧编制焦点或分类中的第一个机构。
  if (entityId != null) return data.entities().get(entityId) || null;
  return data.entities().get(selection.entity.value)
    || (selection.mode.value === "composition" ? data.entities().get(selection.compositionFocus.value) : null) || null;
}

function enterInstitutionEvolutionView(entityId = null, sourceView = selection.mode.value) {
  host.state.restoredSelection = null;
  if (selection.locked.value) return;
  const focus = evolutionEntryEntity(entityId);
  if (!focus) { selection.notice.value = "请先在层级图或搜索结果中选择一个机构，再查看沿革。"; return; }
  selection.notice.value = "";
  // 官职独立演变页已取消，不伪装成沿革图根机构。
  if (focus?.type === "官职") {
    actions.enterOfficer({ entityId: focus.id, sourceView });
    return;
  }
  const descriptor = host.descriptorFor(focus?.id);
  if (!descriptor) return;
  // 正常进入先看全貌；详情仍显示入口机构。撤回走独立的状态恢复路径。
  host.state.viewStates[descriptor.rootId] = sanitizeEvolutionViewState({
    ...host.state.viewStates[descriptor.rootId], focusIds: [], focusedId: null,
  });
  selection.entity.value = descriptor.rootId;
  actions.setEntry(descriptor.rootId, sourceView);
  const previousKey = host.frameKey?.value;
  host.state.entity = descriptor;
  host.state.caseKey = descriptor.key;
  host.state.on = true;
  host.syncRoute(true);
  if (selection.mode.value !== "hierarchy") selection.mode.value = "hierarchy";
  else if (!host.isConnected?.() || host.frameKey?.value === previousKey) actions.render();
}

function leaveInstitutionEvolutionView() {
  const target = evolutionHierarchyTarget();
  host.state.on = false;
  host.state.warp = null;
  host.syncRoute(false);
  if (target) actions.returnHierarchy({ ...target, reason: "evolution-entry" });
  actions.render();
}

function evolutionHierarchyTarget() {
  const entity = data.entities().get(selection.entity.value) || data.entities().get(host.currentCase.value.rootId);
  if (!entity) return null;
  const visible = (year) => data.snapshot(year).entityIds.has(entity.id);
  const chosen = data.singleYear();
  const year = chosen != null && visible(chosen) ? chosen : searchNavigationYear({
    timepoints: data.get().timepoints[String(entity.id)] || [],
    minYear: data.yearMin, maxYear: data.yearMax, isVisible: visible,
  }) ?? chosen;
  return { entityId: entity.id, year };
}

function onEvolutionEventMessage(message) {
  const entityId = Number(message.entityId);
  if (!data.entities().has(entityId)) return;
  const focus = resolveEvolutionEventFocus(data.get(), message);
  if (!focus) return;
  const { ids } = focus;
  host.state.eventFocus = focus;
  actions.requestDetails(host.state.eventFocus);
  selection.relation.value = null;
  selection.link.value = null;
  actions.resetScroll();
  host.state.lastReceived = entityId;
  host.state.lastSent = entityId;
  const year = Number.isFinite(Number(message.year)) && message.year != null ? Number(message.year) : null;
  // 时间轴跳到这个事件的年份（与点左栏时间线记载同一做法），左栏时间线随之定位到这几条
  actions.setStripFocus(year != null && ids.length ? { entityId, year, ids } : null);
  if (year != null) {
    host.cancelSelection();
    actions.commitRange([year, year], { beforeRender: () => { selection.entity.value = entityId; } });
  } else if (selection.entity.value === entityId) {
    const svg = actions.svg();
    if (svg) actions.updateDetails(svg);
  } else host.scheduleSelection(entityId);
}

function onEvolutionExternalRelation(message) {
    const id = Number(message.id), source = Number(message.source), target = Number(message.target);
    const relation = data.get().timelineRelations?.find(row => Number(row.id) === id);
    if (!host.active.value || !relation || !data.entities().has(source) || !data.entities().has(target)) return;
    host.cancelSelection();
    selection.link.value = null;
    selection.relation.value = { ...relation, id, source, target };
    actions.select( { kind: "relation", id, entityId: source,
      relatedEntityIds: [target], item: { evidenceKeys: [`R${id}`] } });
    actions.resetScroll();
    const svg = actions.svg();
    if (svg) actions.updateDetails(svg, { refreshTimeline: false });
}
const jump = computed(() => {
  const frame = host.frameStyle.value;
  if (!host.active.value || frame.display === "none" || frame.left == null) return null;
  const target = evolutionHierarchyTarget();
  const entity = target && data.entities().get(target.entityId);
  if (!entity || target.year == null) return null;
  const right = window.innerWidth - (parseFloat(frame.left) + parseFloat(frame.width));
  return {
    year: target.year, title: entity.title,
    tip: `切到层级图：${target.year}年截面，展开并选中「${entity.title}」`,
    style: { bottom: `${window.innerHeight - parseFloat(frame.top) - parseFloat(frame.height)}px`, left: `${parseFloat(frame.left) + 10}px`, right: `${right + 10}px` },
  };
});
return {evolutionEntryEntity,enterInstitutionEvolutionView,leaveInstitutionEvolutionView,evolutionHierarchyTarget,onEvolutionEventMessage,onEvolutionExternalRelation, jump};
}

/**
 * 机构沿革非线性变形时间轴（Warp Timeline）宿主桥接模块：在主画布底部时间轴上同步沿革图分期伸缩比例与密度色带。
 */

/**
 * 创建沿革变形时间轴同步控制器。
 * @param {object} deps SVG 访问器、变形比例尺与轴绑定回调
 * @returns {{ mark: (svg: SVGSVGElement) => void, refresh: () => void }} 变形色带标记与增量刷新接口
 */
export function createEvolutionTimeline({getSvg,getWarp,scale,bottom,render,applyFrame,bindAxis}) {
function markEvolutionWarp(svg) {
  svg.querySelector(".evolution-warp-bands")?.remove();
  const warp = getWarp();
  if (!warp) return;
  const base = (warp.fr.at(-1) - warp.fr[0]) / (warp.years.at(-1) - warp.years[0]);
  const layer = svgElement("g", { class: "evolution-warp-bands", "pointer-events": "none" });
  for (let i = 1; i < warp.years.length; i += 1) {
    const density = (warp.fr[i] - warp.fr[i - 1]) / (warp.years[i] - warp.years[i - 1]);
    if (density < base * 1.15) continue;
    const x0 = scale(warp.years[i - 1]), x1 = scale(warp.years[i]);
    layer.appendChild(svgElement("rect", { x: x0, y: bottom + 4, width: Math.max(0.5, x1 - x0), height: 1024 - bottom - 4,
      fill: "#918069", "fill-opacity": 0.14 }));
  }
  svg.appendChild(layer);
}
// Focus changes only the horizontal year mapping. Keep the mounted diagram,
// detail reader and controls; rebuilding the whole design here blocks the
// iframe's animation on the same main thread.
function refreshEvolutionWarpTimeline() {
  const svg = getSvg();
  if (!svg) { render(); return; }
  applyFrame();
  // The first history binding consumes the design's tick lines. Preserve one
  // runtime tick as a donor before removing the old generated timeline layers.
  const tickTemplate = svg.querySelector('.timeline-year-ticks line[y1="1018"]')?.cloneNode(true)
    || svg.querySelector('.timeline-year-ticks line')?.cloneNode(true);
  svg.querySelectorAll(".timeline-year-ticks, .timeline-major-events, .timeline-data-labels, .timeline-range-control")
    .forEach(node => node.remove());
  if (tickTemplate) {
    tickTemplate.setAttribute("y1", "1018");
    svg.appendChild(tickTemplate);
  }
  bindAxis(svg);
  tickTemplate?.remove();
  markEvolutionWarp(svg);
}

return {mark:markEvolutionWarp,refresh:refreshEvolutionWarpTimeline};
}
