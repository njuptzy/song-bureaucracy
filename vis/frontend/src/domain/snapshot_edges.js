/**
 * 宋代官制统称群体边展开、上下级与编制关系状态二分索引与分出独立机构筛选模块。
 */

import {
  expandCollectiveInstanceTransitions,
} from "../../../shared/entity_lifecycle.js";
import {
  isDated,
  affiliationEffectiveYear,
  affiliationCertainYear,
  relationEffectiveYear,
  upperBound,
} from "./snapshot_lifecycle.js";

/**
 * 剔除父端或子端为统称群体（如“三司二十四案”）的非直接实体层级边。
 * @param {Array<object>} edges 原始层级边列表
 * @param {Iterable<number>} [collectiveEntityIds=[]] 统称实体 ID 集合
 * @returns {Array<object>} 不含统称节点的直接层级边列表
 */
export function hierarchyEdgesWithoutCollectives(edges, collectiveEntityIds = []) {
  const collectiveIds = collectiveEntityIds instanceof Set
    ? collectiveEntityIds
    : new Set(collectiveEntityIds);
  return (edges || []).filter((edge) => (
    !collectiveIds.has(edge.parent) && !collectiveIds.has(edge.child)
  ));
}

// 统称不进机构树；统称被隐藏时，它的上级直接作为各实例的上级：
// “盐铁 → 三司盐铁诸案（统称）⊃ 兵刑案”显示成“盐铁 → 兵刑案”。
// 实例已有自己的（非统称）上级时不再派生，以实例自己的隶属记载为准。
// 派生边的每个状态取“上级—统称”边的上级端时间点与“统称⊃实例”的实例端时间点；生效年份取
// “上级—统称”关系的生效年与实例端时间点纪年中较晚者（上级尚未管到这个统称、或实例尚未出现时都不挂）。
// 统称套统称时逐层传下去。
/**
 * 将挂载在统称群体上的上级隶属关系按各实例实际生效时间桥接展开为上级对具体实例的派生层级边。
 * @param {Array<object>} edges 原始层级边列表
 * @param {Iterable<number>} [collectiveEntityIds=[]] 统称实体 ID 集合
 * @param {Array<object>} [collectiveInstanceEdges=[]] 统称与实例关系边列表
 * @param {Map<number, object>|null} [timepointById=null] 时间点映射表
 * @returns {Array<object>} 合并直连边与统称桥接派生边后的层级边列表
 */
