/**
 * 单机构沿革详图 · 本体优先（Self-First）+ 按需辖属透视（Subordinate Lens）+ 原位抽屉套盒递归模块（focus_context.js）。
 *
 * 核心闭环定律（B1 架构 · 零跳页、原位连续伸缩、零阈值割裂）：
 * 1. 默认纯本体（Level 0，`showSubordinates = false`）：
 *    打开任意机构 v* 时，默认只渲染本体演替主干 T_self(v*) + 自身 1 跳分合/职事/编制对端 + 上级统属外框 Anc*(v*)；
 *    绝不未经允许把下属或下属的跨部门分合网炸满画布。若 v* 含下属，本体顶栏右上与顶部面包屑同步呈现「[展开辖属 · N 司 ▾]」。
 * 2. 按需展开辖属（Level 1，`showSubordinates = true`，`subordinateMode = "lens"`）：
 *    单击「[展开辖属 · N 司 ▾]」后，v* 原位平滑撑开（420ms 二维 FLIP），内部整齐铺开直属一层 C_1(v*) 可读条带（15.5–17px，
 *    按改隶去向与演变簇成组），彻底切断子机构跨部 E_T 连线自动全展；有深层下辖者附「[展开 K 司 ▾]」。
 * 3. 同层原位聚焦（Level 2，`peer`）：
 *    单击某条直属下属本体，锁定原点击纵坐标，其余下属原位压为 4.2–5px 背景细线，仅展开该下属自身的同层分合链（簇内单击锁屏切详情）。
 * 4. 原位抽屉套盒递归（Level 3，`drawer`）：
 *    单击「[展开 K 司 ▾]」或双击有下辖的部门 u，不切根、不跳页，u 原位撑开为子容器抽屉（右上变为「[收起 K 司 ▴]」）：
 *    - 若子级体量小且无跨部乱麻（|C_1(u)| <= 6 且结构演变边 < 4）：抽屉内直接展子级 Port-Flow；
 *    - 否则（如户部分部 8 司 33 流带、度支部 9 司、盐铁部 16 司）：抽屉内自动递归生成 15.5px 二级全览条带，单击二级条带再原位聚焦。
 */
import { buildOverviewClusters } from "./overview_tracks.js";
export { buildOverviewClusters };
import { MOMENT_EPS, isAbolishExitKind, isStructural } from "./transition_semantics.js";

export const DEFAULT_FOCUS_CONTEXT_THRESHOLD = 12;

const byId = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });

const expandSeedKeys = (iter) => {
  const keys = new Set();
  for (const raw of iter || []) {
    if (raw == null || raw === "") continue;
    const s = String(raw).trim();
    if (!s) continue;
    keys.add(s);
    const base = Number(s.split("@")[0]);
    if (Number.isSafeInteger(base) && base > 0) keys.add(String(base));
  }
  return keys;
};

const matchesSeedKeys = (eid, keySet) => {
  if (!keySet.size || eid == null) return false;
  const s = String(eid).trim();
  if (keySet.has(s)) return true;
  const base = Number(s.split("@")[0]);
  return Number.isSafeInteger(base) && base > 0 && keySet.has(String(base));
};

/**
 * 构建单个宿主容器（根机构或已打开的大型二级抽屉）内部的直属子项排序与 Context 条目列表。
 */
