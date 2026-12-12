import { collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle, nodeChangeIndicatorItems, nodeChangeIndicatorLayout } from "../../layout/hierarchy_motion.js";
import { CATEGORY_NAMES, createInstitutionGlyphs } from "../../design/tokens.js";
import { groupInstitutionRootIds, institutionGroupId, createHierarchyForest, hierarchyTimeEncoding } from "../../domain/hierarchy_model.js";
import { createHierarchyQueries } from "../../domain/hierarchy_model.js";
import { ref, nextTick } from "vue";
import { drawNodeChangeIndicator } from "./step.js";
import { createNodeMarks, createHierarchyNodeLayerRenderer, createHierarchyRenderer, removeWithdrawnGhostPositions, NODE_VIEWPORT_OUTSET } from "./renderer.js";
import { createMoveArrows } from "./temporal_motion.js";
import { createHoverCard, createCollapsedRows, ROW_RUN_CLOSE_WIDTH, createNodeSelectionController } from "./viewport.js";
import { INLINE_DETAIL_BOUNDS } from "../../layout/composition_layout.js";

/** Folding is presentation state. A run never becomes a historical institution. */
export function createHierarchyRows({ queries, expansion, getSelection, getSnapshot, getIndex, getChangeTimeline }) {
  const { hierarchyEdgesForView } = queries;
  const state = { current: null, cache: null, openRuns: new Set(), openYear: null };
  function buildRowCollapse() {
    const year = getSelection().year;
    const snapshot = getSnapshot();
    if (!getSelection().rowCollapseEnabled || year == null || !snapshot || getSelection().viewMode !== "hierarchy" || getSelection().stepReveal
      || getSelection().visibleEntityIds || !getChangeTimeline()) return null;
    if (state.openYear !== year) {
      state.openRuns.clear();
      state.openYear = year;
    }
    const edges = hierarchyEdgesForView();
    if (state.cache?.year !== year || state.cache.timeline !== getChangeTimeline()
      || state.cache.edges !== edges || state.cache.snapshot !== snapshot) {
      const parents = new Map();
      for (const edge of edges) {
        if (!parents.has(edge.child)) parents.set(edge.child, []);
        parents.get(edge.child).push(edge.parent);
      }
      const { chars, disappeared } = rowYearChanges(getChangeTimeline(), year, {
        renamedFrom: snapshot.renamedFrom || new Map(),
        parentsOf: (id) => parents.get(id) || [],
      });
      state.cache = { year, timeline: getChangeTimeline(), edges, snapshot, chars, disappeared };
    }
    const queryMatchedIds = getSelection().queryMatchedIds;
    const keep = new Set([
      ...state.cache.chars.keys(),
      ...expansion.expandedHierarchyPath,
      ...(queryMatchedIds ? [...queryMatchedIds] : []),
      getSelection().selectedId,
      getSelection().observedId,
      expansion.lastExpandedHierarchyId,
    ].filter((id) => id != null));
    return { year, chars: state.cache.chars, disappeared: state.cache.disappeared, keep };
  }

  function addRowCollapseGhosts(plan) {
    const snapshot = getSnapshot();
    for (const { id, parentsFrom } of state.current?.disappeared || []) {
      if (!getIndex().entityMap.get(id) || snapshot?.entityIds.has(id)) continue;
      const parents = parentsFrom.filter((parentId) => snapshot?.entityIds.has(parentId));
      if (!parents.length) {
        if (!parentsFrom.length && !plan.rootGhosts.has(id)) plan.rootGhosts.set(id, "撤");
        continue;
      }
      for (const parentId of parents) {
        if (!plan.childGhosts.has(parentId)) plan.childGhosts.set(parentId, []);
        if (!plan.childGhosts.get(parentId).some((item) => item.id === id)) plan.childGhosts.get(parentId).push({ id, tag: "撤" });
      }
    }
  }

  function rowExistenceState(entityId) {
    const snapshot = getSnapshot();
    if (snapshot?.undatedEntityIds?.has(entityId)) return "undated";
    if (snapshot?.weakPresumedEntityIds?.has(entityId)) return "weak";
    if (snapshot?.presumedEntityIds?.has(entityId)) return "presumed";
    if (snapshot?.possibleEntityIds?.has(entityId)) return "possible";
    return "certain";
  }

  function collapseRowChildren(parentKey, nodes, parentId = null, { force = false } = {}) {
    if (!state.current && !force) return nodes;
    // 先按确定性分段（确定、推定、可能、弱推定，从左到右）；段内 ≥2 个无变化的在前合成错层叠牌，
    // 单个无变化机构保持原样直接可点选，不再套一层无意义的 1 机构折叠；已展开段在上方横梁挂收起胶囊，不占机构列。
    const cleanedNodes = nodes.map((node) => {
      if (!node || (!("openRunKey" in node) && !("openRunCount" in node))) return node;
      const copy = { ...node };
      delete copy.openRunKey;
      delete copy.openRunCount;
      return copy;
    });
    const stateOf = (node) => (node.isGhost || node.isVirtual ? "certain" : rowExistenceState(node.id));
    const joinOf = (node) => {
      const id = node.isGhost ? node.ghostOf : node.id;
      return typeof id === "number" ? joinYearUnder(getChangeTimeline()?.get(id), parentId, state.current?.year ?? getSelection().year) : -Infinity;
    };
    const isKept = (node) => node.isGhost || node.isVirtual || node.isRun
      || state.current?.keep.has(node.id) || node.id === getSelection().selectedId || node.id === getSelection().observedId
      || Boolean(node.children?.length);
    const ordered = orderRow(cleanedNodes, { stateOf, joinOf, isKept });
    const openMetaById = new Map();
    for (const item of collapseRuns(ordered, isKept, { minRun: 2, parentKey: String(parentKey), groupOf: stateOf })) {
      if (item.isRun && state.openRuns.has(item.key)) {
        for (const member of item.members) {
          openMetaById.set(member.id, { openRunKey: item.key, openRunCount: item.members.length });
        }
      }
    }
    return collapseRuns(ordered, isKept, {
      minRun: 2,
      parentKey: String(parentKey),
      isOpen: (key) => state.openRuns.has(key),
      groupOf: stateOf,
    }).map((item) => {
      if (item.isRun && !item.isRunClose) {
        return {
          id: `run:${item.key}`,
          isRun: true,
          runKey: item.key,
          representativeTitle: item.members[0].title,
          title: runTitle(item.members[0].title, item.members.length),
          memberEntityIds: item.members.map((member) => member.id),
          memberTitles: item.members.map((member) => member.title),
          memberStates: item.members.map((member) => rowExistenceState(member.id)),
          childCount: 0,
          hiddenCount: 0,
          children: [],
        };
      }
      const meta = openMetaById.get(item.id);
      return meta ? { ...item, ...meta } : item;
    });
  }
  return { state, buildRowCollapse, addRowCollapseGhosts, rowExistenceState, collapseRowChildren };
}