export function hierarchyEdgesThroughCollectives(edges, collectiveEntityIds = [], collectiveInstanceEdges = [], timepointById = null) {
  const collectiveIds = collectiveEntityIds instanceof Set ? collectiveEntityIds : new Set(collectiveEntityIds);
  const direct = hierarchyEdgesWithoutCollectives(edges, collectiveIds);
  if (!collectiveIds.size || !collectiveInstanceEdges?.length) return direct;
  const ownParentChildIds = new Set(direct.map((edge) => edge.child));
  const yearOf = (timepointId) => {
    const timepoint = timepointById?.get(timepointId);
    return timepoint?.year_start ?? null;
  };
  const stateYear = (state) => {
    if (state?.effective_year != null) return state.effective_year;
    const years = [state?.subject_timepoint_id, state?.object_timepoint_id].map(yearOf).filter((year) => year != null);
    return years.length ? Math.max(...years) : null;
  };
  // 统称的上级：上级 → 统称 的边（上级本身也可能是统称，下面逐层解开）
  const parentEdgesByCollective = new Map();
  for (const edge of edges || []) {
    if (!collectiveIds.has(edge.child)) continue;
    if (!parentEdgesByCollective.has(edge.child)) parentEdgesByCollective.set(edge.child, []);
    parentEdgesByCollective.get(edge.child).push(edge);
  }
  const membershipsByCollective = new Map();
  for (const edge of collectiveInstanceEdges) {
    if (!membershipsByCollective.has(edge.collective)) membershipsByCollective.set(edge.collective, []);
    membershipsByCollective.get(edge.collective).push(edge);
  }
  const derived = new Map();
  const statesOf = (edge) => (edge.states?.length ? edge.states : [{
    id: edge.id, subject_timepoint_id: null, object_timepoint_id: null,
    effective_year: (edge.periods || []).map((period) => period.start).find(Number.isFinite) ?? null,
  }]);
  const visit = (collectiveId, parentEdge, seen) => {
    if (seen.has(collectiveId)) return;
    seen.add(collectiveId);
    for (const membership of membershipsByCollective.get(collectiveId) || []) {
      const instanceId = membership.instance;
      if (collectiveIds.has(instanceId)) {
        visit(instanceId, parentEdge, new Set(seen));
        continue;
      }
      if (ownParentChildIds.has(instanceId) || instanceId === parentEdge.parent) continue;
      const key = `${parentEdge.parent}:${instanceId}`;
      if (!derived.has(key)) {
        derived.set(key, {
          id: `collective:${parentEdge.id}:${collectiveId}>${instanceId}`,
          parent: parentEdge.parent,
          child: instanceId,
          viaCollective: collectiveId,
          states: [],
          periods: [],
        });
      }
      const edge = derived.get(key);
      for (const parentState of statesOf(parentEdge)) {
        for (const memberState of statesOf(membership)) {
          const effectiveYear = [stateYear(parentState), yearOf(memberState.object_timepoint_id) ?? stateYear(memberState)]
            .filter((year) => year != null).reduce((a, b) => Math.max(a, b), -Infinity);
          const state = {
            id: `collective:${parentState.id ?? parentEdge.id}:${memberState.id ?? `${collectiveId}>${instanceId}`}:${memberState.object_timepoint_id ?? ""}`,
            subject_timepoint_id: parentState.subject_timepoint_id ?? null,
            object_timepoint_id: memberState.object_timepoint_id ?? null,
            ...(Number.isFinite(effectiveYear) ? { effective_year: effectiveYear } : {}),
            // 依据：上级→统称、统称→实例两条原始关系，供层级图查看关系依据
            sourceRelationIds: [parentState.id ?? parentEdge.id, memberState.id ?? membership.id].filter((id) => id != null),
          };
          if (edge.states.some((item) => item.id === state.id)) continue;
          edge.states.push(state);
          if (Number.isFinite(effectiveYear)) edge.periods.push({ start: effectiveYear, end: effectiveYear, time_type: "exact" });
        }
      }
    }
  };
  for (const [collectiveId, parentEdges] of parentEdgesByCollective) {
    for (const parentEdge of parentEdges) {
      if (collectiveIds.has(parentEdge.parent)) continue; // 统称的上级是统称时，由外层统称传下来
      visit(collectiveId, parentEdge, new Set());
    }
  }
  // 同一实例经几个统称得到多个上级时，去掉作为其他候选上级之祖先的那个，保留更具体的一层
  // （兵刑案同属“三司二十四案”（上级三司）与“三司盐铁诸案”（上级盐铁），挂在盐铁下）。
  const parentsOf = new Map();
  for (const edge of direct) {
    if (!parentsOf.has(edge.child)) parentsOf.set(edge.child, new Set());
    parentsOf.get(edge.child).add(edge.parent);
  }
  const isAncestor = (ancestorId, entityId) => {
    const stack = [...(parentsOf.get(entityId) || [])];
    const seen = new Set();
    while (stack.length) {
      const current = stack.pop();
      if (current === ancestorId) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push(...(parentsOf.get(current) || []));
    }
    return false;
  };
  const byChild = new Map();
  for (const edge of derived.values()) {
    if (!byChild.has(edge.child)) byChild.set(edge.child, []);
    byChild.get(edge.child).push(edge);
  }
  const kept = [];
  for (const candidates of byChild.values()) {
    kept.push(...candidates.filter((edge) => !candidates.some((other) => (
      other !== edge && isAncestor(edge.parent, other.parent)
    ))));
  }
  return [...direct, ...kept];
}

