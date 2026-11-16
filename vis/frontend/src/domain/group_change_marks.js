/**
 * 虚拟分组节点历年变化点推导模块：由组内成员机构的设废与改隶时刻汇算虚拟容器自身的出现、消失与成员增减标记。
 */
// 虚拟节点（分组）的变化点：分组本身不在数据里，它的成员由“上级 + 分组规则”
// 逐年决定。这里不重新逐年推算截面，而是由各机构已算好的变化点（新设、撤销、
// 改隶）推出成员何年进出分组，再汇总成分组自身的出现、消失与成员增减。

import { NODE_CHANGE_KINDS } from "./node_change_marks.js";

/**
 * @param {object} options
 * @param {Iterable<number>} options.candidateIds 按分组规则可能属于该组的机构
 * @param {(parents:number[]) => boolean} options.belongs 给定上级列表时是否算作组内成员
 * @param {{ids:Set<number>, parentsOf:Map<number, number[]>}} options.initialState 起始年的截面状态
 * @param {Map<number, Array>} options.entityChanges 各机构的变化点（computeNodeChangeTimeline 的结果）
 * @returns {Array<{year:number, kinds:string[], childrenAdded?:number[], childrenRemoved?:number[]}>}
 */
export function groupChangeTimeline({ candidateIds, belongs, initialState, entityChanges }) {
  const byYear = new Map();
  const record = (year, key, id) => {
    if (!byYear.has(year)) byYear.set(year, { added: [], removed: [] });
    byYear.get(year)[key].push(id);
  };
  let initialCount = 0;
  for (const id of candidateIds) {
    let member = Boolean(initialState?.ids?.has(id) && belongs(initialState.parentsOf.get(id) || []));
    if (member) initialCount += 1;
    const changes = [...(entityChanges?.get(id) || [])].sort((a, b) => a.year - b.year);
    for (const change of changes) {
      let after = member;
      if (change.kinds.includes("appear")) after = belongs(change.parentsTo || []);
      else if (change.kinds.includes("disappear")) after = false;
      else if (change.kinds.includes("reparent")) after = belongs(change.parentsTo || []);
      if (after === member) continue;
      record(change.year, after ? "added" : "removed", id);
      member = after;
    }
  }

  const result = [];
  let count = initialCount;
  for (const year of [...byYear.keys()].sort((a, b) => a - b)) {
    const { added, removed } = byYear.get(year);
    const next = count + added.length - removed.length;
    const change = { year, kinds: [] };
    if (count === 0 && next > 0) change.kinds.push("appear");
    else if (count > 0 && next === 0) change.kinds.push("disappear");
    if (removed.length) {
      if (!change.kinds.includes("disappear")) change.kinds.push("childRemoved");
      change.childrenRemoved = removed.sort((a, b) => a - b);
    }
    if (added.length) {
      if (!change.kinds.includes("appear")) change.kinds.push("childAdded");
      change.childrenAdded = added.sort((a, b) => a - b);
    }
    change.kinds.sort((a, b) => NODE_CHANGE_KINDS[a].order - NODE_CHANGE_KINDS[b].order);
    result.push(change);
    count = next;
  }
  return result;
}
