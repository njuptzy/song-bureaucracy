/**
 * 机构沿革单体详图 · 第 ①② 层：状态时间片与跨轨流转编译器（纯数据，不含任何图形或坐标）。
 *
 * 三层清晰建模核心：
 * 1. 谱系（Lineage）：仅由「机构改名（细类 22）」串起且时间互不重叠的延续主体；
 * 2. 稳态时间片状态 S(L, I_k) = (life, name, parent, content)：
 *    - life ∈ { live, hiatus(暂罢空窗), dead }
 *    - name = 当前阶段机构称谓
 *    - parent = 当前阶段直接上级谱系（container）
 *    - content = 职事集与官职集
 * 3. 跨轨流转 Flow(L1@t_k^- → L2@t_k^+, shape)：仅在事件分界时刻 t_k 连接两条不同谱系，绝不篡改目标谱系后续高度。
 */

import { MOMENT_EPS, PORT_CONTINUATION_SHAPES, isStructural as isStructuralTransition } from "./transition_semantics.js";
import { monthAnchor } from "./month_projection.js";
import { collectRuleEvents, hostIdsForEvent } from "./rule_events.js";
import { isOfficeDutyCode, resolveEvolutionRule } from "../evolution_rules.js";
import { DEFAULT_FOCUS_CONTEXT_THRESHOLD, partitionFocusContext } from "./focus_context.js";

// EPS_T 仅供旧布局兼容。快照中相邻两日仅相差 1 / (26 × 32) 年。
export const EPS_T = 0.02;
export { MOMENT_EPS };
const sameMoment = (a, b) => Math.abs(a - b) <= MOMENT_EPS;
const byId = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });
const uncertainTime = (status) => ["anchored", "bounded", "inferred", "unattested", "undated", "unresolved", "range"].includes(status);

const KIND_ALIAS = {
  rename: "rename",
  incorporate: "merge",
  merge: "merge_synth",
  split: "split",
  branch: "split",
  reorganize: "reorganize",
  convert: "reorganize",
  duty_transfer: "duty_transfer",
  attach: "attach",
  detach: "detach",
  reparent: "reparent",
};

/** 关系的语义类型：优先结构化细类编码，其次后端语义分类。 */
export function linkKind(link) {
  const rule = resolveEvolutionRule(link);
  if (rule) return rule.kind;
  return KIND_ALIAS[link?.semanticKind] || KIND_ALIAS[link?.kind] || "other";
}

const momentOf = (link) => [link?.moment, link?.displayMoment, link?.targetMoment, link?.sourceMoment].find(Number.isFinite) ?? null;

/** 年内小数只用于排序。没有纪年证据时不按公历月份倒推日期。 */
export function createMomentLabeler(orgs = [], links = [], relationEvidence = {}, start = null) {
  const byKey = new Map();
  const startRanges = new Set();
  // 标尺旧实现对断点取四位小数，宋历日槽之间的间隔大于 0.001 年。
  const keyOf = (moment) => moment.toFixed(4);
  const put = (moment, date) => {
    if (!Number.isFinite(moment)) return;
    const key = keyOf(moment);
    const year = Math.floor(moment + MOMENT_EPS);
    const source = date?.sourceTime ?? date;
    const month = Number(date?.month ?? source?.month), day = Number(date?.day ?? source?.day);
    const leap = date?.leap || date?.is_leap_month || source?.is_leap_month;
    const uncertain = uncertainTime(source?.time_type) || uncertainTime(date?.timeBasis?.status);
    const hasRange = uncertain && Number.isFinite(source?.year_start) && source.year_end > source.year_start;
    const hasMonth = month >= 1 && month <= 12 && !uncertain;
    const hasDay = hasMonth && day >= 1 && day <= 30;
    const label = hasMonth ? `${year}.${leap ? "闰" : ""}${month}${hasDay ? "." + day : ""}`
      : hasRange ? `${source.year_start}–${source.year_end}` : uncertain ? `约${year}` : String(year);
    const rank = hasDay ? 4 : hasMonth ? 3 : !uncertain ? 2 : hasRange ? 1 : 0;
    const old = byKey.get(key);
    if (hasRange && source.year_start === start) startRanges.add(label);
    if (!old || rank > old.rank || (rank === old.rank && label < old.label)) byKey.set(key, { rank, label, hasRange });
  };
  for (const org of orgs) for (const ev of org.events || []) put(ev.moment, ev);
  for (const link of [...links, ...Object.values(relationEvidence || {})]) {
    for (const side of ["source", "target"]) {
      const date = link[side + "Time"];
      const moment = link[side + "Moment"] ?? link.timeBasis?.[side + "Moment"];
      if (date && typeof date === "object") put(moment ?? momentOf(link), date);
    }
  }
  const labelOf = (moment) => {
    if (!Number.isFinite(moment)) return "";
    return byKey.get(keyOf(moment))?.label ?? String(Math.floor(moment + MOMENT_EPS));
  };
  // 时间标尺显示坐标，区间在证实的范围起点标一次；事件详情始终保留原区间。
  labelOf.tick = (moment) => {
    const known = byKey.get(keyOf(moment));
    if (moment === start && startRanges.size === 1 && !known) return [...startRanges][0];
    if (known?.hasRange && startRanges.has(known.label) && startRanges.size === 1) return String(Math.floor(moment + MOMENT_EPS));
    return labelOf(moment);
  };
  return labelOf;
}

/** 只有来源事件标识才能把不同的记录归并。旧载荷按单条出处保留。 */
export function groupEvents(links = []) {
  const events = new Map();
  for (const link of links) {
    const moment = momentOf(link);
    if (moment == null) continue;
    const eventId = link.eventId ?? link.event_id ?? null;
    const key = eventId == null ? link : `event:${eventId}`;
    if (!events.has(key)) events.set(key, { eventId, moment, links: [], entities: new Set() });
    const group = events.get(key);
    group.links.push(link);
    group.entities.add(link.source);
    group.entities.add(link.target);
  }
  return [...events.values()].sort((a, b) => a.moment - b.moment);
}

const realIntervals = (org) => (org?.intervals || []).filter((span) => !span.displayOnly && span.end > span.start + 1e-6);

/**
 * 状态一致性补全：
 * 1. 若实体在某区间结束后仍有明确「复置（restore/activate）」事件（如熙宁八年并入、数月后复置杂卖场），
 *    补全复置后的实存段，使两段之间自然形成「暂罢空窗（hiatus）」双虚线桥，绝不静默丢弃复置段；
 * 2. 后续见存或罢废不足以证明中间连续存续，更不能据此延续旧隶属。
 */
const TERMINAL_LINK_KINDS = new Set(["merge", "merge_synth", "split_whole", "reorganize"]);

// 只生成缺少关系原文时的图注。分拆必须同源、合成必须同归，不能按日期或名称合组。
function describeTransformations(transitions, titleOf, continuesAt) {
  const groups = new Map();
  for (const tr of transitions) {
    if (tr.text || !["reorganize", "split", "split_whole", "merge", "merge_synth"].includes(tr.kind)) continue;
    const merge = tr.kind === "merge" || tr.kind === "merge_synth";
    const common = merge ? tr.targetEntity : tr.sourceEntity;
    const key = tr.eventId == null ? tr.key : JSON.stringify([tr.eventId, tr.moment, tr.kind, common]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tr);
  }
  for (const [key, group] of groups) {
    const tr = group[0];
    const names = field => [...new Set(group.map(row => row[field]))].sort(byId).map(titleOf).join("、");
    const from = names("sourceEntity"), to = names("targetEntity");
    let text;
    switch (tr.kind) {
      case "reorganize": text = `${from}改置为${to}`; break;
      case "split":
        text = `${from}分出${to}` + (continuesAt(tr.source, tr.moment) ? `，${from}续存` : "");
        break;
      case "split_whole":
        text = group.length > 1 ? `${from}整体拆分为${to}` : `${from}整体拆分，分设${to}`;
        break;
      case "merge":
        text = `${from}并入${to}` + (continuesAt(tr.target, tr.moment) ? `，${to}续存` : "");
        break;
      case "merge_synth":
        text = group.length > 1 ? `${from}合成新机构${to}` : `${from}参与合成新机构${to}`;
        break;
    }
    for (const row of group) {
      row.text = text;
      row.captionKey = key;
    }
  }
}