/**
 * 收集截至目标时刻由生效关系端点反向提供的实体见存佐证（区分确证与不确定区间借证）。
 * @param {object} data 核心数据集
 * @param {number} year 目标浮点时刻
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {Map<number, object>} 实体 ID 到关系见存证据的映射
 */
export function relationPresenceEvidence(data, year, timepointById) {
  const byEntity = new Map();
  const add = (entityId, evidenceYear, timepointId, certain = true, borrowed = false, certainYear = evidenceYear) => {
    if (entityId == null || evidenceYear == null || evidenceYear > year) return;
    if (!byEntity.has(entityId)) byEntity.set(entityId, []);
    const timepoint = timepointById.get(timepointId) || null;
    byEntity.get(entityId).push({
      effectiveYear: evidenceYear,
      certain,
      certainYear,
      // 借年：本端时间点没有可用年份，年份全部来自对端事件，只能推定存在。
      borrowed,
      // 关系另一端的宋代纪年可以证明实体在场，但不能把宋前端点本身
      // 当作宋代截面的当前事件展示。
      timepoint: isDated(timepoint) ? timepoint : null,
    });
  };
  for (const edge of [...(data.hierarchyEdges || []), ...(data.staffEdges || [])]) {
    const subjectEntityId = edge.parent ?? edge.org;
    const objectEntityId = edge.child ?? edge.official;
    if (edge.states?.length) {
      for (const state of edge.states) {
        const evidenceYear = affiliationEffectiveYear(state, timepointById);
        const certainYear = affiliationCertainYear(state, timepointById);
        // 本端时间点没有可用年份时，年份全部借自对端事件（如对端的设立、合并），
        // 只能说明到该年可能已存在，按“可能”处理，不确认存在。
        const ownDated = (timepointId) => isDated(timepointById.get(timepointId));
        const subjectDated = ownDated(state.subject_timepoint_id);
        const objectDated = ownDated(state.object_timepoint_id);
        add(subjectEntityId, evidenceYear, state.subject_timepoint_id, subjectDated, !subjectDated, certainYear);
        add(objectEntityId, evidenceYear, state.object_timepoint_id, objectDated, !objectDated, certainYear);
      }
    } else {
      for (const period of edge.periods || []) {
        add(subjectEntityId, period.start, null);
        add(objectEntityId, period.start, null);
      }
    }
  }
  return byEntity;
}

/**
 * 按关系业务键归并排序历次状态变更时刻桶，加速任意时刻二分检索。
 * @param {Array<object>} edges 关系边数组
 * @param {Map<number, object>} timepointById 时间点索引
 * @param {(edge: object) => string} keyForEdge 关系归并键生成函数
 * @returns {Array<object>} 预索引的关系状态组数组
 */
