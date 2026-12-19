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
import { reorganizationBundles } from "./rule_events.js";
import { MERGE_RESERVE_STEP, classifyTransitionPortRule } from "./port_rules.js";
import { PORT_CONTINUATION_SHAPES } from "./transition_semantics.js";

/** 两端水平零斜率三次 Hermite 曲线 SVG 片段。 */
export const sCurve = (xa, ya, xb, yb) => {
  const dx = (xb - xa) / 3;
  return `C${xa + dx},${ya} ${xb - dx},${yb} ${xb},${yb}`;
};

export function sCurveYAt(xa, ya, xb, yb, xq) {
  if (xq <= xa) return ya;
  if (xq >= xb) return yb;
  const t = (xq - xa) / (xb - xa);
  return ya + (yb - ya) * t * t * (3 - 2 * t);
}

export function solvePortFlows(tm, st, { x, GEO }) {
  const G = GEO;
  const lineages = tm.lineages;
  const { breaks, posAt, segAt, contentH, activeMerges, activeSplits, showDuty, branchWeightAt } = st;

  const bundles = reorganizationBundles(tm.transitions);
  const reorgBundleMoments = new Set(bundles.map(group => group[0].moment.toFixed(3)));
  const bundled = new Set(bundles.flat());

  const needsTransitionGap = (tk) => {
    const hasVisibleTr = tm.transitions.some((tr) => {
      if (Math.abs(tr.moment - tk) >= 1e-3) return false;
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (!u || !v) return false;
      if (tr.shape === "duty" || tr.shape === "duty_shared") {
        return Boolean(showDuty && (segAt(u, tk - 1e-4) || segAt(u, tk + 1e-4)) && (segAt(v, tk - 1e-4) || segAt(v, tk + 1e-4)));
      }
      if (u.id === v.id) return false;
      return Boolean((segAt(u, tk - 1e-4) || segAt(u, tk + 1e-4)) && (segAt(v, tk - 1e-4) || segAt(v, tk + 1e-4)));
    });
    if (hasVisibleTr) return true;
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
  const needsGapArr = breaks.map((tk, idx) => (idx > 0 && idx < breaks.length - 1 ? needsTransitionGap(tk) : false));
  const activeGapCount = needsGapArr.filter(Boolean).length;
  const totalPlotSpan = breaks.length >= 2 ? Math.max(1, x(breaks.at(-1)) - x(breaks[0])) : 0;
  // 当高频分合导致一屏内交界缝 >= 6 条时，按平均切片槽宽收紧弯道占比，把横向空间还给稳态条带文字（编制与职事）
  const isDenseTransitions = activeGapCount >= 6 && totalPlotSpan > 0;
  const avgSlotPx = isDenseTransitions ? totalPlotSpan / (activeGapCount + 1) : Infinity;
  const denseHalfCap = isDenseTransitions ? Math.max(9.5, Math.min(42, avgSlotPx * 0.165)) : Infinity;
  const denseRatioCap = isDenseTransitions ? Math.max(0.16, Math.min(0.32, avgSlotPx / 360)) : 1;
  const halfWidthByBreak = new Map();
  const seamLeftByBreak = new Map();
  const seamRightByBreak = new Map();
  const seamAnchorByBreak = new Map();
  for (let i = 1; i < breaks.length - 1; i += 1) {
    const tk = breaks[i];
    const key = tk.toFixed(5);
    if (!needsGapArr[i]) {
      halfWidthByBreak.set(key, 0);
      seamLeftByBreak.set(key, 0);
      seamRightByBreak.set(key, 0);
      seamAnchorByBreak.set(key, "center");
      continue;
    }
    const leftPx = x(tk) - x(breaks[i - 1]);
    const rightPx = x(breaks[i + 1]) - x(tk);
    const maxDy = maxTransitionDropAt(tk);
    const isBundle = reorgBundleMoments.has(tk.toFixed(3));
    const trsAtTk = tm.transitions.filter((tr) => Math.abs(tr.moment - tk) < 1e-3);
    const hasCompoundDuty = showDuty
      && trsAtTk.some((tr) => tr.shape === "duty" || tr.shape === "duty_shared")
      && [...lineages.values()].some((lin) => {
        const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
        return sa && sb && Math.abs(posAt(lin, tk - 1e-4).y - posAt(lin, tk + 1e-4).y) > 8;
      });
    const hasSplitOrMerge = trsAtTk.some((tr) => tr.shape === "split_out")
      || activeMerges.some((m) => Math.abs(m.start - tk) < 1e-3 || Math.abs(m.end - tk) < 1e-3);
    const changesParent = [...lineages.values()].some(lin => {
      const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
      return sa && sb && sa.container !== sb.container;
    });
    const structural = trsAtTk.some(tr => PORT_CONTINUATION_SHAPES.has(tr.shape));
    const hasRenamedSplitSource = trsAtTk.some((tr) => {
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (!u || !v || u.id === v.id) return false;
      const uBefore = segAt(u, tk - 1e-4), uAfter = segAt(u, tk + 1e-4);
      const vBefore = segAt(v, tk - 1e-4), vAfter = segAt(v, tk + 1e-4);
      if (!uBefore || !uAfter || uBefore.entityId === uAfter.entityId) return false;
      const rule = classifyTransitionPortRule(tr, {
        srcAliveBefore: true,
        srcAliveAfter: true,
        tgtAliveBefore: Boolean(vBefore),
        tgtAliveAfter: Boolean(vAfter),
      });
      return rule?.portMode === "split_out";
    });
    const hasOnlyOutwardAtTk = !isBundle && !changesParent
      && !activeMerges.some((m) => Math.abs(m.start - tk) < 1e-3)
      && trsAtTk.every((tr) => {
        if (tr.shape === "duty" || tr.shape === "duty_shared") return true;
        const u = lineages.get(tr.source), v = lineages.get(tr.target);
        if (!u || !v || u.id === v.id) return true;
        const uBefore = segAt(u, tk - 1e-4), uAfter = segAt(u, tk + 1e-4);
        const vBefore = segAt(v, tk - 1e-4), vAfter = segAt(v, tk + 1e-4);
        const rule = classifyTransitionPortRule(tr, {
          srcAliveBefore: Boolean(uBefore),
          srcAliveAfter: Boolean(uAfter),
          tgtAliveBefore: Boolean(vBefore),
          tgtAliveAfter: Boolean(vAfter),
        });
        return !rule || rule.portMode === "split_out";
      });
    const isLeftAnchored = hasRenamedSplitSource && hasOnlyOutwardAtTk;

    const rawDesiredHalf = isBundle
      ? Math.min(28, Math.max(16, maxDy * 0.16))
      : (changesParent || structural)
        ? Math.min(42, Math.max(G.TITLE_H, maxDy * 0.45))
      : hasSplitOrMerge
        ? Math.min(28, Math.max(G.TITLE_H, maxDy * 0.4))
        : hasCompoundDuty
          ? Math.min(28, Math.max(16, maxDy * 0.15))
          : maxDy > 80
            ? Math.min(42, Math.max(16, maxDy * 0.14))
            : Math.min(16, Math.max(9.5, maxDy * 0.14));
    const tallStructFlow = (structural || changesParent) && maxDy > 140;
    const effDenseHalfCap = tallStructFlow ? Math.max(denseHalfCap, Math.min(31, avgSlotPx * 0.28)) : denseHalfCap;
    const effDenseRatioCap = tallStructFlow ? Math.max(denseRatioCap, 0.33) : denseRatioCap;
    const desiredHalf = Math.min(rawDesiredHalf, effDenseHalfCap);
    const rawBaseRatio = isBundle ? 0.30 : (structural || hasSplitOrMerge || hasCompoundDuty) ? 0.34 : (changesParent && maxDy > 140 ? 0.33 : maxDy > 80 ? 0.34 : 0.23);
    const baseRatio = Math.min(rawBaseRatio, effDenseRatioCap);
    const edgeRatio = Math.min(0.44, effDenseRatioCap * 1.35);
    const leftSubYear = tallStructFlow && (tk - breaks[i - 1]) < 0.45;
    const rightSubYear = tallStructFlow && (breaks[i + 1] - tk) < 0.45;
    const subYearRatio = Math.min(0.41, Math.max(baseRatio, 0.40));
    const leftRatio = !needsGapArr[i - 1] && (structural || hasSplitOrMerge || maxDy > 80)
      ? edgeRatio : (leftSubYear ? subYearRatio : baseRatio);
    const rightRatio = !needsGapArr[i + 1] && (structural || hasSplitOrMerge || maxDy > 80)
      ? edgeRatio : (rightSubYear ? subYearRatio : baseRatio);
    if (isLeftAnchored) {
      // 改名续存与分出独立同刻发生时：全部触发起口钉死在 x(tk)（改名竖虚线），分出流带从 x(tk) 向右平滑展开至 wb，
      // 彻底消除 wa / xm / wb 三处错位。
      const rightSpan = Math.max(6, Math.min(56, 2 * desiredHalf, rightPx * Math.min(0.32, rightRatio * 1.15)));
      seamLeftByBreak.set(key, 0);
      seamRightByBreak.set(key, rightSpan);
      seamAnchorByBreak.set(key, "left");
      halfWidthByBreak.set(key, rightSpan / 2);
    } else {
      const hw = Math.max(3, Math.min(desiredHalf, leftPx * leftRatio, rightPx * rightRatio));
      seamLeftByBreak.set(key, hw);
      seamRightByBreak.set(key, hw);
      seamAnchorByBreak.set(key, "center");
      halfWidthByBreak.set(key, hw);
    }
  }
  const gapHalfAt = (t) => halfWidthByBreak.get((+t).toFixed(5)) ?? 0;
  const seamLeftAt = (t) => seamLeftByBreak.get((+t).toFixed(5)) ?? 0;
  const seamRightAt = (t) => seamRightByBreak.get((+t).toFixed(5)) ?? 0;
  const seamAnchorAt = (t) => seamAnchorByBreak.get((+t).toFixed(5)) ?? "center";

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
    const lg = seamLeftAt(tk), rg = seamRightAt(tk);
    const hw = (lg + rg) / 2;
    if (hw <= 0) continue;
    const anchor = seamAnchorAt(tk);
    const xm = x(tk);
    const wa = xm - lg, wb = xm + rg;
    const bk = breakKey(tk);

    // 收集此断点上的全部原子跨轨流操作
    const trsHere = tm.transitions.filter((tr) => Math.abs(tr.moment - tk) < 1e-3);
    const releasesHere = activeMerges.filter((m) => Number.isFinite(m.end) && Math.abs(m.end - tk) < 1e-3);

    // a) 多对多改置集束单独记录为 reorg_bundle（占满源/目标全截面，但带改置束腰口与 | / || 端帽）
    for (const bundleTrs of bundles) {
      if (!trsHere.includes(bundleTrs[0])) continue;
      for (const tr of bundleTrs) {
        reorgEndKeys.add(`${tr.source}@${bk}`);
        reorgStartKeys.add(`${tr.target}@${bk}`);
      }
      specialFlows.push({ kind: "reorg_bundle", tk, xm, hw, wa, wb, group: bundleTrs });
    }

    const structuralSpecs = [];
    for (const tr of trsHere) {
      if (bundled.has(tr)) continue;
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
      } else if (rule.portMode === "split_join") {
        // 源止分拆至因起年未载而先存续虚线的目标：目标不加厚，严格按真实纵坐标近侧汇入，零穿带零鼓包
        openEndKeys.add(`${u.id}@${bk}`);
        const pu = posAt(u, tk - 1e-4);
        const pv = posAt(v, tk - 1e-4);
        structuralSpecs.push({
          type: "split_join",
          tr,
          source: u.id,
          target: v.id,
          srcContinues: false,
          tgtContinues: true,
          fromBelow: (pu.y + pu.h / 2) >= (pv.y + pv.h / 2),
          absorbH: 6,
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
        const freed = Math.max(0, pa.h - pb.h - rawTopSum);
        if (freed && botOuts.length && botOuts.every(s => s.type === "split_out" && s.reserveH == null)) {
          // 续存边保持水平；把实际释放的截面按各新带高度分给同刻分支。
          const heights = botOuts.map(s => posAt(lineages.get(s.target), tk + 1e-4).h);
          const sum = heights.reduce((a, b) => a + b, 0);
          if (sum > 0) botOuts.forEach((s, i) => { s.reserveH = freed * heights[i] / sum; });
        }
        const rawBotSum = botOuts.reduce((acc, s) => acc + (s.reserveH ?? MERGE_RESERVE_STEP), 0);
        // 几何边界不变量：若母体在 tk 处含有跨缝续存的内嵌子框，下方出向端口群严格限制在续存子框下方的留白区 [maxContChildBot + 1, yaBot] 内，
        // 绝不侵入在位子框；仅在 tk^- 终止于左截面的子框已随该缝释放空间，不再把同刻析出流压扁成细针。
        let activeChildMaxBot = null;
        for (const kid of lineages.values()) {
          if (kid.id === uId) continue;
          const ks = segAt(kid, tk - 1e-4);
          const ksAfter = segAt(kid, tk + 1e-4);
          if (ks && ks.container === uId && ksAfter && ksAfter.container === uId) {
            const kp = posAt(kid, tk - 1e-4);
            if (kp) activeChildMaxBot = activeChildMaxBot == null ? (kp.y + kp.h) : Math.max(activeChildMaxBot, kp.y + kp.h);
          }
        }
        const botRimBudget = activeChildMaxBot != null ? Math.max(2, yaBot - activeChildMaxBot - 1) : Infinity;
        const clampedBotSum = Math.min(rawBotSum, botRimBudget);
        // 保证自身延续端口至少保留 min(pb.h, pa.h * 0.3)
        const maxOutBudget = Math.max(0, pa.h - Math.min(pb.h, Math.max(14, pa.h * 0.3)));
        const totalRequested = rawTopSum + clampedBotSum;
        const scale = totalRequested > maxOutBudget + 1e-3 && totalRequested > 0
          ? (maxOutBudget / totalRequested)
          : 1;
        const botScale = rawBotSum > 0 ? (clampedBotSum / rawBotSum) * scale : scale;

        const ports = [];
        let topCursor = yaTop;
        for (const sp of topOuts) {
          const h = (sp.reserveH ?? MERGE_RESERVE_STEP) * scale;
          leftPortsOfSpec.set(sp, [topCursor, topCursor + h]);
          ports.push({ kind: sp.type, top: topCursor, bot: topCursor + h });
          topCursor += h;
        }
        const botTotal = rawBotSum * botScale;
        const contTop = topCursor;
        const contBot = yaBot - botTotal;
        ports.push({ kind: "continuation", top: contTop, bot: contBot });
        let botCursor = contBot;
        for (let idx = 0; idx < botOuts.length; idx += 1) {
          const sp = botOuts[idx];
          const nextY = idx === botOuts.length - 1 ? yaBot : botCursor + (sp.reserveH ?? MERGE_RESERVE_STEP) * botScale;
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
      // 同一来源可能已拆分给多个目标，实际端口中心不等于来源带中心。
      const leftCenter = sp => {
        const p = leftPortsOfSpec.get(sp);
        return p ? (p[0] + p[1]) / 2 : peerCenterYBefore(sp.source);
      };
      const sorted = inSpecs.sort((a,b) => leftCenter(a) - leftCenter(b));

      if (!vPreexisted) {
        // 新生目标：整个 [ybTop, ybBot] 按源纵坐标由上至下分配给所有入向流（若含 #05 已定好 reserveH 则严格匹配该高度；
        // 若为合并且各前身携带不同拓扑支数权重，如 2 支 + 1 支，则按支数权重比例切分端口以忠实反映合流来源占比）。
        const hasWeightedSrc = Boolean(branchWeightAt) && sorted.length >= 2
          && sorted.every((sp) => sp.reserveH == null && (sp.type === "merge_synth" || sp.type === "split_whole"))
          && sorted.some((sp) => branchWeightAt(lineages.get(sp.source), tk - 1e-4) > 1 + 1e-3);
        const weights = sorted.map((sp) => {
          if (sp.reserveH != null && sp.reserveH > 0) return sp.reserveH;
          if (hasWeightedSrc) return Math.max(1, branchWeightAt(lineages.get(sp.source), tk - 1e-4));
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
        // 保留求高时上下两侧预留的端口数量；嵌套和紧排后按实测纵序分配，不跨侧逆序。
        const topCount = sorted.filter(s => !s.fromBelow).length;
        const topIns = sorted.slice(0, topCount);
        const botIns = sorted.slice(topCount);
        // 考虑上限 min(24, sum(absorbH)) 带来的真实顶/底扩增厚度（split_join 目标等高不鼓包，仅在既有厚度内开近侧汇口）
        const actualTopGain = Math.max(0, Math.min(24, topIns.reduce((acc, s) => acc + (s.absorbH ?? MERGE_RESERVE_STEP), 0)));
        const actualBotGain = Math.max(0, Math.min(24, botIns.reduce((acc, s) => acc + (s.absorbH ?? MERGE_RESERVE_STEP), 0)));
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

    const leftBoundsByLin = new Map(leftAudit.map((s) => [s.lineageId, { y0: s.y0, y1: s.y1 }]));
    const rightBoundsByLin = new Map(rightAudit.map((s) => [s.lineageId, { y0: s.y0, y1: s.y1 }]));
    const solvedFlows = [];
    for (const sp of structuralSpecs) {
      const lp = leftPortsOfSpec.get(sp);
      const rp = rightPortsOfSpec.get(sp);
      if (!lp || !rp) continue;
      const lb = leftBoundsByLin.get(sp.source);
      const rb = rightBoundsByLin.get(sp.target);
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
        sTopInternal: Boolean(lb && lp[0] > lb.y0 + 0.5),
        sBotInternal: Boolean(lb && lp[1] < lb.y1 - 0.5),
        tTopInternal: Boolean(rb && rp[0] > rb.y0 + 0.5),
        tBotInternal: Boolean(rb && rp[1] < rb.y1 - 0.5),
        fillLineage: sp.fillLineage,
      });
    }
    portFlowsByBreak.set(bk, solvedFlows);
    portAuditSeams.push({ tk, xm, wa, wb, hw, anchor, leftAudit, rightAudit, flows: solvedFlows });
  }

  return {
    reorgBundleMoments,
    halfWidthByBreak,
    gapHalfAt,
    seamLeftAt,
    seamRightAt,
    seamAnchorAt,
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
