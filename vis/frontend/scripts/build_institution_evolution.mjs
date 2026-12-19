/**
 * 机构沿革图（`institution-evolution`）离线与服务端实时构建管线：从核心数据集与正式结果库抽取目标机构家族存续区间、直属下级、编制与语义分类证据。
 */
// 按实体 ID 从当前 core 和只读结果库生成沿革图，不读取三司示例或手编区间。
// node scripts/build_institution_evolution.mjs --root-id 608 --core http://127.0.0.1:8150/data/song-bureaucracy-core.json --entries-db /absolute/entries.db --output public/institution-evolution/data/taifusi/data.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { filterSongData, buildMomentSnapshot, timepointMoment, hierarchyEdgesThroughCollectives, existenceBoundaryMoments, existenceStateOf, renameTransitions } from "../src/domain/snapshot.js";
import { hierarchyTimeState } from "../src/domain/hierarchy_model.js";
import { staffEdgeStateOf } from "../src/domain/composition.js";
import { correctDirectData, readDatabaseEvidence } from './build_evolution_semantics.mjs';
import { temporalMoment } from './lib/evolution_data_semantics.mjs';

const EPS = 1e-7;
/**
 * 对数值数组去重并升序排列。
 * @param {Iterable<number>} values 输入数值集合
 * @returns {number[]} 去重升序数组
 */
const sorted = (values) => [...new Set(values)].sort((a, b) => a - b);
/**
 * 计算任意可序列化数据结构 JSON 表示的 SHA-256 十六进制摘要。
 * @param {any} data 输入数据
 * @returns {string} SHA-256 哈希字符串
 */
const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

/** Conservative identity chain from explicit, simultaneous rename endpoints.
 * This never treats the broad 前后演变 relation itself as identity. Ambiguous,
 * approximate and mixed-operation records remain ordinary related evidence.
 */
export function rootRenameIdentity(core, rootId) {
  const entities = new Map(core.entities.map(entity => [entity.id, entity]));
  const points = new Map(Object.entries(core.timepoints || {}).flatMap(([owner, list]) =>
    list.map(point => [point.id, { point, owner: Number(owner) }])));
  const dated = [], potential = [];
  const precisionKey = point => JSON.stringify([point.year_start, point.year_end ?? point.year_start,
    point.month ?? null, Boolean(point.is_leap_month), point.day ?? null]);
  // Year-only and day-specific records may refer to the same event. Such a
  // competing successor is ambiguous, not permission to prefer the precise one.
  // A bounded era window (e.g. 庆历初 1041–1043) counts only when every record is
  // bounded with the identical window: both ends then describe the same event.
  // Mixed exact/bounded precision stays ambiguous.
  const datesOverlap = (...records) => {
    if (records.some(point => !['exact', 'bounded'].includes(point?.time_type) || !Number.isFinite(point.year_start)
      || (point.time_type === 'exact' && (point.year_end ?? point.year_start) !== point.year_start))) return false;
    if (new Set(records.map(point => point.time_type)).size > 1) return false;
    if (new Set(records.map(point => `${point.year_start}-${point.year_end ?? point.year_start}`)).size > 1) return false;
    if (new Set(records.map(point => point.month).filter(value => value != null)).size > 1) return false;
    if (new Set(records.filter(point => point.month != null).map(point => Boolean(point.is_leap_month))).size > 1) return false;
    return new Set(records.map(point => point.day).filter(value => value != null)).size <= 1;
  };
  for (const edge of core.evolutionEdges || []) {
    if (edge.source === edge.target || entities.get(edge.source)?.type !== '机构' || entities.get(edge.target)?.type !== '机构') continue;
    for (const state of edge.states || []) {
      const a = points.get(state.subject_timepoint_id), b = points.get(state.object_timepoint_id);
      const isV3Inline = (core.schemaVersion === 3 || core.meta?.schemaVersion === 3)
        && (!a || !b) && state.time && typeof state.time === 'object';
      let source, target;
      if (isV3Inline) {
        const isV3Rename = state.evolve_kind === 'rename'
          || state.subtype_label === '机构改名'
          || state.change_type === '机构改名'
          || Number(state.subtype_code) === 22;
        if (!isV3Rename) continue;
        source = { ...state.time, id: null, virtual: true, entity_id: edge.source, lifecycle_effect: 'ignore' };
        target = { ...state.time, id: null, virtual: true, entity_id: edge.target, lifecycle_effect: 'ignore' };
      } else {
        source = a?.point;
        target = b?.point;
        // Check both the container and the explicit owner, when supplied.
        if (a?.owner !== edge.source || b?.owner !== edge.target
          || (source.entity_id != null && Number(source.entity_id) !== edge.source)
          || (target.entity_id != null && Number(target.entity_id) !== edge.target)) continue;
      }
      if (!datesOverlap(source, target)) continue;
      const moment = temporalMoment(source), targetMoment = temporalMoment(target);
      const candidate = { relationId: state.id ?? edge.id, source: edge.source, target: edge.target,
        sourceTimepointId: source.id, targetTimepointId: target.id, moment,
        sourceTime: source.raw_time || source.time, targetTime: target.raw_time || target.time,
        subtypeCode: state.subtype_code ?? (state.evolve_kind === 'rename' ? 22 : null),
        subtypeLabel: state.subtype_label || (state.evolve_kind === 'rename' ? '机构改名' : ''),
        changeType: state.change_type || '',
        sourcePoint: source, targetPoint: target };
      const isRenameTag = candidate.subtypeLabel === '机构改名' || candidate.changeType === '机构改名' || Number(candidate.subtypeCode) === 22;
      const isExplicitNonRename = (candidate.subtypeCode != null || Boolean(candidate.subtypeLabel) || Boolean(candidate.changeType)) && !isRenameTag;
      if (!isExplicitNonRename) potential.push(candidate);
      if (moment != null && targetMoment != null && Math.abs(moment - targetMoment) <= EPS
        && precisionKey(source) === precisionKey(target)) dated.push(candidate);
    }
  }
  const outgoing = new Map(), incoming = new Map();
  const append = (index, key, value) => { if (!index.has(key)) index.set(key, []); index.get(key).push(value); };
  for (const edge of potential) { append(outgoing, edge.source, edge); append(incoming, edge.target, edge); }
  const conflicts = (edge, others, otherEndpoint) => (others || []).some(other => other[otherEndpoint] !== edge[otherEndpoint]
    && datesOverlap(edge.sourcePoint, edge.targetPoint, other.sourcePoint, other.targetPoint));
  const conflictingOperation = /改置|合并|合併|并入|並入|併入|并归|並歸|归并|歸併|分置|分为|分為|分出|析出|拆分|分拆|移交/;
  const isAcceptedRename = (edge) => {
    const isExplicitRename = edge.subtypeLabel === '机构改名' || edge.changeType === '机构改名' || Number(edge.subtypeCode) === 22;
    if (isExplicitRename) {
      return ['deactivate', 'preserve'].includes(edge.sourcePoint.lifecycle_effect)
        && ['activate', 'preserve', 'attest'].includes(edge.targetPoint.lifecycle_effect);
    }
    return edge.sourcePoint.event_type === 'rename' && edge.targetPoint.event_type === 'rename'
      && edge.sourcePoint.lifecycle_effect === 'deactivate' && ['activate', 'preserve', 'attest'].includes(edge.targetPoint.lifecycle_effect)
      && !conflictingOperation.test(`${edge.sourcePoint.event || ''} ${edge.targetPoint.event || ''}`);
  };
  const accepted = dated.filter(edge => isAcceptedRename(edge)
    && !conflicts(edge, outgoing.get(edge.source), 'target') && !conflicts(edge, incoming.get(edge.target), 'source'));
  const adjacent = new Map();
  for (const edge of accepted) { append(adjacent, edge.source, edge.target); append(adjacent, edge.target, edge.source); }
  const ids = new Set([Number(rootId)]), queue = [Number(rootId)];
  for (let i = 0; i < queue.length; i += 1) for (const next of adjacent.get(queue[i]) || []) {
    if (!ids.has(next)) { ids.add(next); queue.push(next); }
  }
  return { ids: [Number(rootId), ...sorted([...ids].filter(id => id !== Number(rootId)))],
    evidence: accepted.filter(edge => ids.has(edge.source) && ids.has(edge.target))
      .map(({ sourcePoint, targetPoint, subtypeCode, subtypeLabel, changeType, ...edge }) => edge) };
}

/** Historical reachability chooses candidates, never asserts their simultaneous existence.
 * Related endpoints are context only: traversing through a common successor (e.g. 户部)
 * must not import all of that successor's children into the selected institution.
 */
/**
 * 将端点落在统称实体（如「三部勾院」「左、右计勾院」）上的前后演变边展开到各成员实例，
 * 使单体沿革子图完整覆盖通过统称记载的分合与改置关联机构（V_I 中的 v_2）。
 */
function evolutionEdgesThroughCollectives(edges = [], collectiveEntityIds = [], collectiveInstanceEdges = []) {
  const collectiveIds = collectiveEntityIds instanceof Set ? collectiveEntityIds : new Set(collectiveEntityIds);
  if (!collectiveIds.size || !collectiveInstanceEdges?.length) return edges || [];
  const membersByCollective = new Map();
  for (const edge of collectiveInstanceEdges) {
    if (!membersByCollective.has(edge.collective)) membersByCollective.set(edge.collective, []);
    membersByCollective.get(edge.collective).push(edge.instance);
  }
  const resolveLeafInstances = (id, seen = new Set()) => {
    if (!collectiveIds.has(id)) return [id];
    if (seen.has(id)) return [];
    seen.add(id);
    const out = [];
    for (const inst of membersByCollective.get(id) || []) {
      for (const leaf of resolveLeafInstances(inst, seen)) {
        if (!out.includes(leaf)) out.push(leaf);
      }
    }
    return out;
  };
  const expanded = [];
  for (const edge of edges || []) {
    const srcHas = collectiveIds.has(edge.source);
    const tgtHas = collectiveIds.has(edge.target);
    if (!srcHas && !tgtHas) {
      expanded.push(edge);
      continue;
    }
    const sources = resolveLeafInstances(edge.source);
    const targets = resolveLeafInstances(edge.target);
    for (const s of sources) {
      for (const t of targets) {
        if (s === t) continue;
        expanded.push({ ...edge, source: s, target: t, viaCollective: true });
      }
    }
  }
  return expanded;
}

