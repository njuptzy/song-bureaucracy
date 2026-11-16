/**
 * 宋代官制任意年份/年内时刻存续截面计算核心引擎：严格区分精确纪年与 `bounded` 区间边界、统称群体展开、单次见存与改隶/改名状态演进。
 */

import {
  expandHistoricalHierarchyChildIds,
} from "../../../shared/entity_lifecycle.js";
import { collectiveLifecycleTimepoints } from "../../../shared/collective_lifecycle.js";
import {
  classifyExistenceEffect,
  SNAPSHOT_TIME_TYPES,
  PRESUMPTION_STRONG_YEARS,
  PRESUMPTION_BREAKPOINTS,
  effectiveCalendarYear,
  intraYearFraction,
  YEAR_END_FRACTION,
  timepointMoment,
  clampedEffectiveYear,
  isDated,
  temporaryEvidenceIntervals,
  chainDepth,
  compareTimepoints,
  compareKnownChainOrder,
  relationEffectiveYear,
  affiliationMoment,
  affiliationEffectiveYear,
  affiliationCertainYear,
  subdivisionKeepsParent,
  renameTransitions,
  upperBound,
  entityPresence,
  existenceStateOf,
} from "./snapshot_lifecycle.js";
import {
  hierarchyEdgesWithoutCollectives,
  hierarchyEdgesThroughCollectives,
  relationPresenceEvidence,
  indexRelationStates,
  selectRelationStates,
  collectiveMemberships,
  evolutionTransitions,
  splitOutChildIds,
} from "./snapshot_edges.js";

export {
  classifyExistenceEffect,
  SNAPSHOT_TIME_TYPES,
  PRESUMPTION_STRONG_YEARS,
  PRESUMPTION_BREAKPOINTS,
  effectiveCalendarYear,
  intraYearFraction,
  YEAR_END_FRACTION,
  timepointMoment,
  clampedEffectiveYear,
  isDated,
  temporaryEvidenceIntervals,
  chainDepth,
  compareTimepoints,
  compareKnownChainOrder,
  relationEffectiveYear,
  affiliationMoment,
  affiliationEffectiveYear,
  affiliationCertainYear,
  subdivisionKeepsParent,
  renameTransitions,
  upperBound,
  entityPresence,
  existenceStateOf,
  hierarchyEdgesWithoutCollectives,
  hierarchyEdgesThroughCollectives,
  relationPresenceEvidence,
  indexRelationStates,
  selectRelationStates,
  collectiveMemberships,
  evolutionTransitions,
  splitOutChildIds,
};

const effectiveYear = timepointMoment;

// 编制记载的时间点：每条机构—官职编制关系的每次见载各一条，first 标出首次见载（新增编制）。
// 员额只记在关系上、不分见载，故后续见载只能视作编制有更新，不能判断增减。
const staffChangeEventsCache = new WeakMap();
/**
 * 构建并缓存全数据集的编制归属状态变更事件序列。
 * @param {object} data 核心数据集
 * @returns {Array<object>} 编制变更事件列表
 */
