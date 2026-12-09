/**
 * 机构沿革单体详图 · 第 ①② 层：状态时间片与跨轨流转编译器（纯数据，不含任何图形或坐标）。
 *
 * 三层清晰建模核心：
 * 1. 谱系（Lineage）：仅由「机构改名（细类 29）」串起且时间互不重叠的延续主体；
 * 2. 稳态时间片状态 S(L, I_k) = (life, name, parent, content)：
 *    - life ∈ { live, hiatus(暂罢空窗), dead }
 *    - name = 当前阶段机构称谓
 *    - parent = 当前阶段直接上级谱系（container）
 *    - content = 职事集与官职集
 * 3. 跨轨流转 Flow(L1@t_k^- → L2@t_k^+, shape)：仅在事件分界时刻 t_k 连接两条不同谱系，绝不篡改目标谱系后续高度。
 */

import { collectRuleEvents, hostIdsForEvent } from "./rule_events.js";
import { resolveEvolutionRule } from "../evolution_rules.js";

export const EPS_T = 0.02;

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

/** 将浮点时刻格式化为「年.月」标签；优先使用原始记载里的月份。 */
export function createMomentLabeler(orgs = [], links = []) {
  const byKey = new Map();
  const put = (moment, month) => {
    if (!Number.isFinite(moment)) return;
    const key = moment.toFixed(3);
    if (byKey.has(key)) return;
    const year = Math.floor(moment + 1e-6);
    byKey.set(key, Number.isFinite(month) && month > 0 ? `${year}.${month}` : null);
  };
  for (const org of orgs) for (const ev of org.events || []) put(ev.moment, Number(ev.month));
  for (const link of links) put(momentOf(link), Number(link?.sourceTime?.month ?? link?.targetTime?.month));
  return (moment) => {
    if (!Number.isFinite(moment)) return "";
    const known = byKey.get(moment.toFixed(3));
    if (known) return known;
    const year = Math.floor(moment + 1e-6);
    const frac = moment - year;
    return frac > 0.04 && frac < 0.96 ? `${year}.${Math.max(1, Math.min(12, Math.floor(frac * 12) + 1))}` : `${year}`;
  };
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
 * 2. 若根实体区间被过早截断，但后续仍有明确 preserve 事件且中间无 deactivate（如左藏库 992 分左右库后仍持续存续），
 *    延续实存区间至真实终止点。
 */
const TERMINAL_LINK_KINDS = new Set(["merge", "merge_synth", "split_whole", "reorganize"]);

function consistentSpans(org, r1, isRootOrg, links = []) {
  const spans = realIntervals(org).map((s) => ({ ...s }));
  if (!spans.length) return spans;
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const evs = [...(org?.events || [])].filter((e) => Number.isFinite(e.moment)).sort((a, b) => a.moment - b.moment);
  if (!evs.length && !links.length) return spans;

  const earliestTerminalLinkAfter = (tAfter) => {
    let best = null;
    for (const link of links) {
      if (link.source !== org.id) continue;
      const k = linkKind(link);
      if (!TERMINAL_LINK_KINDS.has(k)) continue;
      const m = momentOf(link);
      if (!Number.isFinite(m) || m <= tAfter + EPS_T) continue;
      if (!best || m < best.moment) best = { moment: m, kind: k };
    }
    return best;
  };

  const last = spans.at(-1);
  // 1) 同实体暂罢/并入后的「复置」段恢复（止点同时检查后续 deactivate 事件与出向终止演化边，避免复置段越过后续并入/合成/改置）
  const restoreEv = evs.find((e) => (e.type === "restore" || (e.effect === "activate" && /复置|复立|复设|恢复/.test(e.event || "")))
    && e.moment >= last.end - EPS_T);
  if (restoreEv) {
    const resStart = restoreEv.moment <= last.end + EPS_T ? last.end + 0.45 : restoreEv.moment;
    const laterStop = evs.find((e) => e.effect === "deactivate" && e.moment > restoreEv.moment + EPS_T && e.id !== restoreEv.id);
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
    if (resEnd > resStart + 0.05 && !spans.some((s) => s.end > resStart + 0.05)) {
      spans.push({
        start: resStart,
        end: resEnd,
        parents: [],
        startAttested: true,
        restored: true,
        restoreText: restoreEv.event || "复置",
        restoreTime: restoreEv.time || "",
        exit: exitKind ? { semanticKind: exitKind } : null,
      });
    }
    return spans;
  }

  // 2) 根实体后续仍有明确存续事件（preserve）且截断点无 deactivate 时，延续存续区间
  if (isRootOrg && last.end < r1 - 0.5) {
    const hasDeactivateAtEnd = evs.some((e) => e.effect === "deactivate" && Math.abs(e.moment - last.end) < 0.1);
    const laterPreserve = evs.filter((e) => e.effect === "preserve" && e.moment > last.end + 0.2);
    if (!hasDeactivateAtEnd && laterPreserve.length) {
      const maxPreserve = Math.max(...laterPreserve.map((e) => e.moment));
      const laterStop = evs.find((e) => e.effect === "deactivate" && e.moment > last.end + 0.2);
      // 仅当出向终止边发生在全部明确 preserve 实证之后（且该时刻本身无 preserve 实证）时，才允许其截断根机构
      const laterLink = earliestTerminalLinkAfter(Math.max(last.end + 0.2, maxPreserve + 0.1));
      if (laterStop && (!laterLink || laterStop.moment <= laterLink.moment)) last.end = laterStop.moment;
      else if (laterLink) last.end = laterLink.moment;
      else last.end = r1;
    }
  } else if (!isRootOrg && last.exit?.semanticKind === "scope_exit" && last.end < r1 - EPS_T) {
    // 3) 非根实体被 scope_exit 提前截断（如左藏钱库/金银库/生色匹帛库在 992.85 随父级分立被误截），但截断点并无自身罢废或出向终止边，
    //    且后续仍有明确自身罢废/出向终止演化边（如 1015.95 合并）或明确存续记载（如 1009 并为一库）时，恢复至真实后续事件时刻（R6）。
    const hasDeactivateAtEnd = evs.some((e) => e.effect === "deactivate" && Math.abs(e.moment - last.end) < 0.15);
    const hasTerminalLinkAtEnd = links.some((link) => link.source === org.id
      && TERMINAL_LINK_KINDS.has(linkKind(link))
      && Number.isFinite(momentOf(link))
      && Math.abs(momentOf(link) - last.end) < 0.15);
    if (!hasDeactivateAtEnd && !hasTerminalLinkAtEnd) {
      const laterStop = evs.find((e) => e.effect === "deactivate" && e.moment > last.end + 0.15);
      const laterLink = earliestTerminalLinkAfter(last.end + 0.15);
      const laterOwn = evs.filter((e) => (e.effect === "preserve" || e.effect === "attest") && e.moment > last.end + 0.15);
      if (laterStop && (!laterLink || laterStop.moment <= laterLink.moment)) {
        last.end = Math.min(r1, laterStop.moment);
        last.exit = { semanticKind: laterStop.type || "abolish" };
      } else if (laterLink) {
        last.end = Math.min(r1, laterLink.moment);
        last.exit = { semanticKind: laterLink.kind };
      } else if (laterOwn.length) {
        last.end = Math.min(r1, Math.max(...laterOwn.map((e) => e.moment)));
      }
    }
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
      items.push({ label: txt, start, end });
    }
  }
  for (const ev of [...(org?.events || []), ...(org?.undatedEvents || []), ...(org?.outsideRangeEvents || [])]) {
    const match = String(ev?.event || "").match(/^职掌见存[：:]\s*(.+)$/);
    const txt = match ? match[1].trim() : "";
    if (txt && !items.some((it) => it.label === txt)) items.push({ label: txt, start: null, end: null });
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
export function buildTrackModel(raw, { range, undatedList = [] } = {}) {
  const orgMap = new Map((raw?.orgs || []).map((org) => [org.id, org]));
  for (const org of raw?.allOrgs || []) orgMap.set(org.id, org);
  const orgs = [...orgMap.values()];
  const externals = raw?.externalParents || [];
  const links = raw?.allLinks || raw?.links || [];
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  const extById = new Map(externals.map((ext) => [ext.id, ext]));
  const titleOf = (id) => orgById.get(id)?.title || extById.get(id)?.title || raw?.entityTitles?.[id] || String(id);
  const labelOf = createMomentLabeler(orgs, links);
  const caseMeta = raw?.meta?.case || {};
  const rootIds = [...new Set([...(caseMeta.rootIds || []), ...(caseMeta.rootIdentityIds || []), ...(raw?.roots || [])])]
    .filter((id) => orgById.has(id));
  const primaryRootId = rootIds[0] ?? orgs.find((org) => org.scopeRole === "root")?.id ?? null;
  const rootIdSet = new Set(rootIds.length ? rootIds : (primaryRootId != null ? [primaryRootId] : []));
  let [r0, r1] = range || raw?.meta?.range || [960, 1280];

  // ── 谱系：改名连成的、时间互不重叠的实体组（并查集）
  const parent = new Map();
  const find = (id) => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  const ensure = (id) => { if (!parent.has(id)) parent.set(id, id); };
  const spanCache = new Map();
  const spansOf = (id) => {
    if (spanCache.has(id)) return spanCache.get(id);
    const res = orgById.has(id)
      ? consistentSpans(orgById.get(id), r1, rootIdSet.has(id) || orgById.get(id)?.scopeRole === "root", links)
      : (extById.get(id)?.intervals || []).filter((s) => s.end > s.start + 1e-6);
    spanCache.set(id, res);
    return res;
  };
  const overlaps = (a, b) => spansOf(a).some((sa) => spansOf(b).some((sb) => sa.start < sb.end - EPS_T && sb.start < sa.end - EPS_T));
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
  const externalKeys = new Set(externals.map((ext) => find(ext.id)));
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
        const initState = existenceList.find((ex) => ex.start <= a + EPS_T && ex.end > a + EPS_T)?.state;
        const unattestedExtStart = isExternal && span.startAttested !== true && !span.restored
          && (span.start > r0 + 1e-6 || (initState != null && initState !== "certain"));
        lin.segments.push({
          entityId: id,
          label: titleOf(id),
          start: a,
          end: b,
          rawStart: span.start,
          rawEnd: span.end,
          parentEntityIds: [...(span.parents || [])],
          parentEntityId: (span.parents || [])[0] ?? null,
          startAttested: span.startAttested === true,
          startUncertain: (span.startTemporalStatus === "unattested" && span.startAttested !== true) || unattestedExtStart,
          restored: span.restored === true,
          restoreText: span.restoreText || "",
          exitKind: span.exit?.semanticKind || null,
          existence: existenceList,
        });
      }
      for (const item of dutyItemsOf(org)) {
        if (!lin.duties.some((d) => d.label === item.label && d.entityId === id && d.start === item.start && d.end === item.end)) {
          lin.duties.push({ label: item.label, entityId: id, start: item.start, end: item.end });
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
        && Math.abs(last.end - seg.start) < EPS_T) {
        last.end = Math.max(last.end, seg.end);
        last.rawEnd = seg.rawEnd;
        last.exitKind = seg.exitKind;
      } else {
        const nextSeg = { ...seg };
        if (last && nextSeg.start > last.end + EPS_T && nextSeg.entityId === last.entityId) nextSeg.restored = true;
        merged.push(nextSeg);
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
      const covered = lin.segments.some((seg) => seg.start < m - EPS_T && seg.end > m - 2 * EPS_T);
      if (covered) continue;
      const successor = lin.segments.find((seg) => Math.abs(seg.start - m) < 0.05);
      if (!successor) continue;
      if (lin.segments.some((seg) => seg.stub && seg.entityId === link.source)) continue;
      lin.segments.unshift({
        entityId: link.source, label: titleOf(link.source), start: m, end: m, stub: true,
        parentEntityId: null, startAttested: false, startUncertain: true, existence: [],
      });
    }
    lin.segments.sort((a, b) => a.start - b.start || (a.stub ? -1 : 0) - (b.stub ? -1 : 0));
  }

  // ── 时刻对齐：将 EPS_T 内的同事件时刻归并，避免产生碎缝
  const momentPool = [];
  for (const lin of lineages.values()) for (const seg of lin.segments) momentPool.push(seg.start, seg.end);
  for (const link of links) { const m = momentOf(link); if (m != null) momentPool.push(m); }
  const sortedMoments = [...new Set(momentPool.filter(Number.isFinite).map((m) => +m.toFixed(6)))].sort((a, b) => a - b);
  const snapMap = new Map();
  let clusterHead = null;
  for (const m of sortedMoments) {
    if (clusterHead == null || m - clusterHead > EPS_T) clusterHead = m;
    snapMap.set(m, clusterHead);
  }
  const snap = (m) => (Number.isFinite(m) ? (snapMap.get(+m.toFixed(6)) ?? m) : m);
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
      ? seg.start < t - 1e-6 && seg.end >= t - EPS_T
      : seg.start <= t + EPS_T && seg.end > t + 1e-6
  )) || null;
  const continuesSeamless = (lin, m) => lin?.segments.some((seg) => !seg.stub && (
    (seg.start < m - EPS_T && seg.end > m + EPS_T)
    || (lin.segments.some((s1) => !s1.stub && Math.abs(s1.end - m) < EPS_T)
      && lin.segments.some((s2) => !s2.stub && Math.abs(s2.start - m) < EPS_T))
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
      if (["rename", "attach", "detach", "reparent"].includes(kind)) continue;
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
      const key = JSON.stringify([ev.eventId ?? link.id ?? link.evidenceKey, link.source, link.target, kind, link.subtypeCode, link.dutyId ?? link.dutyName, m]);
      if (seenTransition.has(key)) {
        transitions.find((tr) => tr.key === key)?.linkIds.push(link.id);
        continue;
      }
      seenTransition.add(key);
      transitions.push({
        key, shape, kind, eventId: ev.eventId, moment: m, label: labelOf(m),
        source: src.id, target: tgt.id, sourceEntity: link.source, targetEntity: link.target,
        subtypeCode: Number(link.subtypeCode) || null, linkIds: [link.id], text: link.event || "",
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
  const isStructuralTransition = (tr) => tr.shape !== "duty" && tr.shape !== "duty_shared";
  const trunkShapes = new Set(["reorganize", "split_whole", "merge_synth"]);
  // 1) 焦点生命主干 T(v*)（仅沿改置/整拆/合成单向追前身与后继，严禁无向折返传染）
  const trunkFwd = new Set(core);
  let fwdGrew = true;
  while (fwdGrew) {
    fwdGrew = false;
    for (const tr of transitions) {
      if (!trunkShapes.has(tr.shape)) continue;
      const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
      if (!hasBody(src) || !hasBody(tgt) || tgt.isPureExternal) continue;
      if (trunkFwd.has(tr.source) && !trunkFwd.has(tr.target)) {
        trunkFwd.add(tr.target);
        fwdGrew = true;
      }
    }
  }
  const trunkBwd = new Set(core);
  let bwdGrew = true;
  while (bwdGrew) {
    bwdGrew = false;
    for (const tr of transitions) {
      if (!trunkShapes.has(tr.shape)) continue;
      const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
      if (!hasBody(src) || !hasBody(tgt) || src.isPureExternal) continue;
      if (trunkBwd.has(tr.target) && !trunkBwd.has(tr.source)) {
        trunkBwd.add(tr.source);
        bwdGrew = true;
      }
    }
  }
  const trunk = new Set([...core, ...trunkFwd, ...trunkBwd]);

  // 2) 演变 1 跳关联机构 S_struct = T(v*) ∪ N^1_{E_T}(T(v*))
  const trunkEvents = new Set(
    transitions.filter((tr) => isStructuralTransition(tr) && tr.eventId != null && (trunk.has(tr.source) || trunk.has(tr.target)))
      .map((tr) => tr.eventId),
  );
  const structuralRelevant = new Set(trunk);
  for (const tr of transitions) {
    if (!isStructuralTransition(tr)) continue;
    const src = lineages.get(tr.source), tgt = lineages.get(tr.target);
    if (!hasBody(src) || !hasBody(tgt)) continue;
    if (trunk.has(tr.source) || trunk.has(tr.target) || (tr.eventId != null && trunkEvents.has(tr.eventId))) {
      if (!src.isPureExternal) structuralRelevant.add(tr.source);
      if (!tgt.isPureExternal) structuralRelevant.add(tr.target);
    }
  }

  // 3) 前景参演机构全集 V_actor = S_struct ∪ N^1_{E_D}(T(v*)) ∪ N^1_{E_S}(T(v*))（严禁被降格为外部青绿 frame）
  const actorSet = new Set(structuralRelevant);
  for (const tr of transitions) {
    if (isStructuralTransition(tr)) continue;
    if (trunk.has(tr.source) || trunk.has(tr.target)) {
      if (!lineages.get(tr.source)?.isPureExternal) actorSet.add(tr.source);
      if (!lineages.get(tr.target)?.isPureExternal) actorSet.add(tr.target);
    }
  }
  const ruleEvents = collectRuleEvents(raw, [r0, r1]).filter((event) => {
    const participants = [...hostIdsForEvent(event, raw)].map(lineageOf).filter(Boolean);
    if (!participants.some((lin) => core.has(lin.id))) return false;
    if (event.rule?.channel === "duty" || event.rule?.channel === "staff") {
      for (const lin of participants) {
        if (!lin.isPureExternal && hasBody(lin)) actorSet.add(lin.id);
      }
    }
    return true;
  });

  // 4) 仅对 S_struct 全递归上溯外部祖先至 p_0（N^1_{E_D} / N^1_{E_S} 对端不上溯新外框）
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
  for (const id of structuralRelevant) {
    const lin = lineages.get(id);
    if (!lin) continue;
    for (const seg of lin.segments) {
      for (const cid of seg.rawContainers || []) {
        const pLin = lineages.get(cid);
        if (pLin && pLin !== rootLin && hasBody(pLin)) allParentSeeds.add(cid);
      }
    }
  }
  const relevant = new Set([...actorSet]);
  walkAncestorsToTop(allParentSeeds, relevant);
  for (const id of [...lineages.keys()]) {
    if (id === rootLin?.id) continue;
    if (!relevant.has(id) || !hasBody(lineages.get(id))) lineages.delete(id);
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
    const dLin = lineages.get(descId);
    if (!dLin) return false;
    const dSeg = dLin.segments.find((s) => !s.stub && s.start <= mid && mid <= s.end);
    const cands = [
      ...(dSeg?.rawContainers || []),
      ...(frameParentMap.has(descId) ? [frameParentMap.get(descId)] : []),
    ];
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
      if (!inGraphParents.length) {
        sliced.push({ ...seg, containers: [], externalParentIds: [], externalParentId: null, container: null });
        prevChosen = null;
        continue;
      }
      const pts = [seg.start, seg.end];
      for (const cid of inGraphParents) {
        for (const hs of hostSpansById.get(cid) || []) {
          if (hs.start > seg.start + 1e-6 && hs.start < seg.end - 1e-6) pts.push(hs.start);
          if (hs.end > seg.start + 1e-6 && hs.end < seg.end - 1e-6) pts.push(hs.end);
        }
      }
      pts.sort((a, b) => a - b);
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i], b = pts[i + 1];
        if (b - a <= 1e-6) continue;
        const mid = (a + b) / 2;
        const alive = inGraphParents.filter((cid) => isHostAliveAt(cid, mid) && !isAncestorCandidateOf(lin.id, cid, mid));
        let chosen = null;
        if (alive.length === 1) {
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
            return inGraphParents.indexOf(c1) - inGraphParents.indexOf(c2);
          });
          chosen = pool[0];
        }
        prevChosen = chosen;
        const extIds = alive.filter((cid) => lineages.get(cid)?.role === "frame");
        const last = sliced.at(-1);
        if (last && !last.stub && last.entityId === seg.entityId && last.container === chosen && Math.abs(last.end - a) < 1e-6) {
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
          });
        }
      }
    }
    lin.segments = sliced;
  }

  // ── 6) 剪除未被任何前景谱系实际引用的悬空空外部框（消灭无子带的 22px 幽灵青绿空条）
  const usedFrames = new Set();
  const frameQueue = [];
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
    const upIds = new Set([
      ...(frameParentMap.has(fid) ? [frameParentMap.get(fid)] : []),
      ...fLin.segments.map((s) => s.container).filter((cid) => cid != null),
    ]);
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
    const segParent = lin?.segments.find((s) => s.container != null && lineages.has(s.container))?.container ?? null;
    const pId = segParent ?? (frameParentMap.has(id) && lineages.has(frameParentMap.get(id)) ? frameParentMap.get(id) : null);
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
  const liveTransitions = transitions.filter((tr) => lineages.has(tr.source) && lineages.has(tr.target));

  // ── 事件注记（去重 + 补充关键并入/复置注记 + 8 类矢量微标分类）
  const calloutEvents = [];
  if (rootLin) {
    const rawCallouts = [];
    for (const id of rootLin.members) {
      for (const ev of orgById.get(id)?.events || []) {
        if (!Number.isFinite(ev.moment) || ev.moment < r0 - 1e-6 || ev.moment > r1) continue;
        if (/^(职掌见存|编制隶属见存|上下级机构见存)/.test(ev.event || "")) continue;
        rawCallouts.push({ moment: snap(ev.moment), label: labelOf(ev.moment), text: ev.event || "", time: ev.time || "", type: ev.type || "" });
      }
    }
    for (const tr of liveTransitions) {
      if (tr.target === rootLin.id || tr.source === rootLin.id) {
        const peerLin = lineages.get(tr.source === rootLin.id ? tr.target : tr.source);
        const resSeg = peerLin?.segments.find((s) => s.restored && s.restoreText && s.start >= tr.moment);
        const baseText = tr.text || `${titleOf(tr.sourceEntity)} → ${titleOf(tr.targetEntity)}`;
        const fullText = resSeg ? `${baseText.replace(/[。；;]+$/, "")}；未几${resSeg.restoreText}` : baseText;
        rawCallouts.push({ moment: tr.moment, label: tr.label, text: fullText, time: tr.label, type: tr.kind });
      }
    }
    rawCallouts.sort((a, b) => a.moment - b.moment || b.text.length - a.text.length);
    const normCore = (s) => String(s).replace(/[，。；、：\s「」“”]/g, "").replace(/^(创置|始置|初置|设置|置)/, "置").replace(/京师/g, "在京");
    for (const item of rawCallouts) {
      const coreTxt = normCore(item.text);
      const dup = calloutEvents.find((prev) => Math.abs(prev.moment - item.moment) < 0.05 && (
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

  // ── 编制
  const staff = (raw?.staff || []).filter((item) => lineages.has(lineageOf(item.org)?.id)).map((item) => ({
    id: item.id, official: item.official, title: item.title, org: item.org,
    spans: (item.intervals || []).filter((s) => !s.displayOnly && s.end > s.start + 1e-6)
      .map((s) => ({ start: Math.max(r0, s.start), end: Math.min(r1, s.end), quota: s.quota, type: s.type, startLabel: s.startLabel }))
      .filter((s) => s.end > s.start + 1e-6),
  })).filter((item) => item.spans.length);

  return {
    range: [r0, r1],
    rootLineageId: rootLin && lineages.has(rootLin.id) ? rootLin.id : null,
    primaryRootId,
    lineages,
    transitions: liveTransitions,
    events,
    calloutEvents,
    undatedSuperiors,
    undatedSubs: (undatedList || []).map((org) => ({ id: org.id, title: org.title })),
    staff,
    ruleEvents,
    dutyNames: raw.dutyNames || {},
    frameParentMap,
    titleOf,
    labelOf,
  };
}
