/**
 * 层级视图拖拽改隶业务校验与修订提案构建模块：拦截自环、祖先成环、虚拟/虚影节点与多父歧义，生成合规数据库变更草稿。
 */
import {buildMomentSnapshot, timepointMoment} from './snapshot.js';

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
