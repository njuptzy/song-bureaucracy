import { resolveHierarchyContext } from '../domain/hierarchy_navigation.js';
import { entityInstitutionGroup, institutionGroupId } from '../domain/central_groups.js';
import { searchNavigationYear } from '../domain/search_navigation.js';

/** Coordinate search, detail selection and graph context without inventing historical edges. */
export function createCanvasEntitySelection({ data, selection, composition, hierarchy, actions }) {
function selectLinkedEntity(entityId, { rebuild = false } = {}) {
  const target = data.index().entityMap.get(entityId);
  if (!target) return;
  actions.resetDetailScroll();
  actions.resetCompositionScroll();
  composition.expanded.value = null;
  composition.official.value = null;
  selection.id.value = target.id;
  if (selection.mode.value !== "composition") {
    if (target.type === "机构") {
      focusHierarchyContext(target, true);
    } else {
      const affiliation = staffEdgesForView().find((edge) => edge.official === target.id);
      const org = affiliation ? data.index().entityMap.get(affiliation.org) : null;
      if (org) focusHierarchyContext(org, true);
    }
  }
  if (rebuild) actions.render();
  else actions.refresh({ rebindControls: selection.mode.value !== "composition" });
}

function searchEntities(query, limit = 30) {
  const text = query.trim();
  if (!text) return [];
  const hits = [];
  for (const entity of data.index().entityMap.values()) {
    if (!["机构", "官职"].includes(entity.type) || data.index().seatEntityIds.has(entity.id)) continue;
    const title = String(entity.title || "");
    const index = title.indexOf(text);
    if (index < 0) continue;
    hits.push({ entity, rank: (index === 0 ? 0 : 1) * 1000 + title.length });
  }
  return hits.sort((a, b) => a.rank - b.rank || String(a.entity.title).localeCompare(String(b.entity.title), "zh"))
    .slice(0, limit)
    .map((hit) => hit.entity);
}

function locateSearchEntity(entity) {
  const year = searchNavigationYear({
    timepoints: data.get().timepoints[String(entity.id)] || [],
    minYear: data.yearMin, maxYear: data.yearMax,
    isVisible: candidate => data.yearSnapshot(candidate).entityIds.has(entity.id),
  });
  if (year != null) {
    selection.range.value = [year, year];
    selection.pending.value = [year, year];
    selection.timeActive.value = true;
    selection.moment.value = null;
    selection.transition.value = null;
  }
  if (selection.mode.value === "composition") {
    const institutionId = entity.type === "机构" ? entity.id
      : staffEdgesForView().find(edge => edge.official === entity.id)?.org;
    if (institutionId != null) composition.focus.value = institutionId;
  }
  // 搜索统一回到首次出现，并让底部刷选与主图在同一次重绘中更新。
  selectLinkedEntity(entity.id, { rebuild: year != null });
}

function focusHierarchyContext(entity, revealPath = false, { expandSelf = false } = {}) {
  const context = resolveHierarchyContext(entity.id, hierarchy.edges(), data.index().entityMap);
  const root = context.root || entity;
  const category = hierarchy.category(root);
  selection.category.value = category;
  hierarchy.expansion().lastExpandedInstitutionGroupId = institutionGroupId(
    category,
    entityInstitutionGroup(root, category)
  );
  hierarchy.expansion().expandedInstitutionGroupIds = [hierarchy.expansion().lastExpandedInstitutionGroupId];
  if (revealPath) {
    hierarchy.expansion().collapsedHierarchyIds.delete(`category:${category}`);
    const pathToExpand = expandSelf
      ? [...new Set([...context.path, entity.id])]
      : context.path.slice(0, -1);
    hierarchy.expansion().expandedHierarchyPath = pathToExpand;
    hierarchy.expansion().lastExpandedHierarchyId = entity.id ?? hierarchy.expansion().expandedHierarchyPath.at(-1) ?? null;
    hierarchy.focusPan(entity.id);
  }
  return context;
}

function revealHierarchyEntities(entities) {
  const present = entities.filter((entity) => hierarchy.active(entity.id));
  if (!present.length) return;
  const paths = [], institutionGroups = [];
  for (const entity of present) {
    focusHierarchyContext(entity, true);
    paths.push(...hierarchy.expansion().expandedHierarchyPath);
    institutionGroups.push(...hierarchy.expansion().expandedInstitutionGroupIds);
  }
  hierarchy.expansion().expandedHierarchyPath = [...new Set(paths)];
  hierarchy.expansion().expandedInstitutionGroupIds = [...new Set(institutionGroups)];
}

function selectedEntity() {
  // 详情选择与当前截面的存续/可见性独立：被撤或暂时不在图中的
  // 实体仍可查原文，读取详情不能顺带改选某个类别根机构。
  return data.index().entityMap.get(selection.id.value) || null;
}

function graphFocusEntity() {
  if (selection.mode.value === "composition" && composition.focus.value != null) {
    const compositionFocus = data.index().entityMap.get(composition.focus.value);
    if (compositionFocus?.type === "机构") return compositionFocus;
  }
  const selected = selectedEntity();
  if (selected?.type === "机构") return selected;
  // 点击编制官职只切换详情，主图仍保留点击所在的机构上下文。
  if (selected && selected.id === composition.official.value) {
    const expandedInstitution = data.index().entityMap.get(composition.expanded.value);
    if (expandedInstitution?.type === "机构") return expandedInstitution;
  }
  const affiliation = staffEdgesForView().find((edge) => edge.official === selected?.id);
  return affiliation
    ? data.index().entityMap.get(affiliation.org)
    : selected || hierarchy.categoryFocus(selection.category.value);
}

function activeTimepoints(entityId) {
  if (data.snapshot()) {
    const timepoint = data.snapshot().currentTimepointByEntity.get(entityId);
    return timepoint ? [timepoint] : [];
  }
  return (data.get().timepoints[String(entityId)] || []).filter(timepointActive);
}

function staffEdgesForView() {
  return data.snapshot()?.staffEdges || data.get().staffEdges;
}

function staffFor(entityId) {
  return staffEdgesForView().filter((edge) => edge.org === entityId);
}

function titleOf(entityId) {
  return data.index().entityMap.get(entityId)?.title || `#${entityId}`;
}

function intervalOverlapsRange(start, end) {
  const [rangeStart, rangeEnd] = selection.range.value;
  return start <= rangeEnd && end >= rangeStart;
}

function timepointActive(timepoint) {
  if (timepoint.year_start == null || timepoint.year_end == null) return true;
  return intervalOverlapsRange(timepoint.year_start, timepoint.year_end);
}

function templateSelectionCategory() {
  if (selection.mode.value !== "composition" || composition.focus.value == null) {
    return selection.category.value;
  }
  const focus = data.index().entityMap.get(composition.focus.value);
  if (!focus) return selection.category.value;
  const context = resolveHierarchyContext(focus.id, hierarchy.edges(), data.index().entityMap);
  return hierarchy.category(context.root || focus);
}

function selectedRangeLabel() {
  if (!selection.timeActive.value) return `宋代历史全貌（${data.yearMin}—${data.yearMax}年）`;
  const [start, end] = selection.range.value;
  if (start === data.yearMin && end === data.yearMax) return `宋代历史全貌（${start}—${end}年）`;
  if (start === end) return `公元${start}年制度截面`;
  return `公元${start}—${end}年制度范围`;
}
return {selectLinkedEntity,searchEntities,locateSearchEntity,focusHierarchyContext,revealHierarchyEntities,selectedEntity,graphFocusEntity,activeTimepoints,staffEdgesForView,staffFor,titleOf,intervalOverlapsRange,timepointActive,templateSelectionCategory,selectedRangeLabel};
}
