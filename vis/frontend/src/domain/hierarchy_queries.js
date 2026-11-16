import { buildHierarchyEdgeIndex } from "../layout/hierarchy_layout.js";
import { hierarchyEdgesWithoutCollectives, hierarchyEdgesWithoutSeats, intraYearFraction, timepointMoment, buildMomentSnapshot } from "./snapshot.js";
import { compareInstitutionIdsBySourceOrder, compareInstitutionsBySourceOrder } from "./hierarchy_model.js";
import { createChangeText } from "./change_analysis.js";
import { rowYearChanges } from "../layout/hierarchy_motion.js";

/**
 * 机构层级关系查询领域模块：过滤统称群体与治所节点，按史料出现次序提供父子边索引与祖先链查询。
 */

/** Structural queries read the current snapshot; cache keys include all filtering sets. */
export function createHierarchyQueries({ getData, getIndex, getSnapshot, getEdges }) {
  let hierarchyEdgeIndexCache = { sourceEdges: null, collectiveIds: null, index: buildHierarchyEdgeIndex() };
  function entityActive(entityId) {
    if (getSnapshot()) return getSnapshot().entityIds.has(entityId);
    const timepoints = getData().timepoints[String(entityId)] || [];
    return timepoints.length > 0;
  }

  function hierarchyEdgesForView() {
    return hierarchyEdgeIndexForView().edges;
  }

  function hierarchyEdgeIndexForView() {
    const sourceEdges = getEdges();
    if (
      hierarchyEdgeIndexCache.sourceEdges !== sourceEdges
      || hierarchyEdgeIndexCache.collectiveIds !== getIndex().collectiveEntityIds
      || hierarchyEdgeIndexCache.seatIds !== getIndex().seatEntityIds
    ) {
      hierarchyEdgeIndexCache = {
        sourceEdges,
        collectiveIds: getIndex().collectiveEntityIds,
        seatIds: getIndex().seatEntityIds,
        index: buildHierarchyEdgeIndex(
          hierarchyEdgesWithoutSeats(
            hierarchyEdgesWithoutCollectives(sourceEdges, getIndex().collectiveEntityIds),
            getIndex().seatEntityIds,
          ),
        ),
      };
    }
    return hierarchyEdgeIndexCache.index;
  }

  function childrenFor(entityId) {
    return hierarchyEdgeIndexForView().childrenFor(entityId);
  }

  function compareInstitutionIds(firstId, secondId) {
    return compareInstitutionIdsBySourceOrder(getIndex().entityMap, firstId, secondId);
  }

  function entityCategory(entity) {
    return entity.category || "中央机构";
  }

  function hierarchyRootEntities(category) {
    const hierarchyEdges = hierarchyEdgesForView();
    const childIds = new Set(hierarchyEdges.map((edge) => edge.child));
    return getData().entities.filter(
      (entity) => entity.type === "机构"
        && !getIndex().collectiveEntityIds.has(entity.id)
        && !getIndex().seatEntityIds.has(entity.id)
        && entityCategory(entity) === category
        && entityActive(entity.id)
        && !childIds.has(entity.id)
    );
  }

  function categoryFocus(category) {
    const roots = hierarchyRootEntities(category);
    return [...roots].sort(compareInstitutionsBySourceOrder)[0] || null;
  }

  function hierarchySubtreeIds(rootId) {
    return hierarchyEdgeIndexForView().subtreeIds(rootId);
  }
  return { entityActive, hierarchyEdgesForView, hierarchyEdgeIndexForView, childrenFor, compareInstitutionIds, entityCategory, hierarchyRootEntities, categoryFocus, hierarchySubtreeIds };
}

/**
 * 沿当前截面上下级边向上回溯目标机构的无环根路径（从顶层根到目标实体）。
 * @param {number} entityId 目标机构 ID
 * @param {Array<{ parent: number, child: number }>} hierarchyEdges 当前层级边数组
 * @param {Map<number, object>} entityMap 实体映射表
 * @returns {number[]} 从根到目标机构的有序实体 ID 数组
 */
