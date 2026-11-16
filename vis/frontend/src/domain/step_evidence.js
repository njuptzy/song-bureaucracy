import { observedGhostPlacementForMoment } from './observed_ghost.js';

/** Evidence-derived marks and ghosts. Does not alter selection or expansion state. */
export function createStepEvidence({getChangesInfo, getSnapshot, getObservedId, getIndex,
  getGhostPlan, getData, titleOf}) {
  function stepRevealMarks() {
    const marks = new Map();
    const changes = getChangesInfo()?.changes;
    if (!changes) return marks;
    for (const id of changes.appeared) marks.set(id, "新出现");
    for (const { from, to } of changes.renamed || []) marks.set(to, `改名：${titleOf(from)} → ${titleOf(to)}`);
    for (const id of changes.childrenAdded) marks.set(id, "新增下级");
    for (const item of changes.reparented) marks.set(item.id, item.to.length ? "改隶" : "独立");
    for (const item of changes.descendantChanges || []) {
      if (item.inScopeAfter !== false && item.to.length) marks.set(item.id, item.from.length ? "改隶" : "新增下属");
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (!marks.has(item.org)) marks.set(item.org, "编制变化");
    }
    for (const item of changes.relationChanges || []) {
      const label = `${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}`;
      for (const id of [item.source, item.target]) {
        marks.set(id, [marks.get(id), label].filter(Boolean).join('；'));
      }
    }
    return marks;
  }

  function stepGhostPlan() {
    const plan = { childGhosts: new Map(), rootGhosts: new Map() };
    const changes = getChangesInfo()?.changes;
    const snapshot = getSnapshot();
    if (!changes || !snapshot) return plan;
    const add = (parentId, id, tag) => {
      if (!plan.childGhosts.has(parentId)) plan.childGhosts.set(parentId, []);
      if (!plan.childGhosts.get(parentId).some((item) => item.id === id)) plan.childGhosts.get(parentId).push({ id, tag });
    };
    // 观察的机构本步改名：它的下级虚影留在新名之下。
    const anchorId = (changes.renamed || []).find((item) => item.from === getObservedId())?.to
      ?? getObservedId();
    for (const item of changes.descendantChanges || []) {
      for (const parent of item.from.filter((id) => item.inScopeAfter === false || !item.to.includes(id))) {
        add(parent, item.id, item.existsAfter ? "移出" : "撤");
      }
    }
    for (const id of changes.childrenRemoved) {
      add(anchorId, id, snapshot.entityIds.has(id) ? "移出" : "撤");
    }
    for (const { id, from } of changes.disappearedFrom || []) {
      const parents = from.filter((parentId) => snapshot.entityIds.has(parentId));
      if (parents.length) for (const parent of parents) add(parent, id, "撤");
      else if (!plan.childGhosts.get(anchorId)?.some((item) => item.id === id)) plan.rootGhosts.set(id, "撤");
    }
    return plan;
  }

  function observedGhostPlacement(snapshot) {
    const anchorId = getObservedId();
    if (anchorId == null || !snapshot || snapshot.entityIds.has(anchorId)) return null;
    return observedGhostPlacementForMoment(getData(), anchorId, snapshot.moment, {
      currentSnapshot: snapshot,
    });
  }

  function addObservedAbsentGhost(plan, snapshot) {
    if (snapshot?.renamedFrom?.size && [...snapshot.renamedFrom.values()].includes(getObservedId())) return;
    return addAbsentGhost(plan, snapshot, observedGhostPlacement(snapshot), getChangesInfo()?.changes, getObservedId());
  }

  function ghostTreeNode(entityId, tag, visiting = new Set()) {
    const seen = new Set([...visiting, entityId]);
    const children = (getGhostPlan()?.childGhosts.get(entityId) || [])
      .filter((item) => !seen.has(item.id))
      .map((item) => ghostTreeNode(item.id, item.tag, seen));
    return {
      id: `ghost:${entityId}`,
      ghostOf: entityId,
      ghostTag: tag,
      isGhost: true,
      title: getIndex().entityMap.get(entityId)?.title || String(entityId),
      childCount: 0,
      hiddenCount: 0,
      children,
    };
  }
  return { stepRevealMarks, stepGhostPlan, observedGhostPlacement, addObservedAbsentGhost, ghostTreeNode };
}

/**
 * 在分步变化对比中为当年已罢废或尚未设立的观察机构注入原位置虚影占位（若已改名以新名在图则不重复留影）。
 * @param {object} plan 虚影布局计划对象
 * @param {object} snapshot 当前年份截面快照
 * @param {object|null} placement 历史锚定父节点与同级位置信息
 * @param {object} changes 当前分步变化对象
 * @param {number} observedId 观察追踪的机构 ID
 */
export function addAbsentGhost(plan, snapshot, placement, changes, observedId) {
  // 观察的旧名此刻已改名：同一机构以新名在图中，不再另留旧名虚影。
  const renamedFrom = snapshot?.renamedFrom;
  if (renamedFrom?.size && [...renamedFrom.values()].includes(observedId)) return;
  if (!placement) return;
  const { id: anchorId, parent } = placement;
  const tag = changes?.disappeared.includes(anchorId) ? "撤" : placement.tag;
  if (plan.rootGhosts.has(anchorId)) return;
  for (const items of plan.childGhosts.values()) if (items.some((item) => item.id === anchorId)) return;
  if (parent != null) {
    if (!plan.childGhosts.has(parent)) plan.childGhosts.set(parent, []);
    plan.childGhosts.get(parent).push({ id: anchorId, tag });
  } else {
    plan.rootGhosts.set(anchorId, tag);
  }
}
