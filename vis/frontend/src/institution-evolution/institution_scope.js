import { resolveRelationMoment } from './relation_adapter.js';

/** Project subordinate membership and the root's supported successor history.
 * A visible successor remains an evolution endpoint, not a subordinate institution.
 * Legacy datasets without scopeRole retain their existing membership contract.
 */
const EPS = 1e-7;
// Snapshot segmentation may come from changes in a parallel, out-of-scope parent.
// Preserve those segments as evidence, but do not break one continuous strip in this scope.
// 上级只是改名（同一改名链上的前后名称，见 renameIdentity）时仍算同一上级：下级前后相接的各段合成一段；改隶到别的机构仍断开。
/**
 * 将同一作用域内相邻且父级归属等价的机构分段合并为连续展示区间。
 * @param {object} org 机构沿革对象
 * @param {Set<any>} visibleIds 图内可见机构 ID 集合
 * @param {(id: any) => string} [identityOf] 同源改名身份归一函数
 * @returns {object} 合并区间后的机构副本
 */
export function coalesceScopeIntervals(org, visibleIds, identityOf = id => String(id)) {
  if (!org.scopeRole || !Array.isArray(org.intervals)) return org;
  const segments = org.affiliationSegments || org.intervals || [];
  const intervals = [];
  const keyOf = span => [...new Set((span.parents || []).filter(id => visibleIds.has(String(id))).map(identityOf))].sort().join(":");
  for (const span of segments) {
    const previous = intervals.at(-1);
    const boundaryEvent = (org.events || []).some(event => Math.abs(event.moment - span.start) < EPS
      && (['activate', 'deactivate'].includes(event.effect) || ['rename','restore','establish','abolish'].includes(event.type)));
    if (previous && Math.abs(previous.end - span.start) < EPS && !previous.exit && !boundaryEvent
      && !previous.displayOnly && !span.displayOnly && keyOf(previous) === keyOf(span)) {
      previous.end = span.end;
      for (const name of ['endLabel','endAttested','endTemporalStatus','endEvidenceIds','exit']) previous[name] = span[name];
      if (previous.displaySpan) previous.displaySpan = { ...previous.displaySpan, end: span.end, endLabel: span.endLabel };
      previous.affiliationRecords = [...(previous.affiliationRecords || []), ...(span.affiliationRecords || [])];
      previous.sourceSegments.push(span);
      previous.evidenceRelationIds = [...new Set([...(previous.evidenceRelationIds || []), ...(span.evidenceRelationIds || [])])];
    } else {
      const parents = (span.parents || []).filter(id => visibleIds.has(String(id)));
      const parentTitles = parents.map(id => (span.parentTitles || [])[(span.parents || []).indexOf(id)]).filter(Boolean);
      intervals.push({ ...span, parents, parentTitles, sourceSegments: [span] });
    }
  }
  return { ...org, affiliationSegments: segments, intervals };
}

const SUCCESSION_KINDS = new Set(['merge', 'incorporate', 'rename', 'reorganize', 'split']);
const JOIN_EPS = 1e-6;
/**
 * 判断存续区间是否为非仅示意且起止有限、跨度为正的真实时间区间。
 * @param {object} span 区间对象
 * @returns {boolean} 是否为有效实存区间
 */
const actual = span => !span.displayOnly && Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start;

// Membership follows supported, contiguous evolution edges, not names or special cases.
// An external endpoint remains external to the hierarchy even when its history is visible.
/**
 * 识别属于当前根机构主带历史序列（含同源改名链）的全部机构 ID 集合。
 * @param {object} data 沿革数据对象
 * @param {Array<object>} allOrgs 全量相关机构数组
 * @param {Array<object>} links 演变关系数组
 * @returns {Set<string>} 根机构历史序列 ID 集合
 */
