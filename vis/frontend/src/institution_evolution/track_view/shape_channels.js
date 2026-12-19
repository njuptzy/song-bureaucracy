/**
 * 单机构沿革详图 · 第 ⑤ 层子模块：职事脉线、编制胶囊与同构复置虚线续连（shape_channels.js）。
 * 由 `shape_builder.js` 机械拆出，保持像素级输出 100% 一致。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { sCurve, sCurveYAt } from "./port_flow.js";
import { classifyStaffClerk } from "./row_packing.js";

export function buildShapeChannels({
  tm, topo, runGeoms, renameSeams, lineages, showDuty, showStaff, x, r1, tw, G,
  dutyPlanByLin, dutyRowsOf, dutyJointX, titleHOf, ribbonBoxes, staffOf, staffLayoutByLin, segAt,
}) {
  // ── 5. 职事脉线 veins 与同构复置虚线续连（复用于职事脉线与编制胶囊）
  const ancestorIdsOf = (linId) => {
    const anc = new Set();
    const queue = [linId];
    while (queue.length) {
      const cur = lineages.get(queue.pop());
      if (!cur) continue;
      for (const s of cur.segments || []) {
        if (s.container != null && !anc.has(s.container)) {
          anc.add(s.container);
          queue.push(s.container);
        }
      }
    }
    return anc;
  };
  const buildBridgePaths = (linId, xA, yA, xB, yB) => {
    if (!(xB > xA + 6)) return [];
    const anc = ancestorIdsOf(linId);
    const yMin = Math.min(yA, yB), yMax = Math.max(yA, yB);
    const blocked = [];
    for (const rg of runGeoms) {
      const oid = rg.band.lineage.id;
      if (anc.has(oid)) continue;
      for (const p of rg.pieces) {
        if (p.stub) continue;
        // 同谱系首尾自身段不遮挡，但若中间跳过一段未设该职的同谱系独立运行段，同样避让不穿过其箱体内部
        if (oid === linId && !(p.x0 > xA + 4 && p.x1 < xB - 4)) continue;
        if (p.x1 <= xA + 2 || p.x0 >= xB - 2) continue;
        if (yMax < p.y - 2 || yMin > p.y + p.h + 2) continue;
        blocked.push([Math.max(xA, p.x0 - 5), Math.min(xB, p.x1 + 5)]);
      }
    }
    if (!blocked.length) {
      const d = Math.abs(yA - yB) > 0.5
        ? `M${xA},${yA} ${sCurve(xA, yA, xB, yB)}`
        : `M${xA},${yA} H${xB}`;
      return [d];
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [a, b] of blocked) {
      const last = merged.at(-1);
      if (last && a <= last[1] + 2) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    const evalY = (xq) => (Math.abs(yA - yB) > 0.5 ? sCurveYAt(xA, yA, xB, yB, xq) : yA);
    const parts = [];
    let curX = xA;
    for (const [ox0, ox1] of merged) {
      if (ox0 - curX >= 6) {
        const ya = evalY(curX), yb = evalY(ox0);
        parts.push(Math.abs(ya - yb) > 0.5 ? `M${curX},${ya} ${sCurve(curX, ya, ox0, yb)}` : `M${curX},${ya} H${ox0}`);
      }
      curX = Math.max(curX, ox1);
    }
    if (xB - curX >= 6) {
      const ya = evalY(curX), yb = evalY(xB);
      parts.push(Math.abs(ya - yb) > 0.5 ? `M${curX},${ya} ${sCurve(curX, ya, xB, yb)}` : `M${curX},${ya} H${xB}`);
    }
    return parts;
  };
  const veins = [];
  const geoVeinBridges = [];
  if (showDuty) {
    const placeVeinLabelOnSpan = (label, wx0, wx1, labelY, linId) => {
      const spanW = wx1 - wx0;
      if (!label || spanW < 14) return null;
      let cx = (wx0 + wx1) / 2;
      let avail = Math.max(0, spanW - (spanW < 72 ? 4 : 10));
      const vTextW = tw(label, 9.4);
      const vTextHalf = vTextW / 2 + 5;
      const seamBoxes = renameSeams
        .filter((sm) => sm.lineageId === linId && sm.y0 < labelY + 6 && sm.y1 > labelY - 6)
        .map((sm) => ({ x0: sm.x - 5, x1: sm.x + 5, y0: sm.y0, y1: sm.y1 }));
      const vBlocked = [...ribbonBoxes, ...seamBoxes]
        .filter((b) => b.y0 < labelY + 6 && b.y1 > labelY - 6 && b.x1 > wx0 && b.x0 < wx1)
        .map((b) => [Math.max(wx0, b.x0), Math.min(wx1, b.x1)])
        .sort((a, b) => a[0] - b[0]);
      if (vBlocked.length && vBlocked.some(([bx0, bx1]) => (cx - vTextHalf) < bx1 && (cx + vTextHalf) > bx0)) {
        const vMerged = [];
        for (const [a, b] of vBlocked) {
          const last = vMerged.at(-1);
          if (last && a <= last[1] + 2) last[1] = Math.max(last[1], b);
          else vMerged.push([a, b]);
        }
        const vFree = [];
        let vCur = wx0 + 5;
        for (const [a, b] of vMerged) {
          if (a - vCur > 14) vFree.push([vCur, a]);
          vCur = Math.max(vCur, b);
        }
        if (wx1 - 5 - vCur > 14) vFree.push([vCur, wx1 - 5]);
        if (vFree.length) {
          const vFit = vFree.filter(([a, b]) => (b - a) >= vTextW + 8);
          const vPool = vFit.length ? vFit : vFree;
          const vBest = vPool.reduce((bestSpan, cur) => {
            if (vFit.length) {
              const dBest = Math.abs((bestSpan[0] + bestSpan[1]) / 2 - cx);
              const dCur = Math.abs((cur[0] + cur[1]) / 2 - cx);
              return dCur < dBest ? cur : bestSpan;
            }
            return (cur[1] - cur[0]) > (bestSpan[1] - bestSpan[0]) ? cur : bestSpan;
          });
          cx = (vBest[0] + vBest[1]) / 2;
          avail = Math.max(0, (vBest[1] - vBest[0]) - 8);
        }
      }
      return { x: cx, y: labelY, avail };
    };

    for (const g of runGeoms) {
      const lin = g.band.lineage;
      if (lin.role === "frame") continue;
      const plan = dutyPlanByLin.get(lin.id);
      if (!plan || !plan.rows.length) continue;
      const titleH = titleHOf(lin);
      const cY = (p) => p.y + (p.topExtra || 0) + (p.contentPadTop || 0);
      for (const rowObj of plan.rows) {
        const row = rowObj.rowIdx ?? 0;
        const off = titleH + 4 + row * G.DUTY_ROW + (G.DUTY_ROW - 3);
        const isLastRow = row === (plan.laneCount ?? plan.rows.length) - 1;
        for (const span of rowObj.spans) {
          const sub = g.pieces.filter((p) => !p.stub && p.t1 > span.start + 1e-6 && p.t0 < span.end - 1e-6);
          if (!sub.length) continue;
          const firstIdx = g.pieces.indexOf(sub[0]);
          const lastIdx = g.pieces.indexOf(sub.at(-1));
          const prevJt = firstIdx > 0 ? g.joints[firstIdx - 1] : null;
          const nextJt = lastIdx < g.pieces.length - 1 ? g.joints[lastIdx] : null;
          const hasIn = span.inTrs?.some((tr) => Math.abs(tr.moment - span.start) < 1e-3);
          const hasOut = span.outTrs?.some((tr) => Math.abs(tr.moment - span.end) < 1e-3);
          const hasStartCap = firstIdx === 0 && span.start <= sub[0].t0 + 1e-4 && g.run.hasStartCap;
          const hasLaterRun = g.band.runs.indexOf(g.run) < g.band.runs.length - 1;
          const bandFadeRight = lastIdx === g.pieces.length - 1 && g.run.continuesRight && !g.run.endOpen && !g.run.endReorg && !hasLaterRun;
          const fadeRight = !hasOut && bandFadeRight && span.end >= sub.at(-1).t1 - 1e-4;

          let gx0;
          if (hasIn) gx0 = dutyJointX(g, sub[0], span.start, "in");
          else if (span.start > sub[0].t0 + 1e-4) gx0 = Math.max(sub[0].x0 + 6.5, x(span.start));
          else {
            const flatBodyAfterPrev = Boolean(
              prevJt && prevJt.anchor === "left" && !prevJt.topChange
              && Math.abs(prevJt.leftContTop - prevJt.rightContTop) < 0.05
              && Math.abs(prevJt.leftContBot - prevJt.rightContBot) < 0.05
              && Math.abs(prevJt.rightContBot - prevJt.ybBot) < 0.05,
            );
            const flatStart = prevJt && (prevJt.topChange || prevJt.botChange)
              ? (flatBodyAfterPrev ? prevJt.wa : prevJt.wb)
              : sub[0].x0;
            gx0 = flatStart + (span.startDot ? 5.5 : (hasStartCap ? 8.5 : 6.5));
          }

          let gx1;
          if (hasOut) gx1 = dutyJointX(g, sub.at(-1), span.end, "out");
          else if (span.end < sub.at(-1).t1 - 1e-4) gx1 = Math.min(sub.at(-1).x1 - 6.5, x(span.end));
          else {
            const flatEnd = nextJt && (nextJt.topChange || nextJt.botChange) ? nextJt.wa : sub.at(-1).x1;
            gx1 = flatEnd - (span.endStop ? 5.5 : (fadeRight ? 4 : 6.5));
          }

          const minVeinW = (hasIn || hasOut) ? 4 : 12;
          if (gx1 - gx0 < minVeinW) continue;

          let d = `M${gx0},${cY(sub[0]) + off}`;
          for (let k = 0; k < sub.length - 1; k += 1) {
            const a = sub[k], b = sub[k + 1];
            const jt = g.joints[g.pieces.indexOf(a)];
            if (jt && Math.abs(cY(a) - cY(b)) > 0.01) d += ` H${jt.wa} ${sCurve(jt.wa, cY(a) + off, jt.wb, cY(b) + off)}`;
          }
          d += ` H${gx1}`;

          const plateaus = [];
          for (const pc of sub) {
            const last = plateaus.at(-1);
            if (last && Math.abs(cY(last.pieces.at(-1)) - cY(pc)) <= 1 && last.entityId === pc.seg.entityId) last.pieces.push(pc);
            else plateaus.push({ entityId: pc.seg.entityId, pieces: [pc] });
          }
          const filteredPlateaus = plateaus.filter((pl, idx) => {
            const widthOf = (p) => p.pieces.at(-1).x1 - p.pieces[0].x0;
            const prev = idx > 0 ? plateaus[idx - 1] : null;
            const next = idx < plateaus.length - 1 ? plateaus[idx + 1] : null;
            if (prev && prev.entityId === pl.entityId && widthOf(prev) >= widthOf(pl)) return false;
            if (next && next.entityId === pl.entityId && widthOf(next) > widthOf(pl)) return false;
            return true;
          });
          const labels = [];
          const fullTextW = rowObj.label ? tw(rowObj.label, 9.4) : 0;
          const plateauCandidates = (filteredPlateaus.length ? filteredPlateaus : plateaus).map((pl) => {
            const pFirst = pl.pieces[0], pLast = pl.pieces.at(-1);
            const iFirst = g.pieces.indexOf(pFirst), iLast = g.pieces.indexOf(pLast);
            const jL = iFirst > 0 ? g.joints[iFirst - 1] : null;
            const jR = iLast < g.pieces.length - 1 ? g.joints[iLast] : null;
            const leftPad = jL && (jL.topChange || jL.botChange) ? jL.wb + 4 : (jL?.rename ? Math.max(pFirst.x0 + 4, (renameSeams.find((sm) => sm.lineageId === lin.id && Math.abs(sm.t - pFirst.t0) < 1e-3)?.x ?? pFirst.x0) + 6) : pFirst.x0 + 4);
            const rightPad = jR && (jR.topChange || jR.botChange) ? jR.wa - 4 : (jR?.rename ? Math.min(pLast.x1 - 4, (renameSeams.find((sm) => sm.lineageId === lin.id && Math.abs(sm.t - pLast.t1) < 1e-3)?.x ?? pLast.x1) - 6) : pLast.x1 - 4);
            const wx0 = Math.max(gx0, leftPad);
            const wx1 = Math.min(gx1, rightPad);
            const placed = placeVeinLabelOnSpan(rowObj.label, wx0, wx1, cY(pFirst) + off, lin.id);
            return placed ? { ...placed, isNested: Boolean(pFirst.isNested), entityId: pFirst.seg.entityId, spanW: wx1 - wx0 } : null;
          }).filter(Boolean);

          if (plateauCandidates.length) {
            const widestCand = plateauCandidates.reduce((a, b) => (b.avail > a.avail ? b : a));
            for (const cand of plateauCandidates) {
              if (cand === widestCand || cand.avail >= Math.max(44, fullTextW + 10)) labels.push(cand);
            }
          }
          const primary = labels[0] || { x: (gx0 + gx1) / 2, y: cY(sub[0]) + off, avail: Math.max(0, gx1 - gx0 - 16), isNested: Boolean(sub[0].isNested), entityId: sub[0].seg.entityId };
          const hasEventEdge = Boolean(hasIn || hasOut || span.startDot || span.endStop);
          const veinBoundedRange = !hasEventEdge && span.timeType === "bounded" && Number.isFinite(span.yearStart)
            ? { t0: Number(span.yearStart), t1: Number.isFinite(span.yearEnd) ? Number(span.yearEnd) : Number(span.yearStart), rawTime: span.rawTime || "", oneSided: (span.yearEnd ?? span.yearStart) <= span.yearStart }
            : null;
          const matchedDuty = (lin.duties || []).find((d) => d.label === rowObj.label && (d.entityId === primary.entityId || d.entityId == null))
            || (lin.duties || []).find((d) => d.label === rowObj.label)
            || null;
          veins.push({
            d,
            duty: matchedDuty,
            ruleKeys: [...(hasIn ? [] : span.startKeys || []), ...(hasOut ? [] : span.endKeys || [])],
            transferTrs: [...(span.inTrs || []), ...(span.outTrs || [])],
            label: rowObj.label,
            overflow: isLastRow ? plan.overflow : [],
            lineageId: lin.id,
            entityId: primary.entityId,
            t0: Math.max(span.start, sub[0].t0),
            t1: Math.min(span.end, sub.at(-1).t1),
            isNested: primary.isNested,
            fadeRight,
            startDot: Boolean(span.startDot && !hasIn),
            endStop: Boolean(span.endStop && !hasOut),
            startBounded: span.startBounded || null,
            endBounded: span.endBounded || null,
            broadAttest: Boolean(veinBoundedRange),
            boundedRange: veinBoundedRange,
            isUndated: Boolean(!hasEventEdge && span.timeType === "undated"),
            rawTime: span.rawTime || "",
            hasEventEdge,
            x0: gx0,
            y0: cY(sub[0]) + off,
            x1: gx1,
            y1: cY(sub.at(-1)) + off,
            labelX: primary.x,
            labelY: primary.y,
            labelAvail: primary.avail,
            labels,
          });
        }
      }
    }

    // 方案 3 · 同构复置常设职事去重 + 段间虚线续连：
    // 同一机构谱系与实体名在多次复置中延续同一条未变更常设职事时，
    // 每段机构内部均保持实线，仅在首次、事件端点、全称可容或显著更宽段标字；
    // 其余复置窄段省去重复省略号文字，并在两段实线之间以花青虚线直连（自动避让途中无关机构框），一目了然表达“同前延续”。
    const veinGroups = new Map();
    for (const v of veins) {
      if (!v.label) continue;
      const gk = `${v.lineageId}|${v.entityId}|${v.label}`;
      if (!veinGroups.has(gk)) veinGroups.set(gk, []);
      veinGroups.get(gk).push(v);
    }
    for (const grp of veinGroups.values()) {
      if (grp.length < 2) continue;
      grp.sort((a, b) => a.x0 - b.x0);
      const fullW = tw(grp[0].label, 8.8);
      let maxLabeledAvail = 0;
      for (let idx = 0; idx < grp.length; idx += 1) {
        const v = grp[idx];
        const maxAvail = Math.max(v.labelAvail || 0, ...(v.labels || []).map((lp) => lp.avail || 0));
        const mustLabel = idx === 0
          || v.hasEventEdge
          || maxAvail >= fullW
          || maxAvail >= maxLabeledAvail + 18;
        if (mustLabel) {
          v.labelSuppressed = false;
          maxLabeledAvail = Math.max(maxLabeledAvail, maxAvail);
        } else {
          v.labelSuppressed = true;
          const prev = grp[idx - 1];
          const paths = buildBridgePaths(v.lineageId, prev.x1, prev.y1, v.x0, v.y0);
          if (paths.length) {
            geoVeinBridges.push({
              lineageId: v.lineageId,
              entityId: v.entityId,
              label: v.label,
              t0: prev.t1,
              t1: v.t0,
              paths,
            });
          }
        }
      }
    }
  }

  // ── 6. 编制胶囊 capsules（复用 slice_thickness.js 同一紧凑合行与 #16/#17 附属子行坐标）
  const capsules = [];
  for (const host of lineages.values()) {
    const rootGeoms = runGeoms.filter((g) => g.band.lineage === host);
    const dutyH = dutyRowsOf(host) ? dutyRowsOf(host) * G.DUTY_ROW + 3 : 0;
    const staff = staffOf(host);
    const staffLayout = staffLayoutByLin?.get(host.id);
    const staffBaseY = titleHOf(host) + dutyH + 4;
    staff.forEach((item, idx) => {
      const relY = staffLayout?.itemOffsetY?.get(item) ?? (idx * G.STAFF_ROW + G.STAFF_ROW / 2);
      const off = staffBaseY + relY;
      const rawSubMap = staffLayout?.itemDutySubOffsets?.get(item);
      const dutySubOffs = rawSubMap
        ? new Map([...rawSubMap.entries()].map(([k, v]) => [k, staffBaseY + v]))
        : null;
      const dutySubRows = staffLayout?.itemDutySubRows?.get(item) || null;
      for (const span of item.spans) {
        for (const g of rootGeoms) {
          const sub = g.pieces.filter((p) => !p.stub && p.t1 > span.start + 1e-6 && p.t0 < span.end - 1e-6);
          if (!sub.length) continue;
          const firstIdx = g.pieces.indexOf(sub[0]);
          const lastIdx = g.pieces.indexOf(sub.at(-1));
          const prevJt = firstIdx > 0 ? g.joints[firstIdx - 1] : null;
          const nextJt = lastIdx < g.pieces.length - 1 ? g.joints[lastIdx] : null;
          const hasStartCap = firstIdx === 0 && g.run.hasStartCap;
          const hasLaterRun = g.band.runs.indexOf(g.run) < g.band.runs.length - 1;
          const bandFadeRight = lastIdx === g.pieces.length - 1 && g.run.continuesRight && !g.run.endOpen && !g.run.endReorg && !hasLaterRun;
          // 只有本机构对本官职的增置/省罢才是起止证据。员额变化、改隶和裁剪也会产生分段。
          const matches = (code, instant) => (tm.ruleEvents || []).filter(ev =>
            ev.code === code && Math.abs(ev.moment - instant) < 1e-6
            && ev.rows.some(r => r.sourceIds?.includes(item.org) && r.targetIds?.includes(item.official)));
          const starts = matches(18, span.start), stops = matches(19, span.end);
          const endAbolished = stops.length > 0 && span.end <= sub.at(-1).t1 + 1e-6;
          const startAttested = starts.length > 0 && span.start >= sub[0].t0 - 1e-6;
          const fadeRight = !endAbolished && bandFadeRight && span.end >= r1 - 1e-6;
          const leftBound = prevJt && (prevJt.topChange || prevJt.botChange) ? prevJt.wb : (sub[0].x0 + (hasStartCap ? 4.8 : 1.5));
          const rightBound = nextJt && (nextJt.topChange || nextJt.botChange) ? nextJt.wa : (sub.at(-1).x1 - (fadeRight ? 0 : 2.0));
          const subSpanW = Math.max(0, rightBound - leftBound);
          const capR = subSpanW < 84 ? 5.2 : 6.6;
          let cx0 = Math.max(leftBound + capR, x(span.start) + (x(span.start) <= sub[0].x0 + 2 ? capR : 4));
          let cx1 = fadeRight
            ? (rightBound - capR)
            : Math.min(rightBound - capR, x(span.end) - (x(span.end) >= sub.at(-1).x1 - 2 ? capR : 4));
          if (cx1 - cx0 < 8) {
            // 区间短于端帽时保留真实锚点，精确操作由局部微标表达，不延长任职区间。
            const mid = (Math.max(sub[0].x0, x(span.start)) + Math.min(sub.at(-1).x1, x(span.end))) / 2;
            cx0 = cx1 = mid;
          }
          const cY = (p) => p.y + (p.topExtra || 0) + (p.contentPadTop || 0);
          let bends = "";
          for (let k = 0; k < sub.length - 1; k += 1) {
            const a = sub[k], b = sub[k + 1];
            const jt = g.joints[g.pieces.indexOf(a)];
            if (jt && Math.abs(cY(a) - cY(b)) > 0.01) bends += ` H${jt.wa} ${sCurve(jt.wa, cY(a) + off, jt.wb, cY(b) + off)}`;
          }
          const flatSpans = [];
          for (const p of sub) {
            const py = cY(p);
            const prevFlat = flatSpans.at(-1);
            if (prevFlat && Math.abs(prevFlat.y - py) <= 0.01) {
              prevFlat.x1 = Math.max(prevFlat.x1, p.x1);
            } else {
              flatSpans.push({ x0: p.x0, x1: p.x1, y: py });
            }
          }
          const widest = flatSpans.reduce((a, b) => ((Math.min(cx1, b.x1) - Math.max(cx0, b.x0)) > (Math.min(cx1, a.x1) - Math.max(cx0, a.x0)) ? b : a));
          const leftIconClear = startAttested ? 7.4 : 5.6;
          const rightCapClear = fadeRight ? 22 : (endAbolished ? 7.0 : -1.5);
          const lx0 = Math.max(cx0 + leftIconClear, widest.x0 + 1.5);
          const lx1 = Math.min(cx1 - rightCapClear, widest.x1 - (fadeRight ? 2 : 0.5));
          const boundedFromEvents = (evs) => {
            for (const ev of evs || []) {
              for (const row of ev.rows || []) {
                if (row.timeType === "bounded" && Number.isFinite(row.yearStart)) {
                  const y0 = Number(row.yearStart);
                  const y1 = Number.isFinite(row.yearEnd) ? Number(row.yearEnd) : y0;
                  return { t0: y0, t1: y1, rawTime: String(row.time || ""), oneSided: y1 <= y0 };
                }
              }
            }
            return null;
          };
          const capT0 = Math.max(span.start, sub[0].t0);
          const capT1 = Math.min(span.end, sub.at(-1).t1);
          const capExistence = (item.existence || [])
            .map((ex) => ({ state: ex.state, start: Math.max(capT0, ex.start), end: Math.min(capT1, ex.end) }))
            .filter((ex) => ex.end > ex.start + 1e-4);
          const capDur = Math.max(1e-4, capT1 - capT0);
          const exDur = (st) => capExistence.filter((ex) => ex.state === st).reduce((sum, ex) => sum + (ex.end - ex.start), 0);
          const capStartAttested = startAttested && cx1 > cx0;
          const isPurePossible = capExistence.length > 0 && exDur("certain") < 1e-4 && exDur("possible") >= capDur * 0.65 && !capStartAttested && !endAbolished;
          const clerkMeta = classifyStaffClerk(item);
          capsules.push({
            bends, item, span, off, dutySubOffs, dutySubRows,
            isClerk: clerkMeta.isClerk,
            staffRoleInferred: clerkMeta.staffRoleInferred,
            isPurePossible,
            host, x0: cx0, x1: cx1, y: cY(sub[0]) + off, yEnd: cY(sub.at(-1)) + off, fadeRight,
            t0: capT0,
            t1: capT1,
            labelX: (lx0 + lx1) / 2, labelY: widest.y + off, labelAvail: Math.max(0, lx1 - lx0 - 1),
            flatSpanX0: widest.x0, flatSpanX1: widest.x1,
            startAttested: capStartAttested,
            endAbolished,
            startBounded: capStartAttested ? boundedFromEvents(starts) : null,
            endBounded: endAbolished ? boundedFromEvents(stops) : null,
            existence: capExistence,
            entryEvidenceIds: starts.flatMap((ev) => (ev.rows || []).map((r) => r.relationId).filter((v) => v != null && v !== "")),
            exitEvidenceIds: stops.flatMap((ev) => (ev.rows || []).map((r) => r.relationId).filter((v) => v != null && v !== "")),
            entryAtomicOpIds: starts.flatMap((ev) => (ev.rows || []).map((r) => r.id).filter((v) => v != null && v !== "")),
            exitAtomicOpIds: stops.flatMap((ev) => (ev.rows || []).map((r) => r.id).filter((v) => v != null && v !== "")),
            officeDutyOpIds: (tm.ruleEvents || [])
              .filter((ev) => (ev.code === 16 || ev.code === 17)
                && ev.moment >= capT0 - EPS_T && ev.moment <= capT1 + EPS_T
                && (ev.rows || []).some((r) => (r.sourceIds || []).includes(item.official)))
              .flatMap((ev) => (ev.rows || []).map((r) => r.id).filter((v) => v != null && v !== "")),
            ruleKeys: [...(capStartAttested ? starts : []), ...(endAbolished ? stops : [])].map(ev => ev.key),
          });
        }
      }
    });
  }

  return { buildBridgePaths, veins, geoVeinBridges, capsules };
}

export function buildStaffBridges({
  showStaff, capsules, runGeoms, buildBridgePaths, tw,
}) {
  // 方案 C · 编制同机构复置横虚线续连 + 复置窄段瘦身去省略号（严禁跨机构拉斜虚线）：
  // 同机构多次复置的同一官职以水平雅梅紫虚线直连（自动避让途中无关机构框及未设该职的中间段），放不下全名的后续窄复置段仅保留员额；
  // 跨机构同官职仅通过悬停高亮所有对应胶囊联动展示，不画跨机构连线。
  const geoStaffBridges = [];
  if (showStaff && capsules.length) {
    const sameOrgGroups = new Map();
    for (const c of capsules) {
      const sk = String(c.item.official);
      const gk = `${c.host.id}|${c.item.org}|${sk}`;
      if (!sameOrgGroups.has(gk)) sameOrgGroups.set(gk, []);
      sameOrgGroups.get(gk).push(c);
    }
    for (const grp of sameOrgGroups.values()) {
      if (grp.length < 2) continue;
      grp.sort((a, b) => (a.x0 - b.x0) || ((a.t0 ?? a.span.start) - (b.t0 ?? b.span.start)));
      const linkedPrev = new Set();
      for (let idx = 1; idx < grp.length; idx += 1) {
        const c = grp[idx];
        const prev = grp[idx - 1];
        const prevEndT = prev.t1 ?? prev.span.end;
        const curStartT = c.t0 ?? c.span.start;
        const isDirectJoin = Boolean(prev.openEnd && c.openStart && Math.abs(prevEndT - curStartT) < 1e-3);
        if (isDirectJoin) {
          linkedPrev.add(idx);
          continue;
        }
        // 仅连接相邻复置段：若中间本机构曾独立存续且并未设置该官职（如 986–992 三部勾院未设勾覆官），
        // 绝不拉虚线跨越该中间段，避免虚线撞上中间段内其他官职胶囊造成「二合一」误读。
        const hasIntermediateHostRun = runGeoms.some((rg) => (
          rg.band.lineage.id === c.host.id
          && rg.pieces.some((p) => !p.stub && p.t0 >= prevEndT - 1e-4 && p.t1 <= curStartT + 1e-4 && p.t1 - p.t0 > 1e-4)
        ));
        if (!hasIntermediateHostRun && c.x0 > prev.x1 + 6) {
          const paths = buildBridgePaths(c.host.id, prev.x1, prev.yEnd ?? prev.y, c.x0, c.y);
          if (paths.length) {
            linkedPrev.add(idx);
            geoStaffBridges.push({
              kind: "same_org",
              lineageId: c.host.id,
              org: c.item.org,
              official: c.item.official,
              title: c.item.title,
              isClerk: Boolean(c.isClerk),
              staffRoleInferred: Boolean(c.staffRoleInferred),
              t0: prevEndT,
              t1: curStartT,
              paths,
            });
          }
        }
      }
      // 按“虚线续连或同职调额直连”拆成视觉连通链：每条连通链至少保证一个最宽段完整/优先展示官名，其余窄段紧致展示员额。
      const components = [];
      for (let idx = 0; idx < grp.length; idx += 1) {
        if (idx === 0 || !linkedPrev.has(idx)) components.push([idx]);
        else components.at(-1).push(idx);
      }
      for (const comp of components) {
        if (comp.length < 2) {
          grp[comp[0]].labelCompact = false;
          continue;
        }
        const fitFull = new Set();
        let bestIdx = comp[0];
        let bestAvail = -1;
        for (const i of comp) {
          const c = grp[i];
          const quotaSuffix = c.span.quota ? ` ${c.span.quota}员` : "";
          const fullW = tw(`${c.item.title}${quotaSuffix}`, 9);
          const capAvail = Math.max(0, c.labelAvail ?? (c.x1 - c.x0 - 12));
          if (capAvail >= fullW) fitFull.add(i);
          if (capAvail > bestAvail + 0.5) {
            bestAvail = capAvail;
            bestIdx = i;
          }
        }
        for (const i of comp) {
          grp[i].labelCompact = !(fitFull.has(i) || (!fitFull.size && i === bestIdx));
        }
      }
    }
  }
  return geoStaffBridges;
}
