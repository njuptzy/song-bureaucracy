/**
 * 机构沿革纵向泳道复用、家族时间切片与官职编制几何求解纯算法模块
 * 收拢：evolution_groups + family_row_reuse + root_family_outlets
 *      + staff_summary + staff_rows + staff_geometry
 */

// ---------------------------------------------------------------------------
// 1. 直属与下级机构深度优先有序分组（原 evolution_groups）
// ---------------------------------------------------------------------------

const groupId = (parentId, group) => `subordinate-group:${parentId}:${group}`;

export function buildDirectGroups(orgs, parentId, { isInitial, isUndated, isUncertain = () => false, parentOf = () => null, single = "直属机构" }) {
  const unique = [...new Map(orgs.map((org) => [org.id, org])).values()];
  const ids = new Set(unique.map((org) => org.id));
  const upper = (org) => { const parent = parentOf(org); return parent && ids.has(parent.id) && parent.id !== org.id ? parent : null; };
  const topOf = (org) => { const seen = new Set(); let top = org; while (upper(top) && !seen.has(top.id)) { seen.add(top.id); top = upper(top); } return top; };
  const grouped = new Map([[single, unique]]);
  const rank = (org) => isUndated(org) ? 3 : isUncertain(org) ? 2 : isInitial(org) ? 0 : 1;
  const start = (org) => Math.min(...org.intervals.map((span) => span.start));
  const byRank = (a, b) => rank(a) - rank(b) || start(a) - start(b);
  const ordered = (members) => {
    const childrenOf = new Map();
    const roots = [];
    for (const org of members) {
      const parent = upper(org);
      if (parent && members.includes(parent) && topOf(org) !== org) {
        if (!childrenOf.has(parent.id)) childrenOf.set(parent.id, []);
        childrenOf.get(parent.id).push(org);
      } else roots.push(org);
    }
    const out = [];
    const visit = (org) => { if (out.includes(org)) return; out.push(org); (childrenOf.get(org.id) || []).sort(byRank).forEach(visit); };
    roots.sort(byRank).forEach(visit);
    return out;
  };
  return [...grouped].filter(([, members]) => members.length).map(([name, members]) => ({
    key: groupId(parentId, name), virtualNodeId: groupId(parentId, name),
    label: name, existenceOnly: true,
    items: ordered(members).map((org) => [org.title, null, org]),
  })).sort((a, b) => b.items.length - a.items.length);
}

// ---------------------------------------------------------------------------
// 2. 同族横向泳道行无冲突复用判定（原 family_row_reuse）
// ---------------------------------------------------------------------------

export function canReuseFamilyRow(rows, rowIndex, incomingChain) {
  return canPlaceFamilyBlock(rows, rowIndex, [incomingChain]);
}

export function canPlaceFamilyBlock(rows, rowIndex, block) {
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex > rows.length) return false;
  if (!block.length) return true;
  const placed = rows.map(row => [...(row.chains || [])]);
  if (rowIndex === placed.length) placed.push([]);
  placed[rowIndex].push(block[0]);
  placed.splice(rowIndex + 1, 0, ...block.slice(1).map(chain => [chain]));
  const entries = placed.flatMap((chains, row) => chains.flatMap(chain => chain.map(org => ({ org, row }))));
  const incomingSpans = block.flatMap(chain => chain.flatMap(org => org.intervals || []));
  const cuts = [...new Set(entries.flatMap(({ org }) => (org.intervals || [])
    .filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start)
    .flatMap(span => [span.start, span.end])))].sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const moment = cuts[i];
    if (!incomingSpans.some(span => span.start <= moment && moment < span.end)) continue;
    const active = entries.filter(({ org }) => (org.intervals || [])
      .some(span => span.start <= moment && moment < span.end));
    const visible = new Set(active.map(({ org }) => org.id));
    const children = new Map();
    for (const { org } of active) for (const span of org.intervals || []) {
      if (!(span.start <= moment && moment < span.end)) continue;
      for (const parent of span.parents || []) {
        if (!visible.has(parent) || parent === org.id) continue;
        if (!children.has(parent)) children.set(parent, new Set());
        children.get(parent).add(org.id);
      }
    }
    for (const parent of active) {
      if (!children.has(parent.org.id)) continue;
      const family = new Set([parent.org.id]);
      const queue = [parent.org.id];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        for (const child of children.get(queue[cursor]) || []) {
          if (family.has(child)) continue;
          family.add(child); queue.push(child);
        }
      }
      const bottom = Math.max(parent.row, ...active.filter(entry => family.has(entry.org.id)).map(entry => entry.row));
      if (active.some(entry => entry.row > parent.row && entry.row <= bottom && !family.has(entry.org.id))) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// 3. 家族外框时间切片与同时期后代闭包计算（原 root_family_outlets）
// ---------------------------------------------------------------------------

