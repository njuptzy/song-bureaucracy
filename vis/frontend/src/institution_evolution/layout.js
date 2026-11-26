/**
 * 机构沿革纵向泳道排布、家族外框时间切片与官职编制几何布局模块（layout.js）
 * 合并原 layout_geometry.js 与 ribbon_layout.js，使用显式 ES 模块导入与 runtime 上下文
 */
import {
  CTX_GAP, CTX_SUMMARY_HEAD, EPS, NOTE_H, NOTE_ROW, ROW, ROW2, SEAM,
  SHOW_STAFF, STAFF_ROW, STRIPE, abolishNote, d3, exitText, fontOfLevel,
  foundingNote, isDirectExpanded, isUndatedMember, levelOf, lifespanTier,
  placementRank, runtime, staffNotes, textWidth, unionIntervals,
} from "./model.js";
import { resolveEventChangeTypes } from "./evolution_encoding.js";

export const STAFF_CHANNEL_LINE = 18;
export const DUTY_LANE_H = 12;

function hasDutyVeinEvents(org) {
  if (!org || isUndatedMember(org)) return false;
  return (org.events || []).some((ev) => {
    const tags = resolveEventChangeTypes(ev);
    return tags.some((tag) => tag === "duty_expand" || tag === "duty_narrow" || tag === "duty_in" || tag === "duty_out");
  });
}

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
  if (value == null || (typeof value === "number" && !Number.isFinite(value))) return null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?(?:\s*[-—–~～至]\s*\d+(?:\.\d+)?)?$/.test(text) ? `${text}员` : text;
}

const normalizeType = value => {
  const type = String(value ?? "").trim();
  if (["官", "官员"].includes(type)) return "官";
  if (["吏", "吏员", "公吏"].includes(type)) return "吏";
  return type || "未分类";
};

const normalizeQuota = value => {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : text;
};

const staffQuotaText = value => formatStaffQuota(value) ?? "未载";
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
      Object.assign(previous, { end, quota, signature, quotaDescription: staffQuotaText(quota), displayQuota: ` ${staffQuotaText(quota)}` });
      continue;
    }
    const conflict = values.length > 1;
    const quota = conflict ? null : values[0];
    const quotaDescription = conflict ? `员额记载存在差异：${values.map(staffQuotaText).join("／")}`
      : quota == null ? "员额未载" : staffQuotaText(quota);
    segments.push({
      start, end, quota, quotaDescription, quotaConflict: conflict,
      name: conflict ? `${name}（员额记载：${values.map(staffQuotaText).join("／")}）` : name,
      displayQuota: conflict || quota == null ? "" : ` ${staffQuotaText(quota)}`,
      signature,
    });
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

