import { YEAR_END_FRACTION, buildMomentSnapshot, timepointMoment, governanceSeatEntityIds, buildYearSnapshot } from "./snapshot.js";
import { CENTRAL_GROUP_NAMES } from "./hierarchy_model.js";
import { navigationDataIdentity } from "../state/persistence.js";

/**
 * 跨时间点截面对比工具：格式化含年内分月阶段的时间刻点描述与对比状态。
 */
// 任意两截面比较：输入年份后只列出该年真实存在的截面。
// 观察机构该年有年内分段时，按分段列出（年初与各次变化的原文日期），
// 最后一段即年末；没有分段时该年只有一个截面（年初即年末），记为“全年”。


/**
 * @param stages 观察机构该年的年内分段（intraYearStages 的结果，可为空）
 * @returns {Array<{key, label, moment:number|null}>} moment 为 null 表示年末。
 */
export function compareStageOptions(year, stages = []) {
  // 无年内变化：只记年份的事件都在年初生效，年初与年末是同一截面。
  if (!stages.length) return [{ key: "year", label: "全年", title: "该年观察机构无年内变化，年初至年末相同", moment: null }];
  return stages.map((stage, index) => {
    const isLast = index === stages.length - 1;
    return {
      key: `s${index}`,
      label: isLast && !stage.isYearStart ? `${stage.label}（至年末）` : stage.label,
      // 最后一段与年末截面相同，统一记为年末，与年内分段按钮一致。
      moment: isLast ? null : stage.moment,
    };
  });
}

// 画面上当前时刻的文字：年末 / 年初 / 分段原文。
/**
 * 将年份与浮点时刻格式化为“某年年初 / 年内阶段 / 年末”可读文本。
 * @param {number} year 公元年份
 * @param {number|null} moment 浮点时刻值
 * @param {string} [stageLabel=''] 年内阶段标签
 * @returns {string} 格式化后的时刻文本
 */
export function momentText(year, moment, stageLabel = "") {
  if (moment == null || moment - year >= YEAR_END_FRACTION) return `${year}年年末`;
  if (moment === year) return `${year}年年初`;
  return `${year}年${stageLabel || "年内"}`;
}

/**
 * 同年多阶段（年初、各精确纪年月份、年末）截面差异检测工具：围绕焦点机构识别年内真实发生的设废、改隶、改名与编制变化。
 */
// 年内分段：同一年里选中机构发生多次（有月日的）变化时，把该年拆成若干阶段，
// 每段对应一个截面。看选中机构本身是否存在、上级、下级与编制，以及它的前身、
// 后继（前后演变关系）是否存在、隶属何处，以及任意深度下属机构与其编制。
// 每段附带相对上一段（首段相对上年末）的变化，点击后据此说明变了什么。
// 只知年份的记载算在年初。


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

/**
 * 跨年份机构结构变迁索引与截面过渡归因模型：统一整合显式演变关系、上下级改隶、设废复置与改组事件，供跳转与焦点保持使用。
 */
const CHANGE_TYPE_ORDER = new Map([
  ["evolve", 0],
  ["unclassified", 1],
  ["reparent", 2],
  ["reorganize", 3],
  ["restore", 4],
  ["create", 5],
  ["remove", 6],
  ["move", 7],
]);

export const CHANGE_TYPE_LABELS = Object.freeze({
  move: "位置变化",
  reparent: "隶属变化",
  reorganize: "改置",
  create: "新设",
  remove: "撤销",
  restore: "恢复",
  evolve: "前后演变",
  unclassified: "未分类演变",
});

/**
 * 将非空输入转为有限数值，无效返回 `null`。
 * @param {any} value 原始值
 * @returns {number|null} 有限数值或 `null`
 */
function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * 将数字字符串或数值规整为统一主键类型。
 * @param {any} value 原始 ID
 * @returns {number|string|null} 规整后的 ID
 */
function normalizeId(value) {
  const numeric = finiteNumber(value);
  return numeric ?? value ?? null;
}

/**
 * 提取时间点在宋代已解析纪年下的发生年份（排除宋前、未载与未决时间点）。
 * @param {object|null} source 时间点或时间摘要
 * @returns {number|null} 公元年份或 `null`
 */