export function collectInstitutionScope(core, rootId, { maxDepth = null } = {}) {
  const entities = new Map(core.entities.map((entity) => [entity.id, entity]));
  const root = entities.get(Number(rootId));
  if (!root || root.type !== '机构') throw new Error(`机构 ID ${rootId} 不存在或不是机构`);
  if (maxDepth != null && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) throw new Error('depth 必须是非负整数；省略时包含全部下属层级');
  const children = new Map();
  const points = new Map(Object.values(core.timepoints || {}).flat().map((point) => [point.id, point]));
  const hierarchy = hierarchyEdgesThroughCollectives(core.hierarchyEdges || [], core.collectiveEntityIds || [], core.collectiveInstanceEdges || [], points)
    .filter(edge => entities.get(edge.parent)?.type === '机构' && entities.get(edge.child)?.type === '机构');
  const evolution = evolutionEdgesThroughCollectives(core.evolutionEdges || [], core.collectiveEntityIds || [], core.collectiveInstanceEdges || []);
  const collective = new Set(core.collectiveEntityIds || []);
  for (const edge of hierarchy) {
    if (!children.has(edge.parent)) children.set(edge.parent, new Set());
    children.get(edge.parent).add(edge.child);
  }
  // Traverse once with a visited map. Full historical reachability is independent
  // of the optional display depth, so a bounded export can report every omission.
  const identity = rootRenameIdentity(core, root.id);
  const rootIdentityIds = new Set(identity.ids);
  const allDepth = new Map(identity.ids.map(id => [id, 0]));
  const queue = [...identity.ids];
  for (let index = 0; index < queue.length; index += 1) {
    const parent = queue[index];
    for (const child of sorted(children.get(parent) || [])) if (!allDepth.has(child)) {
      allDepth.set(child, allDepth.get(parent) + 1); queue.push(child);
    }
  }
  const depth = new Map([...allDepth].filter(([, level]) => maxDepth == null || level <= maxDepth));
  const excludedByDepth = [...allDepth].filter(([id]) => !depth.has(id))
    .map(([id, hierarchyDepth]) => ({ id, title: entities.get(id)?.title || String(id), hierarchyDepth }))
    .sort((a, b) => a.hierarchyDepth - b.hierarchyDepth || a.id - b.id);
  const family = new Set(depth.keys());
  const related = new Set();
  // Canonical 25-subtype taxonomy (09 规范 & V3):
  // - Duty-only subtypes: #14/#15 (机构职事), #16/#17 (官职职事)
  // - Structural trunk transforms: #3 机构改置 (reorganize), #5 整体拆分 (split_whole), #8 合成新机构 (merge_new)
  const DUTY_ONLY_SUBTYPES = new Set([14, 15, 16, 17]);
  const TRUNK_TRANSFORM_SUBTYPES = new Set([3, 5, 8]);
  const TRUNK_EVOLVE_KINDS = new Set(['reorganize', 'split_whole', 'merge_new']);
  const isStructuralEvolutionEdge = (edge) => {
    const states = edge.states || [];
    // 优先依据 25 细类规则码判定（避免“增置职位/省罢职位”等标签被正则误判为结构演变边）
    const codes = states.map((st) => Number(st.subtype_code || 0)).filter((c) => c > 0);
    if (codes.length) {
      if (codes.every((c) => DUTY_ONLY_SUBTYPES.has(c) || c === 18 || c === 19 || c === 24 || c === 25)) return false;
      return true;
    }
    if (states.some((st) => st.evolve_kind)) return true;
    const labels = states.map((st) => String(st.subtype_label || st.change_type || '')).filter(Boolean);
    if (labels.length && labels.every((lbl) => /职事分掌|职事合掌|机构职事|官职职事|职事移交|同期共掌|增置职位|省罢职位|员额|品级/.test(lbl))) return false;
    if (labels.length && labels.some((lbl) => /改名|改置|拆分|分出|并入|合成|职位分拆|职位合并/.test(lbl))) return true;
    return true;
  };
  const isTrunkTransformEdge = (edge) => {
    if (!isStructuralEvolutionEdge(edge)) return false;
    return (edge.states || []).some((st) => {
      const code = Number(st.subtype_code || 0);
      if (code > 0) return TRUNK_TRANSFORM_SUBTYPES.has(code);
      if (st.evolve_kind && TRUNK_EVOLVE_KINDS.has(String(st.evolve_kind))) return true;
      const ct = String(st.change_type || '');
      const sl = String(st.subtype_label || '');
      return /机构改置|^改置$|整体拆分|合成新机构/.test(ct) || /机构改置|^改置$|整体拆分|合成新机构/.test(sl);
    });
  };
  const MAX_RECURSIVE_RELATED = 40;
  const relatedIdentityEvidence = [];
  const seenRelatedRenameRel = new Set();
  const addRelatedEntity = (id) => {
    if (!family.has(id) && !collective.has(id) && entities.get(id)?.type === '机构' && related.size < MAX_RECURSIVE_RELATED) {
      related.add(id);
      return true;
    }
    return false;
  };
  const pullRenameAliasesInto = (seedId, targetSet, queue = null) => {
    const ren = rootRenameIdentity(core, seedId);
    for (const aliasId of ren.ids) {
      if (collective.has(aliasId) || entities.get(aliasId)?.type !== '机构') continue;
      if (!family.has(aliasId) && related.size < MAX_RECURSIVE_RELATED) related.add(aliasId);
      if (!targetSet.has(aliasId)) {
        targetSet.add(aliasId);
        if (queue) queue.push(aliasId);
      }
    }
    for (const ev of ren.evidence || []) {
      const key = `${ev.relationId}:${ev.source}->${ev.target}`;
      if (!seenRelatedRenameRel.has(key)) {
        seenRelatedRenameRel.add(key);
        relatedIdentityEvidence.push(ev);
      }
    }
  };
  // 1) 焦点自身主体转化主干（仅沿 #03 改置 / #07 整拆 / #12 合成 单向追前身与后继，含改名同体，严禁折返传染）
  const trunkFwd = new Set(family);
  const fwdQueue = sorted([...family]);
  for (let qi = 0; qi < fwdQueue.length; qi += 1) {
    const cur = fwdQueue[qi];
    pullRenameAliasesInto(cur, trunkFwd, fwdQueue);
    if (related.size >= MAX_RECURSIVE_RELATED) continue;
    for (const edge of evolution) {
      if (edge.source !== cur || !isTrunkTransformEdge(edge)) continue;
      const nxt = edge.target;
      if (!trunkFwd.has(nxt) && !collective.has(nxt) && entities.get(nxt)?.type === '机构') {
        addRelatedEntity(nxt);
        trunkFwd.add(nxt);
        fwdQueue.push(nxt);
      }
    }
  }
  const trunkBwd = new Set(family);
  const bwdQueue = sorted([...family]);
  for (let qi = 0; qi < bwdQueue.length; qi += 1) {
    const cur = bwdQueue[qi];
    pullRenameAliasesInto(cur, trunkBwd, bwdQueue);
    if (related.size >= MAX_RECURSIVE_RELATED) continue;
    for (const edge of evolution) {
      if (edge.target !== cur || !isTrunkTransformEdge(edge)) continue;
      const prev = edge.source;
      if (!trunkBwd.has(prev) && !collective.has(prev) && entities.get(prev)?.type === '机构') {
        addRelatedEntity(prev);
        trunkBwd.add(prev);
        bwdQueue.push(prev);
      }
    }
  }
  const trunk = new Set([...family, ...trunkFwd, ...trunkBwd]);
  // 2) 外部关联机构严格 1 跳封顶（并入 #10/#11、析出 #05、同次拆合兄弟及 1 层职事对端，仅补齐其自身改名链，不再向外做第 2 跳扩张）
  const oneHopStructuralPeers = new Set();
  for (const edge of evolution) {
    if (!trunk.has(edge.source) && !trunk.has(edge.target)) continue;
    const structural = isStructuralEvolutionEdge(edge);
    for (const id of [edge.source, edge.target]) {
      if (trunk.has(id)) continue;
      if (addRelatedEntity(id) && structural) oneHopStructuralPeers.add(id);
      else if (related.has(id) && structural) oneHopStructuralPeers.add(id);
    }
  }
  const peerDiscardSet = new Set();
  for (const peerId of sorted([...oneHopStructuralPeers])) {
    pullRenameAliasesInto(peerId, peerDiscardSet, null);
  }
  const staffing = (core.staffEdges || []).filter(edge => family.has(edge.org) && entities.get(edge.official)?.type === '官职');
  const officials = new Set(staffing.map(edge => edge.official));
  // 改称链只扩展采样候选。沿用与否、何时改用新名自身编制仍由截面判定。
  const renames = renameTransitions(core.evolutionEdges, points, entities);
  for (const id of officials) for (const { target } of renames.get(id) || []) officials.add(target);
  // Root trunk-transform family seeds: when the root (or its rename alias) undergoes a whole-trunk
  // transform (reorganize/split_whole/merge_new) into a member of `family` (e.g., splitting into
  // independent departments that later reunite under root), keep those direct trunk continuations
  // active in `familyNow` during independent periods (unless attached to an external parent outside `family`).
  const rootTrunkFamilyIds = new Set();
  for (const edge of evolution) {
    if (!isTrunkTransformEdge(edge)) continue;
    if (rootIdentityIds.has(edge.source) && family.has(edge.target) && !rootIdentityIds.has(edge.target)) {
      rootTrunkFamilyIds.add(edge.target);
    }
    if (rootIdentityIds.has(edge.target) && family.has(edge.source) && !rootIdentityIds.has(edge.source)) {
      rootTrunkFamilyIds.add(edge.source);
    }
  }
  return { root, rootIdentityIds, rootTrunkFamilyIds, rootIdentityEvidence: identity.evidence, relatedIdentityEvidence, family, related, depth, excludedByDepth, officials, staffing, hierarchy, evolution, orgIds: sorted([...family, ...related]) };
}

/**
 * 创建按浮点时刻记忆化复用的 `buildMomentSnapshot` 读取闭包，避免同一构建周期内重复推算相同截面。
 * @param {object} core 宋代过滤后的核心数据
 * @returns {(moment: number) => object} 带缓存的时刻截面读取函数
 */
function createSnapshotReader(core) {
  const snapshots = new Map();
  return moment => {
    if (!snapshots.has(moment)) snapshots.set(moment, buildMomentSnapshot(core, moment));
    return snapshots.get(moment);
  };
}

// Office histories may be reused across institutions. An unbound record belongs
// to this scope only when the snapshot has one unambiguous staffing institution.
// Explicit relationship endpoints take precedence over that inferred placement.
/**
 * 筛选与当前机构沿革作用域内机构真实发生编制关联的官职时间点记录（排除同名官职数百年后在无关机构的记载）。
 * @param {object} core 宋代核心数据集
 * @param {object} scope 机构沿革作用域集合
 * @param {(moment: number) => object} [snapshotAt] 记忆化截面读取器
 * @returns {Map<number, Array<object>>} 官职 ID 到作用域内相关时间点的映射
 */