/**
 * 机构层级视图领域树构建器：融合当前年份存续截面、制度分组虚拟容器、手动展开路径、同级折叠与改隶虚影计划。
 */

/** Owns expansion and folding state, independently of DOM, pan and evidence panels. */
export function createHierarchyModel({ getData, getIndex, getSnapshot, getEdges, getSelection,
  getChangeTimeline, getGhostPlan, ghostTreeNode, onYearExpanded }) {
  const expansion = { expandedHierarchyPath: [], expandedInstitutionGroupIds: [],
    lastExpandedHierarchyId: null, lastExpandedInstitutionGroupId: null,
    collapsedHierarchyIds: new Set(), pendingYearExpansion: null };
  const queries = createHierarchyQueries({ getData, getIndex, getSnapshot, getEdges });
  const { hierarchyRootEntities, hierarchyEdgesForView } = queries;
  const rows = createHierarchyRows({ queries, expansion, getSelection, getSnapshot, getIndex, getChangeTimeline });
  const forest = createHierarchyForest({ queries, expansion, getIndex, getSelection, getGhostPlan,
    ghostTreeNode, collapseRowChildren: rows.collapseRowChildren });
  function expandAllChangedBranches(year) {
    const category = getSelection().category;
    const snapshot = getSnapshot();
    if (!snapshot || !category || !CATEGORY_NAMES.includes(category)) return false;
    const rootIds = hierarchyRootEntities(category).map((entity) => entity.id);
    expansion.collapsedHierarchyIds.delete(`category:${category}`);
    expansion.expandedInstitutionGroupIds = groupInstitutionRootIds(rootIds, getIndex().entityMap, category, getIndex().institutionGroupNames[category] || [])
      .map(({ group }) => institutionGroupId(category, group));
    expansion.lastExpandedInstitutionGroupId = expansion.expandedInstitutionGroupIds[0] ?? null;
    if (!getChangeTimeline()) {
      expansion.pendingYearExpansion = year;
      return false;
    }
    expansion.pendingYearExpansion = null;
    const parents = new Map();
    for (const edge of hierarchyEdgesForView()) {
      if (!parents.has(edge.child)) parents.set(edge.child, []);
      parents.get(edge.child).push(edge.parent);
    }
    const { chars } = rowYearChanges(getChangeTimeline(), year, {
      renamedFrom: snapshot.renamedFrom || new Map(),
      parentsOf: (id) => parents.get(id) || [],
    });
    expansion.expandedHierarchyPath = [...chars]
      .filter(([id, list]) => list.includes("下") && snapshot.entityIds.has(id) && getIndex().entityMap.get(id)?.type === "机构")
      .map(([id]) => id);
    expansion.lastExpandedInstitutionGroupId = expansion.expandedInstitutionGroupIds[0] ?? null;
    expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
    onYearExpanded();
    return true;
  }
  function categoryForestData(category) {
    const result = forest.categoryForestData(category);
    Object.assign(expansion, result.expansion);
    return result.forest;
  }
  return { expansion, rows, queries, hierarchyTreeData: forest.hierarchyTreeData,
    categoryForestData, expandAllChangedBranches };
}

