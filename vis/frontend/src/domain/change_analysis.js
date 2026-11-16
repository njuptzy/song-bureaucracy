import { buildYearSnapshot, governanceSeatEntityIds, hierarchyEdgesWithoutSeats, buildMomentSnapshot, timepointMoment, YEAR_END_FRACTION } from "./snapshot.js";
import { changesForEntity, focusLineage, focusNeighborhood, diffFocusFacts, focusFacts } from "./transition_model.js";
import { entityInstitutionGroup } from "./hierarchy_model.js";

/** Historical change wording; title resolution is supplied by the entity index. */
export function createChangeText(titleOf) {
function nodeChangeNames(ids = [], limit = 4) {
  const names = ids.map((id) => titleOf(id));
  if (names.length <= limit) return names.join("、");
  return `${names.slice(0, limit).join("、")}等${names.length}个`;
}

function groupChangeLines(change) {
  return change.kinds.map((kind) => {
    let text = "";
    if (kind === "appear") text = `出现：此年起有成员（${nodeChangeNames(change.childrenAdded)}）`;
    else if (kind === "disappear") text = `消失：此年起无成员（原有${nodeChangeNames(change.childrenRemoved)}）`;
    else if (kind === "childAdded") text = `成员新增：${nodeChangeNames(change.childrenAdded)}`;
    else if (kind === "childRemoved") text = `成员移出：${nodeChangeNames(change.childrenRemoved)}`;
    return { kind, text };
  }).filter((line) => line.text);
}

function nodeChangeLines(change, subject = null) {
  if (subject?.isGroup) return groupChangeLines(change);
  const lines = [];
  for (const kind of change.kinds) {
    let text = "";
    if (kind === "appear") {
      text = change.parentsTo?.length
        ? `新设：此年起出现，隶${nodeChangeNames(change.parentsTo)}`
        : "新设：此年起出现";
    } else if (kind === "disappear") {
      text = change.parentsFrom?.length
        ? `撤销：此年起不再出现（原隶${nodeChangeNames(change.parentsFrom)}）`
        : "撤销：此年起不再出现";
    } else if (kind === "reparent") {
      const from = change.parentsFrom?.length ? nodeChangeNames(change.parentsFrom) : "无上级";
      const to = change.parentsTo?.length ? nodeChangeNames(change.parentsTo) : "无上级";
      text = `改隶：${from} → ${to}`;
    } else if (kind === "childAdded") {
      text = `下级新增：${nodeChangeNames(change.childrenAdded)}`;
    } else if (kind === "childRemoved") {
      text = `下级移出：${nodeChangeNames(change.childrenRemoved)}`;
    }
    if (text) lines.push({ kind, text });
  }
  return lines;
}

function staffChangeDescription(item) {
  const parts = [];
  if (item.from !== item.to) parts.push(`员额${item.from ?? '未载'}→${item.to ?? '未载'}${item.to != null ? '人' : ''}`);
  for (const [before, after, label] of [
    ['fromType', 'toType', '编制类型'], ['fromGrade', 'toGrade', '品级'],
    ['fromOfficerType', 'toOfficerType', '官职类型'],
  ]) {
    if (item[before] !== item[after]) parts.push(`${label}${item[before] || '未载'}→${item[after] || '未载'}`);
  }
  return parts.join('；');
}

function intraYearChangeLines(changes) {
  if (!changes) return [];
  const quota = (value) => (value == null || value === "" ? "" : `（${value}人）`);
  const names = (ids) => nodeChangeNames(ids, Infinity);
  const parts = [];
  for (const { from, to } of changes.renamed || []) parts.push(`改名：${titleOf(from)} → ${titleOf(to)}`);
  if (changes.appeared.length) parts.push(`出现：${names(changes.appeared)}`);
  if (changes.disappeared.length) parts.push(`消失：${names(changes.disappeared)}`);
  for (const { id, from, to } of changes.reparented) {
    parts.push(`${titleOf(id)}：${from.length ? names(from) : "无上级"} → ${to.length ? names(to) : "独立"}`);
  }
  if (changes.childrenAdded.length) parts.push(`下级增：${names(changes.childrenAdded)}`);
  if (changes.childrenRemoved.length) parts.push(`下级减：${names(changes.childrenRemoved)}`);
  for (const item of changes.descendantChanges || []) {
    const action = item.inScopeAfter === false || !item.to.length ? (item.existsAfter ? "移出" : "撤销") : item.inScopeBefore === false || !item.from.length ? "新增下属" : "改隶";
    parts.push(`${titleOf(item.id)}${action}：${item.from.length ? names(item.from) : "不在观察子树中"} → ${item.to.length ? names(item.to) : "不在观察子树中"}`);
  }
  for (const item of changes.descendantStaffChanges || []) {
    const action = item.kind === "added" ? `编制增${quota(item.to)}`
      : item.kind === "removed" ? `编制减${quota(item.from)}`
      : staffChangeDescription(item);
    parts.push(`${titleOf(item.org)} · ${titleOf(item.official)}：${action}`);
  }
  for (const item of changes.relationChanges || []) {
    parts.push(`${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}（${item.kind === 'removed' ? '回到关系发生前' : '本步发生'}）`);
  }
  if (changes.staffAdded.length) {
    parts.push(`编制增：${changes.staffAdded.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  if (changes.staffRemoved.length) {
    parts.push(`编制减：${changes.staffRemoved.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  for (const item of changes.staffChanged) {
    parts.push(`${titleOf(item.official)}${staffChangeDescription(item)}`);
  }
  return parts;
}
return { nodeChangeNames, groupChangeLines, nodeChangeLines, staffChangeDescription, intraYearChangeLines };
}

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

/**
 * 虚拟分组节点历年变化点推导模块：由组内成员机构的设废与改隶时刻汇算虚拟容器自身的出现、消失与成员增减标记。
 */
// 虚拟节点（分组）的变化点：分组本身不在数据里，它的成员由“上级 + 分组规则”
// 逐年决定。这里不重新逐年推算截面，而是由各机构已算好的变化点（新设、撤销、
// 改隶）推出成员何年进出分组，再汇总成分组自身的出现、消失与成员增减。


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

/**
 * @module node_change_timeline
 * 机构变化时间线批算与负载裁剪模块。
 * 负责裁剪传往后台 Worker 的最小结构字段、计算数据指纹，并逐年构建截面生成全时段节点变化序列。
 */


/**
 * 截面变化计算所需的最小画布数据字段名列表。
 * @type {string[]}
 */
// 截面计算需要的字段；其余大字段（辞典、引文）不必传给后台线程。
export const NODE_CHANGE_PAYLOAD_KEYS = [
  "entities",
  "timepoints",
  "hierarchyEdges",
  "staffEdges",
  "evolutionEdges",
  "collectiveEntityIds",
  "collectiveInstanceEdges",
];

/**
 * 节点变化点计算算法版本号，用于在规则升级时自动淘汰浏览器缓存。
 * @type {number}
 */
// 变化点算法版本；算法改动时递增，使浏览器中缓存的旧结果失效。
export const NODE_CHANGE_ALGORITHM_VERSION = 8; // 5：有界存续不连带隐去；6：始置前的关系证据不作数；7：上级缺席期间设立者不连带隐去；8：下级随上级改名转挂

/**
 * 计算文本的 32 位 FNV-1a 哈希与长度组合指纹，用于校验缓存有效性。
 * @param {string} text - 待计算指纹的字符串
 * @returns {string} 形如 `<hex>-<length>` 的文本指纹
 */
// 数据指纹（FNV-1a 32 位 + 长度），用于判断缓存的变化点是否仍对应当前数据。
export function hashText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}-${text.length}`;
}

/**
 * 从完整画布数据中提取后台变化点计算所需的最小结构负载对象。
 * @param {object} data - 完整画布数据
 * @returns {object} 仅包含 `NODE_CHANGE_PAYLOAD_KEYS` 字段的精简对象
 */
export function nodeChangePayload(data) {
  return Object.fromEntries(NODE_CHANGE_PAYLOAD_KEYS.map((key) => [key, data?.[key]]));
}

/**
 * 构建与层级视图一致的追踪机构集合（排除统称实体与治所实体）。
 * @param {object} data - 画布数据
 * @returns {{tracked: Set<number>, seats: Set<number>}} 需追踪的机构 ID 集合与治所实体 ID 集合
 */
// 追踪范围与层级视图一致：机构类实体，排除统称与治所。
export function nodeChangeTracking(data) {
  const collective = new Set(data?.collectiveEntityIds || []);
  const seats = governanceSeatEntityIds(data?.timepoints);
  const tracked = new Set((data?.entities || [])
    .filter((entity) => entity.type === "机构" && !collective.has(entity.id) && !seats.has(entity.id))
    .map((entity) => entity.id));
  return { tracked, seats };
}

/**
 * 计算指定年份的机构层级与编制截面压缩状态。
 * @param {object} data - 画布数据
 * @param {number} year - 公元年份
 * @param {{tracked: Set<number>, seats: Set<number>}} [tracking=nodeChangeTracking(data)] - 追踪范围配置
 * @returns {{ids: Set<number>, parentsOf: Map<number, number[]>, childrenOf: Map<number, Set<number>>, staffOf: Map<number, Map<number, any>>}} 该年的压缩状态
 */
// 某一年的层级截面状态（可见机构及其上下级）。
export function nodeStateForYear(data, year, tracking = nodeChangeTracking(data)) {
  const snapshot = buildYearSnapshot(data, year);
  return yearState({
    entityIds: snapshot.entityIds,
    hierarchyEdges: hierarchyEdgesWithoutSeats(snapshot.hierarchyEdges, tracking.seats),
    staffEdges: snapshot.staffEdges,
  }, tracking.tracked);
}

/**
 * 逐年计算层级截面并比较相邻两年，返回 `[[entityId, 变化列表], ...]`。
 * @param {object} data - 画布数据
 * @param {{yearMin?: number, yearMax?: number, onProgress?: (ratio: number) => void}} [options={}] - 起止年份与进度回调配置
 * @returns {Array<[number, Array<object>]>} 各机构的变化时间线键值对数组
 */
export function computeNodeChangeTimeline(data, { yearMin, yearMax, onProgress } = {}) {
  const tracking = nodeChangeTracking(data);
  const changes = new Map();
  let previous = null;
  for (let year = yearMin; year <= yearMax; year += 1) {
    const state = nodeStateForYear(data, year, tracking);
    if (previous) diffYearStates(previous, state, year, changes);
    previous = state;
    if (onProgress && (year - yearMin) % 16 === 0) {
      onProgress((year - yearMin) / Math.max(1, yearMax - yearMin));
    }
  }
  return [...changes];
}

/** Evidence summaries and staff marks; inputs contain no canvas or browser state. */
export function summaryFromYearChanges(changes, year) {
  if (!changes?.length) return { past: null, current: null, future: null, total: 0 };
  let past = null;
  let current = null;
  let future = null;
  for (const change of changes) {
    if (change.year < year && (!past || change.year > past.year)) past = change;
    else if (change.year === year) current = change;
    else if (change.year > year && (!future || change.year < future.year)) future = change;
  }
  const item = (change) => change && {
    year: change.year,
    distance: Math.abs(year - change.year),
    count: change.kinds.length,
  };
  return { past: item(past), current: item(current), future: item(future), total: changes.length };
}

/**
 * 提取指定机构在单次变化事件中的编制官职新增/罢废/员额变动短标记映射。
 * @param {number} orgId 目标机构实体 ID
 * @param {object} context 变化详情、观察实体 ID、当前编制边与格式化函数
 * @returns {Map<number, { short: string, text: string }>} 官职 ID 到标记徽章的映射
 */
export function staffMarksForChange(orgId, { info, observedId, staffEdges, describeStaffChange, titleOf }) {
  const marks = new Map();
  if (!info?.changes) return marks;
  const when = info.prefix;
  for (const item of orgId === observedId ? info.changes.staffAdded : []) {
    marks.set(item.official, { short: "新", text: `${when}新增编制` });
  }
  for (const item of orgId === observedId ? info.changes.staffChanged : []) {
    marks.set(item.official, {
      short: "改",
      text: `${when}${describeStaffChange(item)}`,
    });
  }
  for (const item of info.changes.descendantStaffChanges || []) {
    if (item.org !== orgId) continue;
    const short = item.kind === 'added' ? '新' : item.kind === 'removed' ? '撤' : '改';
    const text = item.kind === 'added' ? `新增编制：${item.to ?? '未载'}人`
      : item.kind === 'removed' ? `撤去编制：${item.from ?? '未载'}人`
      : describeStaffChange(item);
    marks.set(item.official, {short, text: `${when}${text}`});
  }
  for (const edge of staffEdges || []) {
    if (edge.org !== orgId || marks.has(edge.official)) continue;
    const relations = (info.changes.relationChanges || []).filter(item => item.source === edge.official || item.target === edge.official);
    if (relations.length) marks.set(edge.official, {short: '改', text: relations.map(item => `${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}`).join('；')});
  }
  return marks;
}

/**
 * 从节点历年变化索引中检索指定实体在目标年份的原始事件摘录文本。
 * @param {object} index 节点变化时间线索引
 * @param {number} entityId 实体 ID
 * @param {number} year 公元年份
 * @returns {string} 去空白后的事件摘录文本
 */
export function nodeChangeEvidence(index, entityId, year) {
  const recorded = changesForEntity(index, entityId)
    .find((item) => item.eventYear === year && item.eventText);
  if (!recorded) return "";
  const text = String(recorded.eventText).replace(/\s+/g, "");
  return text.length > 30 ? `${text.slice(0, 29)}…` : text;
}

/** Annual observed-subject queries and their cache; never draws or navigates. */
export function createObservedChanges({ getData, getTimeline, getIndex, getObservation, categoryOf, yearMin }) {
  const cache = new Map();
  let initialState = null;
  function ruleFor(node) {
    const [, scope] = String(node.id).split(':');
    const category = node.isInstitutionGroup ? scope : node.title;
    return {
      candidate: entity => categoryOf(entity) === category
        && (!node.isInstitutionGroup || entityInstitutionGroup(entity, category) === node.title),
      belongs: parents => parents.length === 0,
    };
  }
  function groupChanges(node, rule = ruleFor(node)) {
    const timeline = getTimeline();
    if (!timeline) return null;
    if (cache.has(node.id)) return cache.get(node.id);
    const data = getData();
    initialState ??= nodeStateForYear(data, yearMin);
    const candidateIds = data.entities.filter(entity => entity.type === '机构' && rule.candidate(entity)).map(entity => entity.id);
    const changes = groupChangeTimeline({ candidateIds, belongs: rule.belongs, initialState, entityChanges: timeline });
    cache.set(node.id, changes); return changes;
  }
  function subject() {
    const { group, entityId } = getObservation();
    const timeline = getTimeline();
    if (group) {
      if (!group.changes && timeline) group.changes = groupChanges(group, group.rule);
      return { key: group.id, title: group.title, isGroup: true, changes: timeline ? group.changes : null };
    }
    const { entities, seats, collectives } = getIndex();
    const entity = entities.get(entityId);
    if (!entity || entity.type !== '机构' || seats.has(entity.id) || collectives.has(entity.id)) return null;
    return { key: `entity:${entity.id}`, title: entity.title, entityId: entity.id, isGroup: false,
      changes: timeline ? timeline.get(entity.id) || [] : null };
  }
  function reset() { initialState = null; cache.clear(); }
  return { cache, ruleFor, groupChanges, subject, reset };
}

/**
 * @module observed_ghost
 * 观察焦点机构缺席时的原位虚影（“未设”/“已撤”）定位模块。
 * 基于真实年内时刻截面查找被观察实体最近一次历史存续位置或未来首次设立位置。
 */


// Cache compact facts rather than retaining every complete historical snapshot.
// Data is replaced on revision; callers using a custom builder have isolated caches.
const datasetCache = new WeakMap();
const BEFORE_EVENT = 1e-7;

/**
 * 获取或构建指定焦点实体在当前数据集与快照构建器下的相关时刻列表与事实缓存。
 * @param {object} data - 画布数据
 * @param {number} focusId - 被观察焦点实体的 ID
 * @param {(data: object, moment: number) => object} buildSnapshot - 时刻截面构建函数
 * @returns {{moments: number[], facts: Map<number, number[]|null>}} 排序后的相关时刻与按需缓存的父节点事实映射
 */
function contextFor(data, focusId, buildSnapshot) {
  if (!datasetCache.has(data)) datasetCache.set(data, new WeakMap());
  const builders = datasetCache.get(data);
  if (!builders.has(buildSnapshot)) builders.set(buildSnapshot, new Map());
  const focuses = builders.get(buildSnapshot);
  if (focuses.has(focusId)) return focuses.get(focusId);
  const related = new Set([focusId, ...focusLineage(data, focusId)]);
  for (const id of [...related]) {
    for (const neighbor of focusNeighborhood(data, id)) related.add(neighbor);
  }
  const moments = new Set();
  for (const id of related) {
    for (const point of data.timepoints?.[id] || []) {
      const moment = timepointMoment(point);
      if (moment == null || !Number.isFinite(moment)) continue;
      moments.add(moment);
      // Temporary/single-evidence intervals can end at a year boundary without
      // an explicit abolition timepoint; let the snapshot decide the semantics.
      if (Number.isFinite(point.year_end)) moments.add(point.year_end + 1);
    }
  }
  const context = { moments: [...moments].sort((a, b) => a - b), facts: new Map() };
  focuses.set(focusId, context);
  return context;
}

/**
 * 基于真实年内时刻截面定位当前缺席的被观察实体虚影位置与状态标签。
 * 历史存续位置优先于未来复置位置（保留原位标“已撤”，从未出现过则按未来位置标“未设”）。
 * Locate an absent observed entity using actual intra-year snapshots.
 * A past existence wins over a future restoration: keep its former position.
 * The caller supplies the transient “撤” label for the current removal step.
 * @param {object} data - 画布数据
 * @param {number} focusId - 被观察实体的 ID
 * @param {number} moment - 当前查看时刻
 * @param {{buildSnapshot?: (data: object, moment: number) => object, currentSnapshot?: object|null}} [options={}] - 快照构建器与当前已算快照
 * @returns {{id: number, tag: string, parent: number|null}|null} 虚影挂载信息；若实体当前在场或参数无效则返回 `null`
 */
export function observedGhostPlacementForMoment(
  data, focusId, moment, { buildSnapshot = buildMomentSnapshot, currentSnapshot = null } = {},
) {
  if (!data || focusId == null || !Number.isFinite(moment)) return null;
  const context = contextFor(data, focusId, buildSnapshot);
  const current = currentSnapshot ?? buildSnapshot(data, moment);
  if (current.entityIds.has(focusId)) return null;
  const factsAt = (at) => {
    if (!context.facts.has(at)) {
      const snapshot = buildSnapshot(data, at);
      context.facts.set(at, snapshot.entityIds.has(focusId)
        ? snapshot.hierarchyEdges.filter((edge) => edge.child === focusId).map((edge) => edge.parent)
        : null);
    }
    return context.facts.get(at);
  };
  const placement = (parents, tag) => ({
    id: focusId,
    tag,
    parent: parents.find((id) => current.entityIds.has(id)) ?? null,
  });
  // Probe just before each relevant boundary as well as at it: a same-year
  // establishment and abolition must not disappear into a net-zero year-end diff.
  for (let index = context.moments.length - 1; index >= 0; index -= 1) {
    const at = context.moments[index];
    if (at > moment) continue;
    for (const probe of [at, at - BEFORE_EVENT]) {
      const parents = factsAt(probe);
      if (parents) return placement(parents, "已撤");
    }
  }
  for (const at of context.moments) {
    if (at <= moment) continue;
    const parents = factsAt(at);
    if (parents) return placement(parents, "未设");
  }
  return placement([], "未设");
}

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

/**
 * 观察焦点机构前后变化步进搜索引擎：基于紧凑事实缓存与依赖时刻剪枝，精确查找上一处/下一处结构、存废、改名或编制变化时刻。
 */

// Keep the global sequence as a correctness oracle. Production queries use a
// conservative all-history dependency subsequence, including absent ancestors.
const candidateCache = new WeakMap();
const focusCache = new WeakMap();
const dependencyCache = new WeakMap();
const MAX_FOCUSES = 4;
const MAX_RANGES = 4;

/**
 * 在按时刻升序排列的候选时刻数组中二分查找首个 `>= moment` 的下标。
 * @param {Array<[number, any]>} candidates 候选时刻对数组
 * @param {number} moment 目标浮点时刻
 * @returns {number} 下界索引
 */
function lowerBound(candidates, moment) {
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (candidates[middle][0] < moment) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * 向受容量限制的 `Map` 写入键值并淘汰最旧条目（简易 LRU）。
 * @param {Map<any, any>} cache 缓存映射
 * @param {any} key 键
 * @param {any} value 值
 * @param {number} limit 容量上限
 * @returns {any} 写入的值
 */
function retainRecent(cache, key, value, limit) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return value;
}

/**
 * 提取并缓存数据集在给定年份区间内的全部候选变化时刻及阶段标签。
 * @param {object} data 核心数据集
 * @param {number} yearMin 起始年份
 * @param {number} yearMax 结束年份
 * @returns {Array<[number, string]>} 升序候选时刻与标签列表
 */
function candidatesFor(data, yearMin, yearMax) {
  if (!candidateCache.has(data)) candidateCache.set(data, new Map());
  const cache = candidateCache.get(data);
  const key = `${yearMin}:${yearMax}`;
  if (cache.has(key)) return cache.get(key);
  const labels = new Map();
  const add = (moment, label = "") => {
    if (!Number.isFinite(moment) || moment < yearMin || moment > yearMax + YEAR_END_FRACTION) return;
    if (!labels.has(moment) || (!labels.get(moment) && label)) labels.set(moment, label);
  };
  for (let year = yearMin; year <= yearMax; year += 1) add(year, "年初");
  for (const points of Object.values(data.timepoints || {})) {
    for (const point of points) {
      add(timepointMoment(point), `${point.month_text || ""}${point.day_text || ""}`);
      // Range existence can cease in the year following its upper boundary.
      if (Number.isFinite(point.year_end)) add(point.year_end + 1, "年初");
    }
  }
  for (const key of ["hierarchyEdges", "staffEdges", "evolutionEdges", "collectiveInstanceEdges"]) {
    for (const edge of data[key] || []) {
      for (const state of edge.states || []) {
        add(state.effective_moment);
        add(state.effective_year);
      }
      for (const period of edge.periods || []) {
        add(period.start);
        if (Number.isFinite(period.end)) add(period.end + 1, "年初");
      }
    }
  }
  const result = [...labels].sort((a, b) => a[0] - b[0]);
  return retainRecent(cache, key, result, MAX_RANGES);
}

// Conservative all-history dependency index, not the currently visible subtree.
// Ancestors can hide a whole branch; a future descendant or staffing endpoint
// must remain eligible even before it joins the observation scope.
/**
 * 收集与焦点机构及其同源改名链、上下级邻居和编制相关的候选变化时刻子集以加速跳跃核查。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {Set<number>|number[]} lineage 同源演变实体集合
 * @returns {Set<number>} 相关时刻集合
 */
function dependencyMoments(data, focusId, lineage) {
  if (!dependencyCache.has(data)) dependencyCache.set(data, new Map());
  const cache = dependencyCache.get(data);
  if (cache.has(focusId)) return cache.get(focusId);
  const children = new Map();
  const parents = new Map();
  const link = (map, a, b) => {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a).add(b);
  };
  for (const edge of data.hierarchyEdges || []) {
    link(children, edge.parent, edge.child);
    link(parents, edge.child, edge.parent);
  }
  const expand = (ids, adjacency) => {
    const queue = [...ids];
    for (let i = 0; i < queue.length; i += 1) {
      for (const next of adjacency.get(queue[i]) || []) {
        if (ids.has(next)) continue;
        ids.add(next);
        queue.push(next);
      }
    }
  };
  const scope = new Set([focusId, ...lineage]);
  expand(scope, children);
  const dependencies = new Set(scope);
  for (const edge of data.staffEdges || []) if (scope.has(edge.org)) dependencies.add(edge.official);
  expand(dependencies, parents);
  const moments = new Set();
  const pointsById = new Map();
  const add = (value) => { if (Number.isFinite(value)) moments.add(value); };
  const addPoint = (point) => {
    add(timepointMoment(point));
    add(point.year_start);
    // Single-evidence / temporary institutions can expire the following year,
    // even when the source supplies only a year_start and no year_end.
    if (Number.isFinite(point.year_start)) add(point.year_start + 1);
    if (Number.isFinite(point.year_end)) add(point.year_end + 1);
  };
  for (const [id, points] of Object.entries(data.timepoints || {})) {
    for (const point of points) {
      pointsById.set(point.id, point);
      if (dependencies.has(Number(id))) addPoint(point);
    }
  }
  for (const [key, source, target] of [
    ["hierarchyEdges", "parent", "child"], ["staffEdges", "org", "official"],
    ["evolutionEdges", "source", "target"], ["collectiveInstanceEdges", "collective", "instance"],
  ]) {
    for (const edge of data[key] || []) {
      // Keep ALL evolution/collective moments. A multi-hop successor path can
      // release a child from an absent ancestor, beyond its immediate endpoints.
      if ((key === "hierarchyEdges" || key === "staffEdges")
        && !dependencies.has(edge[source]) && !dependencies.has(edge[target])) continue;
      for (const state of edge.states || []) {
        add(state.effective_moment);
        add(state.effective_year);
        for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
          const point = pointsById.get(id);
          if (point) addPoint(point);
        }
      }
      for (const period of edge.periods || []) {
        add(period.start);
        if (Number.isFinite(period.end)) add(period.end + 1);
      }
    }
  }
  return retainRecent(cache, focusId, moments, MAX_FOCUSES);
}

/**
 * 获取或初始化指定数据集、快照构建函数与焦点机构的事实缓存上下文。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {Function} buildSnapshot 时刻快照构建函数
 * @returns {object} 焦点缓存上下文
 */
function focusContextFor(data, focusId, buildSnapshot) {
  if (!focusCache.has(data)) focusCache.set(data, new WeakMap());
  const builders = focusCache.get(data);
  if (!builders.has(buildSnapshot)) builders.set(buildSnapshot, new Map());
  const focuses = builders.get(buildSnapshot);
  const context = focuses.get(focusId) || {
    facts: new Map(), ranges: new Map(), candidates: new Map(), lineage: focusLineage(data, focusId),
  };
  return retainRecent(focuses, focusId, context, MAX_FOCUSES);
}

/**
 * 读取或计算指定时刻下焦点机构的子树、上级、存续与编制紧凑事实快照。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {number} moment 浮点时刻
 * @param {Function} buildSnapshot 时刻快照构建函数
 * @param {object} context 焦点缓存上下文
 * @returns {object} 紧凑事实对象
 */
function factsFor(data, focusId, moment, buildSnapshot, context) {
  const cache = context.facts;
  if (cache.has(moment)) return cache.get(moment);
  const facts = focusFacts(buildSnapshot(data, moment), focusId, context.lineage);
  cache.set(moment, facts);
  // 子树事实还需保留全局存续/父级索引，以区分移出和撤销；限制缓存，
  // 避免连续扫描多年时留住数千个完整截面的索引。
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  return facts;
}

/**
 * 统计两次紧凑事实对比结果中的有效变更条目总数。
 * @param {object} changes 差异分类对象
 * @returns {number} 变更总项数
 */
function changeCount(changes) {
  return Object.entries(changes).reduce((sum, [key, values]) => (
    key === "disappearedFrom" ? sum : sum + values.length
  ), 0);
}

/** Nearest actual structural changes, ordered by moment rather than year.
 * total is the number of available navigation directions, not all-history events.
 * buildSnapshot injection is isolated in the cache, for tests and alternate data.
 */
export function* focusChangeSteps(data, focusId, moment, {
  yearMin = 960, yearMax = 1279, buildSnapshot = buildMomentSnapshot,
  candidateMode = "dependency",
} = {}) {
  const result = { past: null, current: null, future: null, total: 0 };
  if (!data || focusId == null || !Number.isFinite(moment)) return result;
  const globalCandidates = candidatesFor(data, yearMin, yearMax);
  const context = focusContextFor(data, focusId, buildSnapshot);
  // Arbitrary injected builders may depend on data outside the production graph
  // contract. Keep exhaustive candidates for those and for the validation oracle.
  const relevant = candidateMode === "global" || buildSnapshot !== buildMomentSnapshot
    ? null : dependencyMoments(data, focusId, context.lineage);
  const rangeKey = `${yearMin}:${yearMax}:${relevant ? "dependency" : "global"}`;
  // Neighboring dependency candidates have identical focus facts between them.
  // Comparing consecutive relevant states reuses the previous evaluation rather
  // than building an extra global snapshot immediately before every candidate.
  // Evolution/collective events remain in this sequence even outside the scope,
  // so entering a scope never bundles earlier relation events into a new change.
  const candidates = relevant
    ? retainRecent(context.candidates, rangeKey, context.candidates.get(rangeKey)
      || globalCandidates.filter(([target], index) => index === 0 || relevant.has(target)), MAX_RANGES)
    : globalCandidates;
  // Keep the compact verdict (including no change) after its expensive snapshot
  // facts are evicted. Revisiting a blank century must not rebuild every year.
  const verdicts = retainRecent(context.ranges, rangeKey,
    context.ranges.get(rangeKey) || new Map(), MAX_RANGES);
  const inspect = (index) => {
    const [target, text] = candidates[index];
    if (verdicts.has(index)) {
      const verdict = verdicts.get(index);
      return verdict ? { ...verdict, distance: Math.abs(Math.floor(target) - Math.floor(moment)) } : null;
    }
    // The first candidate is compared with its real preceding state, not an
    // empty snapshot: entities already present at the range start are not new.
    const previous = index ? candidates[index - 1][0] : target - 0.000001;
    const changes = diffFocusFacts(
      factsFor(data, focusId, previous, buildSnapshot, context),
      factsFor(data, focusId, target, buildSnapshot, context),
    );
    const count = changeCount(changes);
    const verdict = count ? {
      year: Math.floor(target), moment: target,
      label: target === Math.floor(target) ? "年初" : text || "年内变化",
      count, changes,
    } : null;
    verdicts.set(index, verdict);
    return verdict ? { ...verdict, distance: Math.abs(Math.floor(target) - Math.floor(moment)) } : null;
  };
  const split = lowerBound(candidates, moment);
  for (let i = split - 1; i >= 0; i -= 1) {
    result.past = inspect(i);
    yield;
    if (result.past) break;
  }
  for (let i = split; i < candidates.length; i += 1) {
    if (candidates[i][0] <= moment) continue;
    result.future = inspect(i);
    yield;
    if (result.future) break;
  }
  result.total = Number(Boolean(result.past)) + Number(Boolean(result.future));
  return result;
}