function scopedOfficialRecords(core, scope, snapshotAt = createSnapshotReader(core)) {
  const bindings = new Map();
  for (const edge of core.staffEdges || []) for (const state of edge.states || []) {
    const id = state.object_timepoint_id;
    if (!bindings.has(id)) bindings.set(id, new Set());
    bindings.get(id).add(edge.org);
  }
  const momentContexts = new Map();
  const contextAt = targetMoment => {
    if (momentContexts.has(targetMoment)) return momentContexts.get(targetMoment);
    const snapshot = snapshotAt(targetMoment);
    const family = new Set([...scope.rootIdentityIds].filter(id => snapshot.entityIds.has(id)));
    const parentsAtMoment = new Map();
    const childrenByParent = new Map();
    for (const edge of snapshot.hierarchyEdges) {
      if (!parentsAtMoment.has(edge.child)) parentsAtMoment.set(edge.child, []);
      parentsAtMoment.get(edge.child).push(edge.parent);
      if (!scope.family.has(edge.child)) continue;
      if (!childrenByParent.has(edge.parent)) childrenByParent.set(edge.parent, []);
      childrenByParent.get(edge.parent).push(edge.child);
    }
    for (const id of scope.rootTrunkFamilyIds || []) {
      if (!snapshot.entityIds.has(id)) continue;
      const ps = parentsAtMoment.get(id) || [];
      const hasExternalParent = ps.some((p) => !scope.family.has(p));
      if (!hasExternalParent) family.add(id);
    }
    const queue = [...family];
    for (let i = 0; i < queue.length; i += 1) {
      for (const child of childrenByParent.get(queue[i]) || []) if (!family.has(child)) {
        family.add(child); queue.push(child);
      }
    }
    const ownersByOfficial = new Map();
    for (const edge of snapshot.staffEdges) {
      if (!scope.officials.has(edge.official)) continue;
      if (!ownersByOfficial.has(edge.official)) ownersByOfficial.set(edge.official, new Set());
      ownersByOfficial.get(edge.official).add(edge.org);
    }
    const context = { family, ownersByOfficial };
    momentContexts.set(targetMoment, context);
    return context;
  };
  const records = [];
  for (const official of scope.officials) for (const point of core.timepoints[String(official)] || []) {
    const moment = temporalMoment(point);
    if (moment == null || moment < 960 || moment >= 1280) continue;
    // A terminal event is evidence at the end of its still-effective staffing.
    const beforeEnd = point.lifecycle_effect === 'deactivate';
    const { family, ownersByOfficial } = contextAt(beforeEnd ? moment - EPS * 2 : moment);
    const owners = ownersByOfficial.get(official);
    if (!owners?.size) continue;
    const explicit = bindings.get(point.id);
    for (const org of owners) {
      if (!family.has(org) || (explicit ? !explicit.has(org) : owners.size !== 1)) continue;
      records.push({ org, official, point, moment });
    }
  }
  return records;
}

/**
 * 综合根机构存续区间、改名链及直属编制证据推算沿革图展示的起止公元年份窗口。
 * @param {object} core 宋代核心数据集
 * @param {object} scope 机构沿革作用域
 * @param {{ start?: number, end?: number }} [overrides={}] 显式起止年份覆盖项
 * @param {Map<number, Array<object>>} [officialRecords] 作用域内官职时间点映射
 * @returns {[number, number]} `[start, end]` 沿革展示年份范围
 */
export function resolveInstitutionRange(core, scope, { start, end } = {}, officialRecords = scopedOfficialRecords(core, scope)) {
  // A reused office title can belong to unrelated institutions centuries apart.
  // Its full record chain is evidence, not the selected institution's time window;
  // staffing dates enter below through the relationships bound to this family.
  const moments = [...scope.family].flatMap((id) => core.timepoints[String(id)] || [])
    .map(temporalMoment).filter((moment) => moment != null && moment >= 960 && moment < 1280);
  // An incoming relationship may be dated by its external parent's endpoint.
  // Include just those endpoint records, not the external entity's full history;
  // otherwise a valid later snapshot can be clipped before it is evaluated.
  const points = new Map(Object.values(core.timepoints || {}).flat().map((point) => [point.id, point]));
  const relatedEdges = [
    ...scope.hierarchy.filter((edge) => scope.family.has(edge.child)),
    ...scope.staffing,
    ...(scope.evolution || core.evolutionEdges || []).filter((edge) => scope.family.has(edge.source) || scope.family.has(edge.target)),
  ];
  for (const edge of relatedEdges) for (const state of edge.states || []) {
    if (state.time) {
      const m = temporalMoment(state.time);
      if (m != null && m >= 960 && m < 1280) moments.push(m);
    }
    for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
      const moment = temporalMoment(points.get(id));
      if (moment != null && moment >= 960 && moment < 1280) moments.push(moment);
    }
  }
  moments.push(...officialRecords.map(record => record.moment));
  const lower = start == null ? (moments.length ? Math.floor(Math.min(...moments)) : 960) : Number(start);
  const upper = end == null ? (moments.length ? Math.min(1280, Math.floor(Math.max(...moments)) + 1) : 1280) : Number(end);
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper) throw new Error('start/end 必须为递增年份；end 为显示范围的右开端点');
  return [lower, upper];
}

// Candidate reachability is deliberately broad. Refine only after evaluating
// membership: a former child's later history must not stretch its old parent's
// window. Boundary inclusion retains the very event that moves a child out.
/**
 * 根据根机构、直属子机构及挂靠编制在粗范围边界内的实际最早/最晚确证时刻收紧沿革图起止边界。
 * @param {object} core 宋代核心数据集
 * @param {object} scope 机构沿革作用域
 * @param {Map<number, Array<object>>} orgIntervals 机构存续区间映射
 * @param {[number, number]} broadRange 粗略起止年份窗口
 * @param {object} options 构建选项
 * @param {Map<number, Array<object>>} officialRecords 作用域内官职记录
 * @returns {[number, number]} 精炼后的起止年份窗口
 */
function refineInstitutionRange(core, scope, orgIntervals, broadRange, options, officialRecords) {
  const [broadStart, broadEnd] = broadRange;
  const moments = [];
  const add = (moment) => {
    if (moment != null && Number.isFinite(moment) && moment >= 960 && moment < 1280) moments.push(moment);
  };
  const inScope = (id, moment) => moment != null && (orgIntervals.get(id) || [])
    .some(span => moment >= span.start - EPS && moment <= span.end + EPS);
  const points = new Map(Object.entries(core.timepoints || {}).flatMap(([owner, list]) =>
    list.map(point => [point.id, { point, owner: Number(owner) }])));
  for (const id of scope.family) {
    for (const point of core.timepoints[String(id)] || []) {
      const moment = temporalMoment(point);
      // Root evidence can explicitly describe consequences after abolition.
      if (scope.rootIdentityIds.has(id) || inScope(id, moment)) add(moment);
    }
    for (const span of orgIntervals.get(id) || []) {
      // Artificial sweep limits are not historical entry/exit evidence.
      if (span.start > broadStart + EPS) add(span.start);
      if (span.end < broadEnd - EPS) add(span.end);
    }
  }
  const edges = [
    ...scope.hierarchy.filter(edge => scope.family.has(edge.child)),
    ...scope.staffing,
    ...(scope.evolution || core.evolutionEdges || []).filter(edge => scope.family.has(edge.source) || scope.family.has(edge.target)),
  ];
  for (const edge of edges) for (const state of edge.states || []) {
    const endpoints = [points.get(state.subject_timepoint_id), points.get(state.object_timepoint_id)].filter(Boolean);
    const endpointMoments = endpoints.map(({ point }) => temporalMoment(point));
    if (state.time) endpointMoments.push(temporalMoment(state.time));
    const directRoot = [edge.parent, edge.child, edge.org, edge.source, edge.target]
      .some(id => scope.rootIdentityIds.has(id));
    // A later relationship can reuse an old endpoint record. Scope is evaluated
    // at the state's effective moment (the later dated endpoint), not separately
    // at each endpoint's own date, matching the shared snapshot assignment rule.
    const datedMoments = endpoints.map(({ point }) => timepointMoment(point)).filter(moment => moment != null);
    if (state.time) {
      const tm = timepointMoment(state.time);
      if (tm != null) datedMoments.push(tm);
    }
    const effectiveMoment = datedMoments.length ? Math.max(...datedMoments) : null;
    const ownerIds = endpoints.length
      ? endpoints.map(({ owner }) => owner)
      : [edge.parent, edge.child, edge.org, edge.source, edge.target].filter(v => v != null);
    const scoped = ownerIds.some((owner) => scope.family.has(owner) && inScope(owner, effectiveMoment));
    // Keep both dates of an accepted state: they are separate pieces of evidence,
    // not permission to silently replace the relationship with a single date.
    if (directRoot || scoped) endpointMoments.forEach(add);
  }
  for (const record of officialRecords) if (inScope(record.org, record.moment)) add(record.moment);
  if (!moments.length) return broadRange; // Undated evidence remains explicitly undated.
  const start = options.start == null ? Math.max(broadStart, Math.floor(Math.min(...moments))) : broadStart;
  const end = options.end == null ? Math.min(broadEnd, Math.floor(Math.max(...moments)) + 1) : broadEnd;
  return start < end ? [start, end] : broadRange;
}

/**
 * 根机构在截面引擎中的存在末端：从证据范围终点起，沿存在状态边界逐段检查，仍存在（含推定、弱推定）就延到下一边界，
 * 直到不存在或宋末。缺少记载不等于罢废，层级图照此显示，沿革图须一致。
 * @param {object} data 宋代核心数据
 * @param {object} scope 沿革图机构范围
 * @param {(moment: number) => object} snapshotAt 截面读取函数
 * @param {number} end 证据决定的显示终点（右开）
 * @returns {number} 延长后的显示终点（右开）
 */
export function rootExistenceEnd(data, scope, snapshotAt, end) {
  const rootIds = [...scope.rootIdentityIds];
  const marks = [end, ...existenceBoundaryMoments(data, rootIds).filter((moment) => moment > end + EPS && moment < 1280)];
  let extended = end;
  for (const [index, moment] of marks.entries()) {
    const snapshot = snapshotAt(moment);
    if (!rootIds.some((id) => existenceStateOf(snapshot, id))) break;
    extended = marks[index + 1] ?? 1280;
  }
  return extended;
}