function buildHostContextItems({
  hostLin,
  childIds,
  focusSet,
  seedSet,
  lineages,
  transitions,
  orgById,
  hostSubtreeSet,
  outerCoreSet = null,
  drawerBadgesByLin,
  undatedIds,
  hasHostFocus,
  titleOf,
}) {
  const destBoundarySet = outerCoreSet || hostSubtreeSet;
  const destBoundaryEntityIds = new Set();
  for (const cid of destBoundarySet) {
    const cLin = lineages.get(cid);
    for (const eid of cLin?.members || []) destBoundaryEntityIds.add(Number(eid));
  }
  const metaById = new Map();
  const destGroupCounts = new Map();
  const hostRealSegs = (hostLin?.segments || []).filter((s) => !s.stub && s.end > s.start + MOMENT_EPS);
  const hostMinStart = hostRealSegs.length ? Math.min(...hostRealSegs.map((s) => s.start)) : 960;
  const hostMaxEnd = hostRealSegs.length ? Math.max(...hostRealSegs.map((s) => s.end)) : 1280;
  const structLinkedLineages = new Set();
  const structEventsByLin = new Map();
  const recordStructEv = (linId, tr, partnerLinId, partnerEntityId, direction) => {
    if (linId == null || !Number.isFinite(tr.moment)) return;
    if (!structEventsByLin.has(linId)) structEventsByLin.set(linId, []);
    const pLin = lineages.get(partnerLinId);
    const partnerTitle = pLin?.segments?.find((s) => !s.stub)?.label || titleOf(partnerEntityId);
    structEventsByLin.get(linId).push({
      moment: tr.moment,
      eventId: tr.eventId,
      shape: tr.shape,
      kind: tr.kind,
      direction,
      partnerLinId,
      partnerTitle,
      edge: tr,
    });
  };
  for (const tr of transitions) {
    if (isStructural(tr)) {
      structLinkedLineages.add(tr.source);
      structLinkedLineages.add(tr.target);
      recordStructEv(tr.source, tr, tr.target, tr.targetEntity, "out");
      recordStructEv(tr.target, tr, tr.source, tr.sourceEntity, "in");
    }
  }

  for (const id of childIds) {
    const lin = lineages.get(id);
    const realSegs = (lin?.segments || []).filter((s) => !s.stub && s.end > s.start + MOMENT_EPS);
    if (!realSegs.length) continue;

    const coreSpans = [];
    let destLinId = null;
    let destEntityId = null;
    let destTitle = null;
    let destMoment = null;

    for (const seg of realSegs) {
      if (seg.rawContainers?.some(cid => hostSubtreeSet.has(cid))) {
        const last = coreSpans.at(-1);
        if (last && Math.abs(last.end - seg.start) <= MOMENT_EPS && last.entityId === seg.entityId) {
          last.end = Math.max(last.end, seg.end);
          last.exitKind = seg.exitKind || last.exitKind;
          if (seg.existence?.length) last.existence = [...(last.existence || []), ...seg.existence];
        } else {
          coreSpans.push({
            start: seg.start,
            end: seg.end,
            entityId: seg.entityId,
            label: seg.label,
            startAttested: Boolean(seg.startAttested),
            startUncertain: Boolean(seg.startUncertain),
            endUncertain: Boolean(seg.endUncertain),
            exitKind: seg.exitKind || "",
            existence: seg.existence ? [...seg.existence] : [],
          });
        }
      }
    }
    // 无上级期间不能借用前一段的隶属。只有完全无本框区段的托管伙伴才使用其自身区间。
    const spans = coreSpans.length ? coreSpans : realSegs.map((seg) => ({
      start: seg.start,
      end: seg.end,
      entityId: seg.entityId,
      label: seg.label,
      startAttested: Boolean(seg.startAttested),
      startUncertain: Boolean(seg.startUncertain),
      endUncertain: Boolean(seg.endUncertain),
      exitKind: seg.exitKind || "",
      existence: seg.existence ? [...seg.existence] : [],
    }));
    const firstStart = Math.min(...spans.map((s) => s.start));
    const lastEnd = Math.max(...spans.map((s) => s.end));

    const memberOrgs = lin.members.map(id => orgById.get(id)).filter(Boolean);
    // 同一上级与同一受辖方的有据改隶才可作为去向。保留未定年，
    // 不用母机构末年、名称后缀或最后一段的终点推断改隶。
    const destinations = new Map();
    const lastChild = spans.at(-1).entityId;
    const records = [
      ...(orgById.get(lastChild)?.affiliationRecords || []),
      ...(lin.reaffiliations || []),
    ];
    for (const rec of records) {
      const pid = Number(rec.parent);
      if (!Number.isSafeInteger(pid) || pid <= 0 || destBoundaryEntityIds.has(pid)) continue;
      if (rec.child != null && Number(rec.child) !== lastChild) continue;
      if (["attest", "detach"].includes(String(rec.edgeAction || "").toLowerCase())) continue;
      if (realSegs.some(seg => seg.entityId === lastChild && Math.abs(seg.end - lastEnd) <= MOMENT_EPS
        && seg.parentEntityIds.includes(pid))) continue;
      if (rec.subtypeCode !== 12 && !/后隶|改隶|拨隶|归隶|改属/.test(rec.sequenceHint || "")) continue;
      const moment = Number.isFinite(rec.targetMoment) ? rec.targetMoment : null;
      if (moment != null && moment < lastEnd - MOMENT_EPS) continue;
      const previous = destinations.get(pid);
      if (previous && (moment == null || (previous.moment != null && previous.moment <= moment))) continue;
      destinations.set(pid, { title: rec.parentTitle || titleOf(pid), moment });
    }
    if (destinations.size === 1) {
      const [[pid, rec]] = destinations;
      destEntityId = pid;
      destTitle = rec.title;
      destMoment = rec.moment;
      destLinId = [...lineages.values()].find(l => l.members.includes(pid))?.id ?? null;
    }

    const lastSpan = spans.at(-1);
    const abolished = isAbolishExitKind(lastSpan?.exitKind);
    const destKey = destTitle ? `dest:${destEntityId}` : "__self__";
    destGroupCounts.set(destKey, (destGroupCounts.get(destKey) || 0) + 1);

    const drillBadge = drawerBadgesByLin.get(id) || null;
    const foldedCount = drillBadge?.count || 0;

    const rawStructEvs = (structEventsByLin.get(id) || [])
      .filter((ev) => ev.moment >= hostMinStart - MOMENT_EPS && ev.moment <= hostMaxEnd + MOMENT_EPS)
      // 来源取变革前，去向取变革后。不能把转出本宿主后的变化挂回旧抽屉。
      .filter(({ moment, direction, edge }) => spans.some((s) => direction === "out"
        ? s.entityId === edge.sourceEntity && s.start < moment - MOMENT_EPS && s.end >= moment - MOMENT_EPS
        : s.entityId === edge.targetEntity && s.start <= moment + MOMENT_EPS && s.end > moment + MOMENT_EPS))
      .sort((a, b) => a.moment - b.moment);
    const structEvents = [];
    for (const ev of rawStructEvs) {
      const existing = structEvents.find((prev) =>
        ev.eventId != null && prev.eventId === ev.eventId && Math.abs(prev.moment - ev.moment) <= MOMENT_EPS && prev.shape === ev.shape && prev.direction === ev.direction);
      // 同一事件合并标签，逐边保留身份和出处。两个同名后继仍是两个端点。
      const { edge, partnerLinId, partnerTitle, ...info } = ev;
      const event = existing || { ...info, members: [], partnerLinIds: [], partners: [] };
      if (!existing) structEvents.push(event);
      event.members.push(edge);
      if (!event.partnerLinIds.includes(partnerLinId)) event.partnerLinIds.push(partnerLinId);
      if (partnerTitle && !event.partners.includes(partnerTitle)) event.partners.push(partnerTitle);
    }
    const renameMoments = [];
    for (let i = 1; i < spans.length; i += 1) {
      const prev = spans[i - 1], cur = spans[i];
      if (prev.entityId !== cur.entityId && cur.label && prev.label && cur.label !== prev.label
        && Math.abs(cur.start - prev.end) <= 0.6) {
        const matchedEv = (lin.reaffiliations || []).find((r) => Number(r.subtypeCode) === 22 && Math.abs(r.moment - cur.start) <= MOMENT_EPS);
        renameMoments.push({
          moment: cur.start,
          from: prev.label,
          to: cur.label,
          entityIdBefore: prev.entityId ?? null,
          entityIdAfter: cur.entityId ?? null,
          inferred: !matchedEv,
          relationIds: matchedEv?.relationIds ? [...matchedEv.relationIds] : [],
          atomicOpIds: matchedEv?.atomicOpIds ? [...matchedEv.atomicOpIds] : [],
        });
      }
    }
    const startAttested = Boolean(spans[0]?.startAttested && !spans[0]?.startUncertain);

    const hasExactEvent = memberOrgs.some((o) => (o.events || []).some((e) =>
      e.timeBasis?.status === "exact" || e.sourceTime?.time_type === "exact",
    ));
    const hasExplicitExistence = memberOrgs.some((o) => Array.isArray(o.existence));
    const hasCertainSlice = spans.some((s) =>
      (!hasExplicitExistence && !s.startUncertain)
      || (s.existence || []).some((ex) => ex.state === "certain"),
    );
    const hasStructLink = structLinkedLineages.has(id);
    const narrowerThanHost = firstStart > hostMinStart + 0.8 || lastEnd < hostMaxEnd - 0.8;
    const isBroadBorrowed = hasExplicitExistence
      && !hasExactEvent
      && !hasCertainSlice
      && !hasStructLink
      && !narrowerThanHost
      && destTitle == null
      && foldedCount === 0;

    const itemSectionRank = foldedCount > 0
      ? 0
      : (structEvents.length > 0 || renameMoments.length > 0) && destTitle == null
        ? 1
        : destTitle != null
          ? 2
          : 3;

    metaById.set(id, {
      hostLinId: hostLin?.id ?? null,
      lineageId: id,
      entityId: spans[0]?.entityId ?? lin.members[0],
      members: [...lin.members],
      label: spans.map((s) => s.label).filter((v, i, arr) => arr.indexOf(v) === i).join(" → "),
      shortLabel: spans[0]?.label || titleOf(lin.members[0]),
      spans,
      firstStart,
      lastEnd,
      startAttested,
      abolished,
      destKey,
      destLinId,
      destEntityId,
      destTitle,
      destMoment,
      foldedCount,
      drillBadge,
      structEvents,
      renameMoments,
      itemSectionRank,
      isBroadBorrowed,
    });
  }

  const groupRank = new Map([["__self__", 0]]);
  const otherGroups = [...destGroupCounts.keys()].filter((k) => k !== "__self__").sort((a, b) => {
    const dc = (destGroupCounts.get(b) || 0) - (destGroupCounts.get(a) || 0);
    if (dc !== 0) return dc;
    return a.localeCompare(b, "zh-Hans-CN");
  });
  otherGroups.forEach((k, idx) => groupRank.set(k, idx + 1));

  const familyAdj = new Map();
  const linkFamily = (a, b) => {
    if (!a || !b || a === b || !metaById.has(a) || !metaById.has(b)) return;
    if (!familyAdj.has(a)) familyAdj.set(a, new Set());
    if (!familyAdj.has(b)) familyAdj.set(b, new Set());
    familyAdj.get(a).add(b);
    familyAdj.get(b).add(a);
  };
  for (const tr of transitions) {
    if (isStructural(tr)) linkFamily(tr.source, tr.target);
  }
  const SECTION_META = [
    { key: "divisions", label: "核心分署 · 含二级下辖" },
    { key: "active", label: "活跃演替群 · 含并分 / 改置 / 改名" },
    { key: "reaffiliated", label: "后期改隶外流" },
    { key: "steady", label: "常设直属司库" },
  ];
  const compVisited = new Set();
  const components = [];
  for (const id of metaById.keys()) {
    if (compVisited.has(id)) continue;
    const members = [];
    const q = [id];
    compVisited.add(id);
    while (q.length) {
      const cur = q.shift();
      members.push(metaById.get(cur));
      for (const nb of familyAdj.get(cur) || []) {
        if (!compVisited.has(nb)) {
          compVisited.add(nb);
          q.push(nb);
        }
      }
    }
    const minId = members.map((m) => m.lineageId).sort(byId)[0];
    // 同一并分连通簇归入同一最高优先级结构分区（核心分署独立留在顶区，其余同簇聚在一起）
    const compSecRank = members.some((m) => m.foldedCount > 0) && members.length === 1
      ? 0
      : Math.min(...members.map((m) => (m.foldedCount > 0 ? 0 : m.itemSectionRank)));
    const clusterId = members.length >= 2 ? `cl:${hostLin?.id ?? "r"}:${minId}` : null;
    const clusterMemberLabels = members.length >= 2 ? members.map((m) => m.shortLabel) : [];
    for (const m of members) {
      const r = m.foldedCount > 0 ? 0 : compSecRank === 0 ? m.itemSectionRank : compSecRank;
      m.sectionRank = r;
      m.sectionKey = SECTION_META[r].key;
      m.sectionLabel = SECTION_META[r].label;
      m.clusterId = clusterId;
      m.clusterSize = members.length;
      m.clusterMemberLabels = clusterMemberLabels;
    }
    members.sort((a, b) =>
      a.sectionRank - b.sectionRank
      || (groupRank.get(a.destKey) ?? 99) - (groupRank.get(b.destKey) ?? 99)
      || a.firstStart - b.firstStart
      || byId(a.lineageId, b.lineageId),
    );
    components.push({
      members,
      sectionRank: Math.min(...members.map((m) => m.sectionRank)),
      destRank: Math.min(...members.map((m) => groupRank.get(m.destKey) ?? 99)),
      firstStart: Math.min(...members.map((m) => m.firstStart)),
      minId,
    });
  }
  components.sort((a, b) =>
    a.sectionRank - b.sectionRank
    || a.destRank - b.destRank
    || a.firstStart - b.firstStart
    || byId(a.minId, b.minId),
  );

  // 为顶层排布稳定计，按最终 sectionRank → 组件顺序展开（同一组件已按 sectionRank 内聚）
  const naturalOrdered = components.flatMap((c) => c.members);
  naturalOrdered.sort((a, b) => a.sectionRank - b.sectionRank);
  naturalOrdered.forEach((item, idx) => { item.naturalRank = idx; });

  const seedRanks = naturalOrdered.filter((it) => seedSet.has(it.lineageId)).map((it) => it.naturalRank);
  const focusedRanks = naturalOrdered.filter((it) => focusSet.has(it.lineageId)).map((it) => it.naturalRank);
  const anchorRanks = seedRanks.length ? seedRanks : focusedRanks;
  const splitRank = hasHostFocus && anchorRanks.length ? Math.min(...anchorRanks) : -1;

  return naturalOrdered
    .filter((it) => !focusSet.has(it.lineageId)
      && !(it.isBroadBorrowed && undatedIds.size > 0 && it.members.every((eid) => undatedIds.has(Number(eid)))))
    .map((it) => ({
      ...it,
      placement: hasHostFocus && it.naturalRank < splitRank ? "above" : "below",
    }));
}

/**
 * 执行本体优先（Self-First）、按需辖属透视（Subordinate Lens）与多宿主原位抽屉套盒递归划分。
 */
