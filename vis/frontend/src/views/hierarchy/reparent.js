import { t } from "../../text/dict.js";
import { buildHierarchyReparentProposal } from "../../domain/hierarchy_model.js";
import { captureReparentLayout, animateReparentLayout } from "../../layout/hierarchy_motion.js";
import { svgMatrixInDesign } from "../../stage/geometry.js";

/**
 * 层级视图拖拽调整上下级关系交互控制器：管理指针拖拽轨迹、目标父机构碰撞命中与改隶提案生成。
 */

/**
 * 生成层级改隶提案的稳定三元唯一键（`childId:parentId:relationId`）。
 * @param {{ childId: number, parentId: number, relationId: number }|null} proposal 改隶提案对象
 * @returns {string} 提案唯一键字符串
 */
export const reparentProposalKey = proposal => proposal ? `${proposal.childId}:${proposal.parentId}:${proposal.relationId}` : '';

/** Pointer transaction only; all historical validity is delegated to the existing proposal builder. */
export function createHierarchyReparentDrag({ getModel, getEntity, getStage, getMount,
  onBeforeDrag = () => {}, onProposal = () => {}, onDragState = () => {},
  onLabel = () => {}, onApply = () => {},
  buildProposal = buildHierarchyReparentProposal, captureLayout = captureReparentLayout, browser = globalThis.window, doc = globalThis.document,
} = {}) {
  let cancelDrag = null, suppressClickUntil = 0, disposed = false;
  function candidate(childId, parentId, relationId) {
    const { data, snapshot } = getModel();
    return buildProposal(data, snapshot, Number(childId), Number(parentId),
      relationId ? { relationId: Number(relationId) } : {});
  }
  function propose(parentId, relationId, childId = getModel().selectedId) {
    if (disposed) return;
    try {
      const proposal = candidate(childId, parentId, relationId);
      onProposal({ proposal });
      return proposal;
    } catch (reason) {
      onProposal({ error: reason.message, candidates: reason.candidates || [], childId, parentId });
    }
  }
  function guardClick(event) {
    if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation(); }
  }
