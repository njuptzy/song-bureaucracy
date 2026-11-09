const SNAPSHOT_TIME_TYPES = new Set(["exact", "range", "bounded"]);
import {
  classifyExistenceEffect,
  detachedHierarchyEntityIds,
  expandCollectiveInstanceTransitions,
  expandHistoricalHierarchyChildIds,
  evolutionDeactivationYears,
} from "../../../shared/entity_lifecycle.js";

export { classifyExistenceEffect } from "../../../shared/entity_lifecycle.js";
import { collectiveLifecycleTimepoints } from "../../../shared/collective_lifecycle.js";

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

function effectiveCalendarYear(timepoint) {
  if (!SNAPSHOT_TIME_TYPES.has(timepoint?.time_type) || timepoint?.year_start == null) return null;
  // “元祐初/熙宁末”等 bounded 纪年只知道事件落在一个区间内；到上界年后
  // 才能确定事件已经发生，避免把存废变化提前到区间起点。
  if (timepoint.time_type === "bounded") return timepoint.year_end ?? timepoint.year_start;
  return timepoint.year_start;
}

// 年内位置：闰月排在同名月之后，日在月内。结果落在 (0, 1) 内，只用于同一年内排先后。
const MONTH_SLOTS = 26;
const DAY_SLOTS = 32;
export function intraYearFraction(month, isLeapMonth = false, day = null) {
  const monthNumber = Number(month);
  if (!Number.isFinite(monthNumber) || monthNumber < 1) return 0;
  const slot = monthNumber * 2 + (isLeapMonth ? 1 : 0);
  const dayNumber = Number.isFinite(Number(day)) ? Number(day) : 0;
  return (slot * DAY_SLOTS + dayNumber) / (MONTH_SLOTS * DAY_SLOTS);
}

// 取某年年末的时刻：该年所有事件（含有月日的）都已生效。
export const YEAR_END_FRACTION = 0.9999;

/**
 * 时间点的生效时刻 = 生效年 + 年内位置。只知道年份（或 bounded 区间）的记载
 * 位于该年年初，即选中该年的任一年内阶段都已生效。
 */
export function timepointMoment(timepoint) {
  const year = effectiveCalendarYear(timepoint);
  if (year == null) return null;
  if (timepoint.time_type === "bounded" || year !== timepoint.year_start) return year;
  return year + intraYearFraction(timepoint.month, Boolean(timepoint.is_leap_month), timepoint.day);
}

const effectiveYear = timepointMoment;

function isDated(timepoint) {
  return effectiveYear(timepoint) != null;
}

function temporaryEvidenceIntervals(entity, timepoints) {
  const singleEvidence = timepoints.some((timepoint) => (
    String(timepoint.attr_category || "").includes("单次存在证据")
  ));
  if (singleEvidence) {
    return timepoints.filter(isDated).map((timepoint) => ({
      start: timepoint.year_start,
      end: timepoint.year_end ?? timepoint.year_start,
    }));
  }
  if (!timepoints.some((timepoint) => String(timepoint.attr_category || "").includes("临时"))) {
    return null;
  }
  const dated = timepoints.filter(isDated).sort((a, b) => effectiveYear(a) - effectiveYear(b) || a.id - b.id);
  const intervals = [];
  let active = null;
  for (const timepoint of dated) {
    const start = timepoint.year_start;
    const end = timepoint.year_end ?? start;
    const effect = classifyExistenceEffect(timepoint, entity);
    if (effect === "activate") {
      if (active) intervals.push(active);
      active = { start, end };
    } else if (effect === "deactivate") {
      if (active) intervals.push({ ...active, end: Math.min(active.end, start - 1) });
      active = null;
    } else if (effect !== "ignore" && active) {
      active.end = Math.max(active.end, end);
    } else if (effect !== "ignore") {
      intervals.push({ start, end });
    }
  }
  if (active) intervals.push(active);
  return intervals;
}

function chainDepth(timepoint, byId) {
  let depth = 0;
  let current = timepoint;
  const seen = new Set();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    const previous = byId.get(current.prev_id);
    if (!previous || previous.entity_id !== timepoint.entity_id) break;
    depth += 1;
    current = previous;
  }
  return depth;
}

function compareTimepoints(a, b, byId) {
  return (effectiveYear(a) - effectiveYear(b))
    || ((a.year_end ?? a.year_start) - (b.year_end ?? b.year_start))
    || (chainDepth(a, byId) - chainDepth(b, byId))
    || (a.id - b.id);
}