function rootHistoryMembership(data, allOrgs, links) {
  const byId = new Map(allOrgs.map(org => [String(org.id), org]));
  const declared = [...(data.roots || []), ...(data.meta?.case?.rootIds || []),
    ...(data.meta?.case?.rootIdentityIds || []),
    ...allOrgs.filter(org => org.scopeRole === 'root').map(org => org.id)];
  const reached = new Map(declared.filter(id => byId.has(String(id))).map(id => [String(id), -Infinity]));
  const edges = links.flatMap(link => {
    if (!SUCCESSION_KINDS.has(link.semanticKind ?? link.classification?.kind ?? link.kind)) return [];
    const source = byId.get(String(link.source)), target = byId.get(String(link.target));
    if (!source || !target || target.displayOmission) return [];
    const evidence = data.relationEvidence?.[link.evidenceKey ?? `R${link.id}`];
    const resolved = resolveRelationMoment(link, evidence, allOrgs);
    if (resolved.status !== 'resolved') return [];
    const at = resolved.moment;
    const ends = (source.intervals || []).some(span => actual(span) && Math.abs(span.end - at) <= JOIN_EPS);
    const starts = (target.intervals || []).some(span => actual(span) && Math.abs(span.start - at) <= JOIN_EPS);
    // A snapshot seam while the same source continues is not a successor boundary.
    const continues = (source.intervals || []).some(span => actual(span) && span.start <= at + JOIN_EPS && span.end > at + JOIN_EPS);
    return ends && starts && !continues ? [{ source: String(source.id), target: String(target.id), at }] : [];
  });
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) {
      const arrival = reached.get(edge.source);
      if (arrival == null || edge.at + JOIN_EPS < arrival) continue;
      if (!reached.has(edge.target) || reached.get(edge.target) > edge.at) {
        reached.set(edge.target, edge.at); changed = true;
      }
    }
  }
  return new Set(reached.keys());
}

// 改名链：数据声明的根机构改名链（rootIdentityIds），加上已定为改名、且前者止处即后者起处的演变关系。
// 返回 id → 链上代表 id；不在任何链上的就是自身
/**
 * 通过并查集将纯改名延续（`rename`）连接的机构归并为同一身份代表元。
 * @param {object} data 沿革数据对象
 * @param {Array<object>} allOrgs 全量机构列表
 * @param {Array<object>} links 连接边列表
 * @returns {(id: any) => string} 实体 ID 到同源代表键的查询函数
 */
export function renameIdentity(data, allOrgs, links) {
  const byId = new Map(allOrgs.map(org => [String(org.id), org]));
  const parent = new Map();
  const find = id => { let at = id; while (parent.has(at) && parent.get(at) !== at) at = parent.get(at); return at; };
  const join = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent.set(y, x); };
  const declared = (data.meta?.case?.rootIdentityIds || []).map(String).filter(id => byId.has(id));
  declared.slice(1).forEach(id => join(declared[0], id));
  for (const link of links) {
    if ((link.semanticKind ?? link.classification?.kind ?? link.kind) !== 'rename') continue;
    const source = byId.get(String(link.source)), target = byId.get(String(link.target));
    if (!source || !target) continue;
    const resolved = resolveRelationMoment(link, data.relationEvidence?.[link.evidenceKey ?? `R${link.id}`], allOrgs);
    if (resolved.status !== 'resolved') continue;
    const at = resolved.moment;
    const ends = (source.intervals || []).some(span => actual(span) && Math.abs(span.end - at) <= JOIN_EPS);
    const starts = (target.intervals || []).some(span => actual(span) && Math.abs(span.start - at) <= JOIN_EPS);
    if (ends && starts) join(String(source.id), String(target.id));
  }
  return id => find(String(id));
}

/**
 * 将全量相关机构投影划分为图内可见主机构、根历史主带成员与图外关联机构集合。
 * @param {object} data 原始沿革数据对象
 * @returns {object} 投影裁剪后的作用域沿革数据
 */
export function projectInstitutionScope(data) {
  const allOrgs = data.allOrgs || data.orgs || [];
  const allLinks = data.allLinks || data.links || [];
  const rootHistoryIds = rootHistoryMembership(data, allOrgs, allLinks);
  const externalOrgs = allOrgs.filter(org => org.scopeRole === 'related' && !rootHistoryIds.has(String(org.id)));
  const scopedOrgs = allOrgs.filter(org => (org.scopeRole !== 'related' || rootHistoryIds.has(String(org.id))) && !org.displayOmission);
  const omittedOrgs = allOrgs.filter(org => org.displayOmission);
  const ids = new Set(scopedOrgs.map(org => String(org.id)));
  // Adding an evolution endpoint does not promote it to a hierarchical parent.
  const hierarchyIds = new Set(scopedOrgs.filter(org => org.scopeRole !== 'related').map(org => String(org.id)));
  const identityOf = renameIdentity(data, allOrgs, allLinks);
  const orgs = scopedOrgs.map(org => coalesceScopeIntervals(org, hierarchyIds, identityOf));
  const allStaff = data.allStaff || data.staff || [];
  return { ...data, allOrgs, allLinks, externalOrgs, omittedOrgs, orgs, allStaff,
    rootHistoryIds: allOrgs.filter(org => rootHistoryIds.has(String(org.id))).map(org => org.id),
    staff: allStaff.filter(item => ids.has(String(item.org)) && !item.displayOmission),
    scopeDisplayDiagnostics: externalOrgs.map(org => ({ id: org.id, title: org.title,
      reason: '演变端点尚无可衔接的有效存续段，保留为关系证据', status: 'external_relation_endpoint' })) };
}