function start(event) {
  if (disposed) return;
  const model = getModel();
  if (!model.enabled || model.viewMode !== "hierarchy" || event.button !== 0) return;
  const node = event.target.closest?.(".dynamic-tree-node[data-entity-id]");
  const id = Number(node?.dataset.entityId);
  if (!id || id !== model.selectedId || getEntity(id)?.type !== "机构") return;
  if (event.target.closest?.(".node-change-indicator, .composition-detail-button")) return;
  event.preventDefault(); event.stopPropagation();
  onBeforeDrag();
  cancelDrag?.();
  let moved = false, target = null, frame = null, landingFrame = null, avatar = null;
  let delta = { x: 0, y: 0 }, lastEvent = event, targetProposal = null;
  const svg = node.ownerSVGElement;
  const source = node.classList.contains("inline-design-detail")
    ? node.querySelector("polygon")?.parentElement || node : node;
  const stage = getStage();
  const matrix = svgMatrixInDesign(source, svg, { styleOf: browser.getComputedStyle });
  const origin = stage?.clientToDesign({ x: event.clientX, y: event.clientY });
  if (!matrix || !origin) return;
  const matrixText = `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`;
  const originalOpacity = source.style.opacity;
  const proposals = new Map();
  const clearTarget = () => {
    target?.classList.remove("hierarchy-drop-target", "hierarchy-drop-invalid");
    target = null; targetProposal = null;
  };
  const placeAvatar = (point) => avatar?.setAttribute("transform", `translate(${point.x} ${point.y}) ${matrixText}`);
  const detach = () => {
    browser.removeEventListener("pointermove", move, true);
    browser.removeEventListener("pointerup", up, true);
    browser.removeEventListener("pointercancel", cancel, true);
    browser.removeEventListener("keydown", key, true);
    browser.removeEventListener("blur", cancel);
  };
  const cleanup = () => {
    detach();
    if (frame != null) browser.cancelAnimationFrame(frame);
    if (landingFrame != null) browser.cancelAnimationFrame(landingFrame);
    avatar?.remove();
    source.style.opacity = originalOpacity;
    clearTarget(); onLabel("");
    onDragState(false);
    cancelDrag = null;
  };
  const draw = () => {
    frame = null;
    const e = lastEvent;
    const point = stage.clientToDesign({ x: e.clientX, y: e.clientY });
    if (!point) return;
    delta = { x: point.x - origin.x, y: point.y - origin.y };
    placeAvatar(delta);
    const nextTarget = doc.elementsFromPoint(e.clientX, e.clientY)
      .map(el => el.closest?.(".dynamic-tree-node[data-entity-id]"))
      .find(el => el && getMount()?.contains(el) && Number(el.dataset.entityId) !== id) || null;
    if (nextTarget !== target) {
      clearTarget(); target = nextTarget;
      if (target) {
        const parentId = Number(target.dataset.entityId);
        if (!proposals.has(parentId)) {
          try { proposals.set(parentId, { proposal: candidate(id, parentId) }); }
          catch (error) { proposals.set(parentId, { error }); }
        }
        targetProposal = proposals.get(parentId);
        target.classList.add(targetProposal.proposal ? "hierarchy-drop-target" : "hierarchy-drop-invalid");
      }
    }
    const label = targetProposal?.proposal
      ? t('host.hierarchy.drop', {title:targetProposal.proposal.parentTitle})
      : targetProposal?.error?.message || t('host.reparent.drop_on_the_new_parent_or_press_esc_to_cancel');
    onLabel(label, { left: `${Math.min(e.clientX + 18, browser.innerWidth - 280)}px`, top: `${Math.min(e.clientY + 18, browser.innerHeight - 80)}px` });
  };
  const settle = (destination) => {
    detach();
    if (frame != null) { browser.cancelAnimationFrame(frame); frame = null; }
    onLabel("");
    const from = { ...delta }, start = browser.performance.now();
    const duration = browser.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 240;
    const tick = (now) => {
      const progress = duration ? Math.min(1, (now - start) / duration) : 1;
      const eased = 1 - (1 - progress) ** 3;
      placeAvatar({ x: from.x + (destination.x - from.x) * eased, y: from.y + (destination.y - from.y) * eased });
      if (progress < 1) landingFrame = browser.requestAnimationFrame(tick);
      else cleanup();
    };
    landingFrame = browser.requestAnimationFrame(tick);
  };
  const move = (e) => {
    if (e.pointerId !== event.pointerId) return;
    moved ||= Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 5;
    if (!moved) return;
    e.preventDefault(); e.stopPropagation();
    if (!avatar) {
      onDragState(true);
      avatar = doc.createElementNS("http://www.w3.org/2000/svg", "g");
      avatar.classList.add("hierarchy-drag-avatar");
      avatar.setAttribute("aria-hidden", "true");
      const clone = source.cloneNode(true);
      clone.removeAttribute("transform"); clone.style.visibility = "visible"; clone.style.opacity = "1";
      for (const element of [clone, ...clone.querySelectorAll("*")]) {
        element.removeAttribute("id"); element.removeAttribute("data-entity-id");
        element.removeAttribute("tabindex"); element.style.pointerEvents = "none";
      }
      clone.querySelectorAll(".node-change-indicator").forEach(el => el.remove());
      avatar.appendChild(clone); svg.appendChild(avatar);
      source.style.opacity = "0.25";
    }
    lastEvent = e;
    if (frame == null) frame = browser.requestAnimationFrame(draw);
  };
  const up = (e) => {
    if (e.pointerId !== event.pointerId) return;
    if (!moved) { cleanup(); return; }
    lastEvent = e;
    if (frame != null) { browser.cancelAnimationFrame(frame); frame = null; }
    draw();
    const parentId = Number(target?.dataset.entityId);
    suppressClickUntil = Date.now() + 400;
    e.preventDefault(); e.stopPropagation();
    const proposal = parentId ? propose(parentId, null, id) : null;
    if (proposal) {
      const before = captureLayout(svg);
      const dragged = before.get(String(id));
      const avatarMatrix = avatar && svgMatrixInDesign(avatar, svg, { styleOf: browser.getComputedStyle });
      const screenMatrix = avatarMatrix && stage.designMatrixToClient(avatarMatrix);
      if (dragged && screenMatrix) dragged.matrix = screenMatrix;
      cleanup();
      onApply(proposal, before);
    } else {
      if (!parentId) onProposal( { error: t('host.reparent.no_parent_institution_was_selected_the_node_has_returned_to_its_original_position') });
      settle({ x: 0, y: 0 }, false);
    }
  };
  const cancel = (e) => {
    if (e?.type === "pointercancel" && e.pointerId !== event.pointerId) return;
    suppressClickUntil = Date.now() + 400;
    if (avatar) settle({ x: 0, y: 0 }, false); else cleanup();
  };
  const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
  cancelDrag = cleanup;
  browser.addEventListener("pointermove", move, { capture: true, passive: false });
  browser.addEventListener("pointerup", up, true);
  browser.addEventListener("pointercancel", cancel, true);
  browser.addEventListener("keydown", key, true);
  browser.addEventListener("blur", cancel);
}
  return { start, propose, guardClick, cancel: () => cancelDrag?.(),
    dispose() { disposed = true; cancelDrag?.(); } };
}