export function buildStaffRows(posts, {
  orgTitle = "", staffPrefix = "", staffRole = () => "属官",
  roleOrder = { 长官: 0, 副贰: 1, 属官: 2 }, orgIntervals = [],
} = {}) {
  const NEAR = 0.02;
  const activeAt = moment => orgIntervals.some(span => span.start <= moment && moment < span.end);
  const orgAbsent = (a, b) => !orgIntervals.some(span => span.start < b - NEAR && span.end > a + NEAR);
  const groups = new Map();
  for (const post of posts) {
    const full = post.title.replace(/^(权发遣|权)/, "").replace(/公事$/, "");
    const short = full.replace(orgTitle, "").replace(staffPrefix, "");
    const name = short.length < 2 ? (full.replace(staffPrefix, "") || full) : short;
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
          && typeof previous.quota === "number" && typeof segment.quota === "number"
          && previous.quota !== segment.quota) {
          segment.change = true;
          segment.startChange = `${group.name} ${previous.quota}→${segment.quota}员`;
        } else if (segment.start - previous.end > NEAR) {
          segment.change = true;
          segment.startChange = `随机构复置${group.name}${segment.displayQuota || ""}`;
        }
      } else if (orgIntervals.length && (activeAt(segment.start - NEAR) || previous)) {
        segment.change = true;
        segment.startChange = `${previous ? "复置" : "置"}${group.name}${segment.displayQuota || ""}`;
      } else if (orgIntervals.some(span => Math.abs(span.start - segment.start) < NEAR)) {
        segment.change = true;
        segment.startChange = `随机构置${group.name}${segment.displayQuota || ""}`;
      }
      const evidenceAt = (field) => [...new Set(group.spans.filter(span => Math.abs(span[field] - segment[field]) < 1e-6)
        .flatMap(span => span.evidenceRelationIds || []))];
      const recordAt = (moment, ending) => {
        const near = (group.events || []).filter(event => Number.isFinite(event.moment) && Math.abs(event.moment - moment) <= 1.05
          && (ending ? event.effect === "deactivate" || event.type === "abolish" : event.effect !== "deactivate" && event.type !== "abolish"))
          .sort((a, b) => Math.abs(a.moment - moment) - Math.abs(b.moment - moment));
        return near.length ? [near[0].id] : [];
      };
      if (segment.startChange) {
        segment.startRelationIds = evidenceAt("start");
        segment.startTimepointIds = recordAt(segment.start, false);
        changes.push({
          moment: segment.start, text: segment.startChange,
          ...(segment.startRelationIds.length ? { relationIds: segment.startRelationIds } : {}),
          ...(segment.startTimepointIds.length ? { timepointIds: segment.startTimepointIds } : {}),
        });
      }
      const withOrg = !activeAt(segment.end + NEAR)
        && orgIntervals.some(span => Math.abs(span.end - segment.end) < NEAR && span.endRecorded !== false);
      if (orgIntervals.length && ((!(next && joined(segment, next)) && activeAt(segment.end + NEAR)) || withOrg)) {
        segment.endChange = `${withOrg ? "随机构" : ""}罢${group.name}`;
        segment.endRelationIds = evidenceAt("end");
        segment.endTimepointIds = recordAt(segment.end, true);
        changes.push({
          moment: segment.end, text: segment.endChange,
          ...(segment.endRelationIds.length ? { relationIds: segment.endRelationIds } : {}),
          ...(segment.endTimepointIds.length ? { timepointIds: segment.endTimepointIds } : {}),
        });
      }
    });
    const { existenceParts, ...rest } = group;
    return { ...rest, existence: mergeExistence(existenceParts), segments, changes, first: segments[0].start };
  });
  const typeRank = type => (type === "官" ? 0 : type === "吏" ? 1 : type === "未分类" ? 3 : 2);
  const headerOf = type => (type === "官" ? "官员" : type === "吏" ? "吏员" : type === "未分类" ? "未分类编制" : type);
  const types = [...new Set(rows.map(row => row.type))].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b));
  return types.flatMap(type => [
    { header: true, name: headerOf(type), type, segments: [], changes: [] },
    ...rows.filter(row => row.type === type)
      .sort((a, b) => (type === "官" ? (roleOrder[a.role] ?? 2) - (roleOrder[b.role] ?? 2) : 0) || a.first - b.first),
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

// ---------------------------------------------------------------------------
// 5. 纵向泳道与官职编制细带主布局（原 ribbon_layout）
// ---------------------------------------------------------------------------

export function layout(model, x, contentTop = 104) {
  const bands = [];
  const itemByOrg = new Map();
  let y = contentTop;
  const stripLanes = buildStrips(model);
  const levels = new Map();
  const pendingCtx = [];
  const focusIds = runtime.FOCUS_IDS;
  const ctxHost = focusIds && !runtime.directState.ctxExpanded && runtime.BANDS.some((spec) => spec.virtualNodeId);
  runtime.CTX_SUMMARY_AT = null;
  for (const spec of runtime.BANDS) {
    const lanes = (spec.lanes || []).map((title) => model.orgByTitle.get(title)).filter(Boolean);
    if (ctxHost && lanes.length && !spec.trunk) {
      const members = [...lanes, ...(spec.items || []).map(([title]) => model.orgByTitle.get(title)).filter(Boolean)];
      if (!members.some((org) => focusIds.has(org.id))) {
        for (const org of members) { pendingCtx.push(org); runtime.CTX_COLLAPSED.add(org.id); }
        continue;
      }
    }
    const band = { ...spec, lanes, items: [] };
    const rows = [];
    const reserve = (row, extent) => { (rows[row] ||= []).push(extent); };
    const exitRoom = (interval) => (interval.exit?.kind === "移出" && interval.exit.to.length && interval.end < runtime.config.endNear
      ? textWidth(`→ ${exitText(interval.exit)}`, 10) + 12 : 0);
    const extentOf = (org) => org.intervals.map((interval) => {
      const x0 = x(interval.start);
      if (spec.existenceOnly) return [x0, x(interval.end)];
      return [x0 - 2, Math.max(x(interval.end) + exitRoom(interval), x0 + textWidth(org.title, fontOfLevel(levelOf(model, org, levels))) + 8) + 4];
    });
    for (const [title, fixed] of spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || !fixed) continue;
      const item = { org, row0: fixed[0], row1: fixed[1] };
      for (let row = fixed[0]; row <= fixed[1]; row += 1) extentOf(org).forEach((extent) => reserve(row, extent));
      band.items.push(item);
    }
    if (spec.virtualNodeId) {
      const members = (spec.items || []).map(([title, , member]) => member || model.orgByTitle.get(title)).filter(Boolean);
      const memberIds = new Set(members.map((org) => org.id));
      const upper = (org) => {
        if (runtime.directParentOf) {
          const parent = runtime.directParentOf(org);
          return parent && memberIds.has(parent.id) ? parent.id : null;
        }
        const length = new Map();
        for (const span of org.intervals) for (const id of span.parents) if (memberIds.has(id) && id !== org.id) length.set(id, (length.get(id) || 0) + span.end - span.start);
        return [...length].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      };
      const firstStart = (org) => Math.min(...org.intervals.map((span) => span.start));
      const lastEnd = (org) => Math.max(...org.intervals.map((span) => span.end));
      const next = new Map(), prev = new Map();
      for (const link of model.links) {
        const a = model.orgById.get(link.source), b = model.orgById.get(link.target);
        if (!a || !b || a === b || !memberIds.has(a.id) || !memberIds.has(b.id) || next.has(a.id) || prev.has(b.id)) continue;
        if (Math.abs(lastEnd(a) - link.moment) > 0.6 || Math.abs(firstStart(b) - link.moment) > 0.6 || firstStart(b) < lastEnd(a) - 0.05) continue;
        if (upper(a) !== upper(b)) continue;
        next.set(a.id, b); prev.set(b.id, a);
      }
      const chainOf = (org) => { const list = [org]; for (let o = next.get(org.id); o && !list.includes(o); o = next.get(o.id)) list.push(o); return list; };
      const order = (a, b) => placementRank(a) - placementRank(b) || firstStart(a) - firstStart(b);
      const NOTE_ROOM = 64;
      const extentWithText = (org) => org.intervals.map((span) => {
        const x0 = x(span.start);
        const label = textWidth(org.title, fontOfLevel(levelOf(model, org, levels))) + 10;
        if (x(span.end) - x0 < label) {
          const count = runtime.directState.hidden.get(org.id) || 0;
          const toggleRoom = span === org.intervals[0] && (count || isDirectExpanded(runtime.directState, org.id))
            ? (textWidth(count ? `＋${count}` : "－", 9) + 6) / 2 : 0;
          return [x0 + 0.5, Math.max(x0 + 1, x(span.end) - 0.5 + toggleRoom)];
        }
        return [x0 - 6, Math.max(x(span.end) + exitRoom(span), x0 + Math.max(label, NOTE_ROOM)) + 8];
      });
      const placed = new Set();
      const blocks = [];
      const collect = (head, rowsOut) => {
        const chain = chainOf(head).filter((org) => !placed.has(org.id));
        if (!chain.length) return;
        chain.forEach((org) => placed.add(org.id));
        rowsOut.push(chain);
        const ids = new Set(chain.map((org) => org.id));
        members.filter((org) => !placed.has(org.id) && ids.has(upper(org)) && !prev.has(org.id)).sort(order).forEach((child) => collect(child, rowsOut));
      };
      for (const head of [...members.filter((org) => !prev.has(org.id) && !memberIds.has(upper(org))).sort(order), ...members.sort(order)]) {
        if (placed.has(head.id)) continue;
        const rowsOut = [];
        collect(head, rowsOut);
        if (rowsOut.length) blocks.push(rowsOut);
      }
      const rowList = [];
      const fits = (row, list) => !row.taken.some(([a, b]) => list.some(([c, d]) => c < b && d > a));
      const slackOf = (row, left) => left - Math.max(-1e6, ...row.taken.map(([, b]) => b).filter((b) => b <= left));
      for (const block of blocks) {
        const extents = block.map((chain) => chain.flatMap(extentWithText));
        const left = Math.min(...extents[0].map(([a]) => a));
        const tier = Math.min(...block.flat().map(lifespanTier));
        let best = -1, bestSlack = Infinity;
        if (tier < 2) rowList.forEach((row, index) => {
          if (row.tier !== tier || !fits(row, extents[0])) return;
          if (!canPlaceFamilyBlock(rowList, index, block)) return;
          const slack = slackOf(row, left);
          if (slack < bestSlack) { best = index; bestSlack = slack; }
        });
        if (best < 0) { best = rowList.length; rowList.push({ taken: [], tier, chains: [] }); }
        rowList[best].taken.push(...extents[0]);
        rowList[best].chains.push(block[0]);
        block.slice(1).forEach((chain, k) => rowList.splice(best + 1 + k, 0, { taken: [...extents[k + 1]], tier, chains: [chain] }));
      }
      rowList.forEach((entry, row) => {
        for (const chain of entry.chains) for (const org of chain) {
          extentOf(org).forEach((extent) => reserve(row, extent));
          band.items.push({ org, row0: row, row1: row });
        }
      });
    }
    for (const [title, fixed] of spec.virtualNodeId ? [] : spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || fixed) continue;
      const extents = extentOf(org);
      const rank = placementRank(org);
      let row = spec.virtualNodeId ? Math.max(0, ...band.items
        .filter((item) => placementRank(item.org) < rank).map((item) => item.row1 + 1)) : 0;
      while ((rows[row] || []).some(([a, b]) => extents.some(([c, d]) => c < b && d > a))) row += 1;
      extents.forEach((extent) => reserve(row, extent));
      band.items.push({ org, row0: row, row1: row });
    }
    if (lanes.length) {
      const occupied = new Set(band.items.flatMap((item) => d3.range(item.row0, item.row1 + 1)));
      const order = [...occupied].sort((a, b) => {
        const tierOfRow = (r) => Math.min(...band.items.filter((item) => item.row0 <= r && r <= item.row1).map((item) => lifespanTier(item.org)));
        return tierOfRow(a) - tierOfRow(b) || a - b;
      });
      const positions = new Map(order.map((row, index) => [row, index]));
      for (const item of band.items) {
        item.row0 = positions.get(item.row0);
        item.row1 = positions.get(item.row1);
      }
      rows.length = order.length;
    }
    const rowCount = rows.length;
    const memberIds = new Set(band.items.map((item) => item.org.id));
    const hasInternalMerge = lanes.length && model.links.some((link) => memberIds.has(link.source) && memberIds.has(link.target) && link.source !== link.target);
    const inRow = (row) => band.items.filter((item) => item.row0 <= row && row <= item.row1);
    const ctxRow = (row) => focusIds && !inRow(row).some((item) => focusIds.has(item.org.id));
    const lowerH = (row) => (inRow(row).length && inRow(row).every((item) => isUndatedMember(item.org)) ? ROW + 3 : hasInternalMerge ? 18 : ROW);
    const naturalH = (row) => (focusIds && !ctxRow(row) ? ROW2
      : inRow(row).some((item) => levelOf(model, item.org, levels) <= 2) ? ROW2 : lowerH(row));
    const isStaffChannel = runtime.sideState.detailChannel === "staff";
    const staffOrg = !isStaffChannel && focusIds && runtime.sideState.staffOpen && runtime.sideState.selected != null
      ? model.orgById.get(runtime.sideState.selected) : null;
    const staffItem = staffOrg && band.items.find((item) => item.org.id === staffOrg.id && item.row0 === item.row1);
    const staffInBand = staffItem || (lanes.includes(staffOrg) && !spec.trunk);
    const staffRows = staffOrg && staffInBand ? staffRowsOf(model, staffOrg) : [];
    const staffH = staffHeightOf(staffRows);

    // 编制版为所有含编制的可见机构在名栏下方分配独立非重叠编制行；职事版为含职事变化机构预留独立花青脉线槽，绝不遮盖机构名称
    if (isStaffChannel) {
      for (const item of band.items) {
        if (item.row0 !== item.row1 || ctxRow(item.row0)) continue;
        const sRows = staffRowsOf(model, item.org).filter((r) => !r.header && r.segments?.length);
        if (sRows.length) {
          item.staffRows = sRows;
          item.staffH = sRows.length * STAFF_CHANNEL_LINE + 6;
          item.staffChannelMode = true;
        }
      }
    } else {
      if (staffItem) { staffItem.staffRows = staffRows; staffItem.staffH = staffH; }
      for (const item of band.items) {
        if (item.row0 !== item.row1 || ctxRow(item.row0) || item.staffH) continue;
        if (hasDutyVeinEvents(item.org)) item.dutyH = DUTY_LANE_H;
      }
    }

    const rowExtraOf = (row) => Math.max(0, ...inRow(row).map((item) => (item.staffH || 0) + (item.dutyH || 0)));
    const heightOf = (row, natural) => (focusIds ? runtime.ALL_ROW_EXTRA : 0) + (ctxRow(row) ? Math.min(runtime.CTX_ROW, natural)
      : natural * (focusIds ? runtime.FOCUS_ZOOM : 1)) + rowExtraOf(row);
    const jointMult = (row) => {
      if (!focusIds || ctxRow(row)) return 1;
      return Math.max(1, ...inRow(row).filter((item) => focusIds.has(item.org.id))
        .flatMap((item) => item.org.intervals.map((span) => jointUnits(model, item.org.id, span))));
    };
    const BOX_GAP = ROW - STRIPE;
    band.jointUnit = d3.range(rowCount).map((row) => heightOf(row, naturalH(row)) - rowExtraOf(row) - BOX_GAP);
    const rowH = d3.range(rowCount).map((row) => {
      const k = jointMult(row);
      const extraPart = rowExtraOf(row);
      const base = heightOf(row, naturalH(row)) - extraPart;
      return k > 1 ? k * (base - BOX_GAP) + BOX_GAP + extraPart : base + extraPart;
    });
    const ownRowH = (item, row) => (focusIds && !ctxRow(row) ? rowH[row]
      : levelOf(model, item.org, levels) <= 2 || naturalH(row) !== ROW2 ? rowH[row]
      : Math.min(rowH[row], heightOf(row, lowerH(row))));
    if (focusIds) for (let row = 0; row < rowCount; row += 1) if (!ctxRow(row)) { runtime.FOCUS_ROW_COUNT += 1; runtime.FOCUS_NAT += naturalH(row) * jointMult(row); }
    if (!lanes.length) {
      const groupMemberIds = new Set(band.items.map((item) => item.org.id));
      for (const item of band.items) {
        item.notes = item.org.intervals
          .filter((span) => !span.parents.some((id) => groupMemberIds.has(id))
            && !item.org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05))
          .map((span) => foundingNote(item.org, span)).filter(Boolean)
          .filter((note) => !model.links.some((link) => link.target === item.org.id && Math.abs(link.moment - note.moment) < 0.05
            && groupMemberIds.has(link.source)));
        if (spec.existenceOnly) {
          item.notes = item.org.intervals.flatMap((span) => {
            if (item.org.intervals.some((other) => other !== span && Math.abs(other.end - span.start) < EPS)) return [];
            if (span.start <= runtime.START + EPS) return [];
            const event = item.org.events.find((e) => e.effect !== "deactivate"
              && ["establish", "merge", "restore", "split", "rename", "reorganize"].includes(e.type)
              && Math.abs(e.moment - span.start) < 0.05);
            const labels = { establish: "始置", merge: "合置", restore: "复置", split: "分置", rename: "改名", reorganize: "改置", incorporate: "合置" };
            const incoming = !event && model.links.find((link) => link.target === item.org.id && Math.abs(link.moment - span.start) < 0.05 && labels[link.kind]);
            return [{
              moment: span.start, text: event ? labels[event.type] : incoming ? labels[incoming.kind] : "始见", onset: true,
              linkKind: incoming?.kind, linkId: incoming?.id,
              event: event || { time: span.startLabel || "时间未载", event: "此段存在记录的起点，不代表确切始置时间" },
            }];
          });
        }
        for (const span of item.org.intervals) {
          if (span.exit?.kind !== "撤" || span.end >= runtime.config.endNear) continue;
          if (model.links.some((link) => link.source === item.org.id && Math.abs(link.moment - span.end) < 0.05 && groupMemberIds.has(link.target))) continue;
          if (item.org.intervals.some((other) => Math.abs(other.start - span.end) < 0.05)) continue;
          const note = abolishNote(item.org, span);
          if (!note) continue;
          const same = item.notes.find((other) => other.event === note.event || Math.floor(other.moment + EPS) === Math.floor(note.moment + EPS));
          if (same) { if (!same.text.includes(note.text)) same.text = `${same.text}，${note.text}`; }
          else item.notes.push(note);
        }
        if (runtime.SHOW_STAFF) item.notes.push(...staffNotes(model, item.org));
      }
      for (const item of band.items) {
        const family = new Set([item.org.id]);
        for (let changed = true; changed;) {
          changed = false;
          for (const other of band.items) {
            if (!family.has(other.org.id) && other.org.intervals.some((span) => span.parents.some((id) => family.has(id)))) { family.add(other.org.id); changed = true; }
          }
        }
        item.noteRow = Math.max(...band.items.filter((other) => family.has(other.org.id)).map((other) => other.row1));
      }
    }
    const normalGap = (row) => (spec.virtualNodeId ? NOTE_ROW + 4
      : band.items.some((item) => (item.noteRow ?? item.row0) === row && item.notes?.length) ? NOTE_ROW + 4 : 0);
    const noteGap = rowH.map((_, row) => ctxRow(row) ? CTX_GAP : normalGap(row));
    band.ctxSummaries = [];
    if (ctxHost && !lanes.length && rowCount && !runtime.CTX_SUMMARY_AT) {
      const rowsCtx = d3.range(rowCount).filter(ctxRow);
      const orgs = [...new Set([...pendingCtx, ...rowsCtx.flatMap((r) => inRow(r).map((item) => item.org))])];
      if (orgs.length >= 3) {
        for (const r of rowsCtx) { rowH[r] = 0; noteGap[r] = 0; }
        const anchor = rowsCtx.at(-1) ?? rowCount - 1;
        const labels = orgs.map((org) => ({
          org,
          x0: x(Math.min(...org.intervals.map((span) => span.start))),
          x1: x(Math.max(...org.intervals.map((span) => span.end))),
        })).sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
        const laneEnds = [];
        for (const label of labels) {
          let lane = laneEnds.findIndex((end) => end <= label.x0);
          if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
          label.lane = lane;
          laneEnds[lane] = label.x1 + 4;
        }
        runtime.CTX_LANE_COUNT = laneEnds.length;
        const height = CTX_SUMMARY_HEAD + laneEnds.length * runtime.CTX_SUMMARY_LANE + 6;
        noteGap[anchor] += height;
        for (const org of orgs) runtime.CTX_COLLAPSED.add(org.id);
        const summary = { row0: anchor, after: rowsCtx.length ? 0 : rowH[anchor], orgs, labels, height };
        band.ctxSummaries.push(summary);
        runtime.CTX_SUMMARY_AT = { band, summary };
      }
    }
    if (focusIds) for (let row = 0; row < rowCount; row += 1) if (ctxRow(row) && rowH[row] > 0) runtime.CTX_ROWS.push(naturalH(row));
    band.rowH = rowH;
    band.rowOff = d3.cumsum([0, ...rowH.map((h, row) => h + noteGap[row])]);
    const laneFocus = Boolean(focusIds && !spec.trunk && spec.lanes && lanes.some((org) => focusIds.has(org.id)));
    band.focusZoom = laneFocus ? runtime.FOCUS_ZOOM : 1;
    if (laneFocus) runtime.FOCUS_NAT += 19;
    band.titleH = spec.trunk ? 6 : spec.lanes ? 19 * band.focusZoom : 6;
    band.staffLanes = !runtime.SHOW_STAFF || spec.trunk || !lanes.length ? null : buildStaffLanes(model, lanes);
    band.stripH = spec.trunk ? (runtime.SHOW_STAFF ? d3.sum(stripLanes, (lane) => lane.rows * 10.5) + 4 : 0)
      : band.staffLanes?.length ? d3.sum(band.staffLanes, (lane) => lane.rows) * STAFF_ROW + 3 : 0;
    band.y = y;
    const branchGap = rowCount && spec.lanes ? 2 : 0;
    band.rowsTop = y + band.titleH + band.stripH + branchGap;
    for (const item of band.items) item.level = levelOf(model, item.org, levels);
    band.h = band.titleH + band.stripH + branchGap + (band.rowOff[rowCount] || 0) + (rowCount ? 3 : 0);
    if (!staffItem && staffRows.length) {
      band.staffRows = staffRows;
      band.staffOff = band.h + 2;
      band.h += staffH;
    }
    band.noteTop = y + band.h + 1;
    band.fullH = band.h + (band.virtualNodeId ? 3 : NOTE_H + 1);
    band.emptyTrunk = Boolean(spec.trunk && !band.items.length && !band.staffRows?.length && !band.stripH);
    if (band.emptyTrunk) {
      band.titleH = 0;
      band.h = 0;
      band.fullH = 0;
      band.rowsTop = band.y;
    }
    band.stripLanes = spec.trunk && runtime.SHOW_STAFF ? stripLanes : null;
    for (const item of band.items) {
      item.band = band;
      item.y = band.rowsTop + band.rowOff[item.row0] + 0.8;
      item.h = band.rowOff[item.row1] + ownRowH(item, item.row1) - band.rowOff[item.row0] - (ROW - STRIPE);
      const extraH = (item.staffH || 0) + (item.dutyH || 0);
      item.stripe = Math.max(STRIPE, ownRowH(item, item.row0) - extraH - (ROW - STRIPE));
      itemByOrg.set(item.org.id, item);
    }
    const memberOrgs = band.items.map((item) => item.org);
    band.spans = unionIntervals((lanes.length ? lanes : memberOrgs).flatMap((org) => org.intervals));
    bands.push(band);
    y = band.y + band.fullH + (band.emptyTrunk ? 0 : SEAM);
  }
  if (bands.length) {
    const trunk = bands[0];
    const families = bands.slice(1);
    let nextY = contentTop;
    for (const band of [trunk, ...families]) {
      const delta = nextY - band.y;
      band.y += delta;
      band.rowsTop += delta;
      band.noteTop += delta;
      for (const item of band.items) item.y += delta;
      nextY += band.fullH + (band.emptyTrunk ? 0 : SEAM);
    }
    y = nextY;
  }
  const laneBand = new Map(bands.flatMap((band) => band.lanes.map((org) => [org.id, band])));
  return { bands, itemByOrg, laneBand, bottom: y };
}

