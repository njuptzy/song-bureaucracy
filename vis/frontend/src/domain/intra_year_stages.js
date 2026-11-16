/**
 * 同年多阶段（年初、各精确纪年月份、年末）截面差异检测工具：围绕焦点机构识别年内真实发生的设废、改隶、改名与编制变化。
 */
// 年内分段：同一年里选中机构发生多次（有月日的）变化时，把该年拆成若干阶段，
// 每段对应一个截面。看选中机构本身是否存在、上级、下级与编制，以及它的前身、
// 后继（前后演变关系）是否存在、隶属何处，以及任意深度下属机构与其编制。
// 每段附带相对上一段（首段相对上年末）的变化，点击后据此说明变了什么。
// 只知年份的记载算在年初。

import { YEAR_END_FRACTION, buildMomentSnapshot, timepointMoment } from "./snapshot.js";

const EDGE_ENDPOINTS = [
  ["hierarchyEdges", "parent", "child"],
  ["staffEdges", "org", "official"],
  ["evolutionEdges", "source", "target"],
  ["collectiveInstanceEdges", "collective", "instance"],
];

/**
 * 去空白规整字符串属性，空串归一为 `null`。
 * @param {any} value 原始属性值
 * @returns {string|null} 规整文本或 `null`
 */
const normalizedAttribute = (value) => value == null || String(value).trim() === "" ? null : String(value).trim();
/**
 * 检测同一机构与官职在前后两时刻间是否发生员额或人员编制性质变化。
 * @param {object} previous 前一时刻截面快照
 * @param {object} next 后一时刻截面快照
 * @param {number} org 机构 ID
 * @param {number} official 官职 ID
 * @returns {object|null} 编制元数据变更描述或 `null`
 */
function staffMetadataChange(previous, next, org, official) {
  const before = previous.globalStaffMetadata?.get(org)?.get(official);
  const after = next.globalStaffMetadata?.get(org)?.get(official);
  const fromType = before?.type ?? previous.globalStaffTypes?.get(org)?.get(official) ?? null;
  const toType = after?.type ?? next.globalStaffTypes?.get(org)?.get(official) ?? null;
  const fromGrade = before?.grade ?? null;
  const toGrade = after?.grade ?? null;
  return { ...(fromType !== toType ? { fromType, toType } : {}), ...(fromGrade !== toGrade ? { fromGrade, toGrade } : {}) };
}

// 与焦点机构直接相连的实体：它们的时间点决定了焦点周边关系的生效时刻。
/**
 * 收集与焦点机构在任意历史时期存在直接上下级、编制或演变边相连的一度邻居实体集合。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @returns {Set<number>} 焦点及一度关联实体 ID 集合
 */
export function focusNeighborhood(data, focusId) {
  const ids = new Set([focusId]);
  for (const [key, a, b] of EDGE_ENDPOINTS) {
    for (const edge of data?.[key] || []) {
      if (edge[a] === focusId) ids.add(edge[b]);
      if (edge[b] === focusId) ids.add(edge[a]);
    }
  }
  return ids;
}

// 前身与后继：与焦点机构直接有前后演变关系的实体。
/**
 * 提取与焦点机构存在直接前后演变关联的实体 ID 集合。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @returns {Set<number>} 直接演变关联实体集合
 */
export function focusLineage(data, focusId) {
  const ids = new Set();
  for (const edge of data?.evolutionEdges || []) {
    if (edge.source === focusId && edge.target !== focusId) ids.add(edge.target);
    if (edge.target === focusId && edge.source !== focusId) ids.add(edge.source);
  }
  return ids;
}

// 焦点的可比较事实：自身与前身后继的存续/归属、完整下属树及各级编制。
/**
 * 提取单次时刻截面中围绕焦点机构（及已生效同源改名实体）的存续、上下级与编制结构事实。
 * @param {object} snapshot 时刻截面快照
 * @param {number} focusId 焦点机构 ID
 * @param {Iterable<number>} [lineageIds=[]] 候选同源演变实体 ID
 * @returns {object} 焦点结构事实对象
 */
