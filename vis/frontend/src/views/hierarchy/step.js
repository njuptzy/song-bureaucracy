import { t } from "../../text/dict.js";
import { diffFocusFacts } from "../../domain/transition_model.js";
import { resolveHierarchyContext } from "../../domain/hierarchy_model.js";
import * as d3 from "d3";
import { svgElement } from "../../design/tokens.js";
import { nodeChangeIndicatorAriaLabel } from "../../layout/hierarchy_motion.js";

/**
 * 创建层级分步变化揭示功能的初始空状态容器。
 * @returns {{ base: object|null, visibleIds: Set<number>|null, ghostPlan: object|null }} 初始步进状态
 */
export function createStepRevealState() { return {base: null, visibleIds: null, ghostPlan: null}; }

/** Owns temporary change-reveal state; UI refs remain in the canvas store. */
export function createStepController({refs, expansion, composition, getSnapshot, getObservedId,
  factsAt, currentChangeInfo, captureExpansion, clearMoveFocus, childrenFor,
  revealStepChanges, revealObservedGhost, stepRelationInstitutions, state = createStepRevealState()}) {
  function prepareStepReveal(prefix = t('host.hierarchy.previous_step')) {
    const entityId = getObservedId();
    const snapshot = getSnapshot();
    const previousFacts = snapshot && entityId != null ? factsAt(snapshot, entityId) : null;
    refs.navigation.value = null;
    return () => {
      const next = getSnapshot();
      const info = previousFacts && next ? {
        changes: diffFocusFacts(previousFacts, factsAt(next, entityId)),
        prefix,
        fromMoment: snapshot.moment,
        toMoment: next.moment,
      } : null;
      applyStepReveal(info);
    };
  }

  function applyStepReveal(info = currentChangeInfo()) {
    refs.ghostSelection.value = null;
    clearMoveFocus();
    if (!state.base) state.base = captureExpansion();
    // 每一步只展示变化及其连接路径，不能把用户原先展开的
    // 无变化分支或上一步的自动展开混入本步。原展开态仅留作退出步进时恢复。
    expansion.expandedHierarchyPath = [];
    expansion.expandedInstitutionGroupIds = [];
    composition.expandedId = null;
    composition.officialId = null;
    expansion.lastExpandedHierarchyId = null;
    expansion.lastExpandedInstitutionGroupId = null;
    // 空差异也保留，避免详情/编制标记回退到目标分段的旧变化。
    refs.reveal.value = info;
    refs.detailsOpen.value = false;
    if (info) revealStepChanges(info.changes);
    revealObservedGhost();
    const changes = info?.changes;
    state.visibleIds = new Set([
      getObservedId(), ...expansion.expandedHierarchyPath,
      ...(changes?.appeared || []), ...(changes?.disappeared || []),
      ...(changes?.childrenAdded || []), ...(changes?.childrenRemoved || []),
      ...(changes?.reparented || []).flatMap(({id, from, to}) => [id, ...from, ...to]),
      ...(changes?.disappearedFrom || []).flatMap(({id, from}) => [id, ...from]),
      ...(changes?.descendantChanges || []).flatMap(({id, from, to}) => [id, ...from, ...to]),
      ...(changes?.descendantStaffChanges || []).map(({org}) => org),
      ...(changes?.relationChanges || []).flatMap(({source, target}) => [source, target]),
      ...stepRelationInstitutions(changes),
    ]);
  }

  function settleStepReveal() {
    refs.ghostSelection.value = null;
    clearMoveFocus();
    state.base = null;
    state.visibleIds = null;
    refs.reveal.value = null;
  }

  function revealManualBranch(nodeData) {
    if (!state.visibleIds) return;
    // 自动只展开变化；用户明确展开的分支允许浏览完整成员，但不清除变化标记。
    const ids = nodeData.isVirtual ? nodeData.memberEntityIds || []
      : [...childrenFor(nodeData.id).map(edge => edge.child),
        ...(state.ghostPlan?.childGhosts?.get(nodeData.id) || []).map(ghost => ghost.id)];
    for (const id of ids) state.visibleIds.add(id);
    state.base = null;
  }
  return { state, prepareStepReveal, applyStepReveal, settleStepReveal, revealManualBranch };
}