/**
 * 机构层级祖先路径解析与分类切换选中回退工具。
 */
export function resolveHierarchyContext(entityId, hierarchyEdges, entityMap) {
  const path = [entityId];
  const visited = new Set(path);
  let currentId = entityId;
  while (true) {
    const parentEdge = hierarchyEdges
      .filter((edge) => edge.child === currentId && entityMap.has(edge.parent))
      .sort((a, b) => (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER))[0];
    if (!parentEdge || visited.has(parentEdge.parent)) break;
    currentId = parentEdge.parent;
    visited.add(currentId);
    path.push(currentId);
  }
  path.reverse();
  return {
    root: entityMap.get(path[0]) || entityMap.get(entityId) || null,
    path,
  };
}

/**
 * 判断当前选中实体在活跃集合中是否可见，不可见时回退至分类默认实体。
 * @param {object|null} selected 当前选中实体
 * @param {Set<number>|null} activeEntityIds 当前活跃实体 ID 集合
 * @param {object|null} categoryFallback 分类兜底实体
 * @returns {object|null} 有效选中实体
 */
export function resolveVisibleSelection(selected, activeEntityIds, categoryFallback) {
  if (!selected) return null;
  if (selected && (!activeEntityIds || activeEntityIds.has(selected.id))) return selected;
  return categoryFallback || null;
}

/**
 * 层级视图节点悬停变化提示领域模型：汇总当年或分步揭示下的上下级变动、编制增减与改名说明。
 */

/**
 * 为指定层级节点构建当前年份或步进焦点下的变化悬停卡片内容载荷。
 * @param {object} nodeData 层级树节点数据
 * @param {object} context 年份、步进揭示、观察实体、截面快照与标题查询上下文
 * @returns {object|null} 无变化或年份无效时返回 `null`，否则返回悬停展示载荷
 */