export function staffChangeEvents(data) {
  if (staffChangeEventsCache.has(data)) return staffChangeEventsCache.get(data);
  const { timepointById } = snapshotIndex(data);
  const events = [];
  for (const edge of data.staffEdges || []) {
    const states = edge.states?.length ? edge.states : (edge.periods || []).map((period) => ({ effective_year: period.start }));
    const years = states
      .map((state) => affiliationEffectiveYear(state, timepointById))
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

/**
 * 构建指定公元年份年末（`year + YEAR_END_FRACTION`）的完整官制存续截面快照。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @returns {object} 年末官制存续与关系截面快照
 */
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

/**
 * 为给定核心数据集一次性构建并缓存时间点、生命周期效果、演变转移与关系二分索引。
 * @param {object} data 核心数据集
 * @returns {object} 截面推算加速索引对象
 */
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
      const moment = affiliationEffectiveYear(state, timepointById);
      const timepoint = timepointById.get(state.subject_timepoint_id);
      if (moment == null || !timepoint) continue;
      if (!parentEvidenceByEntity.has(timepoint.entity_id)) parentEvidenceByEntity.set(timepoint.entity_id, []);
      parentEvidenceByEntity.get(timepoint.entity_id).push({ moment, id: timepoint.id });
    }
  }
  const localStates = new Map();
  const activationMomentsByEntity = new Map();
  const effects = new Map();
  for (const [entityId, entity] of entityById) {
    const timepoints = timepointsByEntity.get(entityId) || [];
    for (const timepoint of timepoints) effects.set(timepoint, classifyExistenceEffect(timepoint, entity));
    const dated = timepoints.filter(isDated);
    const activations = dated
      .filter((timepoint) => effects.get(timepoint) === "activate")
      .map(effectiveYear)
      .sort((a, b) => a - b);
    if (activations.length) activationMomentsByEntity.set(entityId, activations);
    const evidence = [
      ...dated.map(timepoint => {
        const possibleStart = timepoint.time_type === "bounded"
          && ["activate", "preserve"].includes(effects.get(timepoint));
        const year = clampedEffectiveYear(timepoint, dated);
        return { kind: "timepoint", timepoint,
          effectiveYear: possibleStart ? timepoint.year_start : year,
          // 数值区间到上界后确认已经发生；单年 bounded 只是计算锚点，仍保留不确定性。
          certainYear: possibleStart
            ? ((timepoint.year_end ?? timepoint.year_start) > timepoint.year_start ? timepoint.year_end : Infinity)
            : year,
        };
      }),
      ...(allPresenceEvidence.get(entityId) || []).map(item => ({ kind: "relation", ...item })),
    ];
    const parents = parentEvidenceByEntity.get(entityId) || [];
    // 最后一条记载所证明的年份（模糊时期取区间终点）。此后无罢废记载时只推定仍存在。
    const lastEvidenceYear = Math.max(-Infinity, ...evidence.flatMap(item => [item.effectiveYear, item.certainYear])
      .filter(Number.isFinite));
    const presumedFrom = Number.isFinite(lastEvidenceYear) ? Math.floor(lastEvidenceYear) + 1 : Infinity;
    // 弱推定：距最后一条记载超过 PRESUMPTION_STRONG_YEARS 年，或其间跨过元丰改制、南渡等全面重组。
    const weakPresumedFrom = Number.isFinite(lastEvidenceYear)
      ? Math.min(Math.floor(lastEvidenceYear) + PRESUMPTION_STRONG_YEARS + 1,
        ...PRESUMPTION_BREAKPOINTS.filter(breakpoint => breakpoint > lastEvidenceYear))
      : Infinity;
    const boundaries = [...new Set([...evidence.flatMap(item => [item.effectiveYear, item.certainYear])
      .filter(Number.isFinite), ...parents.map(item => item.moment),
      ...(Number.isFinite(presumedFrom) ? [presumedFrom, weakPresumedFrom] : [])])].sort((a, b) => a - b);
    localStates.set(entityId, {
      evidence, parents, presumedFrom, weakPresumedFrom,
      boundaries,
      // A local state is constant between its own evidence boundaries. Global
      // hierarchy/evolution filtering still runs below for every queried moment.
      states: new Array(boundaries.length + 1), temporaryIntervals: temporaryEvidenceIntervals(entity, timepoints),
    });
  }
  // 演变是发生过的关系事实，不等于连续隶属期。保留每次关系时刻，
  // 让端点均继续存续的合并/职掌移交等也能参与焦点变化比较。
  // 统称与实例仅供分组和关系展开，不是制度事件，不能单独触发变化导航。
  // 保留其快照结构参与计算；若确实改变层级或编制，仍由结构差异报告。
  const relationEvents = [];
  for (const [collection, sourceKey, targetKey, relationType] of [
    ["evolutionEdges", "source", "target", "前后演变"],
  ]) {
    for (const [edgeIndex, edge] of (data[collection] || []).entries()) {
      const states = edge.states?.length ? edge.states : (edge.periods || []).map(period => ({ effective_year: period.start }));
      for (const [stateIndex, state] of states.entries()) {
        const effectiveMoment = relationEffectiveYear(state, timepointById);
        if (!Number.isFinite(effectiveMoment)) continue;
        relationEvents.push({ key: `${collection}:${edge.id ?? edgeIndex}:${state.id ?? stateIndex}`,
          source: edge[sourceKey], target: edge[targetKey], relationType, effectiveMoment });
      }
    }
  }
  const transitionMoments = [...new Set(transitions.map(t => t.effectiveYear).filter(v => v != null))].sort((a, b) => a - b);
  const index = {
    hierarchyEdgesForSnapshot, snapshotData, entityById, timepointById, timepointsByEntity,
    memberships, transitions, transitionMoments, deactivationsByBucket: new Map(),
    relationEvents, localStates, localEntries: [...localStates.entries()], activationMomentsByEntity, effects,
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

/**
 * 各实体存在状态（确定、可能、推定、弱推定）可能变化的时刻，供沿革图在无记载的年份补取截面。
 * @param {object} data 核心数据集
 * @param {Iterable<number>} entityIds 实体 ID 集合
 * @returns {number[]} 升序边界时刻列表
 */
export function existenceBoundaryMoments(data, entityIds) {
  const { localStates } = snapshotIndex(data);
  const moments = new Set();
  for (const id of entityIds) for (const moment of localStates.get(id)?.boundaries || []) moments.add(moment);
  return [...moments].sort((a, b) => a - b);
}

/**
 * 构建任意浮点时刻（支持年内月份切片）的机构存续、上下级树边、编制归属与时间确定性完整快照。
 * @param {object} data 核心数据集
 * @param {number} moment 目标浮点时刻
 * @returns {object} 时刻截面快照对象
 */
export function buildMomentSnapshot(data, moment) {
  const year = moment;
  const calendarYear = Math.floor(moment);
  const index = snapshotIndex(data);
  const {
    transitions, relationEvents, activationMomentsByEntity,
    hierarchyStateIndex, staffStateIndex, historicalChildren, renames,
  } = index;
  const presence = entityPresence(index, year);
  // 截面内部会删改存续集合，不能改动缓存的年末结果。
  const currentTimepointByEntity = new Map(presence.currentTimepointByEntity);
  const entityIds = new Set(currentTimepointByEntity.keys());
  const latestHierarchyStates = selectRelationStates(
    hierarchyStateIndex,
    year,
    entityIds,
    { includeInactiveEndpoints: true },
  );
  const lastActivation = (entityId) => {
    const activations = activationMomentsByEntity.get(entityId);
    const idx = activations ? upperBound(activations, year) - 1 : -1;
    return idx >= 0 ? activations[idx] : -Infinity;
  };
  const releasedChildIds = splitOutChildIds({
    latestHierarchyStates,
    entityIds,
    transitions,
    moment: year,
    lastActivation,
  });
  const historicalChildIds = new Set(historicalChildren);
  for (const childId of releasedChildIds) historicalChildIds.delete(childId);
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
    carriedEdges.push({ ...edge, parent: target, carriedFrom: edge.parent });
  }
  // 机构存续已由自身事件及关系证据判定。上级未定年或不存续只影响连线，
  // 不能连带删除仍存续的下级及其编制。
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
  const unparentedIds = new Set();
  for (const id of historicalChildIds) {
    if (entityIds.has(id) && !releasedChildIds.has(id) && !childrenWithParent.has(id)) unparentedIds.add(id);
  }
  for (const edge of latestHierarchyStates) {
    const id = edge.child;
    if (entityIds.has(id) && !releasedChildIds.has(id) && !childrenWithParent.has(id)) unparentedIds.add(id);
  }

  const independentIds = new Set();
  for (const id of releasedChildIds) {
    if (entityIds.has(id) && !childrenWithParent.has(id)) independentIds.add(id);
  }
  // “令史”“驱使官”等通用吏职可以在同一年分别隶属多个机构；
  // 只按官职实体取最新状态会把其他机构的同期编制错误覆盖掉。
  // 同一机构内该官职的员额变化仍按时间取最新状态。
  // 官职一对一改名（如政和二年尚书省左仆射改名太宰）：旧名已不存续、新名在同一机构
  // 没有自己的编制记载时，新名沿用旧名在该机构的最近编制，与上面机构改名后新名沿用
  // 下级的做法对称。换阶等多对一演变不算改名（见 renameTransitions），旧名仍存续的
  // 也不沿用，避免把阶官挂进机构。
  const allStaffStates = selectRelationStates(staffStateIndex, year, entityIds, { includeInactiveEndpoints: true });
  const staffEdges = [];
  const ownStaffKeys = new Set();
  for (const edge of allStaffStates) {
    if (!entityIds.has(edge.org) || !entityIds.has(edge.official)) continue;
    staffEdges.push(edge);
    ownStaffKeys.add(`${edge.org}:${edge.official}`);
  }
  let hasCarriedStaff = false;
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
    hasCarriedStaff = true;
  }
  if (hasCarriedStaff) {
    // 新名排在旧名原来的位置（编制条按此顺序排列），不追加到末尾。
    const staffOrder = new Map(allStaffStates.map((edge, idx) => [edge.id, idx]));
    staffEdges.sort((a, b) => (staffOrder.get(a.id) ?? Infinity) - (staffOrder.get(b.id) ?? Infinity));
  }
  return { year: calendarYear, moment, currentTimepointByEntity, entityIds, possibleEntityIds: new Set(presence.possibleEntityIds),
    presumedEntityIds: new Set(presence.presumedEntityIds),
    weakPresumedEntityIds: new Set(presence.weakPresumedEntityIds), hierarchyEdges, staffEdges, unparentedIds, independentIds,
    renamedFrom,
    relationEvents: relationEvents.filter(event => event.effectiveMoment <= moment) };
}