export function focusFacts(snapshot, focusId, lineageIds = []) {
  // 全历史 lineage 只用于搜索候选；画面及差异必须使用当前截面已经
  // 生效的关系，不能因未来承接关系提前展示其对象和下属编制。
  if (Array.isArray(snapshot.relationEvents)) {
    const activeLineage = new Set();
    for (const event of snapshot.relationEvents) {
      if (event.relationType !== '前后演变') continue;
      if (event.source === focusId) activeLineage.add(event.target);
      if (event.target === focusId) activeLineage.add(event.source);
    }
    lineageIds = [...lineageIds].filter(id => activeLineage.has(id));
  }
  const hierarchyParents = new Map();
  const childrenByParent = new Map();
  for (const edge of snapshot.hierarchyEdges) {
    if (!hierarchyParents.has(edge.child)) hierarchyParents.set(edge.child, new Set());
    hierarchyParents.get(edge.child).add(edge.parent);
    if (!childrenByParent.has(edge.parent)) childrenByParent.set(edge.parent, new Set());
    childrenByParent.get(edge.parent).add(edge.child);
  }
  for (const [id, parents] of hierarchyParents) hierarchyParents.set(id, [...parents].sort((a, b) => a - b));
  const parentsOf = (id) => hierarchyParents.get(id) || [];
  const presence = new Map();
  for (const id of [focusId, ...[...lineageIds].sort((a, b) => a - b)]) {
    presence.set(id, snapshot.entityIds.has(id) ? parentsOf(id) : null);
  }
  const children = snapshot.hierarchyEdges
    .filter((edge) => edge.parent === focusId).map((edge) => edge.child).sort((a, b) => a - b);
  const staff = new Map();
  for (const edge of snapshot.staffEdges.filter((item) => item.org === focusId)) {
    staff.set(edge.official, edge.staff_quota ?? null);
  }
  const visited = new Set([focusId, ...lineageIds].filter((id) => snapshot.entityIds.has(id)));
  const pending = [...visited];
  while (pending.length) {
    for (const child of childrenByParent.get(pending.pop()) || []) {
      if (visited.has(child)) continue;
      visited.add(child);
      pending.push(child);
    }
  }
  const descendantParents = new Map();
  for (const id of [...visited].sort((a, b) => a - b)) {
    if (id !== focusId) descendantParents.set(id, parentsOf(id));
  }
  const descendantStaff = new Map();
  const globalStaff = new Map();
  const globalStaffTypes = new Map();
  const globalStaffMetadata = new Map();
  for (const edge of snapshot.staffEdges) {
    if (!globalStaff.has(edge.org)) globalStaff.set(edge.org, new Map());
    if (!globalStaffTypes.has(edge.org)) globalStaffTypes.set(edge.org, new Map());
    if (!globalStaffMetadata.has(edge.org)) globalStaffMetadata.set(edge.org, new Map());
    globalStaff.get(edge.org).set(edge.official, edge.staff_quota ?? null);
    const officialState = snapshot.currentTimepointByEntity?.get(edge.official);
    const type = normalizedAttribute(edge.staff_type) ?? normalizedAttribute(officialState?.attr_officer_type);
    globalStaffTypes.get(edge.org).set(edge.official, type);
    globalStaffMetadata.get(edge.org).set(edge.official, { type, grade: normalizedAttribute(officialState?.attr_grade) });
    if (!descendantParents.has(edge.org)) continue;
    if (!descendantStaff.has(edge.org)) descendantStaff.set(edge.org, new Map());
    descendantStaff.get(edge.org).set(edge.official, edge.staff_quota ?? null);
  }
  const scopeIds = new Set([focusId, ...lineageIds, ...visited]);
  for (const edge of snapshot.staffEdges) if (scopeIds.has(edge.org)) scopeIds.add(edge.official);
  const globalRelationEvents = snapshot.relationEvents || [];
  const relationEvents = globalRelationEvents.filter((event) => scopeIds.has(event.source) || scopeIds.has(event.target));
  return { focusId, presence, children, staff, descendantParents, descendantStaff,
    entityIds: snapshot.entityIds, hierarchyParents, globalStaff, globalStaffTypes, globalStaffMetadata,
    scopeIds, relationEvents, globalRelationEvents, renamedFrom: snapshot.renamedFrom || new Map() };
}