/** Applies change targets to existing hierarchy expansion, without replacing its layout. */
export function createStepExpansion({expansion, getSnapshot, getObservedId, getIndex, getCategory,
  getEdges, focusContext, ghostPlacement, setPanFocus, composition}) {
  const entityCategory = entity => entity.category || "中央机构";
  function stepRelationInstitutions(changes) {
    const endpoints = new Set((changes?.relationChanges || []).flatMap(item => [item.source, item.target]));
    return [...new Set((getSnapshot()?.staffEdges || [])
      .filter(edge => endpoints.has(edge.official)).map(edge => edge.org))];
  }

  function revealObservedGhost() {
    const placement = ghostPlacement(getSnapshot());
    if (!placement) return;
    const entity = getIndex().entityMap.get(placement.id);
    const parent = getIndex().entityMap.get(placement.parent);
    const previousPath = expansion.expandedHierarchyPath;
    const previousGroups = expansion.expandedInstitutionGroupIds;
    if (parent) {
      focusContext(parent, true);
      expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, parent.id])];
    } else if (entity) {
      focusContext(entity, true);
    }
    expansion.expandedHierarchyPath = [...new Set([...previousPath, ...expansion.expandedHierarchyPath])];
    expansion.expandedInstitutionGroupIds = [...new Set([...previousGroups, ...expansion.expandedInstitutionGroupIds])];
    expansion.collapsedHierarchyIds.delete(`category:${getCategory()}`);
    setPanFocus(`ghost:${placement.id}`);
  }

  function revealStepChanges(changes) {
    const snapshot = getSnapshot();
    if (!snapshot) return;
    // 关系端点也可能是官职、统称、治所或已撤实体，不能将它们当作
    // 当前根机构定位而打开无关制度组。官职由所属机构定位，缺席实体由虚影揭示。
    const canRevealInstitution = (id) => getIndex().entityMap.get(id)?.type === "机构"
      && snapshot.entityIds.has(id)
      && !getIndex().collectiveEntityIds.has(id)
      && !getIndex().seatEntityIds.has(id);
    // 观察的机构此刻已改名：展开、定位都落到新名（同一机构）上。
    const observed = getIndex().entityMap.get(getObservedId());
    const renamedTo = observed && !snapshot.entityIds.has(observed.id)
      ? [...(snapshot.renamedFrom || [])].find(([, from]) => from === observed.id)?.[0]
      : null;
    const anchor = renamedTo != null ? getIndex().entityMap.get(renamedTo) : observed;
    const anchorPresent = anchor && snapshot.entityIds.has(anchor.id);
    const staffChanged = changes.staffAdded.length || changes.staffRemoved.length || changes.staffChanged.length;
    // 每个变化对象都累积展开路径，不只取第一个后继。跨类别仍由完整明细保留。
    const category = getCategory();
    const paths = new Set(expansion.expandedHierarchyPath);
    const groups = new Set(expansion.expandedInstitutionGroupIds);
    const targets = new Set([
      ...(anchorPresent ? [anchor.id] : []), ...changes.appeared,
      ...(changes.renamed || []).map((item) => item.to),
      ...changes.reparented.flatMap((item) => [item.id, ...item.from, ...item.to]),
      ...changes.childrenAdded, ...changes.childrenRemoved,
      ...changes.disappearedFrom.flatMap((item) => item.from.length ? item.from : [item.id]),
      ...(changes.descendantChanges || []).flatMap((item) => [item.id, ...item.from, ...item.to]),
      ...(changes.descendantStaffChanges || []).map((item) => item.org),
      ...(changes.relationChanges || []).flatMap((item) => [item.source, item.target]),
      ...stepRelationInstitutions(changes),
    ]);
    for (const id of targets) {
      const entity = getIndex().entityMap.get(id);
      if (!canRevealInstitution(id)) continue;
      const context = resolveHierarchyContext(id, getEdges(), getIndex().entityMap);
      if (entityCategory(context.root || entity) !== category) continue;
      focusContext(entity, true);
      expansion.expandedHierarchyPath.forEach((item) => paths.add(item));
      expansion.expandedInstitutionGroupIds.forEach((item) => groups.add(item));
    }
    expansion.expandedHierarchyPath = [...paths];
    expansion.expandedInstitutionGroupIds = [...groups];
    expansion.collapsedHierarchyIds.delete(`category:${category}`);
    for (const { from } of [...changes.disappearedFrom, ...(changes.descendantChanges || [])]) {
      for (const parentId of from.filter(canRevealInstitution)) {
        expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, parentId])];
      }
    }
    // 需要露出的下级：新增的下级、改隶到观察机构名下的机构，以及撤去/移出的下级（以虚影显示）。
    const addedChildren = [
      ...changes.childrenAdded,
      ...changes.reparented.filter((item) => item.to.includes(anchor?.id)).map((item) => item.id),
      ...changes.childrenRemoved,
    ]
      .map((id) => getIndex().entityMap.get(id))
      .filter(Boolean);
    if (anchorPresent) {
      setPanFocus(anchor.id);
      if (addedChildren.length) {
        expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, anchor.id])];
      }
      if (staffChanged) {
        composition.expandedId = anchor.id;
        composition.field = "duty";
        composition.officialId = null;
        // 书脊多时卡片可横向滚动：滚到第一根有变化的书脊（新增、员额变化或撤去虚影），前留一根作参照。
        const changedOfficials = new Set([
          ...changes.staffAdded.map((item) => item.official),
          ...changes.staffChanged.map((item) => item.official),
          ...changes.staffRemoved.map((item) => item.official),
        ]);
        const firstChanged = composition.displayStaffFor(anchor.id).findIndex((edge) => changedOfficials.has(edge.official));
        composition.scrollOffset = Math.max(0, (firstChanged - 1) * composition.barPitch);
      } else if (composition.expandedId === anchor.id) {
        composition.expandedId = null;
      }
      return;
    }
    if (composition.expandedId === anchor?.id) composition.expandedId = null;
  }
  return { stepRelationInstitutions, revealObservedGhost, revealStepChanges };
}

