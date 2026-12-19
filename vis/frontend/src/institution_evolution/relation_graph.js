import { resolveEvolutionRule } from "./evolution_rules.js";

/**
 * 机构沿革关系图谱清洗、作用域投影与显示父级消歧算法模块
 * 收拢：relation_adapter + institution_scope + relation_inference + reassignment_split
 *      + display_parent + lifespan_evidence + external_endpoints + relation_candidates
 */

const EPS = 1e-7;
const SPLIT_EPS = 1e-6;
const JOIN_EPS = 1e-6;

// ---------------------------------------------------------------------------
// 1. 演变关系时间决议与证据适配（原 relation_adapter）
// ---------------------------------------------------------------------------

const finite = value => typeof value === 'number' && Number.isFinite(value);
const near = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= EPS;
const supportedKinds = new Set(['rename', 'merge', 'split', 'incorporate', 'reorganize', 'duty_transfer', 'duty_shared', 'office_duty_transfer', 'office_duty_shared', 'affiliation_change']);
const uncertain = new Set(['bounded', 'range', 'undated', 'unresolved', 'anchored', 'unknown']);

// Used for timeline eligibility and identity traversal. A numbered office/duty action
// must never inherit a legacy institution-rename label just because its endpoints coincide.
function relationFamily(link) {
  const rule = resolveEvolutionRule(link);
  if (!rule) return link.semanticKind ?? link.classification?.kind ?? link.kind;
  switch (rule.kind) {
    case "rename": case "reorganize": case "duty_transfer": case "duty_shared": case "office_duty_transfer": case "office_duty_shared": return rule.kind;
    case "merge": case "merge_partial": return "incorporate";
    case "merge_synth": return "merge";
    case "split": case "split_sub": case "split_whole": return "split";
    case "attach": case "detach": case "reparent": case "dual_parent": case "concurrent_control": return "affiliation_change";
    default: return rule.kind;
  }
}

