/**
 * @module node_change_marks
 * 机构节点年度截面状态压缩与相邻年份变化点差分计算模块。
 * 逐年比较层级与编制截面，提取新设、撤销、改隶、下级增减及编制增减变化。
 */

// 节点变化点：逐年比较层级截面，找出某个机构自身出现/消失、上级改变、
// 下级增减的年份。结果与层级视图拖到该年看到的画面严格一致。

/**
 * 节点变化类型字典：包含展示标签与同一年多种变化并存时的优先级次序（越小越优先）。
 * @type {Readonly<Record<string, {label: string, order: number}>>}
 */
// 变化类型：label 用于卡片文字；order 决定同一年多种变化时以哪种作为刻度点形状。
export const NODE_CHANGE_KINDS = Object.freeze({
  disappear: { label: "撤销", order: 0 },
  appear: { label: "新设", order: 1 },
  reparent: { label: "改隶", order: 2 },
  childRemoved: { label: "下级移出", order: 3 },
  childAdded: { label: "下级新增", order: 4 },
  staffRemoved: { label: "编制减", order: 5 },
  staffAdded: { label: "编制增", order: 6 },
  staffChanged: { label: "员额变化", order: 7 },
});

/**
 * 把一年的截面压缩为比较所需的最小状态。
 * @param {{entityIds: Iterable<number>, hierarchyEdges: Array<{parent:number, child:number}>,
 *   staffEdges?: Array<{org:number, official:number, staff_quota?:number}>}} snapshot - 年度截面快照
 * @param {Set<number>} trackedIds - 需要追踪的实体（通常为可在层级视图显示的机构）
 * @returns {{ids: Set<number>, parentsOf: Map<number, number[]>, childrenOf: Map<number, Set<number>>, staffOf: Map<number, Map<number, any>>}} 压缩后的年度状态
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
  // 编制：机构 → (官职 → 员额)。
  const staffOf = new Map();
  for (const edge of snapshot?.staffEdges || []) {
    if (!ids.has(edge.org)) continue;
    if (!staffOf.has(edge.org)) staffOf.set(edge.org, new Map());
    const quota = edge.staff_quota === "" ? null : edge.staff_quota ?? null;
    const current = staffOf.get(edge.org);
    if (!current.has(edge.official) || (current.get(edge.official) == null && quota != null)) current.set(edge.official, quota);
  }
  return { ids, parentsOf, childrenOf, staffOf };
}

const EMPTY_SET = new Set();

/**
 * 计算集合 `a` 相对于集合 `b` 的差集并升序排列。
 * @param {Iterable<number>} a - 源集合
 * @param {Set<number>} b - 待排除集合
 * @returns {number[]} 升序排列的差集元素数组
 */
function difference(a, b) {
  return [...a].filter((item) => !b.has(item)).sort((x, y) => x - y);
}

/**
 * 判断两个有序列表的元素是否完全一致。
 * @param {Array<any>} [a=[]] - 第一个数组
 * @param {Array<any>} [b=[]] - 第二个数组
 * @returns {boolean} 是否逐项相等
 */
function sameList(a = [], b = []) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * 比较相邻两年状态，把 year 年发生的变化追加进 target（Map: entityId → 变化列表）。
 * 实体出现或消失当年，只记出现/消失，不再把全部下级重复记为增减。
 * @param {{ids: Set<number>, parentsOf: Map<number, number[]>, childrenOf: Map<number, Set<number>>, staffOf?: Map<number, Map<number, any>>}} prev - 前一年状态
 * @param {{ids: Set<number>, parentsOf: Map<number, number[]>, childrenOf: Map<number, Set<number>>, staffOf?: Map<number, Map<number, any>>}} next - 当年状态
 * @param {number} year - 当前比较的目标年份
 * @param {Map<number, Array<object>>} [target=new Map()] - 用于累积各实体变化记录的映射表
 * @returns {Map<number, Array<object>>} 更新后的实体变化映射表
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
      const staffBefore = prev.staffOf?.get(id) || new Map();
      const staffAfter = next.staffOf?.get(id) || new Map();
      const staffAdded = [...staffAfter.keys()].filter((official) => !staffBefore.has(official)).sort((a, b) => a - b);
      const staffRemoved = [...staffBefore.keys()].filter((official) => !staffAfter.has(official)).sort((a, b) => a - b);
      const staffChanged = [...staffAfter.keys()]
        .filter((official) => staffBefore.has(official) && staffBefore.get(official) !== staffAfter.get(official))
        .sort((a, b) => a - b);
      if (staffRemoved.length) {
        change.kinds.push("staffRemoved");
        change.staffRemoved = staffRemoved;
      }
      if (staffAdded.length) {
        change.kinds.push("staffAdded");
        change.staffAdded = staffAdded;
      }
      if (staffChanged.length) {
        change.kinds.push("staffChanged");
        change.staffChanged = staffChanged;
      }
    }
    if (!change.kinds.length) continue;
    change.kinds.sort((a, b) => NODE_CHANGE_KINDS[a].order - NODE_CHANGE_KINDS[b].order);
    if (!target.has(id)) target.set(id, []);
    target.get(id).push(change);
  }
  return target;
}

/**
 * 获取同一年多种变化中最优先的主变化类型（用于决定时间轴刻度点形状）。
 * @param {{kinds?: string[]}|null|undefined} change - 年度变化对象
 * @returns {string|null} 最优先的变化类型键，无变化时返回 `null`
 */
// 同一年多种变化时，刻度点按最重要的一种取形状。
export function primaryChangeKind(change) {
  return change?.kinds?.[0] || null;
}