export function partitionFocusContext({
  lineages,
  transitions,
  orgById = new Map(),
  rootLin = null,
  core,
  selfTrunk,
  selfStructural,
  selectedIds = new Set(),
  expandedDrawerIds = new Set(),
  drawerSubSeedIds = new Set(),
  expandedClusterKey = null,
  focusMode = "auto", // 'auto' | 'overview' | 'self' | 'peer' | 'drawer'
  undatedIds = new Set(),
  undatedSubCount = 0,
  showSubordinates = true,
  subordinateMode = "auto", // 'auto'（兼容离线单测阈值）| 'lens'（交互画布统一 1-Hop 按需辖属透视）
  clusterOverview = null, // 默认在 subordinateMode === 'lens' 且大型多下级总览态自动启用叠卡分流总览
  threshold = DEFAULT_FOCUS_CONTEXT_THRESHOLD,
  expandAll = false,
  titleOf = (id) => String(id),
}) {
  // 辖属展开与一级/二级抽屉边界严格只认当前主角自身（含一对一改名，即 rootLin），
  // 绝不拿演变主干 selfTrunk 代替主角本体，避免把关联演变机构自己的下属越权默认展开。
  const rootHostIds = new Set(rootLin ? [rootLin.id] : []);
  const subCoreIds = [...core].filter((id) => !rootHostIds.has(id) && lineages.has(id));
  const subCoreSet = new Set(subCoreIds);

  // 1) 始终先统计直属/深层父子树，确保任意模式都能精准给出「展开辖属 · N 司 ▾」计数
  const subParentsOf = new Map();
  const subChildrenOf = new Map();
  for (const id of subCoreIds) {
    const lin = lineages.get(id);
    for (const seg of lin?.segments || []) {
      if (seg.stub) continue;
      for (const cid of seg.rawContainers || []) {
        if (!subCoreSet.has(cid) || cid === id) continue;
        if (!subParentsOf.has(id)) subParentsOf.set(id, new Set());
        subParentsOf.get(id).add(cid);
        if (!subChildrenOf.has(cid)) subChildrenOf.set(cid, new Set());
        subChildrenOf.get(cid).add(id);
      }
    }
  }

  const directSubSet = new Set();
  for (const id of subCoreIds) {
    const lin = lineages.get(id);
    const hasDirectRootSeg = (lin?.segments || []).some(
      (seg) => !seg.stub && (seg.rawContainers || []).some((cid) => rootHostIds.has(cid)),
    );
    if (hasDirectRootSeg || !subParentsOf.has(id)) {
      directSubSet.add(id);
    }
  }
  const directSubIds = subCoreIds.filter((id) => directSubSet.has(id));

  const firstRootSeg = (rootLin?.segments || []).find((s) => !s.stub);
  const rootEntityId = firstRootSeg?.entityId ?? rootLin?.members?.[0] ?? null;
  const rootTitle = firstRootSeg?.label || (rootEntityId != null ? titleOf(rootEntityId) : "");
  const hasAnySubordinates = subCoreIds.length > 0 || undatedSubCount > 0;
  const makeRootSubToggle = (expanded) => (
    hasAnySubordinates
      ? {
        lineageId: rootLin?.id ?? null,
        entityId: rootEntityId,
        title: rootTitle,
        directCount: directSubIds.length,
        totalCount: subCoreIds.length,
        undatedCount: undatedSubCount,
        expanded: Boolean(expanded),
      }
      : null
  );

  // 0) 无定年下属机构（约占全库 90.7%）：无需折叠或门控，仅在存在未载年下属时暴露开关
  if (!subCoreIds.length) {
    const subsHidden = undatedSubCount > 0 && !showSubordinates && !expandAll;
    return {
      active: false,
      focusMode: subsHidden ? "self_only" : "full",
      subordinatesHidden: subsHidden,
      hasSubordinates: hasAnySubordinates,
      isSelfFocus: subsHidden,
      hasSubFocus: false,
      isCompressed: false,
      totalSubCount: 0,
      directSubCount: 0,
      undatedSubCount,
      focusSubIds: new Set(),
      contextIds: new Set(),
      contextItems: [],
      contextByHost: new Map(),
      drillBadgesByLin: new Map(),
      rootSubToggle: makeRootSubToggle(!subsHidden),
      openDrawerLinIds: new Set(),
      peerHostOverrideByLin: new Map(),
    };
  }

  // B1 · Level 0：默认纯本体模式（showSubordinates = false 且非显式 expandAll）
  // 严格只渲染本体生命主干 T_self(v*) + 自身 1 跳分合/职事/编制对端 + 上级统属外框，零下属噪音！
  if (!showSubordinates && !expandAll) {
    const hiddenContextIds = new Set(subCoreIds.filter((id) => !selfStructural.has(id)));
    return {
      active: true,
      focusMode: "self_only",
      subordinatesHidden: true,
      hasSubordinates: true,
      isSelfFocus: true,
      hasSubFocus: false,
      isCompressed: false,
      totalSubCount: subCoreIds.length,
      directSubCount: directSubIds.length,
      undatedSubCount,
      focusSubIds: new Set(),
      contextIds: hiddenContextIds,
      contextItems: [],
      contextByHost: new Map(),
      drillBadgesByLin: new Map(),
      rootSubToggle: makeRootSubToggle(false),
      openDrawerLinIds: new Set(),
      peerHostOverrideByLin: new Map(),
      activeFocusPeers: new Set(selfStructural),
    };
  }

  // 全展开逃生出口（显式 expandAll，或离线单测 auto 模式下未达阈值）
  if (expandAll || (subordinateMode !== "lens" && subCoreIds.length <= threshold)) {
    return {
      active: false,
      focusMode: "full",
      subordinatesHidden: false,
      hasSubordinates: true,
      isSelfFocus: false,
      hasSubFocus: false,
      isCompressed: false,
      totalSubCount: subCoreIds.length,
      directSubCount: directSubIds.length,
      undatedSubCount,
      focusSubIds: new Set(subCoreIds),
      contextIds: new Set(),
      contextItems: [],
      contextByHost: new Map(),
      drillBadgesByLin: new Map(),
      rootSubToggle: makeRootSubToggle(true),
      openDrawerLinIds: new Set(),
      peerHostOverrideByLin: new Map(),
    };
  }

  // 统计每个含子孙的下属谱系可直接原位展开的定年直属子项数（用于抽屉按钮 [展开 N 司 ▾] / [收起 ▴]）
  const collectSubtreeSet = (hostSubId) => {
    const acc = new Set([hostSubId]);
    const q = [hostSubId];
    while (q.length) {
      const cur = q.shift();
      for (const kid of subChildrenOf.get(cur) || []) {
        if (!acc.has(kid)) {
          acc.add(kid);
          q.push(kid);
        }
      }
    }
    return acc;
  };

  // 识别当前被打开原位抽屉的谱系集 openDrawerLinIds
  const rawDrawerKeySet = expandSeedKeys(expandedDrawerIds);
  const openDrawerLinIds = new Set();
  for (const id of subCoreIds) {
    const kids = subChildrenOf.get(id);
    if (!kids || !kids.size) continue;
    const lin = lineages.get(id);
    if (matchesSeedKeys(id, rawDrawerKeySet) || lin?.members.some((eid) => matchesSeedKeys(eid, rawDrawerKeySet))) {
      openDrawerLinIds.add(id);
    }
  }
  // 若打开了深层三级抽屉，确保其外层二级父抽屉也同步处于打开态；
  // 但若用户直接点击的是根机构一级直属行（directSubSet，如同时挂三司与盐铁部的「开拆司(三司)」），
  // 绝不顺带强行拉爆另一支未点击的并行分部（如盐铁部 17 司），保持本司在三司内平直原位展开
  const dq = [...openDrawerLinIds];
  while (dq.length) {
    const cur = dq.shift();
    if (directSubSet.has(cur)) continue;
    for (const pid of subParentsOf.get(cur) || []) {
      if (!openDrawerLinIds.has(pid)) {
        openDrawerLinIds.add(pid);
        dq.push(pid);
      }
    }
  }

  const drillBadgesByLin = new Map();
  for (const id of subCoreIds) {
    const directKids = [...(subChildrenOf.get(id) || [])];
    if (!directKids.length) continue;
    const subtree = collectSubtreeSet(id);
    const cnt = subtree.size - 1;
    const lin = lineages.get(id);
    const firstReal = (lin?.segments || []).find((s) => !s.stub);
    const entityId = firstReal?.entityId ?? lin?.members?.[0];
    drillBadgesByLin.set(id, {
      lineageId: id,
      entityId,
      title: firstReal?.label || titleOf(entityId),
      count: cnt,
      directChildCount: directKids.length,
      expanded: openDrawerLinIds.has(id),
    });
  }

  const structAdj = new Map();
  const addStructEdge = (a, b) => {
    if (!a || !b || a === b) return;
    if (!structAdj.has(a)) structAdj.set(a, new Set());
    if (!structAdj.has(b)) structAdj.set(b, new Set());
    structAdj.get(a).add(b);
    structAdj.get(b).add(a);
  };
  for (const tr of transitions) {
    if (!isStructural(tr)) continue;
    if (!lineages.has(tr.source) || !lineages.has(tr.target)) continue;
    addStructEdge(tr.source, tr.target);
  }

  // 辅助：零截断演变闭包——单击聚焦某机构时，沿真实 E_T 边（不按宽泛复式 eventId 串入无关平行合并）
  // 完整拉齐其分合连通簇（<=12 全量无损保真，如三司全部 8 勾院 / 4 凭由司 / 东+西上供案→上供案）；
  // 仅在极端巨型组件（>12，如枢密院 33 房）时退化为「种子全 1 跳直连 + 共享同一合并目标/来源的对端」，保证零单点截断。
  const peerHostOverrideByLin = new Map();
  const expandPeerChainWithin = (seeds, allowedSet, hostLinId, allowCrossLevel = false) => {
    const seedArr = [...seeds].filter((s) => lineages.has(s));
    const out = new Set();
    for (const s of seedArr) if (allowedSet.has(s) || allowCrossLevel) out.add(s);
    if (!seedArr.length) return out;

    const isEligibleNeighbor = (nb, isDirectFromSeed) => {
      if (rootHostIds.has(nb)) return false;
      const nbLin = lineages.get(nb);
      if (!nbLin || nbLin.isPureExternal) return false;
      if (subCoreSet.has(nb) && !allowedSet.has(nb)) {
        if (!allowCrossLevel) return false;
        // 绝不借由跨层闭包顺带拉入无关兄弟部门容器（除非该容器本身就是种子的直接 1 跳 E_T 对象）
        if (drillBadgesByLin.has(nb) && !isDirectFromSeed) return false;
      }
      return true;
    };

    const seedSetLocal = new Set(seedArr);

    // 1) 尝试沿真实 E_T 边做完整演变连通分量闭包（上限 12 足以无损覆盖三司 8 勾院 / 4 凭由司 / 7 粮料院与国子监 / 太府寺全部簇）
    const MAX_FULL_COMP = 12;
    const compVisited = new Set(seedArr);
    const compQueue = [...seedArr];
    let exceeded = false;
    while (compQueue.length) {
      const cur = compQueue.shift();
      const fromSeed = seedSetLocal.has(cur);
      for (const nb of structAdj.get(cur) || []) {
        if (compVisited.has(nb)) continue;
        if (!isEligibleNeighbor(nb, fromSeed)) continue;
        compVisited.add(nb);
        if (compVisited.size > MAX_FULL_COMP) {
          exceeded = true;
          break;
        }
        compQueue.push(nb);
      }
      if (exceeded) break;
    }

    // 2) 若组件 <= 12：整簇无损保真；若遇极端巨型簇（如枢密院 33 房）：保底保留种子全部 1 跳直连（零单点截断）
    let chosen;
    if (!exceeded) {
      chosen = compVisited;
    } else {
      chosen = new Set(seedArr);
      for (const s of seedArr) {
        for (const nb of structAdj.get(s) || []) {
          if (isEligibleNeighbor(nb, true)) chosen.add(nb);
        }
      }
    }

    for (const id of chosen) {
      if (subCoreSet.has(id)) {
        out.add(id);
      } else if (!selfTrunk.has(id)) {
        // 无上级记录的外部前身/后继（如未具名库一/二/三、东/西上供案、仓案）：原位托管入点击所在宿主抽屉
        if (hostLinId != null && !peerHostOverrideByLin.has(id)) {
          peerHostOverrideByLin.set(id, hostLinId);
        }
      }
    }
    return out;
  };

  const countStructEdgesTouching = (idSet) => {
    let cnt = 0;
    for (const tr of transitions) {
      if (!isStructural(tr)) continue;
      if (idSet.has(tr.source) || idSet.has(tr.target)) cnt += 1;
    }
    return cnt;
  };
  const isDrawerTangled = (dKids) => {
    if (dKids.length > threshold) return true;
    if (dKids.length >= 4 && countStructEdgesTouching(new Set(dKids)) >= 4) return true;
    if (subordinateMode === "lens" && dKids.length > 6) return true;
    return false;
  };

  // 分支 2（仅 auto 兼容模式）：直属一层 <= 阈值且自身不纠缠、但深层总子孙 > 阈值（如尚书省户部 7 直属 / 31 递归）
  const contextByHost = new Map();
  if (subordinateMode !== "lens" && directSubIds.length <= threshold && countStructEdgesTouching(directSubSet) < 6) {
    const focusSubIds = new Set(directSubIds);
    const rawSubSeeds = expandSeedKeys([...(drawerSubSeedIds || []), ...(selectedIds || [])]);
    for (const drawerId of openDrawerLinIds) {
      focusSubIds.add(drawerId);
      // 若该直属一级抽屉同时挂有另一未打开的并列中层上级（如开拆司(三司)兼隶三司与盐铁部），
      // 原位展开期间将其容器锚定在当前母框（三司），杜绝在盐铁部存废边界产生跨层深 V 跳变
      if (rootLin && directSubSet.has(drawerId) && [...(subParentsOf.get(drawerId) || [])].some((pid) => !openDrawerLinIds.has(pid))) {
        peerHostOverrideByLin.set(drawerId, rootLin.id);
      }
      const dKids = [...(subChildrenOf.get(drawerId) || [])];
      if (!isDrawerTangled(dKids)) {
        for (const k of dKids) {
          focusSubIds.add(k);
          expandPeerChainWithin([k], new Set(dKids), drawerId, false);
        }
      } else {
        const dKidSet = new Set(dKids);
        const subSeeds = new Set(
          dKids.filter((kid) => lineages.get(kid)?.members.some((eid) => matchesSeedKeys(eid, rawSubSeeds))),
        );
        const drawerFocus = subSeeds.size
          ? expandPeerChainWithin(subSeeds, dKidSet, drawerId, true)
          : new Set();
        for (const f of drawerFocus) focusSubIds.add(f);
        const ancQueue = [...drawerFocus].filter((id) => !directSubSet.has(id));
        while (ancQueue.length) {
          const cur = ancQueue.shift();
          for (const pid of subParentsOf.get(cur) || []) {
            if (!focusSubIds.has(pid)) {
              focusSubIds.add(pid);
              if (!directSubSet.has(pid)) ancQueue.push(pid);
            }
          }
        }
        const dItems = buildHostContextItems({
          hostLin: lineages.get(drawerId),
          childIds: dKids,
          focusSet: drawerFocus,
          seedSet: subSeeds,
          lineages,
          transitions,
          orgById,
          hostSubtreeSet: collectSubtreeSet(drawerId),
          outerCoreSet: core,
          drawerBadgesByLin: drillBadgesByLin,
          undatedIds,
          hasHostFocus: drawerFocus.size > 0,
          titleOf,
        });
        contextByHost.set(drawerId, {
          hostLinId: drawerId,
          items: dItems,
          hasSubFocus: drawerFocus.size > 0,
          isSelfFocus: false,
          isCompressed: drawerFocus.size > 0,
        });
      }
    }
    const contextIds = new Set(subCoreIds.filter((id) => !focusSubIds.has(id)));
    const keepSeeds = new Set([...selfStructural, ...focusSubIds]);
    const activeFocusPeers = new Set(keepSeeds);
    for (const tr of transitions) {
      if (!isStructural(tr)) continue;
      if (keepSeeds.has(tr.source) || keepSeeds.has(tr.target)) {
        if (!contextIds.has(tr.source)) activeFocusPeers.add(tr.source);
        if (!contextIds.has(tr.target)) activeFocusPeers.add(tr.target);
      }
    }
    return {
      active: true,
      focusMode: openDrawerLinIds.size ? "drawer" : "direct_full",
      subordinatesHidden: false,
      hasSubordinates: true,
      isSelfFocus: false,
      hasSubFocus: openDrawerLinIds.size > 0,
      isCompressed: false,
      totalSubCount: subCoreIds.length,
      directSubCount: directSubIds.length,
      undatedSubCount,
      focusSubIds,
      contextIds,
      contextItems: [],
      contextByHost,
      drillBadgesByLin,
      rootSubToggle: makeRootSubToggle(true),
      openDrawerLinIds,
      peerHostOverrideByLin,
      activeFocusPeers,
    };
  }

  // 2) 分支 3（大型枢纽 |C_1(v*)| > 阈值）：S0 / S1 / S2 / S3（原位抽屉套盒）统一状态判定
  const selectedKeySet = expandSeedKeys(selectedIds);
  const rawSubSeedKeySet = expandSeedKeys(drawerSubSeedIds);

  const liftToDirectAncestors = (linId) => {
    if (directSubSet.has(linId)) return [linId];
    const hits = new Set();
    const q = [linId];
    const seen = new Set(q);
    while (q.length) {
      const cur = q.shift();
      for (const p of subParentsOf.get(cur) || []) {
        if (seen.has(p)) continue;
        seen.add(p);
        if (directSubSet.has(p)) hits.add(p);
        else q.push(p);
      }
    }
    return [...hits];
  };

  let hasSelfSeed = false;
  for (const sid of rootHostIds) {
    const lin = lineages.get(sid);
    if (lin?.members.some((eid) => matchesSeedKeys(eid, selectedKeySet))) {
      hasSelfSeed = true;
      break;
    }
  }

  const seedSubIds = new Set();
  // 若有打开的顶层抽屉，该抽屉本身即为顶层原位展开锚点
  for (const dId of openDrawerLinIds) {
    if (directSubSet.has(dId)) seedSubIds.add(dId);
  }
  if (!openDrawerLinIds.size) {
    for (const id of subCoreIds) {
      const lin = lineages.get(id);
      if (lin?.members.some((eid) => matchesSeedKeys(eid, selectedKeySet))) {
        for (const dId of liftToDirectAncestors(id)) seedSubIds.add(dId);
      }
    }
    for (const [id, lin] of lineages) {
      if (selfTrunk.has(id) || subCoreSet.has(id) || lin.isPureExternal) continue;
      if (!lin.members.some((eid) => matchesSeedKeys(eid, selectedKeySet))) continue;
      seedSubIds.add(id);
    }
  }

  let effectiveMode = "overview";
  if (openDrawerLinIds.size > 0) {
    effectiveMode = "drawer";
  } else if (focusMode === "self" || (focusMode === "auto" && hasSelfSeed && seedSubIds.size === 0)) {
    effectiveMode = "self";
  } else if (focusMode !== "overview" && seedSubIds.size > 0) {
    effectiveMode = "peer";
  }

  const isSelfFocus = effectiveMode === "self";
  const focusSubIds = new Set();
  let activeDrawerSubSeedLinId = null;
  let activeDrawerSubClosureSize = 0;
  let activeDrawerSubHostLinId = null;

  if (effectiveMode === "peer") {
    const peerClosure = expandPeerChainWithin(seedSubIds, directSubSet, rootLin?.id ?? null, true);
    for (const id of peerClosure) focusSubIds.add(id);
    // 补入跨层特例（如三司都勾院 -> 三部勾院）所需的薄父容器壳
    const ancQueue = [...focusSubIds].filter((id) => !directSubSet.has(id));
    while (ancQueue.length) {
      const cur = ancQueue.shift();
      for (const pid of subParentsOf.get(cur) || []) {
        if (!focusSubIds.has(pid)) {
          focusSubIds.add(pid);
          if (!directSubSet.has(pid)) ancQueue.push(pid);
        }
      }
    }
  } else if (effectiveMode === "drawer") {
    // S3 原位抽屉套盒展开：打开的抽屉在原位置撑开为子容器（不拉入无关同层兄弟抢高度，专注呈现抽屉内部！）
    for (const drawerId of openDrawerLinIds) {
      focusSubIds.add(drawerId);
      // 若该直属一级抽屉同时挂有另一未打开的并列中层上级（如开拆司(三司)兼隶三司与盐铁部），
      // 原位展开期间将其容器锚定在当前母框（三司），杜绝在盐铁部存废边界产生跨层深 V 跳变
      if (rootLin && directSubSet.has(drawerId) && [...(subParentsOf.get(drawerId) || [])].some((pid) => !openDrawerLinIds.has(pid))) {
        peerHostOverrideByLin.set(drawerId, rootLin.id);
      }
      const dKids = [...(subChildrenOf.get(drawerId) || [])];
      const dKidSet = new Set(dKids);
      if (!isDrawerTangled(dKids)) {
        // 小型洁净抽屉（如太学 3 斋、三司开拆司、左藏库洁净子库）：抽屉内直接全展开子级 Port-Flow 流带，并将无上级前身托管进该抽屉
        for (const k of dKids) focusSubIds.add(k);
        const smallPeers = expandPeerChainWithin(dKids, dKidSet, drawerId, false);
        for (const p of smallPeers) focusSubIds.add(p);
        for (const [pid, hid] of peerHostOverrideByLin) {
          if (hid === drawerId) focusSubIds.add(pid);
        }
      } else {
        // 大型或跨部交错抽屉（如户部分部 8 司、度支部 9 司、盐铁部 16 司）：
        // 抽屉默认显示本部门干净的二级全览；单击某存在跨部/同层并分演变的二级司（如户部勾院、户部凭由司）时，
        // 停留在母机构画布内（不跳蓝色独立聚焦框），在原位仅亮出「本司完整并分闭包 + 真实薄父壳」，其余无关杂案暂收起。
        const activeSubSeeds = new Set(
          dKids.filter((kid) => lineages.get(kid)?.members.some(
            (eid) => matchesSeedKeys(eid, rawSubSeedKeySet) || (matchesSeedKeys(eid, selectedKeySet) && !openDrawerLinIds.has(kid)),
          )),
        );
        const rawDrawerFocus = activeSubSeeds.size
          ? expandPeerChainWithin(activeSubSeeds, dKidSet, drawerId, true)
          : new Set();
        const hasRealCrossClosure = rawDrawerFocus.size >= 2;
        const drawerFocus = hasRealCrossClosure ? rawDrawerFocus : new Set();
        if (hasRealCrossClosure) {
          activeDrawerSubSeedLinId = [...activeSubSeeds][0];
          activeDrawerSubClosureSize = drawerFocus.size;
          activeDrawerSubHostLinId = drawerId;
          for (const f of drawerFocus) focusSubIds.add(f);
          // 为跨部门伙伴（如户部勾院 ↔ 盐铁勾院 / 度支勾院 / 左计勾院 / 右计勾院）补齐真实薄父壳，绝不剥壳伪造层级
          const ancQueue = [...drawerFocus].filter((id) => !directSubSet.has(id));
          while (ancQueue.length) {
            const cur = ancQueue.shift();
            for (const pid of subParentsOf.get(cur) || []) {
              if (!focusSubIds.has(pid)) {
                focusSubIds.add(pid);
                if (!directSubSet.has(pid)) ancQueue.push(pid);
              }
            }
          }
        } else {
          const dItems = buildHostContextItems({
            hostLin: lineages.get(drawerId),
            childIds: dKids,
            focusSet: drawerFocus,
            seedSet: activeSubSeeds,
            lineages,
            transitions,
            orgById,
            hostSubtreeSet: collectSubtreeSet(drawerId),
            outerCoreSet: core,
            drawerBadgesByLin: drillBadgesByLin,
            undatedIds,
            hasHostFocus: false,
            titleOf,
          });
          contextByHost.set(drawerId, {
            hostLinId: drawerId,
            items: dItems,
            hasSubFocus: false,
            isSelfFocus: false,
            isCompressed: false,
          });
        }
      }
    }
  }

  const rootRealSegs = (rootLin?.segments || []).filter((s) => !s.stub).sort((a, b) => a.start - b.start);
  const hostStart = rootRealSegs.length ? rootRealSegs[0].start : 960;
  const hostEnd = rootRealSegs.length ? rootRealSegs.at(-1).end : 1280;
  const hostStageBreaks = [];
  for (let i = 1; i < rootRealSegs.length; i += 1) {
    const prev = rootRealSegs[i - 1];
    const cur = rootRealSegs[i];
    const b = cur.start;
    // 仅采纳母机构连续存续内部的阶段更替缝（如三司→总计司改名缝），不把长期罢废复设的空档边界当内部阶段缝，
    // 避免所有随母机构一起启停的常设无变化下属被误吸入“阶段耦合变化群”。
    const isInternalSeam = Math.abs(cur.start - prev.end) <= 0.15;
    if (isInternalSeam && b > hostStart + 1 && b < hostEnd - 1 && !hostStageBreaks.some((x) => Math.abs(x - b) < 0.2)) {
      hostStageBreaks.push(b);
    }
  }

  // 不以直属数量切换拓扑判定。总览与抽屉共用变化群和其余直属的平铺计划。
  const allowUnifiedOverview = Boolean(
    (clusterOverview === true || (clusterOverview !== false && subordinateMode === "lens"))
    && (effectiveMode === "overview" || effectiveMode === "drawer"),
  );
  const allDirectContextItems = allowUnifiedOverview
    ? buildHostContextItems({
      hostLin: rootLin,
      childIds: directSubIds,
      focusSet: new Set(),
      seedSet: new Set(),
      lineages,
      transitions,
      orgById,
      hostSubtreeSet: core,
      outerCoreSet: core,
      drawerBadgesByLin: drillBadgesByLin,
      undatedIds,
      hasHostFocus: false,
      titleOf,
    })
    : [];
  const allDirectDated = allDirectContextItems.filter((it) => !it.isBroadBorrowed);
  const useClusteredOverview = allowUnifiedOverview && allDirectDated.length > 0;

  let overviewClusters = useClusteredOverview
    ? buildOverviewClusters(allDirectDated, {
      transitions,
      lineages,
      selfTrunk: rootHostIds,
      hostRange: [hostStart, hostEnd],
      hostStageBreaks,
    })
    : null;

  let overviewTopologyExpansion = null;
  const changeGroupKeyByLin = new Map();
  if (overviewClusters) {
    const filterFlatTracks = (trks, excludeSet) => {
      const out = [];
      for (const trk of trks || []) {
        if (trk.isPackedRow) {
          const kept = (trk.packedItems || []).filter((pi) => !(pi.members || []).every((m) => excludeSet.has(m.lineageId)));
          if (kept.length === 1) out.push(kept[0]);
          else if (kept.length >= 2) out.push({ ...trk, packedItems: kept, members: kept.flatMap((x) => x.members), count: kept.reduce((s, x) => s + x.count, 0) });
        } else if (!(trk.members || []).every((m) => excludeSet.has(m.lineageId))) {
          out.push(trk);
        }
      }
      return out;
    };

    const isDrawerPrimaryChild = (id) => {
      if (drillBadgesByLin.has(id)) return false;
      const parents = [...(subParentsOf.get(id) || [])];
      const drawerParents = parents.filter((pid) => drillBadgesByLin.has(pid));
      if (!drawerParents.length) return false;
      const l = lineages.get(id);
      const segs = (l?.segments || []).filter((s) => !s.stub && s.end > s.start + MOMENT_EPS);
      const drawerSpan = segs
        .filter((s) => drawerParents.includes(s.container))
        .reduce((acc, s) => acc + (s.end - s.start), 0);
      const directSpan = segs
        .filter((s) => rootLin && s.container === rootLin.id)
        .reduce((acc, s) => acc + (s.end - s.start), 0);
      return drawerSpan > directSpan;
    };

    const lineageExitsRootBottom = (id) => {
      if (!rootLin) return false;
      const l = lineages.get(id);
      if (!l) return false;
      const segs = (l.segments || []).filter((s) => !s.stub && s.end > s.start + MOMENT_EPS);
      const hasInRoot = segs.some((s) => s.container === rootLin.id || core.has(s.container));
      const hasOutsideRoot = segs.some((s) => s.container == null && s.start < hostEnd - MOMENT_EPS && s.end > hostStart + MOMENT_EPS);
      return hasInRoot && hasOutsideRoot;
    };

    const addAllTopologyGroups = () => {
      const groups = overviewClusters.topologyGroups || [];
      const coreExitsBottom = groups.some((grp) => (grp.tier ?? 0) === 0 && (grp.focusSeedIds || []).some((id) => !isDrawerPrimaryChild(id) && lineageExitsRootBottom(id)));
      groups.forEach((grp, gIdx) => {
        const tier = grp.tier ?? 2;
        // 当核心分署（tier 0，如三部）因脱离底边而沉至母框最底时，将其余变化团按 tier 2 → tier 1 排在上方，
        // 使与核心分署子司有跨层竖向连线的变化团（tier 1，如开拆司/勾院）紧贴在核心分署正上方、彻底不穿不相关变化团（粮料院）。
        const gk = coreExitsBottom ? ((2 - tier) * 1000 + gIdx) : gIdx;
        for (const sid of grp.focusSeedIds) {
          if (isDrawerPrimaryChild(sid)) continue;
          focusSubIds.add(sid);
          changeGroupKeyByLin.set(sid, gk);
        }
        for (const pid of grp.oneHopPartnerIds) {
          if (isDrawerPrimaryChild(pid)) continue;
          focusSubIds.add(pid);
          if (!changeGroupKeyByLin.has(pid)) changeGroupKeyByLin.set(pid, gk);
          if (rootLin && !grp.focusSeedSet.has(pid)) {
            peerHostOverrideByLin.set(pid, rootLin.id);
          }
        }
      });
      return groups.length;
    };

    const hasBottomExitingFocus = () => Boolean(rootLin) && [...focusSubIds].some(lineageExitsRootBottom);

    const excludeFromFlat = () => {
      const ex = new Set(focusSubIds);
      for (const id of directSubIds) {
        if (isDrawerPrimaryChild(id)) ex.add(id);
      }
      return ex;
    };

    if (effectiveMode === "drawer" && openDrawerLinIds.size > 0) {
      const drawerIdArr = [...openDrawerLinIds].filter((id) => directSubSet.has(id));
      const anchorDrawerId = drawerIdArr[0] ?? [...openDrawerLinIds][0];
      if (activeDrawerSubSeedLinId != null) {
        // 效果 A：在户部(三司分部)等部门抽屉内单击有跨部演变的二级司（如户部勾院、户部凭由司）
        // 停留在母机构画布内（不跳蓝色独立聚焦框），顶部仅原位亮出真实薄父壳 + 完整跨部流带，下方保留其余全部平铺兄弟条带
        const belowTracks = filterFlatTracks(overviewClusters.allFlatTracks || overviewClusters.tracks, focusSubIds);
        overviewTopologyExpansion = {
          clusterKey: `drawer:${anchorDrawerId}`,
          title: `${titleOf(activeDrawerSubSeedLinId)} 跨部演变`,
          count: activeDrawerSubClosureSize,
          isVirtualGroup: true,
          isDrawerSubFocus: true,
          strictTrunkOnly: true,
          hostDrawerTitle: titleOf(activeDrawerSubHostLinId),
          hostDrawerCount: (subChildrenOf.get(activeDrawerSubHostLinId) || new Set()).size,
          hostRange: [hostStart, hostEnd],
          memberLinIds: [...focusSubIds],
        };
        overviewClusters = {
          ...overviewClusters,
          aboveTracks: [],
          belowTracks,
          crossTrackLinks: [],
          topologyExpansion: overviewTopologyExpansion,
        };
      } else {
        // 打开部门抽屉（如户部[展开8司▾]、三司开拆司[展开3司▾]、左藏库[展开6司▾]）：
        // 保留顶部全部同层变化团原生 Port-Flow，且让该抽屉就在自己原本位置原位撑开（户部在变化团0原位撑开；三司开拆司/左藏库紧接变化团下方原位撑开），
        // 下方其余全部下属平铺条带原样保留，零灰线、零瞬移！
        const nextGroupIdx = addAllTopologyGroups();
        for (const dId of openDrawerLinIds) {
          focusSubIds.add(dId);
          if (!changeGroupKeyByLin.has(dId)) changeGroupKeyByLin.set(dId, nextGroupIdx);
        }
        const flatRest = filterFlatTracks(overviewClusters.flatTracks || overviewClusters.tracks, excludeFromFlat());
        const sinkFocusBottom = hasBottomExitingFocus();
        overviewTopologyExpansion = {
          clusterKey: `drawer:${anchorDrawerId}`,
          title: titleOf(anchorDrawerId),
          count: focusSubIds.size,
          isAllChangeGroups: true,
          isVirtualGroup: false,
          isDrawerSubFocus: false,
          strictTrunkOnly: true,
          hostRange: [hostStart, hostEnd],
          memberLinIds: [...focusSubIds],
        };
        overviewClusters = {
          ...overviewClusters,
          aboveTracks: sinkFocusBottom ? flatRest : [],
          belowTracks: sinkFocusBottom ? [] : flatRest,
          broadInAbove: sinkFocusBottom,
          crossTrackLinks: [],
          topologyExpansion: overviewTopologyExpansion,
        };
      }
    } else {
      // 默认全展开总览（不叠卡聚合！）：全部同层变化团并排原位 Port-Flow + 其余全部直属下属平铺展开；
      // 若变化团中存在向母框底边脱离/分出的边界子司，则把纯内驻平铺下属与未载起止条整体置于中上部（aboveTracks），
      // 让边界子司沉底贴边迈出，彻底消除瀑布拦腰穿带。
      addAllTopologyGroups();
      const flatRest = filterFlatTracks(overviewClusters.flatTracks || overviewClusters.tracks, excludeFromFlat());
      const sinkFocusBottom = hasBottomExitingFocus();
      overviewTopologyExpansion = {
        clusterKey: "overview:all_expanded",
        title: rootTitle,
        count: focusSubIds.size,
        isAllChangeGroups: true,
        isVirtualGroup: false,
        isDrawerSubFocus: false,
        strictTrunkOnly: true,
        hostRange: [hostStart, hostEnd],
        memberLinIds: [...focusSubIds],
      };
      overviewClusters = {
        ...overviewClusters,
        aboveTracks: sinkFocusBottom ? flatRest : [],
        belowTracks: sinkFocusBottom ? [] : flatRest,
        broadInAbove: sinkFocusBottom,
        crossTrackLinks: [],
        topologyExpansion: overviewTopologyExpansion,
      };
    }
  }

  const hasSubFocus = focusSubIds.size > 0;
  // 关键统一：凡处于叠卡总览（含原生 Port-Flow 中槽展开或子抽屉展开）时，严禁压缩为 45 条 4px 灰细线！
  const isCompressed = isSelfFocus || (hasSubFocus && !overviewTopologyExpansion);
  const contextIds = new Set(subCoreIds.filter((id) => !focusSubIds.has(id)));

  const claimedByOpenDrawers = new Set();
  for (const [hid, hSpec] of contextByHost) {
    if (rootLin && hid === rootLin.id) continue;
    for (const it of hSpec?.items || []) claimedByOpenDrawers.add(it.lineageId);
  }
  const rootContextItems = overviewClusters
    ? allDirectContextItems.filter((it) => !focusSubIds.has(it.lineageId))
    : buildHostContextItems({
      hostLin: rootLin,
      childIds: directSubIds.filter((id) => !claimedByOpenDrawers.has(id)),
      focusSet: focusSubIds,
      seedSet: seedSubIds,
      lineages,
      transitions,
      orgById,
      hostSubtreeSet: core,
      outerCoreSet: core,
      drawerBadgesByLin: drillBadgesByLin,
      undatedIds,
      hasHostFocus: hasSubFocus,
      titleOf,
    });

  if (rootLin) {
    contextByHost.set(rootLin.id, {
      hostLinId: rootLin.id,
      items: rootContextItems,
      hasSubFocus,
      isSelfFocus,
      isCompressed,
      overviewClusters,
    });
  }

  const keepStructuralSeeds = new Set([...selfStructural, ...focusSubIds]);
  const activeFocusPeers = new Set(keepStructuralSeeds);
  for (const tr of transitions) {
    if (!isStructural(tr)) continue;
    if (overviewTopologyExpansion && (tr.moment < hostStart - 1.5 || tr.moment > hostEnd + 1.5)) continue;
    if (keepStructuralSeeds.has(tr.source) || keepStructuralSeeds.has(tr.target)) {
      if (!contextIds.has(tr.source)) activeFocusPeers.add(tr.source);
      if (!contextIds.has(tr.target)) activeFocusPeers.add(tr.target);
    }
  }

  return {
    active: true,
    focusMode: effectiveMode,
    subordinatesHidden: false,
    hasSubordinates: true,
    isSelfFocus,
    hasSubFocus,
    isCompressed,
    totalSubCount: subCoreIds.length,
    directSubCount: directSubIds.length,
    undatedSubCount,
    focusSubIds,
    contextIds,
    contextItems: rootContextItems,
    contextByHost,
    drillBadgesByLin,
    rootSubToggle: makeRootSubToggle(true),
    openDrawerLinIds,
    peerHostOverrideByLin,
    activeFocusPeers,
    overviewClusters,
    overviewTopologyExpansion,
    changeGroupKeyByLin,
    expandedClusterKey: overviewClusters?.expandedClusterKey ?? null,
  };
}

