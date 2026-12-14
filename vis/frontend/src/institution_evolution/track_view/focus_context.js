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
import { MOMENT_EPS, linkKind } from "./track_model.js";

export const DEFAULT_FOCUS_CONTEXT_THRESHOLD = 12;

const byId = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });

const isStructural = (tr) => tr.shape !== "duty" && tr.shape !== "duty_shared";

const isAbolishExit = (kind) => /abolish|remove|deactivate|incorporate|merge|reorganize|split_whole/.test(String(kind || ""));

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
      shape: tr.shape,
      kind: tr.kind,
      direction,
      partnerLinId,
      partnerTitle,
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

    const extSegs = [];
    for (const seg of realSegs) {
      const raws = seg.rawContainers || [];
      const inHost = !raws.length || raws.some((cid) => hostSubtreeSet.has(cid));
      const extContainerIds = raws.filter((cid) => !destBoundarySet.has(cid) && lineages.has(cid));
      const extRawEntityIds = (seg.parentEntityIds || [])
        .map((pid) => Number(pid))
        .filter((pid) => Number.isFinite(pid) && !destBoundaryEntityIds.has(pid));
      if (inHost) {
        const last = coreSpans.at(-1);
        if (last && Math.abs(last.end - seg.start) < 0.02 && last.entityId === seg.entityId) {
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
      } else if (extContainerIds.length || extRawEntityIds.length) {
        extSegs.push({ seg, extContainerIds, extRawEntityIds });
      }
    }
    const lastCoreEnd = coreSpans.length ? Math.max(...coreSpans.map((sp) => sp.end)) : -Infinity;
    const finalExt = extSegs.find(({ seg }) => seg.start >= lastCoreEnd - 0.05) || null;
    if (finalExt) {
      if (finalExt.extContainerIds.length) {
        destLinId = finalExt.extContainerIds[0];
        const dLin = lineages.get(destLinId);
        destEntityId = dLin?.members?.[0] ?? null;
        destTitle = dLin ? (dLin.segments.find((s) => !s.stub)?.label || titleOf(destEntityId)) : null;
      } else if (finalExt.extRawEntityIds.length) {
        destEntityId = finalExt.extRawEntityIds[0];
        destTitle = titleOf(destEntityId) || null;
      }
      destMoment = finalExt.seg.start;
    }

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

    // 若段内未捕获到后期外部改隶（如母机构展示区间止于 1086 而改隶记录在 affiliationRecords 中），
    // 兜底检查成员 orgs 的后期/改隶 affiliationRecords，严格排除官职名与核心内部机构。
    const memberOrgs = lin.members.map((eid) => orgById.get(eid)).filter(Boolean);
    if (destTitle == null) {
      const extAffCands = [];
      const looksLikeOfficeTitle = (t) => /(?:使|官|郎|丞|令|判|知|提举)$/.test(String(t || ""))
        && !/(?:司|院|监|寺|省|部|府|局|署|馆|阁|仓|库|场|务|案|房|班|军|卫)$/.test(String(t || ""));
      for (const org of memberOrgs) {
        for (const rec of org.affiliationRecords || []) {
          const pid = Number(rec.parent);
          if (!Number.isFinite(pid) || destBoundaryEntityIds.has(pid)) continue;
          const pTitle = String(rec.parentTitle || titleOf(pid) || "").trim();
          if (!pTitle || looksLikeOfficeTitle(pTitle)) continue;
          const m = Number.isFinite(rec.targetMoment)
            ? rec.targetMoment
            : (Number.isFinite(rec.sourceMoment) ? rec.sourceMoment : null);
          const hint = String(rec.sequenceHint || "");
          const isExplicitReaff = /后隶|改隶|拨隶|归隶|改属/.test(hint);
          const isLateMoment = m != null && m >= Math.max(firstStart + 1, hostMaxEnd - 18);
          if (!isExplicitReaff && !isLateMoment) continue;
          let matchedLinId = null;
          for (const [lid, candLin] of lineages) {
            if (candLin.members?.includes(pid)) {
              matchedLinId = lid;
              break;
            }
          }
          extAffCands.push({
            parent: pid,
            title: pTitle,
            linId: matchedLinId,
            moment: m ?? lastEnd,
            isExplicitReaff,
          });
        }
      }
      if (extAffCands.length) {
        extAffCands.sort((a, b) =>
          Number(b.isExplicitReaff) - Number(a.isExplicitReaff)
          || b.moment - a.moment
          || a.title.localeCompare(b.title, "zh-Hans-CN"),
        );
        const bestExt = extAffCands[0];
        destEntityId = bestExt.parent;
        destTitle = bestExt.title;
        destLinId = bestExt.linId;
        destMoment = bestExt.moment;
      }
    }

    const lastSpan = spans.at(-1);
    const abolished = destTitle == null && isAbolishExit(lastSpan?.exitKind);
    const destKey = destTitle ? `dest:${destTitle}` : "__self__";
    destGroupCounts.set(destKey, (destGroupCounts.get(destKey) || 0) + 1);

    const drillBadge = drawerBadgesByLin.get(id) || null;
    const foldedCount = drillBadge?.count || 0;

    const rawStructEvs = (structEventsByLin.get(id) || [])
      .filter((ev) => ev.moment >= hostMinStart - 1.5 && ev.moment <= hostMaxEnd + 1.5)
      .sort((a, b) => a.moment - b.moment);
    const structEvents = [];
    for (const ev of rawStructEvs) {
      const existing = structEvents.find((prev) =>
        Math.abs(prev.moment - ev.moment) < 0.05 && prev.shape === ev.shape && prev.direction === ev.direction);
      if (existing) {
        if (ev.partnerTitle && !existing.partners.includes(ev.partnerTitle)) {
          existing.partners.push(ev.partnerTitle);
        }
      } else {
        structEvents.push({
          ...ev,
          partners: ev.partnerTitle ? [ev.partnerTitle] : [],
        });
      }
    }
    const renameMoments = [];
    for (let i = 1; i < spans.length; i += 1) {
      if (spans[i].label && spans[i - 1].label && spans[i].label !== spans[i - 1].label
        && Math.abs(spans[i].start - spans[i - 1].end) <= 0.6) {
        renameMoments.push({ moment: spans[i].start, from: spans[i - 1].label, to: spans[i].label });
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
  const subCoreIds = [...core].filter((id) => !selfTrunk.has(id) && lineages.has(id));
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
      (seg) => !seg.stub && (seg.rawContainers || []).some((cid) => selfTrunk.has(cid)),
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
      if (selfTrunk.has(nb)) return false;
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
  for (const sid of selfTrunk) {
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
    const b = rootRealSegs[i].start;
    if (b > hostStart + 1 && b < hostEnd - 1 && !hostStageBreaks.some((x) => Math.abs(x - b) < 0.8)) {
      hostStageBreaks.push(b);
    }
  }

  // 在 overview 与 drawer（点击子机构「展开N司 ▾」）两种模式下统一保持叠卡总览骨架，彻底消灭 45 条 4px 灰细线！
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
  const useClusteredOverview = Boolean(allowUnifiedOverview && allDirectDated.length > 10);

  let overviewClusters = useClusteredOverview
    ? buildOverviewClusters(allDirectDated, {
      transitions,
      lineages,
      selfTrunk,
      hostTitle: rootTitle,
      hostRange: [hostStart, hostEnd],
      hostStageBreaks,
      expandedClusterKey: effectiveMode === "drawer" ? null : expandedClusterKey,
      openDrawerLinIds,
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

    const addAllTopologyGroups = () => {
      const groups = overviewClusters.topologyGroups || [];
      groups.forEach((grp, gIdx) => {
        for (const sid of grp.focusSeedIds) {
          focusSubIds.add(sid);
          changeGroupKeyByLin.set(sid, gIdx);
        }
        for (const pid of grp.oneHopPartnerIds) {
          focusSubIds.add(pid);
          if (!changeGroupKeyByLin.has(pid)) changeGroupKeyByLin.set(pid, gIdx);
          if (rootLin && !grp.focusSeedSet.has(pid)) {
            peerHostOverrideByLin.set(pid, rootLin.id);
          }
        }
      });
      return groups.length;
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
        const belowTracks = filterFlatTracks(overviewClusters.flatTracks || overviewClusters.tracks, focusSubIds);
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
          aboveTracks: [],
          belowTracks,
          crossTrackLinks: [],
          topologyExpansion: overviewTopologyExpansion,
        };
      }
    } else {
      // 默认全展开总览（不叠卡聚合！）：全部同层变化团并排原位 Port-Flow 置顶 + 其余全部直属下属直接平铺展开
      addAllTopologyGroups();
      const belowTracks = filterFlatTracks(overviewClusters.flatTracks || overviewClusters.tracks, focusSubIds);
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
        aboveTracks: [],
        belowTracks,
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

  const hasExternalReceivers = false;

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
    hasExternalReceivers,
  };
}

/**
 * 纯变化群 + 真实时序保真叠卡归组（彻底去除按外部改隶去向硬分桶，全图一套逻辑，展开任意变化群或子机构均走原生 Port-Flow 不打架）：
 * 1. 每个紧密连通的单一演变变化群（如 三部↔左/右计司、东西八作司、勾院变化群、凭由理欠变化群、粮料院变化群）独立成组，
 *    标记 expandMode="topology"，单击直接推入原生 track_view Port-Flow 中槽（严格限定本群 2–7 司，绝不混装无关链或拉入无关大上级框）；
 * 2. 其余无分合的平行直属机构严格按真实时间形态分组（同步多段孪生、全期共存、陆续增置错步包络、短命紧凑水平复用），
 *    折叠卡绝不伪造满宽连续与个体始废端帽，展开采用无封闭框的轻量左括线列表；
 * 3. 单纯的外部改隶去向不再充当强行分组桶，改由展开实条上的清晰石青「→去向」注记及双击/详图后的完整外部上级框表达。
 */
export function buildOverviewClusters(datedItems = [], {
  transitions = [],
  lineages = new Map(),
  selfTrunk = new Set(),
  hostTitle = "",
  hostRange = null,
  hostStageBreaks = [],
  expandedClusterKey = null,
} = {}) {
  if (!datedItems.length) return null;

  const byIdMap = new Map(datedItems.map((it) => [it.lineageId, it]));
  const allIds = new Set(datedItems.map((it) => it.lineageId));
  const hostStart = hostRange?.[0] ?? Math.min(...datedItems.map((it) => it.firstStart));
  const hostEnd = hostRange?.[1] ?? Math.max(...datedItems.map((it) => it.lastEnd));
  const hostSpan = Math.max(10, hostEnd - hostStart);

  // 母机构时间窗内的有效结构演变边（去除同刻互指噪音如 南作坊↔北作坊@976.9）
  const rawWinTrans = transitions.filter((tr) => (
    isStructural(tr)
    && Number.isFinite(tr.moment)
    && tr.moment >= hostStart - 1.5
    && tr.moment <= hostEnd + 1.5
    && allIds.has(tr.source)
    && allIds.has(tr.target)
    && tr.source !== tr.target
  ));
  const winTrans = rawWinTrans.filter((tr) => !rawWinTrans.some(
    (rev) => rev !== tr && rev.source === tr.target && rev.target === tr.source && Math.abs(rev.moment - tr.moment) < 0.1,
  ));

  // 全图（含 1 跳过渡中间机构与二级伙伴）在母机构时间窗内的真实 E_T 边，供单变化群原生 Port-Flow 精准采集 1 跳对端
  const rawAllWinTrans = transitions.filter((tr) => (
    isStructural(tr)
    && Number.isFinite(tr.moment)
    && tr.moment >= hostStart - 1.5
    && tr.moment <= hostEnd + 1.5
    && tr.source !== tr.target
    && !selfTrunk.has(tr.source)
    && !selfTrunk.has(tr.target)
  ));
  const allWinTrans = rawAllWinTrans.filter((tr) => !rawAllWinTrans.some(
    (rev) => rev !== tr && rev.source === tr.target && rev.target === tr.source && Math.abs(rev.moment - tr.moment) < 0.1,
  ));

  // 严格分层判定（方案 1）：凡在母机构时间窗内隶属于其他真实中层上级（非 selfTrunk，如户部/盐铁部/度支部）的二级机构，
  // 严禁在母机构一级总览中被当作 1 跳伙伴或桥接点拉入（跨层全貌由双击进入单体详图呈现）。
  const isCrossLayerChild = (linId) => {
    if (allIds.has(linId)) return false;
    const lin = lineages.get(linId);
    if (!lin) return true;
    for (const seg of lin.segments || []) {
      if (seg.stub || seg.end <= hostStart + 1e-6 || seg.start >= hostEnd - 1e-6) continue;
      for (const cid of seg.rawContainers || []) {
        if (cid !== linId && !selfTrunk.has(cid) && lineages.has(cid)) {
          return true;
        }
      }
    }
    return false;
  };

  const collectOneHopPartners = (seedIds) => {
    const seedSet = new Set(seedIds);
    const partners = new Set();
    for (const tr of allWinTrans) {
      if (seedSet.has(tr.source) && !seedSet.has(tr.target)) {
        const lin = lineages.get(tr.target);
        if (lin && !lin.isPureExternal && !isCrossLayerChild(tr.target)) partners.add(tr.target);
      } else if (seedSet.has(tr.target) && !seedSet.has(tr.source)) {
        const lin = lineages.get(tr.source);
        if (lin && !lin.isPureExternal && !isCrossLayerChild(tr.source)) partners.add(tr.source);
      }
    }
    return [...partners];
  };

  const sampleSummary = (members, maxNames = 3) => {
    const names = members.map((m) => m.shortLabel).filter((v, i, arr) => arr.indexOf(v) === i);
    const head = names.slice(0, maxNames).join("、");
    return names.length > maxNames ? `${head}等` : head;
  };

  // 计算簇的真实占用时间段（保留共同断口，绝不伪造满宽连续）与错峰入场/离场包络
  const computeCardSpans = (members, sharedPartnerLinks = [], suppressGapBridge = false) => {
    const raw = [];
    for (const m of members) {
      for (const sp of m.spans || []) {
        const a = Math.max(hostStart, sp.start);
        const b = Math.min(hostEnd, sp.end);
        if (b > a + 0.05) raw.push({ start: a, end: b, linId: m.lineageId });
      }
    }
    if (!raw.length) {
      return {
        cardSpans: [{ start: hostStart, end: hostEnd, staggerStart: null, staggerEnd: null }],
        cardGaps: [],
      };
    }
    raw.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [{ start: raw[0].start, end: raw[0].end, parts: [raw[0]] }];
    for (let i = 1; i < raw.length; i += 1) {
      const cur = raw[i];
      const last = merged[merged.length - 1];
      if (cur.start <= last.end + 1.0) {
        last.end = Math.max(last.end, cur.end);
        last.parts.push(cur);
      } else {
        merged.push({ start: cur.start, end: cur.end, parts: [cur] });
      }
    }
    const cardSpans = merged.map((seg) => {
      const byLin = new Map();
      for (const p of seg.parts) {
        const cur = byLin.get(p.linId);
        if (!cur) byLin.set(p.linId, { start: p.start, end: p.end });
        else {
          cur.start = Math.min(cur.start, p.start);
          cur.end = Math.max(cur.end, p.end);
        }
      }
      const spanList = [...byLin.values()];
      let staggerStart = null;
      let staggerEnd = null;
      if (spanList.length >= 2) {
        const earliestStart = Math.min(...spanList.map((s) => s.start));
        const latestStart = Math.max(...spanList.map((s) => s.start));
        const earliestEnd = Math.min(...spanList.map((s) => s.end));
        const latestEnd = Math.max(...spanList.map((s) => s.end));
        if (latestStart - earliestStart >= 7 && earliestEnd > latestStart + 4) {
          staggerStart = { from: earliestStart, to: latestStart };
        }
        if (latestEnd - earliestEnd >= 7 && earliestEnd > latestStart + 4) {
          staggerEnd = { from: earliestEnd, to: latestEnd };
        }
      }
      return { start: seg.start, end: seg.end, staggerStart, staggerEnd };
    });

    const cardGaps = [];
    if (!suppressGapBridge) {
      for (let i = 0; i < cardSpans.length - 1; i += 1) {
        const t0 = cardSpans[i].end;
        const t1 = cardSpans[i + 1].start;
        if (t1 - t0 < 0.8) continue;
        const outCo = sharedPartnerLinks.find((c) => c.direction === "out" && Math.abs(c.moment - t0) <= 1.8);
        const inCo = sharedPartnerLinks.find((c) => c.direction === "in" && Math.abs(c.moment - t1) <= 1.8);
        const parts = [];
        if (outCo?.partnerTitle) parts.push(`期间合为${outCo.partnerTitle}`);
        if (inCo?.partnerTitle && !parts.length) parts.push(`自${inCo.partnerTitle}复分`);
        cardGaps.push({
          t0,
          t1,
          tip: parts.length ? `${parts.join("，")}（单击展开变化群拓扑）` : "此期间暂罢或改隶（单击展开明细）",
        });
      }
    }
    return { cardSpans, cardGaps };
  };

  const makeTrack = ({
    key,
    toggleKey = null,
    kind,
    title,
    subtitle = "",
    members,
    preserveOrder = false,
    suppressGapBridge = false,
    allowPackShort = false,
    expandMode = "tray",
  }) => {
    const ordered = preserveOrder
      ? [...members]
      : [...members].sort((a, b) => (
        b.foldedCount - a.foldedCount
        || a.firstStart - b.firstStart
        || byId(a.lineageId, b.lineageId)
      ));
    const start = Math.min(...ordered.map((m) => m.firstStart));
    const end = Math.max(...ordered.map((m) => m.lastEnd));
    const memberLinSet = new Set(ordered.map((m) => m.lineageId));
    const internalFlows = winTrans.filter((tr) => memberLinSet.has(tr.source) && memberLinSet.has(tr.target));

    const coBucket = new Map();
    for (const m of ordered) {
      for (const ev of m.structEvents || []) {
        if (ev.partnerLinId == null || memberLinSet.has(ev.partnerLinId)) continue;
        if (!Number.isFinite(ev.moment) || ev.moment < hostStart - 1.5 || ev.moment > hostEnd + 1.5) continue;
        const dir = ev.direction === "in" ? "in" : "out";
        const bKey = `${ev.partnerLinId}:${dir}:${Math.round(ev.moment * 2)}`;
        if (!coBucket.has(bKey)) {
          coBucket.set(bKey, {
            partnerLinId: ev.partnerLinId,
            partnerTitle: ev.partnerTitle || "",
            direction: dir,
            moment: ev.moment,
            shape: ev.shape || (dir === "in" ? "split_whole" : "merge_synth"),
            memberLinIds: [],
          });
        }
        const b = coBucket.get(bKey);
        if (!b.memberLinIds.includes(m.lineageId)) b.memberLinIds.push(m.lineageId);
      }
    }
    const sharedPartnerLinks = [...coBucket.values()]
      .filter((b) => b.memberLinIds.length >= 2)
      .sort((a, b) => a.moment - b.moment);

    const { cardSpans, cardGaps } = computeCardSpans(ordered, sharedPartnerLinks, suppressGapBridge);
    const effToggleKey = toggleKey || key;
    const isCluster = ordered.length >= 2;
    const isExpanded = Boolean(isCluster && expandedClusterKey && expandedClusterKey === effToggleKey && expandMode === "tray");
    // 12 方案 §2 & §3.2：折叠叠卡是聚合容器，严禁继承个别成员的始置双线与朱砂罢废红帽
    const abolished = !isCluster && Boolean(ordered[0]?.abolished);
    const startAttested = !isCluster && Boolean(ordered[0]?.startAttested);
    const uncertainStart = ordered.every((m) => !m.startAttested);
    const totalSubChildren = ordered.reduce((acc, m) => acc + (m.foldedCount || 0), 0);

    return {
      key,
      toggleKey: effToggleKey,
      kind,
      title,
      subtitle,
      members: ordered,
      count: ordered.length,
      totalSubChildren,
      isCluster,
      isExpanded,
      expandMode,
      start,
      end,
      cardSpans,
      cardGaps,
      startAttested,
      uncertainStart,
      abolished,
      destTitle: null,
      destEntityId: null,
      destLinId: null,
      destMoment: null,
      overflowExternal: false,
      allowPackShort,
      topoBadges: [],
      internalFlows,
      sharedPartnerLinks,
    };
  };

  // ── 阶段 1：母子阶段耦合变化群（如三司总计司 993.8–995.0 对应的「户部/盐铁/度支 ↔ 左/右计司」5 司）
  const claimed = new Set();
  const coupledTracks = [];
  const topologyGroupSpecs = new Map();
  if (hostStageBreaks.length) {
    const gapSigOf = (it) => (it.spans || [])
      .map((s) => `${Math.round(Math.max(hostStart, s.start))}-${Math.round(Math.min(hostEnd, s.end))}`)
      .join("|");
    const touchesHostBreak = (it) => (it.spans || []).some((s) => hostStageBreaks.some((bk) => (
      (s.start > hostStart + 1 && Math.abs(s.start - bk) <= 1.2)
      || (s.end < hostEnd - 1 && Math.abs(s.end - bk) <= 1.2)
    )));
    const bySig = new Map();
    for (const it of datedItems) {
      if (!touchesHostBreak(it)) continue;
      const sig = gapSigOf(it);
      if (!bySig.has(sig)) bySig.set(sig, []);
      bySig.get(sig).push(it);
    }
    const coupledGroups = [...bySig.values()]
      .filter((arr) => arr.length >= 2)
      .sort((a, b) => {
        const spanA = Math.max(...a.map((m) => m.lastEnd)) - Math.min(...a.map((m) => m.firstStart));
        const spanB = Math.max(...b.map((m) => m.lastEnd)) - Math.min(...b.map((m) => m.firstStart));
        return spanB - spanA || b.reduce((s, m) => s + m.foldedCount, 0) - a.reduce((s, m) => s + m.foldedCount, 0);
      });
    if (coupledGroups.length >= 2) {
      const coupledToggleKey = `cl:chg:coupled:${coupledGroups[0][0].lineageId}`;
      const allCoupledMembers = coupledGroups.flat();
      for (const m of allCoupledMembers) claimed.add(m.lineageId);
      const coupledSeeds = allCoupledMembers.map((m) => m.lineageId);
      const coupledPartners = collectOneHopPartners(coupledSeeds);
      const useTopoCoupled = coupledSeeds.length + coupledPartners.length <= 10;
      const coupledTitle = coupledGroups.map((g) => sampleSummary(g, 3)).join(" ↔ ");
      if (useTopoCoupled) {
        topologyGroupSpecs.set(coupledToggleKey, {
          toggleKey: coupledToggleKey,
          title: coupledTitle,
          directCount: coupledSeeds.length,
          focusSeedIds: coupledSeeds,
          focusSeedSet: new Set(coupledSeeds),
          oneHopPartnerIds: coupledPartners,
        });
      }
      coupledGroups.forEach((grp, idx) => {
        const hasMultiSeg = grp.every((m) => (m.spans?.length || 0) >= 2);
        const grpSpan = Math.max(...grp.map((m) => m.lastEnd)) - Math.min(...grp.map((m) => m.firstStart));
        const isShortFill = !hasMultiSeg && grpSpan < hostSpan * 0.35;
        coupledTracks.push(makeTrack({
          key: `cl:coupled:${idx}:${grp[0].lineageId}`,
          toggleKey: useTopoCoupled ? coupledToggleKey : undefined,
          kind: isShortFill ? "cluster_coupled_short" : "cluster_divisions",
          title: sampleSummary(grp, 3),
          members: grp,
          suppressGapBridge: hasMultiSeg,
          expandMode: useTopoCoupled ? "topology" : "tray",
        }));
      });
    }
  }

  // ── 阶段 2：按纯 E_T 连通分量划分全部独立变化群（不再受外部改隶桶干扰，每组 = 1 个独立清晰的变化拓扑！）
  const remAfterCoupled = datedItems.filter((it) => !claimed.has(it.lineageId));
  const remIds = new Set(remAfterCoupled.map((it) => it.lineageId));
  const etAdj = new Map();
  const addEtEdge = (a, b) => {
    if (!remIds.has(a) || !remIds.has(b) || a === b) return;
    if (!etAdj.has(a)) etAdj.set(a, new Set());
    if (!etAdj.has(b)) etAdj.set(b, new Set());
    etAdj.get(a).add(b);
    etAdj.get(b).add(a);
  };
  for (const tr of winTrans) addEtEdge(tr.source, tr.target);
  const sharedMidMap = new Map();
  for (const it of remAfterCoupled) {
    for (const ev of it.structEvents || []) {
      if (ev.partnerLinId == null || remIds.has(ev.partnerLinId) || claimed.has(ev.partnerLinId)) continue;
      // 允许经由共同的二级伙伴把同层 L1 机构（如三司勾院与三司都勾院）归入同一 L1 变化团并排紧邻，
      // 严禁把二级子机构本身拉入 L1（collectOneHopPartners 内仍严格受 isCrossLayerChild 门禁约束）
      if (!sharedMidMap.has(ev.partnerLinId)) sharedMidMap.set(ev.partnerLinId, []);
      const arr = sharedMidMap.get(ev.partnerLinId);
      if (!arr.includes(it.lineageId)) arr.push(it.lineageId);
    }
  }
  for (const list of sharedMidMap.values()) {
    if (list.length >= 2 && list.length <= 6) {
      for (let i = 1; i < list.length; i += 1) addEtEdge(list[0], list[i]);
    }
  }

  const seenComp = new Set();
  const changeGroupTracks = [];
  const unlinkedItems = [];
  for (const it of remAfterCoupled) {
    if (seenComp.has(it.lineageId)) continue;
    const hasLink = (etAdj.get(it.lineageId)?.size || 0) > 0;
    if (hasLink) {
      const comp = [];
      const q = [it.lineageId];
      seenComp.add(it.lineageId);
      while (q.length) {
        const cur = q.shift();
        comp.push(byIdMap.get(cur));
        for (const nb of etAdj.get(cur) || []) {
          if (!seenComp.has(nb)) {
            seenComp.add(nb);
            q.push(nb);
          }
        }
      }
      comp.sort((a, b) => a.firstStart - b.firstStart || byId(a.lineageId, b.lineageId));
      const seeds = comp.map((m) => m.lineageId);
      const partners = collectOneHopPartners(seeds);
      const canUseNativeTopo = comp.length >= 2 && comp.length <= 8 && (seeds.length + partners.length) <= 10;
      const gKey = `cl:chg:${comp[0].lineageId}`;
      const gTitle = `变化群 · ${sampleSummary(comp, 3)}`;
      if (canUseNativeTopo) {
        topologyGroupSpecs.set(gKey, {
          toggleKey: gKey,
          title: gTitle,
          directCount: comp.length,
          focusSeedIds: seeds,
          focusSeedSet: new Set(seeds),
          oneHopPartnerIds: partners,
        });
      }
      changeGroupTracks.push(makeTrack({
        key: gKey,
        kind: "cluster_change_group",
        title: gTitle,
        members: comp,
        preserveOrder: true,
        expandMode: canUseNativeTopo ? "topology" : "tray",
      }));
    } else {
      seenComp.add(it.lineageId);
      unlinkedItems.push(it);
    }
  }
  changeGroupTracks.sort((a, b) => a.start - b.start || b.count - a.count);

  // ── 阶段 3：不叠卡聚合！将全部非原生拓扑直属下属直接平铺展开，仅将不重叠的短命条带紧凑同行排布
  const makeSingleFlatTrack = (it, allowPack = false) => makeTrack({
    key: `cl:flat:${it.lineageId}`,
    kind: it.foldedCount > 0 ? "single_division" : "single_item",
    title: it.shortLabel,
    members: [it],
    allowPackShort: allowPack,
  });

  // 收集全部原生拓扑变化团（数据驱动紧邻排布：核心分署耦合团 → 与其二级抽屉子司存在跨层分合的直属团 → 其余独立变化团）
  // 这样展开户部/盐铁/度支抽屉时，户部勾院/凭由司的竖向分合连线直接短距落到紧邻下方的三司勾院/都勾院/都凭由司，绝不横穿粮料院与八作司
  const rawTopoSpecs = [...topologyGroupSpecs.values()];
  const isCoreCoupledSpec = (spec) => String(spec.toggleKey || "").startsWith("cl:chg:coupled:");
  const coreHubIds = new Set();
  for (const spec of rawTopoSpecs) {
    if (!isCoreCoupledSpec(spec)) continue;
    for (const sid of spec.focusSeedIds || []) coreHubIds.add(sid);
  }
  const coreHubChildIds = new Set();
  if (coreHubIds.size) {
    for (const lin of lineages.values()) {
      if ((lin.segments || []).some((s) => !s.stub && (s.rawContainers || []).some((cid) => coreHubIds.has(cid)))) {
        coreHubChildIds.add(lin.id);
      }
    }
  }
  const linksToCoreHubChildren = (spec) => {
    if (!coreHubChildIds.size) return false;
    for (const sid of spec.focusSeedIds || []) {
      const it = byIdMap.get(sid);
      if ((it?.structEvents || []).some((ev) => coreHubChildIds.has(ev.partnerLinId))) return true;
    }
    return false;
  };
  const earliestStartOfSpec = (spec) => {
    let mn = Infinity;
    for (const sid of spec.focusSeedIds || []) {
      const it = byIdMap.get(sid);
      if (it && Number.isFinite(it.firstStart)) mn = Math.min(mn, it.firstStart);
    }
    return mn;
  };
  const topologyGroups = [...rawTopoSpecs].sort((a, b) => {
    const tierA = isCoreCoupledSpec(a) ? 0 : linksToCoreHubChildren(a) ? 1 : 2;
    const tierB = isCoreCoupledSpec(b) ? 0 : linksToCoreHubChildren(b) ? 1 : 2;
    return tierA - tierB || earliestStartOfSpec(a) - earliestStartOfSpec(b);
  });
  const topologyDirectIds = new Set();
  const oversizedChangeFlatItems = [];
  for (const spec of topologyGroups) {
    for (const sid of spec.focusSeedIds) topologyDirectIds.add(sid);
  }
  for (const tr of [...coupledTracks, ...changeGroupTracks]) {
    if (tr.expandMode === "topology") continue;
    // 超过单团上限（>10 司，如枢密院 22 房）的变化团不叠卡隐藏，直接连续平铺放一起
    for (const m of tr.members || []) oversizedChangeFlatItems.push(m);
  }

  // 把无直连分合的剩余直属按「含二级下辖核心司 → 全期/长程专署 → 同步孪生对（成对紧邻不叠卡） → 短命可同行复用」清晰排序平铺
  const twinBySig = new Map();
  for (const it of unlinkedItems) {
    if ((it.spans?.length || 0) < 2) continue;
    const sig = it.spans.map((s) => `${Math.round(s.start)}-${Math.round(s.end)}`).join("|");
    if (!twinBySig.has(sig)) twinBySig.set(sig, []);
    twinBySig.get(sig).push(it);
  }
  const twinItemsOrdered = [];
  const twinClaimed = new Set();
  for (const grp of twinBySig.values()) {
    if (grp.length < 2) continue;
    grp.sort((a, b) => a.shortLabel.localeCompare(b.shortLabel, "zh"));
    for (const m of grp) {
      twinClaimed.add(m.lineageId);
      twinItemsOrdered.push(m);
    }
  }

  const restUnlinked = unlinkedItems.filter((it) => !twinClaimed.has(it.lineageId));
  const subDrawerHubs = restUnlinked
    .filter((it) => it.foldedCount > 0)
    .sort((a, b) => b.foldedCount - a.foldedCount || a.firstStart - b.firstStart || byId(a.lineageId, b.lineageId));
  const plainItems = restUnlinked.filter((it) => it.foldedCount === 0);

  const longPlain = [];
  const shortPlain = [];
  for (const it of plainItems) {
    const spanLen = Math.max(0, Math.min(hostEnd, it.lastEnd) - Math.max(hostStart, it.firstStart));
    const hasRealGap = (it.spans?.length || 0) >= 2 && (it.spans[1].start - it.spans[0].end >= 2);
    if (spanLen < hostSpan * 0.48 && !hasRealGap) shortPlain.push(it);
    else longPlain.push(it);
  }
  longPlain.sort((a, b) => a.firstStart - b.firstStart || (b.lastEnd - b.firstStart) - (a.lastEnd - a.firstStart) || byId(a.lineageId, b.lineageId));
  shortPlain.sort((a, b) => a.firstStart - b.firstStart || byId(a.lineageId, b.lineageId));

  const packShortTracks = (list, keyPrefix) => {
    const rows = [];
    const unpacked = [];
    const packable = [];
    for (const t of list) {
      if (!t.allowPackShort) unpacked.push(t);
      else packable.push(t);
    }
    packable.sort((a, b) => a.start - b.start || a.end - b.end);
    const minYearGap = Math.max(6, Math.min(18, hostSpan * 0.06));
    const placedRows = [];
    for (const item of packable) {
      const spanLen = Math.max(0, item.end - item.start);
      const padSpan = Math.min(34, Math.max(16, hostSpan * 0.14));
      const effEnd = Math.min(hostEnd, Math.max(item.end, item.start + Math.max(spanLen, padSpan)));
      let slot = placedRows.find((r) => r.lastEnd + minYearGap <= item.start);
      if (!slot) {
        slot = { items: [], lastEnd: -Infinity };
        placedRows.push(slot);
      }
      slot.items.push(item);
      slot.lastEnd = Math.max(slot.lastEnd, effEnd);
    }
    placedRows.forEach((slot, idx) => {
      if (slot.items.length === 1) {
        rows.push(slot.items[0]);
      } else {
        rows.push({
          key: `${keyPrefix}:${idx}`,
          toggleKey: `${keyPrefix}:${idx}`,
          kind: "packed_row",
          title: slot.items.map((x) => x.title).join(" / "),
          members: slot.items.flatMap((x) => x.members),
          packedItems: slot.items,
          count: slot.items.reduce((s, x) => s + x.count, 0),
          isCluster: false,
          isExpanded: false,
          isPackedRow: true,
          start: Math.min(...slot.items.map((x) => x.start)),
          end: Math.max(...slot.items.map((x) => x.end)),
          destTitle: null,
          internalFlows: [],
          sharedPartnerLinks: [],
        });
      }
    });
    return [...unpacked, ...rows];
  };

  const buildFlatList = (itemsToInclude) => {
    const out = [];
    for (const it of itemsToInclude) out.push(makeSingleFlatTrack(it, false));
    return out;
  };

  const shortPackedRows = packShortTracks(
    shortPlain.map((it) => makeSingleFlatTrack(it, true)),
    "cl:packed:short",
  );

  // 非拓扑组的全部直接平铺轨（含大变化团如枢密院22房、含下辖专署、长程专署、成对孪生、紧凑短命行）
  const flatTracks = [
    ...buildFlatList(oversizedChangeFlatItems),
    ...buildFlatList(subDrawerHubs),
    ...buildFlatList(longPlain),
    ...buildFlatList(twinItemsOrdered),
    ...shortPackedRows,
  ];
  // 供「效果 A（如点击户部勾院）」时使用的全量平铺备份（确保未被当前抽屉跨部流带涵盖的其他变化团成员也不会丢失）
  const topoMembersForFallback = [...coupledTracks, ...changeGroupTracks]
    .filter((t) => t.expandMode === "topology")
    .flatMap((t) => t.members || []);
  const allFlatTracks = [
    ...buildFlatList(topoMembersForFallback),
    ...flatTracks,
  ];

  return {
    tracks: flatTracks,
    flatTracks,
    allFlatTracks,
    topologyGroups,
    aboveTracks: [],
    belowTracks: flatTracks,
    activeTopologyGroup: null,
    crossTrackLinks: [],
    expandedClusterKey: null,
    topologyExpansion: null,
    totalMembers: datedItems.length,
    hasExternalReceivers: false,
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
    const aboveH = abovePlaced.height + topoHeaderH;
    const datedBelowH = belowPlaced.height;

    const clusterPlan = {
      tracks: [...abovePlaced.placed, ...belowPlaced.placed],
      crossTrackLinks: overviewClusters.crossTrackLinks || [],
      aboveTracks: abovePlaced.placed,
      belowTracks: belowPlaced.placed,
      topologyExpansion: topoExp,
      topologyHeaderRelY: topoExp?.isVirtualGroup ? abovePlaced.height : null,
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
      chipH,
      chipGapY,
      chipFont,
      datedBelowH,
      aboveH,
      belowH: datedBelowH + (datedBelowH > 0 && broadH > 0 ? 6 : 0) + broadH,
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
      if (iEnd <= iStart + MOMENT_EPS) continue;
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

const FOCUS_TRUNK_KINDS = new Set(["rename", "reorganize", "split_whole", "merge_synth"]);
const FOCUS_PARTNER_KINDS = new Set([
  "rename", "reorganize", "split_whole", "merge_synth", "split", "merge",
  "duty_transfer", "duty_shared", "office_duty_transfer", "office_duty_shared",
]);

/**
 * 同画布原位聚焦切换数据包重投影：
 * 当用户在母机构画布（如「三司」）内单击某下属（如「户部(三司分部)」或「户部勾院」）切换为新焦点 v* 时，
 * 严格按单体聚焦集合语义重新切分前景候选集（orgs）与纯外部上级集（externalParents）：
 * - 保留在 orgs：v* 自身改名链、v* 的递归下属 Desc*_{E_H}(v*)（供按需展开辖属），以及与 v* 演替主干直接相连的
 *   E_T / E_D 演变伙伴（含伙伴的改名链）；
 * - 其余原母机构画布成员（尤其是 v* 的严格上级如「三司」以及无关平级部门如「盐铁部/度支部」）一律降格入 externalParents，
 *   保证它们在 track_model 中满足 isPureExternal = true，永远以宋韵青绿外部上级框（V_frame）呈现，绝不被官职合并事件误拉成棕/白参演带。
 */
export function buildInCanvasFocusRaw(raw, subFocusId, subFocusTitle = "") {
  if (!raw || subFocusId == null) return raw;
  const targetId = Number(subFocusId);
  const pool = new Map();
  for (const org of raw.orgs || []) if (org?.id != null) pool.set(Number(org.id), org);
  for (const org of raw.allOrgs || []) if (org?.id != null) pool.set(Number(org.id), org);
  if (!pool.has(targetId)) return raw;

  const links = [...(raw.allLinks || raw.links || [])];
  const extPool = new Map();
  for (const ext of raw.externalParents || []) if (ext?.id != null) extPool.set(Number(ext.id), ext);

  // 1) v* 自身改名链
  const focusGroup = new Set([targetId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const link of links) {
      if (linkKind(link) !== "rename") continue;
      const s = Number(link.source), t = Number(link.target);
      if (focusGroup.has(s) && pool.has(t) && !focusGroup.has(t)) { focusGroup.add(t); grew = true; }
      if (focusGroup.has(t) && pool.has(s) && !focusGroup.has(s)) { focusGroup.add(s); grew = true; }
    }
  }

  // 2) v* 的递归下属 Desc*_{E_H}(v*)（确保点「展开辖属」时仍可原位展开其直属子司）
  const descIds = new Set();
  grew = true;
  while (grew) {
    grew = false;
    for (const [id, org] of pool) {
      if (focusGroup.has(id) || descIds.has(id)) continue;
      const isChild = (org.intervals || []).some((sp) =>
        !sp.displayOnly && (sp.parents || []).some((pid) => {
          const p = Number(pid);
          return focusGroup.has(p) || descIds.has(p);
        }),
      );
      if (isChild) {
        descIds.add(id);
        grew = true;
      }
    }
  }

  // 3) v* 终结演替主干（rename / reorganize / split_whole / merge_synth）+ 1 跳 E_T / E_D 演变伙伴
  const trunk = new Set(focusGroup);
  grew = true;
  while (grew) {
    grew = false;
    for (const link of links) {
      const k = linkKind(link);
      if (!FOCUS_TRUNK_KINDS.has(k)) continue;
      const s = Number(link.source), t = Number(link.target);
      if (!pool.has(s) || !pool.has(t)) continue;
      if (trunk.has(s) && !trunk.has(t)) { trunk.add(t); grew = true; }
      if (trunk.has(t) && !trunk.has(s)) { trunk.add(s); grew = true; }
    }
  }
  const trunkReorgEvents = new Set(
    links
      .filter((l) => linkKind(l) === "reorganize" && l.eventId != null && (trunk.has(Number(l.source)) || trunk.has(Number(l.target))))
      .map((l) => l.eventId),
  );
  const partnerIds = new Set(trunk);
  for (const link of links) {
    const k = linkKind(link);
    if (!FOCUS_PARTNER_KINDS.has(k)) continue;
    const s = Number(link.source), t = Number(link.target);
    if (!pool.has(s) || !pool.has(t)) continue;
    const touchesTrunk = trunk.has(s) || trunk.has(t)
      || (k === "reorganize" && link.eventId != null && trunkReorgEvents.has(link.eventId));
    if (touchesTrunk) {
      partnerIds.add(s);
      partnerIds.add(t);
    }
  }
  // 补齐伙伴的改名链
  grew = true;
  while (grew) {
    grew = false;
    for (const link of links) {
      if (linkKind(link) !== "rename") continue;
      const s = Number(link.source), t = Number(link.target);
      if (partnerIds.has(s) && pool.has(t) && !partnerIds.has(t)) { partnerIds.add(t); grew = true; }
      if (partnerIds.has(t) && pool.has(s) && !partnerIds.has(s)) { partnerIds.add(s); grew = true; }
    }
  }

  const keepInOrgs = new Set([...focusGroup, ...descIds, ...partnerIds]);
  const nextOrgs = [];
  const nextExternalMap = new Map(extPool);
  for (const [id, org] of pool) {
    if (keepInOrgs.has(id)) {
      nextExternalMap.delete(id);
      nextOrgs.push({
        ...org,
        scopeRole: focusGroup.has(id) ? "root" : descIds.has(id) ? "descendant" : "related",
      });
    } else if (!nextExternalMap.has(id)) {
      nextExternalMap.set(id, {
        ...org,
        scopeRole: "external_parent",
      });
    }
  }

  const rootIds = [targetId, ...[...focusGroup].filter((id) => id !== targetId)];
  const title = subFocusTitle || pool.get(targetId)?.title || String(targetId);
  return {
    ...raw,
    orgs: nextOrgs,
    allOrgs: nextOrgs,
    externalParents: [...nextExternalMap.values()],
    roots: [targetId],
    meta: {
      ...raw.meta,
      case: {
        ...(raw.meta?.case || {}),
        rootIds,
        rootIdentityIds: rootIds,
        rootTitle: title,
      },
    },
  };
}