/**
 * 将焦点机构在给定截面下的结构事实序列化为确定性字符串签名以供快速比对。
 * @param {object} snapshot 时刻截面快照
 * @param {number} focusId 焦点机构 ID
 * @param {Iterable<number>} [lineageIds=[]] 候选同源演变实体 ID
 * @returns {string} JSON 事实签名
 */
export function focusSignature(snapshot, focusId, lineageIds = []) {
  const facts = focusFacts(snapshot, focusId, lineageIds);
  return JSON.stringify([
    [...facts.presence],
    facts.children,
    [...facts.staff].sort((a, b) => a[0] - b[0]),
    [...facts.descendantParents],
    [...facts.descendantStaff].sort((a, b) => a[0] - b[0])
      .map(([org, staff]) => [org, [...staff].sort((a, b) => a[0] - b[0])]),
    [...facts.scopeIds].sort((a, b) => a - b).map((org) => [org,
      [...(facts.globalStaffMetadata.get(org) || [])].sort((a, b) => a[0] - b[0])]),
    facts.relationEvents.map((event) => event.key).sort(),
  ]);
}

// 本段发生的改名：新名此刻存续、旧名此刻不在，且上一段恰好相反。只取观察范围内的。
/**
 * 识别前后两截面间在观察作用域内实际生效的机构改名延续配对。
 * @param {object} previous 前一截面事实
 * @param {object} next 后一截面事实
 * @returns {Array<{ from: number, to: number }>} 改名配对列表
 */
function renamePairs(previous, next) {
  const pairs = [];
  const inScope = (id) => previous.scopeIds?.has(id) || next.scopeIds?.has(id);
  for (const [to, from] of next.renamedFrom || []) {
    if (!inScope(from) && !inScope(to)) continue;
    if (previous.entityIds?.has(from) && !previous.entityIds?.has(to)
      && next.entityIds?.has(to) && !next.entityIds?.has(from)) pairs.push({ from, to });
  }
  return pairs;
}

// 改名是同一机构换了名称：把上一段事实中的旧名换成新名再比较，原下级不算改隶、
// 旧名不算撤、新名不算新出现。观察对象恰是改名一方时，下级与编制取另一方的。
/**
 * 在对比前后截面差异前将旧名实体 ID 映射对齐至改名后的新实体 ID，避免把单纯改名误报为撤销再新设。
 * @param {object} previous 前一截面事实
 * @param {object} next 后一截面事实
 * @param {Array<{ from: number, to: number }>} pairs 改名配对列表
 * @returns {object} 对齐改名后的旧事实副本
 */
