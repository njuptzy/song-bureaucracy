/**
 * 层级视图视觉呈现协调器：统一管理机构字形模板、存续确定性线型样式、观察角标局部刷新与变化悬停卡延迟显隐。
 */
import { ref, nextTick } from 'vue';
import { createInstitutionGlyphs } from '../../design/glyphs/institution.js';
import { nodeChangeIndicatorItems, nodeChangeIndicatorLayout } from '../../layout/node_change_indicator.js';
import { drawNodeChangeIndicator } from './change_indicator.js';
import { createNodeMarks } from './node_marks.js';
import { createMoveArrows } from './move_arrows.js';
import { createHoverCard } from './hover_card.js';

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