export function familyDescendantsAt(items, rootId, moment) {
  const ids = new Set([rootId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const item of items) {
      if (!ids.has(item.org.id) && item.org.intervals.some(span => span.start <= moment
        && moment < span.end && span.parents.some(id => ids.has(id)))) {
        ids.add(item.org.id); changed = true;
      }
    }
  }
  return ids;
}

export function familyTemporalSections(items, rootId, interval) {
  if (!(interval.end > interval.start)) return [];
  const cuts = [...new Set([interval.start, interval.end, ...items.flatMap(item =>
    item.org.intervals.flatMap(span => [span.start, span.end]))])]
    .filter(moment => moment >= interval.start && moment <= interval.end)
    .sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, index) => ({
    start, end: cuts[index + 1], descendants: familyDescendantsAt(items, rootId, start),
  }));
}

export function familyDescendants(items, rootId, interval) {
  const ids = new Set([rootId]);
  for (const section of familyTemporalSections(items, rootId, interval)) {
    for (const id of section.descendants) ids.add(id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// 4. 机构内部官职编制行聚合、确定性合并与横向裁剪几何（原 staff_summary + staff_rows + staff_geometry）
// ---------------------------------------------------------------------------

export function formatStaffQuota(value) {
  if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?(?:\s*[-—–~～至]\s*\d+(?:\.\d+)?)?$/.test(text) ? `${text}员` : text;
}

const normalizeType = value => {
  const type = String(value ?? '').trim();
  if (['官', '官员'].includes(type)) return '官';
  if (['吏', '吏员', '公吏'].includes(type)) return '吏';
  return type || '未分类';
};

const normalizeQuota = value => {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : text;
};

const quotaText = value => formatStaffQuota(value) ?? '未载';
const valueKey = value => JSON.stringify(value);

function quotaSegments(spans, name) {
  const cuts = [...new Set(spans.flatMap(span => [span.start, span.end]))].sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    const start = cuts[index], end = cuts[index + 1];
    const active = spans.filter(span => span.start <= start && span.end > start);
    if (!active.length) continue;
    const known = active.filter(span => span.quota != null);
    const values = [...new Map((known.length ? known : active).map(span => [valueKey(span.quota), span.quota])).values()]
      .sort((a, b) => valueKey(a).localeCompare(valueKey(b)));
    const signature = JSON.stringify(values);
    const previous = segments.at(-1);
    if (previous?.end === start && previous.signature === signature) {
      previous.end = end;
      continue;
    }
    const unknown = (sig) => sig === JSON.stringify([null]);
    if (previous?.end === start && start - previous.start <= 1 && unknown(previous.signature)
      && values.length === 1 && values[0] != null) {
      const quota = values[0];
      Object.assign(previous, { end, quota, signature, quotaDescription: quotaText(quota), displayQuota: ` ${quotaText(quota)}` });
      continue;
    }
    const conflict = values.length > 1;
    const quota = conflict ? null : values[0];
    const quotaDescription = conflict ? `员额记载存在差异：${values.map(quotaText).join('／')}`
      : quota == null ? '员额未载' : quotaText(quota);
    segments.push({ start, end, quota, quotaDescription, quotaConflict: conflict,
      name: conflict ? `${name}（员额记载：${values.map(quotaText).join('／')}）` : name,
      displayQuota: conflict || quota == null ? '' : ` ${quotaText(quota)}`,
      signature });
  }
  return segments.map(({ signature, ...segment }) => segment);
}

const STATE_STRENGTH = { certain: 3, presumed: 2, possible: 1, weak: 0 };

export function mergeExistence(parts) {
  const cuts = [...new Set(parts.flatMap(part => [part.start, part.end]))].sort((a, b) => a - b);
  const merged = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    const start = cuts[index], end = cuts[index + 1];
    const states = parts.filter(part => part.start <= start && part.end > start).map(part => part.state);
    if (!states.length) continue;
    const state = states.reduce((a, b) => (STATE_STRENGTH[a] >= STATE_STRENGTH[b] ? a : b));
    const previous = merged.at(-1);
    if (previous && previous.end === start && previous.state === state) previous.end = end;
    else merged.push({ start, end, state });
  }
  return merged;
}

export function buildStaffRows(posts, { orgTitle = '', staffPrefix = '', staffRole = () => '属官',
  roleOrder = { 长官: 0, 副贰: 1, 属官: 2 }, orgIntervals = [] } = {}) {
  const NEAR = 0.02;
  const activeAt = moment => orgIntervals.some(span => span.start <= moment && moment < span.end);
  const orgAbsent = (a, b) => !orgIntervals.some(span => span.start < b - NEAR && span.end > a + NEAR);
  const groups = new Map();
  for (const post of posts) {
    const full = post.title.replace(/^(权发遣|权)/, '').replace(/公事$/, '');
    const short = full.replace(orgTitle, '').replace(staffPrefix, '');
    const name = short.length < 2 ? (full.replace(staffPrefix, '') || full) : short;
    for (const span of post.intervals || []) {
      if (!Number.isFinite(span.start) || !Number.isFinite(span.end) || span.end <= span.start) continue;
      const type = normalizeType(span.type), key = `${type}|${name}`;
      if (!groups.has(key)) groups.set(key, { name, type, role: staffRole(name), spans: [], events: [], existenceParts: [] });
      groups.get(key).spans.push({ ...span, quota: normalizeQuota(span.quota) });
      for (const part of post.existence || []) if (!groups.get(key).existenceParts.includes(part)) groups.get(key).existenceParts.push(part);
      for (const event of post.events || []) if (!groups.get(key).events.includes(event)) groups.get(key).events.push(event);
    }
  }
  const rows = [...groups.values()].map(group => {
    const segments = quotaSegments(group.spans, group.name), changes = [];
    segments.forEach((segment, index) => {
      const previous = segments[index - 1], next = segments[index + 1];
      const joined = (a, b) => a.end === b.start || (orgIntervals.length > 0 && orgAbsent(a.end, b.start));
      if (previous && joined(previous, segment)) {
        if (!previous.quotaConflict && !segment.quotaConflict
          && typeof previous.quota === 'number' && typeof segment.quota === 'number'
          && previous.quota !== segment.quota) {
          segment.change = true;
          segment.startChange = `${group.name} ${previous.quota}→${segment.quota}员`;
        } else if (segment.start - previous.end > NEAR) {
          segment.change = true;
          segment.startChange = `随机构复置${group.name}${segment.displayQuota || ''}`;
        }
      } else if (orgIntervals.length && (activeAt(segment.start - NEAR) || previous)) {
        segment.change = true;
        segment.startChange = `${previous ? '复置' : '置'}${group.name}${segment.displayQuota || ''}`;
      } else if (orgIntervals.some(span => Math.abs(span.start - segment.start) < NEAR)) {
        segment.change = true;
        segment.startChange = `随机构置${group.name}${segment.displayQuota || ''}`;
      }
      const evidenceAt = (field) => [...new Set(group.spans.filter(span => Math.abs(span[field] - segment[field]) < 1e-6)
        .flatMap(span => span.evidenceRelationIds || []))];
      const recordAt = (moment, ending) => {
        const near = (group.events || []).filter(event => Number.isFinite(event.moment) && Math.abs(event.moment - moment) <= 1.05
          && (ending ? event.effect === 'deactivate' || event.type === 'abolish' : event.effect !== 'deactivate' && event.type !== 'abolish'))
          .sort((a, b) => Math.abs(a.moment - moment) - Math.abs(b.moment - moment));
        return near.length ? [near[0].id] : [];
      };
      if (segment.startChange) {
        segment.startRelationIds = evidenceAt('start');
        segment.startTimepointIds = recordAt(segment.start, false);
        changes.push({ moment: segment.start, text: segment.startChange, ...(segment.startRelationIds.length ? { relationIds: segment.startRelationIds } : {}),
          ...(segment.startTimepointIds.length ? { timepointIds: segment.startTimepointIds } : {}) });
      }
      const withOrg = !activeAt(segment.end + NEAR)
        && orgIntervals.some(span => Math.abs(span.end - segment.end) < NEAR && span.endRecorded !== false);
      if (orgIntervals.length && ((!(next && joined(segment, next)) && activeAt(segment.end + NEAR)) || withOrg)) {
        segment.endChange = `${withOrg ? '随机构' : ''}罢${group.name}`;
        segment.endRelationIds = evidenceAt('end');
        segment.endTimepointIds = recordAt(segment.end, true);
        changes.push({ moment: segment.end, text: segment.endChange, ...(segment.endRelationIds.length ? { relationIds: segment.endRelationIds } : {}),
          ...(segment.endTimepointIds.length ? { timepointIds: segment.endTimepointIds } : {}) });
      }
    });
    const { existenceParts, ...rest } = group;
    return { ...rest, existence: mergeExistence(existenceParts), segments, changes, first: segments[0].start };
  });
  const typeRank = type => (type === '官' ? 0 : type === '吏' ? 1 : type === '未分类' ? 3 : 2);
  const headerOf = type => (type === '官' ? '官员' : type === '吏' ? '吏员' : type === '未分类' ? '未分类编制' : type);
  const types = [...new Set(rows.map(row => row.type))].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b));
  return types.flatMap(type => [
    { header: true, name: headerOf(type), type, segments: [], changes: [] },
    ...rows.filter(row => row.type === type)
      .sort((a, b) => (type === '官' ? (roleOrder[a.role] ?? 2) - (roleOrder[b.role] ?? 2) : 0) || a.first - b.first),
  ]);
}

export function staffSegmentGeometry(segment, span, yearToX, inset, minWidth = 2, { joinStart = false, joinEnd = false } = {}) {
  const start = Math.max(segment.start, span.start);
  const end = Math.min(segment.end, span.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const x0 = yearToX(start) + (joinStart && segment.start > span.start ? 0 : inset);
  const x1 = yearToX(end) - (joinEnd && segment.end < span.end ? 0 : inset);
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || x1 - x0 < minWidth) return null;
  return { start, end, x0, x1 };
}