function withRenamesApplied(previous, next, pairs) {
  const rename = new Map(pairs.map(({ from, to }) => [from, to]));
  const id = (value) => rename.get(value) ?? value;
  const ids = (values) => values == null ? values : [...new Set(values.map(id))].sort((a, b) => a - b);
  // 上一段新名本不存在，旧名的条目覆盖新名键下的条目。
  const remapKeys = (map, value = (item) => item) => {
    if (!map) return map;
    const result = new Map();
    for (const [key, item] of map) if (!rename.has(key)) result.set(key, value(item));
    for (const [key, item] of map) if (rename.has(key)) result.set(id(key), value(item));
    return result;
  };
  const childrenOf = (facts, parentId) => [...(facts.hierarchyParents || [])]
    .filter(([, parents]) => parents.includes(parentId)).map(([child]) => child).sort((a, b) => a - b);
  // 整棵下属树（取全局层级），供观察范围在改名前尚未包含旧名时补齐。
  const subtreeOf = (facts, rootId) => {
    const result = new Map();
    const pending = [rootId];
    while (pending.length) {
      for (const child of childrenOf(facts, pending.pop())) {
        if (result.has(child) || child === rootId) continue;
        result.set(child, facts.hierarchyParents.get(child) || []);
        pending.push(child);
      }
    }
    return result;
  };
  const translated = {
    ...previous,
    presence: remapKeys(previous.presence, ids),
    children: previous.children,
    staff: previous.staff,
    descendantParents: remapKeys(previous.descendantParents, ids),
    descendantStaff: remapKeys(previous.descendantStaff),
    entityIds: previous.entityIds && new Set([...previous.entityIds].map(id)),
    hierarchyParents: remapKeys(previous.hierarchyParents, ids),
    globalStaff: remapKeys(previous.globalStaff),
    globalStaffTypes: remapKeys(previous.globalStaffTypes),
    globalStaffMetadata: remapKeys(previous.globalStaffMetadata),
    scopeIds: previous.scopeIds && new Set([...previous.scopeIds].map(id)),
  };
  let adjustedNext = next;
  for (const { from, to } of pairs) {
    // 旧名的存续与下属树按新名计入上一段（观察新名时，改名前旧名可能不在观察范围）。
    if (translated.presence?.has(to)) translated.presence.set(to, ids(previous.hierarchyParents?.get(from) || []));
    for (const [child, parents] of subtreeOf(translated, to)) {
      if (child !== translated.focusId && !translated.descendantParents.has(child)) translated.descendantParents.set(child, parents);
    }
    if (previous.focusId === to) {
      // 观察新名：上一段它还不在，下级与编制取旧名的。
      translated.children = childrenOf(translated, to);
      translated.staff = translated.globalStaff?.get(to) || new Map();
    }
    if (next.focusId === from) {
      // 观察旧名：这一段它已改名，下级与编制取新名的；新名本身不算新增下属。
      if (next.descendantParents?.has(to)) translated.descendantParents.set(to, next.descendantParents.get(to));
      adjustedNext = { ...adjustedNext, children: childrenOf(next, to), staff: next.globalStaff?.get(to) || new Map() };
      translated.children = previous.children;
      translated.staff = previous.staff;
    }
  }
  return { previous: translated, next: adjustedNext };
}

/**
 * 两段之间的变化，供点击后说明“这一段变了什么”。
 * @returns {{appeared:number[], disappeared:number[], disappearedFrom:Array<{id, from}>,
 *   reparented:Array<{id, from, to}>,
 *   childrenAdded:number[], childrenRemoved:number[],
 *   staffAdded:Array<{official, quota}>, staffRemoved:Array<{official, quota}>, staffChanged:Array<{official, from, to}>,
 *   renamed:Array<{from, to}>}}
 */
