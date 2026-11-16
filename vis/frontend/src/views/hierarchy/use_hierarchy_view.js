import { collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle, nodeChangeIndicatorItems, nodeChangeIndicatorLayout } from "../../layout/hierarchy_motion.js";
import { CATEGORY_NAMES, createInstitutionGlyphs } from "../../design/tokens.js";
import { groupInstitutionRootIds, institutionGroupId, createHierarchyForest, hierarchyTimeEncoding, expansionAfterLayout, institutionGroupsAfterLayout } from "../../domain/hierarchy_model.js";
import { createHierarchyQueries } from "../../domain/hierarchy_queries.js";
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
    const keep = new Set([...state.cache.chars.keys(), ...expansion.expandedHierarchyPath,
      getSelection().selectedId, getSelection().observedId, expansion.lastExpandedHierarchyId].filter((id) => id != null));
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
    if (snapshot?.weakPresumedEntityIds?.has(entityId)) return "weak";
    if (snapshot?.presumedEntityIds?.has(entityId)) return "presumed";
    if (snapshot?.possibleEntityIds?.has(entityId)) return "possible";
    return "certain";
  }

  function collapseRowChildren(parentKey, nodes, parentId = null, { force = false } = {}) {
    if (!state.current && !force) return nodes;
    // 先按确定性分段（确定、推定、可能、弱推定，从左到右）；段内无变化的在前、合成一格，
    // 有变化的与路径上的在后，各按归入该上级的先后。当年撤去的虚影排在“确定”段内。
    const stateOf = (node) => (node.isGhost || node.isVirtual ? "certain" : rowExistenceState(node.id));
    const joinOf = (node) => {
      const id = node.isGhost ? node.ghostOf : node.id;
      return typeof id === "number" ? joinYearUnder(getChangeTimeline()?.get(id), parentId, state.current?.year ?? getSelection().year) : -Infinity;
    };
    const isKept = (node) => node.isGhost || node.isVirtual || node.isRun
      || state.current?.keep.has(node.id) || node.id === getSelection().selectedId || node.id === getSelection().observedId
      || Boolean(node.children?.length);
    const ordered = orderRow(nodes, { stateOf, joinOf, isKept });
    // 已点开的段：给其中各机构记下段键，供在段首放“收起”小牌。
    for (const item of collapseRuns(ordered, isKept, { minRun: 1, parentKey: String(parentKey), groupOf: stateOf })) {
      if (item.isRun && state.openRuns.has(item.key)) item.members.forEach((member) => { member.openRunKey = item.key; });
    }
    // 每一行都按变化收起，整行无事也收成一格，点开就地铺回；合并格不跨确定性分段。
    // 无变化的不论几个都合并（一个也成格），只留有变化的与当前路径上的机构单独画出。
    // 点开的段在原合并格的位置留一块窄牌“收起”，铺回的机构紧随其后，点它合回一格。
    const closed = new Set();
    return collapseRuns(ordered, isKept, {
      minRun: 1,
      parentKey: String(parentKey),
      isOpen: (key) => state.openRuns.has(key),
      groupOf: stateOf,
    }).flatMap((item) => {
      const key = item.openRunKey;
      if (item.isRun || !key || !state.openRuns.has(key) || closed.has(key)) return [item];
      closed.add(key);
      return [{
        id: `runclose:${key}`,
        isRun: true,
        isRunClose: true,
        runKey: key,
        title: "收起",
        memberTitles: [],
        memberStates: [stateOf(item)],
        childCount: 0,
        hiddenCount: 0,
        children: [],
      }, item];
    }).map((item) => (item.isRun && !item.isRunClose ? {
      id: `run:${item.key}`,
      isRun: true,
      runKey: item.key,
      title: runTitle(item.members[0].title, item.members.length),
      memberEntityIds: item.members.map((member) => member.id),
      memberTitles: item.members.map((member) => member.title),
      memberStates: item.members.map((member) => rowExistenceState(member.id)),
      childCount: 0,
      hiddenCount: 0,
      children: [],
    } : item));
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
  // 推定存在（最后一条记载之后）画实线框并按推定强弱淡化；虚线框只表示记载时间不精确的“可能存在”。
  const presumed = Boolean(snapshot?.presumedEntityIds?.has(entityId));
  const weakPresumed = presumed && Boolean(snapshot?.weakPresumedEntityIds?.has(entityId));
  const possible = !presumed && Boolean(snapshot?.possibleEntityIds?.has(entityId));
  nodeGroup.classList.toggle("is-possible-entity", possible);
  nodeGroup.classList.toggle("is-presumed-entity", presumed && !weakPresumed);
  nodeGroup.classList.toggle("is-weak-presumed-entity", weakPresumed);
  if (possible) nodeGroup.dataset.existence = "possible";
  else delete nodeGroup.dataset.existence;
  const spine = label?.parentElement;
  spine?.querySelectorAll("polygon.cls-25, g.cls-81 > polygon.cls-33")
    .forEach(outline => outline.classList.toggle("possible-existence-outline", possible));
}

