// 直属总览的变化群与平铺轨道。输入为已完成证据筛选的机构与结构边。
import { MOMENT_EPS, isStructural } from "./transition_semantics.js";

const byId = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });

export function buildOverviewClusters(datedItems = [], {
  transitions = [],
  lineages = new Map(),
  selfTrunk = new Set(),
  hostRange = null,
  hostStageBreaks = [],
} = {}) {
  if (!datedItems.length) return null;

  const byIdMap = new Map(datedItems.map((it) => [it.lineageId, it]));
  const allIds = new Set(datedItems.map((it) => it.lineageId));
  const hostStart = hostRange?.[0] ?? Math.min(...datedItems.map((it) => it.firstStart));
  const hostEnd = hostRange?.[1] ?? Math.max(...datedItems.map((it) => it.lastEnd));
  const hostSpan = Math.max(10, hostEnd - hostStart);

  // 母机构时间窗内的有效结构演变边，反向关系按各自事件保留
  const winTrans = transitions.filter((tr) => (
    isStructural(tr)
    && Number.isFinite(tr.moment)
    && tr.moment >= hostStart - MOMENT_EPS
    && tr.moment <= hostEnd + MOMENT_EPS
    && allIds.has(tr.source)
    && allIds.has(tr.target)
    && tr.source !== tr.target
  ));

  // 全图（含 1 跳过渡中间机构与二级伙伴）在母机构时间窗内的真实 E_T 边，供单变化群原生 Port-Flow 精准采集 1 跳对端
  const allWinTrans = transitions.filter((tr) => (
    isStructural(tr)
    && Number.isFinite(tr.moment)
    && tr.moment >= hostStart - MOMENT_EPS
    && tr.moment <= hostEnd + MOMENT_EPS
    && tr.source !== tr.target
    && !selfTrunk.has(tr.source)
    && !selfTrunk.has(tr.target)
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

  // ── 阶段 1：母子阶段耦合变化群（如三司总计司 993.8–995.0 对应的「户部/盐铁/度支 ↔ 左/右计司」5 司）
  const claimed = new Set();
  const topologyMembers = [];
  const topologyGroupSpecs = new Map();
  if (hostStageBreaks.length) {
    const gapSigOf = (it) => (it.spans || [])
      .map((s) => `${Math.round(Math.max(hostStart, s.start) * 4)}-${Math.round(Math.min(hostEnd, s.end) * 4)}`)
      .join("|");
    // 仅识别在母机构内部阶段缝处真实起止且不跨缝续存的耦合分部（如 993.8 三司→总计司处的三部 ↔ 左右计司），
    // 绝不把跨缝连续续存的常设机构（如布库、四园苑、三司衙司）或无关独立变化群误吸进来。
    const touchesHostBreak = (it) => hostStageBreaks.some((bk) => {
      const spans = it.spans || [];
      const spansThrough = spans.some((s) => s.start < bk - 0.15 && s.end > bk + 0.15);
      if (spansThrough) return false;
      return spans.some((s) => (
        (s.start > hostStart + 1 && Math.abs(s.start - bk) <= 0.25)
        || (s.end < hostEnd - 1 && Math.abs(s.end - bk) <= 0.25)
      ));
    });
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
      const coupledTitle = coupledGroups.map((g) => sampleSummary(g, 3)).join(" ↔ ");
      topologyGroupSpecs.set(coupledToggleKey, {
        toggleKey: coupledToggleKey,
        title: coupledTitle,
        directCount: coupledSeeds.length,
        focusSeedIds: coupledSeeds,
        focusSeedSet: new Set(coupledSeeds),
        oneHopPartnerIds: coupledPartners,
      });
      topologyMembers.push(...allCoupledMembers);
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
    for (const partner of (it.structEvents || []).flatMap(ev => ev.partnerLinIds)) {
      if (partner == null || remIds.has(partner) || claimed.has(partner)) continue;
      // 允许经由共同的二级伙伴把同层 L1 机构（如三司勾院与三司都勾院）归入同一 L1 变化团并排紧邻，
      // 严禁把二级子机构本身拉入 L1（collectOneHopPartners 内仍严格受 isCrossLayerChild 门禁约束）
      if (!sharedMidMap.has(partner)) sharedMidMap.set(partner, []);
      const arr = sharedMidMap.get(partner);
      if (!arr.includes(it.lineageId)) arr.push(it.lineageId);
    }
  }
  for (const list of sharedMidMap.values()) {
    if (list.length >= 2 && list.length <= 6) {
      for (let i = 1; i < list.length; i += 1) addEtEdge(list[0], list[i]);
    }
  }

  const seenComp = new Set();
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
      const gKey = `cl:chg:${comp[0].lineageId}`;
      const gTitle = `变化群 · ${sampleSummary(comp, 3)}`;
      topologyGroupSpecs.set(gKey, {
        toggleKey: gKey,
        title: gTitle,
        directCount: comp.length,
        focusSeedIds: seeds,
        focusSeedSet: new Set(seeds),
        oneHopPartnerIds: partners,
      });
      topologyMembers.push(...comp);
    } else {
      seenComp.add(it.lineageId);
      unlinkedItems.push(it);
    }
  }
  // 变化群按谱系连接绘制。仅为剩余成员和抽屉回退生成单行，不构建未使用的叠卡。
  const makeSingleFlatTrack = (it, allowPackShort = false) => ({
    key: `cl:flat:${it.lineageId}`,
    kind: it.foldedCount > 0 ? "single_division" : "single_item",
    title: it.shortLabel,
    members: [it], count: 1, start: it.firstStart, end: it.lastEnd,
    isCluster: false, isExpanded: false, allowPackShort,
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
      if ((it?.structEvents || []).some((ev) => ev.partnerLinIds.some(id => coreHubChildIds.has(id)))) return true;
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
  const topologyGroups = [...rawTopoSpecs]
    .map((spec) => ({
      ...spec,
      tier: isCoreCoupledSpec(spec) ? 0 : linksToCoreHubChildren(spec) ? 1 : 2,
    }))
    .sort((a, b) => a.tier - b.tier || earliestStartOfSpec(a) - earliestStartOfSpec(b));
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

  // 非拓扑组的全部直接平铺轨（含下辖专署、长程专署、成对孪生、紧凑短命行）
  const flatTracks = [
    ...buildFlatList(subDrawerHubs),
    ...buildFlatList(longPlain),
    ...buildFlatList(twinItemsOrdered),
    ...shortPackedRows,
  ];
  // 供「效果 A（如点击户部勾院）」时使用的全量平铺备份（确保未被当前抽屉跨部流带涵盖的其他变化团成员也不会丢失）
  const allFlatTracks = [
    ...buildFlatList(topologyMembers),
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