/** Observation identity and delayed ghost clicks have one lifecycle owner. */
export function createObservationController({ observation, selection, getSnapshot, actions,
  setTimer = (fn, ms) => window.setTimeout(fn, ms), clearTimer = id => window.clearTimeout(id) }) {
  let pending = null;
  function entityId() {
    return observation.cleared.value || observation.group.value ? null : observation.anchor.value ?? null;
  }
  function nodeId() { return observation.group.value?.id ?? entityId(); }
  function isRenamed(id) { const observed = entityId(); return observed != null && getSnapshot()?.renamedFrom?.get(id) === observed; }
  function cancelPending() { if (pending) clearTimer(pending.timer); pending = null; }
  function flush() { const run = pending?.run; cancelPending(); run?.(); }
  function observe(node) {
    const id = node.isGhost ? node.ghostOf : node.id;
    const cancelling = node.isVirtual ? nodeId() === node.id : entityId() === id || (!node.isGhost && isRenamed(id));
    actions.settleStep();
    if (cancelling) {
      observation.cleared.value = true; observation.anchor.value = null;
      observation.group.value = null; observation.pinned.value = null;
      actions.refresh(); return;
    }
    observation.cleared.value = false;
    if (node.isVirtual) actions.focusGroup(node);
    else {
      observation.group.value = null; observation.anchor.value = id; selection.id.value = id;
      if (!node.isGhost) selection.moment.value = null;
      else { selection.ghost.value = { id, moment: getSnapshot()?.moment }; actions.revealGhost(); }
    }
    observation.pinned.value = null; actions.refresh();
  }
  function queueGhost(node, inspect) {
    if (pending?.id === node.id) { cancelPending(); observe(node); return; }
    flush();
    const token = { id: node.id, run: inspect, timer: null };
    token.timer = setTimer(() => { if (pending !== token) return; pending = null; inspect(); }, 260);
    pending = token;
  }
  return { entityId, nodeId, isRenamed, observe, queueGhost, flush, cancelPending, dispose: cancelPending };
}

/**
 * 层级节点顶部历年变化类型彩色圆点角标绘制模块。
 */

/**
 * 在机构层级节点顶部绘制当年变化指示圆点及点击跳转热区（即使展开内嵌编制卡也保持独立可见）。
 * @param {SVGGElement} nodeGroup 机构节点根 `<g>`
 * @param {object} node D3 层级节点对象
 * @param {object} hitBounds 节点命中包围盒
 * @param {object} geometry 角标布局与变化摘要
 * @param {(event: Event) => void} [onActivate] 角标激活回调
 */
