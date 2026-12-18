/**
 * 单机构沿革详图 · 第 ② 层：纯拓扑泳道定序与上下侧方向解析（lane_order.js）。
 *
 * 核心职责：
 * - 仅依据隶属树、实存时间区间与跨轨流拓扑（完全不依赖像素高度）完成：
 *   1. 各父容器内兄弟子槽无重叠聚类与交叉最小化定序（slotRankByHost）；
 *   2. 顶层泳道无重叠聚类与交叉最小化定序（orderedTopGroups）；
 *   3. 全局谱系纵向拓扑序比较器 compareLineageOrder(aId, bId, t)，在求高之前一次性确定
 *      所有 #10 并入的 fromBelow 与 #05 析出的 toBelow，彻底切断「高度 ↔ 方向」循环依赖。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { wholeTransforms } from "./center_transforms.js";

export const realSegsOf = (lin) => (lin?.segments || []).filter((s) => !s.stub);

export const segAtTime = (lin, t) => realSegsOf(lin).find((s) => s.start <= t + 1e-7 && t <= s.end - 1e-7) || null;

export function runIntervalsOf(lin) {
  const out = [];
  for (const s of realSegsOf(lin)) {
    const last = out.at(-1);
    if (last && Math.abs(last.end - s.start) < EPS_T) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/**
 * 统一泳道交叉最小化：
 * 最小化「12 × 穿越在位泳道数 + 4 × 同刻流带交叉数 + 0.15 × 纵向跨距」。
 * 支持同泳道内子秩 subA / subB（如宿主内嵌子机构位于宿主底边析出流上方），消除同父内嵌合并与底边分出的打叉。
 */