export function quotaRuns(segment) {
  const numeric = segment.parts.filter((part) => /^\d+$/.test(String(part.quota)));
  if (!numeric.length) return [];
  const cuts = [...new Set([segment.start, ...segment.parts.flatMap((part) => [part.start, part.end])])]
    .filter((moment) => moment >= segment.start - EPS && moment < segment.end - EPS).sort((a, b) => a - b);
  const runs = [];
  for (const moment of cuts) {
    const covering = numeric.filter((part) => part.start <= moment + EPS && moment < part.end - EPS);
    const quota = covering.length ? d3.sum(covering, (part) => Number(part.quota)) : null;
    if (runs.length && runs.at(-1).quota === quota) continue;
    runs.push({ start: moment, quota });
  }
  return runs;
}

export function drawStaffLabels(layer, segment, x, y, size, clipEnd) {
  const runs = quotaRuns(segment);
  const x0 = x(segment.start);
  const x1 = clipEnd;
  const firstKnown = runs.find((run) => run.quota != null);
  const first = firstKnown && x(firstKnown.start) < x0 + textWidth(`${segment.name} 00员`, size) + 10 ? firstKnown : null;
  const head = first?.quota != null ? `${segment.name} ${first.quota}员` : segment.name;
  const headEnd = x0 + 3 + textWidth(head, size);
  if (x1 - x0 > textWidth(head, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(head);
  } else if (x1 - x0 > textWidth(segment.name, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(segment.name);
  }
  let lastEnd = headEnd;
  runs.forEach((run, index) => {
    if (run === first || run.start < (first?.start ?? -Infinity)) return;
    if (run.quota == null) return;
    const px = x(run.start);
    const text = `${run.quota}员`;
    const next = runs[index + 1] ? x(runs[index + 1].start) : x1;
    if (px < lastEnd + 4 || next - px < textWidth(text, size) + 6) return;
    layer.append("line").attr("x1", px).attr("x2", px).attr("y1", y - size * 0.9).attr("y2", y + size * 0.25)
      .attr("stroke", "#fff").attr("stroke-opacity", 0.8).attr("stroke-width", 0.8);
    layer.append("text").attr("class", "band-label").attr("x", px + 3).attr("y", y).attr("font-size", size).text(text);
    lastEnd = px + 3 + textWidth(text, size);
  });
}

export function staffRole(name) {
  if (/副使|^同/.test(name)) return "副贰";
  if (/使$|^都?提举|^判/.test(name)) return "长官";
  return "属官";
}

export function buildStaffLanes(model, orgs) {
  const groups = new Map();
  for (const org of orgs) {
    for (const item of model.staffByOrg.get(org.id) || []) {
      const full = item.title.replace(/^(权发遣|权)/, "").replace(/公事$/, "").replace(/、/g, "");
      const short = full.replace(org.title.replace(/、/g, ""), "").replace(runtime.STAFF_PREFIX, "");
      const acting = !short && /^权发遣/.test(item.title) && staffRole(full) === "属官";
      const name = acting ? item.title.replace(/公事$/, "").replace(runtime.STAFF_PREFIX, "") : short.length < 2 ? full : short;
      const role = acting ? "长官" : staffRole(full);
      const key = `${role}|${name}`;
      if (!groups.has(key)) groups.set(key, { role, name, intervals: [] });
      for (const interval of item.intervals) groups.get(key).intervals.push({ ...interval, orgTitle: org.title, officialTitle: item.title });
    }
  }
  const lanes = [];
  for (const role of ["长官", "副贰", "属官"]) {
    const segments = [...groups.values()].filter((group) => group.role === role)
      .flatMap((group) => unionIntervals(group.intervals).map((merged) => ({ ...merged, name: group.name, strip: `${orgs[0].title}·${role}` })));
    if (!segments.length) continue;
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start || b.end - a.end)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: role, rows: rows.length, segments });
  }
  return lanes;
}