function consistentSpans(org, r1, links = []) {
  const spans = realIntervals(org).map((s) => ({ ...s }));
  if (!spans.length) return spans;
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  // 已物化的区间来自和层级、编制共用的截面；缺口由检核器提示，绘制阶段不再补段。
  if (Array.isArray(org.existence)) return spans;
  const evs = [...(org?.events || [])].filter((e) => Number.isFinite(e.moment)).sort((a, b) => a.moment - b.moment || byId(a.id, b.id));
  if (!evs.length && !links.length) return spans;

  const earliestTerminalLinkAfter = (tAfter) => {
    let best = null;
    for (const link of links) {
      if (link.source !== org.id) continue;
      const k = linkKind(link);
      if (!TERMINAL_LINK_KINDS.has(k)) continue;
      const m = momentOf(link);
      if (!Number.isFinite(m) || m <= tAfter + MOMENT_EPS) continue;
      if (!best || m < best.moment) best = { moment: m, kind: k };
    }
    return best;
  };

  const last = spans.at(-1);
  // 1) 同实体暂罢/并入后的「复置」段恢复（止点同时检查后续 deactivate 事件与出向终止演化边，避免复置段越过后续并入/合成/改置）
  // 同刻设废的先后未载，不位移事件，也不补出未经证实的复置区间。
  const restoreEv = evs.find((e) => (e.type === "restore" || (e.effect === "activate" && /复置|复立|复设|恢复/.test(e.event || "")))
    && e.moment > last.end + MOMENT_EPS && e.moment < r1);
  if (restoreEv) {
    const resStart = restoreEv.moment;
    const laterStop = evs.find((e) => e.effect === "deactivate" && e.moment > restoreEv.moment + MOMENT_EPS);
    const laterLink = earliestTerminalLinkAfter(resStart);
    let resEnd = r1;
    let exitKind = null;
    if (laterStop && (!laterLink || laterStop.moment <= laterLink.moment)) {
      resEnd = laterStop.moment;
      exitKind = laterStop.type || "abolish";
    } else if (laterLink) {
      resEnd = laterLink.moment;
      exitKind = laterLink.kind;
    }
    if (resEnd > resStart + MOMENT_EPS && !spans.some((s) => s.end > resStart + MOMENT_EPS)) {
      spans.push({
        start: resStart,
        end: resEnd,
        parents: [],
        startAttested: true,
        startTemporalStatus: restoreEv.timeBasis?.status,
        restored: true,
        restoreText: restoreEv.event || "复置",
        restoreTime: restoreEv.time || "",
        exit: exitKind ? { semanticKind: exitKind } : null,
      });
    }
    return spans;
  }

  return spans;
}

function dutyItemsOf(org) {
  const items = [];
  for (const d of org?.duties || []) {
    const txt = String(d?.text || d?.label || "").trim();
    if (!txt) continue;
    const start = Number.isFinite(d?.start) ? Number(d.start) : null;
    const end = Number.isFinite(d?.end) ? Number(d.end) : null;
    if (!items.some((it) => it.label === txt && it.start === start && it.end === end)) {
      items.push({
        label: txt,
        dutyId: d?.dutyId ?? null,
        dutyAssignmentId: d?.dutyAssignmentId ?? null,
        eventId: d?.eventId ?? null,
        summary: d?.summary || "",
        citations: Array.isArray(d?.citations) ? d.citations : [],
        start,
        end,
        rawTime: d?.rawTime || "",
        timeType: d?.timeType || "",
        yearStart: Number.isFinite(d?.yearStart) ? Number(d.yearStart) : null,
        yearEnd: Number.isFinite(d?.yearEnd) ? Number(d.yearEnd) : null,
      });
    }
  }
  for (const ev of [...(org?.events || []), ...(org?.undatedEvents || []), ...(org?.outsideRangeEvents || [])]) {
    const match = String(ev?.event || "").match(/^职掌见存[：:]\s*(.+)$/);
    const txt = match ? match[1].trim() : "";
    if (txt && !items.some((it) => it.label === txt)) items.push({ label: txt, start: null, end: null, rawTime: ev?.time || "", timeType: "undated", yearStart: null, yearEnd: null });
  }
  return items;
}

/** 根据事件文本与类型推断 2026.11.24.md 规定的 8 类官方矢量微标类型。 */
export function classifyCalloutIcon(ev) {
  const t = String(ev?.type || "");
  const s = String(ev?.text || ev?.event || "");
  if (t === "restore" || /复置|复立|复为|复旧/.test(s)) return "restore";
  if (t === "establish" || /创置|始置|初置|设置|新置/.test(s)) return "establish";
  if (t === "abolish" || /^罢|废罢|省罢|裁撤/.test(s)) return "abolish";
  if (t === "incorporate" || t === "merge" || /并入|合并|合为/.test(s)) return "merge";
  if (t === "rename" || /改名|改称|易名|改为/.test(s)) return "rename";
  if (t === "affiliation_change" || /改隶|拨隶|拨归|归隶|直隶|脱离|统辖/.test(s)) return "reparent";
  if (/职事|职掌|主管|分掌|兼掌/.test(s)) return "duty";
  if (/员|监官|提举|勾当|主簿|判官|编制|置.*官/.test(s)) return "staff";
  return "rename";
}

/**
 * ② 状态轨道：把载荷转换为谱系 + 稳态段落 + 跨谱系 Flow。
 */