export function indexRelationStates(edges, timepointById, keyForEdge) {
  const groups = new Map();
  let order = 0;
  for (const edge of edges) {
    const fallbackYears = (edge.periods || []).map((period) => period.start).filter(Number.isFinite);
    const states = edge.states?.length
      ? edge.states
      : fallbackYears.map((effectiveYear) => ({ id: edge.id, effective_year: effectiveYear }));
    for (const state of states) {
      const effectiveYear = affiliationEffectiveYear(state, timepointById);
      if (effectiveYear == null) continue;
      const childEvent = edge.parent != null
        ? String(timepointById.get(state.object_timepoint_id)?.event || "")
        : "";
      // “附属机构”只说明新增一层附属或临时统领；没有“改隶、转隶”等
      // 替代性措辞时，不应覆盖已有的基本隶属关系。
      const additiveHierarchy = edge.parent != null
        && childEvent.includes("附属机构")
        && !/(?:改隶|转隶|改归)/.test(childEvent);
      const key = additiveHierarchy
        ? `${keyForEdge(edge)}:additive:${edge.parent}`
        : keyForEdge(edge);
      if (!groups.has(key)) groups.set(key, new Map());
      const moments = groups.get(key);
      if (!moments.has(effectiveYear)) moments.set(effectiveYear, { order, items: [] });
      const edgeItem = {
        ...edge, id: state.id,
        effective_year: Math.floor(effectiveYear), effective_moment: effectiveYear,
        ...(state.sourceRelationIds ? { sourceRelationIds: state.sourceRelationIds } : {}),
        subject_timepoint_id: state.subject_timepoint_id ?? null,
        object_timepoint_id: state.object_timepoint_id ?? null,
      };
      const dedupeKey = edge.parent != null
        ? `${edge.parent}:${edge.child}`
        : `${edge.org}:${edge.official}:${edge.staff_quota || ""}:${edge.staff_type || ""}`;
      moments.get(effectiveYear).items.push({ edge: edgeItem, dedupeKey });
      order += 1;
    }
  }
  return [...groups.values()].map(byMoment => {
    const moments = [...byMoment.keys()].sort((a, b) => a - b);
    let firstOrder = Infinity;
    const buckets = moments.map(moment => {
      const bucket = byMoment.get(moment);
      firstOrder = Math.min(firstOrder, bucket.order);
      // Preserve the original traversal's insertion order, including when a
      // later-listed state becomes eligible before an earlier-listed state.
      return { items: bucket.items, order: firstOrder };
    });
    return { moments, buckets };
  });
}

/**
 * 通过二分上界在预索引关系组中检索指定时刻当前生效的关系状态集合。
 * @param {Array<object>} groups 预索引关系组列表
 * @param {number} year 目标浮点时刻
 * @param {Set<number>} entityIds 当前存续实体 ID 集合
 * @param {{ includeInactiveEndpoints?: boolean }} [options={}] 是否保留端点暂未激活的状态
 * @returns {Array<object>} 当前时刻命中的关系状态列表
 */
export function selectRelationStates(groups, year, entityIds, { includeInactiveEndpoints = false } = {}) {
  const eligible = [];
  for (const group of groups) {
    const index = upperBound(group.moments, year) - 1;
    if (index >= 0) eligible.push(group.buckets[index]);
  }
  eligible.sort((a, b) => a.order - b.order);
  const deduped = new Map();
  for (const bucket of eligible) for (const { edge, dedupeKey } of bucket.items) {
    const present = includeInactiveEndpoints
      ? true
    // 先按关系对象选出当年最新状态，再检查端点是否仍存在。新上级退出后，
    // 不能因此回退到已经被改隶取代的旧上级；只有新的复隶状态才能恢复旧关系。
      : edge.parent != null
        ? entityIds.has(edge.parent) && entityIds.has(edge.child)
        : entityIds.has(edge.org) && entityIds.has(edge.official);
    if (!present) continue;
    const prev = deduped.get(dedupeKey);
    if (!prev || edge.id > prev.id) deduped.set(dedupeKey, edge);
  }
  // Consumers may annotate a returned snapshot. Keep the indexed wrappers
  // private so one snapshot cannot mutate another snapshot's edge fields.
  return [...deduped.values()].map(edge => ({ ...edge }));
}

/**
 * 提取统称群体与具体实例关系的生效时刻记录列表。
 * @param {object} data 核心数据集
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {Array<object>} 统称成员关联记录数组
 */
export function collectiveMemberships(data, timepointById) {
  return (data.collectiveInstanceEdges || []).flatMap((edge) => {
    const states = edge.states?.length ? edge.states : [{
      subject_timepoint_id: null,
      object_timepoint_id: null,
      effective_year: (edge.periods || []).map((period) => period.start).find(Number.isFinite) ?? null,
    }];
    return states.map((state) => ({
      collectiveEntityId: edge.collective,
      instanceEntityId: edge.instance,
      effectiveYear: affiliationEffectiveYear(state, timepointById),
    }));
  });
}

