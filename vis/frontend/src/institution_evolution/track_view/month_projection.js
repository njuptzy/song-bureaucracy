import { intraYearFraction } from "../../domain/snapshot.js";
import { FULL_SONG } from "../../layout/timeline_layout.js";
import { hostIdsForEvent } from "./rule_events.js";

// 只折叠 snapshot.js 编码的日期。普通年坐标、未载、年末哨兵和非日历插值不变。
const dayStep = intraYearFraction(1, false, 2) - intraYearFraction(1, false, 1);
const daySlots = Math.round((intraYearFraction(1, true) - intraYearFraction(1)) / dayStep);
export function monthAnchor(t) {
  if (!Number.isFinite(t)) return t;
  const year = Math.floor(t);
  const ordinal = (t - year) / dayStep;
  const n = Math.round(ordinal);
  const slot = Math.floor(n / daySlots);
  if (Math.abs(n - ordinal) > 1e-5 || slot < 2 || slot > 25 || n % daySlots > 30) return t;
  return year + intraYearFraction(Math.floor(slot / 2), Boolean(slot % 2));
}

const span = s => ({ ...s, start:monthAnchor(s.start), end:monthAnchor(s.end) });
const hasLength = s => s.start == null || s.end == null || s.end > s.start;
const dated = event => ({ ...event, moment:monthAnchor(event.moment), sourceMoment: event.moment });
const withoutDay = label => label.replace(/^(\d+\.闰?\d+)\.\d+$/, "$1");

// 同一成员在宿主、平铺行和同行短轨中共享一个月级副本。保留原始日级记录供核查。
function projectContext(context, onShortSpan, note) {
  if (!context?.contextByHost?.size) return context;
  // allFlatTracks 还含已进入主轨的备用成员，不能据它们再次追加月内明细。
  const active = new Set([...context.contextByHost.values()].flatMap(host => host.items));
  const members = new Map();
  const projectItem = item => {
    if (members.has(item)) return members.get(item);
    const spans = item.spans.map(s => {
      note(s.start);
      note(s.end);
      const p = span(s);
      p.existence = (s.existence || []).map(span).filter(hasLength);
      if (p.start === p.end && s.start < s.end) {
        p.monthOnly = true;
        if (active.has(item)) onShortSpan(s);
      }
      return p;
    });
    const projected = {
      ...item, spans, firstStart:monthAnchor(item.firstStart), lastEnd:monthAnchor(item.lastEnd),
      destMoment:monthAnchor(item.destMoment),
      structEvents:item.structEvents.map(dated), renameMoments:item.renameMoments.map(dated),
    };
    members.set(item,projected);
    return projected;
  };
  const tracks = new Map();
  const projectTrack = t => {
    if (tracks.has(t)) return tracks.get(t);
    const projected = {
      ...span(t), members:t.members.map(projectItem),
      packedItems:t.packedItems?.map(projectTrack),
      internalFlows:t.internalFlows?.map(dated), sharedPartnerLinks:t.sharedPartnerLinks?.map(dated),
    };
    tracks.set(t,projected);
    return projected;
  };
  const contextByHost = new Map();
  for (const [id,host] of context.contextByHost) {
    const clusters = host.overviewClusters;
    const overviewClusters = clusters && {
      ...clusters,
      tracks:clusters.tracks.map(projectTrack),
      aboveTracks:clusters.aboveTracks.map(projectTrack),
      belowTracks:clusters.belowTracks.map(projectTrack),
      flatTracks:clusters.flatTracks.map(projectTrack),
      allFlatTracks:clusters.allFlatTracks.map(projectTrack),
      crossTrackLinks:clusters.crossTrackLinks.map(dated),
    };
    contextByHost.set(id,{...host,items:host.items.map(projectItem),overviewClusters});
  }
  const root = contextByHost.get(context.rootSubToggle?.lineageId);
  return {...context,contextByHost,contextItems:context.contextItems.map(projectItem),overviewClusters:root?.overviewClusters};
}

// 同月已结束的职事不能从月锚点一直延长到机构末期。只配对同一持有者和职事。
function projectRules(events) {
  const rules = events.map(dated).sort((a,b) => a.sourceMoment - b.sourceMoment);
  const last = new Map();
  for (const ev of rules) {
    if (ev.rule.kind !== "duty_change" || ev.rows.length !== 1) continue;
    const [row] = ev.rows;
    if (row.sourceIds.length !== 1 || row.targetIds.length !== 1) continue;
    const key = JSON.stringify([ev.moment,row.sourceIds[0],row.targetIds[0]]);
    const prev = last.get(key);
    if (prev?.rows[0].op === "Assign" && row.op === "Revoke"
        && prev.sourceMoment > ev.moment && prev.sourceMoment < ev.sourceMoment) {
      prev.monthOnly = ev.monthOnly = true;
    }
    last.set(key,ev);
  }
  return rules;
}

