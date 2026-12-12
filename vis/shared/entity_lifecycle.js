/**
 * @file 实体存废语义、层级断档识别与前后演变退出年份计算的共享模块。
 */

/**
 * 数据库中合法的生命周期影响枚举值列表。
 * @type {Array<string>}
 */
// attest（见存）：此时间或区间内实体存在，但不表示从此开始或到此结束。
export const LIFECYCLE_EFFECT_VALUES = ["activate", "preserve", "deactivate", "ignore", "attest"];

// 存废影响以库里 lifecycle_effect 为准；缺失时视为不改变存废状态。
/**
 * 提取并规范化时间点的存废影响类别，缺失或不在枚举内时默认视为维持现状（preserve）。
 * @param {Object} timepoint - 时间点记录对象
 * @returns {"activate" | "preserve" | "deactivate" | "ignore" | "attest"} 规范化后的存废影响值
 */
export function classifyExistenceEffect(timepoint) {
  const explicit = String(timepoint?.lifecycle_effect ?? timepoint?.lifecycleEffect ?? "");
  return LIFECYCLE_EFFECT_VALUES.includes(explicit) ? explicit : "preserve";
}

/**
 * 数据库中曾有上级记录的机构，在所选年份没有可见上级时处于层级断档，
 * 不能因此被提升为虚拟中央根节点。递归处理可避免其下级继续冒充根节点。
 * assignments 必须已经按年份筛成各下级的最新关系状态；historicalChildIds
 * 则包含数据库全部历史上下级关系中的下级实体。
 * @param {Iterable<{parentId: number, childId: number}>} assignments - 当前年份生效的上下级隶属对
 * @param {Iterable<number>} activeEntityIds - 当前年份处于活跃状态的实体 ID 集合
 * @param {Iterable<number>|null} [historicalChildIds=null] - 全部历史上下级关系中的下级实体 ID 集合
 * @param {Iterable<number>|Set<number>|null} [exemptIds=null] - 上级消失时不连带隐去的豁免实体 ID 集合
 * @returns {Set<number>} 因层级断档需隐去的实体 ID 集合
 */
// exemptIds：自身存续有明确起止的实体（设立之后、下一次明确撤销之前），上级消失时不连带隐去。
export function detachedHierarchyEntityIds(assignments, activeEntityIds, historicalChildIds = null, exemptIds = null) {
  const exempt = exemptIds instanceof Set ? exemptIds : new Set(exemptIds || []);
  const visible = new Set(activeEntityIds || []);
  const parentsByChild = new Map();
  for (const assignment of assignments || []) {
    const parentId = assignment?.parentId;
    const childId = assignment?.childId;
    if (parentId == null || childId == null || parentId === childId) continue;
    if (!parentsByChild.has(childId)) parentsByChild.set(childId, new Set());
    parentsByChild.get(childId).add(parentId);
  }
  for (const childId of historicalChildIds || []) {
    if (childId != null && !parentsByChild.has(childId)) parentsByChild.set(childId, new Set());
  }

  const hidden = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [childId, parentIds] of parentsByChild) {
      if (!visible.has(childId) || exempt.has(childId)) continue;
      if ([...parentIds].some((parentId) => visible.has(parentId))) continue;
      visible.delete(childId);
      hidden.add(childId);
      changed = true;
    }
  }
  return hidden;
}

/**
 * 统称本身若有历史上级，它的实例也不能绕过该关系成为虚拟中央根节点。
 * 递归展开可覆盖“统称的实例仍是另一个统称”的嵌套结构。
 */
export function expandHistoricalHierarchyChildIds(directChildIds, memberships) {
  const result = new Set(directChildIds || []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const membership of memberships || []) {
      if (!result.has(membership?.collectiveEntityId)
        || result.has(membership?.instanceEntityId)) continue;
      result.add(membership.instanceEntityId);
      changed = true;
    }
  }
  return result;
}

/**
 * 统称发生明确的前后演变时，旧统称下已生效的实例名称也同步退出。
 * 新实例是否进入截面仍由新实例自己的时间点决定，不在这里猜测一一对应关系。
 */
export function expandCollectiveInstanceTransitions(transitions, memberships) {
  const expanded = [...(transitions || [])];
  for (const transition of transitions || []) {
    if (transition?.effectiveYear == null || transition.endsSource === false) continue;
    for (const membership of memberships || []) {
      if (membership?.collectiveEntityId !== transition.sourceEntityId) continue;
      if (membership.effectiveYear != null
        && membership.effectiveYear > transition.effectiveYear) continue;
      expanded.push({
        sourceEntityId: membership.instanceEntityId,
        targetEntityId: transition.targetEntityId,
        effectiveYear: transition.effectiveYear,
      });
    }
  }
  return expanded;
}