/**
 * 根机构在截面引擎中的存在起端：从证据范围起点往前，沿存在状态边界逐段检查，仍存在（含“宋初”这类年代区间
 * 带来的可能存在段）就前移到该边界，直到不存在或宋初。层级图照此显示，沿革图须一致。
 * @param {object} data 宋代核心数据
 * @param {object} scope 沿革图机构范围
 * @param {(moment: number) => object} snapshotAt 截面读取函数
 * @param {number} start 证据决定的显示起点
 * @returns {number} 前移后的显示起点
 */
export function rootExistenceStart(data, scope, snapshotAt, start) {
  const rootIds = [...scope.rootIdentityIds];
  const marks = existenceBoundaryMoments(data, rootIds).filter((moment) => moment < start - EPS && moment >= 960).reverse();
  let extended = start;
  for (const moment of marks) {
    if (!rootIds.some((id) => existenceStateOf(snapshotAt(moment), id))) break;
    extended = moment;
  }
  return extended;
}

/** 各机构自身有定年的证据时刻：本机构的时间点，及以其为下级的隶属记载两端。 */
function ownEvidenceMoments(orgIds, timepoints, edges, pointById) {
  const moments = new Map(orgIds.map(id => [id, []]));
  for (const id of orgIds) for (const point of timepoints[String(id)] || []) {
    const moment = timepointMoment(point);
    if (moment != null) moments.get(id).push(moment);
  }
  for (const edge of edges) if (moments.has(edge.child)) for (const state of edge.states || []) {
    if (state.edge_action === 'detach' || state.edge_action === 'revoke') continue;
    if (state.time) {
      const m = timepointMoment(state.time);
      if (m != null) moments.get(edge.child).push(m);
    }
    for (const pointId of [state.subject_timepoint_id, state.object_timepoint_id]) {
      const moment = timepointMoment(pointById.get(pointId));
      if (moment != null) moments.get(edge.child).push(moment);
    }
  }
  return moments;
}

/** 上级撤后短暂复置（复置后在图内又撤，两者之间上级自身别无定年记载）时，截面会让仍挂着旧隶属的
 * 下级在这段复置期内随之“重现”。这样的重现段（及其后紧接的各段）若完全落在这段复置期内、本机构其间
 * 又没有任何自身定年记载，就只是上级复置的推论，不是下级复置的证据：删去。
 * 上级复置后存续到图末、或复置期内另有记载的，下级照旧延续，不在此列。 */
export function dropInheritedRevivals(orgIntervals, scope, evidence, rangeEnd) {
  // 按删改前的区段判断上级复置期，处理顺序不影响结果
  const original = new Map(orgIntervals);
  // 段 index 起与之首尾相接各段的终点
  const chainEnd = (spans, index) => {
    let last = index;
    while (last + 1 < spans.length && Math.abs(spans[last + 1].start - spans[last].end) < EPS) last += 1;
    return last;
  };
  // 上级在 moment 短暂复置时，返回这段复置期的终点
  const brieflyRevivedUntil = (id, moment) => {
    const spans = original.get(id) || [];
    const index = spans.findIndex((span, at) => at > 0 && Math.abs(span.start - moment) < EPS && span.start > spans[at - 1].end + EPS);
    if (index < 0) return null;
    const end = spans[chainEnd(spans, index)].end;
    if (end >= rangeEnd - EPS) return null;
    const between = (evidence.get(id) || []).some(at => at > moment + EPS && at < end - EPS);
    return between ? null : end;
  };
  for (const [id, spans] of orgIntervals) {
    if (scope.rootIdentityIds.has(id) || !spans.length) continue;
    const kept = [spans[0]];
    for (let index = 1; index < spans.length;) {
      const span = spans[index];
      const last = chainEnd(spans, index);
      const to = spans[last].end;
      const parentEnds = span.start > spans[index - 1].end + EPS
        ? span.parents.map(parent => brieflyRevivedUntil(parent, span.start)).filter(end => end != null) : [];
      const inherited = parentEnds.some(end => to <= end + EPS)
        && !(evidence.get(id) || []).some(moment => moment >= span.start - EPS && moment <= to + EPS);
      if (!inherited) kept.push(...spans.slice(index, last + 1));
      index = last + 1;
    }
    orgIntervals.set(id, kept);
  }
}

/**
 * 从核心数据快照构建指定根机构的沿革骨架数据（含根带、直属下级存续段、存在确定性分段与编制时间段）。
 * @param {object} raw 原始核心数据集
 * @param {number|string} rootId 目标根机构实体 ID
 * @param {object} [options={}] 构建参数选项
 * @returns {object} 尚未注入数据库原始引文校订前的沿革骨架对象
 */