export function diffFocusFacts(previous, next) {
  const renamed = renamePairs(previous, next);
  if (renamed.length) ({ previous, next } = withRenamesApplied(previous, next, renamed));
  const result = {
    appeared: [], disappeared: [], disappearedFrom: [], reparented: [],
    childrenAdded: [], childrenRemoved: [],
    staffAdded: [], staffRemoved: [], staffChanged: [],
    descendantChanges: [], descendantStaffChanges: [],
    relationChanges: [],
    ...(renamed.length ? { renamed } : {}),
  };
  const presenceIds = new Set([...previous.presence.keys(), ...next.presence.keys()]);
  for (const id of presenceIds) {
    const parents = next.presence.has(id) ? next.presence.get(id)
      : next.entityIds?.has(id) ? next.hierarchyParents?.get(id) || [] : null;
    const before = previous.presence.has(id) ? previous.presence.get(id)
      : previous.entityIds?.has(id) ? previous.hierarchyParents?.get(id) || [] : null;
    if (before == null && parents != null) result.appeared.push(id);
    else if (before != null && parents == null) {
      // 记下消失前的上级，供视图在原位置留下虚影。
      result.disappeared.push(id);
      result.disappearedFrom.push({ id, from: before });
    }
    else if (before != null && String(before) !== String(parents)) result.reparented.push({ id, from: before, to: parents });
  }
  const beforeChildren = new Set(previous.children);
  const afterChildren = new Set(next.children);
  result.childrenAdded = next.children.filter((id) => !beforeChildren.has(id));
  result.childrenRemoved = previous.children.filter((id) => !afterChildren.has(id));
  for (const [official, quota] of next.staff) {
    if (!previous.staff.has(official)) result.staffAdded.push({ official, quota });
    else if (previous.staff.get(official) !== quota || Object.keys(staffMetadataChange(previous, next, previous.focusId, official)).length) {
      const change = { official, from: previous.staff.get(official), to: quota };
      Object.assign(change, staffMetadataChange(previous, next, previous.focusId, official));
      result.staffChanged.push(change);
    }
  }
  for (const [official, quota] of previous.staff) {
    if (!next.staff.has(official) && !(previous.entityIds?.has(previous.focusId) && !next.entityIds?.has(previous.focusId))) result.staffRemoved.push({ official, quota });
  }
  const beforeDescendants = previous.descendantParents || new Map();
  const afterDescendants = next.descendantParents || new Map();
  const changedLineage = new Set([...presenceIds].filter(id => previous.presence.has(id) !== next.presence.has(id)));
  const entersThroughLineage = (id) => {
    const pending = [id], seen = new Set();
    while (pending.length) {
      const current = pending.pop();
      if (changedLineage.has(current)) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      pending.push(...(previous.hierarchyParents?.get(current) || []), ...(next.hierarchyParents?.get(current) || []));
    }
    return false;
  };
  const directlyReported = new Set([
    ...result.childrenAdded, ...result.childrenRemoved, ...result.appeared,
    ...result.disappeared, ...result.reparented.map((change) => change.id),
  ]);
  for (const id of [...new Set([...beforeDescendants.keys(), ...afterDescendants.keys()])].sort((a, b) => a - b)) {
    if (directlyReported.has(id)) continue;
    const before = beforeDescendants.get(id);
    const after = afterDescendants.get(id);
    if (before && after && String(before) === String(after)) continue;
    // 仅关联范围改变，不代表后继原有的下属机构也在此刻新增/改隶。
    if (changedLineage.size && entersThroughLineage(id) && previous.entityIds?.has(id) && next.entityIds?.has(id)
      && String(previous.hierarchyParents?.get(id) || []) === String(next.hierarchyParents?.get(id) || [])) continue;
    result.descendantChanges.push({
      id,
      from: previous.hierarchyParents?.get(id) || before || [],
      to: next.hierarchyParents?.get(id) || after || [],
      existsBefore: previous.entityIds?.has(id) ?? before != null,
      existsAfter: next.entityIds?.has(id) ?? after != null,
      inScopeBefore: before != null, inScopeAfter: after != null,
    });
  }
  const beforeStaff = previous.descendantStaff || new Map();
  const afterStaff = next.descendantStaff || new Map();
  for (const org of [...new Set([...beforeDescendants.keys(), ...afterDescendants.keys(), ...beforeStaff.keys(), ...afterStaff.keys()])].sort((a, b) => a - b)) {
    const before = (previous.globalStaff || beforeStaff).get(org) || new Map();
    const after = (next.globalStaff || afterStaff).get(org) || new Map();
    for (const official of [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b)) {
      const metadataChange = staffMetadataChange(previous, next, org, official);
      if (before.has(official) && after.has(official) && before.get(official) === after.get(official) && !Object.keys(metadataChange).length) continue;
      if (!after.has(official) && previous.entityIds?.has(org) && !next.entityIds?.has(org)) continue;
      const change = { org, official,
        kind: !before.has(official) ? "added" : !after.has(official) ? "removed" : "changed",
        from: before.get(official) ?? null, to: after.get(official) ?? null };
      Object.assign(change, metadataChange);
      result.descendantStaffChanges.push(change);
    }
  }
  const scopeIds = new Set([...(previous.scopeIds || []), ...(next.scopeIds || [])]);
  const relatedEvents = (facts) => new Map((facts.globalRelationEvents || facts.relationEvents || [])
    .filter((event) => scopeIds.has(event.source) || scopeIds.has(event.target)).map((event) => [event.key, event]));
  const beforeRelations = relatedEvents(previous);
  const afterRelations = relatedEvents(next);
  // 改名本身的前后演变已由 renamed 表达，不再作为关系变化重复标注。
  const isRename = (event) => renamed.some(({ from, to }) => event.source === from && event.target === to);
  for (const [key, event] of afterRelations) if (!beforeRelations.has(key) && !isRename(event)) result.relationChanges.push({ ...event, kind: "added" });
  for (const [key, event] of beforeRelations) if (!afterRelations.has(key)) result.relationChanges.push({ ...event, kind: "removed" });
  return result;
}