export function buildTrackModel(raw, {
  range,
  undatedList = [],
  includeSubtreeAuthority = false,
  selectedIds = new Set(),
  expandedDrawerIds = new Set(),
  drawerSubSeedIds = new Set(),
  expandedClusterKey = null,
  focusMode = "auto",
  showSubordinates = true,
  subordinateMode = "auto",
  clusterOverview = null,
  focusContextThreshold = DEFAULT_FOCUS_CONTEXT_THRESHOLD,
  expandAll = false,
} = {}) {
  const orgMap = new Map((raw?.orgs || []).map((org) => [org.id, org]));
  for (const org of raw?.allOrgs || []) orgMap.set(org.id, org);
  const orgs = [...orgMap.values()].sort((a, b) => byId(a.id, b.id));
  const externals = [...(raw?.externalParents || [])].sort((a, b) => byId(a.id, b.id));
  const links = [...(raw?.allLinks || raw?.links || [])].sort((a, b) =>
    (momentOf(a) ?? Infinity) - (momentOf(b) ?? Infinity) || byId(a.source, b.source) || byId(a.target, b.target) || byId(a.id, b.id));
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  const extById = new Map(externals.map((ext) => [ext.id, ext]));
  const titleOf = (id) => orgById.get(id)?.title || extById.get(id)?.title || raw?.entityTitles?.[id] || String(id);
  const caseMeta = raw?.meta?.case || {};
  const rootIds = [...new Set([...(caseMeta.rootIds || []), ...(caseMeta.rootIdentityIds || []), ...(raw?.roots || [])])]
    .filter((id) => orgById.has(id));
  const primaryRootId = rootIds[0] ?? orgs.find((org) => org.scopeRole === "root")?.id ?? null;
  let [r0, r1] = range || raw?.meta?.range || [960, 1280];
  const labelOf = createMomentLabeler([...orgs, ...externals], links, raw?.relationEvidence, r0);

  // ── 谱系：改名连成的、时间互不重叠的实体组（并查集）
  const parent = new Map();
  const find = (id) => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  const ensure = (id) => { if (!parent.has(id)) parent.set(id, id); };
  const spanCache = new Map();
  const spansOf = (id) => {
    if (spanCache.has(id)) return spanCache.get(id);
    const res = orgById.has(id)
      ? consistentSpans(orgById.get(id), r1, links)
      : (extById.get(id)?.intervals || []).filter((s) => s.end > s.start + 1e-6);
    spanCache.set(id, res);
    return res;
  };
  const overlaps = (a, b) => spansOf(a).some((sa) => spansOf(b).some((sb) => sa.start < sb.end - MOMENT_EPS && sb.start < sa.end - MOMENT_EPS));
  const membersOf = (rootKey) => [...parent.keys()].filter((id) => find(id) === rootKey);
  for (const org of orgs) ensure(org.id);
  for (const ext of externals) ensure(ext.id);
  const renameLinks = links.filter((link) => linkKind(link) === "rename" && link.source !== link.target && parent.has(link.source) && parent.has(link.target));
  for (const ext of externals) for (const rn of ext.renames || []) {
    if (parent.has(rn.fromId) && parent.has(rn.toId)) renameLinks.push({ source: rn.fromId, target: rn.toId, moment: rn.moment, kind: "rename" });
  }
  for (const link of renameLinks) {
    const a = find(link.source), b = find(link.target);
    if (a === b) continue;
    const clash = membersOf(a).some((x) => membersOf(b).some((y) => overlaps(x, y)));
    if (!clash) parent.set(b, a);
  }

  const rootKey = primaryRootId != null ? find(primaryRootId) : null;
  const lineages = new Map();
  for (const id of parent.keys()) {
    const key = find(id);
    if (!lineages.has(key)) lineages.set(key, { id: key, members: [], segments: [], duties: [], role: "peer" });
    lineages.get(key).members.push(id);
  }
  const lineageOf = (id) => (parent.has(id) ? lineages.get(find(id)) : null);

  // ── 段落：各成员实体的存续区间，按时间排序
  for (const lin of lineages.values()) {
    const isExternal = lin.members.every((id) => extById.has(id) && !orgById.has(id));
    lin.role = lin.id === rootKey ? "root" : isExternal ? "frame" : "peer";
    lin.isPureExternal = isExternal;
    for (const id of lin.members) {
      const org = orgById.get(id);
      const extObj = extById.get(id);
      const existenceList = org?.existence || extObj?.existence || [];
      for (const span of spansOf(id)) {
        const a = Math.max(r0, span.start), b = Math.min(r1, span.end);
        if (b <= a + 1e-6) continue;
        const initState = existenceList.find((ex) => ex.start <= a + MOMENT_EPS && ex.end > a + MOMENT_EPS)?.state;
        const clippedEnd = span.end > r1 + MOMENT_EPS;
        const parentEntityIds = [...new Set(span.parents || [])].sort(byId);
        const startEvent = org?.events?.find((e) => sameMoment(e.moment, a)
          && (e.type === "restore" || (e.effect === "activate" && /复置|复设|复立/.test(e.event || ""))));
        const unattestedExtStart = isExternal && span.startAttested !== true && !span.restored
          && (span.start > r0 + 1e-6 || (initState != null && initState !== "certain"));
        lin.segments.push({
          entityId: id,
          label: titleOf(id),
          start: a,
          end: b,
          rawStart: span.start,
          rawEnd: span.end,
          parentEntityIds,
          parentEntityId: parentEntityIds[0] ?? null,
          startAttested: span.startAttested === true,
          endAttested: !clippedEnd && span.endAttested === true,
          startTemporalStatus: span.startTemporalStatus,
          endTemporalStatus: span.endTemporalStatus,
          startBounded: span.startBounded || null,
          endBounded: !clippedEnd ? (span.endBounded || null) : null,
          startUncertain: uncertainTime(span.startTemporalStatus) || unattestedExtStart,
          endUncertain: !clippedEnd && uncertainTime(span.endTemporalStatus),
          restored: sameMoment(a, span.start) && (span.restored === true || Boolean(startEvent)),
          restoreText: span.restoreText || startEvent?.event || "",
          exitKind: clippedEnd ? null : (span.exit?.semanticKind || null),
          existence: existenceList,
        });
      }
      for (const item of dutyItemsOf(org)) {
        if (!lin.duties.some((d) => d.label === item.label && d.entityId === id && d.start === item.start && d.end === item.end)) {
          lin.duties.push({
            label: item.label,
            entityId: id,
            dutyId: item.dutyId ?? null,
            dutyAssignmentId: item.dutyAssignmentId ?? null,
            dutyAssignmentIds: Array.isArray(item.dutyAssignmentIds) ? [...item.dutyAssignmentIds] : (item.dutyAssignmentId != null ? [item.dutyAssignmentId] : []),
            atomicOpIds: Array.isArray(item.atomicOpIds) ? [...item.atomicOpIds] : [],
            eventId: item.eventId ?? null,
            eventIds: Array.isArray(item.eventIds) ? [...item.eventIds] : (item.eventId != null ? [item.eventId] : []),
            summary: item.summary || "",
            citations: Array.isArray(item.citations) ? item.citations : [],
            start: item.start,
            end: item.end,
            rawTime: item.rawTime || "",
            timeType: item.timeType || "",
            yearStart: item.yearStart ?? null,
            yearEnd: item.yearEnd ?? null,
            isShared: Boolean(item.isShared),
            category: item.category || "",
          });
        }
      }
    }
    lin.segments.sort((a, b) => a.start - b.start || a.end - b.end);
    const withSpans = new Set(lin.segments.map((seg) => seg.entityId));
    const membersWithDuties = new Set(lin.duties.filter((d) => withSpans.has(d.entityId)).map((d) => d.entityId));
    // 同一改名谱系内若部分更名阶段未单独重列静态职掌（如御药院→内药局「所余职事仍由内药局主管」），未定界常设职掌沿谱系连续贯通
    const promoteToLineage = withSpans.size > 1 && membersWithDuties.size > 0 && membersWithDuties.size < withSpans.size;
    const dedupDuties = [];
    for (const duty of lin.duties) {
      if (!withSpans.has(duty.entityId) || (promoteToLineage && duty.start == null && duty.end == null)) {
        duty.entityId = null;
      }
      if (!dedupDuties.some((d) => d.label === duty.label && d.entityId === duty.entityId && d.start === duty.start && d.end === duty.end)) {
        dedupDuties.push(duty);
      }
    }
    lin.duties = dedupDuties;
    const merged = [];
    for (const seg of lin.segments) {
      const last = merged.at(-1);
      if (last && last.entityId === seg.entityId
        && JSON.stringify(last.parentEntityIds) === JSON.stringify(seg.parentEntityIds)
        && !seg.restored && !last.exitKind && sameMoment(last.end, seg.start)) {
        last.end = Math.max(last.end, seg.end);
        last.rawEnd = seg.rawEnd;
        last.exitKind = seg.exitKind;
        last.endAttested = seg.endAttested;
        last.endUncertain = seg.endUncertain;
        last.endTemporalStatus = seg.endTemporalStatus;
        last.endBounded = seg.endBounded;
      } else {
        merged.push({ ...seg });
      }
    }
    lin.segments = merged;
  }

  // ── 无存续区间、但以改名接入本谱系的前身：在改名时刻前画一段「起止未载」短桩
  for (const lin of lineages.values()) {
    for (const link of renameLinks) {
      if (lineageOf(link.source) !== lin || lineageOf(link.target) !== lin) continue;
      const m = momentOf(link);
      if (!Number.isFinite(m) || m < r0 - 1e-6 || m > r1) continue;
      if (spansOf(link.source).length) continue;
      const covered = lin.segments.some((seg) => seg.start < m - MOMENT_EPS && seg.end > m - 2 * MOMENT_EPS);
      if (covered) continue;
      const successor = lin.segments.find((seg) => Math.abs(seg.start - m) < MOMENT_EPS);
      if (!successor) continue;
      if (lin.segments.some((seg) => seg.stub && seg.entityId === link.source)) continue;
      lin.segments.unshift({
        entityId: link.source, label: titleOf(link.source), start: m, end: m, stub: true,
        parentEntityId: null, startAttested: false, startUncertain: true, existence: [],
      });
    }
    lin.segments.sort((a, b) => a.start - b.start || (a.stub ? -1 : 0) - (b.stub ? -1 : 0));
  }

  // 只消除浮点误差。区间端点直接保留原始数值，不按可视距离聚类。
  const momentPool = [];
  for (const lin of lineages.values()) for (const seg of lin.segments) momentPool.push(seg.start, seg.end);
  for (const link of links) { const m = momentOf(link); if (m != null) momentPool.push(m); }
  const sortedMoments = [...new Set(momentPool.filter(Number.isFinite))].sort((a, b) => a - b);
  const snapMap = new Map();
  let clusterHead = null;
  for (const m of sortedMoments) {
    if (clusterHead == null || m - clusterHead > MOMENT_EPS) clusterHead = m;
    snapMap.set(m, clusterHead);
  }
  const snap = (m) => snapMap.get(m) ?? m;
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) { seg.start = snap(seg.start); seg.end = snap(seg.end); }
    lin.segments = lin.segments.filter((seg) => seg.stub || seg.end > seg.start + 1e-6);
  }

  // ── 统一隶属候选集与外部祖先索引（不在构建早期篡改参演机构 role，严格保障 V_frame = Anc* \ V_actor）
  const rootLin = rootKey != null ? lineages.get(rootKey) : null;
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) {
      const pls = (seg.parentEntityIds || (seg.parentEntityId != null ? [seg.parentEntityId] : []))
        .map((pid) => lineageOf(pid))
        .filter((pl) => pl && pl !== lin);
      const uniqueIds = [...new Set(pls.map((pl) => pl.id))];
      seg.rawContainers = uniqueIds;
      seg.containers = [...uniqueIds];
      seg.container = uniqueIds[0] ?? null;
    }
  }

  const nextParentIdsOfFrame = (frame) => {
    if (!frame) return [];
    const ids = new Set();
    for (const mid of frame.members) {
      for (const pid of extById.get(mid)?.parentIds || []) if (pid != null) ids.add(pid);
      const single = extById.get(mid)?.parentId;
      if (single != null) ids.add(single);
    }
    for (const s of frame.segments) {
      for (const pid of s.parentEntityIds || (s.parentEntityId != null ? [s.parentEntityId] : [])) if (pid != null) ids.add(pid);
    }
    return [...ids].map((pid) => lineageOf(pid)).filter((pl) => pl && pl !== rootLin && pl !== frame).map((pl) => pl.id);
  };

  // ── 跨谱系 Flow（严格遵守「主体无缝延续优先于终止」与「容器内嵌扩张 #06 不叠画跨轨流带 #05/#10」）
  const segAtSide = (lin, t, side) => lin?.segments.find((seg) => !seg.stub && (
    side === "before"
      ? seg.start < t - 1e-6 && seg.end >= t - MOMENT_EPS
      : seg.start <= t + MOMENT_EPS && seg.end > t + 1e-6
  )) || null;
  const continuesSeamless = (lin, m) => lin?.segments.some((seg) => !seg.stub && (
    (seg.start < m - MOMENT_EPS && seg.end > m + MOMENT_EPS)
    || (lin.segments.some((s1) => !s1.stub && Math.abs(s1.end - m) < MOMENT_EPS)
      && lin.segments.some((s2) => !s2.stub && Math.abs(s2.start - m) < MOMENT_EPS))
  ));
  const STRUCTURAL_FLOW_KINDS = new Set(["split", "split_whole", "merge", "merge_synth", "merge_partial"]);
  const events = groupEvents(links);
  const transitions = [];
  const seenTransition = new Set();
  for (const ev of events) {
    for (const link of ev.links) {
      const kind = linkKind(link);
      const src = lineageOf(link.source), tgt = lineageOf(link.target);
      if (!src || !tgt || src === tgt) continue;
      if (["rename", "attach", "detach", "reparent", "concurrent_control", "dual_parent", "control_unspecified"].includes(kind)) continue;
      const m = snap(momentOf(link));
      if (m < r0 - 1e-6 || m > r1 + 1e-6) continue;
      if (src.isPureExternal || tgt.isPureExternal) continue;
      if (kind === "split_sub") continue;
      const srcBefore = segAtSide(src, m, "before");
      const srcAfter = segAtSide(src, m, "after");
      const tgtBefore = segAtSide(tgt, m, "before");
      const tgtAfter = segAtSide(tgt, m, "after");
      if (STRUCTURAL_FLOW_KINDS.has(kind)) {
        // 目标在 m⁺ 直接内嵌于源容器内（#06 分设下属机构），或源在 m⁻ 本就内嵌于目标容器内且目标延续：由套框扩缩与内部起止帽表达，不叠画跨轨流带
        if (tgtAfter?.rawContainers?.includes(src.id)) continue;
        if (srcBefore?.rawContainers?.includes(tgt.id) && tgtAfter) continue;
      }
      // 若来源谱系在 m 处无缝延续且目标并非在 m 处新立（例如榷货务 1072.7 同刻改名为西务下界并划入既有市易务），不重复生成并入 Flow
      if (kind === "merge" && continuesSeamless(src, m) && (tgtBefore || srcAfter?.rawContainers?.includes(tgt.id))) continue;
      let shape = "connector";
      if (kind === "merge") shape = "merge_into";
      else if (kind === "merge_synth" || kind === "merge_partial" || kind === "split_whole") shape = kind;
      else if (kind === "split") shape = "split_out";
      else if (kind === "reorganize") shape = "reorganize";
      else if (kind === "duty_transfer" || kind === "office_duty_transfer") shape = "duty";
      else if (kind === "duty_shared" || kind === "office_duty_shared") shape = "duty_shared";
      const key = JSON.stringify([ev.eventId ?? link.id ?? link.evidenceKey, link.source, link.target, kind, link.subtypeCode, link.dutyId ?? link.duty_id ?? link.dutyName, m]);
      if (seenTransition.has(key)) {
        const prevTr = transitions.find((tr) => tr.key === key);
        if (prevTr) {
          if (link.id != null && !prevTr.linkIds.includes(link.id)) prevTr.linkIds.push(link.id);
          if (Array.isArray(link.atomicOpIds)) {
            for (const oid of link.atomicOpIds) if (!prevTr.atomicOpIds.includes(oid)) prevTr.atomicOpIds.push(oid);
          }
        }
        continue;
      }
      seenTransition.add(key);
      transitions.push({
        key, shape, kind, eventId: ev.eventId, moment: m, label: labelOf(m),
        source: src.id, target: tgt.id, sourceEntity: link.source, targetEntity: link.target,
        subtypeCode: Number(link.subtypeCode) || null,
        linkIds: link.id != null ? [link.id] : [],
        atomicOpIds: Array.isArray(link.atomicOpIds) ? [...link.atomicOpIds] : [],
        timeBasis: link.timeBasis || null,
        text: link.event || "",
        dutyId: link.dutyId ?? link.duty_id ?? null,
        dutyName: link.dutyName || "",
      });
    }
  }

  // ── 聚焦子图提取 V_I(v*) 与严格前景/背景角色划分 V_frame = Anc*(S_struct) \ V_actor
  const hasBody = (lin) => lin && lin.segments.some((seg) => !seg.stub);
  // 0) 焦点核心树：焦点自身及其全部递归下属 Desc*_{E_H}(v*)（绝不包含焦点外部祖先）
  const core = new Set(rootLin ? [rootLin.id] : []);
  let grew = true;
  while (grew) {
    grew = false;
    for (const lin of lineages.values()) {
      if (core.has(lin.id) || !hasBody(lin) || lin.isPureExternal) continue;
      if (lin.segments.some((seg) => !seg.stub && (seg.rawContainers || []).some((cid) => core.has(cid)))) {
        core.add(lin.id);
        grew = true;
      }
    }
  }
  const traceTerminalTrunk = (seedSet, { excludeSet = null } = {}) => {
    const fwd = new Set(seedSet);
    let fwdGrew = true;
    while (fwdGrew) {
      fwdGrew = false;
      for (const tr of transitions) {
        if (!PORT_CONTINUATION_SHAPES.has(tr.shape)) continue;
        const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
        if (!hasBody(src) || !hasBody(tgt) || tgt.isPureExternal) continue;
        if (excludeSet?.has(tr.target)) continue;
        if (fwd.has(tr.source) && !fwd.has(tr.target)) {
          fwd.add(tr.target);
          fwdGrew = true;
        }
      }
    }
    const bwd = new Set(seedSet);
    let bwdGrew = true;
    while (bwdGrew) {
      bwdGrew = false;
      for (const tr of transitions) {
        if (!PORT_CONTINUATION_SHAPES.has(tr.shape)) continue;
        const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
        if (!hasBody(src) || !hasBody(tgt) || src.isPureExternal) continue;
        if (excludeSet?.has(tr.source)) continue;
        if (bwd.has(tr.target) && !bwd.has(tr.source)) {
          bwd.add(tr.source);
          bwdGrew = true;
        }
      }
    }
    return new Set([...seedSet, ...fwd, ...bwd]);
  };
  // 1a) 焦点本体生命主干 T_self(v*)（不含下属机构，专供职事/编制通道与外部祖先上溯定界；
  //     即使焦点与自身下属之间存在拆分/改置边，也不把下属吸进本体主干，避免破坏下属抽屉与职事边界）
  const coreSubordinates = new Set([...core].filter((id) => !rootLin || id !== rootLin.id));
  const selfTrunk = traceTerminalTrunk(new Set(rootLin ? [rootLin.id] : []), { excludeSet: coreSubordinates });
  // 1b) 焦点结构树 T(v*) = T_self(v*) ∪ Desc*_{E_H}(v*)（含各级递归下属及其终结转化链）


  // 2) 演变 1 跳关联机构 S_struct 与本体演变集 S_self；多下级超阈值时执行原位 Focus + Context 划分
  // 仅对集体改置（reorganize）按 eventId 成组补齐，避免宽泛复式诏令（如 1003 三司诸案改置）把互不相干的平行合并串入单机构焦点
  const selfTrunkReorgEvents = new Set(
    transitions.filter((tr) => tr.shape === "reorganize" && tr.eventId != null && (selfTrunk.has(tr.source) || selfTrunk.has(tr.target)))
      .map((tr) => tr.eventId),
  );
  const selfStructural = new Set(selfTrunk);
  for (const tr of transitions) {
    if (!isStructuralTransition(tr)) continue;
    const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
    if (!hasBody(src) || !hasBody(tgt)) continue;
    if (selfTrunk.has(tr.source) || selfTrunk.has(tr.target) || (tr.shape === "reorganize" && tr.eventId != null && selfTrunkReorgEvents.has(tr.eventId))) {
      if (!src.isPureExternal) selfStructural.add(tr.source);
      if (!tgt.isPureExternal) selfStructural.add(tr.target);
    }
  }

  // 原位聚焦沿用母图的输入。未定年名录只接受当前主体的隶属证据，
  // 不用名录本身扩充历史上的在位机构。
  if (caseMeta.inCanvasFocus && undatedList?.length) {
    const isParent = id => rootLin != null && lineageOf(Number(id))?.id === rootLin.id;
    undatedList = undatedList.filter(org => {
      const item = orgById.get(org.id) ?? org;
      return !isParent(item.id) && (
        item.intervals?.some(span => span.parents?.some(isParent))
        || item.affiliationRecords?.some(rec => isParent(rec.parent))
      );
    });
  }
  const datedRules = collectRuleEvents(raw, [r0,r1]);
  // 跨机构改隶的来源和接收方属于同一次变化。只索引明确的接收操作，
  // 供辖属摘要使用；相邻区间或见存记录本身不产生新的改隶断言。
  for (const event of datedRules) {
    if (event.rule.kind !== "reparent") continue;
    for (const row of event.rows) {
      if (row.op !== "Attach") continue;
      for (const child of row.targetIds) {
        const lin = lineageOf(child);
        if (!lin) continue;
        lin.reaffiliations ??= [];
        for (const parent of row.sourceIds) {
          lin.reaffiliations.push({ child, parent, subtypeCode: event.code, targetMoment: event.moment });
        }
      }
    }
  }
  const focusContext = partitionFocusContext({
    lineages,
    transitions,
    orgById,
    rootLin,
    core,
    selfTrunk,
    selfStructural,
    selectedIds,
    expandedDrawerIds,
    drawerSubSeedIds,
    expandedClusterKey,
    focusMode,
    showSubordinates,
    subordinateMode,
    clusterOverview,
    undatedIds: new Set((undatedList || []).map((o) => Number(o.id))),
    undatedSubCount: (undatedList || []).length,
    threshold: focusContextThreshold,
    expandAll,
    titleOf,
  });

  const activeCore = focusContext.active
    ? new Set([
      ...[...selfTrunk].filter((id) => !focusContext.contextIds.has(id)),
      ...focusContext.focusSubIds,
    ])
    : core;
  const trunk = focusContext.active
    ? activeCore
    : traceTerminalTrunk(core);
  const authorityTrunk = includeSubtreeAuthority ? trunk : selfTrunk;

  const trunkReorgEvents = focusContext.active
    ? selfTrunkReorgEvents
    : new Set(
      transitions.filter((tr) => tr.shape === "reorganize" && tr.eventId != null && (trunk.has(tr.source) || trunk.has(tr.target)))
        .map((tr) => tr.eventId),
    );
  const ovTopo = focusContext.overviewTopologyExpansion || null;
  const ovRange = ovTopo?.hostRange || null;
  const structuralRelevant = new Set(trunk);
  for (const tr of transitions) {
    if (!isStructuralTransition(tr)) continue;
    const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
    if (!hasBody(src) || !hasBody(tgt)) continue;
    const touchesSelf = selfStructural.has(tr.source) || selfStructural.has(tr.target);
    // 概览态原位变化群/子抽屉展开（ovTopo）：严禁借宿外 1082 后演变边把外部后继（如 1086 户部粮料院、1127 左藏东库）拉入母机构总览
    if (ovRange && !touchesSelf && (tr.moment < ovRange[0] - 1.5 || tr.moment > ovRange[1] + 1.5)) continue;
    const allowedInOvTopo = (id) => trunk.has(id) || focusContext.peerHostOverrideByLin?.has(id);
    if ((ovTopo?.strictTrunkOnly || ovTopo?.isVirtualGroup) && !touchesSelf && (!allowedInOvTopo(tr.source) || !allowedInOvTopo(tr.target))) continue;
    if (trunk.has(tr.source) || trunk.has(tr.target) || (tr.shape === "reorganize" && tr.eventId != null && trunkReorgEvents.has(tr.eventId))) {
      if (!src.isPureExternal && (!focusContext.active || !focusContext.contextIds.has(tr.source))) {
        structuralRelevant.add(tr.source);
      }
      if (!tgt.isPureExternal && (!focusContext.active || !focusContext.contextIds.has(tr.target))) {
        structuralRelevant.add(tr.target);
      }
    }
  }

  // 3) 前景参演机构全集 V_actor = S_struct ∪ N^1_{E_D}(T_self(v*)) ∪ N^1_{E_S}(T_self(v*))
  // 子机构的职事与编制变化不在母机构沿革图展开（双击进入子机构自身沿革图查看）。
  const actorSet = new Set(structuralRelevant);
  // 收起辖属只隐藏纯下属。本体直接参与的职事、编制仍需要另一端。
  // 展开总览时则避免把已作为上下文绘制的机构再画一次。
  const isCollapsedCtx = (linId) => Boolean(focusContext.active && !focusContext.subordinatesHidden
    && focusContext.contextIds.has(linId));
  const retainedDutyTransitions = new Set();
  for (const tr of transitions) {
    if (isStructuralTransition(tr)) continue;
    if (isCollapsedCtx(tr.source) || isCollapsedCtx(tr.target)) continue;
    if (authorityTrunk.has(tr.source) || authorityTrunk.has(tr.target)) {
      retainedDutyTransitions.add(tr);
    }
  }
  // 同月同职事连续接力移交（如 1->2->3 月内折叠链）一并纳入，保证月级投影首尾证据完整
  let dutyChainGrew = true;
  while (dutyChainGrew) {
    dutyChainGrew = false;
    for (const tr of transitions) {
      if (isStructuralTransition(tr) || retainedDutyTransitions.has(tr) || tr.dutyId == null) continue;
      if (isCollapsedCtx(tr.source) || isCollapsedCtx(tr.target)) continue;
      const mAnchor = monthAnchor(tr.moment);
      for (const prev of retainedDutyTransitions) {
        if (prev.dutyId === tr.dutyId && monthAnchor(prev.moment) === mAnchor
          && (prev.targetEntity === tr.sourceEntity || prev.sourceEntity === tr.targetEntity)) {
          retainedDutyTransitions.add(tr);
          dutyChainGrew = true;
          break;
        }
      }
    }
  }
  const dutyScope = new Set(authorityTrunk);
  for (const tr of retainedDutyTransitions) {
    if (!lineages.get(tr.source)?.isPureExternal && !isCollapsedCtx(tr.source)) { actorSet.add(tr.source); dutyScope.add(tr.source); }
    if (!lineages.get(tr.target)?.isPureExternal && !isCollapsedCtx(tr.target)) { actorSet.add(tr.target); dutyScope.add(tr.target); }
  }
  const controlEndpoints = new Set();
  const staffScope = new Set(authorityTrunk);
  const isAuthorityChannel = (event) => event.rule?.channel === "duty" || event.rule?.channel === "staff";
  const inScope = (event) => {
    const hostLinIds = [...hostIdsForEvent(event, raw)].map((id) => lineageOf(id)?.id).filter((id) => id != null);
    if (focusContext.active && !(focusContext.subordinatesHidden && isAuthorityChannel(event))
      && hostLinIds.some((id) => focusContext.contextIds.has(id))) return false;
    const scopeSet = isAuthorityChannel(event) ? authorityTrunk : trunk;
    return hostLinIds.some((id) => scopeSet.has(id));
  };
  const undatedRules = collectRuleEvents(raw, [r0,r1], {undated:true}).filter(inScope);
  const ruleEvents = datedRules.filter((event) => {
    const participants = [...hostIdsForEvent(event, raw)].map(lineageOf).filter(Boolean);
    if (!inScope(event)) return false;
    if (event.code === 13) {
      // 显式多头统属/兼管的次端点要留作连线锚点，不改变单值嵌套父指针。
      for (const lin of participants) if (hasBody(lin)) controlEndpoints.add(lin.id);
    }
    if (isAuthorityChannel(event)) {
      for (const lin of participants) {
        if (!lin.isPureExternal && hasBody(lin)) {
          actorSet.add(lin.id);
          if (event.rule?.channel === "duty") dutyScope.add(lin.id);
          if (event.rule?.channel === "staff" || isOfficeDutyCode(event.code)) staffScope.add(lin.id);
        }
      }
    }
    return true;
  });

  // 已显示的兼领对端也需要其官职起止，不能据此再扩张一跳。
  const retained = new Set(ruleEvents);
  // 双正式统属只投影一次。两个同级父框的上下位置与当前聚焦机构无关。
  const shared = [];
  for (const event of ruleEvents) {
    if (event.rule?.kind !== "dual_parent" || !event.rows.every(row => row.op === "Attach")) continue;
    const ids = field => [...new Set(event.rows.flatMap(row => row[field]).map(id => lineageOf(id)?.id))];
    const parents = ids("sourceIds").sort(byId), children = ids("targetIds");
    if (parents.length !== 2 || children.length !== 1 || [...parents,...children].some(id => id == null)
      || parents.includes(children[0])) continue;
    shared.push({ event, parents, child: children[0] });
  }
  for (const event of datedRules) {
    if (retained.has(event) || ![18,19].includes(event.code)) continue;
    if (event.rows.some(row => row.sourceIds.some(id => staffScope.has(lineageOf(id)?.id)))) {
      ruleEvents.push(event);
    }
  }
  // 4) 仅对焦点本体演变集 S_self = T_self(v*) ∪ N^1_{E_T}(T_self(v*)) 全递归上溯外部祖先至 p_0
  // （子机构外并目标只保留 1 跳接收/来源机构本身，不再向上套出无关远房外框）
  const frameParentMap = new Map();
  const walkAncestorsToTop = (seedIds, targetSet) => {
    const queue = [...seedIds];
    const seen = new Set(seedIds);
    while (queue.length) {
      const key = queue.shift();
      const frame = lineages.get(key);
      if (!frame || !hasBody(frame)) continue;
      if (targetSet) targetSet.add(key);
      for (const nextKey of nextParentIdsOfFrame(frame)) {
        const next = lineages.get(nextKey);
        if (!next || next === rootLin || !hasBody(next)) continue;
        if (!frameParentMap.has(key) && !actorSet.has(nextKey)) frameParentMap.set(key, nextKey);
        if (!seen.has(nextKey)) {
          seen.add(nextKey);
          queue.push(nextKey);
        }
      }
    }
  };
  const allParentSeeds = new Set();
  for (const id of selfStructural) {
    const lin = lineages.get(id);
    if (!lin) continue;
    for (const seg of lin.segments) {
      for (const cid of seg.rawContainers || []) {
        const pLin = lineages.get(cid);
        if (pLin && pLin !== rootLin && hasBody(pLin)) allParentSeeds.add(cid);
      }
    }
  }
  // 焦点下属若跨期改隶（#12）至外部上级，仅对当前处于精画态的 activeCore 下属保留该 1 跳直属改隶上级本身；
  // 但处于大枢纽叠卡总览的原位变化群/子抽屉展开态（ovTopo）时，不拉出宿外外部上级框以免挤窄母机构总览横轴。
  const directReaffiliationFrames = new Set();
  if (!ovTopo) {
    for (const id of activeCore) {
      if (selfStructural.has(id)) continue;
      const lin = lineages.get(id);
      if (!lin) continue;
      for (const seg of lin.segments) {
        for (const cid of seg.rawContainers || []) {
          const pLin = lineages.get(cid);
          if (pLin && pLin !== rootLin && !core.has(cid) && hasBody(pLin)) directReaffiliationFrames.add(cid);
        }
      }
    }
  }
  if (focusContext.subordinatesHidden) {
    for (const id of actorSet) focusContext.contextIds.delete(id);
  }
  const relevant = new Set([...actorSet, ...controlEndpoints, ...directReaffiliationFrames]);
  walkAncestorsToTop(allParentSeeds, relevant);
  for (const id of [...lineages.keys()]) {
    if (id === rootLin?.id) continue;
    if (!relevant.has(id) || !hasBody(lineages.get(id))) lineages.delete(id);
  }
  if (ovRange) {
    const [ovMin, ovMax] = ovRange;
    for (const [id, lin] of [...lineages.entries()]) {
      if (id === rootLin?.id || selfStructural.has(id)) continue;
      const clipped = [];
      for (const seg of lin.segments) {
        if (seg.stub) continue;
        if (seg.end <= ovMin + 1e-6 || seg.start >= ovMax - 1e-6) continue;
        const nextStart = Math.max(seg.start, ovMin);
        const nextEnd = Math.min(seg.end, ovMax);
        if (nextEnd <= nextStart + 1e-6) continue;
        clipped.push({
          ...seg,
          start: nextStart,
          end: nextEnd,
          entryKind: nextStart > seg.start + 1e-6 ? null : seg.entryKind,
          restored: nextStart > seg.start + 1e-6 ? false : seg.restored,
          exitKind: nextEnd < seg.end - 1e-6 ? null : seg.exitKind,
        });
      }
      if (!clipped.length) {
        lineages.delete(id);
      } else {
        lin.segments = clipped;
      }
    }
  }

  // 严格按集合差集 V_frame = V_I \ V_actor 赋予角色：参演机构一律保持 root/peer，仅纯外部祖先为 frame
  for (const lin of lineages.values()) {
    if (lin === rootLin) lin.role = "root";
    else if (actorSet.has(lin.id)) lin.role = "peer";
    else lin.role = "frame";
  }

  // ── 5) 导出子图诱导隶属 E_H|_{V_I} 与单值容器树父函数投影 p(L, S_k)
  // 任何两端均在 V_I(v*) 内的隶属边（含 E_D/E_S 对端指向已在图上级框的隶属，如尚药局→殿中省）均予以保留；
  // 同期多头统属按「长程连续覆盖 → 焦点核心优先 → 更具体直属上级优先」投影为单值无环父指针。
  const hostSpansById = new Map();
  for (const [id, lin] of lineages) {
    hostSpansById.set(id, lin.segments.filter((s) => !s.stub && s.end > s.start + 1e-6));
  }
  const isHostAliveAt = (cid, mid) => (hostSpansById.get(cid) || []).some((hs) => hs.start <= mid && mid <= hs.end);
  // 统计每个候选上级对某谱系的总覆盖时长，用于在多头统属时稳定选出主统属上级（避免因短期兼领频繁跳轨）
  const parentCoverageOn = (lin, cid) => {
    let total = 0;
    for (const seg of lin.segments) {
      if (seg.stub || !(seg.rawContainers || []).includes(cid)) continue;
      for (const hs of hostSpansById.get(cid) || []) {
        const a = Math.max(seg.start, hs.start), b = Math.min(seg.end, hs.end);
        if (b > a) total += b - a;
      }
    }
    return total;
  };
  const isAncestorCandidateOf = (ancId, descId, mid, seen = new Set()) => {
    if (ancId === descId) return true;
    if (seen.has(descId)) return false;
    seen.add(descId);
    // frameParentMap 汇总全期可达性，不能当作某一时期的实际隶属。
    const dSeg = hostSpansById.get(descId)?.find((s) => s.start <= mid && mid < s.end);
    const cands = dSeg?.rawContainers || [];
    return cands.some((pid) => pid != null && lineages.has(pid) && isHostAliveAt(pid, mid) && isAncestorCandidateOf(ancId, pid, mid, seen));
  };

  for (const lin of lineages.values()) {
    const covCache = new Map();
    const covOf = (cid) => {
      if (!covCache.has(cid)) covCache.set(cid, parentCoverageOn(lin, cid));
      return covCache.get(cid);
    };
    const sliced = [];
    let prevChosen = null;
    for (const seg of lin.segments) {
      if (seg.stub) {
        sliced.push({ ...seg, containers: [], externalParentIds: [], externalParentId: null, container: null });
        continue;
      }
      const inGraphParents = (seg.rawContainers || []).filter((cid) => cid !== lin.id && lineages.has(cid));
      const preferredFocusHostId = focusContext.peerHostOverrideByLin?.get(lin.id) ?? rootLin?.id ?? null;
      const canHostInFocusBay = Boolean(
        focusContext.active
        && focusContext.hasSubFocus
        && preferredFocusHostId != null
        && lineages.has(preferredFocusHostId)
        && lin.id !== preferredFocusHostId
        && lin.role !== "frame"
        && !selfTrunk.has(lin.id)
        && !(raw?.atomicOperations || []).some(
          (op) => Number(op.subtypeCode) === 11 && op.op === "Detach" && (op.targetIds || []).includes(seg.entityId),
        ),
      );
      if (!inGraphParents.length && !canHostInFocusBay) {
        sliced.push({ ...seg, containers: [], externalParentIds: [], externalParentId: null, container: null });
        prevChosen = null;
        continue;
      }
      const pts = new Set([seg.start, seg.end]);
      // 祖先改隶也可能改变两个候选父框的相对层级；Focus Bay 原位收拢无上级关联邻轨时同步对齐目标抽屉/母框边界。
      const ancestors = new Set(inGraphParents);
      if (canHostInFocusBay) {
        ancestors.add(preferredFocusHostId);
        if (rootLin) ancestors.add(rootLin.id);
      }
      for (const cid of ancestors) {
        for (const hs of hostSpansById.get(cid) || []) {
          if (hs.end <= seg.start || hs.start >= seg.end) continue;
          if (hs.start > seg.start) pts.add(hs.start);
          if (hs.end < seg.end) pts.add(hs.end);
          for (const ancestor of hs.rawContainers) ancestors.add(ancestor);
        }
      }
      const bounds = [...pts].sort((a, b) => a - b);
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const a = bounds[i], b = bounds[i + 1];
        if (b - a <= 1e-6) continue;
        const mid = (a + b) / 2;
        const alive = inGraphParents.filter((cid) => isHostAliveAt(cid, mid) && !isAncestorCandidateOf(lin.id, cid, mid));
        const explicitHostOverride = focusContext.peerHostOverrideByLin?.get(lin.id) ?? null;
        let chosen = null;
        if (explicitHostOverride != null && alive.includes(explicitHostOverride)) {
          chosen = explicitHostOverride;
        } else if (alive.length === 1) {
          chosen = alive[0];
        } else if (alive.length > 1) {
          // 若两个候选本身存在上下级关系（如同时列出尚书省与尚书省户部），优先取更具体的下层直属上级
          const mostSpecific = alive.filter((cid) => !alive.some((other) => other !== cid && isAncestorCandidateOf(cid, other, mid)));
          const pool = mostSpecific.length ? mostSpecific : alive;
          pool.sort((c1, c2) => {
            const focus1 = Number(c1 === rootLin?.id) * 3 + Number(core.has(c1)) * 2 + Number(actorSet.has(c1));
            const focus2 = Number(c2 === rootLin?.id) * 3 + Number(core.has(c2)) * 2 + Number(actorSet.has(c2));
            if (focus1 !== focus2) return focus2 - focus1;
            const dCov = covOf(c2) - covOf(c1);
            if (Math.abs(dCov) > 0.5) return dCov;
            if (prevChosen != null && (c1 === prevChosen) !== (c2 === prevChosen)) return c1 === prevChosen ? -1 : 1;
            return byId(c1, c2);
          });
          const pair = shared.find(p => p.child === lin.id && p.event.moment <= mid
            && pool.length === 2 && p.parents.every(id => pool.includes(id)));
          chosen = pair?.parents[0] ?? pool[0];
        }
        prevChosen = chosen;
        let focusBayPeer = false;
        if (chosen == null && canHostInFocusBay) {
          if (isHostAliveAt(preferredFocusHostId, mid)) {
            chosen = preferredFocusHostId;
            focusBayPeer = true;
          } else if (rootLin && isHostAliveAt(rootLin.id, mid)) {
            chosen = rootLin.id;
            focusBayPeer = true;
          }
        }
        const extIds = alive.filter((cid) => lineages.get(cid)?.role === "frame");
        const last = sliced.at(-1);
        if (last && !last.stub && last.entityId === seg.entityId && last.container === chosen
          && Boolean(last.focusBayPeer) === focusBayPeer
          && last.rawContainers === seg.rawContainers && last.containers.length === alive.length
          && last.containers.every((id, idx) => id === alive[idx]) && sameMoment(last.end, a)) {
          last.end = b;
        } else {
          sliced.push({
            ...seg,
            start: a,
            end: b,
            containers: alive,
            externalParentIds: extIds,
            externalParentId: chosen != null && lineages.get(chosen)?.role === "frame" ? chosen : (extIds[0] ?? null),
            container: chosen,
            focusBayPeer,
            startUncertain: seg.startUncertain || focusBayPeer,
          });
        }
      }
    }
    lin.segments = sliced;
  }

  // ── 6) 剪除未被任何前景谱系实际引用的悬空空外部框（消灭无子带的 22px 幽灵青绿空条）
  const usedFrames = new Set([...controlEndpoints].filter((id) => lineages.get(id)?.role === "frame"));
  const frameQueue = [...usedFrames];
  for (const lin of lineages.values()) {
    if (lin.role === "frame") continue;
    for (const seg of lin.segments) {
      if (seg.container != null && lineages.get(seg.container)?.role === "frame" && !usedFrames.has(seg.container)) {
        usedFrames.add(seg.container);
        frameQueue.push(seg.container);
      }
    }
  }
  while (frameQueue.length) {
    const fid = frameQueue.shift();
    const fLin = lineages.get(fid);
    if (!fLin) continue;
    const upIds = new Set(fLin.segments.map((s) => s.container).filter((cid) => cid != null));
    for (const pid of upIds) {
      if (lineages.get(pid)?.role === "frame" && !usedFrames.has(pid)) {
        usedFrames.add(pid);
        frameQueue.push(pid);
      }
    }
  }
  for (const [id, lin] of [...lineages.entries()]) {
    if (!lin.segments.length || (lin.role === "frame" && !usedFrames.has(id))) {
      lineages.delete(id);
      frameParentMap.delete(id);
    }
  }
  for (const [k, v] of [...frameParentMap.entries()]) {
    if (!lineages.has(v)) frameParentMap.delete(k);
  }

  // 统一计算每个保留 frame 距顶层的深度（0 = 最顶层如三司/尚书省，1 = 次层如户部/盐铁部，以此类推）
  const depthFromTopMemo = new Map();
  const depthFromTop = (id, visiting = new Set()) => {
    if (depthFromTopMemo.has(id)) return depthFromTopMemo.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const lin = lineages.get(id);
    const pId = lin?.segments.find((s) => s.container != null && lineages.has(s.container))?.container ?? null;
    const d = (pId != null && pId !== id && lineages.has(pId)) ? depthFromTop(pId, visiting) + 1 : 0;
    visiting.delete(id);
    depthFromTopMemo.set(id, d);
    return d;
  };
  for (const lin of lineages.values()) {
    if (lin.role === "frame") {
      lin.frameDepth = depthFromTop(lin.id);
      lin.level = lin.frameDepth + 1;
    }
  }
  const liveTransitions = transitions.filter((tr) =>
    lineages.has(tr.source)
    && lineages.has(tr.target)
    && (!ovRange || selfStructural.has(tr.source) || selfStructural.has(tr.target)
      || (tr.moment >= ovRange[0] - 0.5 && tr.moment <= ovRange[1] + 0.5))
    && (isStructuralTransition(tr) || retainedDutyTransitions.has(tr)));
  const sharedFrames = shared.filter(({event,parents,child}) => lineages.get(child)?.segments.some(s =>
    s.start <= event.moment + 1e-6 && s.end > event.moment && s.container === parents[0]
    && s.containers?.length === 2 && parents.every(id => lineages.has(id) && s.containers.includes(id))));
  describeTransformations(liveTransitions, titleOf, (id, moment) => {
    const lin = lineages.get(id);
    return continuesSeamless(lin, moment) && !lin.segments.some(seg =>
      (sameMoment(seg.end, moment) && ["abolish", "deactivate", "remove", "lifecycle_end"].includes(seg.exitKind))
      || (sameMoment(seg.start, moment) && seg.restored));
  });

  // ── 事件注记（去重 + 补充关键并入/复置注记 + 8 类矢量微标分类）
  const calloutEvents = [];
  if (rootLin) {
    const rawCallouts = [];
    for (const {event,parents,child} of sharedFrames) {
      const atEvent = id => lineages.get(id).segments.find(s => s.start <= event.moment && s.end > event.moment)?.label;
      const names = parents.map(atEvent);
      if (!names.every(Boolean) || !atEvent(child)) continue;
      const label = labelOf(event.moment);
      rawCallouts.push({ moment:event.moment, label, time:label, type:"attach",
        text:names.join("、") + "共同统辖" + atEvent(child), captionKey:event.key });
    }
    for (const id of rootLin.members) {
      for (const ev of orgById.get(id)?.events || []) {
        if (!Number.isFinite(ev.moment) || ev.moment < r0 - 1e-6 || ev.moment > r1) continue;
        if (/^(职掌见存|编制隶属见存|上下级机构见存)/.test(ev.event || "")) continue;
        rawCallouts.push({ moment: snap(ev.moment), label: labelOf(ev.moment), text: ev.event || "", time: ev.time || "", type: ev.type || "" });
      }
    }
    for (const tr of liveTransitions) {
      if (tr.target === rootLin.id || tr.source === rootLin.id) {
        const from = titleOf(tr.sourceEntity), to = titleOf(tr.targetEntity);
        const duty = tr.dutyName ? `「${tr.dutyName}」` : "职事";
        const baseText = tr.text || (tr.shape === "duty" ? `${from}将${duty}移交${to}`
          : tr.shape === "duty_shared" ? `${from}与${to}共掌${duty}` : `${from} → ${to}`);
        rawCallouts.push({ moment: tr.moment, label: tr.label, text: baseText, time: tr.label, type: tr.kind, captionKey: tr.captionKey });
      }
    }
    rawCallouts.sort((a, b) => a.moment - b.moment || b.text.length - a.text.length || byId(a.text, b.text));
    const normCore = (s) => String(s).replace(/[，。；、：\s「」“”]/g, "").replace(/^(创置|始置|初置|设置|置)/, "置").replace(/京师/g, "在京");
    for (const item of rawCallouts) {
      const coreTxt = normCore(item.text);
      const dup = calloutEvents.find((prev) => Math.abs(prev.moment - item.moment) < MOMENT_EPS && (
        item.captionKey != null || prev.captionKey != null ? item.captionKey === prev.captionKey :
        normCore(prev.text).slice(0, 6) === coreTxt.slice(0, 6)
        || normCore(prev.text).includes(coreTxt.slice(0, 7))
        || coreTxt.includes(normCore(prev.text).slice(0, 7))
      ));
      if (dup) {
        if (item.text.length > dup.text.length) dup.text = item.text;
        continue;
      }
      calloutEvents.push({ ...item, iconKind: classifyCalloutIcon(item) });
    }
  }

  // ── 隶属时间未载的上级（综合合成事件与结构化未定年 affiliationRecords，并按在图实体 ID + 标题双重去重）
  const undatedSuperiors = [];
  if (rootLin) {
    const titleToId = new Map();
    for (const [id, title] of Object.entries(raw?.entityTitles || {})) if (!titleToId.has(title)) titleToId.set(title, Number(id));
    for (const org of orgs) if (!titleToId.has(org.title)) titleToId.set(org.title, org.id);
    for (const ext of externals) titleToId.set(ext.title, ext.id);
    const shownIds = new Set([...lineages.values()].flatMap((lin) => lin.members));
    const shownTitles = new Set([...shownIds].map(titleOf));
    const rootTitles = new Set(rootLin.members.map(titleOf));
    const pushUndatedSuperior = (pid, title, text) => {
      const cleanTitle = String(title || "").trim();
      if (!cleanTitle) return;
      const resolvedId = pid ?? titleToId.get(cleanTitle) ?? null;
      if ((resolvedId != null && shownIds.has(resolvedId)) || shownTitles.has(cleanTitle)) return;
      if (undatedSuperiors.some((s) => (resolvedId != null && s.id === resolvedId) || s.title === cleanTitle)) return;
      undatedSuperiors.push({ title: cleanTitle, id: resolvedId, text: text || `上下级机构见存：${cleanTitle}→${titleOf(primaryRootId)}` });
    };
    for (const id of rootLin.members) {
      const org = orgById.get(id);
      for (const ev of org?.undatedEvents || []) {
        const match = String(ev.event || "").match(/^上下级机构见存[：:]\s*(.+?)\s*→\s*(.+)$/);
        if (!match || !rootTitles.has(match[2].trim())) continue;
        pushUndatedSuperior(null, match[1].trim(), ev.event);
      }
      for (const iv of org?.intervals || []) {
        for (const rec of iv?.affiliationRecords || []) {
          const st = rec?.sourceTime?.time_type, tt = rec?.targetTime?.time_type;
          if (rec?.sourceMoment == null && rec?.targetMoment == null && st === "undated" && tt === "undated") {
            pushUndatedSuperior(rec.parent, rec.parentTitle || titleOf(rec.parent), null);
          }
        }
      }
    }
  }

  // ── 编制（仅对焦点本体生命主干及其直接兼领对端展开，不展开下属子机构自身编制；无年官职归入 undatedStaff 托盘绝不静默丢弃）
  const inScopeStaff = (raw?.staff || []).filter((item) => {
    const lid = lineageOf(item.org)?.id;
    return lid != null && lineages.has(lid) && staffScope.has(lid);
  });
  const staff = [];
  const undatedStaff = [];
  const assign18ByPair = new Map();
  for (const ev of ruleEvents) {
    if (ev.code !== 18) continue;
    for (const row of ev.rows || []) {
      const isExact = row.timeType !== "bounded";
      for (const orgId of row.sourceIds || []) {
        for (const offId of row.targetIds || []) {
          const k = `${orgId}:${offId}`;
          if (!assign18ByPair.has(k)) assign18ByPair.set(k, []);
          assign18ByPair.get(k).push({ moment: ev.moment, isExact, time: row.time || "" });
        }
      }
    }
  }
  for (const item of inScopeStaff) {
    const existence = Array.isArray(item.existence) ? item.existence : [];
    const addEvents = (assign18ByPair.get(`${item.org}:${item.official}`) || [])
      .filter((e) => e.isExact)
      .sort((a, b) => a.moment - b.moment);
    const spans = (item.intervals || []).filter((s) => !s.displayOnly && s.end > s.start + 1e-6)
      .map((s) => {
        let start = Math.max(r0, s.start);
        const end = Math.min(r1, s.end);
        let startLabel = s.start < r0 ? undefined : s.startLabel;
        // 若某段在显式 #18 增置/复置时刻 m 之前仅存在未确证的 possible 模糊前导（零 certain 实证），
        // 裁去虚悬前导使 #18 双环「官」严格落于胶囊真实起始位置，而非漂浮在胶囊中段。
        const midAdd = addEvents.find((e) => e.moment > start + 1e-3 && e.moment < end - 1e-3);
        if (midAdd && existence.length) {
          const preEx = existence.filter((ex) => ex.start < midAdd.moment - 1e-4 && ex.end > start + 1e-4);
          if (preEx.length && preEx.every((ex) => ex.state === "possible")) {
            start = midAdd.moment;
            startLabel = midAdd.time || undefined;
          }
        }
        return { ...s, start, end, startLabel, endLabel: s.end > r1 ? undefined : s.endLabel };
      })
      .filter((s) => s.end > s.start + MOMENT_EPS)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (spans.length) {
      staff.push({
        id: item.id,
        official: item.official,
        title: item.title,
        org: item.org,
        evidenceRelationIds: Array.isArray(item.evidenceRelationIds) ? item.evidenceRelationIds : [],
        existence,
        spans,
      });
    } else if (item.undated || (item.intervals || []).some((s) => s.displayOnly)) {
      const displayIv = (item.intervals || []).find((s) => s.displayOnly) || {};
      undatedStaff.push({
        id: item.official,
        staffId: item.id,
        org: item.org,
        orgTitle: titleOf(item.org),
        title: item.title,
        quota: displayIv.quota ?? "",
        type: displayIv.type || "",
        evidenceRelationIds: Array.isArray(item.evidenceRelationIds) ? [...item.evidenceRelationIds] : [],
      });
    }
  }

  return {
    range: [r0, r1],
    rootLineageId: rootLin && lineages.has(rootLin.id) ? rootLin.id : null,
    selfTrunkIds: authorityTrunk,
    dutyScopeIds: dutyScope,
    primaryRootId,
    lineages,
    transitions: liveTransitions,
    events,
    calloutEvents,
    undatedSuperiors,
    undatedSubs: focusContext.subordinatesHidden
      ? []
      : (undatedList || []).map((org) => ({ id: org.id, title: org.title })),
    undatedStaff,
    staff,
    ruleEvents, sharedFrames,
    undatedRules,
    focusContext,
    dutyNames: raw.dutyNames || {},
    evidence: {
      relationEvidence: raw?.relationEvidence || {},
      citations: raw?.citations || {},
      atomicOperations: raw?.atomicOperations || [],
      entityTitles: raw?.entityTitles || {},
    },
    frameParentMap,
    titleOf,
    labelOf,
    tickLabelOf: labelOf.tick,
  };
}