export function optimizeLaneOrder({
  lanes,
  memberIdsList,
  laneOfAt = null,
  subRankOf = () => 0.5,
  transitions = [],
  releaseEdges = [],
  reparentEdges = [],
  exitBottomEdges = [],
  pinFirst = true,
}) {
  const n = lanes.length;
  if (n <= 1) return lanes.map((_, i) => i);
  const laneOfLin = new Map();
  memberIdsList.forEach((set, idx) => { for (const id of set) laneOfLin.set(id, idx); });
  const resolveLane = (linId, t) => {
    if (laneOfAt) {
      const idx = laneOfAt(linId, t);
      if (idx != null) return idx;
    }
    return laneOfLin.get(linId);
  };

  const edges = [];
  const extInEdges = [];
  const extOutEdges = [];
  for (const tr of transitions) {
    if (tr.shape === "duty" || tr.shape === "duty_shared") continue;
    const a = resolveLane(tr.source, tr.moment - 1e-4), b = resolveLane(tr.target, tr.moment + 1e-4);
    if (a != null && b != null && a !== b) {
      edges.push({
        a,
        b,
        t: tr.moment,
        subA: subRankOf(tr.source, a, "out", tr),
        subB: subRankOf(tr.target, b, "in", tr),
      });
    } else if (a == null && b != null) {
      extInEdges.push({ b, t: tr.moment, extRank: subRankOf(tr.source, null, "out", tr) });
    } else if (a != null && b == null) {
      extOutEdges.push({ a, t: tr.moment, extRank: subRankOf(tr.target, null, "in", tr) });
    }
  }
  for (const rel of releaseEdges) {
    const a = resolveLane(rel.source, rel.t - 1e-4), b = resolveLane(rel.target, rel.t + 1e-4);
    if (a != null && b != null && a !== b) {
      edges.push({ a, b, t: rel.t, subA: 0.5, subB: 0.5 });
    }
  }
  for (const rep of reparentEdges) {
    const a = resolveLane(rep.from, rep.t - 1e-4), b = resolveLane(rep.to, rep.t + 1e-4);
    if (a != null && b != null && a !== b) {
      edges.push({
        a,
        b,
        t: rep.t,
        subA: rep.childId != null && rep.fromHost ? subRankOf(rep.childId, a, "out", { moment: rep.t }) : 0.5,
        subB: rep.childId != null && rep.toHost ? subRankOf(rep.childId, b, "in", { moment: rep.t }) : 0.5,
        pierceUpA: Boolean(rep.fromHost),
        pierceUpB: Boolean(rep.toHost),
      });
    }
  }
  if (!edges.length && !exitBottomEdges.length && extInEdges.length < 2 && extOutEdges.length < 2) return lanes.map((_, i) => i);

  const aliveCache = new Map();
  const isAlive = (laneIdx, t) => {
    const key = `${laneIdx}@${t.toFixed(3)}`;
    if (aliveCache.has(key)) return aliveCache.get(key);
    const alive = lanes[laneIdx].spans.some((s) => s.start < t - EPS_T && s.end > t + EPS_T);
    aliveCache.set(key, alive);
    return alive;
  };

  const pos = new Array(n);
  const scoreOf = (perm) => {
    for (let r = 0; r < n; r += 1) pos[perm[r]] = r;
    let score = 0;
    for (let i = 0; i < edges.length; i += 1) {
      const e = edges[i];
      const pa = pos[e.a], pb = pos[e.b];
      const lo = pa < pb ? pa : pb, hi = pa < pb ? pb : pa;
      for (let r = lo + 1; r < hi; r += 1) {
        if (isAlive(perm[r], e.t)) score += 12;
      }
      // 内嵌子机构位于宿主框底侧（顶栏与职事脉线之下）：若脱离/归入时向上翻越仍在位的宿主本体，
      // 既违背上下级层级（把下属塞到上级头顶）又直接贯穿宿主顶栏与职事脉线，施加压倒性惩罚严格禁止。
      if (e.pierceUpA && pb < pa) score += isAlive(perm[pa], e.t) ? 240 : 120;
      if (e.pierceUpB && pa < pb) score += isAlive(perm[pb], e.t) ? 240 : 120;
      const yaPos = pa + (e.subA ?? 0.5);
      const ybPos = pb + (e.subB ?? 0.5);
      score += 0.15 * Math.abs(yaPos - ybPos);
      const ya1 = pa + (e.subA ?? 0.5) * 0.4;
      const yb1 = pb + (e.subB ?? 0.5) * 0.4;
      for (let j = i + 1; j < edges.length; j += 1) {
        const e2 = edges[j];
        if (Math.abs(e.t - e2.t) >= EPS_T) continue;
        const ya2 = pos[e2.a] + (e2.subA ?? 0.5) * 0.4;
        const yb2 = pos[e2.b] + (e2.subB ?? 0.5) * 0.4;
        if ((ya1 - ya2) * (yb1 - yb2) < -1e-6) score += 4;
      }
    }
    for (let i = 0; i < extInEdges.length; i += 1) {
      const e1 = extInEdges[i];
      for (let j = i + 1; j < extInEdges.length; j += 1) {
        const e2 = extInEdges[j];
        if (Math.abs(e1.t - e2.t) >= EPS_T) continue;
        if ((e1.extRank - e2.extRank) * (pos[e1.b] - pos[e2.b]) < -1e-6) score += 4;
      }
    }
    for (let i = 0; i < extOutEdges.length; i += 1) {
      const e1 = extOutEdges[i];
      for (let j = i + 1; j < extOutEdges.length; j += 1) {
        const e2 = extOutEdges[j];
        if (Math.abs(e1.t - e2.t) >= EPS_T) continue;
        if ((pos[e1.a] - pos[e2.a]) * (e1.extRank - e2.extRank) < -1e-6) score += 4;
      }
    }
    // 宿主内部底边脱离惩罚：若某子泳道在时刻 t 需向下脱离宿主底边，每有一条在位纯内驻子泳道压在其下方即产生穿带/空腔惩罚，
    // 自然将脱离边界的子框沉到底缘、纯内驻子框留在上方。
    for (let i = 0; i < exitBottomEdges.length; i += 1) {
      const ex = exitBottomEdges[i];
      const px = pos[ex.lane];
      for (let r = px + 1; r < n; r += 1) {
        if (ex.exitingSet && ex.exitingSet.has(perm[r])) continue;
        if (isAlive(perm[r], ex.t)) score += 80;
        else score += 20;
      }
    }
    for (let r = 0; r < n; r += 1) score += 0.001 * Math.abs(r - perm[r]);
    return score;
  };

  const startIdx = pinFirst ? 1 : 0;
  let bestPerm = lanes.map((_, i) => i);
  let bestScore = scoreOf(bestPerm);
  if (n - startIdx <= 7) {
    const work = [...bestPerm];
    const permute = (k) => {
      if (k === n) {
        const sc = scoreOf(work);
        if (sc < bestScore - 1e-9) { bestScore = sc; bestPerm = [...work]; }
        return;
      }
      for (let i = k; i < n; i += 1) {
        [work[k], work[i]] = [work[i], work[k]];
        permute(k + 1);
        [work[k], work[i]] = [work[i], work[k]];
      }
    };
    permute(startIdx);
  } else {
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = startIdx; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          [bestPerm[i], bestPerm[j]] = [bestPerm[j], bestPerm[i]];
          const sc = scoreOf(bestPerm);
          if (sc < bestScore - 1e-9) { bestScore = sc; improved = true; }
          else [bestPerm[i], bestPerm[j]] = [bestPerm[j], bestPerm[i]];
        }
      }
    }
  }
  return bestPerm;
}