/**
 * 层级拖拽改隶实时布局预览模块：在不写库的前提下将提案父节点映射叠加至当前截面边列表。
 */

/**
 * 按当前改隶提案临时替换目标上下级关系的父机构 ID，生成预览边数组。
 * @param {Array<object>} edges 原始层级边数组
 * @param {{ relationId: number, parentId: number }|null} proposal 改隶提案
 * @returns {Array<object>} 叠加预览后的层级边数组
 */
export function previewHierarchyEdges(edges, proposal) {
  return proposal ? edges.map(edge => Number(edge.id) === proposal.relationId
    ? {...edge, parent:proposal.parentId} : edge) : edges;
}
/** Preview state belongs to its own controller and never mutates source relations. */
export function createReparentPreview({proposalRef, expansion, reveal, pan, getSvg, getMode,
  getSnapshot, getEntity, reducedMotion, captureHierarchyExpansion, focusHierarchyContext,
  hierarchySubtreeIds, restoreExpansionKeepingPan, refreshTemplate, onDragState,
  captureLayout = captureReparentLayout, animateLayout = animateReparentLayout}) {
  const state = {base:null,cancelMotion:null};
  function applyReparentLayout(proposal, before = null) {
    const svg = getSvg();
    if (!svg || getMode() !== "hierarchy") return;
    state.cancelMotion?.();
    const previous = before || captureLayout(svg);
    if (!state.base) state.base = {
      expansion: captureHierarchyExpansion(),
      visible: reveal.visibleIds,
    };
    proposalRef.value = proposal;
    // 预览走正式树布局：为新增下级及其整棵子树分配槽位，空间不足则滚动。
    const expanded = captureHierarchyExpansion();
    focusHierarchyContext(getEntity(proposal.parentId), true, { expandSelf: true });
    expansion.expandedHierarchyPath = [...new Set([...expanded.expandedHierarchyPath, ...expansion.expandedHierarchyPath])];
    expansion.expandedInstitutionGroupIds = [...new Set([...expanded.expandedInstitutionGroupIds, ...expansion.expandedInstitutionGroupIds])];
    if (reveal.visibleIds) reveal.visibleIds = new Set([...reveal.visibleIds, proposal.childId, proposal.parentId,
      ...hierarchySubtreeIds(proposal.childId)]);
    pan.transitionOverride = { x: pan.x, y: pan.y };
    try { refreshTemplate(); } finally { pan.transitionOverride = null; }
    svg.querySelectorAll(`.dynamic-tree-node[data-entity-id="${proposal.childId}"]`).forEach(node => node.classList.add("hierarchy-drop-preview"));
    onDragState(true);
    state.cancelMotion = animateLayout(svg, previous, {
      childId: proposal.childId, reducedMotion: reducedMotion(),
      movingIds: [proposal.childId, ...hierarchySubtreeIds(proposal.childId)],
      onFinish: () => onDragState(false),
    });
  }

  function clearReparentLayout() {
    if (!proposalRef.value) return;
    state.cancelMotion?.(); state.cancelMotion = null;
    const proposal = proposalRef.value;
    const saved = state.base;
    proposalRef.value = null; state.base = null;
    const savedAsDraft = getSnapshot()?.hierarchyEdges.some(edge => Number(edge.id) === proposal.relationId && edge.parent === proposal.parentId);
    if (saved && !savedAsDraft) {
      restoreExpansionKeepingPan(saved.expansion);
      reveal.visibleIds = saved.visible;
    }
    refreshTemplate();
  }
  function cancelMotion() {state.cancelMotion?.();state.cancelMotion=null;}
  return {state, applyReparentLayout, clearReparentLayout, cancelMotion};
}