/**
 * 层级视图视觉呈现协调器：统一管理机构字形模板、存续确定性线型样式、观察角标局部刷新与变化悬停卡延迟显隐。
 */

/** Node appearance, indicator refresh and shared hover lifecycle; no navigation state is owned here. */
export function createHierarchyPresentation({ getState, getSvg, getChangeSummary, isRenamedObserved,
  titleOf, onJump, getHoverPayload, hasMoveArrow }) {
  const templates = new WeakMap(), nodeChangeIndicatorContexts = new WeakMap();
  const hierarchyChangeHover = ref(null);
  let hoverElement = null;
  const hierarchyHoverCard = createHoverCard({ getCardElement: () => hoverElement,
    onChange: value => { hierarchyChangeHover.value = value; }, afterRender: nextTick });
  const bindHierarchyHoverElement = element => { hoverElement = element; };
  const keepHierarchyChangeHover = hierarchyHoverCard.keep;
  const hideHierarchyChangeHover = hierarchyHoverCard.hide;
  const scheduleHideHierarchyChangeHover = hierarchyHoverCard.scheduleHide;
  const showHoverCard = hierarchyHoverCard.show;
  async function showHierarchyChangeHover(anchor, data) {
    hideHierarchyChangeHover(); await showHoverCard(anchor, getHoverPayload(data));
  }
  function hierarchyTemplates(svg) {
    if (!templates.has(svg)) templates.set(svg, createInstitutionGlyphs(svg.ownerDocument));
    return templates.get(svg);
  }
function nodeStructuralChangeSummary(node) {
  const state = getState();
  if (!state.selectionActive || state.range[0] !== state.range[1]) {
    return null;
  }
  const year = state.range[0];
  // 只给双击设定的观察实体预留、绘制圆圈；单击选中和虚拟分组不获得入口。
  const anchorId = state.anchorId;
  const nodeEntityId = node.data.isGhost ? node.data.ghostOf : node.data.id;
  const entityId = !node.data.isGhost && isRenamedObserved(nodeEntityId) ? getState().observedId : nodeEntityId;
  if (anchorId == null || node.data.isVirtual || getState().observedId !== anchorId || entityId !== anchorId) return null;
  return getChangeSummary(entityId, year) || { pending: true, total: 0 };
}

function hierarchyChangeIndicatorGeometry(node) {
  // 类别根仅作导航，不显示组内变化圆圈。
  if (node.data.isVirtual && !node.parent) return null;
  const summary = nodeStructuralChangeSummary(node);
  // 后台结果回来只补圆圈，不重排树；等待时为观察节点预留同样的双圈空间。
  if (summary?.pending) return { summary, layout: nodeChangeIndicatorLayout([{ kind: "past" }, { kind: "future" }]) };
  if (!summary?.total) return null;
  const items = nodeChangeIndicatorItems(summary);
  return items.length ? { summary, layout: nodeChangeIndicatorLayout(items) } : null;
}

function updateObservedNodeChangeIndicators() {
  if (getState().mode === 'hierarchy') refreshNodeIndicators(getSvg(), nodeChangeIndicatorContexts, appendNodeChangeIndicator);
}

function appendNodeChangeIndicator(nodeGroup, node, hitBounds, geometry = hierarchyChangeIndicatorGeometry(node)) {
  if (!geometry || !hitBounds) return;
  nodeChangeIndicatorContexts.set(nodeGroup, { node, hitBounds });
  drawNodeChangeIndicator(nodeGroup, node, hitBounds, geometry, (data, target) => {
    const subject = data.isGhost ? { id: data.ghostOf, title: data.title }
      : isRenamedObserved(data.id) ? { id: getState().observedId, title: titleOf(getState().observedId) } : data;
    onJump(subject, target);
  });
}

function stylePossibleInstitutionNode(nodeGroup, entityId, label) {
  const snapshot = getState().snapshot;
  // 推定存在（最后一条记载之后）画实线框并按推定强弱淡化；粗虚线表示模糊时期“可能存在”；极淡细点虚线表示“原文未载时间”。
  const undated = Boolean(snapshot?.undatedEntityIds?.has(entityId));
  const presumed = !undated && Boolean(snapshot?.presumedEntityIds?.has(entityId));
  const weakPresumed = presumed && Boolean(snapshot?.weakPresumedEntityIds?.has(entityId));
  const possible = !undated && !presumed && Boolean(snapshot?.possibleEntityIds?.has(entityId));
  nodeGroup.classList.toggle("is-undated-entity", undated);
  nodeGroup.classList.toggle("is-possible-entity", possible);
  nodeGroup.classList.toggle("is-presumed-entity", presumed && !weakPresumed);
  nodeGroup.classList.toggle("is-weak-presumed-entity", weakPresumed);
  if (undated) nodeGroup.dataset.existence = "undated";
  else if (possible) nodeGroup.dataset.existence = "possible";
  else delete nodeGroup.dataset.existence;
  const spine = label?.parentElement;
  spine?.querySelectorAll("polygon.cls-25, g.cls-81 > polygon.cls-33")
    .forEach(outline => {
      outline.classList.toggle("possible-existence-outline", possible);
      outline.classList.toggle("undated-existence-outline", undated);
    });
}

function parentStatusMark(entityId) {
  const snapshot = getState().snapshot;
  if (snapshot?.independentIds?.has(entityId)) return "independent";
  if (snapshot?.unparentedIds?.has(entityId)) return "unparented";
  if (snapshot?.undatedEntityIds?.has(entityId)) return "undated";
  return null;
}

function stepRenamedFrom(entityId) {
  return (getState().step?.changes?.renamed || []).find((item) => item.to === entityId)?.from ?? null;
}

function ghostDestinationText(entityId, maxLength = 6) {
  const parents = (getState().snapshot?.hierarchyEdges || [])
    .filter((edge) => edge.child === entityId)
    .map((edge) => titleOf(edge.parent))
    .filter(Boolean);
  if (!parents.length) return "独立";
  const text = parents.join("、");
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function appendRowChangeChars(nodeGroup, bounds, nodeData) {
  // 在悬停时读取当前变化，避免依赖是否开启聚合或是否显示虚拟节点。
  const show = () => showHierarchyChangeHover(nodeGroup, nodeData);
  nodeGroup.addEventListener("mouseenter", show);
  nodeGroup.addEventListener("focus", show);
  nodeGroup.addEventListener("mouseleave", scheduleHideHierarchyChangeHover);
  nodeGroup.addEventListener("blur", scheduleHideHierarchyChangeHover);
  nodeGroup.addEventListener("pointerdown", hideHierarchyChangeHover);
}
  const nodeMarks = createNodeMarks({ ghostDestinationText, hasMoveArrow, titleOf, paper: '#fbf8f1' });
  const moveArrows = createMoveArrows({ parentStatusMark, ghostDestinationText });
  return { ...nodeMarks, moveArrows, ...moveArrows, hierarchyTemplates, hierarchyChangeHover,
    hierarchyHoverCard, bindHierarchyHoverElement, keepHierarchyChangeHover, hideHierarchyChangeHover,
    scheduleHideHierarchyChangeHover, showHoverCard, showHierarchyChangeHover,
    nodeStructuralChangeSummary, hierarchyChangeIndicatorGeometry, updateObservedNodeChangeIndicators,
    appendNodeChangeIndicator, stylePossibleInstitutionNode, parentStatusMark, stepRenamedFrom,
    ghostDestinationText, appendRowChangeChars };
}

/** Incremental update deliberately does not redraw the tree or touch transition opacity. */
export function refreshNodeIndicators(svg, contexts, append) {
  if (!svg) return;
  for (const group of svg.querySelectorAll('.dynamic-tree-node')) {
    const context = contexts.get(group); if (!context) continue;
    group.querySelector('.node-change-indicator')?.remove();
    append(group, context.node, context.hitBounds);
  }
}

/**
 * 机构层级视图组合式总装入口：聚合层级树模型、折叠汇总格、节点呈现、选中/拖拽/键盘控制器与主渲染器。
 */

/**
 * Hierarchy feature owns expansion, folded rows, pan, glyph caches and rendering.
 * data/layout are read-only providers; state contains only shared hierarchy selections.
 * composition/steps/observation are lazy feature ports, avoiding initialization cycles.
 * Historical algorithms remain in model/layout modules; actions cross back to the shell.
 */
export function useHierarchyView({ data, state, layout, composition, steps, observation, actions, dynamicQuery = () => null }) {
  const { selectedCategory, viewMode, selectedId, rowCollapseEnabled, showVirtualNodes, stepReveal,
    timelineSelectionActive, selectedRange, intraYearAnchorId, hierarchyReturnNotice, changeTrackGroup,
    hierarchySelectedLink, stripSelectedRelation, expandedDetailId, inlineDetailOfficialId,
    ghostDetailSelection, jumpHighlightId, inlineDetailField } = state;
  const hierarchyPan = { x: 0, y: 0, focusId: null, transitionOverride: null };
  let ghostIdsWithMoveArrow = new Set();
  const VIRTUAL_TITLE_TEXT = '#351704', VIRTUAL_GROUP_BRACKET = '#b8a98c';
  const INSTITUTION_BRANCH_GAP = 30, JUMP_HIGHLIGHT_PULSE_MS = 2400;

  const observedEntityId = () => observation().entityId();
  const observedNodeId = () => observation().nodeId();
  const isRenamedObserved = id => observation().isRenamed(id);
  const flushPendingNodeClick = () => observation().flush();
  const queueGhostNodeClick = (...args) => observation().queueGhost(...args);
  const ghostTreeNode = (...args) => steps().evidence.ghostTreeNode(...args);
  const stepGhostPlan = () => steps().evidence.stepGhostPlan();
  const stepRevealMarks = () => steps().evidence.stepRevealMarks();
  const addObservedAbsentGhost = (...args) => steps().evidence.addObservedAbsentGhost(...args);
  const isCategoryTitleNode = node => Boolean(node?.data?.isVirtual && String(node.data.id).startsWith('category:'));
  function stylePossibleInstitutionNode(...args) { return hierarchyPresentation.stylePossibleInstitutionNode(...args); }
  function parentStatusMark(...args) { return hierarchyPresentation.parentStatusMark(...args); }
  function stepRenamedFrom(...args) { return hierarchyPresentation.stepRenamedFrom(...args); }
  function appendRowChangeChars(...args) { return hierarchyPresentation.appendRowChangeChars(...args); }
  function appendNodeChangeIndicator(...args) { return hierarchyPresentation.appendNodeChangeIndicator(...args); }
  function hierarchyChangeIndicatorGeometry(...args) { return hierarchyPresentation.hierarchyChangeIndicatorGeometry(...args); }
  function hierarchyTemplates(...args) { return hierarchyPresentation.hierarchyTemplates(...args); }
  function hideHierarchyChangeHover(...args) { return hierarchyPresentation.hideHierarchyChangeHover(...args); }
  function renderHierarchyNodeLayer(...args) { return hierarchyNodeRenderer.render(...args); }
  let queryVisibleCache = { query: null, edges: null, snapshot: null, category: null, selectedId: null, visibleIds: null };
  function resolveCompareGhostParents(ghost, snapIds, category) {
    const idx = data.index();
    const entityMap = idx.entityMap;
    const collectives = idx.collectiveEntityIds;
    const seats = idx.seatEntityIds;
    return (ghost.baseParents || []).filter((pid) => {
      if (!snapIds.has(pid) || collectives.has(pid) || seats.has(pid)) return false;
      const parent = entityMap.get(pid);
      if (!parent || parent.type !== "机构") return false;
      return (parent.category || "中央机构") === category;
    });
  }
  function resolveQueryVisibleIds(query, edges, snapshot, category, currentSelectedId = null) {
    if (!query?.active || query.displayMode !== "filter") return null;
    if (
      queryVisibleCache.query === query
      && queryVisibleCache.edges === edges
      && queryVisibleCache.snapshot === snapshot
      && queryVisibleCache.category === category
      && queryVisibleCache.selectedId === currentSelectedId
    ) {
      return queryVisibleCache.visibleIds;
    }
    // 仅看命中模式：严格保留命中机构、当前选中实体、双年对照裁撤虚影及其真实上级祖先骨架，不伪造任何父子边
    const parentsByChild = new Map();
    for (const edge of edges || []) {
      if (!parentsByChild.has(edge.child)) parentsByChild.set(edge.child, []);
      parentsByChild.get(edge.child).push(edge.parent);
    }
    const keepVisible = new Set();
    const stack = [...(query.snapshotMatchedEntityIds || [])];
    const snapIds = snapshot?.entityIds || new Set();
    if (currentSelectedId != null) {
      const selectedEntity = data.index().entityMap.get(currentSelectedId);
      if (selectedEntity?.type === "机构" && snapIds.has(currentSelectedId)) {
        stack.push(currentSelectedId);
      } else if (selectedEntity && selectedEntity.type !== "机构") {
        const aff = (snapshot?.staffEdges || []).find((edge) => edge.official === currentSelectedId && snapIds.has(edge.org));
        if (aff) stack.push(aff.org);
      }
    }
    if (query.compare?.active && query.compare.visibleRemovedGhosts?.length) {
      for (const ghost of query.compare.visibleRemovedGhosts) {
        keepVisible.add(ghost.id);
        for (const parentId of resolveCompareGhostParents(ghost, snapIds, category)) {
          stack.push(parentId);
        }
      }
    }
    while (stack.length) {
      const id = stack.pop();
      if (keepVisible.has(id)) continue;
      keepVisible.add(id);
      for (const parentId of parentsByChild.get(id) || []) {
        if (!keepVisible.has(parentId)) stack.push(parentId);
      }
    }
    queryVisibleCache = { query, edges, snapshot, category, selectedId: currentSelectedId, visibleIds: keepVisible };
    return keepVisible;
  }
const hierarchyModel = createHierarchyModel({
  getData: () => data.read(),
  getIndex: () => ({ entityMap: data.index().entityMap, collectiveEntityIds: data.index().collectiveEntityIds, seatEntityIds: data.index().seatEntityIds, institutionGroupNames: data.index().institutionGroupNames }),
  getSnapshot: () => data.snapshot(), getEdges: () => data.edges(),
  getSelection: () => {
    const query = dynamicQuery?.();
    const stepVisibleIds = steps().controller.state.visibleIds;
    const queryVisibleIds = stepVisibleIds
      ? null
      : resolveQueryVisibleIds(query, data.edges(), data.snapshot(), selectedCategory.value, selectedId.value);
    return { category: selectedCategory.value, viewMode: viewMode.value,
      selectedId: selectedId.value, observedId: observedEntityId(), year: data.year(),
      rowCollapseEnabled: rowCollapseEnabled.value, showVirtualNodes: showVirtualNodes.value,
      stepReveal: stepReveal.value, visibleEntityIds: stepVisibleIds || queryVisibleIds,
      queryMatchedIds: query?.active ? query.snapshotMatchedEntityIds : null };
  },
  getChangeTimeline: () => data.timeline(), getGhostPlan: () => steps().controller.state.ghostPlan, ghostTreeNode,
  onYearExpanded: () => { hierarchyPan.x = 0; hierarchyPan.y = 0; },
});
const { expansion: hierarchyExpansion, rows: hierarchyRows } = hierarchyModel;
const { entityActive, hierarchyEdgesForView, hierarchyEdgeIndexForView, childrenFor, compareInstitutionIds, entityCategory, hierarchyRootEntities, categoryFocus, hierarchySubtreeIds } = hierarchyModel.queries;
const { buildRowCollapse, addRowCollapseGhosts, rowExistenceState, collapseRowChildren } = hierarchyRows;
const { hierarchyTreeData, categoryForestData, expandAllChangedBranches } = hierarchyModel;



const { renderRowRunNode, renderRowRunClose, appendOpenRunRails } = createCollapsedRows({
  onExpand(data) {
    hierarchyExpansion.pendingYearExpansion = null;
    hierarchyRows.state.openRuns.add(data.runKey);
    const parentKey = data.runKey.split("|")[0];
    if (parentKey.startsWith("institution-group:") && !hierarchyExpansion.expandedInstitutionGroupIds.includes(parentKey)) {
      hierarchyExpansion.expandedInstitutionGroupIds.push(parentKey);
      hierarchyExpansion.lastExpandedInstitutionGroupId = parentKey;
    }
    actions.refresh();
  },
  onCollapse(data) { hierarchyRows.state.openRuns.delete(data.runKey); actions.refresh(); },
});

const hierarchyPresentation = createHierarchyPresentation({
  getState: () => ({ selectionActive: timelineSelectionActive.value, range: selectedRange.value,
    anchorId: intraYearAnchorId.value, observedId: observedEntityId(), mode: viewMode.value,
    snapshot: data.snapshot(), step: stepReveal.value }),
  getSvg: () => actions.getSvg(),
  getChangeSummary: actions.changeSummary, isRenamedObserved, titleOf: actions.titleOf, onJump: actions.jump,
  getHoverPayload: actions.hoverPayload, hasMoveArrow: id => ghostIdsWithMoveArrow.has(id),
});
const { styleGhostNode, appendParentStatusMark, appendRenameMark, appendStepChangeFrame,
  moveArrows, appendGhostMoveArrows, ensureGhostMoveArrowhead,
  hierarchyChangeHover, hierarchyHoverCard } = hierarchyPresentation;

const nodeSelectionController = createNodeSelectionController({
  expansion: hierarchyExpansion, getOpenRuns: () => hierarchyRows.state.openRuns, subtreeIds: hierarchySubtreeIds,
  actions: {
    prepareVirtual: data => { hierarchyReturnNotice.value = null; changeTrackGroup.value = null; hierarchyPan.focusId = data.id; },
    prepareClick: () => { steps().controller.state.base = null; hierarchySelectedLink.value = null; stripSelectedRelation.value = null; },
    selectEntity: data => {
      hierarchyReturnNotice.value = null; actions.resetDetailScroll(); composition().inline.scrollOffset = 0;
      hierarchyPan.focusId = data.id; changeTrackGroup.value = null; expandedDetailId.value = null;
      inlineDetailOfficialId.value = null; selectedId.value = data.id;
    },
    inspectGhost: nodeData => {
      ghostDetailSelection.value = { id: nodeData.ghostOf, moment: data.snapshot()?.moment };
      selectedId.value = nodeData.ghostOf; changeTrackGroup.value = null; hierarchyReturnNotice.value = null;
      actions.resetDetailScroll(); actions.refresh();
    },
    revealBranch: (...args) => steps().controller.revealManualBranch(...args),
    refresh: actions.refresh,
    flushPending: flushPendingNodeClick, queueGhost: queueGhostNodeClick,
  },
});

const hierarchyNodeRenderer = createHierarchyNodeLayerRenderer({
  readState: () => {
    const query = dynamicQuery?.();
    return { selectedId: selectedId.value, previewId: layout().previewId,
      titleColor: VIRTUAL_TITLE_TEXT, relationSelected: Boolean(hierarchySelectedLink.value || stripSelectedRelation.value),
      stepMarks: stepRevealMarks(),
      queryActive: Boolean(query?.active),
      queryDisplayMode: query?.displayMode || "filter",
      queryMatchedIds: query?.active ? query.snapshotMatchedEntityIds : null,
      queryExcludedIds: query?.active ? query.excludedByEpistemicIds : null,
      queryDiffMap: query?.compare?.active ? query.compare.diffByEntityId : null,
      queryCompareYears: query?.compare?.active ? [query.compare.baseYear, query.compare.targetYear] : null };
  },
  readNode: (node, state) => {
    const { id, isVirtual, isGhost, ghostOf } = node.data;
    const isExpanded = node.data.isInstitutionGroup ? hierarchyExpansion.expandedInstitutionGroupIds.includes(id)
      : isVirtual ? !hierarchyExpansion.collapsedHierarchyIds.has(id) : hierarchyExpansion.expandedHierarchyPath.includes(id);
    const highlighted = !isVirtual && id === jumpHighlightId.value && selectedId.value === jumpHighlightId.value;
    const isRealEntity = !isVirtual && !isGhost && !node.data.isRun && !node.data.isRunClose;
    const queryMatched = Boolean(state.queryActive && isRealEntity && state.queryMatchedIds?.has(id));
    const queryExcluded = Boolean(state.queryActive && isRealEntity && !queryMatched && state.queryExcludedIds?.has(id));
    const queryDiff = queryMatched && state.queryDiffMap ? (state.queryDiffMap.get(id) || null) : null;
    const runHasMatched = Boolean(node.data.isRun && !node.data.isRunClose
      && (node.data.memberEntityIds || []).some((memberId) => state.queryMatchedIds?.has(memberId)));
    const unmatchedReal = Boolean(state.queryActive && isRealEntity && !queryMatched && !queryExcluded && id !== selectedId.value);
    // 仅命中模式下，留在树里的未命中实节点是存续上级骨架，保持清晰墨色，避免和「裁撤」虚影混淆；高亮模式才淡化背景同级。
    const queryAncestor = Boolean(unmatchedReal && state.queryDisplayMode === "filter");
    const queryDimmed = Boolean(
      state.queryActive
      && (
        (unmatchedReal && state.queryDisplayMode !== "filter")
        || (node.data.isRun && !node.data.isRunClose && !runHasMatched)
        || node.data.isRunClose
      ),
    );
    return { skip: isCategoryTitleNode(node), selected: id === selectedId.value,
      observed: id === observedNodeId() || (!isGhost && isRenamedObserved(id)), ghostObserved: ghostOf === observedEntityId(),
      stepMark: state.stepMarks.get(id), parentStatus: !isGhost && !isVirtual ? parentStatusMark(id) : null,
      renamedFromId: !isGhost && !isVirtual ? stepRenamedFrom(id) : null,
      jumpPulsing: highlighted ? performance.now() - layout().highlightStartedAt < JUMP_HIGHLIGHT_PULSE_MS : null,
      compositionAvailable: !isGhost && !node.data.isRun && !node.data.isRunClose && !isCategoryTitleNode(node) && composition().inline.inlineCompositionGeometry(id).staff.length > 0,
      isExpanded,
      queryMatched,
      queryExcluded,
      queryAncestor,
      queryDimmed,
      queryDiffKind: queryDiff?.kind || null,
      queryDiffDetail: queryDiff,
      queryCompareYears: state.queryCompareYears,
    };
  },
  runs: { node: renderRowRunNode, close: renderRowRunClose },
  marks: { step: appendStepChangeFrame, possible: stylePossibleInstitutionNode, parent: appendParentStatusMark,
    rename: appendRenameMark, rowChanges: appendRowChangeChars, ghost: styleGhostNode, indicator: appendNodeChangeIndicator },
  selection: nodeSelectionController,
  onOpenComposition: id => {
    actions.resetDetailScroll(); inlineDetailField.value = 'duty'; composition().inline.scrollOffset = 0;
    expandedDetailId.value = id; inlineDetailOfficialId.value = null; actions.refresh();
  },
});

const hierarchyRenderer = createHierarchyRenderer({
  getTemplates: hierarchyTemplates, isHidden: () => layout().hidden, beforeRender: hideHierarchyChangeHover, pan: hierarchyPan,
  prepareForest: () => {
    hierarchyRows.state.current = buildRowCollapse();
    steps().controller.state.ghostPlan = stepGhostPlan();
    addRowCollapseGhosts(steps().controller.state.ghostPlan);
    addObservedAbsentGhost(steps().controller.state.ghostPlan, data.snapshot());
    removeWithdrawnGhostPositions(steps().controller.state.ghostPlan);
    const query = dynamicQuery?.();
    if (query?.active && query.compare?.active && query.compare.visibleRemovedGhosts?.length) {
      const plan = steps().controller.state.ghostPlan;
      const snapIds = data.snapshot()?.entityIds || new Set();
      const cat = selectedCategory.value;
      for (const ghost of query.compare.visibleRemovedGhosts) {
        if (ghost.category !== cat || snapIds.has(ghost.id)) continue;
        const survivingParents = resolveCompareGhostParents(ghost, snapIds, cat);
        if (survivingParents.length) {
          for (const pid of survivingParents) {
            if (!plan.childGhosts.has(pid)) plan.childGhosts.set(pid, []);
            if (!plan.childGhosts.get(pid).some((item) => item.id === ghost.id)) {
              plan.childGhosts.get(pid).push({ id: ghost.id, tag: "裁撤" });
            }
          }
        } else if (!plan.rootGhosts.has(ghost.id)) {
          plan.rootGhosts.set(ghost.id, "裁撤");
        }
      }
    }
    return categoryForestData(selectedCategory.value);
  },
  orderForest: actions.orderForest, onMoveGhostIds: ids => { ghostIdsWithMoveArrow = ids; },
  compositionGeometry: id => id === expandedDetailId.value || composition().model.stepCompositionOfficials(id).size ? composition().inline.inlineCompositionGeometry(id) : null,
  indicatorGeometry: hierarchyChangeIndicatorGeometry, renderNodes: renderHierarchyNodeLayer,
  readFrame: () => {
    const snapshot = data.snapshot();
    const relationRows = new Map((data.read().timelineRelations || []).map(row => [String(row.id), row]));
    const edges = new Map((snapshot?.hierarchyEdges || []).map(edge => [`${edge.parent}:${edge.child}`, edge]));
    return { expandedDetailId: expandedDetailId.value, bracketColor: VIRTUAL_GROUP_BRACKET,
      snapshot, hierarchyEdges: hierarchyEdgesForView(),
      layout: {
        ...layout(),
        showVirtualNodes: showVirtualNodes.value,
        INLINE_DETAIL_BOUNDS, INSTITUTION_BRANCH_GAP, ROW_RUN_CLOSE_WIDTH, NODE_VIEWPORT_OUTSET,
      },
      readLink: relation => {
        const edge = relation ? edges.get(`${relation.sourceId}:${relation.targetId}`) : null;
        return { edge, encoding: edge ? hierarchyTimeEncoding(edge, data.index().timepointRowById, relationRows, data.index().entityMap, snapshot?.moment) : null,
          selected: relation && hierarchySelectedLink.value?.parentId === relation.sourceId && hierarchySelectedLink.value?.childId === relation.targetId };
      },
    };
  },
  decorations: { linkHit: actions.linkHit, runRails: appendOpenRunRails,
    arrowhead: ensureGhostMoveArrowhead, moveArrows: appendGhostMoveArrows,
    inlineCard: (svg, layer, template, geometry, nodeData) => composition().inline.renderInlineDetailCard(svg, layer, template, geometry,
      data.index().entityMap.get(nodeData.ghostOf ?? nodeData.id), nodeData),
  },
});
  return { model: hierarchyModel, pan: hierarchyPan, presentation: hierarchyPresentation,
    runs: { renderRowRunNode, renderRowRunClose, appendOpenRunRails }, selection: nodeSelectionController, nodes: hierarchyNodeRenderer, renderer: hierarchyRenderer,
    render: hierarchyRenderer.render };
}