const RELATION_KEYS = [
  ["hierarchyEdges", "parent", "child"],
  ["staffEdges", "org", "official"],
  ["evolutionEdges", "source", "target"],
  ["collectiveInstanceEdges", "collective", "instance"],
];

// 可能改变焦点画面的时间点（每个数据集、每个焦点只算一次）：
// 焦点、历史可达的所有下级及官职、直接前身后继的时间点与相关关系时刻。
// 候选可以宽于真实变化，最终以完整子树的截面事实过滤普通记载。
const relevantTimepointCache = new WeakMap();
/**
 * 筛选并缓存可能引发焦点机构邻域发生年内变化的时间点列表。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {Set<number>} lineage 演变关联集合
 * @returns {Array<object>} 相关时间点数组
 */
function relevantTimepoints(data, focusId, lineage) {
  if (!relevantTimepointCache.has(data)) relevantTimepointCache.set(data, new Map());
  const byFocus = relevantTimepointCache.get(data);
  if (byFocus.has(focusId)) return byFocus.get(focusId);
  const core = new Set([focusId, ...lineage]);
  // 历史上曾可达的全部后代均进入候选集合，避免漏掉孙级及更深层的年内设撤。
  const pending = [focusId, ...lineage];
  const descendants = new Set(pending);
  const childrenByParent = new Map();
  for (const edge of data?.hierarchyEdges || []) {
    if (!childrenByParent.has(edge.parent)) childrenByParent.set(edge.parent, []);
    childrenByParent.get(edge.parent).push(edge.child);
  }
  while (pending.length) {
    for (const child of childrenByParent.get(pending.pop()) || []) {
      if (descendants.has(child)) continue;
      descendants.add(child);
      pending.push(child);
    }
  }
  for (const id of descendants) core.add(id);
  for (const edge of data?.staffEdges || []) {
    if (descendants.has(edge.org)) core.add(edge.official);
  }
  const neighborhood = new Set(core);
  for (const id of core) for (const neighbor of focusNeighborhood(data, id)) neighborhood.add(neighbor);
  const ids = new Set();
  const relationMoments = new Set();
  for (const [key, a, b] of RELATION_KEYS) {
    for (const edge of data?.[key] || []) {
      const touchesCore = core.has(edge[a]) || core.has(edge[b]);
      // 相关实体的改隶（如下级拨入别处）、演变与统称归属也会改变焦点画面；编制则只看焦点自身。
      const structuralOfNeighbor = key !== "staffEdges" && (neighborhood.has(edge[a]) || neighborhood.has(edge[b]));
      if (!touchesCore && !structuralOfNeighbor) continue;
      for (const state of edge.states || []) {
        const moment = state.effective_moment ?? state.effective_year;
        if (Number.isFinite(moment)) relationMoments.add(moment);
        if (state.subject_timepoint_id != null) ids.add(state.subject_timepoint_id);
        if (state.object_timepoint_id != null) ids.add(state.object_timepoint_id);
      }
      for (const period of edge.periods || []) {
        if (Number.isFinite(period.start)) relationMoments.add(period.start);
        if (Number.isFinite(period.end)) relationMoments.add(period.end + 1);
      }
    }
  }
  const result = [];
  for (const entityId of neighborhood) {
    for (const timepoint of data?.timepoints?.[entityId] || []) {
      const lifecycle = timepoint.lifecycle_effect === "activate" || timepoint.lifecycle_effect === "deactivate";
      if (core.has(entityId) || lifecycle || ids.has(timepoint.id)) result.push(timepoint);
    }
  }
  // 无独立时间点的关系时刻也必须参加分段；不把计算锚点冒充原始月日。
  for (const moment of relationMoments) result.push({ candidateMoment: moment });
  byFocus.set(focusId, result);
  return result;
}