export function buildInstitutionSkeleton(raw, rootId, options = {}) {
  const data = filterSongData(raw);
  const snapshotAt = createSnapshotReader(data);
  const scope = collectInstitutionScope(data, Number(rootId), options);
  const officialRecords = scopedOfficialRecords(data, scope, snapshotAt);
  let [start, end] = resolveInstitutionRange(data, scope, options, officialRecords);
  // 与层级图对齐：最后一条记载之后，截面引擎仍判定根机构存在（推定、弱推定）的，显示范围延到其存在末端
  // 证据窗口（由记载决定）与显示范围分开：显示范围在证据窗口后接上根机构仍存在的尾段。
  // 先按证据宽范围延长取样区间；证据收窄后再从收窄的终点重算一次
  let evidenceEnd = end, evidenceBegin = start;
  if (options.end == null) end = rootExistenceEnd(data, scope, snapshotAt, end);
  if (options.start == null) start = rootExistenceStart(data, scope, snapshotAt, start);
  const entityById = new Map(data.entities.map((entity) => [entity.id, entity]));
  const titleOf = (id) => entityById.get(id)?.title || String(id);
  const pointById = new Map(Object.entries(data.timepoints).flatMap(([id, points]) => points.map((point) => [point.id, { ...point, entity_id: Number(id) }])));
  const moments = new Set([start]);
  // Incoming parent evidence can change a child's assignment even when the child's
  // own point is undated; include both endpoints as snapshot evaluation candidates.
  const orgSet = new Set(scope.orgIds);
  const relevantEdges = [...scope.hierarchy.filter((edge) => orgSet.has(edge.child)),
    ...scope.staffing,
    ...data.evolutionEdges.filter((edge) => orgSet.has(edge.source) || orgSet.has(edge.target))];
  const candidatePoints = new Set([...scope.orgIds, ...scope.officials].flatMap((id) => (data.timepoints[String(id)] || []).map((point) => point.id)));
  for (const edge of relevantEdges) for (const state of edge.states || []) {
    candidatePoints.add(state.subject_timepoint_id); candidatePoints.add(state.object_timepoint_id);
    if (state.time) {
      const m = timepointMoment(state.time);
      if (m != null && m >= start && m < end) moments.add(m);
      if (state.time.time_type === 'bounded') {
        for (const bm of [state.time.year_start, state.time.year_end]) {
          if (Number.isFinite(bm) && bm >= start && bm < end) moments.add(bm);
        }
      }
    }
  }
  for (const id of candidatePoints) {
    const moment = timepointMoment(pointById.get(id));
    if (moment != null && moment >= start && moment < end) moments.add(moment);
  }
  const orgIntervals = new Map(scope.orgIds.map((id) => [id, []]));
  // 为家族内机构收集指向家族外上级的历史归属轨迹（不改变主窗口与存续区段），供三层聚合按真实外部去向分簇。
  // 从包含统称展开的 hierarchy 提取外部上级彼此之间的真实上下级机构隶属（如 尚书省 ⊃ 尚书省工部 ⊃ 军器监、太府寺 ⊃ 都提举市易司），
  // 供前端绘制方案 B 多层递归外部祖先外框与同刻上下级消歧。
  const externalAncestorsByParent = new Map();
  for (const edge of (scope.hierarchy || data.hierarchyEdges || [])) {
    if (scope.family.has(edge.child) || scope.family.has(edge.parent)) continue;
    if (entityById.get(edge.parent)?.type !== '机构' || entityById.get(edge.child)?.type !== '机构') continue;
    if (!externalAncestorsByParent.has(edge.child)) externalAncestorsByParent.set(edge.child, new Set());
    externalAncestorsByParent.get(edge.child).add(edge.parent);
  }
  const externalAncestorsOf = (id, memo = new Map()) => {
    if (memo.has(id)) return memo.get(id);
    const out = new Set();
    const queue = [...(externalAncestorsByParent.get(id) || [])];
    for (let i = 0; i < queue.length; i += 1) {
      const parent = queue[i];
      if (out.has(parent)) continue;
      out.add(parent);
      for (const next of externalAncestorsByParent.get(parent) || []) queue.push(next);
    }
    memo.set(id, out);
    return out;
  };
  const externalEdgesByChild = new Map();
  for (const edge of scope.hierarchy) {
    if (!scope.family.has(edge.child) || scope.rootIdentityIds.has(edge.child) || scope.family.has(edge.parent)) continue;
    if (entityById.get(edge.parent)?.type !== '机构') continue;
    if (!externalEdgesByChild.has(edge.child)) externalEdgesByChild.set(edge.child, []);
    externalEdgesByChild.get(edge.child).push(edge);
  }
  const staffIntervals = new Map();
  const openOrg = new Map();
  const openStaff = new Map();
  const momentLabels = new Map();
  for (const id of candidatePoints) {
    const point = pointById.get(id); const moment = timepointMoment(point);
    if (moment != null && point?.time) {
      const key = moment.toFixed(6);
      if (!momentLabels.has(key)) momentLabels.set(key, point.time);
    }
  }
  const label = (moment) => momentLabels.get(moment?.toFixed(6)) || `${Math.floor(moment)}年`;
  // 模糊纪年的隶属在区间起点可能、终点确定，两端都要取样。
  const affiliationBoundaries = [...candidatePoints].map((id) => pointById.get(id))
    .filter((point) => point?.time_type === 'bounded').flatMap((point) => [point.year_start, point.year_end])
    .filter(Number.isFinite);
  // 层级图逐年取截面：模糊纪年记载在起年已可能存在（如“熙宁间”自 1068 起）。色带区间同样在这些起止年
  // 与存在状态变化年取样，否则会被吸到下一条（可能属于别的机构的）记载年份，与层级图对不上。
  for (const moment of [...existenceBoundaryMoments(data, scope.orgIds), ...affiliationBoundaries]) {
    if (moment >= start && moment < end) moments.add(moment);
  }
  const allMoments = [...moments].sort((a, b) => a - b);
  // 存在状态（确定、可能、推定、弱推定）按截面逐时刻记录；状态变化的年份不一定有记载，另行补取。
  // 色带画在上级框里，同时表示“存在”和“隶属此上级”，取两者中较弱者；隶属确定与否与层级图连线同一规则。
  const existenceAt = new Map();
  const staffExistenceAt = new Map();
  const relationRows = new Map((data.timelineRelations || []).map((row) => [String(row.id), row]));
  const STATE_STRENGTH = { certain: 3, presumed: 2, possible: 1, weak: 0 };
  const weaker = (a, b) => (STATE_STRENGTH[a] <= STATE_STRENGTH[b] ? a : b);
  const affiliationStateOf = (edge, moment) => hierarchyTimeState(edge, pointById, relationRows, moment);
  const recordExistence = (moment, snapshot) => {
    const edgesByChild = new Map();
    for (const edge of snapshot.hierarchyEdges) {
      if (!edgesByChild.has(edge.child)) edgesByChild.set(edge.child, []);
      edgesByChild.get(edge.child).push(edge);
    }
    existenceAt.set(moment, new Map(scope.orgIds.map((id) => {
      let state = existenceStateOf(snapshot, id);
      if (state) for (const edge of edgesByChild.get(id) || []) state = weaker(state, affiliationStateOf(edge, moment));
      return [id, state];
    })));
    // 编制行的状态（机构、官职、关系时间、本机构此官的记载新旧取最弱），与色带同样逐时刻记录。
    const staffStates = new Map();
    for (const edge of snapshot.staffEdges) if (scope.family.has(edge.org) && scope.officials.has(edge.official)) {
      const key = `${edge.org}:${edge.official}`;
      const state = staffEdgeStateOf(data, snapshot, edge);
      // 同一机构同一官职有几条记载并存时，任一条确定即确定，取较强者。
      staffStates.set(key, staffStates.has(key) && weaker(staffStates.get(key), state) === state ? staffStates.get(key) : state);
    }
    staffExistenceAt.set(moment, staffStates);
  };
  for (const moment of allMoments) {
    const snapshot = snapshotAt(moment);
    recordExistence(moment, snapshot);
    const parentsOf = new Map();
    for (const edge of snapshot.hierarchyEdges) {
      if (!parentsOf.has(edge.child)) parentsOf.set(edge.child, []);
      parentsOf.get(edge.child).push(edge.parent);
    }
    const familyNow = new Set([...scope.rootIdentityIds].filter(id => snapshot.entityIds.has(id)));
    for (const id of scope.rootTrunkFamilyIds || []) {
      if (!snapshot.entityIds.has(id)) continue;
      const ps = parentsOf.get(id) || [];
      const hasExternalParent = ps.some((p) => !scope.family.has(p));
      if (!hasExternalParent) familyNow.add(id);
    }
    const activeChildren = new Map();
    for (const edge of snapshot.hierarchyEdges) {
      if (!scope.family.has(edge.child)) continue;
      if (!activeChildren.has(edge.parent)) activeChildren.set(edge.parent, []);
      activeChildren.get(edge.parent).push(edge.child);
    }
    const activeQueue = [...familyNow];
    for (let index = 0; index < activeQueue.length; index += 1) {
      for (const child of activeChildren.get(activeQueue[index]) || []) if (!familyNow.has(child)) {
        familyNow.add(child); activeQueue.push(child);
      }
    }
    const visible = new Set([...familyNow, ...[...scope.related].filter((id) => snapshot.entityIds.has(id))]);
    for (const id of visible) {
      const parents = sorted(parentsOf.get(id) || []);
      const current = openOrg.get(id);
      if (current && JSON.stringify(current.parents) === JSON.stringify(parents)) continue;
      if (current) current.end = moment;
      const interval = { start: moment, end, parents, parentTitles: parents.map(titleOf), exit: null };
      orgIntervals.get(id).push(interval); openOrg.set(id, interval);
    }
    for (const [id, interval] of openOrg) if (!visible.has(id)) {
      interval.end = moment;
      // Enrichment checks this entity's own evidence before making any abolition claim.
      interval.exit = { kind: '移出', semanticKind: 'scope_exit', to: sorted(parentsOf.get(id) || []).map((parent) => ({ id: parent, title: titleOf(parent) })) };
      openOrg.delete(id);
    }
    const currentStaff = new Map();
    for (const edge of snapshot.staffEdges) if (familyNow.has(edge.org) && scope.officials.has(edge.official)) {
      const key = `${edge.org}:${edge.official}`;
      currentStaff.set(key, { quota: edge.staff_quota ?? '', type: edge.staff_type || '',
        ...(edge.carriedFrom != null ? { carriedFrom: edge.carriedFrom, carriedRelationId: edge.id, renameRelationIds: edge.renameRelationIds } : {}) });
    }
    for (const [key, staff] of currentStaff) {
      const current = openStaff.get(key);
      if (current && current.quota === staff.quota && current.type === staff.type
        && current.carriedRelationId === staff.carriedRelationId) continue;
      if (current) current.end = moment;
      const interval = { start: moment, end, ...staff };
      if (!staffIntervals.has(key)) staffIntervals.set(key, []);
      staffIntervals.get(key).push(interval); openStaff.set(key, interval);
    }
    for (const [key, interval] of openStaff) if (!currentStaff.has(key)) { interval.end = moment; openStaff.delete(key); }
  }
  if (options.start == null || options.end == null) {
    const refined = refineInstitutionRange(data, scope, orgIntervals, [start, end], options, officialRecords);
    // 证据收窄只裁到最后记载；根机构仍存在的尾段不随之截掉
    evidenceEnd = refined[1];
    evidenceBegin = refined[0];
    if (options.end == null) refined[1] = Math.min(end, rootExistenceEnd(data, scope, snapshotAt, refined[1]));
    if (options.start == null) refined[0] = Math.max(start, rootExistenceStart(data, scope, snapshotAt, refined[0]));
    if (refined[0] !== start || refined[1] !== end) {
      [start, end] = refined;
      // The first sweep already resolves every state inside the narrower window.
      // Clip its intervals rather than recomputing all graph snapshots a second time.
      for (const intervals of [orgIntervals, staffIntervals]) for (const [id, spans] of intervals) {
        intervals.set(id, spans.filter(span => span.end > start + EPS && span.start < end - EPS)
          .map(span => ({ ...span, start: Math.max(start, span.start), end: Math.min(end, span.end),
            ...(Object.hasOwn(span, 'exit') && span.end >= end ? { exit: null } : {}) })));
      }
    }
  }
  // 记载归属（区间内事件、范围外记载、无截面原因）按证据窗口判断；延长的尾段只显示存在状态，不吸纳离开后的旧记载
  const evidenceStop = Math.min(end, evidenceEnd);
  // 编制行：官职本身的存在边界，以及本机构此官记载之后转为推定、弱推定的年份。
  const staffEvidence = scope.staffing
    .flatMap((edge) => edge.states || [])
    .filter((state) => state.edge_action !== 'revoke')
    .flatMap((state) => [pointById.get(state.subject_timepoint_id), pointById.get(state.object_timepoint_id), state.time].filter(Boolean))
    .map((point) => (point?.time_type === 'bounded' ? point.year_start : timepointMoment(point)))
    .filter(Number.isFinite);
  const staffBoundaries = [...existenceBoundaryMoments(data, [...scope.officials]), 1082, 1127,
    ...staffEvidence.flatMap((moment) => [Math.floor(moment) + 1, Math.floor(moment) + 31])];
  for (const moment of [start, ...existenceBoundaryMoments(data, scope.orgIds), ...affiliationBoundaries, ...staffBoundaries]) {
    if (moment < start || moment >= end || existenceAt.has(moment)) continue;
    recordExistence(moment, snapshotAt(moment));
  }
  const existenceMoments = [...existenceAt.keys()].sort((a, b) => a - b);
  const existenceOf = (id, table = existenceAt) => {
    const segments = [];
    existenceMoments.forEach((moment, index) => {
      const state = table.get(moment).get(id) ?? null;
      const next = existenceMoments[index + 1] ?? end;
      const last = segments.at(-1);
      if (last && last.state === state && Math.abs(last.end - moment) < EPS) last.end = next;
      else segments.push({ start: moment, end: next, state });
    });
    // 按最终显示范围裁剪：范围精化后与显式指定同一范围的结果一致。
    return segments.filter((segment) => segment.state != null && segment.end > start + EPS && segment.start < end - EPS)
      .map((segment) => ({ ...segment, start: Math.max(start, segment.start), end: Math.min(end, segment.end) }));
  };
  dropInheritedRevivals(orgIntervals, scope, ownEvidenceMoments(scope.orgIds, data.timepoints, relevantEdges, pointById), end);
  const eventsOf = (id) => (raw.timepoints[String(id)] || []).map((point) => ({
    id: point.id, moment: temporalMoment(point), time: point.time, event: point.event,
    month: point.month ?? null, leap: Boolean(point.is_leap_month), day: point.day ?? null,
    type: point.event_type, effect: point.lifecycle_effect, quotes: [],
  }));
  const relationPoints = (edges) => edges.flatMap((edge) => (edge.states || []).flatMap((state) =>
    [pointById.get(state.subject_timepoint_id), pointById.get(state.object_timepoint_id), state.time].filter(Boolean)));
  const noSnapshotReason = (points, edges = []) => {
    const dated = points.map(temporalMoment).filter((moment) => moment != null);
    for (const edge of edges) for (const period of edge.periods || []) {
      if (Number.isFinite(period.start)) dated.push(period.start);
      if (Number.isFinite(period.end)) dated.push(period.end);
    }
    if (!dated.length) return null;
    const outside = dated.every((moment) => moment < start || moment >= evidenceStop);
    return { status: outside ? 'outside_range' : 'no_visible_snapshot',
      reason: outside ? '定年记载均在所选范围外，且范围内没有有效截面' : '存在定年记载，但所选机构范围内没有有效截面',
      range: [start, evidenceStop], evidenceTimepointIds: sorted(points.filter((point) => temporalMoment(point) != null).map((point) => point.id)) };
  };
  const externalParentIds = new Set();
  const ancestorMemo = new Map();
  const buildExternalAffiliations = (id, intervals) => {
    const rawEdges = externalEdgesByChild.get(id) || [];
    const byParent = new Map();
    const realSpans = intervals.filter((span) => !span.displayOnly);
    const inRootStart = realSpans.length ? Math.min(...realSpans.map((span) => span.start)) : null;
    const inRootEnd = realSpans.length ? Math.max(...realSpans.map((span) => span.end)) : null;
    for (const edge of rawEdges) {
      const states = edge.states || [];
      const relIds = sorted(states.flatMap((state) => [state.id, ...(state.sourceRelationIds || [])]).filter((v) => v != null));
      let earliest = null;
      let earliestTime = '';
      for (const state of states) {
        if (state.edge_action === 'detach') continue;
        const sp = pointById.get(state.subject_timepoint_id);
        const op = pointById.get(state.object_timepoint_id);
        const dated = [sp, op, state.time].filter(Boolean).map((pt) => ({ pt, m: timepointMoment(pt) })).filter((entry) => entry.m != null);
        const eff = dated.length ? dated.reduce((a, b) => (b.m > a.m ? b : a)) : null;
        if (eff && (earliest == null || eff.m < earliest)) {
          earliest = eff.m;
          earliestTime = eff.pt?.raw_time || eff.pt?.time || `${Math.floor(eff.m)}年`;
        }
      }
      const prev = byParent.get(edge.parent);
      if (!prev || (earliest != null && (prev.start == null || earliest < prev.start))) {
        byParent.set(edge.parent, {
          parentId: edge.parent,
          parentTitle: titleOf(edge.parent),
          start: earliest,
          time: earliestTime || '年月未定',
          relationIds: sorted([...(prev?.relationIds || []), ...relIds]),
        });
      } else {
        prev.relationIds = sorted([...prev.relationIds, ...relIds]);
      }
    }
    for (const span of realSpans) {
      if (span.exit?.kind !== '移出') continue;
      for (const target of span.exit.to || []) {
        if (scope.family.has(target.id) || entityById.get(target.id)?.type !== '机构') continue;
        if (!byParent.has(target.id)) {
          byParent.set(target.id, {
            parentId: target.id,
            parentTitle: target.title || titleOf(target.id),
            start: span.end,
            time: span.endLabel || `${Math.floor(span.end)}年`,
            relationIds: [],
          });
        }
      }
    }
    const entries = [...byParent.values()].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.parentId - b.parentId);
    // 同一时刻同时存在上下两级外部机构（如太府寺与尚书省户部）时，标注较粗的祖先上级，避免聚合时把同一去向拆裂。
    return entries.map((entry) => {
      const sameMomentPeers = entries.filter((other) => other.parentId !== entry.parentId
        && ((entry.start == null && other.start == null)
          || (entry.start != null && other.start != null && Math.abs(entry.start - other.start) < 1)));
      const supersededBy = sameMomentPeers.find((other) => externalAncestorsOf(other.parentId, ancestorMemo).has(entry.parentId))?.parentId ?? null;
      const phase = entry.start == null
        ? 'undated'
        : inRootEnd != null && entry.start >= inRootEnd - 1
          ? 'post_exit'
          : inRootStart != null && entry.start < inRootStart - EPS
            ? 'pre_entry'
            : 'concurrent';
      externalParentIds.add(entry.parentId);
      return { ...entry, phase, ...(supersededBy != null ? { supersededBy } : {}) };
    });
  };
  const orgs = scope.orgIds.map((id) => {
    let intervals = orgIntervals.get(id).filter((interval) => interval.end > interval.start + EPS);
    const incoming = scope.hierarchy.filter((edge) => edge.child === id && scope.family.has(edge.parent));
    const displayOmission = !intervals.length ? noSnapshotReason([...(raw.timepoints[String(id)] || []), ...relationPoints(incoming)], incoming) : null;
    if (!intervals.length && !displayOmission) {
      // No dated, in-scope snapshot: retain the evidence as an explicitly undated
      // display strip. Its width is not the institution's lifespan or affiliation.
      const parents = sorted(incoming.map((edge) => edge.parent));
      intervals = [{ start, end, parents: [], parentTitles: [], displayParents: parents,
        displayOnly: true, attested: ['年月未定'], exit: null,
        startLabel: '年月未定', endLabel: '年月未定' }];
    }
    const events = eventsOf(id);
    // 色带起止文字只取本机构自己的记载，或与本机构相连关系的端点记载；都没有时写公历年，不借别的机构的纪年
    const ownPoints = raw.timepoints[String(id)] || [];
    const linkedEdges = [...relevantEdges, ...scope.hierarchy].filter((edge) => [edge.child, edge.parent, edge.source, edge.target, edge.org].includes(id));
    const linkedPoints = linkedEdges.flatMap((edge) => (edge.states || []).flatMap((state) => [pointById.get(state.subject_timepoint_id), pointById.get(state.object_timepoint_id)])).filter(Boolean);
    // 隶属随上级（或演变前后机构）的存废而变：再取这些相连机构自己的记载，如上级罢废、改名的那一条
    const linkedEntityPoints = [...new Set(linkedEdges.flatMap((edge) => [edge.child, edge.parent, edge.source, edge.target, edge.org]))]
      .filter((other) => other != null && other !== id).flatMap((other) => raw.timepoints[String(other)] || []);
    const timeAt = (points, moment) => points.find((point) => point?.time && ((timepointMoment(point) != null && Math.abs(timepointMoment(point) - moment) < EPS)
      || (point.time_type === 'bounded' && Math.abs(Number(point.year_start) - moment) < EPS)))?.time;
    const ownLabel = (moment) => events.find((event) => event.moment != null && Math.abs(event.moment - moment) < EPS)?.time
      || timeAt(ownPoints, moment) || timeAt(linkedPoints, moment) || timeAt(linkedEntityPoints, moment) || `${Math.floor(moment)}年`;
    if (scope.rootIdentityIds.has(id) || scope.related.has(id)) {
      for (const span of intervals) {
        if (!span.displayOnly) {
          for (const pid of span.parents || []) {
            if (!scope.family.has(pid) && entityById.get(pid)?.type === '机构') externalParentIds.add(pid);
          }
        }
        if (scope.rootIdentityIds.has(id)) {
          for (const target of span.exit?.to || []) {
            if (!scope.family.has(target.id) && entityById.get(target.id)?.type === '机构') externalParentIds.add(target.id);
          }
        }
      }
    }
    const externalAffiliations = scope.family.has(id) && !scope.rootIdentityIds.has(id)
      ? buildExternalAffiliations(id, intervals)
      : [];
    return { id, title: titleOf(id), entityType: '机构', hierarchyDepth: scope.depth.get(id) ?? null,
      scopeRole: scope.rootIdentityIds.has(id) ? 'root' : scope.family.has(id) ? 'descendant' : 'related',
      collectiveProvenance: incoming.filter((edge) => edge.viaCollective != null).map((edge) => ({ parent: edge.parent, collective: edge.viaCollective, relationIds: sorted((edge.states || []).flatMap((state) => state.sourceRelationIds || [])) })),
      ...(externalAffiliations.length ? { externalAffiliations } : {}),
      undated: intervals.length > 0 && intervals.every((interval) => interval.displayOnly), displayOmission,
      existence: existenceOf(id),
      intervals: intervals.map((interval) => ({ ...interval, startLabel: interval.startLabel || ownLabel(interval.start), endLabel: interval.end === end ? '显示范围结束' : interval.endLabel || ownLabel(interval.end) })),
      events: events.filter((event) => event.moment != null && event.moment >= start && event.moment < evidenceStop).sort((a, b) => a.moment - b.moment || a.id - b.id),
      undatedEvents: events.filter((event) => event.moment == null),
      outsideRangeEvents: events.filter((event) => event.moment != null && (event.moment < start || event.moment >= evidenceStop)),
    };
  });
  // 向上递归扩展完整外部上级祖先链直至最顶层（仅做防环保护，含保守改名链），
  // 仅保留在当前显示窗口内真实活跃或直接改名相连的祖先节点。
  const MAX_EXTERNAL_ANCESTOR_HOPS = 12;
  const seedExternalParentIds = new Set(externalParentIds);
  const externalParentHop = new Map(sorted(seedExternalParentIds).map((pid) => [pid, 0]));
  const externalRenameCache = new Map();
  const getExternalRename = (pid) => {
    if (!externalRenameCache.has(pid)) {
      const ren = rootRenameIdentity(data, pid);
      for (const rid of ren.ids) externalRenameCache.set(rid, ren);
    }
    return externalRenameCache.get(pid);
  };
  const ancestorQueue = sorted(seedExternalParentIds);
  for (let qi = 0; qi < ancestorQueue.length; qi += 1) {
    const pid = ancestorQueue[qi];
    const hop = externalParentHop.get(pid) ?? 0;
    const ren = getExternalRename(pid);
    for (const ev of ren?.evidence || []) {
      const other = ev.source === pid ? ev.target : ev.target === pid ? ev.source : null;
      if (other == null || other === pid || scope.family.has(other) || entityById.get(other)?.type !== '机构') continue;
      if (!Number.isFinite(ev.moment) || ev.moment < start - 5 || ev.moment > end + 5) continue;
      if (!externalParentHop.has(other)) {
        externalParentHop.set(other, hop);
        externalParentIds.add(other);
        ancestorQueue.push(other);
      }
    }
    if (hop >= MAX_EXTERNAL_ANCESTOR_HOPS) continue;
    for (const anc of sorted(externalAncestorsByParent.get(pid) || [])) {
      if (anc === pid || scope.family.has(anc) || externalParentHop.has(anc)) continue;
      externalParentHop.set(anc, hop + 1);
      externalParentIds.add(anc);
      ancestorQueue.push(anc);
    }
  }

  let externalParents = [];
  if (externalParentIds.size) {
    const extIdList = sorted(externalParentIds);
    const extMomentSet = new Set(existenceMoments);
    extMomentSet.add(start);
    for (const m of existenceBoundaryMoments(data, extIdList)) {
      if (m >= start && m < end) extMomentSet.add(m);
    }
    for (const edge of scope.hierarchy) {
      if (!externalParentIds.has(edge.child)) continue;
      for (const state of edge.states || []) {
        for (const pt of [pointById.get(state.subject_timepoint_id), pointById.get(state.object_timepoint_id), state.time].filter(Boolean)) {
          const m = timepointMoment(pt);
          if (m != null && m >= start && m < end) extMomentSet.add(m);
          if (pt?.time_type === 'bounded') {
            for (const bm of [pt.year_start, pt.year_end]) {
              if (Number.isFinite(bm) && bm >= start && bm < end) extMomentSet.add(bm);
            }
          }
        }
      }
    }
    const extMoments = [...extMomentSet].filter((m) => m >= start && m < end).sort((a, b) => a - b);
    const extSnapData = extMoments.map((moment) => {
      const snapshot = snapshotAt(moment);
      const parentsByChild = new Map();
      for (const edge of snapshot.hierarchyEdges) {
        if (!externalParentIds.has(edge.child) || !externalParentIds.has(edge.parent)) continue;
        if (edge.child === edge.parent || scope.family.has(edge.parent)) continue;
        if (!parentsByChild.has(edge.child)) parentsByChild.set(edge.child, []);
        parentsByChild.get(edge.child).push(edge.parent);
      }
      return { moment, snapshot, parentsByChild };
    });

    const rawExternalById = new Map();
    for (const pid of extIdList) {
      const spans = [];
      const existence = [];
      const intervals = [];
      const parentDurations = new Map();
      for (let index = 0; index < extSnapData.length; index += 1) {
        const { moment, snapshot, parentsByChild } = extSnapData[index];
        const next = extMoments[index + 1] ?? end;
        if (next <= start + EPS || moment >= end - EPS) continue;
        const state = existenceStateOf(snapshot, pid);
        if (!state) continue;
        const a = Math.max(start, moment);
        const b = Math.min(end, next);
        if (b <= a + EPS) continue;
        const lastSpan = spans.at(-1);
        if (lastSpan && Math.abs(lastSpan.end - a) < EPS) lastSpan.end = b;
        else spans.push({ start: a, end: b });

        const lastEx = existence.at(-1);
        if (lastEx && lastEx.state === state && Math.abs(lastEx.end - a) < EPS) lastEx.end = b;
        else existence.push({ start: a, end: b, state });

        const activeParents = sorted(parentsByChild.get(pid) || []);
        for (const anc of activeParents) {
          parentDurations.set(anc, (parentDurations.get(anc) || 0) + (b - a));
        }
        const lastIv = intervals.at(-1);
        if (lastIv && JSON.stringify(lastIv.parents) === JSON.stringify(activeParents) && Math.abs(lastIv.end - a) < EPS) {
          lastIv.end = b;
        } else {
          intervals.push({ start: a, end: b, parents: activeParents, parentTitles: activeParents.map(titleOf) });
        }
      }
      const activeDirectParents = [...parentDurations.entries()]
        .sort((x, y) => y[1] - x[1] || x[0] - y[0])
        .map(([anc]) => anc);
      const fallbackDirectParents = sorted([...(externalAncestorsByParent.get(pid) || [])]
        .filter((anc) => anc !== pid && externalParentIds.has(anc)));
      const directParents = activeDirectParents.length ? activeDirectParents : fallbackDirectParents;
      const renames = (getExternalRename(pid)?.evidence || [])
        .filter((ev) => (ev.source === pid || ev.target === pid) && Number.isFinite(ev.moment) && ev.moment >= start - 5 && ev.moment <= end + 5)
        .map((ev) => ({
          relationId: ev.relationId,
          fromId: ev.source,
          fromTitle: titleOf(ev.source),
          toId: ev.target,
          toTitle: titleOf(ev.target),
          moment: ev.moment,
          time: ev.sourceTime || ev.targetTime || '',
        }))
        .sort((a, b) => a.moment - b.moment || a.fromId - b.fromId);
      rawExternalById.set(pid, {
        id: pid,
        title: titleOf(pid),
        ancestorHop: externalParentHop.get(pid) ?? 0,
        spans,
        existence,
        intervals,
        directParents,
        activeDirectParents,
        renames,
      });
    }

    // 裁剪未在当前窗口内被任何种子或活跃祖先引用的高跳祖先，保持载荷精炼
    const keptExtIds = new Set(seedExternalParentIds);
    const keepQueue = sorted(keptExtIds);
    for (let i = 0; i < keepQueue.length; i += 1) {
      const pid = keepQueue[i];
      const rec = rawExternalById.get(pid);
      if (!rec) continue;
      for (const rn of rec.renames) {
        const other = rn.fromId === pid ? rn.toId : rn.fromId;
        if (rawExternalById.has(other) && !keptExtIds.has(other)) {
          keptExtIds.add(other);
          keepQueue.push(other);
        }
      }
      const nextParents = rec.activeDirectParents.length
        ? rec.activeDirectParents
        : (rec.spans.length === 0 ? rec.directParents : []);
      for (const anc of nextParents) {
        if (rawExternalById.has(anc) && !keptExtIds.has(anc)) {
          keptExtIds.add(anc);
          keepQueue.push(anc);
        }
      }
    }

    externalParents = sorted(keptExtIds).map((pid) => {
      const rec = rawExternalById.get(pid);
      const ownPts = data.timepoints[String(pid)] || [];
      const directParents = rec.directParents.filter((anc) => keptExtIds.has(anc));
      const primaryParent = directParents[0] ?? null;
      const intervals = rec.intervals.map((iv, idx) => {
        const parents = iv.parents.filter((anc) => keptExtIds.has(anc));
        const hasGapBefore = idx > 0 && iv.start > rec.intervals[idx - 1].end + 0.02;
        const startPt = ownPts.find((pt) => pt.lifecycle_effect === 'activate'
          && Number.isFinite(timepointMoment(pt)) && Math.abs(timepointMoment(pt) - iv.start) < 0.05);
        const endPt = iv.end < end - 0.02
          ? ownPts.find((pt) => pt.lifecycle_effect === 'deactivate'
            && Number.isFinite(timepointMoment(pt)) && Math.abs(timepointMoment(pt) - iv.end) < 0.05)
          : null;
        return {
          start: iv.start,
          end: iv.end,
          parents,
          parentTitles: parents.map(titleOf),
          ...(startPt || hasGapBefore ? { startAttested: true } : {}),
          ...(hasGapBefore ? { restored: true } : {}),
          ...(endPt ? { exit: { semanticKind: endPt.event_type || 'abolish' } } : {}),
        };
      });
      return {
        id: rec.id,
        title: rec.title,
        ancestorHop: rec.ancestorHop,
        spans: rec.spans,
        existence: rec.existence,
        intervals,
        ...(directParents.length ? { parentIds: directParents, parentId: primaryParent, parentTitle: titleOf(primaryParent) } : {}),
        ...(rec.renames.length ? { renames: rec.renames } : {}),
      };
    });
  }
  // 改名同一体：新名从改名时点（年代区间取计算锚点）起算。旧名在此之前一直存在的，新名在年代区间内的
  // “可能存在”段只是区间纪年的副产品，机构本身确定存在，只是改名年份未定；不另画，免得主带把确定误画成空心。
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  for (const edge of [...scope.rootIdentityEvidence, ...(scope.relatedIdentityEvidence || [])]) {
    const source = orgById.get(edge.source), target = orgById.get(edge.target);
    if (!source || !target || !Number.isFinite(edge.moment)) continue;
    // 只有改名本身引入的模糊重叠才允许折叠，不能裁去另有隶属或更早记载的截面。
    const rename = pointById.get(edge.targetTimepointId);
    if (rename?.time_type !== 'bounded' || target.intervals.some(span =>
      !span.displayOnly && span.start < edge.moment - EPS &&
      (span.start < rename.year_start - EPS || span.parents?.length))) continue;
    // 新名自身另有见存，或截面已有独立确证时，只折叠它之前的模糊段。
    const independent = (data.timepoints[edge.target] || []).filter(point => point.id !== rename.id)
      .map(point => ({ point, moment: point.time_type === 'bounded' ? point.year_start : timepointMoment(point) }))
      .filter(({ moment }) => moment != null && moment >= rename.year_start && moment < edge.moment);
    const cutoff = Math.min(edge.moment, ...independent.map(item => item.moment),
      ...target.existence.filter(part => part.state === 'certain' && part.end > rename.year_start).map(part => part.start));
    const startLabel = independent.find(item => item.moment === cutoff)?.point.time || `${Math.floor(cutoff)}年`;
    const covered = (from) => source.intervals.some((span) => span.start <= from + EPS && span.end >= cutoff - EPS);
    const clip = (parts) => parts.filter((part) => part.end > cutoff + EPS || !covered(part.start))
      .map((part) => (part.start < cutoff - EPS && covered(part.start)
        ? { ...part, start: cutoff, ...(Object.hasOwn(part, 'startLabel') ? { startLabel } : {}),
          ...(part.displaySpan ? { displaySpan: { ...part.displaySpan, start: cutoff } } : {}) }
        : part));
    target.existence = clip(target.existence);
    target.intervals = clip(target.intervals);
  }
  const staff = [...staffIntervals].map(([key, intervals]) => {
    const [org, official] = key.split(':').map(Number);
    return { id: key, org, official, title: titleOf(official), existence: existenceOf(key, staffExistenceAt), intervals: intervals.map((span) => ({ ...span, startLabel: label(span.start), endLabel: span.end === end ? '显示范围结束' : label(span.end) })) };
  });
  // Keep undated staffing rather than silently dropping officials from the selected scope.
  const existingStaffKeys = new Set(staff.map((item) => item.id));
  const staffEdgesByPair = new Map();
  for (const item of scope.staffing) {
    const key = `${item.org}:${item.official}`;
    if (!staffEdgesByPair.has(key)) staffEdgesByPair.set(key, []);
    staffEdgesByPair.get(key).push(item);
  }
  for (const edge of scope.staffing) {
    const key = `${edge.org}:${edge.official}`;
    if (existingStaffKeys.has(key)) continue;
    existingStaffKeys.add(key);
    const matchingEdges = staffEdgesByPair.get(key) || [];
    const displayOmission = noSnapshotReason(relationPoints(matchingEdges), matchingEdges);
    staff.push({ id: key, org: edge.org, official: edge.official, title: titleOf(edge.official), undated: !displayOmission, displayOmission,
      intervals: displayOmission ? [] : [{ start, end, startLabel: '年月未定', endLabel: '年月未定', displayOnly: true, quota: edge.staff_quota ?? '', type: edge.staff_type || '' }] });
  }
  const staffByKey = new Map(staff.map((item) => [item.id, item]));
  for (const record of officialRecords) {
    if (record.moment < start || record.moment >= evidenceStop) continue;
    const placement = staffByKey.get(`${record.org}:${record.official}`);
    if (!placement || !placement.intervals.some(span => !span.displayOnly && record.moment >= span.start - EPS && record.moment <= span.end + EPS)) continue;
    const point = record.point;
    (placement.events ||= []).push({ id: point.id, moment: record.moment, time: point.raw_time || point.time,
      event: point.event, type: point.event_type, effect: point.lifecycle_effect });
  }
  const links = [];
  const seenLinkKey = new Set();
  for (const edge of (scope.evolution || data.evolutionEdges || [])) {
    if (!orgSet.has(edge.source) || !orgSet.has(edge.target)) continue;
    for (const state of edge.states || []) {
      const linkKey = `${state.id}:${edge.source}->${edge.target}`;
      if (seenLinkKey.has(linkKey)) continue;
      seenLinkKey.add(linkKey);
      const source = pointById.get(state.subject_timepoint_id) || state.time || null;
      const target = pointById.get(state.object_timepoint_id) || state.time || null;
      const sourceMoment = temporalMoment(source); const targetMoment = temporalMoment(target);
      // Endpoints may describe different events; evidence enrichment resolves the relationship date.
      const moment = null;
      links.push({ id: state.id, source: edge.source, target: edge.target, sourceTitle: titleOf(edge.source), targetTitle: titleOf(edge.target),
        moment, time: source?.raw_time || source?.time || target?.raw_time || target?.time || '年月未定', kind: 'unclassified', event: target?.event || source?.event || state.summary || '',
        displayMoment: moment, sourceMoment, targetMoment, dated: moment != null,
        ...(edge.viaCollective ? { viaCollective: true } : {}) });
    }
  }
  return { meta: { generated: new Date().toISOString(), range: [start, end], evidenceRange: [Math.max(start, evidenceBegin), evidenceStop],
    case: { rootIds: [scope.root.id], rootIdentityIds: [...scope.rootIdentityIds], rootTitle: scope.root.title, category: scope.root.category || '', start, end, maxDepth: options.maxDepth ?? null },
    generator: 'build_institution_evolution.mjs', sourceCoreSha256: digest(raw),
    scope: { rootIdentityEvidence: scope.rootIdentityEvidence, relatedIdentityEvidence: scope.relatedIdentityEvidence || [], hierarchyDepth: options.maxDepth ?? null, depthMode: options.maxDepth == null ? 'all' : 'bounded', excludedByDepth: scope.excludedByDepth, relatedEndpointHops: 1, relatedEndpointsExpandChildren: false, evaluatedMoments: allMoments.length },
    rangeEndIsDisplayCutoff: true,
    note: '由当前数据与共享截面引擎重新生成。区间是截面显示段；年月未定关系仅作虚线范围，不是确切存续。关系两端纪年分别保留。' },
    roots: [...scope.rootIdentityIds], orgs, staff, links,
    ...(externalParents.length ? { externalParents } : {}),
    officials: Object.fromEntries(sorted(scope.officials).map((id) => [id, titleOf(id)])) };
}