export function computeTopologicalOrder(tm, { x, bendW = 36 }) {
  const lineages = tm.lineages;
  const root = tm.rootLineageId != null ? lineages.get(tm.rootLineageId) : null;

  const childrenOf = new Map();
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) {
      if (seg.stub || seg.container == null || seg.container === lin.id) continue;
      if (!lineages.has(seg.container)) continue;
      if (!childrenOf.has(seg.container)) childrenOf.set(seg.container, new Set());
      childrenOf.get(seg.container).add(lin.id);
    }
  }

  const focusMemo = new Map();
  const containsFocus = (linId, visiting = new Set()) => {
    if (focusMemo.has(linId)) return focusMemo.get(linId);
    if (linId === root?.id) { focusMemo.set(linId, true); return true; }
    if (visiting.has(linId)) return false;
    visiting.add(linId);
    let found = false;
    for (const k of childrenOf.get(linId) || []) {
      if (containsFocus(k, visiting)) { found = true; break; }
    }
    visiting.delete(linId);
    focusMemo.set(linId, found);
    return found;
  };

  const subtreeMemo = new Map();
  const subtreeLineages = (linId, visiting = new Set()) => {
    if (subtreeMemo.has(linId)) return subtreeMemo.get(linId);
    const out = new Set([linId]);
    if (visiting.has(linId)) return out;
    visiting.add(linId);
    for (const k of childrenOf.get(linId) || []) {
      for (const id of subtreeLineages(k, visiting)) out.add(id);
    }
    visiting.delete(linId);
    subtreeMemo.set(linId, out);
    return out;
  };

  // 收集暂并复置释放边与跨容器改隶边（纯时间拓扑信息）
  const releaseEdges = [];
  for (const tr of tm.transitions) {
    if ((tr.shape !== "merge_into" && tr.shape !== "merge_synth") || tr.source === tr.target) continue;
    const u = lineages.get(tr.source), v = lineages.get(tr.target);
    if (!u || !v || v.role === "frame") continue;
    if (!segAtTime(u, tr.moment - 1e-4) || segAtTime(u, tr.moment + 1e-4)) continue;
    if (!segAtTime(v, tr.moment - 1e-4) || !segAtTime(v, tr.moment + 1e-4)) continue;
    const nextSeg = realSegsOf(u).find((s) => s.start > tr.moment + 1e-4);
    if (nextSeg) releaseEdges.push({ source: v.id, target: u.id, t: nextSeg.start });
  }

  const reparentEdges = [];
  for (const lin of lineages.values()) {
    const segs = realSegsOf(lin);
    for (let i = 0; i < segs.length - 1; i += 1) {
      const s1 = segs[i], s2 = segs[i + 1];
      if (Math.abs(s2.start - s1.end) > EPS_T || s1.container === s2.container) continue;
      reparentEdges.push({
        childId: lin.id,
        from: s1.container ?? lin.id,
        to: s2.container ?? lin.id,
        fromHost: s1.container != null,
        toHost: s2.container != null,
        t: s2.start,
      });
    }
  }

  // 1) 每个父容器内部的兄弟子槽拓扑聚类与定序（仅凭时间区间，零像素高度依赖）
  const siblingPlanByHost = new Map();
  for (const [hostId, kidSet] of childrenOf) {
    const kids = [...kidSet];
    const spansByKid = new Map(kids.map((k) => [k, realSegsOf(lineages.get(k)).filter((s) => s.container === hostId)]));
    const ordered = [...kids].sort((a, b) => {
      const fa = Number(containsFocus(a)), fb = Number(containsFocus(b));
      if (fa !== fb) return fb - fa;
      const sa = spansByKid.get(a)[0]?.start ?? Infinity;
      const sb = spansByKid.get(b)[0]?.start ?? Infinity;
      return sa - sb || a - b;
    });
    const groupMap = (root && hostId === root.id && tm.focusContext?.changeGroupKeyByLin?.size)
      ? tm.focusContext.changeGroupKeyByLin
      : null;

    // 方案 A：同一父容器内，若两不同谱系之间存在可见 1 对 1 实流衔接（如 盐铁、户部勾院 → 三司勾院、
    // 三司都凭由司 → 三司都理欠、凭由司），禁止排在同一行，避免流带被压成水平直杠而看起来像同一个机构；
    // 多分支合分叉（如马军+步军→马步军、粮料院一分三）与虚线改置（户部→左计司）仍可紧凑复行。
    const STRUCT_FLOW_SHAPES = new Set(["merge_synth", "merge_into", "merge_partial", "split_whole", "split_out"]);
    const visStructTr = tm.transitions.filter((tr) => (
      tr.source !== tr.target
      && STRUCT_FLOW_SHAPES.has(tr.shape)
      && lineages.has(tr.source)
      && lineages.has(tr.target)
    ));
    const separatePairs = new Set();
    const pairKey = (a, b) => (String(a) < String(b) ? `${a}|${b}` : `${b}|${a}`);
    for (const tr of visStructTr) {
      const outTargets = new Set();
      const inSources = new Set();
      for (const other of visStructTr) {
        if (Math.abs(other.moment - tr.moment) > EPS_T) continue;
        if (other.source === tr.source) outTargets.add(other.target);
        if (other.target === tr.target) inSources.add(other.source);
      }
      if (outTargets.size === 1 && inSources.size === 1) {
        separatePairs.add(pairKey(tr.source, tr.target));
      }
    }

    const openDrawerIds = tm.focusContext?.openDrawerLinIds;
    const isOpenDrawer = (id) => Boolean(openDrawerIds?.has(id));
    const spansOverlap = (aSpans, bSpans) => aSpans.some((as) => bSpans.some((bs) => as.start < bs.end - EPS_T && bs.start < as.end - EPS_T));

    const packAndOptimizeGroup = (groupKids, groupKey = null) => {
      const gLanes = [];
      const gOrigSlot = new Map();
      const laneHasOpenDrawer = (ln) => ln.kids.some((ok) => isOpenDrawer(ok));
      for (const k of groupKids) {
        const mySpans = spansByKid.get(k);
        const kIsOpen = isOpenDrawer(k);
        let placed = -1;
        for (let i = 0; i < gLanes.length; i += 1) {
          // 已展开原位抽屉的高行独占泳道，不与普通单行兄弟复行（否则单行兄弟会被居中在百像素抽屉槽中，与同期伙伴劈开）
          if (kIsOpen || laneHasOpenDrawer(gLanes[i])) continue;
          const hasSepPair = gLanes[i].kids.some((ok) => separatePairs.has(pairKey(k, ok)));
          if (hasSepPair) continue;
          const clash = spansOverlap(mySpans, gLanes[i].spans);
          if (!clash) { placed = i; break; }
        }
        if (placed < 0) { placed = gLanes.length; gLanes.push({ spans: [], kids: [], groupKey }); }
        gLanes[placed].spans.push(...mySpans);
        gLanes[placed].kids.push(k);
        gOrigSlot.set(k, placed);
      }
      const memberLists = gLanes.map((ln) => {
        const set = new Set();
        for (const k of ln.kids) for (const id of subtreeLineages(k)) set.add(id);
        return set;
      });
      const exitBottomEdges = [];
      const exitingLaneSet = new Set();
      for (const rep of reparentEdges) {
        const isExitFromThisHost = rep.fromHost && rep.from === hostId && !rep.toHost;
        const isEnterThisHost = rep.toHost && rep.to === hostId && !rep.fromHost;
        if (!isExitFromThisHost && !isEnterThisHost) continue;
        const lIdx = memberLists.findIndex((s) => s.has(rep.childId));
        if (lIdx < 0) continue;
        exitingLaneSet.add(lIdx);
        exitBottomEdges.push({ lane: lIdx, t: rep.t, exitingSet: exitingLaneSet });
      }
      const perm = optimizeLaneOrder({
        lanes: gLanes,
        memberIdsList: memberLists,
        subRankOf: (linId, _laneIdx, dir, tr) => {
          const lin = lineages.get(linId);
          if (!lin) return 0.5;
          const tProbe = dir === "out" ? (tr.moment - 1e-4) : (tr.moment + 1e-4);
          const seg = segAtTime(lin, tProbe) || segAtTime(lin, tr.moment);
          if (seg?.container != null) {
            const plan = siblingPlanByHost.get(seg.container);
            if (plan) {
              const r = plan.rankByKid.get(linId) ?? 0;
              return 0.25 + 0.45 * ((r + 0.5) / Math.max(1, plan.orderedLanes.length));
            }
            return 0.45;
          }
          if (dir === "out" && tr.shape === "split_out") return 0.92;
          return 0.5;
        },
        transitions: tm.transitions,
        releaseEdges,
        reparentEdges,
        exitBottomEdges,
        pinFirst: false,
      });
      return {
        orderedLanes: perm.map((idx) => gLanes[idx]),
        gOrigSlot,
        rankByOrig: new Map(perm.map((origIdx, r) => [origIdx, r])),
      };
    };

    const orderedLanes = [];
    const rankByKid = new Map();
    if (groupMap) {
      const byGroup = new Map();
      for (const k of ordered) {
        const gk = groupMap.has(k) ? groupMap.get(k) : 9999;
        if (!byGroup.has(gk)) byGroup.set(gk, []);
        byGroup.get(gk).push(k);
      }
      const sortedGKeys = [...byGroup.keys()].sort((a, b) => a - b);
      for (const gk of sortedGKeys) {
        const baseOffset = orderedLanes.length;
        const res = packAndOptimizeGroup(byGroup.get(gk), gk);
        orderedLanes.push(...res.orderedLanes);
        for (const [k, origIdx] of res.gOrigSlot) {
          rankByKid.set(k, baseOffset + res.rankByOrig.get(origIdx));
        }
      }
    } else {
      const res = packAndOptimizeGroup(ordered, null);
      orderedLanes.push(...res.orderedLanes);
      for (const [k, origIdx] of res.gOrigSlot) rankByKid.set(k, res.rankByOrig.get(origIdx));
    }
    siblingPlanByHost.set(hostId, { orderedLanes, rankByKid, spansByKid });
  }

  // 收集满足「方案 A · 顶侧等宽析出」条件的 #04 分出独立机构目标：
  // 母体在分出前含活跃内嵌下属（底侧被子框占据），且新生平级目标不接收母体下属的同刻合并流，
  // 此时将该平级目标排在母体上方泳道，直接从母体无子框的顶缘等宽剥离。
  const topPeelTargets = new Set();
  const topPeelHostOf = new Map();
  const rootTopContainerAt = (linId, t) => {
    let cur = linId;
    const seen = new Set();
    while (cur != null && !seen.has(cur)) {
      seen.add(cur);
      const l = lineages.get(cur);
      const s = l ? (segAtTime(l, t) || realSegsOf(l)[0]) : null;
      if (!s || s.container == null || !lineages.has(s.container)) return cur;
      cur = s.container;
    }
    return cur;
  };
  for (const tr of tm.transitions) {
    if (tr.shape !== "split_out" || tr.source === tr.target) continue;
    const u = lineages.get(tr.source), v = lineages.get(tr.target);
    if (!u || !v || u.role === "frame" || v.role === "frame") continue;
    if (!realSegsOf(v).every((s) => s.container == null)) continue;
    const uBefore = segAtTime(u, tr.moment - 1e-4), uAfter = segAtTime(u, tr.moment + 1e-4);
    const vBefore = segAtTime(v, tr.moment - 1e-4), vAfter = segAtTime(v, tr.moment + 1e-4);
    if (!uBefore || !uAfter || vBefore || !vAfter) continue;
    if (uBefore.container != null && lineages.get(uBefore.container)?.role !== "frame") continue;
    const uKids = childrenOf.get(u.id);
    const uHasInner = Boolean(uKids && [...uKids].some((k) => {
      const ks = segAtTime(lineages.get(k), tr.moment - 1e-4);
      return Boolean(ks && ks.container === u.id);
    }));
    if (!uHasInner) continue;
    // 同缝分出的任一目标若还接收子带，整组走子带侧，由穿带代价决定近远。
    const receivers = new Set(tm.transitions.filter(other => other.source === u.id
      && other.shape === "split_out" && Math.abs(other.moment - tr.moment) < EPS_T).map(other => other.target));
    const receivesFromChild = tm.transitions.some((other) => {
      if (!receivers.has(other.target) || other.source === u.id || Math.abs(other.moment - tr.moment) > EPS_T) return false;
      const os = segAtTime(lineages.get(other.source), tr.moment - 1e-4);
      return Boolean(os && os.container === u.id);
    });
    if (receivesFromChild) continue;
    topPeelTargets.add(v.id);
    topPeelHostOf.set(v.id, { hostTopId: rootTopContainerAt(u.id, tr.moment - 1e-4), moment: tr.moment });
  }

  // 辅助：计算某谱系在其顶层泳道内的归一化相对纵秩 [0, 1]（顶侧析出归 0.08，内嵌子机构居中，底侧分出归 0.92）
  const innerRelativeRank = (linId, dir, tr) => {
    const lin = lineages.get(linId);
    if (!lin) return 0.5;
    const tProbe = dir === "out" ? (tr.moment - 1e-4) : (tr.moment + 1e-4);
    const seg = segAtTime(lin, tProbe) || segAtTime(lin, tr.moment);
    if (seg?.container != null && siblingPlanByHost.has(seg.container)) {
      const plan = siblingPlanByHost.get(seg.container);
      const r = plan.rankByKid.get(linId) ?? 0;
      const total = Math.max(1, plan.orderedLanes.length);
      // 容器顶栏占顶部约 35% 视觉带，内嵌子带集中在 [0.35, 0.95]，使跨框无上级汇流自然优先贴合底拱口、避免硬翻顶栏穿带
      return 0.35 + 0.60 * ((r + 0.5) / total);
    }
    if (dir === "out" && tr.shape === "split_out") {
      return topPeelTargets.has(tr.target) ? 0.08 : 0.92;
    }
    return 0.5;
  };

  // 2) 顶层纯顶层容器泳道聚类与拓扑定序
  const topLineages = [...lineages.values()].filter((lin) => realSegsOf(lin).some((seg) => seg.container == null));
  const topExtent = (lin) => {
    const segs = realSegsOf(lin).filter((seg) => seg.container == null);
    return [x(Math.min(...segs.map((s) => s.start))) - bendW, x(Math.max(...segs.map((s) => s.end))) + bendW];
  };
  // 优先对齐续存主干。聚焦新分支或被并方时，也不把分支翻转到主干上方。
  const trunks = new Set();
  for (const tr of tm.transitions) {
    if (tr.shape !== "split_out" && tr.shape !== "merge_into") continue;
    const id = tr.shape === "split_out" ? tr.source : tr.target;
    const lin = lineages.get(id);
    if (lin && segAtTime(lin, tr.moment - 1e-4) && segAtTime(lin, tr.moment + 1e-4)) trunks.add(id);
  }
  const sharedHosts = new Set((tm.sharedFrames || []).map(p => p.parents[0]));
  // 整拆、合成中的平行支带没有主次，不因当前点击其中一支就将它置顶。
  const branches = new Set(wholeTransforms(tm).flatMap(g => [...g.branches]));
  const focusPriority = lin => !branches.has(lin.id) && containsFocus(lin.id);
  topLineages.sort((a, b) => Number(sharedHosts.has(b.id)) - Number(sharedHosts.has(a.id))
    || Number(trunks.has(b.id)) - Number(trunks.has(a.id))
    || Number(focusPriority(b)) - Number(focusPriority(a))
    || Number(b.role === "frame") - Number(a.role === "frame")
    || topExtent(a)[0] - topExtent(b)[0]
    || String(a.id).localeCompare(String(b.id), "en", {numeric:true}));

  const topPureContainers = topLineages.filter((lin) => realSegsOf(lin).every((s) => s.container == null));
  const topMixed = topLineages
    .filter((lin) => realSegsOf(lin).some((s) => s.container != null))
    .sort((a, b) => Number(b.role === "frame") - Number(a.role === "frame") || Number(containsFocus(b.id)) - Number(containsFocus(a.id)));

  const rawAboveLanes = [];
  const rawTopLanes = [];
  for (const lin of topPureContainers) {
    const [a, b] = topExtent(lin);
    const isFoc = containsFocus(lin.id);
    const peelInfo = topPeelHostOf.get(lin.id) || null;
    const targetBucket = peelInfo ? rawAboveLanes : rawTopLanes;
    const peelHostId = peelInfo?.hostTopId ?? null;
    let lane = targetBucket.findIndex((ln) => (ln.peelHostId ?? null) === peelHostId
      && ln.items.every(([p, q]) => b < p - 10 || a > q + 10));
    if (lane < 0) {
      lane = targetBucket.length;
      targetBucket.push({ items: [], spans: [], lins: [], isFocus: isFoc, peelHostId });
    } else if (isFoc) {
      targetBucket[lane].isFocus = true;
    }
    targetBucket[lane].items.push([a, b]);
    targetBucket[lane].spans.push(...realSegsOf(lin));
    targetBucket[lane].lins.push(lin);
  }
  const rawTopLaneByLin = new Map();
  rawTopLanes.forEach((ln, idx) => { for (const l of ln.lins) rawTopLaneByLin.set(l.id, idx); });
  const topLaneAt = (laneByLin) => (linId, t) => {
    let cur = linId;
    const seen = new Set();
    while (cur != null && !seen.has(cur)) {
      if (laneByLin.has(cur)) return laneByLin.get(cur);
      seen.add(cur);
      const lin = lineages.get(cur);
      const seg = lin ? (segAtTime(lin, t) || segAtTime(lin, t + 2e-4) || segAtTime(lin, t - 2e-4)) : null;
      cur = (seg?.container != null && seg.container !== cur && lineages.has(seg.container)) ? seg.container : null;
    }
    return null;
  };
  const topPerm = optimizeLaneOrder({
    lanes: rawTopLanes,
    memberIdsList: rawTopLanes.map((ln) => {
      const set = new Set();
      for (const l of ln.lins) for (const id of subtreeLineages(l.id)) set.add(id);
      return set;
    }),
    laneOfAt: topLaneAt(rawTopLaneByLin),
    subRankOf: (linId, _laneIdx, dir, tr) => innerRelativeRank(linId, dir, tr),
    transitions: tm.transitions,
    releaseEdges,
    reparentEdges,
    pinFirst: false,
  });
  const orderedMainLanes = topPerm.map((idx) => rawTopLanes[idx]);
  const orderedPureTopLanes = [...orderedMainLanes];
  for (const aboveLn of rawAboveLanes) {
    const hostIdx = aboveLn.peelHostId != null
      ? orderedPureTopLanes.findIndex((ln) => ln.lins.some((l) => l.id === aboveLn.peelHostId))
      : 0;
    orderedPureTopLanes.splice(hostIdx >= 0 ? hostIdx : 0, 0, aboveLn);
  }

  // 为任意谱系建立顶层代表泳道秩查询（含 topMixed 通过其隶属宿主或排在后置槽确定的拓扑秩）
  const prelimTopRank = new Map();
  orderedPureTopLanes.forEach((ln, r) => {
    for (const l of ln.lins) prelimTopRank.set(l.id, r);
  });
  topMixed.forEach((lin, idx) => {
    const nestedSeg = realSegsOf(lin).find((s) => s.container != null && lineages.has(s.container));
    if (nestedSeg) {
      let cur = nestedSeg.container;
      const seen = new Set();
      while (cur != null && !prelimTopRank.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const hLin = lineages.get(cur);
        const hs = hLin ? realSegsOf(hLin).find((s) => s.container != null) : null;
        cur = hs?.container ?? null;
      }
      if (cur != null && prelimTopRank.has(cur)) {
        prelimTopRank.set(lin.id, prelimTopRank.get(cur) + 0.01 * (idx + 1));
        return;
      }
    }
    prelimTopRank.set(lin.id, orderedPureTopLanes.length + idx);
  });

  const ancestorChainAt = (linId, t) => {
    const chain = [];
    let cur = linId;
    const seen = new Set();
    while (cur != null && !seen.has(cur)) {
      seen.add(cur);
      chain.unshift(cur);
      const lin = lineages.get(cur);
      const seg = lin ? (segAtTime(lin, t) || realSegsOf(lin)[0]) : null;
      cur = (seg?.container != null && seg.container !== cur && lineages.has(seg.container)) ? seg.container : null;
    }
    return chain;
  };

  // 若多下级 Focus+Context 模式下母框内同时展开了多条互不相连的焦点泳道，将对外连向母框下方（或上方）外部轨道的泳道贴靠到母框对应边缘，避免焦点间互相遮挡外部流带
  if (tm.focusContext?.active && tm.focusContext.hasSubFocus && tm.rootLineageId != null && siblingPlanByHost.has(tm.rootLineageId)) {
    const rId = tm.rootLineageId;
    const rPlan = siblingPlanByHost.get(rId);
    const rootTopRank = prelimTopRank.get(rId) ?? 0;
    const rSubtree = subtreeLineages(rId);
    if (rPlan && rPlan.orderedLanes.length > 1) {
      const nLanes = rPlan.orderedLanes.length;
      const laneSets = rPlan.orderedLanes.map((ln) => {
        const s = new Set();
        for (const k of ln.kids) for (const id of subtreeLineages(k)) s.add(id);
        return s;
      });
      // 按内部跨泳道演变边切分为连通块，仅在不破坏内部交叉最小化的独立块之间按外部上下邻接亲和度贴边
      const compOf = Array.from({ length: nLanes }, (_, i) => i);
      const findC = (x) => (compOf[x] === x ? x : (compOf[x] = findC(compOf[x])));
      const unionC = (a, b) => { compOf[findC(a)] = findC(b); };
      for (const tr of tm.transitions) {
        const ia = laneSets.findIndex((s) => s.has(tr.source));
        const ib = laneSets.findIndex((s) => s.has(tr.target));
        if (ia >= 0 && ib >= 0 && ia !== ib) unionC(ia, ib);
      }
      for (const rep of reparentEdges) {
        const ia = laneSets.findIndex((s) => s.has(rep.childId));
        const ib = rep.toHost
          ? laneSets.findIndex((s) => s.has(rep.to))
          : (rep.fromHost ? laneSets.findIndex((s) => s.has(rep.from)) : -1);
        if (ia >= 0 && ib >= 0 && ia !== ib) unionC(ia, ib);
      }
      const affinityOfLane = (lIdx) => {
        let score = 0;
        const mySet = laneSets[lIdx];
        for (const tr of tm.transitions) {
          const inA = mySet.has(tr.source), inB = mySet.has(tr.target);
          if (inA === inB) continue;
          const outId = inA ? tr.target : tr.source;
          if (outId === rId || rSubtree.has(outId)) continue;
          const outTop = ancestorChainAt(outId, tr.moment)[0];
          const outRank = prelimTopRank.get(outTop) ?? (rootTopRank + 1);
          score += outRank < rootTopRank ? -1 : 1;
        }
        for (const lid of mySet) {
          for (const seg of realSegsOf(lineages.get(lid))) {
            if (seg.container === rId || (seg.container != null && rSubtree.has(seg.container))) continue;
            const outTop = seg.container != null ? ancestorChainAt(seg.container, (seg.start + seg.end) / 2)[0] : lid;
            const outRank = prelimTopRank.get(outTop) ?? (rootTopRank + 1);
            score += outRank < rootTopRank ? -1 : 1;
          }
        }
        return score < 0 ? -1 : score > 0 ? 1 : 0;
      };
      const groups = new Map();
      for (let i = 0; i < nLanes; i += 1) {
        const c = findC(i);
        if (!groups.has(c)) groups.set(c, { indices: [], firstIdx: i, affinity: 0 });
        const g = groups.get(c);
        g.indices.push(i);
        g.affinity += affinityOfLane(i);
      }
      if (groups.size > 1) {
        const sortedGroups = [...groups.values()].sort((a, b) => Math.sign(a.affinity) - Math.sign(b.affinity) || a.firstIdx - b.firstIdx);
        const reordered = sortedGroups.flatMap((g) => g.indices.map((idx) => rPlan.orderedLanes[idx]));
        const nextRankByKid = new Map();
        reordered.forEach((ln, rIdx) => {
          for (const k of ln.kids) nextRankByKid.set(k, rIdx);
        });
        siblingPlanByHost.set(rId, { ...rPlan, orderedLanes: reordered, rankByKid: nextRankByKid });
      }
    }
  }
  function compareLineageOrder(aId, bId, t) {
    if (aId === bId) return 0;
    const ca = ancestorChainAt(aId, t);
    const cb = ancestorChainAt(bId, t);
    if (ca[0] !== cb[0]) {
      const ra = prelimTopRank.get(ca[0]) ?? 999;
      const rb = prelimTopRank.get(cb[0]) ?? 999;
      if (ra !== rb) return ra - rb;
      return ca[0] - cb[0];
    }
    const len = Math.min(ca.length, cb.length);
    for (let i = 1; i < len; i += 1) {
      if (ca[i] !== cb[i]) {
        const hostId = ca[i - 1];
        const plan = siblingPlanByHost.get(hostId);
        const ra = plan?.rankByKid.get(ca[i]) ?? 0;
        const rb = plan?.rankByKid.get(cb[i]) ?? 0;
        return ra !== rb ? ra - rb : ca[i] - cb[i];
      }
    }
    // 一个是另一个的祖先容器：父容器头部在上方，内嵌子带在父容器内部下方
    return ca.length - cb.length;
  }

  return {
    childrenOf,
    containsFocus,
    subtreeLineages,
    siblingPlanByHost,
    topLineages,
    topExtent,
    topPureContainers,
    topMixed,
    orderedPureTopLanes,
    topPeelHostOf,
    releaseEdges,
    reparentEdges,
    innerRelativeRank,
    compareLineageOrder,
  };
}