function pointMoment(point, fallback) {
  if (finite(point?.moment)) return point.moment;
  if (finite(fallback)) return fallback;
  if (!finite(point?.year_start)) return null;
  // Do not invent a second calendar-normalization formula. Dated subyear points need the exported moment.
  if (point.month || point.day || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  return point.year_start;
}

function endpoint(link, evidence, side) {
  const point = evidence?.[`${side}Point`];
  const time = evidence?.[`${side}Time`];
  return {
    side, point, calendar: typeof time === 'object' ? { ...time, ...point } : point,
    moment: pointMoment(point, link[`${side}Moment`]),
    type: point?.event_type ?? point?.type,
    status: point?.time_type ?? (typeof time === 'object' ? time?.time_type : null) ?? link.temporalStatus,
    time: point?.raw_time ?? point?.time ?? link[`${side}Time`],
  };
}

function calendarParts(end) {
  const point = end.calendar;
  if (!finite(point?.year_start) || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  const month = Number(point.month) || null;
  const day = month ? Number(point.day) || null : null;
  return { year: point.year_start, month, day, leap: month ? Boolean(point.is_leap_month) : null,
    precision: day ? 3 : month ? 2 : 1 };
}

function compatibleDates(a, b) {
  if (near(a.moment, b.moment)) return true;
  const x = calendarParts(a), y = calendarParts(b);
  if (!x || !y || x.year !== y.year) return false;
  if (x.month && y.month && (x.month !== y.month || x.leap !== y.leap)) return false;
  if (x.day && y.day && x.day !== y.day) return false;
  return x.precision !== y.precision;
}

function mostPrecise(ends) {
  return [...ends].sort((a, b) => (calendarParts(b)?.precision || 0) - (calendarParts(a)?.precision || 0))[0];
}

export function resolveRelationMoment(link, evidence, orgs = []) {
  const kind = relationFamily(link);
  if (!supportedKinds.has(kind)) return { status: 'unsupported_kind', reason: '关系尚无已支持的具体变化类型' };
  if (link.classification && !['evidence_supported', 'structured', 'model_suggestion'].includes(link.classification.status)) {
    return { status: 'unsupported_evidence', reason: '关系变化类型尚未得到证据支持' };
  }
  const ends = ['source', 'target'].map(side => endpoint(link, evidence, side));
  const exact = ends.filter(end => finite(end.moment) && end.status === 'exact');
  const boundIds = new Set((link.classification?.evidenceIds || []).filter(id => /^T\d+$/.test(String(id))).map(String));
  const bound = ends.filter(end => boundIds.has(`T${end.point?.id}`));
  if (boundIds.size && !bound.length) return { status: 'unresolved_date', reason: '关系分类引用的端点不在当前证据中，不能改用其他日期' };
  const candidates = bound.length ? exact.filter(end => bound.includes(end)) : exact;
  const matching = candidates.filter(end => end.type === kind);
  const dated = bound.length ? candidates : matching;
  if (dated.length > 1 && !compatibleDates(dated[0], dated[1])) {
    return { status: 'conflicting_dates', reason: '同一关系的证据端点记载了不兼容的变化日期' };
  }
  let selected = mostPrecise(dated);
  if (!selected && !bound.length && exact.length === 2 && compatibleDates(exact[0], exact[1])) selected = mostPrecise(exact);
  if (!selected && !evidence && !link.classification && finite(link.moment)) {
    for (const side of ['source', 'target']) {
      const org = orgs.find(org => String(org.id) === String(link[side]));
      const lifecycle = link.inferredKind ? event => event.effect === (side === 'target' ? 'activate' : 'deactivate') : null;
      const event = org?.events?.find(event => near(event.moment, link.moment)
        && ((event.type ?? event.event_type) === kind || (lifecycle && lifecycle(event)))
        && (event.quotes?.length || event.citations?.length)
        && !uncertain.has(event.time_type ?? event.temporalStatus));
      if (event) { selected = { side, point: event, moment: event.moment, time: event.time }; break; }
    }
  }
  if (!selected) return { status: 'unresolved_date', reason: '没有可明确定位该变化的端点日期，保留证据但不绘线' };
  return { status: 'resolved', moment: selected.moment, time: selected.time ?? link.time,
    basis: selected.side, pointId: selected.point?.id ?? null,
    reason: bound.length ? '采用关系分类证据明确绑定的当次端点日期' : matching.length ? '采用明确记载该变化的端点日期' : '采用一致端点日期或有引用的对应事件日期' };
}

const SAME_EVENT = 0.05;

function hasInterval(org, moment) {
  return org?.intervals?.some(interval => interval.displayOnly !== true
    && finite(interval.start) && finite(interval.end)
    && interval.start - SAME_EVENT <= moment && moment <= interval.end + SAME_EVENT);
}

export function adaptRelationData(data) {
  const orgs = data.orgs ?? [];
  const byId = new Map(orgs.map(org => [String(org.id), org]));
  const renderLinks = [];
  const relationDisplayDiagnostics = [];
  for (const link of data.links ?? []) {
    const key = link.evidenceKey ?? `R${link.id}`;
    const evidence = data.relationEvidence?.[key];
    const resolution = resolveRelationMoment(link, evidence, orgs);
    const diagnostic = { id: link.id, evidenceKey: key, originalMoment: link.moment, ...resolution };
    if (resolution.status !== 'resolved') { relationDisplayDiagnostics.push(diagnostic); continue; }
    const missing = ['source', 'target'].filter(side => !byId.has(String(link[side])));
    const outside = ['source', 'target'].filter(side => !hasInterval(byId.get(String(link[side])), resolution.moment));
    if (outside.length) {
      relationDisplayDiagnostics.push({ ...diagnostic, status: missing.length ? 'missing_endpoint' : 'outside_display_intervals',
        endpoints: outside, reason: missing.length ? '端点对象不在本图中' : '事件日期不在端点的实际显示区间内，不能移动关系或延长存续期' });
      continue;
    }
    renderLinks.push({ ...link, moment: resolution.moment, time: resolution.time, displayMoment: resolution.moment,
      displayResolution: resolution });
    relationDisplayDiagnostics.push({ ...diagnostic, status: 'renderable' });
  }
  return { ...data, renderLinks, relationDisplayDiagnostics };
}

// ---------------------------------------------------------------------------
// 2. 机构作用域裁剪、改名同源归并与分段合并（原 institution_scope）
// ---------------------------------------------------------------------------

export function coalesceScopeIntervals(org, visibleIds, identityOf = id => String(id)) {
  if (!org.scopeRole || !Array.isArray(org.intervals)) return org;
  const segments = org.affiliationSegments || org.intervals || [];
  const intervals = [];
  const keyOf = span => [...new Set((span.parents || []).filter(id => visibleIds.has(String(id))).map(identityOf))].sort().join(":");
  for (const span of segments) {
    const previous = intervals.at(-1);
    const boundaryEvent = (org.events || []).some(event => Math.abs(event.moment - span.start) < EPS
      && (['activate', 'deactivate'].includes(event.effect) || ['rename', 'restore', 'establish', 'abolish'].includes(event.type)));
    if (previous && Math.abs(previous.end - span.start) < EPS && !previous.exit && !boundaryEvent
      && !previous.displayOnly && !span.displayOnly && keyOf(previous) === keyOf(span)) {
      previous.end = span.end;
      for (const name of ['endLabel', 'endAttested', 'endTemporalStatus', 'endEvidenceIds', 'exit']) previous[name] = span[name];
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
const actual = span => !span.displayOnly && Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start;

function rootHistoryMembership(data, allOrgs, links) {
  const byId = new Map(allOrgs.map(org => [String(org.id), org]));
  const declared = [...(data.roots || []), ...(data.meta?.case?.rootIds || []),
    ...(data.meta?.case?.rootIdentityIds || []),
    ...allOrgs.filter(org => org.scopeRole === 'root').map(org => org.id)];
  const reached = new Map(declared.filter(id => byId.has(String(id))).map(id => [String(id), -Infinity]));
  const edges = links.flatMap(link => {
    if (!SUCCESSION_KINDS.has(relationFamily(link))) return [];
    const source = byId.get(String(link.source)), target = byId.get(String(link.target));
    if (!source || !target || target.displayOmission) return [];
    const evidence = data.relationEvidence?.[link.evidenceKey ?? `R${link.id}`];
    const resolved = resolveRelationMoment(link, evidence, allOrgs);
    if (resolved.status !== 'resolved') return [];
    const at = resolved.moment;
    const ends = (source.intervals || []).some(span => actual(span) && Math.abs(span.end - at) <= JOIN_EPS);
    const starts = (target.intervals || []).some(span => actual(span) && Math.abs(span.start - at) <= JOIN_EPS);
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

export function renameIdentity(data, allOrgs, links) {
  const byId = new Map(allOrgs.map(org => [String(org.id), org]));
  const parent = new Map();
  const find = id => { let at = id; while (parent.has(at) && parent.get(at) !== at) at = parent.get(at); return at; };
  const join = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent.set(y, x); };
  const declared = (data.meta?.case?.rootIdentityIds || []).map(String).filter(id => byId.has(id));
  declared.slice(1).forEach(id => join(declared[0], id));
  for (const link of links) {
    if (relationFamily(link) !== 'rename') continue;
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

export function projectInstitutionScope(data) {
  const allOrgs = data.allOrgs || data.orgs || [];
  const allLinks = data.allLinks || data.links || [];
  const rootHistoryIds = rootHistoryMembership(data, allOrgs, allLinks);
  const externalOrgs = allOrgs.filter(org => org.scopeRole === 'related' && !rootHistoryIds.has(String(org.id)));
  const scopedOrgs = allOrgs.filter(org => (org.scopeRole !== 'related' || rootHistoryIds.has(String(org.id))) && !org.displayOmission);
  const omittedOrgs = allOrgs.filter(org => org.displayOmission);
  const ids = new Set(scopedOrgs.map(org => String(org.id)));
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

// ---------------------------------------------------------------------------
// 3. 统称连接展开与基于端点存废效果的辅助语义推断（原 relation_inference）
// ---------------------------------------------------------------------------

const AT = 0.05;
const KNOWN_KINDS = new Set(['rename', 'merge', 'split', 'incorporate', 'reorganize', 'duty_transfer', 'affiliation_change']);
const INFERRED_TIME = /据\s*CBDB|推定|推测|未载[^，。；]*据/;

export function expandCollectiveLinks(data, aliases = {}) {
  const byTitle = new Map((data.orgs || []).map((org) => [org.title, org]));
  const present = new Set((data.orgs || []).map((org) => String(org.id)));
  const instancesOf = (id, title) => present.has(String(id)) ? null
    : (aliases[title] || []).map((name) => byTitle.get(name)).filter(Boolean);
  const links = [];
  for (const link of data.links || []) {
    const sources = instancesOf(link.source, link.sourceTitle);
    const targets = instancesOf(link.target, link.targetTitle);
    if (!sources?.length && !targets?.length) { links.push(link); continue; }
    for (const source of sources?.length ? sources : [{ id: link.source, title: link.sourceTitle }]) {
      for (const target of targets?.length ? targets : [{ id: link.target, title: link.targetTitle }]) {
        links.push({ ...link, source: source.id, sourceTitle: source.title, target: target.id, targetTitle: target.title,
          evidenceKey: link.evidenceKey ?? `R${link.id}`, collectiveExpanded: true });
      }
    }
  }
  return { ...data, links };
}

export function inferLifecycleKinds(data) {
  const byId = new Map((data.orgs || []).map((org) => [String(org.id), org]));
  const effectAt = (id, moment, effect) => (byId.get(String(id))?.events || [])
    .some((event) => Number.isFinite(event.moment) && Math.abs(event.moment - moment) < AT && event.effect === effect);
  const untyped = (link) => !resolveEvolutionRule(link) && !KNOWN_KINDS.has(relationFamily(link))
    && Number.isFinite(link.moment) && effectAt(link.source, link.moment, 'deactivate') && effectAt(link.target, link.moment, 'activate');
  const candidates = (data.links || []).filter(untyped);
  const sameMoment = (a, b) => Math.abs(a.moment - b.moment) < AT;
  const links = (data.links || []).map((link) => {
    const inferredTime = INFERRED_TIME.test(link.event || '');
    if (!candidates.includes(link)) return inferredTime ? { ...link, inferredTime } : link;
    const peers = (data.links || []).filter((other) => sameMoment(other, link) && (candidates.includes(other) || KNOWN_KINDS.has(other.kind)));
    const sources = new Set(peers.filter((other) => other.target === link.target).map((other) => other.source));
    const targets = new Set(peers.filter((other) => other.source === link.source).map((other) => other.target));
    const kind = sources.size > 1 && targets.size > 1 ? 'reorganize' : sources.size > 1 ? 'merge' : targets.size > 1 ? 'split' : 'reorganize';
    return { ...link, kind, inferredKind: true, ...(inferredTime ? { inferredTime } : {}) };
  });
  return { ...data, links };
}

// ---------------------------------------------------------------------------
// 4. 跨上级框中途改隶分段拆分（原 reassignment_split）
// ---------------------------------------------------------------------------

const framesOf = (span, inChart, roots) => (span.parents || []).filter(id => inChart.has(id) && !roots.has(id));

export function splitReassignedSegments(data, rootIds) {
  const roots = new Set(rootIds);
  const inChart = new Set(data.orgs.map(org => org.id));
  const titleOf = new Map(data.orgs.map(org => [org.id, org.title]));
  const orgs = [];
  for (const org of data.orgs) {
    const spans = (org.intervals || []).filter(span => !span.displayOnly);
    if (roots.has(org.id) || spans.length !== (org.intervals || []).length || spans.length < 2) { orgs.push(org); continue; }
    const pieces = [[spans[0]]];
    for (let index = 1; index < spans.length; index += 1) {
      const prev = spans[index - 1], span = spans[index];
      const left = framesOf(prev, inChart, roots).some(id => !(span.parents || []).includes(id));
      if (Math.abs(span.start - prev.end) < SPLIT_EPS && left) pieces.push([span]); else pieces.at(-1).push(span);
    }
    if (pieces.length < 2) { orgs.push(org); continue; }
    pieces.slice(0, -1).forEach((piece, index) => {
      const from = piece[0].start, to = piece.at(-1).end;
      const before = piece.at(-1), next = pieces[index + 1][0];
      const added = (next.parents || []).filter(id => inChart.has(id) && !(before.parents || []).includes(id));
      const dest = added.length ? added : (next.parents || []).filter(id => inChart.has(id));
      const last = { ...before, exit: { kind: "移出", semanticKind: "reassign", to: dest.map(id => ({ id, title: titleOf.get(id) })) } };
      orgs.push({ ...org, id: `${org.id}@${from}`, displayOf: org.id,
        intervals: [...piece.slice(0, -1), last],
        events: (org.events || []).filter(event => event.moment >= from - SPLIT_EPS && event.moment < to - SPLIT_EPS),
        undatedEvents: [] });
    });
    const rest = pieces.at(-1);
    orgs.push({ ...org, intervals: rest });
  }
  return { ...data, orgs };
}

// ---------------------------------------------------------------------------
// 5. 多父或跨期父节点主显示父级无环消歧（原 display_parent）
// ---------------------------------------------------------------------------

export function createDisplayParentResolver(orgs) {
  const byId = new Map(orgs.map(org => [org.id, org]));
  const compareId = (a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), 'en', { numeric: true });
  };
  const ids = [...byId.keys()].sort(compareId);
  const intervals = new Map(ids.map(id => [id, (byId.get(id).intervals || []).filter(span =>
    Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start)]));
  const cuts = [...new Set([...intervals.values()].flatMap(spans =>
    spans.flatMap(span => [span.start, span.end])))].sort((a, b) => a - b);
  const scores = new Map(ids.map(id => [id, new Map()]));

  for (let index = 0; index + 1 < cuts.length; index++) {
    const moment = cuts[index], duration = cuts[index + 1] - moment;
    const active = new Map(ids.map(id => [id, intervals.get(id)
      .filter(span => span.start <= moment && moment < span.end)]).filter(([, spans]) => spans.length));
    const parents = new Map([...active].map(([id, spans]) => [id, new Set(spans
      .flatMap(span => span.parents || []).filter(parent => parent !== id && active.has(parent)))]));
    const ancestorCache = new Map();
    const ancestorsOf = id => {
      if (ancestorCache.has(id)) return ancestorCache.get(id);
      const ancestors = new Set(), seen = new Set([id]), queue = [...(parents.get(id) || [])];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        const parent = queue[cursor];
        if (seen.has(parent)) continue;
        seen.add(parent); ancestors.add(parent);
        queue.push(...(parents.get(parent) || []));
      }
      ancestorCache.set(id, ancestors);
      return ancestors;
    };
    for (const [id, candidates] of parents) {
      for (const parent of candidates) {
        const superseded = [...candidates].some(other => other !== parent
          && ancestorsOf(other).has(parent) && !ancestorsOf(parent).has(other));
        const score = scores.get(id).get(parent) || { specific: 0, total: 0 };
        score.total += duration;
        if (!superseded) score.specific += duration;
        scores.get(id).set(parent, score);
      }
    }
  }
  const ranked = new Map(ids.map(id => [id, [...scores.get(id)].sort((a, b) =>
    b[1].specific - a[1].specific || b[1].total - a[1].total || compareId(a[0], b[0])).map(([parent]) => parent)]));
  const owners = new Map(ids.map(id => [id, ranked.get(id)[0] ?? null]));

  const findCycle = () => {
    const done = new Set();
    for (const start of ids) {
      const positions = new Map(), path = [];
      for (let id = start; id != null && !done.has(id); id = owners.get(id)) {
        if (positions.has(id)) return path.slice(positions.get(id));
        positions.set(id, path.length); path.push(id);
      }
      path.forEach(id => done.add(id));
    }
    return null;
  };
  for (let cycle = findCycle(); cycle; cycle = findCycle()) {
    const cycleIds = new Set(cycle);
    let repaired = false;
    for (const id of cycle.slice().sort(compareId)) {
      const alternative = ranked.get(id).find(candidate => {
        const seen = new Set();
        for (let ancestor = candidate; ancestor != null && !seen.has(ancestor); ancestor = owners.get(ancestor)) {
          if (cycleIds.has(ancestor)) return false;
          seen.add(ancestor);
        }
        return true;
      });
      if (alternative != null) { owners.set(id, alternative); repaired = true; break; }
    }
    if (!repaired) owners.set(cycle.slice().sort(compareId)[0], null);
  }
  return org => byId.get(owners.get(org?.id)) || null;
}

// ---------------------------------------------------------------------------
// 6. 存续起止证据完备度与纪年定位判定（原 lifespan_evidence）
// ---------------------------------------------------------------------------

export function lifespanEvidence(points = []) {
  const reliable = points.filter(p => !/推定|推测|据\s*CBDB/.test(p.event || ''));
  const starts = reliable.filter(p => p.lifecycle_effect === 'activate');
  const ends = reliable.filter(p => p.lifecycle_effect === 'deactivate');
  const uncertain = starts.length === 0 && ends.length === 0;
  const times = [...new Set(points.map(p => p.raw_time || p.time).filter(Boolean))];
  return { startKnown: starts.length > 0, endKnown: ends.length > 0, uncertain,
    startEvidenceIds: starts.map(p => p.id), endEvidenceIds: ends.map(p => p.id),
    label: uncertain ? `${times.length === 1 ? times[0] + '有记载；' : ''}起止未载` : !starts.length ? '始设未载' : !ends.length ? '终止未载' : '' };
}

export function lifespanTitle(org) {
  return org.lifespan?.uncertain ? `${org.title}（${org.lifespan.label}）` : org.title;
}

export function hasLocatedRecord(org) {
  const located = (moment, time, basis) => Number.isFinite(moment)
    && !['undated', 'unresolved', 'display_only'].includes(basis?.status)
    && !['undated', 'unresolved'].includes(time?.time_type);
  if ([...(org.events || []), ...(org.undatedEvents || [])]
    .some(event => located(event.moment, event.sourceTime || event, event.timeBasis))) return true;
  return (org.affiliationRecords || []).some(record =>
    located(record.targetMoment, record.targetTime, null));
}

// ---------------------------------------------------------------------------
// 7. 跨作用域外部关联端点分组与候选实体提取（原 external_endpoints + relation_candidates）
// ---------------------------------------------------------------------------

const numericId = value => value !== null && value !== undefined && value !== ''
  && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function buildExternalEndpointGroups(data) {
  const visible = new Map((data.orgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const external = new Map((data.externalOrgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const groups = new Map(), seen = new Set();
  for (const relation of data.allLinks || data.links || []) {
    const id = numericId(relation.id), source = numericId(relation.source), target = numericId(relation.target);
    if (id === null || source === null || target === null) continue;
    const sourceVisible = visible.has(source), targetVisible = visible.has(target);
    if (sourceVisible === targetVisible) continue;
    const externalId = sourceVisible ? target : source;
    if (!external.has(externalId)) continue;
    const key = `${id}:${source}:${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ownerId = sourceVisible ? source : target;
    const sourceOrg = visible.get(source) || external.get(source);
    const targetOrg = visible.get(target) || external.get(target);
    const sourceTitle = sourceOrg?.title || relation.sourceTitle || '';
    const targetTitle = targetOrg?.title || relation.targetTitle || '';
    const entry = {
      id, source, target, sourceTitle, targetTitle,
      direction: sourceVisible ? 'outgoing' : 'incoming',
      externalId, externalTitle: sourceVisible ? targetTitle : sourceTitle,
      relation,
      evidence: data.relationEvidence?.[relation.evidenceKey || `R${id}`] || relation,
    };
    if (!groups.has(ownerId)) groups.set(ownerId, []);
    groups.get(ownerId).push(entry);
  }
  return groups;
}

const uniqueIds = values => [...new Map(values.filter(id => id != null && id !== '').map(id => [String(id), id])).values()];

export function institutionRelationCandidates(data) {
  return uniqueIds([...(data?.orgs || []).map(org => org.displayOf ?? org.id),
    ...(data?.staff || []).map(post => post.official)]);
}

export function timelineRelationCandidates(model) {
  return uniqueIds([model?.focus?.id,
    ...(model?.lanes || []).flatMap(lane => (lane.rows || []).map(row => row.entityId)),
    ...(model?.records || []).flatMap(record => [record.entityId, record.counterpartId, record.source?.id,
      record.target?.id, record.inheritedFrom?.id, record.contract?.entity_id,
      record.contract?.source_entity_id, record.contract?.target_entity_id])]);
}
