/**
 * 机构沿革视图进出导航与跨视图消息路由控制器：处理入口机构判定、返回层级定位及沿革事件/外部关系联动。
 */
import { computed } from 'vue';
import { sanitizeEvolutionViewState } from '../../state/evolution_view_state.js';
import { searchNavigationYear } from '../../domain/search_navigation.js';
import * as evolutionEvidence from './event_evidence.js';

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
  const focus = evolutionEvidence.resolveEvolutionEventFocus(data.get(), message);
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