function endpointYear(source) {
  if (!source) return null;
  const timeType = String(source.time_type ?? source.timeType ?? "");
  if (["pre_song", "undated", "unresolved"].includes(timeType)) return null;
  const start = finiteNumber(source.year_start ?? source.yearStart);
  const end = finiteNumber(source.year_end ?? source.yearEnd);
  return timeType === "bounded" ? (end ?? start) : (start ?? end);
}

/**
 * 推算演变或结构变更关系的生效公元年份。
 * @param {object} relation 关系记录
 * @param {Map<any, object>} timepointById 时间点索引
 * @returns {number|null} 关系发生年份
 */
function relationYear(relation, timepointById) {
  const explicit = finiteNumber(
    relation.effective_year ?? relation.effectiveYear ?? relation.year,
  );
  if (explicit != null) return explicit;
  const sourceTime = relation.source_time ?? relation.sourceTime;
  const targetTime = relation.target_time ?? relation.targetTime;
  const years = [
    endpointYear(sourceTime),
    endpointYear(targetTime),
    endpointYear(timepointById.get(normalizeId(
      relation.source_timepoint_id ?? relation.sourceTimepointId
        ?? relation.subject_timepoint_id,
    ))),
    endpointYear(timepointById.get(normalizeId(
      relation.target_timepoint_id ?? relation.targetTimepointId
        ?? relation.object_timepoint_id,
    ))),
  ].filter((year) => year != null);
  return years.length ? Math.max(...years) : null;
}

/**
 * 提取多方或二元结构变更关系中的来源方（`source`）与承接方（`target`）成员列表。
 * @param {object} relation 关系记录
 * @param {Map<any, object>} timepointById 时间点索引
 * @returns {Array<{ role: 'source'|'target', entityId: number|string, timepointId?: any }>} 角色成员数组
 */
function relationMembers(relation, timepointById) {
  if (Array.isArray(relation.members) && relation.members.length) {
    return relation.members.map((member) => ({
      role: ["target", "receiver", "object", "后继", "接受者"].includes(member.role)
        ? "target"
        : "source",
      entityId: normalizeId(member.entity_id ?? member.entityId),
      timepointId: normalizeId(member.timepoint_id ?? member.timepointId),
      year: endpointYear(member)
        ?? endpointYear(timepointById.get(normalizeId(member.timepoint_id ?? member.timepointId))),
      rawTime: String(member.raw_time ?? member.rawTime ?? member.time ?? ""),
    })).filter((member) => member.entityId != null);
  }
  const sourceTimepointId = normalizeId(
    relation.source_timepoint_id ?? relation.sourceTimepointId
      ?? relation.subject_timepoint_id,
  );
  const targetTimepointId = normalizeId(
    relation.target_timepoint_id ?? relation.targetTimepointId
      ?? relation.object_timepoint_id,
  );
  return [
    {
      role: "source",
      entityId: normalizeId(
        relation.source ?? relation.source_entity_id ?? relation.sourceEntityId
          ?? relation.subject_entity_id,
      ),
      timepointId: sourceTimepointId,
      year: endpointYear(relation.source_time ?? relation.sourceTime)
        ?? endpointYear(timepointById.get(sourceTimepointId)),
      rawTime: String(
        relation.source_time?.raw_time ?? relation.sourceTime?.rawTime
          ?? timepointById.get(sourceTimepointId)?.time ?? "",
      ),
    },
    {
      role: "target",
      entityId: normalizeId(
        relation.target ?? relation.target_entity_id ?? relation.targetEntityId
          ?? relation.object_entity_id,
      ),
      timepointId: targetTimepointId,
      year: endpointYear(relation.target_time ?? relation.targetTime)
        ?? endpointYear(timepointById.get(targetTimepointId)),
      rawTime: String(
        relation.target_time?.raw_time ?? relation.targetTime?.rawTime
          ?? timepointById.get(targetTimepointId)?.time ?? "",
      ),
    },
  ].filter((member) => member.entityId != null);
}

/**
 * 按引用键列表去重收集对应的文献出处与逐字引文记录。
 * @param {object} data 核心数据集
 * @param {string[]} keys 引用键数组
 * @returns {Array<object>} 去重后的引用列表
 */