export function drawNodeChangeIndicator(
  nodeGroup, node, hitBounds, geometry, onActivate,
) {
  if (!geometry || !hitBounds) return;
  const { summary, layout } = geometry;
  if (summary.pending) return;
  const marker = svgElement("g", { class: "node-change-indicator" });
  // 展开编制时基础节点整体隐藏（由卡片书脊替代），圆圈须单独保持可见，才能继续点击跳转。
  marker.style.visibility = "visible";
  marker.style.pointerEvents = "auto"; // 虚影整体不接收点击，圆圈仍要可点
  const centerX = hitBounds.x + hitBounds.width / 2;
  marker.setAttribute(
    "transform",
    `translate(${centerX - layout.width / 2} ${hitBounds.y - layout.height - 2})`,
  );
  marker.setAttribute("aria-label", nodeChangeIndicatorAriaLabel(
    node.data.title,
    summary,
    node.data.isVirtual,
  ));
  marker.setAttribute("role", "button");
  marker.setAttribute("tabindex", "0");
  marker.appendChild(svgElement("rect", {
    class: "node-change-indicator-hit-area",
    x: -4,
    y: -4,
    width: layout.width + 8,
    height: layout.height + 8,
    fill: "transparent",
    "pointer-events": "all",
  }));
  layout.items.forEach((item) => {
    const itemGroup = svgElement("g", {
      class: `node-change-indicator-item is-${item.kind}`,
      transform: `translate(${item.centerX} ${item.centerY})`,
    });
    const surface = svgElement("circle", {
      class: "node-change-indicator-surface",
      cx: 0,
      cy: 0,
      r: item.radius,
    });
    const label = svgElement("text", {
      x: 0,
      y: 0,
      "text-anchor": "middle",
      "dominant-baseline": "central",
    });
    label.textContent = item.label;
    // 数字与几何箭头使用同样明确的粗笔画；按含正负号的位数适配圆内宽度。
    label.style.fontSize = `${item.label.length <= 2 ? 12 : item.label.length === 3 ? 10 : 8.5}px`;
    // 同年导航用明确尺寸的矢量箭头，避免宋体箭头字形过细、过小。
    const isArrow = item.label === "←" || item.label === "→";
    const glyph = isArrow ? svgElement("path", {
      class: "node-change-indicator-arrow",
      d: "M -5.5 0 H 5.5 M 1.5 -4 L 5.5 0 L 1.5 4",
      transform: item.kind === "past" ? "rotate(180)" : "rotate(0)",
      fill: "none",
      stroke: item.kind === "past" ? "#fffdf8" : "#351704",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "pointer-events": "none",
    }) : label;
    const title = svgElement("title");
    title.textContent = item.title;
    itemGroup.append(surface, glyph, title);
    marker.appendChild(itemGroup);
  });
  // 左圈跳到最近过去的变化年份，右圈跳到最近未来的。透明点击区比圆圈大一圈，
  // 点在圆圈外（边缘、两圈之间）时按离哪个圆心近判定，不能一律当作“过去”，
  // 否则点“+N”边缘会跳回过去的变化。
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = event.target?.closest?.(".node-change-indicator-item");
    let kind = item ? (item.classList.contains("is-future") ? "future" : "past") : null;
    if (!kind && Number.isFinite(event.clientX) && layout.items.length) {
      const [pointerX] = d3.pointer(event, marker);
      kind = layout.items.reduce((best, candidate) => (
        Math.abs(candidate.centerX - pointerX) < Math.abs(best.centerX - pointerX) ? candidate : best
      )).kind;
    }
    const target = (kind && summary[kind]) || summary.past || summary.future;
    if (target) onActivate(node.data, target);
  };
  marker.style.cursor = "pointer";
  d3.select(marker)
    .on("click.change-indicator", activate)
    .on("keydown.change-indicator", (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
  nodeGroup.appendChild(marker);
}

/** Moves the observation to an exact change moment, preserving its evidence baseline. */
export function createChangeJump({observation,navigationStep,intraYearMoment,getRevealBase,
  restoreExpansion,settleStepReveal,applyStepReveal,intraYearStagesFor,hasFocusChanges,
  singleSelectedYear,commitRange,prefetchStepNeighbors,refresh}) {
  function jumpToNodeChange(nodeData,target) {
    observation.cleared.value=false;
    const year=typeof target==='number'?target:target.year;
    if(getRevealBase()) restoreExpansion(getRevealBase());
    settleStepReveal();navigationStep.value=null;observation.pinned.value=null;
    if(nodeData.isVirtual){observation.focusGroup(nodeData);intraYearMoment.value=null;}
    else {
      observation.group.value=null;observation.anchor.value=nodeData.id;
      if(Number.isFinite(target?.moment)) {
        intraYearMoment.value=target.moment;navigationStep.value={...target,entityId:nodeData.id};
      } else {
        const stages=intraYearStagesFor(year);
        const first=stages.findIndex(stage=>hasFocusChanges(stage.changes));
        intraYearMoment.value=first>=0?stages[first].moment:null;
      }
    }
    if(singleSelectedYear()===year){applyStepReveal();refresh();return;}
    commitRange([year,year],{beforeRender:applyStepReveal});
    prefetchStepNeighbors(year);
  }
  return jumpToNodeChange;
}