/**
 * 提取全部前后演变关系（含统称展开继承）的状态转移事件列表。
 * @param {object} data 核心数据集
 * @param {Map<number, object>} timepointById 时间点索引
 * @param {Array<object>} memberships 统称成员记录
 * @returns {Array<object>} 演变转移记录列表
 */
export function evolutionTransitions(data, timepointById, memberships) {
  const transitions = (data.evolutionEdges || []).flatMap((edge) => {
    const states = edge.states?.length ? edge.states : [{
      subject_timepoint_id: null,
      object_timepoint_id: null,
      effective_year: (edge.periods || []).map((period) => period.start).find(Number.isFinite) ?? null,
    }];
    return states.map((state) => ({
      sourceEntityId: edge.source,
      targetEntityId: edge.target,
      effectiveYear: relationEffectiveYear(state, timepointById),
    }));
  });
  return expandCollectiveInstanceTransitions(transitions, memberships);
}

/**
 * 上级都已不在、但此后已由上级（或上级演变成的后继机构）经“前后演变”分出的下级，
 * 视为独立机构，不随旧上级一起隐藏。例如太平兴国八年三司分为盐铁、度支、户部，
 * 三部在淳化四年五月并回三司之前是独立主司；上级在分出之后重新设立的不算。
 * @param {object} params 最新上下级状态、当前存续集合、演变转移记录与时刻
 * @returns {Set<number>} 分出独立的子机构 ID 集合
 */
export function splitOutChildIds({
  latestHierarchyStates, entityIds, transitions, moment, lastActivation,
}) {
  const statesByChild = new Map();
  for (const edge of latestHierarchyStates) {
    if (!statesByChild.has(edge.child)) statesByChild.set(edge.child, []);
    statesByChild.get(edge.child).push(edge);
  }
  const candidates = [];
  for (const [childId, states] of statesByChild) {
    if (entityIds.has(childId) && !states.some((edge) => entityIds.has(edge.parent))) {
      candidates.push([childId, states]);
    }
  }
  if (!candidates.length) return new Set();
  const effective = transitions.filter((transition) => (
    transition.effectiveYear != null && transition.effectiveYear <= moment
  ));
  if (!effective.length) return new Set();
  const successorsOf = new Map();
  const transitionsByTarget = new Map();
  for (const transition of effective) {
    if (!successorsOf.has(transition.sourceEntityId)) successorsOf.set(transition.sourceEntityId, []);
    successorsOf.get(transition.sourceEntityId).push(transition.targetEntityId);
    if (!transitionsByTarget.has(transition.targetEntityId)) transitionsByTarget.set(transition.targetEntityId, []);
    transitionsByTarget.get(transition.targetEntityId).push(transition);
  }
  const released = new Set();
  for (const [childId, states] of candidates) {
    const targetTransitions = transitionsByTarget.get(childId);
    if (!targetTransitions) continue;
    const parents = states.map((edge) => edge.parent);
    const stateMoment = Math.max(...states.map((edge) => edge.effective_moment ?? edge.effective_year ?? -Infinity));
    const parentReactivated = Math.max(...parents.map((parentId) => lastActivation(parentId)));
    const lineage = new Set(parents);
    const queue = [...parents];
    for (let qi = 0; qi < queue.length; qi += 1) {
      for (const next of successorsOf.get(queue[qi]) || []) {
        if (next === childId || lineage.has(next)) continue;
        lineage.add(next);
        queue.push(next);
      }
    }
    if (targetTransitions.some((transition) => (
      lineage.has(transition.sourceEntityId)
      && transition.effectiveYear >= stateMoment
      && transition.effectiveYear > parentReactivated
    ))) released.add(childId);
  }
  return released;
}