export function hierarchyChangeHoverPayload(nodeData, {year, step, marks, observedId, snapshot, timeline, edges, titleOf}) {
  const { staffChangeDescription, intraYearChangeLines } = createChangeText(titleOf);
  if (year == null) return null;
  const id = nodeData.id;
  const names = (ids) => (ids || []).map(titleOf).join("、");
  if (step) {
    const label = marks.get(id);
    const changes = step.changes;
    const lines = [];
    for (const item of changes.renamed || []) {
      if (item.to === id) lines.push(`改名：${titleOf(item.from)} → ${titleOf(item.to)}`);
    }
    for (const item of changes.reparented || []) {
      if (item.id === id) lines.push(`改隶：${names(item.from) || "无有效上级关系"} → ${names(item.to) || "无有效上级关系"}`);
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (item.org === id) lines.push(`${titleOf(item.official)}：${item.kind === "added" ? "编制新增" : item.kind === "removed" ? "编制移除" : staffChangeDescription(item)}`);
    }
    if (id === observedId) lines.push(...intraYearChangeLines(changes));
    if (!lines.length && label) lines.push(label);
    return lines.length ? { when: step.prefix || `${year}年 · 本步变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
  }
  const lines = [];
  const renamedFrom = snapshot?.renamedFrom?.get(id);
  for (const change of timeline?.get(id) || []) {
    if (change.year !== year) continue;
    for (const kind of change.kinds) {
      if (kind === "appear") lines.push(renamedFrom != null
        ? `改名：${titleOf(renamedFrom)} → ${nodeData.title}` : "本年截面开始出现");
      if (kind === "disappear") lines.push("本年截面不再出现");
      if (kind === "reparent") lines.push(`改隶：${names(change.parentsFrom) || "无有效上级关系"} → ${names(change.parentsTo) || "无有效上级关系"}`);
      const labels = { childAdded: "下级新增", childRemoved: "下级移出", staffAdded: "编制新增", staffRemoved: "编制移除", staffChanged: "编制调整" };
      const field = { childAdded: "childrenAdded", childRemoved: "childrenRemoved" }[kind] || kind;
      if (labels[kind]) lines.push(`${labels[kind]}：${names(change[field])}`);
    }
  }
  if (!lines.length) {
    const parents = new Map();
    for (const edge of edges) {
      if (!parents.has(edge.child)) parents.set(edge.child, []);
      parents.get(edge.child).push(edge.parent);
    }
    const { chars } = rowYearChanges(timeline, year, {
      renamedFrom: snapshot?.renamedFrom || new Map(), parentsOf: child => parents.get(child) || [],
    });
    if (chars.get(id)?.includes("下")) lines.push("下属分支本年有变化，可展开查看相关机构");
  }
  return lines.length ? { when: `${year}年 · 年度变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
}

/**
 * 同年多月精细截面日历工具：构建含闰月的十二月选项、当月精确纪年事件汇总与时刻标签。
 */

const MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const MONTH_END_OFFSET = 0.5 / (26 * 32);

// 宋代原始月份的月末截面，不转换为公历日期。只在数据确有闰月时提供闰月选项。
/**
 * 生成指定公元年份包含史料实见闰月的有序月份下拉选项列表。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @returns {Array<{ month: number, leap: boolean, label: string, moment: number }>} 月份与时刻选项列表
 */
export function hierarchyMonthOptions(data, year) {
  const leapMonths = new Set(Object.values(data.timepoints || {}).flat()
    .filter(point => point.time_type === 'exact' && point.year_start === year && point.is_leap_month)
    .map(point => Number(point.month)));
  const months = Array.from({ length: 12 }, (_, index) => index + 1)
    .flatMap(month => [false, ...(leapMonths.has(month) ? [true] : [])].map(leap => ({
      key: `${leap ? 'leap-' : ''}${month}`, month, leap,
      label: `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}末`,
      moment: year + intraYearFraction(month, leap, 31) + MONTH_END_OFFSET,
    })));
  return [{ key: 'start', label: '年初', moment: year }, ...months,
    { key: 'end', label: '年末', moment: null }];
}

/**
 * 收集指定年份与月份（区分平闰月）内全部精确纪年时间点事件。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @param {number} month 月份数字（1–12）
 * @param {boolean} [leap=false] 是否为闰月
 * @returns {Array<object>} 当月精确事件列表
 */
export function hierarchyMonthEvents(data, year, month, leap = false) {
  const moments = new Map();
  for (const point of Object.values(data.timepoints || {}).flat()) {
    if (point.time_type !== 'exact' || point.year_start !== year
      || Number(point.month) !== month || Boolean(point.is_leap_month) !== leap) continue;
    const moment = timepointMoment(point);
    if (!Number.isFinite(moment)) continue;
    const label = point.day_text
      ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day_text}`
      : point.day ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day}日`
        : `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}`;
    if (!moments.has(moment)) moments.set(moment, { key: `event-${moment}`, label, moment, month, leap });
  }
  return [...moments.values()].sort((a, b) => a.moment - b.moment);
}

/**
 * 将浮点时刻转换为“年初 / 某月 / 年末”短标签。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @param {number|null} moment 浮点时刻
 * @returns {string} 月份或年首年尾标签
 */
export function hierarchyMonthLabel(data, year, moment) {
  if (moment == null) return '年末';
  if (moment === year) return '年初';
  const monthLabel = hierarchyMonthOptions(data, year).find(option => option.moment === moment)?.label;
  if (monthLabel) return monthLabel;
  const point = Object.values(data.timepoints || {}).flat().find(point => point.time_type === 'exact'
    && point.year_start === year && timepointMoment(point) === moment);
  return point?.month ? `${point.is_leap_month ? '闰' : ''}${MONTH_NAMES[point.month - 1]}${point.day_text || (point.day ? `${point.day}日` : '')}` : '年内';
}

/**
 * 层级视图拖拽改隶业务校验与修订提案构建模块：拦截自环、祖先成环、虚拟/虚影节点与多父歧义，生成合规数据库变更草稿。
 */

/**
 * 层级拖拽改隶业务规则校验异常类（携带机器错误码与消歧候选关系列表）。
 */
export class HierarchyReparentError extends Error {
  constructor(code, message, candidates = []) {
    super(message);
    this.name = 'HierarchyReparentError';
    this.code = code;
    this.candidates = candidates;
  }
}

/**
 * 校验值是否为正安全整数数据库主键。
 * @param {any} value 待检验 ID
 * @returns {boolean} 是否为正整数 ID
 */
const positiveId = value => Number.isSafeInteger(value) && value > 0;
/**
 * 抛出带错误码与候选列表的 `HierarchyReparentError`。
 * @param {string} code 错误码
 * @param {string} message 中文错误说明
 * @param {Array<object>} [candidates] 可选的消歧候选关系
 * @returns {never}
 */
const fail = (code, message, candidates) => { throw new HierarchyReparentError(code, message, candidates); };

// 只准备对已有关系父端的修订，不写数据、不新造事件、不改变子端时间点。
/**
 * 校验在当前年份截面将子机构改隶至目标父机构的合法性，并组装对应的关系更新或新建提案。
 * @param {object} data 核心数据集
 * @param {object} snapshot 当前年份截面快照
 * @param {number} childId 被拖拽的子机构 ID
 * @param {number} parentId 目标新父机构 ID
 * @param {{ relationId?: number }} [options={}] 显式指定的现存上下级关系 ID
 * @returns {object} 校验通过的层级改隶提案对象
 */
export function buildHierarchyReparentProposal(data, snapshot, childId, parentId, { relationId } = {}) {
  if (!positiveId(childId) || !positiveId(parentId) || (relationId != null && !positiveId(relationId))) {
    fail('INVALID_ID', '只允许修改已保存的真实实体和关系，临时、虚拟或虚影节点不可直接改隶。');
  }
  const entities = new Map((data?.entities || []).map(entity => [entity.id, entity]));
  const child = entities.get(childId), parent = entities.get(parentId);
  for (const entity of [child, parent]) {
    if (!entity || entity.type !== '机构' || entity.isVirtual || entity.isGhost) {
      fail('INVALID_ENTITY', '上下级调整只适用于真实机构。');
    }
    if (!snapshot?.entityIds?.has(entity.id)) fail('INACTIVE_ENTITY', '所选机构在当前截面未存续。');
  }
  if (!Number.isFinite(snapshot.year) || !Number.isFinite(snapshot.moment)) fail('INVALID_SNAPSHOT', '请选择有效年份截面。');
  if (childId === parentId) fail('CYCLE', '不能把机构挂到自身之下。');
  const edges = snapshot.hierarchyEdges || [];
  const descendants = new Set([childId]);
  const queue = [childId];
  for (let index = 0; index < queue.length; index += 1) {
    for (const edge of edges) {
      if (edge.parent !== queue[index] || descendants.has(edge.child)) continue;
      descendants.add(edge.child);
      queue.push(edge.child);
    }
  }
  if (descendants.has(parentId)) fail('CYCLE', '不能把机构挂到其下属机构之下，会形成循环。');

  const incoming = edges.filter(edge => edge.child === childId);
  if (!incoming.length) fail('NO_RELATION', '当前截面没有可修改的既有上下级关系。');
  const candidates = [...new Map(incoming.map(edge => [`${edge.id}:${edge.parent}`, {
    relationId: edge.id, oldParentId: edge.parent,
  }])).values()].map(candidate => {
    if (!positiveId(candidate.relationId)) fail('UNSAVED_RELATION', '当前关系尚未保存，不能提交上下级调整。');
    const matches = [];
    for (const edge of data.hierarchyEdges || []) {
      if (edge.parent !== candidate.oldParentId || edge.child !== childId) continue;
      for (const state of edge.states || []) if (state.id === candidate.relationId) matches.push(state);
    }
    const endpoints = new Map(matches.map(state => [`${state.subject_timepoint_id}:${state.object_timepoint_id}`, state]));
    if (endpoints.size !== 1) fail('UNRESOLVED_RELATION', '无法唯一核实原关系的两个时间点，请先核对原始关系。');
    const state = [...endpoints.values()][0];
    if (!positiveId(state.subject_timepoint_id) || !positiveId(state.object_timepoint_id)) {
      fail('INVALID_TIMEPOINT', '原关系缺少已保存的真实时间点。');
    }
    return {...candidate, subjectTimepointId: state.subject_timepoint_id, objectTimepointId: state.object_timepoint_id};
  });
  const selected = relationId == null
    ? (candidates.length === 1 ? candidates[0] : null)
    : candidates.find(candidate => candidate.relationId === relationId);
  if (!selected) {
    fail(relationId == null ? 'AMBIGUOUS_RELATION' : 'RELATION_NOT_ACTIVE',
      relationId == null ? '当前有多条上级关系，请先选择要修改的关系。' : '指定关系不属于当前截面的可修改上级关系。', candidates);
  }
  if (selected.oldParentId === parentId) fail('UNCHANGED_PARENT', '机构已属于所选上级。');
  const byId = new Map();
  for (const [entityKey, points] of Object.entries(data.timepoints || {})) {
    const entityId = Number(entityKey);
    for (const point of points) {
      if (point.entity_id != null && point.entity_id !== entityId) {
        fail('INVALID_TIMEPOINT', '时间点所属实体与分组不一致，请先核查数据。');
      }
      byId.set(point.id, {...point, entity_id: entityId});
    }
  }
  const originalParent = byId.get(selected.subjectTimepointId), originalChild = byId.get(selected.objectTimepointId);
  const endpointMoment = (a, b) => {
    const moments = [a, b].map(timepointMoment).filter(Number.isFinite);
    return moments.length ? Math.max(...moments) : null;
  };
  const originalMoment = endpointMoment(originalParent, originalChild);
  if (originalMoment == null) fail('UNKNOWN_RELATION_TIME', '原关系时间未明，请在原文校订中明确时间后调整。');
  const historicalSnapshot = buildMomentSnapshot(data, originalMoment);
  if (!historicalSnapshot.entityIds.has(parentId)) {
    fail('PARENT_NOT_HISTORICAL', '新上级在原关系生效时未存续，不能把当前上级时间点套用到历史关系，请使用原文校订。');
  }
  const newTimepoint = historicalSnapshot.currentTimepointByEntity.get(parentId);
  if (!positiveId(newTimepoint?.id) || newTimepoint.entity_id !== parentId) {
    fail('INVALID_TIMEPOINT', '新上级在当前截面没有可引用的已保存时间点。');
  }
  if (byId.get(selected.subjectTimepointId)?.entity_id !== selected.oldParentId
    || byId.get(selected.objectTimepointId)?.entity_id !== childId
    || byId.get(newTimepoint.id)?.entity_id !== parentId) {
    fail('INVALID_TIMEPOINT', '关系时间点与机构不匹配，请先核查数据。');
  }
  const periods = (...points) => JSON.stringify([...new Set(points
    .filter(point => point?.year_start != null && point?.year_end != null)
    .map(point => JSON.stringify([point.year_start, point.year_end, point.time_type || ''])))].sort());
  if (endpointMoment(newTimepoint, originalChild) !== originalMoment
    || periods(originalParent, originalChild) !== periods(newTimepoint, originalChild)) {
    fail('RELATION_TIME_CHANGED', '替换上级会改变原关系的起始时间或纪年区间，请使用原文校订明确处理时间。');
  }
  return {
    childId, parentId, oldParentId: selected.oldParentId, relationId: selected.relationId,
    subjectTimepointId: newTimepoint.id, objectTimepointId: selected.objectTimepointId,
    originalSubjectTimepointId: selected.subjectTimepointId,
    year: snapshot.year, moment: snapshot.moment,
    childTitle: child.title, parentTitle: parent.title,
    oldParentTitle: entities.get(selected.oldParentId)?.title || String(selected.oldParentId),
    originalTime: originalParent.time || '', newParentTime: newTimepoint.time || '',
  };
}
