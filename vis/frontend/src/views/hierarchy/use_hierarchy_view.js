/**
 * 机构层级视图组合式总装入口：聚合层级树模型、折叠汇总格、节点呈现、选中/拖拽/键盘控制器与主渲染器。
 */
import { createHierarchyModel } from './model.js';
import { createCollapsedRows, ROW_RUN_CLOSE_WIDTH } from './collapsed_rows.js';
import { createHierarchyPresentation } from './presentation.js';
import { createNodeSelectionController } from './node_selection_controller.js';
import { createHierarchyNodeLayerRenderer } from './renderer_node_layer.js';
import { createHierarchyRenderer, removeWithdrawnGhostPositions } from './renderer.js';
import { INLINE_DETAIL_BOUNDS } from '../../layout/inline_composition.js';
import { NODE_VIEWPORT_OUTSET } from './node_chrome.js';
import { hierarchyTimeEncoding } from '../../domain/hierarchy_time_encoding.js';
import { expansionAfterLayout, institutionGroupsAfterLayout } from '../../domain/hierarchy_expansion.js';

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