// 逐日可证且首尾相接的移交只保留月前、月后的持有状态。不能合成一条不存在的直达边。
function foldDutyTransfers(transitions, ruleEvents) {
  const groups = new Map();
  for (const tr of transitions) {
    if (tr.shape !== "duty" || tr.dutyId == null) continue;
    const key = JSON.stringify([tr.moment,tr.dutyId]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(tr);
  }
  const folded = new Set(), monthTransfers = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a,b) => a.sourceMoment-b.sourceMoment);
    if (group.some((tr,i) => tr.sourceMoment === tr.moment || (i > 0 &&
      (group[i-1].sourceMoment >= tr.sourceMoment || group[i-1].targetEntity !== tr.sourceEntity)))) continue;
    monthTransfers.push(group);
    for (const tr of group) {
      folded.add(tr);
      for (const ev of ruleEvents) {
        if (ev.code === 15 && ev.rule.variant === "transfer" && ev.sourceMoment === tr.sourceMoment
          && ev.rows.some(r => r.targetIds.includes(tr.dutyId) &&
            ((tr.eventId != null && tr.eventId === ev.eventId) || tr.linkIds.includes(r.relationId)))) ev.monthOnly = true;
      }
    }
  }
  return { monthTransfers, transitions:transitions.filter(tr => !folded.has(tr)) };
}

