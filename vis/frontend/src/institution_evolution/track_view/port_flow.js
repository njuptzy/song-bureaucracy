/**
 * 单机构沿革详图 · 第 ④ 层：交界缝统一竖向端口切分引擎（port_flow.js）。
 *
 * 核心数学模型（Port-Flow across Δ_k = [x_k^-, x_k^+] = [wa, wb]）：
 * 1. 全局唯一交界缝半宽：每个结构断点 t_k 拥有全局共享的 hw = gapHalfAt(t_k)，
 *    令 wa = x(t_k) - hw, wb = x(t_k) + hw，一切色带关节与跨轨流共享同一定义域 [wa, wb]，拐点严格对齐 x(t_k)；
 * 2. 截面竖向端口守恒切分：
 *    - 在左截面 x = wa，每个在位谱系的总截面 [yaTop, yaBot] 无重叠切分为：
 *      [上方出向析出端口群] + [谱系自身延续左端口] + [下方出向析出端口群]（或终止谱系的全高出向端口群）；
 *    - 在右截面 x = wb，每个在位谱系的总截面 [ybTop, ybBot] 无重叠切分为：
 *      [上方入向吸纳端口群] + [谱系自身延续右端口] + [下方入向吸纳端口群]（或新生谱系的全高入向端口群）；
 *    - 满足严格端口总高守恒：∑|P_i^-| === H(u, t_k^-)，∑|P_j^+| === H(v, t_k^+)；
 * 3. 保序配对：同侧多端口按对端纵坐标单调排序，由 Bernstein 凸组合保序性保证缝内流带零交叉、厚度恒正、C^1 水平相切衔接。
 */
import { EPS_T } from "./track_model.js";
import { MERGE_RESERVE_STEP, classifyTransitionPortRule } from "./port_rules.js";

/** 两端水平零斜率三次 Hermite 曲线 SVG 片段。 */
export const sCurve = (xa, ya, xb, yb) => {
  const mx = (xa + xb) / 2;
  return `C${mx},${ya} ${mx},${yb} ${xb},${yb}`;
};

export function sCurveYAt(xa, ya, xb, yb, xq) {
  if (xq <= xa) return ya;
  if (xq >= xb) return yb;
  const mx = (xa + xb) / 2;
  let lo = 0, hi = 1;
  for (let i = 0; i < 22; i += 1) {
    const t = (lo + hi) / 2, u = 1 - t;
    const bx = u * u * u * xa + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * xb;
    if (bx < xq) lo = t; else hi = t;
  }
  const t = (lo + hi) / 2, u = 1 - t;
  return u * u * u * ya + 3 * u * u * t * ya + 3 * u * t * t * yb + t * t * t * yb;
}