// A 无纪年回到 B 不足以证明 A 比 B 更早；如果两者处在同一有向环中，
// 不能把另一条有纪年边的撤销时间沿这条边反推。用强连通分量一次识别
// 所有环边（O(V + E)），避免每查询一年都逐条无纪年边搜索整张图。
/**
 * 按演变转移边将互相连通的同源前身/后继实体归并为连通分量集合。
 * @param {Array<{ sourceEntityId: number, targetEntityId: number }>} transitions 演变转移列表
 * @param {Map<number, Array<object>>} incomingByTarget 入边索引
 * @returns {Map<number, Set<number>>} 实体 ID 到所属演变连通分量的映射
 */
function evolutionComponents(transitions, incomingByTarget) {
  const outgoing = new Map();
  for (const transition of transitions) {
    const { sourceEntityId: source, targetEntityId: target } = transition;
    if (!outgoing.has(source)) outgoing.set(source, []);
    if (!outgoing.has(target)) outgoing.set(target, []);
    outgoing.get(source).push(target);
  }
  const visited = new Set();
  const order = [];
  for (const root of outgoing.keys()) {
    const stack = [[root, false]];
    while (stack.length) {
      const [id, finished] = stack.pop();
      if (finished) {
        order.push(id);
        continue;
      }
      if (visited.has(id)) continue;
      visited.add(id);
      stack.push([id, true]);
      for (const target of outgoing.get(id)) {
        if (!visited.has(target)) stack.push([target, false]);
      }
    }
  }
  const components = new Map();
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const root = order[i];
    if (components.has(root)) continue;
    components.set(root, root);
    const stack = [root];
    while (stack.length) {
      const id = stack.pop();
      for (const transition of incomingByTarget.get(id) || []) {
        const source = transition.sourceEntityId;
        if (components.has(source)) continue;
        components.set(source, root);
        stack.push(source);
      }
    }
  }
  return components;
}

/**
 * 对会终止来源的演变，在后继生效时关闭来源实体及可追溯的旧名称。
 * 有延续证据的分拆仍参与沿革关系计算，但不触发来源退出。
 *
 * transitions: [{ sourceEntityId, targetEntityId, effectiveYear }]
 * effectiveYear 为 null 的边本身不猜测切换年份，但可在下游有确定年份时
 * 作为谱系连接使用。例如“病坊（年月未载）→安乐坊→1104安济坊”。
 */
export function evolutionDeactivationYears(transitions, year) {
  const edges = (transitions || []).filter(transition =>
    transition?.sourceEntityId != null && transition?.targetEntityId != null && transition.endsSource !== false);
  const incomingByTarget = new Map();
  for (const transition of edges) {
    if (!incomingByTarget.has(transition.targetEntityId)) {
      incomingByTarget.set(transition.targetEntityId, []);
    }
    incomingByTarget.get(transition.targetEntityId).push(transition);
  }

  const components = edges.some(transition => transition.effectiveYear == null)
    ? evolutionComponents(edges, incomingByTarget) : null;
  const deactivated = new Map();
  const markDeactivated = (entityId, anchorYear) => {
    const previous = deactivated.get(entityId);
    if (previous == null || anchorYear > previous) deactivated.set(entityId, anchorYear);
  };
  const visitAncestors = (entityId, anchorYear, seen) => {
    if (seen.has(entityId)) return;
    seen.add(entityId);
    for (const transition of incomingByTarget.get(entityId) || []) {
      // 只沿无纪年边回溯：它们本身无法决定旧名何时退出，需要借下游
      // 有纪年的切换点补足。已有纪年的旧边已经在自己的年份直接生效，
      // 若继续按当前 anchorYear 递归传播，会把 A→B→A 这类复归循环中的 A
      // 在恢复当年再次误删（如三司分部后又重合为三司）。
      if (transition.effectiveYear != null) continue;
      if (components.get(transition.sourceEntityId) === components.get(transition.targetEntityId)) continue;
      markDeactivated(transition.sourceEntityId, anchorYear);
      visitAncestors(transition.sourceEntityId, anchorYear, seen);
    }
  };

  for (const transition of edges) {
    if (transition.effectiveYear == null || transition.effectiveYear > year) continue;
    markDeactivated(transition.sourceEntityId, transition.effectiveYear);
    visitAncestors(transition.sourceEntityId, transition.effectiveYear, new Set());
  }
  return deactivated;
}
