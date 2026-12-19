/**
 * 单机构沿革详图 · 第 ⑤ 层子模块：跨轨流带几何组装（shape_ribbons.js）。
 * 由 `shape_builder.js` 机械拆出，保持像素级输出 100% 一致。
 */
import { gatherUnitKeyOf, ribbonEdges } from "./flow_geometry.js";
import { sCurveYAt } from "./port_flow.js";

export function buildShapeRibbons({
  tm, topo, pf, runGeoms, lineages, showDuty, x, plotLeft, plotRight, tw, G,
  portFlowsByBreak, specialFlows, gapHalfAt, seamLeftAt, seamRightAt, seamAnchorAt,
  dutyPlanByLin, dutyLinkBindings, posAt, segAt, titleHOf,
}) {
  // ── 3. 组装跨轨流带 ribbons（由第 ④ 层 PortFlow 直接产出 + 特殊流 reorg_bundle / merge_partial / #20 脉线流）
  const geomAt = (linId, t, side) => {
    for (const g of runGeoms) {
      if (g.band.lineage.id !== linId) continue;
      const p = g.pieces.find((pc) => !pc.stub && (
        side === "before"
          ? pc.t0 < t - 1e-6 && pc.t1 >= t - 1e-4
          : pc.t0 <= t + 1e-4 && pc.t1 > t + 1e-6
      ));
      if (p) return { g, p };
    }
    return null;
  };

  // 对机构内部职事脉线行按跨带去向/来源做保序分行
  const centerYAt = (linId, t, preferredSide) => {
    const hit = geomAt(linId, t, preferredSide) || geomAt(linId, t, preferredSide === "before" ? "after" : "before");
    return hit ? hit.p.y + hit.p.h / 2 : null;
  };
  for (const [linId, plan] of dutyPlanByLin) {
    const annotated = plan.rows.map((row, origIdx) => {
      const isTransfer = row.outTrs.length > 0 || row.inTrs.length > 0;
      let bucket = 2, key = origIdx;
      if (row.outTrs.length) {
        const tr = row.outTrs[0];
        const srcY = centerYAt(linId, tr.moment, "before");
        const tgtY = centerYAt(tr.target, tr.moment, "after");
        if (srcY != null && tgtY != null) {
          bucket = tgtY < srcY - 1 ? 0 : 4;
          key = tgtY;
        }
      } else if (row.inTrs.length) {
        const tr = row.inTrs[0];
        const srcY = centerYAt(tr.source, tr.moment, "before");
        const tgtY = centerYAt(linId, tr.moment, "after");
        if (srcY != null && tgtY != null) {
          bucket = srcY < tgtY - 1 ? 1 : 3;
          key = srcY;
        }
      }
      const tr = row.outTrs[0] || row.inTrs[0];
      const order = tr ? JSON.stringify([tr.moment, tr.source, tr.target, tr.dutyId ?? tr.dutyName, tr.eventId]) : "";
      return { row, isTransfer, bucket, key, order, origIdx };
    });
    const cmpTransfer = (a, b) => a.bucket - b.bucket || a.key - b.key
      || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) || a.origIdx - b.origIdx;
    const topTransfers = annotated.filter((it) => it.isTransfer && it.bucket < 2).sort(cmpTransfer);
    const midTransfers = annotated.filter((it) => it.isTransfer && it.bucket === 2).sort(cmpTransfer);
    const botTransfers = annotated.filter((it) => it.isTransfer && it.bucket > 2).sort(cmpTransfer);
    const internals = annotated.filter((it) => !it.isTransfer);
    const internalLanes = plan.internalLaneCount ?? internals.length;

    let cursor = 0;
    for (const it of topTransfers) { it.row.rowIdx = cursor; cursor += 1; }
    for (const it of midTransfers) { it.row.rowIdx = cursor; cursor += 1; }
    const internalBase = cursor;
    for (let i = 0; i < internals.length; i += 1) {
      const it = internals[i];
      it.row.rowIdx = internalBase + (it.row.packedInternalLane ?? i);
    }
    cursor = internalBase + internalLanes;
    for (const it of botTransfers) { it.row.rowIdx = cursor; cursor += 1; }

    plan.rows = [...topTransfers, ...midTransfers, ...internals, ...botTransfers].map((it) => it.row);
  }

  const dutyRowY = (lin, piece, rowIdx) => (piece.y + (piece.topExtra || 0) + (piece.contentPadTop || 0)) + titleHOf(lin) + 4 + rowIdx * G.DUTY_ROW + (G.DUTY_ROW - 3);
  const dutyJointX = (g, piece, t, side) => {
    const jt = g.joints?.find((j) => Math.abs(j.b.t0 - t) < 1e-3);
    if (jt && jt.half > 0) return side === "out" ? jt.wa : jt.wb;
    const hw = Math.min(gapHalfAt(t), (piece.x1 - piece.x0) * 0.42);
    return side === "out"
      ? Math.max(piece.x0 + 4, x(t) - hw)
      : Math.min(piece.x1 - 4, x(t) + hw);
  };
  const pickOpenPaperArrowU = (xs, sy, xe, ty, t) => {
    const mx = (xs + xe) / 2;
    const evalCurve = (u) => {
      const v = 1 - u;
      const bx = v * v * v * xs + 3 * v * v * u * mx + 3 * v * u * u * mx + u * u * u * xe;
      const by = v * v * v * sy + 3 * v * v * u * sy + 3 * v * u * u * ty + u * u * u * ty;
      return [bx, by];
    };
    const bandSpansAtX = (xq) => {
      const spans = [];
      for (const rg of runGeoms) {
        const jt = rg.joints?.find((j) => Math.abs(j.b.t0 - t) < 1e-3 && xq >= j.wa - 0.5 && xq <= j.wb + 0.5);
        if (jt && jt.half > 0) {
          const yt = sCurveYAt(jt.wa, jt.leftContTop, jt.wb, jt.rightContTop, xq);
          const yb = sCurveYAt(jt.wa, jt.leftContBot, jt.wb, jt.rightContBot, xq);
          spans.push([yt, yb]);
          continue;
        }
        const pc = rg.pieces.find((p) => !p.stub && xq >= p.x0 - 0.5 && xq <= p.x1 + 0.5);
        if (pc) spans.push([pc.y, pc.y + pc.h]);
      }
      return spans;
    };
    const candidates = [0.5, 0.58, 0.42, 0.66, 0.34, 0.74, 0.26, 0.80, 0.20, 0.85];
    let bestBorderClearU = 0.5, bestBorderDist = -1;
    for (const u of candidates) {
      const [bx, by] = evalCurve(u);
      const spans = bandSpansAtX(bx);
      const insideAny = spans.some(([y0, y1]) => by >= y0 - 3.5 && by <= y1 + 3.5);
      if (!insideAny) return u;
      let minBorderDist = Infinity;
      for (const [y0, y1] of spans) {
        minBorderDist = Math.min(minBorderDist, Math.abs(by - y0), Math.abs(by - y1));
      }
      if (minBorderDist > bestBorderDist) {
        bestBorderDist = minBorderDist;
        bestBorderClearU = u;
      }
    }
    return bestBorderClearU;
  };

  const ribbons = [];
  for (const flows of portFlowsByBreak.values()) {
    for (const f of flows) ribbons.push(f);
  }
  for (const sf of specialFlows) {
    const { kind, tk, xm, hw, wa: xs, wb: xe } = sf;
    if (kind === "reorg_bundle") {
      const srcMap = new Map(), tgtMap = new Map();
      for (const o of sf.group) {
        if (!srcMap.has(o.source)) { const g0 = geomAt(o.source, tk, "before"); if (g0) srcMap.set(o.source, { tr: o, geom: g0 }); }
        if (!tgtMap.has(o.target)) { const g1 = geomAt(o.target, tk, "after"); if (g1) tgtMap.set(o.target, { tr: o, geom: g1 }); }
      }
      const srcs = [...srcMap.values()].sort((a, b) => a.geom.p.y - b.geom.p.y);
      const tgts = [...tgtMap.values()].sort((a, b) => a.geom.p.y - b.geom.p.y);
      if (srcs.length >= 2 && tgts.length >= 2) {
        const rx0 = xs, rx1 = xe;
        const cx = xm;
        const waistW = Math.min(14, Math.max(10, (rx1 - rx0) * 0.24));
        const wx0 = cx - waistW / 2, wx1 = cx + waistW / 2;
        const avgSrcY = srcs.reduce((s, o) => s + o.geom.p.y + o.geom.p.h / 2, 0) / srcs.length;
        const avgTgtY = tgts.reduce((s, o) => s + o.geom.p.y + o.geom.p.h / 2, 0) / tgts.length;
        const midY = (avgSrcY + avgTgtY) / 2;
        const waistH = Math.min(46, Math.max(28, Math.max(srcs.length, tgts.length) * 11.5));
        const wy0 = midY - waistH / 2;
        const incoming = srcs.map((s, idx) => ({
          xs: rx0, xe: wx0,
          sTop: s.geom.p.y, sBot: s.geom.p.y + s.geom.p.h,
          tTop: wy0 + (idx / srcs.length) * waistH, tBot: wy0 + ((idx + 1) / srcs.length) * waistH,
        }));
        const outgoing = tgts.map((t, idx) => ({
          xs: wx1, xe: rx1,
          sTop: wy0 + (idx / tgts.length) * waistH, sBot: wy0 + ((idx + 1) / tgts.length) * waistH,
          tTop: t.geom.p.y, tBot: t.geom.p.y + t.geom.p.h,
        }));
        const allY = [...srcs.flatMap((s) => [s.geom.p.y, s.geom.p.y + s.geom.p.h]), ...tgts.flatMap((t) => [t.geom.p.y, t.geom.p.y + t.geom.p.h])];
        ribbons.push({
          tr: {
            ...sf.group[0],
            sourceNames: srcs.map((s) => tm.titleOf(s.tr.sourceEntity)),
            targetNames: tgts.map((t) => tm.titleOf(t.tr.targetEntity)),
          },
          kind: "reorg_bundle",
          members: sf.group,
          xs: rx0, xe: rx1,
          sTop: Math.min(...allY), sBot: Math.max(...allY),
          incoming, outgoing,
          waist: { x: wx0, y: wy0 - 2.5, w: waistW, h: waistH + 5, cx, cy: midY },
        });
      }
      continue;
    }

    const tr = sf.tr;
    if (kind === "merge_partial") {
      const src = geomAt(tr.source, tk, "before") || geomAt(tr.source, tk, "after");
      const dstAfter = geomAt(tr.target, tk, "after") || geomAt(tr.target, tk, "before");
      if (!src || !dstAfter) continue;
      const sTop = src.p.y + src.p.h * 0.2;
      const sBot = src.p.y + src.p.h * 0.8;
      const fromBelow = (src.p.y + src.p.h / 2) >= (dstAfter.p.y + dstAfter.p.h / 2);
      const yEdge = fromBelow ? (dstAfter.p.y + dstAfter.p.h) : dstAfter.p.y;
      ribbons.push({
        tr, kind: "merge_partial", xs, xe: Math.max(xs + 14, xe),
        sTop, sBot, yEdge, fromBelow, fillLineage: tr.source,
      });
    } else if (kind === "duty" || kind === "duty_shared") {
      if (!showDuty) continue;
      const bind = dutyLinkBindings.get(tr);
      const src = geomAt(tr.source, tk, "before") || geomAt(tr.source, tk, "after");
      const tgt = geomAt(tr.target, tk, "after") || geomAt(tr.target, tk, "before");
      if (!src || !tgt) continue;
      const uLin = lineages.get(tr.source), vLin = lineages.get(tr.target);
      if (bind && uLin && vLin && Number.isFinite(bind.srcRow?.rowIdx) && Number.isFinite(bind.tgtRow?.rowIdx)) {
        const ax0 = dutyJointX(src.g, src.p, tk, "out");
        const ax1 = Math.max(ax0 + 4, dutyJointX(tgt.g, tgt.p, tk, "in"));
        const sy = dutyRowY(uLin, src.p, bind.srcRow.rowIdx);
        const ty = dutyRowY(vLin, tgt.p, bind.tgtRow.rowIdx);
        const arrowU = pickOpenPaperArrowU(ax0, sy, ax1, ty, tk);
        ribbons.push({ tr, kind: tr.shape, xs: ax0, xe: ax1, sy, ty, arrowU, isVeinFlow: true });
      } else {
        const toBelow = (tgt.p.y + tgt.p.h / 2) >= (src.p.y + src.p.h / 2);
        const sy = toBelow ? (src.p.y + src.p.h - 1) : (src.p.y + 1);
        const ty = toBelow ? (tgt.p.y + 1) : (tgt.p.y + tgt.p.h - 1);
        const ax0 = Math.max(plotLeft + 4, Math.min(plotRight - 18, xm - Math.min(8, hw)));
        const ax1 = Math.max(ax0 + 6, Math.min(plotRight - 4, xm + Math.min(8, hw)));
        ribbons.push({ tr, kind: tr.shape, xs: ax0, xe: ax1, sy, ty });
      }
    }
  }

  return { geomAt, dutyJointX, ribbons };
}