function citationValues(data, keys) {
  const seen = new Set();
  return keys.flatMap((key) => data?.citations?.[key] || []).filter((item) => {
    const identity = item.id ?? `${item.citation || ""}:${item.quotation || ""}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

/**
 * 构造标准化的结构变迁事件对象（含来源/后继实体集合、发生年、事件说明与引文证据）。
 * @param {object} data 核心数据集
 * @param {object} source 变迁原始字段
 * @returns {object} 标准化结构变迁对象
 */
function makeChange(data, source) {
  const citationKeys = [...new Set((source.citationKeys || []).filter(Boolean))];
  return {
    type: source.type,
    sourceIds: [...new Set(source.sourceIds || [])],
    targetIds: [...new Set(source.targetIds || [])],
    fromYear: source.fromYear ?? source.year,
    toYear: source.toYear ?? source.year,
    eventYear: source.year,
    eventTime: source.eventTime || (source.year != null ? `${source.year}年` : "时间未明"),
    eventText: source.eventText || CHANGE_TYPE_LABELS[source.type] || "结构变化",
    citationKeys,
    citations: citationValues(data, citationKeys),
    quotation: source.quotation || "",
    certainty: source.certainty || "structural",
    focusEntityId: source.focusEntityId ?? source.targetIds?.[0] ?? source.sourceIds?.[0] ?? null,
    relationId: source.relationId ?? null,
    relationGroupId: source.relationGroupId ?? null,
    previousParentId: source.previousParentId ?? null,
    nextParentId: source.nextParentId ?? null,
    key: source.key,
  };
}

/**
 * 将一条结构变迁记录挂载至所有涉及实体（来源、目标、前后父机构）的按实体索引桶中。
 * @param {Map<any, Array<object>>} byEntity 实体变迁映射
 * @param {object} change 结构变迁对象
 */
function addChange(byEntity, change) {
  const ids = new Set([...change.sourceIds, ...change.targetIds]);
  if (change.type === "reparent") {
    ids.add(change.previousParentId);
    ids.add(change.nextParentId);
  }
  for (const entityId of ids) {
    if (entityId == null) continue;
    if (!byEntity.has(entityId)) byEntity.set(entityId, []);
    byEntity.get(entityId).push(change);
  }
}

/**
 * 提取时间点的事件简述或引文作为变迁说明文本。
 * @param {object} timepoint 时间点对象
 * @param {string} fallback 兜底说明文本
 * @returns {string} 变迁事件文本
 */
function changeEventText(timepoint, fallback) {
  return String(timepoint.event || timepoint.quotation || fallback);
}

/**
 * 生成同组复合演变关系的归并分组键。
 * @param {object} relation 关系记录
 * @param {number} index 数组序号
 * @returns {string} 分组键
 */
function relationGroupKey(relation, index) {
  const explicit = relation.relation_group_id ?? relation.relationGroupId
    ?? relation.change_event_id ?? relation.changeEventId;
  return explicit != null ? `group:${explicit}` : `relation:${relation.id ?? index}`;
}

/**
 * 将显式前后演变及复合变更关系归一化为标准结构变迁列表。
 * @param {object} data 核心数据集
 * @param {Map<any, object>} timepointById 时间点索引
 * @returns {Array<object>} 显式演变变迁数组
 */
function normalizeExplicitRelations(data, timepointById) {
  const sources = Array.isArray(data?.changeRelations)
    ? data.changeRelations
    : (data?.evolutionEdges || []);
  const groups = new Map();
  sources.forEach((relation, index) => {
    const key = relationGroupKey(relation, index);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ relation, index });
  });
  return [...groups.entries()].map(([groupKey, members]) => {
    const relationMembersList = members.flatMap(({ relation }) => (
      relationMembers(relation, timepointById)
    ));
    const sourceIds = relationMembersList
      .filter((member) => member.role === "source")
      .map((member) => member.entityId);
    const targetIds = relationMembersList
      .filter((member) => member.role === "target")
      .map((member) => member.entityId);
    const years = members
      .map(({ relation }) => relationYear(relation, timepointById))
      .filter((year) => year != null);
    const memberTimes = relationMembersList
      .map((member) => member.rawTime)
      .filter(Boolean);
    const first = members[0].relation;
    const relationIds = members.map(({ relation }) => relation.id).filter((id) => id != null);
    const classification = String(
      first.classification_status ?? first.classificationStatus ?? "",
    );
    const unclassified = classification === "unclassified"
      || String(first.relation_type ?? first.relationType) === "前后演变"
      || sourceIds.length !== 1
      || targetIds.length !== 1;
    const year = years.length ? Math.max(...years) : null;
    return makeChange(data, {
      type: unclassified ? "unclassified" : "evolve",
      sourceIds,
      targetIds,
      year,
      eventTime: [...new Set(memberTimes)].join(" / ") || (year != null ? `${year}年` : "时间未明"),
      eventText: String(
        first.display_relation_type ?? first.displayRelationType
          ?? first.relation_subtype ?? first.relationSubtype
          ?? first.relation_type ?? first.relationType ?? "前后演变",
      ),
      citationKeys: relationIds.map((id) => `R${id}`),
      quotation: members.map(({ relation }) => relation.quotation).filter(Boolean).join("；"),
      certainty: "explicit",
      relationId: relationIds.length === 1 ? relationIds[0] : null,
      relationGroupId: groupKey,
      key: `explicit:${groupKey}`,
    });
  }).filter((change) => change.eventYear != null);
}

/**
 * 推算单条上下级隶属状态的生效公元年份。
 * @param {object} state 层级边状态
 * @param {Map<any, object>} timepointById 时间点索引
 * @returns {number|null} 生效年份
 */
function hierarchyStateYear(state, timepointById) {
  const explicit = finiteNumber(state.effective_year ?? state.effectiveYear);
  if (explicit != null) return explicit;
  const years = [state.subject_timepoint_id, state.object_timepoint_id]
    .map((id) => endpointYear(timepointById.get(normalizeId(id))))
    .filter((year) => year != null);
  return years.length ? Math.max(...years) : null;
}

/**
 * 扫描各机构历年父节点变化，生成初隶与改隶（`reparent`）结构变迁记录。
 * @param {object} data 核心数据集
 * @param {Map<any, object>} timepointById 时间点索引
 * @param {Map<any, object>} entityById 实体映射表
 * @returns {Array<object>} 层级改隶变迁数组
 */
function normalizeHierarchyChanges(data, timepointById, entityById) {
  const histories = new Map();
  for (const edge of data?.hierarchyEdges || []) {
    const states = edge.states?.length
      ? edge.states
      : (edge.periods || []).map((period) => ({ effective_year: period.start }));
    for (const state of states) {
      const year = hierarchyStateYear(state, timepointById);
      if (year == null || edge.child == null || edge.parent == null) continue;
      if (!histories.has(edge.child)) histories.set(edge.child, []);
      histories.get(edge.child).push({
        year,
        parentId: edge.parent,
        relationId: state.id ?? edge.id,
        timepointId: state.object_timepoint_id,
      });
    }
  }
  const changes = [];
  for (const [entityId, records] of histories) {
    records.sort((a, b) => a.year - b.year || Number(a.relationId) - Number(b.relationId));
    const recordsByYear = new Map();
    for (const record of records) {
      if (!recordsByYear.has(record.year)) recordsByYear.set(record.year, []);
      recordsByYear.get(record.year).push(record);
    }
    let previousRecord = null;
    for (const yearRecords of recordsByYear.values()) {
      const parentIds = new Set(yearRecords.map((record) => record.parentId));
      if (parentIds.size !== 1) {
        previousRecord = null;
        continue;
      }
      const record = yearRecords.at(-1);
      if (!previousRecord) {
        previousRecord = record;
        continue;
      }
      if (record.parentId === previousRecord.parentId) {
        previousRecord = record;
        continue;
      }
      const timepoint = timepointById.get(normalizeId(record.timepointId)) || {};
      changes.push(makeChange(data, {
        type: "reparent",
        sourceIds: [entityId],
        targetIds: [entityId],
        year: record.year,
        eventTime: timepoint.time || `${record.year}年`,
        eventText: changeEventText(
          timepoint,
          `由${entityById.get(previousRecord.parentId)?.title || `#${previousRecord.parentId}`}改隶`
            + `${entityById.get(record.parentId)?.title || `#${record.parentId}`}`,
        ),
        citationKeys: [
          record.relationId != null ? `R${record.relationId}` : null,
          record.timepointId != null ? `T${record.timepointId}` : null,
        ],
        focusEntityId: entityId,
        relationId: record.relationId,
        previousParentId: previousRecord.parentId,
        nextParentId: record.parentId,
        key: `reparent:${entityId}:${record.year}:${previousRecord.parentId}:${record.parentId}`,
      }));
      previousRecord = record;
    }
  }
  return changes;
}

/**
 * 扫描各实体时间点序列，生成设立、罢废与复置生命周期变迁记录。
 * @param {object} data 核心数据集
 * @param {Map<any, object>} timepointById 时间点索引
 * @returns {Array<object>} 生命周期变迁数组
 */
function normalizeLifecycleChanges(data, timepointById) {
  const changes = [];
  for (const [entityIdText, items] of Object.entries(data?.timepoints || {})) {
    const entityId = normalizeId(entityIdText);
    const ordered = [...items]
      .map((item) => ({ item, year: endpointYear(item) }))
      .filter(({ year }) => year != null)
      .sort((a, b) => a.year - b.year || Number(a.item.id) - Number(b.item.id));
    let deactivated = false;
    for (const { item, year } of ordered) {
      const effect = String(item.lifecycle_effect ?? item.lifecycleEffect ?? "preserve");
      if (effect !== "activate" && effect !== "deactivate") continue;
      const type = effect === "deactivate" ? "remove" : deactivated ? "restore" : "create";
      changes.push(makeChange(data, {
        type,
        sourceIds: effect === "deactivate" ? [entityId] : [],
        targetIds: effect === "activate" ? [entityId] : [],
        year,
        eventTime: item.time || `${year}年`,
        eventText: changeEventText(item, CHANGE_TYPE_LABELS[type]),
        citationKeys: item.id != null ? [`T${item.id}`] : [],
        quotation: item.quotation || "",
        focusEntityId: entityId,
        key: `lifecycle:${entityId}:${item.id ?? year}:${type}`,
      }));
      deactivated = effect === "deactivate";
    }
  }
  return changes;
}

/**
 * 收集已被显式演变或生命周期变迁认领的时间点 ID 集合，避免重复归因。
 * @param {Array<object>} changes 已生成的变迁列表
 * @returns {Set<any>} 已认领时间点 ID 集合
 */
function claimedTimepointIds(changes) {
  return new Set((changes || []).flatMap((change) => (
    (change.citationKeys || [])
      .filter((key) => String(key).startsWith("T"))
      .map((key) => normalizeId(String(key).slice(1)))
  )));
}

/**
 * 补充提取尚未被关系认领的独立改组（`reorganize`）等结构性时间点记录。
 * @param {object} data 核心数据集
 * @param {Map<any, object>} timepointById 时间点索引
 * @param {Set<any>} [claimedIds=new Set()] 已认领时间点集合
 * @returns {Array<object>} 补充结构变迁数组
 */
function normalizeRecordedStructuralChanges(data, timepointById, claimedIds = new Set()) {
  const changes = [];
  for (const timepoint of timepointById.values()) {
    const eventType = String(timepoint.event_type ?? timepoint.eventType ?? "");
    const type = eventType === "reorganize"
      ? "reorganize"
      : eventType === "affiliation_change"
        ? "reparent"
        : null;
    const year = endpointYear(timepoint);
    const entityId = normalizeId(timepoint.entity_id ?? timepoint.entityId);
    if (!type || year == null || entityId == null || claimedIds.has(normalizeId(timepoint.id))) {
      continue;
    }
    changes.push(makeChange(data, {
      type,
      sourceIds: [entityId],
      targetIds: [entityId],
      year,
      eventTime: timepoint.time || `${year}年`,
      eventText: changeEventText(timepoint, CHANGE_TYPE_LABELS[type]),
      citationKeys: timepoint.id != null ? [`T${timepoint.id}`] : [],
      quotation: timepoint.quotation || "",
      certainty: "explicit",
      focusEntityId: entityId,
      key: `recorded-structure:${entityId}:${timepoint.id ?? year}:${type}`,
    }));
  }
  return changes;
}

/**
 * 按发生年份、变迁类型优先级与唯一键对变迁记录做稳定排序。
 * @param {object} a 变迁记录 A
 * @param {object} b 变迁记录 B
 * @returns {number} 比较差值
 */
function compareChanges(a, b) {
  return a.eventYear - b.eventYear
    || (CHANGE_TYPE_ORDER.get(a.type) ?? 99) - (CHANGE_TYPE_ORDER.get(b.type) ?? 99)
    || String(a.key).localeCompare(String(b.key), "zh", { numeric: true });
}

/**
 * 为整个数据集构建统一的全量结构变迁序列与按实体查询索引。
 * @param {object} data 核心数据集
 * @returns {{ changes: Array<object>, byEntity: Map<any, Array<object>> }} 结构变迁总索引
 */
export function buildStructuralChangeIndex(data) {
  const entityById = new Map((data?.entities || []).map((entity) => [entity.id, entity]));
  const timepointById = new Map();
  for (const [entityIdText, items] of Object.entries(data?.timepoints || {})) {
    for (const item of items || []) {
      timepointById.set(normalizeId(item.id), {
        ...item,
        entity_id: normalizeId(item.entity_id ?? item.entityId ?? entityIdText),
      });
    }
  }
  const explicitChanges = normalizeExplicitRelations(data, timepointById);
  const hierarchyChanges = normalizeHierarchyChanges(data, timepointById, entityById);
  const lifecycleChanges = normalizeLifecycleChanges(data, timepointById);
  const recordedStructuralChanges = normalizeRecordedStructuralChanges(
    data,
    timepointById,
    claimedTimepointIds([...hierarchyChanges, ...lifecycleChanges]),
  );
  const changes = [
    ...explicitChanges,
    ...hierarchyChanges,
    ...recordedStructuralChanges,
    ...lifecycleChanges,
  ].sort(compareChanges);
  const byEntity = new Map();
  changes.forEach((change) => addChange(byEntity, change));
  for (const items of byEntity.values()) items.sort(compareChanges);
  return { changes, byEntity, entityById, timepointById };
}

/**
 * 查询单个实体参与的全部历年结构变迁记录。
 * @param {object} index 结构变迁索引
 * @param {number|string} entityId 实体 ID
 * @returns {Array<object>} 该实体的有序变迁列表
 */
export function changesForEntity(index, entityId) {
  return index?.byEntity?.get(normalizeId(entityId)) || [];
}

/**
 * 合并查询多个实体的去重历年结构变迁记录。
 * @param {object} index 结构变迁索引
 * @param {Iterable<number|string>} entityIds 实体 ID 集合
 * @returns {Array<object>} 合并排序后的去重变迁列表
 */
export function changesForEntities(index, entityIds) {
  const keys = new Set();
  const changes = [];
  for (const entityId of entityIds || []) {
    for (const change of changesForEntity(index, entityId)) {
      if (keys.has(change.key)) continue;
      keys.add(change.key);
      changes.push(change);
    }
  }
  return changes.sort(compareChanges);
}

/**
 * 汇总一组实体在指定公元年份发生的结构变迁分类摘要。
 * @param {object} index 结构变迁索引
 * @param {Iterable<number|string>} entityIds 实体 ID 集合
 * @param {number} year 公元年份
 * @returns {object} 当年变迁汇总摘要
 */
export function changeSummaryForEntities(index, entityIds, year) {
  const keys = new Set();
  const changes = [];
  for (const entityId of entityIds || []) {
    for (const change of changesForEntity(index, entityId)) {
      if (keys.has(change.key)) continue;
      keys.add(change.key);
      changes.push(change);
    }
  }
  const pastChanges = changes.filter((change) => change.eventYear < year);
  const currentChanges = changes.filter((change) => change.eventYear === year);
  const futureChanges = changes.filter((change) => change.eventYear > year);
  const pastYear = pastChanges.length
    ? Math.max(...pastChanges.map((change) => change.eventYear))
    : null;
  const futureYear = futureChanges.length
    ? Math.min(...futureChanges.map((change) => change.eventYear))
    : null;
  return {
    past: pastYear == null ? null : {
      year: pastYear,
      distance: year - pastYear,
      count: pastChanges.filter((change) => change.eventYear === pastYear).length,
    },
    current: currentChanges.length ? { year, distance: 0, count: currentChanges.length } : null,
    future: futureYear == null ? null : {
      year: futureYear,
      distance: futureYear - year,
      count: futureChanges.filter((change) => change.eventYear === futureYear).length,
    },
    total: changes.length,
  };
}

/**
 * 查询单个实体在指定公元年份发生的结构变迁分类摘要。
 * @param {object} index 结构变迁索引
 * @param {number|string} entityId 实体 ID
 * @param {number} year 公元年份
 * @returns {object} 当年变迁汇总摘要
 */
export function changeSummaryForEntity(index, entityId, year) {
  return changeSummaryForEntities(index, [entityId], year);
}

/**
 * 从截面快照层级边提取 `child -> parent` 映射表。
 * @param {object|null} snapshot 截面快照
 * @returns {Map<number, number>} 子机构到父机构的映射
 */
function parentMap(snapshot) {
  return new Map((snapshot?.hierarchyEdges || []).map((edge) => [edge.child, edge.parent]));
}

/**
 * 判断事件年份是否落在从 `fromYear` 切往 `toYear` 的有向过渡区间内。
 * @param {number} year 事件年份
 * @param {number} fromYear 切换前年份
 * @param {number} toYear 切换后目标年份
 * @returns {boolean} 是否属于本次跨年过渡区间
 */
function yearInTransition(year, fromYear, toYear) {
  if (fromYear < toYear) return year > fromYear && year <= toYear;
  if (fromYear > toYear) return year >= toYear && year < fromYear;
  return year === fromYear;
}

/**
 * 对比前后两个年份截面并关联期间发生的历史变迁记录，输出出现、消失、改隶与演变转移明细。
 * @param {object} options 数据集、变迁索引、起止快照、起止年份与焦点实体 ID
 * @returns {object} 截面过渡差异与归因结果
 */
export function buildSnapshotTransition({
  data,
  index = buildStructuralChangeIndex(data),
  fromSnapshot,
  toSnapshot,
  fromYear,
  toYear,
  focusEntityId = null,
}) {
  const fromIds = fromSnapshot?.entityIds || new Set();
  const toIds = toSnapshot?.entityIds || new Set();
  const oldParents = parentMap(fromSnapshot);
  const newParents = parentMap(toSnapshot);
  const changes = [];
  const explicitEndpointIds = new Set();
  for (const change of index.changes) {
    if (!["evolve", "unclassified"].includes(change.type)) continue;
    if (!yearInTransition(change.eventYear, fromYear, toYear)) continue;
    changes.push({ ...change, fromYear, toYear, focusEntityId: focusEntityId ?? change.focusEntityId });
    [...change.sourceIds, ...change.targetIds].forEach((id) => explicitEndpointIds.add(id));
  }
  for (const entityId of fromIds) {
    if (!toIds.has(entityId)) {
      if (!explicitEndpointIds.has(entityId)) {
        const lifecycle = changesForEntity(index, entityId).find((change) => (
          change.type === "remove" && yearInTransition(change.eventYear, fromYear, toYear)
        ));
        changes.push(lifecycle
          ? { ...lifecycle, fromYear, toYear, focusEntityId: focusEntityId ?? entityId }
          : makeChange(data, {
            type: "remove",
            sourceIds: [entityId],
            targetIds: [],
            year: toYear,
            fromYear,
            toYear,
            eventText: "目标年份中已不再出现",
            focusEntityId: focusEntityId ?? entityId,
            key: `snapshot-remove:${entityId}:${fromYear}:${toYear}`,
          }));
      }
      continue;
    }
    const previousParentId = oldParents.get(entityId) ?? null;
    const nextParentId = newParents.get(entityId) ?? null;
    if (previousParentId === nextParentId) continue;
    changes.push(makeChange(data, {
      type: "reparent",
      sourceIds: [entityId],
      targetIds: [entityId],
      year: toYear,
      fromYear,
      toYear,
      eventText: "层级归属发生变化",
      focusEntityId: focusEntityId ?? entityId,
      previousParentId,
      nextParentId,
      key: `snapshot:${entityId}:${fromYear}:${toYear}`,
    }));
  }
  for (const entityId of toIds) {
    if (fromIds.has(entityId) || explicitEndpointIds.has(entityId)) continue;
    const lifecycle = changesForEntity(index, entityId).find((change) => (
      ["create", "restore"].includes(change.type)
        && yearInTransition(change.eventYear, fromYear, toYear)
    ));
    changes.push(lifecycle
      ? { ...lifecycle, fromYear, toYear, focusEntityId: focusEntityId ?? entityId }
      : makeChange(data, {
        type: "create",
        sourceIds: [],
        targetIds: [entityId],
        year: toYear,
        fromYear,
        toYear,
        eventText: "来源未定；在目标位置出现",
        focusEntityId: focusEntityId ?? entityId,
        key: `snapshot-create:${entityId}:${fromYear}:${toYear}`,
      }));
  }
  return changes.sort(compareChanges);
}

/**
 * 在切换年份导致原选中机构消失时，按同源改名或承接关系推荐目标截面中的延续选中实体。
 * @param {object} options 过渡变迁列表、当前选中实体 ID、目标截面快照与起止年份
 * @returns {{ entityId: number|string|null, reason: string, change: object|null }} 延续选中决议结果
 */
export function resolveTransitionSelection({
  changes,
  currentEntityId,
  targetSnapshot,
  fromYear,
  toYear,
}) {
  const currentId = normalizeId(currentEntityId);
  if (currentId == null) return { entityId: null, reason: "none", change: null };
  if (targetSnapshot?.entityIds?.has(currentId)) {
    return { entityId: currentId, reason: "same-entity", change: null };
  }
  const forward = toYear >= fromYear;
  const matches = (changes || []).filter((change) => {
    if (!["evolve", "unclassified"].includes(change.type)) return false;
    const originIds = forward ? change.sourceIds : change.targetIds;
    const destinationIds = forward ? change.targetIds : change.sourceIds;
    return originIds.length === 1
      && destinationIds.length === 1
      && originIds[0] === currentId
      && targetSnapshot?.entityIds?.has(destinationIds[0]);
  });
  if (matches.length === 1) {
    const change = matches[0];
    return {
      entityId: forward ? change.targetIds[0] : change.sourceIds[0],
      reason: "one-to-one-evolution",
      change,
    };
  }
  return { entityId: currentId, reason: "context-only", change: matches[0] || null };
}

/** Pure indexes over an unwrapped dataset. No proxy, DOM or component lifecycle. */
export function buildDataIndexes(data) {
  const entities = data?.entities || [];
  const entityMap = new Map(entities.map(entity => [entity.id, entity]));
  const titleMap = new Map();
  for (const entity of entities) {
    // Dictionary titles are not identifiers. Preserve the first match as before.
    if (!titleMap.has(entity.title)) titleMap.set(entity.title, entity);
  }
  const timepointRowById = new Map();
  for (const rows of Object.values(data?.timepoints || {})) {
    for (const row of rows || []) {
      if (row?.id != null) timepointRowById.set(row.id, row);
    }
  }
  return {
    entityMap, titleMap, timepointRowById,
    collectiveEntityIds: new Set(data?.collectiveEntityIds || []),
    seatEntityIds: governanceSeatEntityIds(data?.timepoints),
    institutionGroupNames: data?.meta?.institutionGroupNames || { 中央机构: CENTRAL_GROUP_NAMES },
    structuralChangeIndex: buildStructuralChangeIndex(data || {}),
  };
}

/**
 * Dataset-scoped bounded LRU. Revision previews invalidate synchronously on the
 * next get, while evidence-only enrichments may explicitly share an identity.
 * Callers unwrap Vue data before entering this domain boundary.
 */
export function createYearSnapshotCache({ capacity = 16, build = buildYearSnapshot,
  identityOf = navigationDataIdentity } = {}) {
  const entries = new Map();
  let identity = null;
  function get(data, year) {
    const nextIdentity = identityOf(data);
    if (identity !== nextIdentity) {
      entries.clear();
      identity = nextIdentity;
    }
    if (entries.has(year)) {
      const snapshot = entries.get(year);
      entries.delete(year);
      entries.set(year, snapshot);
      return snapshot;
    }
    const snapshot = build(data, year);
    entries.set(year, snapshot);
    if (entries.size > Math.max(1, capacity)) entries.delete(entries.keys().next().value);
    return snapshot;
  }
  function invalidateFrom(earliest) {
    for (const year of entries.keys()) if (year >= earliest) entries.delete(year);
  }
  return { get, clear: () => entries.clear(), invalidateFrom, get size() { return entries.size; } };
}