/**
 * 将宿主（母机构或已展开的大型二级抽屉）内部的 Context 条目按同侧（above / below）与同去向组同行拼轨。
 */
export function packContextLanes(contextItems = [], {
  hasSubFocus = false,
  isSelfFocus = false,
  isCompressed = hasSubFocus || isSelfFocus,
  forcePlacement = null,
  overviewClusters = null,
  range = [960, 1280],
  availablePx = 960,
  textWidth = (s, size = 10.5) => String(s ?? "").length * size,
} = {}) {
  if (!contextItems.length && !overviewClusters?.tracks?.length) {
    return {
      aboveLanes: [],
      belowLanes: [],
      broadRows: [],
      broadItems: [],
      aboveH: 0,
      belowH: 0,
      broadH: 0,
      laneH: 0,
      laneGap: 0,
      chipH: 0,
      chipGapY: 0,
      hasSubFocus,
      isSelfFocus,
      isCompressed,
      clusterPlan: null,
    };
  }

  const [r0, r1] = range;
  const yearSpan = Math.max(1, r1 - r0);
  const yearsPerPx = yearSpan / Math.max(240, availablePx);
  const minYearGap = Math.max(2.2, yearSpan * 0.012);

  const datedItems = contextItems.filter((it) => !it.isBroadBorrowed);
  const broadItems = contextItems.filter((it) => it.isBroadBorrowed);

  const broadRows = [];
  const chipH = 18;
  const chipGapY = 4.5;
  const chipGapX = 6;
  const chipFont = 10.5;
  const maxRowPx = Math.max(260, availablePx - 24);
  if (!isCompressed && broadItems.length) {
    let curRow = [];
    let curX = 0;
    for (const item of broadItems) {
      const w = Math.min(maxRowPx, Math.ceil(textWidth(item.label, chipFont) + 16));
      if (curRow.length > 0 && curX + w > maxRowPx) {
        broadRows.push(curRow);
        curRow = [];
        curX = 0;
      }
      curRow.push({ item, relX: curX, w });
      curX += w + chipGapX;
    }
    if (curRow.length) broadRows.push(curRow);
  }
  const broadHeaderH = broadRows.length ? 16 : 0;
  const broadH = broadRows.length
    ? broadHeaderH + broadRows.length * chipH + (broadRows.length - 1) * chipGapY + 6
    : 0;

  // ── 无叠卡全展开总览排布（变化团全置顶原生 Port-Flow + 下方平铺直属实条，紧凑清晰零灰线）
  if (!isCompressed && (overviewClusters?.tracks?.length || overviewClusters?.belowTracks?.length || overviewClusters?.aboveTracks?.length)) {
    const CARD_H = 26;
    const DECK_DROP = 4.6;
    const SINGLE_H = 20;
    const TRACK_GAP = 6;
    const OPEN_HEAD_H = 24;
    const OPEN_PAD_TOP = 7;
    const OPEN_PAD_BOT = 9;
    const OPEN_MEMBER_H = 19.5;
    const OPEN_MEMBER_GAP = 8;
    const TOPO_HEAD_H = 22;

    const placeSlice = (sliceTracks) => {
      const placed = [];
      let cur = sliceTracks.length ? 6 : 0;
      for (let i = 0; i < sliceTracks.length; i += 1) {
        const trk = sliceTracks[i];
        if (trk.isPackedRow) {
          const hasClusterInRow = (trk.packedItems || []).some((pi) => pi.isCluster);
          const faceH = hasClusterInRow ? CARD_H : SINGLE_H;
          const deckDrop = hasClusterInRow ? DECK_DROP : 0;
          placed.push({
            ...trk,
            relY: cur,
            h: faceH + deckDrop,
            faceH,
            deckDrop,
            expandedLanes: [],
          });
          cur += faceH + deckDrop + (i + 1 < sliceTracks.length ? TRACK_GAP : 0);
        } else if (trk.isExpanded) {
          const forceOwnRowCluster = trk.kind === "cluster_change_group";
          const lanes = [];
          for (const item of trk.members) {
            const iStart = Math.max(r0, item.firstStart);
            const iEnd = Math.min(r1, item.lastEnd);
            if (iEnd <= iStart + MOMENT_EPS) continue;
            const badgeExtraPx = item.foldedCount > 0 ? textWidth(`展开${item.foldedCount}司 ▾`, 9.5) + 18 : 0;
            const labelYears = (textWidth(item.label, 11) + badgeExtraPx + 22) * yearsPerPx;
            const occupiedEnd = Math.min(r1, Math.max(iEnd, iStart + labelYears));
            const mustBeSolo = forceOwnRowCluster || item.foldedCount > 0 || (item.structEvents?.length > 0);
            let slot = null;
            if (!mustBeSolo) {
              for (const ln of lanes) {
                if (ln.lockedSingle) continue;
                if (ln.lastEnd + minYearGap <= iStart) {
                  slot = ln;
                  break;
                }
              }
            }
            if (!slot) {
              slot = { items: [], lastEnd: -Infinity, lockedSingle: mustBeSolo };
              lanes.push(slot);
            }
            slot.items.push(item);
            slot.lastEnd = Math.max(slot.lastEnd, occupiedEnd);
          }
          let innerY = OPEN_HEAD_H + OPEN_PAD_TOP;
          lanes.forEach((ln, idx) => {
            ln.relY = innerY;
            innerY += OPEN_MEMBER_H + (idx + 1 < lanes.length ? OPEN_MEMBER_GAP : 0);
          });
          const trayH = Math.max(OPEN_HEAD_H + OPEN_MEMBER_H + 16, innerY + OPEN_PAD_BOT);
          placed.push({
            ...trk,
            relY: cur,
            h: trayH,
            faceH: trayH,
            deckDrop: 0,
            headerH: OPEN_HEAD_H,
            memberH: OPEN_MEMBER_H,
            expandedLanes: lanes,
          });
          cur += trayH + (i + 1 < sliceTracks.length ? TRACK_GAP + 2 : 0);
        } else {
          const faceH = trk.isCluster ? CARD_H : SINGLE_H;
          const deckDrop = trk.isCluster ? DECK_DROP : 0;
          placed.push({
            ...trk,
            relY: cur,
            h: faceH + deckDrop,
            faceH,
            deckDrop,
            expandedLanes: [],
          });
          cur += faceH + deckDrop + (i + 1 < sliceTracks.length ? TRACK_GAP : 0);
        }
      }
      return { placed, height: sliceTracks.length ? cur + 6 : 0 };
    };

    const topoExp = overviewClusters.topologyExpansion || null;
    const aboveList = topoExp ? (overviewClusters.aboveTracks || []) : [];
    const belowList = topoExp ? (overviewClusters.belowTracks || []) : overviewClusters.tracks;
    const abovePlaced = placeSlice(aboveList);
    const belowPlaced = placeSlice(belowList);
    const topoHeaderH = topoExp?.isVirtualGroup ? TOPO_HEAD_H : 0;
    const broadInAbove = Boolean(overviewClusters.broadInAbove && broadH > 0);
    const datedAboveH = abovePlaced.height;
    const datedBelowH = belowPlaced.height;
    const aboveH = datedAboveH + (broadInAbove && datedAboveH > 0 ? 6 : 0) + (broadInAbove ? broadH : 0) + topoHeaderH;
    const belowH = datedBelowH + (!broadInAbove && datedBelowH > 0 && broadH > 0 ? 6 : 0) + (broadInAbove ? 0 : broadH);

    const clusterPlan = {
      tracks: [...abovePlaced.placed, ...belowPlaced.placed],
      crossTrackLinks: overviewClusters.crossTrackLinks || [],
      aboveTracks: abovePlaced.placed,
      belowTracks: belowPlaced.placed,
      topologyExpansion: topoExp,
      topologyHeaderRelY: topoExp?.isVirtualGroup ? (datedAboveH + (broadInAbove && datedAboveH > 0 ? 6 : 0) + (broadInAbove ? broadH : 0)) : null,
      topologyHeaderH: topoHeaderH,
      expandedClusterKey: overviewClusters.expandedClusterKey,
      hasExternalReceivers: false,
      height: aboveH + datedBelowH,
    };
    return {
      aboveLanes: [],
      belowLanes: [],
      aboveSections: [],
      belowSections: [],
      macroSummary: null,
      clusterPlan,
      broadRows,
      broadItems,
      broadHeaderH,
      broadInAbove,
      chipH,
      chipGapY,
      chipFont,
      datedAboveH,
      datedBelowH,
      aboveH,
      belowH,
      broadH,
      laneH: CARD_H,
      laneGap: TRACK_GAP,
      hasSubFocus,
      isSelfFocus,
      isCompressed,
    };
  }

  const macroSummary = null;
  const distinctSectionKeys = new Set(datedItems.map((it) => it.sectionKey).filter(Boolean));
  const useSections = false;
  const sectionCounts = new Map();
  for (const it of datedItems) {
    if (it.sectionKey) sectionCounts.set(it.sectionKey, (sectionCounts.get(it.sectionKey) || 0) + 1);
  }

  const packHalf = (items) => {
    const lanes = [];
    for (const item of items) {
      const iStart = Math.max(r0, item.firstStart);
      const iEnd = Math.min(r1, item.lastEnd);
      if (iEnd < iStart || (iEnd === iStart && !item.spans.some(s => s.monthOnly && s.start === iStart))) continue;
      const badgeExtraPx = !isCompressed && item.foldedCount > 0
        ? textWidth(`展开${item.foldedCount}司▾`, 9.5) + 18
        : 0;
      const labelYears = !isCompressed
        ? (textWidth(item.label, 10.5) + badgeExtraPx + 14) * yearsPerPx
        : 0;
      const occupiedEnd = Math.min(r1, Math.max(iEnd, iStart + labelYears));
      let placed = null;
      for (const lane of lanes) {
        if (useSections && lane.sectionKey !== item.sectionKey) continue;
        if (lane.destKey !== item.destKey) continue;
        if (lane.lastEnd + minYearGap <= iStart) {
          placed = lane;
          break;
        }
      }
      if (!placed) {
        placed = {
          sectionKey: item.sectionKey || "steady",
          sectionLabel: item.sectionLabel || "",
          destKey: item.destKey,
          destTitle: item.destTitle,
          destLinId: item.destLinId,
          destEntityId: item.destEntityId,
          destMoment: item.destMoment,
          items: [],
          lastEnd: -Infinity,
        };
        lanes.push(placed);
      }
      placed.items.push(item);
      placed.lastEnd = Math.max(placed.lastEnd, occupiedEnd);
      if (item.destMoment != null && (placed.destMoment == null || item.destMoment < placed.destMoment)) {
        placed.destMoment = item.destMoment;
      }
    }
    return lanes;
  };

  const normalizedDated = datedItems.map((it) => {
    if (forcePlacement === "above" || forcePlacement === "below") {
      it.placement = forcePlacement;
    }
    return it;
  });
  const aboveLanes = packHalf(normalizedDated.filter((it) => it.placement === "above"));
  const belowLanes = packHalf(normalizedDated.filter((it) => it.placement !== "above"));
  const totalLanes = aboveLanes.length + belowLanes.length;

  let laneH;
  let laneGap;
  if (isCompressed) {
    laneH = totalLanes > 28 ? 4.2 : 5.0;
    laneGap = totalLanes > 28 ? 2.0 : 2.5;
  } else {
    laneH = totalLanes > 24 ? 15.5 : 17.0;
    laneGap = totalLanes > 24 ? 3.4 : 4.0;
  }

  const SECTION_HEADER_H = 15;
  const SECTION_GAP = 5;
  const assignLaneY = (lanes) => {
    const sections = [];
    if (!lanes.length) return { height: 0, sections };
    let cursor = 3;
    let prevSec = null;
    for (let i = 0; i < lanes.length; i += 1) {
      const lane = lanes[i];
      if (useSections && lane.sectionKey !== prevSec) {
        if (prevSec != null) cursor += SECTION_GAP;
        sections.push({
          relY: cursor,
          h: SECTION_HEADER_H,
          sectionKey: lane.sectionKey,
          sectionLabel: lane.sectionLabel,
          count: sectionCounts.get(lane.sectionKey) || 0,
        });
        cursor += SECTION_HEADER_H;
        prevSec = lane.sectionKey;
      }
      lane.relY = cursor;
      cursor += laneH + (i + 1 < lanes.length ? laneGap : 0);
    }
    return { height: cursor + 3, sections };
  };
  const aboveLayout = assignLaneY(aboveLanes);
  const belowLayout = assignLaneY(belowLanes);
  const datedBelowH = belowLayout.height;

  return {
    aboveLanes,
    belowLanes,
    aboveSections: aboveLayout.sections,
    belowSections: belowLayout.sections,
    macroSummary,
    broadRows,
    broadItems,
    broadHeaderH,
    chipH,
    chipGapY,
    chipFont,
    datedBelowH,
    aboveH: aboveLayout.height,
    belowH: datedBelowH + (datedBelowH > 0 && broadH > 0 ? 6 : 0) + broadH,
    broadH,
    laneH,
    laneGap,
    hasSubFocus,
    isSelfFocus,
    isCompressed,
  };
}