function parentStatusMark(entityId) {
  const snapshot = getState().snapshot;
  if (snapshot?.independentIds?.has(entityId)) return "independent";
  if (snapshot?.unparentedIds?.has(entityId)) return "unparented";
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
export function useHierarchyView({ data, state, layout, composition, steps, observation, actions }) {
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
const hierarchyModel = createHierarchyModel({
  getData: () => data.read(),
  getIndex: () => ({ entityMap: data.index().entityMap, collectiveEntityIds: data.index().collectiveEntityIds, seatEntityIds: data.index().seatEntityIds, institutionGroupNames: data.index().institutionGroupNames }),
  getSnapshot: () => data.snapshot(), getEdges: () => data.edges(),
  getSelection: () => ({ category: selectedCategory.value, viewMode: viewMode.value,
    selectedId: selectedId.value, observedId: observedEntityId(), year: data.year(),
    rowCollapseEnabled: rowCollapseEnabled.value, showVirtualNodes: showVirtualNodes.value,
    stepReveal: stepReveal.value, visibleEntityIds: steps().controller.state.visibleIds }),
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


function renderExpansionCandidate() {
  hierarchyExpansion.expandedHierarchyPath = expansionAfterLayout({
    candidateIds: hierarchyExpansion.expandedHierarchyPath,
  });
  actions.refresh();
}

function renderInstitutionGroupCandidate() {
  hierarchyExpansion.expandedInstitutionGroupIds = institutionGroupsAfterLayout({
    candidateIds: hierarchyExpansion.expandedInstitutionGroupIds,
  });
  actions.refresh();
}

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
    revealBranch: (...args) => steps().controller.revealManualBranch(...args), renderGroupCandidate: renderInstitutionGroupCandidate,
    renderExpansionCandidate, refresh: actions.refresh,
    flushPending: flushPendingNodeClick, queueGhost: queueGhostNodeClick,
  },
});

const hierarchyNodeRenderer = createHierarchyNodeLayerRenderer({
  readState: () => ({ selectedId: selectedId.value, previewId: layout().previewId,
    titleColor: VIRTUAL_TITLE_TEXT, relationSelected: Boolean(hierarchySelectedLink.value || stripSelectedRelation.value), stepMarks: stepRevealMarks() }),
  readNode: (node, state) => {
    const { id, isVirtual, isGhost, ghostOf } = node.data;
    const isExpanded = node.data.isInstitutionGroup ? hierarchyExpansion.expandedInstitutionGroupIds.includes(id)
      : isVirtual ? !hierarchyExpansion.collapsedHierarchyIds.has(id) : hierarchyExpansion.expandedHierarchyPath.includes(id);
    const highlighted = !isVirtual && id === jumpHighlightId.value && selectedId.value === jumpHighlightId.value;
    return { skip: isCategoryTitleNode(node), selected: id === selectedId.value,
      observed: id === observedNodeId() || (!isGhost && isRenamedObserved(id)), ghostObserved: ghostOf === observedEntityId(),
      stepMark: state.stepMarks.get(id), parentStatus: !isGhost && !isVirtual ? parentStatusMark(id) : null,
      renamedFromId: !isGhost && !isVirtual ? stepRenamedFrom(id) : null,
      jumpPulsing: highlighted ? performance.now() - layout().highlightStartedAt < JUMP_HIGHLIGHT_PULSE_MS : null,
      compositionAvailable: !isGhost && !node.data.isRun && !node.data.isRunClose && !isCategoryTitleNode(node) && composition().inline.inlineCompositionGeometry(id).staff.length > 0,
      isExpanded,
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
    return categoryForestData(selectedCategory.value);
  },
  orderForest: actions.orderForest, onMoveGhostIds: ids => { ghostIdsWithMoveArrow = ids; },
  compositionGeometry: id => id === expandedDetailId.value || composition().model.stepCompositionOfficials(id).size ? composition().inline.inlineCompositionGeometry(id) : null,
  indicatorGeometry: hierarchyChangeIndicatorGeometry, renderNodes: renderHierarchyNodeLayer,
  readFrame: () => {
    const relationRows = new Map((data.read().timelineRelations || []).map(row => [String(row.id), row]));
    const edges = new Map((data.snapshot()?.hierarchyEdges || []).map(edge => [`${edge.parent}:${edge.child}`, edge]));
    return { expandedDetailId: expandedDetailId.value, bracketColor: VIRTUAL_GROUP_BRACKET,
      layout: {
        ...layout(),
        expandedInstitutionGroupIds: hierarchyExpansion.expandedInstitutionGroupIds, expandedHierarchyPath: hierarchyExpansion.expandedHierarchyPath,
        showVirtualNodes: showVirtualNodes.value,
        INLINE_DETAIL_BOUNDS, INSTITUTION_BRANCH_GAP, ROW_RUN_CLOSE_WIDTH, NODE_VIEWPORT_OUTSET,
      },
      readLink: relation => {
        const edge = relation ? edges.get(`${relation.sourceId}:${relation.targetId}`) : null;
        return { edge, encoding: edge ? hierarchyTimeEncoding(edge, data.index().timepointRowById, relationRows, data.index().entityMap, data.snapshot()?.moment) : null,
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
    renderExpansionCandidate, renderInstitutionGroupCandidate,
    render: hierarchyRenderer.render };
}