// 先按原始日期完成证据、先后与存续判定，再为绘制生成月级副本。
export function projectTrackMonths(tm, raw = null) {
  const labels = new Map();
  const note = t => {
    if (!Number.isFinite(t)) return;
    const label = withoutDay(tm.labelOf(t));
    if (/^\d+\.闰?\d+$/.test(label)) labels.set(monthAnchor(t),label);
  };
  const lineages = new Map();
  const brief = [];
  const monthDetails = [];
  const ruleEvents = raw ? projectRules(tm.ruleEvents) : tm.ruleEvents.map(dated);
  const eventsByMonth = new Map();
  const trackEvent = (e, entityId, channel) => {
    if (!Number.isFinite(e.moment) || e.moment < tm.range[0] || e.moment > tm.range[1]) return;
    const moment = monthAnchor(e.moment);
    if (!eventsByMonth.has(moment)) eventsByMonth.set(moment,[]);
    eventsByMonth.get(moment).push({ moment, sourceMoment:e.moment, entityId, channel, record:e });
  };
  const orgs = new Map([...(raw?.externalParents || []), ...(raw?.orgs || []), ...(raw?.allOrgs || [])].map(o => [o.id,o]));
  // 仅收录原有正长度、投影后归零的区间。保留原记录，不能从月末状态倒推月中情况。
  const collapsed = s => Number.isFinite(s.start) && s.end > s.start && monthAnchor(s.start) === monthAnchor(s.end)
    && s.end > tm.range[0] && s.start < tm.range[1] && !s.displayOnly;
  const detail = (s, entityId, channel, text, record = s) => {
    note(s.start); note(s.end);
    monthDetails.push({ moment:monthAnchor(s.start), sourceMoment:s.start, sourceEnd:s.end, entityId, channel, text, record });
  };
  for (const [id,lin] of tm.lineages) {
    const segments = [];
    for (const s of lin.segments) {
      note(s.start); note(s.end);
      const p = span(s);
      if (!s.stub && !hasLength(p)) {
        const knownMonth = labels.has(p.start);
        if (raw && collapsed(s)) {
          const parents = s.parentEntityIds.map(tm.titleOf);
          const records = orgs.get(s.entityId)?.intervals?.filter(i => !i.displayOnly && i.start === s.rawStart && i.end === s.rawEnd);
          detail(s, s.entityId, null, s.label + (parents.length ? " · 上级：" + parents.join("、") : " · 机构区间"),
            records?.length === 1 ? records[0] : s);
        }
        if (((s.startAttested && s.endAttested) || knownMonth) && !lin.segments.some(other =>
          other !== s && other.entityId === s.entityId && (other.end === s.start || other.start === s.end))) {
          brief.push({ moment:raw ? s.start : p.start, text:s.label + "（月内起止）", type:"interval" });
        }
        continue;
      }
      p.existence = (s.existence || []).map(span).filter(hasLength);
      segments.push(p);
    }
    const recordedDutyIds = new Set();
    if (raw) for (const entityId of lin.members) {
      for (const e of orgs.get(entityId)?.events || []) trackEvent(e,entityId,null);
      const inDutyScope = !tm.dutyScopeIds || tm.dutyScopeIds.has(id);
      if (inDutyScope) {
        const duties = orgs.get(entityId)?.duties ?? lin.duties.filter(d => d.entityId === entityId);
        for (const d of duties) {
          if (!d.displayOnly && (Number.isFinite(d.start) || Number.isFinite(d.end))) {
            recordedDutyIds.add(d.dutyId ?? d.duty_id ?? d.id ?? null);
          }
          if (collapsed(d) && (d.text || d.label)) {
            detail(d, entityId, "duty", tm.titleOf(entityId) + " · 职事：" + (d.text || d.label));
          }
        }
      }
    }
    lineages.set(id, {...lin,segments,recordedDutyIds,duties:lin.duties.map(span).filter(hasLength)});
  }
  const focusContext = projectContext(tm.focusContext, s => {
    if (!raw || !collapsed(s)) return;
    const record = orgs.get(s.entityId)?.intervals?.find(i => !i.displayOnly && i.start === s.start && i.end === s.end);
    detail(s, s.entityId, null, s.label + " · 月内起止", record ?? s);
  }, note);
  if (raw) for (const item of tm.staff) for (const s of item.spans) if (collapsed(s)) {
    const quota = s.quota == null || s.quota === "" ? "" : " · " + s.quota + "员";
    detail(s, item.org, "staff", tm.titleOf(item.org) + " · 编制：" + item.title + quota,
      {...s, official:item.official, title:item.title, staffId:item.id});
  }
  const shortMonths = new Set(monthDetails.map(d => d.moment));
  const byLink = new Map((raw?.allLinks || raw?.links || []).map(link => [link.id,link]));
  if (raw) for (const tr of tm.transitions) {
    if (!["duty","duty_shared"].includes(tr.shape)) continue;
    for (const id of tr.linkIds) {
      if (id == null || String(id).startsWith("atomic:")) continue;
      const link = byLink.get(id);
      const evidenceKey = link?.evidenceKey ?? "R" + id;
      const relation = raw.relationEvidence?.[evidenceKey];
      const verb = tr.shape === "duty" ? "移交" : "共掌";
      const event = [tm.titleOf(tr.sourceEntity),verb,tm.titleOf(tr.targetEntity),tr.dutyName].filter(Boolean).join(" · ");
      trackEvent({...tr, event, evidenceKey, citations:relation?.citations ?? link?.citations ?? link?.quotes},
        tr.sourceEntity,"duty");
    }
  }
  if (raw) for (const ev of ruleEvents) {
    const ids = [...hostIdsForEvent(ev, raw)].filter(id => orgs.has(id));
    const entityId = ids.includes(tm.primaryRootId) ? tm.primaryRootId : ids.length === 1 ? ids[0] : null;
    trackEvent({...ev,moment:ev.sourceMoment},entityId,ev.rule.channel);
  }
  for (const [moment,events] of eventsByMonth) {
    const times = new Set(events.map(e => e.sourceMoment));
    if (!shortMonths.has(moment) && times.size < 2) continue;
    for (const e of events) {
      const r = e.record;
      if (!r.rule && !r.event && r.id == null) continue;
      note(e.sourceMoment);
      const unordered = times.size > 1 && e.sourceMoment === moment;
      monthDetails.push({...e, unordered, text:r.rule ? null : r.linkIds ? r.event : tm.titleOf(e.entityId) + " · " + (r.event || r.type || "记载")});
    }
  }
  monthDetails.sort((a,b) => a.sourceMoment - b.sourceMoment);
  for (const list of [tm.transitions, tm.calloutEvents, tm.ruleEvents]) for (const e of list) note(e.moment);
  const labelOf = t => labels.get(monthAnchor(t)) ?? withoutDay(tm.labelOf(t));
  const tickLabelOf = t => labels.get(monthAnchor(t)) ?? withoutDay(tm.tickLabelOf(t));
  const caption = e => ({...dated(e), label:labelOf(e.moment)});
  const range = tm.range.map(monthAnchor);
  if (range[1] <= range[0]) range[1] = Math.floor(range[0]) + 1;
  const boundaryLabelOf = t => t === range[1] && t === FULL_SONG[1] + 1 ? "宋末" : labelOf(t);
  return {
    ...tm, range, lineages, focusContext, labelOf, tickLabelOf, boundaryLabelOf, monthDetails,
    ...(raw ? foldDutyTransfers(tm.transitions.map(caption),ruleEvents) : {transitions:tm.transitions.map(caption)}),
    ruleEvents,
    sharedFrames:tm.sharedFrames.map(p => ({...p,event:dated(p.event)})),
    staff:tm.staff.map(s => ({...s,spans:s.spans.map(span).filter(hasLength)})).filter(s => s.spans.length),
    calloutEvents:[...tm.calloutEvents,...brief].sort((a,b) => a.moment-b.moment).map(caption),
  };
}