export const STAFF_LINE = 14;
export const STAFF_ROLE_ORDER = { 长官: 0, 副贰: 1, 属官: 2 };
export const jointMemo = new WeakMap();

export function jointLinks(model, orgId, moment, side) {
  return model.links.filter((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
    && (side === "out" ? link.source === orgId : link.target === orgId));
}

export function jointUnits(model, orgId, interval, visiting = new Set()) {
  if (!jointMemo.has(model)) jointMemo.set(model, new Map());
  const memo = jointMemo.get(model);
  const key = `${orgId}:${interval.start.toFixed(3)}`;
  if (memo.has(key)) return memo.get(key);
  if (visiting.has(key)) return 1;
  visiting.add(key);
  const outN = new Set(jointLinks(model, orgId, interval.end, "out").map((link) => link.target)).size;
  const inSizes = jointInSizes(model, orgId, interval, visiting).map((item) => item.size);
  const units = Math.max(1, outN, d3.sum(inSizes));
  memo.set(key, units);
  return units;
}

export function jointInSizes(model, orgId, interval, visiting = new Set()) {
  const sources = [...new Set(jointLinks(model, orgId, interval.start, "in").map((link) => link.source))];
  return sources.map((source) => {
    const org = model.orgById.get(source);
    const span = org?.intervals.find((item) => Math.abs(item.end - interval.start) < 0.05);
    if (!span) return { source, size: 1 };
    const n = Math.max(1, new Set(jointLinks(model, source, span.end, "out").map((link) => link.target)).size);
    return { source, size: jointUnits(model, source, span, visiting) / n };
  });
}

export function staffRowsOf(model, org) {
  return buildStaffRows(model.staffByOrg.get(org.id) || [], {
    orgTitle: org.title, staffPrefix: runtime.STAFF_PREFIX, staffRole, roleOrder: STAFF_ROLE_ORDER,
    orgIntervals: (org.intervals || []).filter((span) => !span.displayOnly),
  });
}

export const staffHeightOf = (rows) => (rows.length ? rows.length * STAFF_LINE + 10 : 0);

export function buildStrips(model) {
  const lanes = [];
  for (const strip of runtime.STRIPS) {
    const segments = [];
    for (const group of strip.groups) {
      if (!group.members.every(([orgTitle]) => runtime.TRUNK_ONLY.has(orgTitle))) continue;
      const intervals = [];
      for (const [orgTitle, officialTitle] of group.members) {
        const org = model.orgByTitle.get(orgTitle);
        const item = (model.staffByOrg.get(org?.id) || []).find((staff) => staff.title === officialTitle);
        for (const interval of item?.intervals || []) intervals.push({ ...interval, orgTitle, officialTitle });
      }
      for (const merged of unionIntervals(intervals)) segments.push({ ...merged, name: group.name, strip: strip.label });
    }
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: strip.label, rows: rows.length, segments });
  }
  return lanes;
}