function compareKnownChainOrder(a, b, byId) {
  if (!a || !b || a.id === b.id || a.entity_id !== b.entity_id) return 0;
  let current = b;
  const seen = new Set();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    current = byId.get(current.prev_id);
    if (!current || current.entity_id !== b.entity_id) break;
    if (current.id === a.id) return -1;
  }
  current = a;
  seen.clear();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    current = byId.get(current.prev_id);
    if (!current || current.entity_id !== a.entity_id) break;
    if (current.id === b.id) return 1;
  }
  return 0;
}

function relationEffectiveYear(state, timepointById) {
  if (state.effective_year != null) return state.effective_year;
  const endpointYears = [state.subject_timepoint_id, state.object_timepoint_id]
    .map((id) => timepointById.get(id))
    .filter(isDated)
    .map(effectiveYear);
  return endpointYears.length ? Math.max(...endpointYears) : null;
}

function relationPresenceEvidence(data, year, timepointById) {
  const byEntity = new Map();
  const add = (entityId, evidenceYear, timepointId) => {
    if (entityId == null || evidenceYear == null || evidenceYear > year) return;
    if (!byEntity.has(entityId)) byEntity.set(entityId, []);
    const timepoint = timepointById.get(timepointId) || null;
    byEntity.get(entityId).push({
      effectiveYear: evidenceYear,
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
        const evidenceYear = relationEffectiveYear(state, timepointById);
        add(subjectEntityId, evidenceYear, state.subject_timepoint_id);
        add(objectEntityId, evidenceYear, state.object_timepoint_id);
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

function subdivisionKeepsParent(timepoint, parentTimepointIds, timepointById) {
  if ((timepoint.event_type ?? timepoint.eventType) !== "split") return false;
  // 分设关系可能抽取在同一实体链的稍后节点（如“分三库”后下一节点详列四库）。
  // 只要同一链上同年或后继节点仍作为上下级关系父端，就证明这是“下设”，
  // 不是上级实体自身终止。
  for (const parentId of parentTimepointIds) {
    const parentState = timepointById.get(parentId);
    if (!parentState || parentState.entity_id !== timepoint.entity_id) continue;
    if (parentId === timepoint.id || compareKnownChainOrder(timepoint, parentState, timepointById) < 0) {
      return true;
    }
  }
  return false;
}

function indexRelationStates(edges, timepointById, keyForEdge) {
  const groups = new Map();
  let order = 0;
  for (const edge of edges) {
    const fallbackYears = (edge.periods || []).map((period) => period.start).filter(Number.isFinite);
    const states = edge.states?.length
      ? edge.states
      : fallbackYears.map((effectiveYear) => ({ id: edge.id, effective_year: effectiveYear }));
    for (const state of states) {
      const effectiveYear = relationEffectiveYear(state, timepointById);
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
      moments.get(effectiveYear).items.push({
        ...edge, id: state.id,
        effective_year: Math.floor(effectiveYear), effective_moment: effectiveYear,
        ...(state.sourceRelationIds ? { sourceRelationIds: state.sourceRelationIds } : {}),
        subject_timepoint_id: state.subject_timepoint_id ?? null,
        object_timepoint_id: state.object_timepoint_id ?? null,
      });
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

function selectRelationStates(groups, year, entityIds, { includeInactiveEndpoints = false } = {}) {
  const eligible = [];
  for (const group of groups) {
    const index = upperBound(group.moments, year) - 1;
    if (index >= 0) eligible.push(group.buckets[index]);
  }
  eligible.sort((a, b) => a.order - b.order);
  const deduped = new Map();
  for (const bucket of eligible) for (const edge of bucket.items) {
    const present = includeInactiveEndpoints
      ? true
    // 先按关系对象选出当年最新状态，再检查端点是否仍存在。新上级退出后，
    // 不能因此回退到已经被改隶取代的旧上级；只有新的复隶状态才能恢复旧关系。
      : edge.parent != null
        ? entityIds.has(edge.parent) && entityIds.has(edge.child)
        : entityIds.has(edge.org) && entityIds.has(edge.official);
    if (!present) continue;
    const key = edge.parent != null
      ? `${edge.parent}:${edge.child}`
      : `${edge.org}:${edge.official}:${edge.staff_quota || ""}:${edge.staff_type || ""}`;
    if (!deduped.has(key) || edge.id > deduped.get(key).id) deduped.set(key, edge);
  }
  // Consumers may annotate a returned snapshot. Keep the indexed wrappers
  // private so one snapshot cannot mutate another snapshot's edge fields.
  return [...deduped.values()].map(edge => ({ ...edge }));
}

function collectiveMemberships(data, timepointById) {
  return (data.collectiveInstanceEdges || []).flatMap((edge) => {
    const states = edge.states?.length ? edge.states : [{
      subject_timepoint_id: null,
      object_timepoint_id: null,
      effective_year: (edge.periods || []).map((period) => period.start).find(Number.isFinite) ?? null,
    }];
    return states.map((state) => ({
      collectiveEntityId: edge.collective,
      instanceEntityId: edge.instance,
      effectiveYear: relationEffectiveYear(state, timepointById),
    }));
  });
}

function evolutionTransitions(data, timepointById, memberships) {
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
 */
export function splitOutChildIds({
  latestHierarchyStates, entityIds, transitions, moment, lastActivation,
}) {
  const statesByChild = new Map();
  for (const edge of latestHierarchyStates) {
    if (!statesByChild.has(edge.child)) statesByChild.set(edge.child, []);
    statesByChild.get(edge.child).push(edge);
  }
  const effective = transitions.filter((transition) => (
    transition.effectiveYear != null && transition.effectiveYear <= moment
  ));
  const successorsOf = new Map();
  for (const transition of effective) {
    if (!successorsOf.has(transition.sourceEntityId)) successorsOf.set(transition.sourceEntityId, []);
    successorsOf.get(transition.sourceEntityId).push(transition.targetEntityId);
  }
  const released = new Set();
  for (const [childId, states] of statesByChild) {
    if (!entityIds.has(childId) || states.some((edge) => entityIds.has(edge.parent))) continue;
    const parents = states.map((edge) => edge.parent);
    const stateMoment = Math.max(...states.map((edge) => edge.effective_moment ?? edge.effective_year ?? -Infinity));
    const parentReactivated = Math.max(...parents.map((parentId) => lastActivation(parentId)));
    const lineage = new Set(parents);
    const queue = [...parents];
    while (queue.length) {
      for (const next of successorsOf.get(queue.shift()) || []) {
        if (next === childId || lineage.has(next)) continue;
        lineage.add(next);
        queue.push(next);
      }
    }
    if (effective.some((transition) => (
      transition.targetEntityId === childId
      && lineage.has(transition.sourceEntityId)
      && transition.effectiveYear >= stateMoment
      && transition.effectiveYear > parentReactivated
    ))) released.add(childId);
  }
  return released;
}

/**
 * 有纪年的一对一改名：前后演变的后继端时间点为“改名”，且同一时刻旧名只有这一条
 * 出边、新名只有这一条入边。并入、职事转移、拆分等一对一演变不在此列，否则会把
 * 随旧机构罢废的下级长期挂到接收机构之下（如元丰改制三司职事归户部）。
 * 返回 Map：旧名实体 → 按时刻升序的 [{ target, moment }]。
 */
export function renameTransitions(evolutionEdges, timepointById) {
  const items = [];
  for (const edge of evolutionEdges || []) {
    for (const state of edge.states || []) {
      const moment = relationEffectiveYear(state, timepointById);
      if (moment == null) continue;
      items.push({
        source: edge.source,
        target: edge.target,
        moment,
        renamed: timepointById.get(state.object_timepoint_id)?.event_type === "rename",
      });
    }
  }
  const outgoing = new Map();
  const incoming = new Map();
  const bump = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1);
  for (const item of items) {
    bump(outgoing, `${item.source}@${item.moment}`);
    bump(incoming, `${item.target}@${item.moment}`);
  }
  const result = new Map();
  for (const item of items) {
    if (!item.renamed) continue;
    if (outgoing.get(`${item.source}@${item.moment}`) !== 1) continue;
    if (incoming.get(`${item.target}@${item.moment}`) !== 1) continue;
    if (!result.has(item.source)) result.set(item.source, []);
    result.get(item.source).push({ target: item.target, moment: item.moment });
  }
  for (const list of result.values()) list.sort((a, b) => a.moment - b.moment);
  return result;
}

// 编制记载的时间点：每条机构—官职编制关系的每次见载各一条，first 标出首次见载（新增编制）。
// 员额只记在关系上、不分见载，故后续见载只能视作编制有更新，不能判断增减。
const staffChangeEventsCache = new WeakMap();
export function staffChangeEvents(data) {
  if (staffChangeEventsCache.has(data)) return staffChangeEventsCache.get(data);
  const { timepointById } = snapshotIndex(data);
  const events = [];
  for (const edge of data.staffEdges || []) {
    const states = edge.states?.length ? edge.states : (edge.periods || []).map((period) => ({ effective_year: period.start }));
    const years = states
      .map((state) => relationEffectiveYear(state, timepointById))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    years.forEach((moment, index) => events.push({
      org: edge.org,
      official: edge.official,
      year: Math.floor(moment),
      first: index === 0,
    }));
  }
  staffChangeEventsCache.set(data, events);
  return events;
}

export function buildYearSnapshot(data, year) {
  return buildMomentSnapshot(data, year + YEAR_END_FRACTION);
}

/**
 * 某一时刻（生效年 + 年内位置）的截面。同一年内分多次变化时（如淳化四年
 * 五月三部合为三司、十月改总计司），可按时刻分别查看。
 */
// 与时刻无关的预处理（索引、统称归属、演变转换），同一份数据只做一次。
// 数据更新时调用方传入的是新对象，缓存随之失效。
const snapshotIndexCache = new WeakMap();
function upperBound(values, value) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function snapshotIndex(data) {
  const cached = snapshotIndexCache.get(data);
  if (cached) return cached;
  const entityById = new Map((data.entities || []).map((entity) => [entity.id, entity]));
  const timepointById = new Map();
  const timepointsByEntity = new Map();
  for (const [entityIdText, timepoints] of Object.entries(data.timepoints || {})) {
    const entityId = Number(entityIdText);
    const normalized = timepoints.map((timepoint) => ({ ...timepoint, entity_id: entityId }));
    timepointsByEntity.set(entityId, normalized);
    normalized.forEach((timepoint) => timepointById.set(timepoint.id, timepoint));
  }
  // 统称的整体设撤（如“三司度支诸案 · 元丰改制 · 诸案统罢”）落到其下各实例，作为派生时间点参与存续判断。
  for (const [entityId, derived] of collectiveLifecycleTimepoints(data)) {
    const normalized = derived.map((timepoint) => ({ ...timepoint, entity_id: entityId }));
    timepointsByEntity.set(entityId, [...(timepointsByEntity.get(entityId) || []), ...normalized]);
    normalized.forEach((timepoint) => timepointById.set(timepoint.id, timepoint));
  }
  // 统称不进树；统称的上级直接作为各实例的上级（见 hierarchyEdgesThroughCollectives）
  const hierarchyEdgesForSnapshot = hierarchyEdgesThroughCollectives(
    data.hierarchyEdges,
    data.collectiveEntityIds,
    data.collectiveInstanceEdges,
    timepointById,
  );
  const snapshotData = { ...data, hierarchyEdges: hierarchyEdgesForSnapshot };
  const memberships = collectiveMemberships(data, timepointById);
  const transitions = evolutionTransitions(data, timepointById, memberships);
  const allPresenceEvidence = relationPresenceEvidence(snapshotData, Infinity, timepointById);
  const parentEvidenceByEntity = new Map();
  for (const edge of hierarchyEdgesForSnapshot) {
    for (const state of edge.states || []) {
      const moment = relationEffectiveYear(state, timepointById);
      const timepoint = timepointById.get(state.subject_timepoint_id);
      if (moment == null || !timepoint) continue;
      if (!parentEvidenceByEntity.has(timepoint.entity_id)) parentEvidenceByEntity.set(timepoint.entity_id, []);
      parentEvidenceByEntity.get(timepoint.entity_id).push({ moment, id: timepoint.id });
    }
  }
  const localStates = new Map();
  const effects = new Map();
  for (const [entityId, entity] of entityById) {
    const timepoints = timepointsByEntity.get(entityId) || [];
    const evidence = [
      ...timepoints.filter(isDated).map(timepoint => ({ kind: "timepoint", effectiveYear: effectiveYear(timepoint), timepoint })),
      ...(allPresenceEvidence.get(entityId) || []).map(item => ({ kind: "relation", ...item })),
    ];
    const parents = parentEvidenceByEntity.get(entityId) || [];
    localStates.set(entityId, {
      evidence, parents,
      boundaries: [...new Set([...evidence.map(item => item.effectiveYear), ...parents.map(item => item.moment)])].sort((a, b) => a - b),
      // A local state is constant between its own evidence boundaries. Global
      // hierarchy/evolution filtering still runs below for every queried moment.
      states: new Map(), temporaryIntervals: temporaryEvidenceIntervals(entity, timepoints),
    });
    for (const timepoint of timepoints) effects.set(timepoint, classifyExistenceEffect(timepoint, entity));
  }
  // 演变是发生过的关系事实，不等于连续隶属期。保留每次关系时刻，
  // 让端点均继续存续的合并/职掌移交等也能参与焦点变化比较。
  // 统称与实例仅供分组和关系展开，不是制度事件，不能单独触发变化导航。
  // 保留其快照结构参与计算；若确实改变层级或编制，仍由结构差异报告。
  const relationEvents = [];
  for (const [collection, sourceKey, targetKey, relationType] of [
    ['evolutionEdges', 'source', 'target', '前后演变'],
  ]) {
    for (const [edgeIndex, edge] of (data[collection] || []).entries()) {
      const states = edge.states?.length ? edge.states : (edge.periods || []).map(period => ({effective_year: period.start}));
      for (const [stateIndex, state] of states.entries()) {
        const effectiveMoment = relationEffectiveYear(state, timepointById);
        if (!Number.isFinite(effectiveMoment)) continue;
        relationEvents.push({key: `${collection}:${edge.id ?? edgeIndex}:${state.id ?? stateIndex}`,
          source: edge[sourceKey], target: edge[targetKey], relationType, effectiveMoment});
      }
    }
  }
  const index = {
    hierarchyEdgesForSnapshot, snapshotData, entityById, timepointById, timepointsByEntity,
    memberships, transitions, relationEvents, localStates, effects,
    hierarchyStateIndex: indexRelationStates(hierarchyEdgesForSnapshot, timepointById, edge => `hierarchy:${edge.child}`),
    // Generic official titles may be staffed by several institutions at once.
    staffStateIndex: indexRelationStates(data.staffEdges || [], timepointById, edge => `staff:${edge.org}:${edge.official}`),
    // 由统称派生的上级不算“曾有上级记载”：派生关系生效前，实例照旧按自身证据独立显示，不被当成断档隐去
    historicalChildren: expandHistoricalHierarchyChildIds(new Set(hierarchyEdgesForSnapshot.filter(edge => edge.viaCollective == null).map(edge => edge.child)), memberships),
    renames: renameTransitions(data.evolutionEdges, timepointById),
  };
  snapshotIndexCache.set(data, index);
  return index;
}

// 某时刻各实体的基础存续（自身设撤记载、关系证据与演变终止；尚未做上级连带隐去）。
// 年末时刻的结果按索引缓存，供判断“上级是否在某年末重新出现过”时复用。
function entityPresence(index, year) {
  const { entityById, timepointById, timepointsByEntity, transitions, localStates, effects } = index;
  const calendarYear = Math.floor(year);
  const cacheable = Math.abs(year - calendarYear - YEAR_END_FRACTION) < 1e-9;
  if (cacheable && index.presenceByYearEnd?.has(year)) return index.presenceByYearEnd.get(year);
  const currentTimepointByEntity = new Map();
  // 自身存续有明确起止（明确设立之后、其后有明确撤销）的实体：上级消失时不连带隐去。
  // 例如三司勾院 980 年设、986 年撤，983 年三司分为三部后它仍存续。
  const boundedEntityIds = new Set();
  const activatedAtByEntity = new Map(); // 最近一次明确设立的生效时刻
  for (const [entityId, entity] of entityById) {
    const local = localStates.get(entityId);
    const intervalIndex = upperBound(local.boundaries, year);
    let state = local.states.get(intervalIndex);
    if (!state) {
      const hierarchyParentTimepointIds = new Set(local.parents.filter(item => item.moment <= year).map(item => item.id));
      // Preserve sorting of the eligible subset: chain order can override dates,
      // so sorting the full history once and slicing it would alter semantics.
      // 关系可借另一端的纪年证明实体在场；但实体有明确“始置”记载、且此前没有自身
      // 纪年记录时，早于始置的关系证据不能证明它已存在（如三司都磨勘司端拱二年始置，
      // 却因隶属关系挂在三司“宋初”而被判 960 年即存在）。
      const firstEstablish = Math.min(...local.evidence
        .filter((item) => item.kind === "timepoint" && item.timepoint?.event_type === "establish"
          && effects.get(item.timepoint) === "activate")
        .map((item) => item.effectiveYear));
      const guardBeforeEstablish = Number.isFinite(firstEstablish)
        && !local.evidence.some((item) => item.kind === "timepoint" && item.effectiveYear < firstEstablish);
      const evidenceTimeline = local.evidence.filter(item => item.effectiveYear <= year
        && !(guardBeforeEstablish && item.kind === "relation" && item.effectiveYear < firstEstablish)).sort((a, b) => (
        // 关系证据挂在实体自身的时间点上；若链已明确先后，就不能让一个宽泛
        // “熙宁间”关系按区间上界排到其后继的明确废罢事件之后，造成旧机构复活。
        compareKnownChainOrder(a.timepoint, b.timepoint, timepointById)
        || a.effectiveYear - b.effectiveYear
        // 同年关系先证明“这一年存在”，自身的明确罢废事件随后覆盖它。
        || (a.kind === b.kind ? 0 : a.kind === "relation" ? -1 : 1)
        || (a.kind === "timepoint" && b.kind === "timepoint"
          ? compareTimepoints(a.timepoint, b.timepoint, timepointById)
          : 0)
      ));
      let exists = null;
      let currentState = null;
      let explicitlyDeactivated = false;
      let activatedAt = null; // 最近一次明确设立的生效时刻；明确撤销后清空
      for (const evidence of evidenceTimeline) {
        if (evidence.kind === "relation") {
          // 关系只能补足“尚无明确存废结论”的存在证据。实体已经由自身时间点
          // 明确罢废后，旧关系或名义隶属不能把它重新复活；必须等实体自身出现
          // “复置、重建”等激活时间点。
          if (!explicitlyDeactivated) exists = true;
          if (!currentState && evidence.timepoint) currentState = evidence.timepoint;
          continue;
        }
        const { timepoint } = evidence;
        const effect = effects.get(timepoint);
        if (effect === "activate") {
          exists = true;
          explicitlyDeactivated = false;
          activatedAt = evidence.effectiveYear;
        }
        else if (effect === "deactivate") {
          // “分为四库”既可能表示原机构拆分终止，也可能表示仍存的上级下设四库。
          // 同一时间点若确实是上下级关系的父端，结构化关系证明后者成立。
          exists = subdivisionKeepsParent(timepoint, hierarchyParentTimepointIds, timepointById);
          explicitlyDeactivated = !exists;
          if (!exists) activatedAt = null;
        }
        else if (effect === "ignore") {
          currentState = timepoint;
          continue;
        }
        // bounded 普通记载只能说明“事件发生在某段内”，不足以单独确定某一年的存在；
        // 但其中明确的设置/罢废转换仍会在区间上界年生效。
        else if (exists == null && timepoint.time_type !== "bounded") exists = true;
        currentState = timepoint;
      }
      // 有界：其后（晚于当前时刻、不早于该次设立）还有自身的明确撤销。
      const bounded = activatedAt != null && local.evidence.some((item) => (
        item.kind === "timepoint"
        && item.effectiveYear > year
        && item.effectiveYear >= activatedAt
        && effects.get(item.timepoint) === "deactivate"
      ));
      state = { exists, currentState, bounded, activatedAt };
      local.states.set(intervalIndex, state);
    }
    let { exists, currentState } = state;
    const temporaryIntervals = local.temporaryIntervals;
    if (exists && temporaryIntervals
      && !temporaryIntervals.some((interval) => interval.start <= calendarYear && calendarYear <= interval.end)) exists = false;
    if (exists) currentTimepointByEntity.set(entityId, currentState);
    if (exists && state.bounded) boundedEntityIds.add(entityId);
    if (exists && state.activatedAt != null) activatedAtByEntity.set(entityId, state.activatedAt);
  }

  const evolutionDeactivations = evolutionDeactivationYears(transitions, year);
  for (const [entityId, deactivationYear] of evolutionDeactivations) {
    const restoredLater = (timepointsByEntity.get(entityId) || []).some((timepoint) => (
      isDated(timepoint)
      && effectiveYear(timepoint) > deactivationYear
      && effectiveYear(timepoint) <= year
      && effects.get(timepoint) === "activate"
    ));
    if (!restoredLater) currentTimepointByEntity.delete(entityId);
  }
  const result = { currentTimepointByEntity, boundedEntityIds, activatedAtByEntity };
  if (cacheable) {
    if (!index.presenceByYearEnd) index.presenceByYearEnd = new Map();
    index.presenceByYearEnd.set(year, result);
  }
  return result;
}

export function buildMomentSnapshot(data, moment) {
  const year = moment;
  const calendarYear = Math.floor(moment);
  const {
    hierarchyEdgesForSnapshot, snapshotData, entityById, timepointById, timepointsByEntity,
    memberships, transitions, relationEvents, localStates, effects,
    hierarchyStateIndex, staffStateIndex, historicalChildren, renames,
  } = snapshotIndex(data);
  // 上级在某时刻是否明确不存在：其最近一次（不晚于该时刻的）设撤记载为撤销，
  // 或此前没有任何设撤记载而之后才设立。只有普通记载的上级按存在处理。
  const parentAbsentAt = (parentId, moment) => {
    const lifecycle = (localStates.get(parentId)?.evidence || [])
      .filter((item) => item.kind === "timepoint"
        && ["activate", "deactivate"].includes(effects.get(item.timepoint)));
    const before = lifecycle.filter((item) => item.effectiveYear <= moment)
      .sort((a, b) => a.effectiveYear - b.effectiveYear);
    if (before.length) return effects.get(before.at(-1).timepoint) === "deactivate";
    return lifecycle.some((item) => item.effectiveYear > moment && effects.get(item.timepoint) === "activate");
  };
  const index = snapshotIndex(data);
  const presence = entityPresence(index, year);
  // 截面内部会删改存续集合，不能改动缓存的年末结果。
  const currentTimepointByEntity = new Map(presence.currentTimepointByEntity);
  const { boundedEntityIds, activatedAtByEntity } = presence;
  // 上级在 from 之后、to 之前的某个年末截面中重新出现过：下级已挂回，此后按常规随上级连带。
  const parentReappearedBetween = (parentId, from, to) => {
    for (let y = Math.floor(from); y + YEAR_END_FRACTION < to; y += 1) {
      const yearEnd = y + YEAR_END_FRACTION;
      if (yearEnd <= from) continue;
      if (entityPresence(index, yearEnd).currentTimepointByEntity.has(parentId)) return true;
    }
    return false;
  };
  const entityIds = new Set(currentTimepointByEntity.keys());
  const latestHierarchyStates = selectRelationStates(
    hierarchyStateIndex,
    year,
    entityIds,
    { includeInactiveEndpoints: true },
  );
  const lastActivation = (entityId) => Math.max(-Infinity, ...(timepointsByEntity.get(entityId) || [])
    .filter((timepoint) => isDated(timepoint) && effectiveYear(timepoint) <= year
      && effects.get(timepoint) === "activate")
    .map(effectiveYear));
  const releasedChildIds = splitOutChildIds({
    latestHierarchyStates,
    entityIds,
    transitions,
    moment: year,
    lastActivation,
  });
  const historicalChildIds = new Set(historicalChildren);
  for (const childId of releasedChildIds) historicalChildIds.delete(childId);
  // 由统称派生的上级：上级已不存续（此刻无存续记载）时，实例随之隐去，同普通隶属；
  // 上级仍存续、只是自身因断档被隐去时，实例照旧显示，只是不挂到它下面。
  const hierarchyAssignments = latestHierarchyStates
    .filter((edge) => !releasedChildIds.has(edge.child)
      && (edge.viaCollective == null || !entityIds.has(edge.parent)))
    .map((edge) => ({ parentId: edge.parent, childId: edge.child }));
  // 上级因改名退出（如淳化四年十月三司改为总计司）：同一机构只是换了名称，原下级在
  // 新名存续期间挂到新名之下，不随旧名连带隐去。须满足：隶属在改名前已生效；改名是
  // 旧名最近一次退出的原因（其后旧名未再恢复）。新名再改名时沿链继续找仍存续的一端。
  const carriedEdges = [];
  for (const edge of latestHierarchyStates) {
    if (releasedChildIds.has(edge.child) || entityIds.has(edge.parent) || !entityIds.has(edge.child)) continue;
    const stateMoment = edge.effective_moment ?? edge.effective_year ?? -Infinity;
    let current = edge.parent;
    let target = null;
    const seen = new Set([current]);
    while (target == null) {
      const rename = (renames.get(current) || []).filter((item) => item.moment <= year).at(-1);
      if (!rename || rename.moment < stateMoment || rename.moment <= lastActivation(current)
        || seen.has(rename.target)) break;
      seen.add(rename.target);
      if (entityIds.has(rename.target)) target = rename.target;
      else current = rename.target;
    }
    if (target == null || target === edge.child) continue;
    hierarchyAssignments.push({ parentId: target, childId: edge.child });
    carriedEdges.push({ ...edge, parent: target, carriedFrom: edge.parent });
  }
  const parentsOf = new Map();
  for (const { parentId, childId } of hierarchyAssignments) {
    if (!parentsOf.has(childId)) parentsOf.set(childId, []);
    parentsOf.get(childId).push(parentId);
  }
  // 设立于上级缺席期间的实体（如三司都磨勘司端拱二年设立时三司已分为三部）：
  // 自身设立记载证明它此时存在，不能因上级不在而连带隐去。
  // 只看设立时已生效的那条隶属：设立之后才改隶的新上级不算（新上级那时尚未设立不能说明
  // 原上级缺席）。
  const relationMomentsOf = new Map();
  for (const edge of latestHierarchyStates) {
    if (releasedChildIds.has(edge.child)) continue;
    if (!relationMomentsOf.has(edge.child)) relationMomentsOf.set(edge.child, []);
    relationMomentsOf.get(edge.child).push({
      parentId: edge.parent,
      moment: edge.effective_moment ?? edge.effective_year ?? -Infinity,
    });
  }
  const exemptEntityIds = new Set(boundedEntityIds);
  for (const [entityId, activatedAt] of activatedAtByEntity) {
    if (exemptEntityIds.has(entityId)) continue;
    const relations = relationMomentsOf.get(entityId) || [];
    if (relations.length && relations.every(({ parentId, moment }) => (
      moment <= activatedAt && parentAbsentAt(parentId, activatedAt)
      && !parentReappearedBetween(parentId, activatedAt, year)
    ))) {
      exemptEntityIds.add(entityId);
    }
  }
  const detachedEntityIds = detachedHierarchyEntityIds(
    hierarchyAssignments, entityIds, historicalChildIds, exemptEntityIds,
  );
  // 因上述豁免而保留、且此刻没有任何存续上级的实体：视图标“上级未载”。
  // 随其一同保留的下级（如尚食局下的太官局）有可见上级，不在此列。
  const unparentedIds = new Set();
  if (exemptEntityIds.size) {
    const withoutExempt = detachedHierarchyEntityIds(hierarchyAssignments, entityIds, historicalChildIds);
    for (const id of withoutExempt) {
      if (detachedEntityIds.has(id)) continue;
      const hasVisibleParent = (parentsOf.get(id) || [])
        .some((parentId) => entityIds.has(parentId) && !detachedEntityIds.has(parentId));
      if (!hasVisibleParent) unparentedIds.add(id);
    }
  }
  for (const entityId of detachedEntityIds) {
    entityIds.delete(entityId);
    currentTimepointByEntity.delete(entityId);
  }
  // Endpoint presence is the only difference from the already selected latest
  // states. Filtering after pair deduplication is equivalent: duplicates have
  // identical endpoints, so all of them either survive or disappear together.
  const hierarchyEdges = [...latestHierarchyStates, ...carriedEdges]
    .filter(edge => entityIds.has(edge.parent) && entityIds.has(edge.child));
  // 此刻处于改名状态的机构：新名 → 旧名。视图据此把两者当作同一机构比较与标注。
  const renamedFrom = new Map();
  for (const [source, list] of renames) {
    const rename = list.filter((item) => item.moment <= year).at(-1);
    if (!rename || entityIds.has(source) || !entityIds.has(rename.target)) continue;
    if (rename.moment > lastActivation(source)) renamedFrom.set(rename.target, source);
  }
  // 由上级拆分释放、此刻没有上级的实体（如 983 年三司分出的盐铁、度支、户部）：
  // 原文明确其独立，视图标“独立”，与原文缺载上级的“上级未载”区分。
  const childrenWithParent = new Set(hierarchyEdges.map((edge) => edge.child));
  const independentIds = new Set([...releasedChildIds]
    .filter((id) => entityIds.has(id) && !childrenWithParent.has(id)));
  const staffEdges = selectRelationStates(
    staffStateIndex,
    year,
    entityIds,
    // “令史”“驱使官”等通用吏职可以在同一年分别隶属多个机构；
    // 只按官职实体取最新状态会把其他机构的同期编制错误覆盖掉。
    // 同一机构内该官职的员额变化仍按时间取最新状态。
  );
  // 官职一对一改名（如政和二年尚书省左仆射改名太宰）：旧名已不存续、新名在同一机构
  // 没有自己的编制记载时，新名沿用旧名在该机构的最近编制，与上面机构改名后新名沿用
  // 下级的做法对称。换阶等多对一演变不算改名（见 renameTransitions），旧名仍存续的
  // 也不沿用，避免把阶官挂进机构。
  const ownStaffKeys = new Set(staffEdges.map((edge) => `${edge.org}:${edge.official}`));
  const allStaffStates = selectRelationStates(staffStateIndex, year, entityIds, { includeInactiveEndpoints: true });
  // 新名排在旧名原来的位置（编制条按此顺序排列），不追加到末尾。
  const staffOrder = new Map(allStaffStates.map((edge, index) => [edge.id, index]));
  for (const edge of allStaffStates) {
    if (!entityIds.has(edge.org) || entityIds.has(edge.official)) continue;
    const stateMoment = edge.effective_moment ?? edge.effective_year ?? -Infinity;
    let current = edge.official;
    let target = null;
    const seen = new Set([current]);
    while (target == null) {
      const rename = (renames.get(current) || []).filter((item) => item.moment <= year).at(-1);
      if (!rename || rename.moment < stateMoment || rename.moment <= lastActivation(current)
        || seen.has(rename.target)) break;
      seen.add(rename.target);
      if (entityIds.has(rename.target)) target = rename.target;
      else current = rename.target;
    }
    if (target == null || ownStaffKeys.has(`${edge.org}:${target}`)) continue;
    ownStaffKeys.add(`${edge.org}:${target}`);
    staffEdges.push({ ...edge, official: target, carriedFrom: edge.official });
  }
  if (staffEdges.some((edge) => edge.carriedFrom != null)) {
    staffEdges.sort((a, b) => (staffOrder.get(a.id) ?? Infinity) - (staffOrder.get(b.id) ?? Infinity));
  }
  return { year: calendarYear, moment, currentTimepointByEntity, entityIds, hierarchyEdges, staffEdges, unparentedIds, independentIds,
    renamedFrom,
    relationEvents: relationEvents.filter(event => event.effectiveMoment <= moment) };
}