// 可能出现年内分段的年份（焦点相关记载里有月日的年份），升序。
/**
 * 列举焦点机构邻域内含有精确月日记载（非年首年尾）的候选年份列表。
 * @param {object} data 核心数据集
 * @param {number|null} focusId 焦点机构 ID
 * @returns {number[]} 升序候选年份数组
 */
export function intraYearCandidateYears(data, focusId) {
  if (focusId == null) return [];
  const years = new Set();
  for (const timepoint of relevantTimepoints(data, focusId, focusLineage(data, focusId))) {
    const moment = timepoint.candidateMoment ?? timepointMoment(timepoint);
    if (moment != null && moment !== Math.floor(moment)) years.add(Math.floor(moment));
  }
  return [...years].sort((a, b) => a - b);
}

// 标签取该时刻的月日原文，如“五月二十一日”“闰十月二十五日”。
/**
 * 提取时间点的原始月日纪年短标签（缺省为 `'月日不详'`）。
 * @param {object} timepoint 时间点记录
 * @returns {string} 月日短标签
 */
function momentLabel(timepoint) {
  return `${timepoint.month_text || ""}${timepoint.day_text || ""}` || "月日不详";
}

/**
 * @returns {Array<{moment:number, label:string, isYearStart:boolean, changes:object}>}
 *   少于两段时返回空数组（该年对该机构无需分段）。
 */
export function intraYearStages(data, year, focusId, { buildSnapshot = buildMomentSnapshot } = {}) {
  if (focusId == null) return [];
  const lineage = focusLineage(data, focusId);
  const labels = new Map();
  for (const timepoint of relevantTimepoints(data, focusId, lineage)) {
    const moment = timepoint.candidateMoment ?? timepointMoment(timepoint);
    if (moment == null || Math.floor(moment) !== year || moment === year) continue;
    if (!labels.has(moment)) labels.set(moment, timepoint.candidateMoment != null ? "年内变化" : momentLabel(timepoint));
  }
  if (!labels.size) return [];
  const stages = [];
  let previousFacts = focusFacts(buildSnapshot(data, year - 1 + YEAR_END_FRACTION), focusId, lineage);
  let previousSignature = null;
  for (const moment of [year, ...[...labels.keys()].sort((a, b) => a - b)]) {
    const snapshot = buildSnapshot(data, moment);
    const signature = focusSignature(snapshot, focusId, lineage);
    if (signature === previousSignature) continue;
    const facts = focusFacts(snapshot, focusId, lineage);
    stages.push({
      moment,
      label: moment === year ? "年初" : labels.get(moment),
      isYearStart: moment === year,
      changes: diffFocusFacts(previousFacts, facts),
    });
    previousFacts = facts;
    previousSignature = signature;
  }
  return stages.length > 1 ? stages : [];
}
