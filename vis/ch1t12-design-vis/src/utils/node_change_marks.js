// 节点变化点：逐年比较层级截面，找出某个机构自身出现/消失、上级改变、
// 下级增减的年份。结果与层级视图拖到该年看到的画面严格一致。

// 变化类型：label 用于卡片文字；order 决定同一年多种变化时以哪种作为刻度点形状。
export const NODE_CHANGE_KINDS = Object.freeze({
  disappear: { label: "撤销", order: 0 },
  appear: { label: "新设", order: 1 },
  reparent: { label: "改隶", order: 2 },
  childRemoved: { label: "下级移出", order: 3 },
  childAdded: { label: "下级新增", order: 4 },
});

/**
 * 把一年的截面压缩为比较所需的最小状态。
 * @param {{entityIds: Iterable<number>, hierarchyEdges: Array<{parent:number, child:number}>}} snapshot
 * @param {Set<number>} trackedIds 需要追踪的实体（通常为可在层级视图显示的机构）
 */
export function yearState(snapshot, trackedIds) {
  const ids = new Set();
  for (const id of snapshot?.entityIds || []) if (trackedIds.has(id)) ids.add(id);
  const parentsOf = new Map();
  const childrenOf = new Map();
  for (const edge of snapshot?.hierarchyEdges || []) {
    if (!ids.has(edge.parent) || !ids.has(edge.child)) continue;
    if (!parentsOf.has(edge.child)) parentsOf.set(edge.child, []);
    parentsOf.get(edge.child).push(edge.parent);
    if (!childrenOf.has(edge.parent)) childrenOf.set(edge.parent, new Set());
    childrenOf.get(edge.parent).add(edge.child);
  }
  for (const parents of parentsOf.values()) parents.sort((a, b) => a - b);
  return { ids, parentsOf, childrenOf };
}

const EMPTY_SET = new Set();

function difference(a, b) {
  return [...a].filter((item) => !b.has(item)).sort((x, y) => x - y);
}

function sameList(a = [], b = []) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * 比较相邻两年状态，把 year 年发生的变化追加进 target（Map: entityId → 变化列表）。
 * 实体出现或消失当年，只记出现/消失，不再把全部下级重复记为增减。
 */
export function diffYearStates(prev, next, year, target = new Map()) {
  const touched = new Set([...prev.ids, ...next.ids]);
  for (const id of touched) {
    const before = prev.ids.has(id);
    const after = next.ids.has(id);
    const change = { year, kinds: [] };
    if (!before && after) {
      change.kinds.push("appear");
      change.parentsTo = next.parentsOf.get(id) || [];
    } else if (before && !after) {
      change.kinds.push("disappear");
      change.parentsFrom = prev.parentsOf.get(id) || [];
    } else if (before && after) {
      const parentsFrom = prev.parentsOf.get(id) || [];
      const parentsTo = next.parentsOf.get(id) || [];
      if (!sameList(parentsFrom, parentsTo)) {
        change.kinds.push("reparent");
        change.parentsFrom = parentsFrom;
        change.parentsTo = parentsTo;
      }
      const childrenBefore = prev.childrenOf.get(id) || EMPTY_SET;
      const childrenAfter = next.childrenOf.get(id) || EMPTY_SET;
      const added = difference(childrenAfter, childrenBefore);
      const removed = difference(childrenBefore, childrenAfter);
      if (removed.length) {
        change.kinds.push("childRemoved");
        change.childrenRemoved = removed;
      }
      if (added.length) {
        change.kinds.push("childAdded");
        change.childrenAdded = added;
      }
    }
    if (!change.kinds.length) continue;
    change.kinds.sort((a, b) => NODE_CHANGE_KINDS[a].order - NODE_CHANGE_KINDS[b].order);
    if (!target.has(id)) target.set(id, []);
    target.get(id).push(change);
  }
  return target;
}

// 同一年多种变化时，刻度点按最重要的一种取形状。
export function primaryChangeKind(change) {
  return change?.kinds?.[0] || null;
}