/**
 * 将 SQLite 数据库读取的时间点、关系与逐字引文证据合并注入沿革骨架，完成语义分类与摘要补全。
 * @param {object} skeleton `buildInstitutionSkeleton` 输出的沿革骨架
 * @param {object} core 核心数据集
 * @param {object} evidence 数据库证据载荷
 * @returns {object} 可供前端直接渲染的完整机构沿革数据包
 */
export function enrichInstitutionData(skeleton, core, evidence) {
  const out = correctDirectData(skeleton, core, evidence);
  const points = new Map(evidence.timepoints.map((point) => [point.id, point]));
  const entityById = new Map(core.entities.map((item) => [item.id, item]));
  const evidencePointsByEntity = new Map();
  for (const point of evidence.timepoints) {
    if (!evidencePointsByEntity.has(point.entity_id)) evidencePointsByEntity.set(point.entity_id, []);
    evidencePointsByEntity.get(point.entity_id).push(point);
  }
  const staffingIdsByOfficial = new Map();
  for (const item of out.staff) {
    if (!staffingIdsByOfficial.has(item.official)) staffingIdsByOfficial.set(item.official, []);
    staffingIdsByOfficial.get(item.official).push(item.id);
  }
  // Keep complete office histories independently of staffing placement. A generic
  // office title may be shared by several institutions: these are evidence records,
  // not automatically changes of each institution's establishment.
  const officialIds = sorted(new Set(out.staff.map((item) => item.official)));
  out.officialDetails = Object.fromEntries(officialIds.map((id) => {
    const entity = entityById.get(id) || { id, title: out.officials[id], type: '官职' };
    const normalized = new Map((core.timepoints[String(id)] || []).map((point) => [point.id, point]));
    const timepoints = (evidencePointsByEntity.get(id) || []).map((point) => ({
      ...point, ...normalized.get(point.id), moment: temporalMoment({ ...point, ...normalized.get(point.id) }),
      citations: evidence.citations[`T${point.id}`] || [],
    })).sort((a, b) => (temporalMoment(a) ?? Infinity) - (temporalMoment(b) ?? Infinity) || a.id - b.id);
    return [id, { ...entity, timepoints, staffingIds: staffingIdsByOfficial.get(id) || [],
      scopeNote: '官职实体完整记载；是否适用于本机构须结合对应编制关系证据核对' }];
  }));
  const orgIdSet = new Set(out.orgs.map((item) => item.id));
  for (const org of out.orgs) {
    for (const span of org.intervals.filter((item) => item.displayOnly)) {
      const records = org.affiliationRecords || [];
      span.displayParents = sorted([...(span.displayParents || []), ...records.map((record) => record.parent)].filter((id) => orgIdSet.has(id)));
      span.affiliationRecords = records;
      span.evidenceRelationIds = records.map((record) => record.relationId);
    }
    org.outsideRangeEvents = (org.outsideRangeEvents || []).map((event) => ({ ...event, quotes: evidence.citations[`T${event.id}`] || [] }));
  }
  const staffRecordsByPair = new Map();
  for (const relation of Object.values(out.relationEvidence)) {
    if (relation.relationType !== '编制隶属') continue;
    const key = `${relation.source}:${relation.target}`;
    if (!staffRecordsByPair.has(key)) staffRecordsByPair.set(key, []);
    staffRecordsByPair.get(key).push({ relationId: relation.id, quota: relation.staffQuota, type: relation.staffType, sourceTime: relation.sourceTime, targetTime: relation.targetTime, timeBasis: relation.timeBasis, evidenceKey: relation.evidenceKey });
  }
  for (const staff of out.staff) {
    staff.records = [...(staffRecordsByPair.get(`${staff.org}:${staff.official}`) || [])];
    // 沿用不是一条新编制证据。保留原始关系两端，改称链另由 renameRelationIds 追溯。
    for (const span of staff.intervals) {
      if (span.carriedFrom == null) continue;
      const sourceRecords = staffRecordsByPair.get(`${staff.org}:${span.carriedFrom}`) || [];
      const record = sourceRecords.find(item => item.relationId === span.carriedRelationId);
      span.evidenceRelationIds = record ? [record.relationId] : [];
      if (!record || staff.evidenceRelationIds.includes(record.relationId)) continue;
      staff.records.push({ ...record, carriedFrom: span.carriedFrom });
      staff.evidenceRelationIds.push(record.relationId);
      staff.evidenceKeys.push(record.evidenceKey);
    }
    for (const span of staff.intervals) if (staff.undated || span.displayOnly) {
      span.displayOnly = true;
      span.displaySpan = { start: span.start, end: span.end, basis: 'undated_evidence', isHistoricalInterval: false };
      span.timeBasis = { status: 'display_only', isHistoricalInterval: false };
      const quotas = new Set(staff.records.map((record) => String(record.quota ?? '')));
      if (quotas.size > 1) { span.quota = ''; span.note = '多条未定年员额记载，详见各条编制关系证据'; }
    }
  }
  return out;
}