/**
 * 统计母机构展开态下的宏观时序摘要：
 * 1. series：在位直属司局数量随时间的精确阶梯曲线（起点、峰值、末值）；
 * 2. bursts：发生 >= 2 项直属始设/罢废/改名/并分改置事件的密集变革年份脉冲。
 */
function computeMacroSummary(items, [r0, r1]) {
  if (!items.length || !(r1 > r0 + MOMENT_EPS)) return null;
  const deltas = new Map();
  const addDelta = (t, d) => {
    const tc = Math.max(r0, Math.min(r1, t));
    const k = Number(tc.toFixed(4));
    deltas.set(k, (deltas.get(k) || 0) + d);
  };
  const burstMap = new Map();
  const addBurst = (t, kind, title) => {
    if (!Number.isFinite(t) || t < r0 + 0.4 || t > r1 - 0.1) return;
    const yr = Math.floor(t + 1e-6);
    if (!burstMap.has(yr)) burstMap.set(yr, { year: yr, t, count: 0, titles: new Set(), kinds: new Set() });
    const b = burstMap.get(yr);
    b.count += 1;
    if (title) b.titles.add(title);
    if (kind) b.kinds.add(kind);
  };

  for (const it of items) {
    // 合并同一谱系内相接分段，避免改名处重复计数
    const merged = [];
    for (const sp of [...(it.spans || [])].sort((a, b) => a.start - b.start)) {
      const a = Math.max(r0, sp.start);
      const b = Math.min(r1, sp.end);
      if (b <= a + MOMENT_EPS) continue;
      const last = merged.at(-1);
      if (last && a <= last.end + 0.05) last.end = Math.max(last.end, b);
      else merged.push({ start: a, end: b });
    }
    for (const sp of merged) {
      addDelta(sp.start, 1);
      addDelta(sp.end, -1);
    }
    if (it.startAttested && it.firstStart > r0 + 0.5) addBurst(it.firstStart, "设", it.shortLabel);
    if (it.abolished && it.lastEnd < r1 - 0.5) addBurst(it.lastEnd, "废", it.shortLabel);
    for (const ev of it.structEvents || []) addBurst(ev.moment, "分合", it.shortLabel);
    for (const rn of it.renameMoments || []) addBurst(rn.moment, "改名", it.shortLabel);
  }

  const pts = [...deltas.keys()].sort((a, b) => a - b);
  if (!pts.length) return null;
  const series = [];
  let cur = 0;
  let maxCount = 0;
  let peakT = r0;
  if (pts[0] > r0 + 1e-4) series.push({ t: r0, count: 0 });
  for (const t of pts) {
    cur = Math.max(0, cur + (deltas.get(t) || 0));
    series.push({ t, count: cur });
    if (cur > maxCount) {
      maxCount = cur;
      peakT = t;
    }
  }
  if (series.at(-1).t < r1 - 1e-4) series.push({ t: r1, count: series.at(-1).count });
  const startCount = series.find((p) => p.t <= r0 + 0.5)?.count ?? series[0].count;
  const endCount = series.filter((p) => p.t < r1 - 0.1).at(-1)?.count ?? cur;
  const bursts = [...burstMap.values()]
    .filter((b) => b.count >= 2)
    .sort((a, b) => a.year - b.year)
    .map((b) => ({
      year: b.year,
      t: Math.max(r0, Math.min(r1, b.year + 0.35)),
      count: b.count,
      sample: [...b.titles].slice(0, 4).join("、"),
      kinds: [...b.kinds].join("/"),
    }));
  return { series, startCount, endCount, maxCount, peakT, bursts };
}

// 原位聚焦只切换观察主体。保留完整载荷和物化标志，统一由 buildTrackModel
// 在编译原子操作、改名谱系及在编区间后决定哪些机构参演、哪些仅作外框。
export function buildInCanvasFocusRaw(raw, subFocusId, subFocusTitle = "") {
  if (!raw || subFocusId == null) return raw;
  const id = Number(subFocusId);
  const match = (org) => org?.id === id;
  const target = raw.allOrgs?.find(match) ?? raw.orgs?.find(match);
  if (!target) return raw;
  return {
    ...raw,
    roots: [id],
    meta: {
      ...raw.meta,
      case: {
        ...raw.meta?.case,
        inCanvasFocus: true,
        rootIds: [id],
        rootIdentityIds: [id],
        rootTitle: subFocusTitle || target.title || String(id),
      },
    },
  };
}