export function solvePortFlows(tm, st, { x, GEO }) {
  const G = GEO;
  const lineages = tm.lineages;
  const { breaks, posAt, segAt, contentH, activeMerges, activeSplits, showDuty } = st;

  const reorgBundleMoments = new Set();
  {
    const byM = new Map();
    for (const tr of tm.transitions) {
      if (tr.shape !== "reorganize") continue;
      const k = tr.moment.toFixed(3);
      if (!byM.has(k)) byM.set(k, { srcs: new Set(), tgts: new Set() });
      byM.get(k).srcs.add(tr.source);
      byM.get(k).tgts.add(tr.target);
    }
    for (const [k, g] of byM) if (g.srcs.size >= 2 && g.tgts.size >= 2) reorgBundleMoments.add(k);
  }

  const needsTransitionGap = (tk) => {
    if (tm.transitions.some((tr) => Math.abs(tr.moment - tk) < 1e-3)) return true;
    if (activeMerges.some((m) => Number.isFinite(m.end) && Math.abs(m.end - tk) < 1e-3)) return true;
    for (const lin of lineages.values()) {
      if (lin.segments.some((s) => s.stub && Math.abs(s.start - tk) < 1e-3)) {
        const pb = posAt(lin, tk + 1e-4);
        const stubH = lin.role === "frame" ? G.HEAD_H : Math.min(pb.h, contentH.get(lin.id) || 0);
        if (Math.abs(stubH - pb.h) > 0.5) return true;
      }
      const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
      if (sa && sb) {
        const pa = posAt(lin, tk - 1e-4), pb = posAt(lin, tk + 1e-4);
        if (Math.abs(pa.y - pb.y) > 0.5 || Math.abs(pa.h - pb.h) > 0.5) return true;
      }
    }
    return false;
  };

  const maxTransitionDropAt = (tk) => {
    let maxDy = 0;
    for (const tr of tm.transitions) {
      if (Math.abs(tr.moment - tk) >= 1e-3) continue;
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (u && v) {
        const pu = segAt(u, tk - 1e-4) ? posAt(u, tk - 1e-4) : (segAt(u, tk + 1e-4) ? posAt(u, tk + 1e-4) : null);
        const pv = segAt(v, tk + 1e-4) ? posAt(v, tk + 1e-4) : (segAt(v, tk - 1e-4) ? posAt(v, tk - 1e-4) : null);
        if (pu && pv) maxDy = Math.max(maxDy, Math.abs((pu.y + pu.h / 2) - (pv.y + pv.h / 2)));
      }
    }
    for (const m of activeMerges) {
      if (Math.abs(m.end - tk) < 1e-3) {
        const u = lineages.get(m.source), v = lineages.get(m.target);
        if (u && v && segAt(u, tk + 1e-4) && segAt(v, tk - 1e-4)) {
          const pu = posAt(u, tk + 1e-4), pv = posAt(v, tk - 1e-4);
          maxDy = Math.max(maxDy, Math.abs((pu.y + pu.h / 2) - (pv.y + pv.h / 2)));
        }
      }
    }
    for (const lin of lineages.values()) {
      const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
      if (sa && sb) {
        const pa = posAt(lin, tk - 1e-4), pb = posAt(lin, tk + 1e-4);
        maxDy = Math.max(maxDy, Math.abs(pa.y - pb.y), Math.abs((pa.y + pa.h) - (pb.y + pb.h)));
      }
    }
    return maxDy;
  };

  // 1) 计算每个结构断点 tk 的全局统一交界缝半宽 hw(tk)
  const halfWidthByBreak = new Map();
  for (let i = 1; i < breaks.length - 1; i += 1) {
    const tk = breaks[i];
    if (!needsTransitionGap(tk)) {
      halfWidthByBreak.set(tk.toFixed(5), 0);
      continue;
    }
    const leftPx = x(tk) - x(breaks[i - 1]);
    const rightPx = x(breaks[i + 1]) - x(tk);
    const maxDy = maxTransitionDropAt(tk);
    const isBundle = reorgBundleMoments.has(tk.toFixed(3));
    const hasCompoundDuty = showDuty
      && tm.transitions.some((tr) => (tr.shape === "duty" || tr.shape === "duty_shared") && Math.abs(tr.moment - tk) < 1e-3)
      && [...lineages.values()].some((lin) => {
        const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
        return sa && sb && Math.abs(posAt(lin, tk - 1e-4).y - posAt(lin, tk + 1e-4).y) > 8;
      });
    const hasSplitOrMerge = activeSplits.some((s) => Math.abs(s.end - tk) < 1e-3)
      || activeMerges.some((m) => Math.abs(m.start - tk) < 1e-3 || Math.abs(m.end - tk) < 1e-3);
    const desiredHalf = isBundle
      ? Math.min(24, Math.max(16, maxDy * 0.16))
      : hasSplitOrMerge
        ? Math.min(20, Math.max(13, maxDy * 0.15))
        : hasCompoundDuty
          ? Math.min(22, Math.max(16, maxDy * 0.15))
          : Math.min(16, Math.max(9.5, maxDy * 0.14));
    const ratioCap = isBundle ? 0.28 : (hasSplitOrMerge || hasCompoundDuty) ? 0.26 : 0.23;
    const hw = Math.max(3, Math.min(desiredHalf, leftPx * ratioCap, rightPx * ratioCap));
    halfWidthByBreak.set(tk.toFixed(5), hw);
  }
  const gapHalfAt = (t) => halfWidthByBreak.get((+t).toFixed(5)) ?? 0;

  // 2) 在每个有跨轨结构流或复置释放的断点 tk 上，统一收集结构流请求并对左右截面执行竖向端口切分
  const breakKey = (t) => (+t).toFixed(3);
  const continuationPorts = new Map(); // `${linId}@${tk.toFixed(3)}` -> { wa, wb, leftTop, leftBot, rightTop, rightBot, topOut, botOut, topIn, botIn }
  const portFlowsByBreak = new Map();  // tk.toFixed(3) -> Array<PortFlow>
  const specialFlows = [];             // reorg_bundle / merge_partial / duty / fallback
  const portAuditSeams = [];
  const openStartKeys = new Set();     // `${linId}@${tk.toFixed(3)}`
  const openEndKeys = new Set();
  const reorgStartKeys = new Set();
  const reorgEndKeys = new Set();

  for (let i = 1; i < breaks.length - 1; i += 1) {
    const tk = breaks[i];
    const hw = gapHalfAt(tk);
    if (hw <= 0) continue;
    const xm = x(tk);
    const wa = xm - hw, wb = xm + hw;
    const bk = breakKey(tk);
    const isBundle = reorgBundleMoments.has(bk);

    // 收集此断点上的全部原子跨轨流操作
    const trsHere = tm.transitions.filter((tr) => Math.abs(tr.moment - tk) < 1e-3);
    const releasesHere = activeMerges.filter((m) => Number.isFinite(m.end) && Math.abs(m.end - tk) < 1e-3);

    // a) 多对多改置集束单独记录为 reorg_bundle（占满源/目标全截面，但带改置束腰口与 | / || 端帽）
    if (isBundle) {
      const bundleTrs = trsHere.filter((tr) => tr.shape === "reorganize");
      for (const tr of bundleTrs) {
        reorgEndKeys.add(`${tr.source}@${bk}`);
        reorgStartKeys.add(`${tr.target}@${bk}`);
      }
      specialFlows.push({ kind: "reorg_bundle", tk, xm, hw, wa, wb, group: bundleTrs });
    }

    const structuralSpecs = [];
    for (const tr of trsHere) {
      if (isBundle && tr.shape === "reorganize") continue;
      if (tr.shape === "duty" || tr.shape === "duty_shared") {
        specialFlows.push({ kind: tr.shape, tk, xm, hw, wa, wb, tr });
        continue;
      }
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (!u || !v || u.id === v.id) continue;
      // 若子机构在 tk^+ 紧邻内嵌于 u（#06 套框已表达），不再画跨轨端口流
      const uBefore = segAt(u, tk - 1e-4), uAfter = segAt(u, tk + 1e-4);
      const vBefore = segAt(v, tk - 1e-4), vAfter = segAt(v, tk + 1e-4);
      // 纵横正交（R2）：内嵌子框与其宿主容器之间已由套框表达，严禁从子框内部向宿主自身外边框画跨轨流带
      const uInV = (uBefore && uBefore.container === v.id) || (uAfter && uAfter.container === v.id);
      const vInU = (vAfter && vAfter.container === u.id) || (vBefore && vBefore.container === u.id);
      if (uInV || vInU) continue;

      const rule = classifyTransitionPortRule(tr, {
        srcAliveBefore: Boolean(uBefore),
        srcAliveAfter: Boolean(uAfter),
        tgtAliveBefore: Boolean(vBefore),
        tgtAliveAfter: Boolean(vAfter),
      });
      if (!rule) continue;
      if (rule.portMode === "partial_overlay" || (!uBefore && uAfter) || (vBefore && !vAfter)) {
        specialFlows.push({ kind: "merge_partial", tk, xm, hw, wa, wb, tr });
        continue;
      }
      if (!uBefore || !vAfter) continue;

      if (tr.shape === "reorganize" && !uAfter && !vBefore) {
        reorgEndKeys.add(`${u.id}@${bk}`);
        reorgStartKeys.add(`${v.id}@${bk}`);
        structuralSpecs.push({
          type: "reorganize",
          tr,
          source: u.id,
          target: v.id,
          srcContinues: false,
          tgtContinues: false,
          fillLineage: v.id,
        });
        continue;
      }

      if (rule.portMode === "split_out") {
        // #05 源续 ∧ 目起
        const splitRec = activeSplits.find((s) => s.tr === tr || s.tr.key === tr.key);
        openStartKeys.add(`${v.id}@${bk}`);
        structuralSpecs.push({
          type: "split_out",
          tr,
          source: u.id,
          target: v.id,
          srcContinues: true,
          tgtContinues: false,
          toBelow: splitRec ? splitRec.toBelow : (posAt(v, tk + 1e-4).y >= posAt(u, tk + 1e-4).y),
          reserveH: splitRec ? splitRec.reserveH : null,
          fillLineage: u.id,
        });
      } else if (rule.portMode === "merge_into") {
        // #10 源止 ∧ 目续
        const mergeRec = activeMerges.find((m) => m.tr === tr || m.tr.key === tr.key);
        openEndKeys.add(`${u.id}@${bk}`);
        structuralSpecs.push({
          type: "merge_into",
          tr,
          source: u.id,
          target: v.id,
          srcContinues: false,
          tgtContinues: true,
          fromBelow: mergeRec ? mergeRec.fromBelow : (posAt(u, tk - 1e-4).y >= posAt(v, tk - 1e-4).y),
          absorbH: mergeRec ? mergeRec.step : MERGE_RESERVE_STEP,
          fillLineage: v.id,
        });
      } else {
        // #07 整拆 / #12 合成（源止 ∧ 目起）
        openEndKeys.add(`${u.id}@${bk}`);
        openStartKeys.add(`${v.id}@${bk}`);
        structuralSpecs.push({
          type: tr.shape === "split_whole" || tr.shape === "split_out" ? "split_whole" : "merge_synth",
          tr,
          source: u.id,
          target: v.id,
          srcContinues: false,
          tgtContinues: false,
          fillLineage: v.id,
        });
      }
    }

    // b) #10 暂并期满复置析回（母体为暂并宿主 m.target 延续，子体为复置机构 m.source 新起段）
    for (const m of releasesHere) {
      const hostLin = lineages.get(m.target), relLin = lineages.get(m.source);
      if (!hostLin || !relLin) continue;
      if (!segAt(hostLin, tk - 1e-4) || !segAt(hostLin, tk + 1e-4) || !segAt(relLin, tk + 1e-4)) continue;
      // 若同刻已有显式 split_out transition 覆盖该对谱系，避免重复建流
      if (structuralSpecs.some((sp) => sp.source === hostLin.id && sp.target === relLin.id)) continue;
      openStartKeys.add(`${relLin.id}@${bk}`);
      structuralSpecs.push({
        type: "merge_release",
        tr: {
          key: `release:${m.source}:${m.target}:${bk}`,
          shape: "split_out",
          moment: tk,
          label: tm.labelOf(tk),
          source: hostLin.id,
          target: relLin.id,
          sourceEntity: segAt(hostLin, tk - 1e-4).entityId,
          targetEntity: segAt(relLin, tk + 1e-4).entityId,
          text: `自${segAt(hostLin, tk - 1e-4).label}析出复置${segAt(relLin, tk + 1e-4).label}`,
        },
        source: hostLin.id,
        target: relLin.id,
        srcContinues: true,
        tgtContinues: false,
        toBelow: m.fromBelow,
        reserveH: m.step,
        fillLineage: hostLin.id,
      });
    }

    if (!structuralSpecs.length) continue;

    // 3) 对涉及的所有左截面（在 tk^- 存活谱系）与右截面（在 tk^+ 存活谱系）统一分配竖向端口区间！
    const touchedLeft = new Set(structuralSpecs.map((s) => s.source));
    const touchedRight = new Set(structuralSpecs.map((s) => s.target));
    const leftPortsOfSpec = new Map();
    const rightPortsOfSpec = new Map();
    const leftAudit = [];
    const rightAudit = [];

    const peerCenterYAfter = (linId) => {
      const lin = lineages.get(linId);
      const p = lin && segAt(lin, tk + 1e-4) ? posAt(lin, tk + 1e-4) : null;
      return p ? p.y + p.h / 2 : 0;
    };
    const peerCenterYBefore = (linId) => {
      const lin = lineages.get(linId);
      const p = lin && segAt(lin, tk - 1e-4) ? posAt(lin, tk - 1e-4) : null;
      return p ? p.y + p.h / 2 : 0;
    };

    // ── 左截面 x = wa 切分
    for (const uId of touchedLeft) {
      const u = lineages.get(uId);
      const pa = posAt(u, tk - 1e-4);
      const yaTop = pa.y, yaBot = pa.y + pa.h;
      const outSpecs = structuralSpecs.filter((s) => s.source === uId);
      const uContinues = Boolean(segAt(u, tk + 1e-4)) && outSpecs.some((s) => s.srcContinues);

      if (!uContinues) {
        // 终止源：整个 [yaTop, yaBot] 按目标纵坐标由上至下分配给所有出向流
        const sorted = [...outSpecs].sort((a, b) => peerCenterYAfter(a.target) - peerCenterYAfter(b.target));
        const weights = sorted.map((s) => {
          const v = lineages.get(s.target);
          return Math.max(12, v && segAt(v, tk + 1e-4) ? posAt(v, tk + 1e-4).h : 22);
        });
        const totalW = weights.reduce((acc, w) => acc + w, 0) || 1;
        let cursor = yaTop;
        const ports = [];
        sorted.forEach((sp, idx) => {
          const nextY = idx === sorted.length - 1 ? yaBot : cursor + pa.h * (weights[idx] / totalW);
          leftPortsOfSpec.set(sp, [cursor, nextY]);
          ports.push({ kind: sp.type, top: cursor, bot: nextY });
          cursor = nextY;
        });
        leftAudit.push({ lineageId: uId, totalH: pa.h, y0: yaTop, y1: yaBot, ports });
      } else {
        // 延续母体：[上方析出端口群] + [自身延续左端口] + [下方析出端口群]
        const pb = posAt(u, tk + 1e-4);
        const topOuts = outSpecs.filter((s) => !s.toBelow).sort((a, b) => peerCenterYAfter(a.target) - peerCenterYAfter(b.target));
        const botOuts = outSpecs.filter((s) => s.toBelow).sort((a, b) => peerCenterYAfter(a.target) - peerCenterYAfter(b.target));
        const rawTopSum = topOuts.reduce((acc, s) => acc + (s.reserveH ?? MERGE_RESERVE_STEP), 0);
        const rawBotSum = botOuts.reduce((acc, s) => acc + (s.reserveH ?? MERGE_RESERVE_STEP), 0);
        // 保证自身延续端口至少保留 min(pb.h, pa.h * 0.35)，正常情况下 pa.h - (rawTopSum + rawBotSum) === pb.h
        const maxOutBudget = Math.max(0, pa.h - Math.min(pb.h, Math.max(14, pa.h * 0.3)));
        const scale = (rawTopSum + rawBotSum) > maxOutBudget + 1e-3 && (rawTopSum + rawBotSum) > 0
          ? (maxOutBudget / (rawTopSum + rawBotSum))
          : 1;

        const ports = [];
        let topCursor = yaTop;
        for (const sp of topOuts) {
          const h = (sp.reserveH ?? MERGE_RESERVE_STEP) * scale;
          leftPortsOfSpec.set(sp, [topCursor, topCursor + h]);
          ports.push({ kind: sp.type, top: topCursor, bot: topCursor + h });
          topCursor += h;
        }
        const botTotal = rawBotSum * scale;
        const contTop = topCursor;
        const contBot = yaBot - botTotal;
        ports.push({ kind: "continuation", top: contTop, bot: contBot });
        let botCursor = contBot;
        for (let idx = 0; idx < botOuts.length; idx += 1) {
          const sp = botOuts[idx];
          const nextY = idx === botOuts.length - 1 ? yaBot : botCursor + (sp.reserveH ?? MERGE_RESERVE_STEP) * scale;
          leftPortsOfSpec.set(sp, [botCursor, nextY]);
          ports.push({ kind: sp.type, top: botCursor, bot: nextY });
          botCursor = nextY;
        }

        const cKey = `${uId}@${bk}`;
        const prev = continuationPorts.get(cKey) || { wa, wb };
        prev.leftTop = contTop;
        prev.leftBot = contBot;
        prev.topOut = contTop - yaTop;
        prev.botOut = yaBot - contBot;
        continuationPorts.set(cKey, prev);
        leftAudit.push({ lineageId: uId, totalH: pa.h, y0: yaTop, y1: yaBot, ports });
      }
    }

    // ── 右截面 x = wb 切分
    for (const vId of touchedRight) {
      const v = lineages.get(vId);
      const pb = posAt(v, tk + 1e-4);
      const ybTop = pb.y, ybBot = pb.y + pb.h;
      const inSpecs = structuralSpecs.filter((s) => s.target === vId);
      const vPreexisted = Boolean(segAt(v, tk - 1e-4)) && inSpecs.some((s) => s.tgtContinues);

      if (!vPreexisted) {
        // 新生目标：整个 [ybTop, ybBot] 按源纵坐标由上至下分配给所有入向流（若含 #05 已定好 reserveH 则严格匹配该高度）
        const sorted = [...inSpecs].sort((a, b) => {
          const la = leftPortsOfSpec.get(a);
          const lb = leftPortsOfSpec.get(b);
          const ya = la ? (la[0] + la[1]) / 2 : peerCenterYBefore(a.source);
          const yb = lb ? (lb[0] + lb[1]) / 2 : peerCenterYBefore(b.source);
          return ya - yb;
        });
        const weights = sorted.map((sp) => {
          if (sp.reserveH != null && sp.reserveH > 0) return sp.reserveH;
          const lp = leftPortsOfSpec.get(sp);
          return lp ? Math.max(8, lp[1] - lp[0]) : 22;
        });
        const totalW = weights.reduce((acc, w) => acc + w, 0) || 1;
        let cursor = ybTop;
        const ports = [];
        sorted.forEach((sp, idx) => {
          const nextY = idx === sorted.length - 1 ? ybBot : cursor + pb.h * (weights[idx] / totalW);
          rightPortsOfSpec.set(sp, [cursor, nextY]);
          ports.push({ kind: sp.type, top: cursor, bot: nextY });
          cursor = nextY;
        });
        rightAudit.push({ lineageId: vId, totalH: pb.h, y0: ybTop, y1: ybBot, ports });
      } else {
        // 既有延续目标（#10 并入）：[上方吸纳端口群] + [自身延续右端口] + [下方吸纳端口群]
        const pa = posAt(v, tk - 1e-4);
        const topIns = inSpecs.filter((s) => !s.fromBelow).sort((a, b) => peerCenterYBefore(a.source) - peerCenterYBefore(b.source));
        const botIns = inSpecs.filter((s) => s.fromBelow).sort((a, b) => peerCenterYBefore(a.source) - peerCenterYBefore(b.source));
        // 考虑上限 min(24, count * MERGE_RESERVE_STEP) 带来的真实顶/底扩增厚度
        const actualTopGain = Math.max(0, Math.min(24, topIns.length * MERGE_RESERVE_STEP));
        const actualBotGain = Math.max(0, Math.min(24, botIns.length * MERGE_RESERVE_STEP));
        const maxInBudget = Math.max(0, pb.h - Math.min(pa.h, Math.max(14, pb.h * 0.35)));
        const scale = (actualTopGain + actualBotGain) > maxInBudget + 1e-3 && (actualTopGain + actualBotGain) > 0
          ? (maxInBudget / (actualTopGain + actualBotGain))
          : 1;
        const topTotal = actualTopGain * scale;
        const botTotal = actualBotGain * scale;

        const ports = [];
        let topCursor = ybTop;
        topIns.forEach((sp, idx) => {
          const nextY = idx === topIns.length - 1 ? (ybTop + topTotal) : topCursor + (topTotal / topIns.length);
          rightPortsOfSpec.set(sp, [topCursor, nextY]);
          ports.push({ kind: sp.type, top: topCursor, bot: nextY });
          topCursor = nextY;
        });
        const contTop = ybTop + topTotal;
        const contBot = ybBot - botTotal;
        ports.push({ kind: "continuation", top: contTop, bot: contBot });
        let botCursor = contBot;
        botIns.forEach((sp, idx) => {
          const nextY = idx === botIns.length - 1 ? ybBot : botCursor + (botTotal / botIns.length);
          rightPortsOfSpec.set(sp, [botCursor, nextY]);
          ports.push({ kind: sp.type, top: botCursor, bot: nextY });
          botCursor = nextY;
        });

        const cKey = `${vId}@${bk}`;
        const prev = continuationPorts.get(cKey) || { wa, wb };
        prev.rightTop = contTop;
        prev.rightBot = contBot;
        prev.topIn = contTop - ybTop;
        prev.botIn = ybBot - contBot;
        continuationPorts.set(cKey, prev);
        rightAudit.push({ lineageId: vId, totalH: pb.h, y0: ybTop, y1: ybBot, ports });
      }
    }

    const solvedFlows = [];
    for (const sp of structuralSpecs) {
      const lp = leftPortsOfSpec.get(sp);
      const rp = rightPortsOfSpec.get(sp);
      if (!lp || !rp) continue;
      solvedFlows.push({
        kind: sp.type === "reorganize" ? "reorganize" : "port_flow",
        flowSubtype: sp.type,
        tr: sp.tr,
        tk,
        xm,
        hw,
        xs: wa,
        xe: wb,
        sTop: lp[0],
        sBot: lp[1],
        tTop: rp[0],
        tBot: rp[1],
        fillLineage: sp.fillLineage,
      });
    }
    portFlowsByBreak.set(bk, solvedFlows);
    portAuditSeams.push({ tk, xm, wa, wb, hw, leftAudit, rightAudit, flows: solvedFlows });
  }

  return {
    reorgBundleMoments,
    halfWidthByBreak,
    gapHalfAt,
    continuationPorts,
    portFlowsByBreak,
    specialFlows,
    portAuditSeams,
    openStartKeys,
    openEndKeys,
    reorgStartKeys,
    reorgEndKeys,
  };
}