/**
 * 并发向本地服务拉取沿革图内各机构的辞典词条详情映射。
 * @param {{ orgs: Array<{ id: number, title: string }> }} data 沿革数据对象
 * @param {string} origin 本地 HTTP 服务源地址
 * @returns {Promise<{ entries: Record<string, object>, failed: Array<object> }>} 词条映射与失败记录
 */
export async function fetchInstitutionEntries(data, origin) {
  const entries = {};
  const failed = [];
  const pending = [...data.orgs];
  await Promise.all(Array.from({ length: Math.min(6, pending.length) }, async () => {
    while (pending.length) {
      const org = pending.shift();
      try {
        const response = await fetch(`${origin}/api/details/entity/${org.id}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const details = await response.json();
        const list = Object.entries(details.dictionary || {}).map(([title, entry]) => ({
          title, page: entry.page || '', text: entry.text || entry.summary || '',
          fields: Object.fromEntries((entry.orderedSections || []).map((section) => [section.label, section.text])),
          own: title === org.title,
        }));
        entries[org.title] = [...(entries[org.title] || []), ...list];
      } catch (error) { failed.push({ id: org.id, title: org.title, reason: error.message }); }
    }
  }));
  if (failed.length) throw new Error(`词条原文读取失败，未写出不完整的原文文件：${JSON.stringify(failed)}`);
  return entries;
}

/**
 * 命令行执行入口：按 `--root-id`、`--core`、`--entries-db` 生成单机构沿革 JSON 与可选词条缓存文件。
 */
async function main() {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const name = process.argv[i]; const value = process.argv[i + 1];
    if (!name.startsWith('--') || value == null) throw new Error('参数格式为 --root-id 608 --core URL --entries-db PATH --output PATH');
    options[name.slice(2)] = value;
  }
  if (!options['root-id'] || !options['entries-db'] || !options.output) throw new Error('必须提供 --root-id、--entries-db、--output');
  const defaultOrigin = process.env.SONG_ORIGIN || `http://127.0.0.1:${process.env.SONG_PORT || '8150'}`;
  const source = options.core || `${defaultOrigin}/data/song-bureaucracy-core.json`;
  const raw = /^https?:/.test(source) ? await (await fetch(source)).json() : JSON.parse(fs.readFileSync(source, 'utf8'));
  const skeleton = buildInstitutionSkeleton(raw, Number(options['root-id']), { maxDepth: options.depth == null ? null : Number(options.depth), start: options.start, end: options.end });
  const collectiveRelationIds = sorted(skeleton.orgs.flatMap((org) => org.collectiveProvenance.flatMap((item) => item.relationIds)));
  // Include both original relationships behind a derived collective membership.
  const evidenceRequest = { ...skeleton, links: [...skeleton.links, ...collectiveRelationIds.map((id) => ({ id }))] };
  const evidenceVisibility = { ...raw, evolutionEdges: [...raw.evolutionEdges, ...(raw.collectiveInstanceEdges || [])] };
  const evidence = readDatabaseEvidence(options['entries-db'], evidenceRequest, evidenceVisibility);
  const data = enrichInstitutionData(skeleton, raw, evidence);
  const origin = options['details-origin'] || (/^https?:/.test(source) ? new URL(source).origin : null);
  const entries = origin ? await fetchInstitutionEntries(data, origin) : null;
  fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
  fs.writeFileSync(options.output, JSON.stringify(data));
  if (entries) fs.writeFileSync(options['entries-output'] || options.output.replace(/\.json$/, '.entries.json'), JSON.stringify(entries));
  console.log(JSON.stringify({ root: data.meta.case, ...data.meta.semantics.diagnostics.counts, entries: entries ? Object.keys(entries).length : null, evaluatedMoments: data.meta.scope.evaluatedMoments, output: path.resolve(options.output) }, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error); process.exitCode = 1; });
