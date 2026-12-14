/**
 * 单机构沿革详图 · 第 ⑤ 层：由稳态切片与端口流解直接派生 SVG 几何轮廓（shape_builder.js）。
 *
 * 核心原则：
 * - 色带延续轮廓与跨轨 PortFlow 严格共享同一交界缝 [wa, wb] 与同一端口分界坐标；
 * - 仅真实暴露在纸底的外边界绘制描边，同机构相邻竖向端口交接处零内部分割线、零竖封墙；
 * - 提供完整五层组装入口 layoutTrackModelV2，返回结构与旧版 layoutTrackModel 100% 兼容并附带 portAudit。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { placeRuleMarks } from "./rule_marks.js";
import { computeTopologicalOrder, realSegsOf } from "./lane_order.js";
import { computeSliceThickness } from "./slice_thickness.js";
import { solvePortFlows, sCurve, sCurveYAt } from "./port_flow.js";
import { GEO } from "./layout.js";

export function buildTrackShapes(tm, topo, st, pf, { x, plotLeft, plotRight, textWidth, xray = false, showFooterNotes = true, GEO: G = GEO }) {
  const tw = textWidth || ((s, size) => String(s).length * size);
  const [r0, r1] = tm.range;
  const lineages = tm.lineages;
  const {
    root, frames, D, showDuty, showStaff, xrayBarY, topY, supCards,
    dutyPlanByLin, dutyLinkBindings, dutyRowsOf, staffOf, titleHOf, contentH,
    activeMerges, bodyExtraAt, posAt, segAt, breaks, mainBottom, rootInsideY,
    contextPlan, contextOffsets, contextPlanByHost, contextOffsetsByHost,
  } = st;
  const {
    gapHalfAt, continuationPorts, portFlowsByBreak, specialFlows, portAuditSeams,
    openStartKeys, openEndKeys, reorgStartKeys, reorgEndKeys,
  } = pf;

  const nestedEver = new Set();
  for (const [, kids] of topo.childrenOf) for (const kid of kids) nestedEver.add(kid);

  // ── 1. 组装各谱系连续实存段 runs 与开闭端帽标记
  const bands = [];
  const restoreBridges = [];
  for (const lin of lineages.values()) {
    const jointRelations = (tm.sharedFrames || []).filter(({parents,child}) => child === lin.id || parents.includes(lin.id));
    const pieces = [];
    for (const seg of lin.segments) {
      if (seg.stub) continue;
      const cuts = breaks.filter((t) => t > seg.start + 1e-9 && t < seg.end - 1e-9);
      const bounds = [seg.start, ...cuts, seg.end];
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const t0 = bounds[i], t1 = bounds[i + 1];
        const mid = (t0 + t1) / 2;
        const { y, h, topExtra = 0, unframed = false } = posAt(lin, mid);
        const sharedFrame = jointRelations.find(({event, parents, child}) => {
          if (mid < event.moment) return false;
          const s = segAt(lineages.get(child), mid);
          return s?.containers?.length === 2 && parents.every(id => s.containers.includes(id));
        });
        const last = pieces.at(-1);
        if (
          last
          && last.seg === seg
          && last.sharedFrame === sharedFrame
          && Math.abs(last.y - y) < 0.01
          && Math.abs(last.h - h) < 0.01
          && Math.abs((last.topExtra || 0) - topExtra) < 0.01
          && Math.abs(last.t1 - t0) < 1e-9
          && !continuationPorts.has(`${lin.id}@${t0.toFixed(3)}`)
        ) {
          last.t1 = t1;
        } else {
          pieces.push({ seg, t0, t1, y, h, topExtra, sharedFrame, unframed });
        }
      }
    }

    const runs = [];
    for (const piece of pieces) {
      const run = runs.at(-1);
      if (run && Math.abs(run.at(-1).t1 - piece.t0) < EPS_T) run.push(piece);
      else runs.push([piece]);
    }

    for (const stub of lin.segments.filter((seg) => seg.stub)) {
      const run = runs.find((r) => Math.abs(r[0].t0 - stub.start) < 0.05);
      if (!run) continue;
      const stubY = run[0].y;
      const stubH = lin.role === "frame" ? G.HEAD_H : Math.min(run[0].h, contentH.get(lin.id) || run[0].h);
      run.unshift({
        seg: stub, t0: stub.start, t1: stub.start, stub: true,
        stubWidth: Math.min(168, Math.max(78, tw(stub.label, 10.5) + 26)),
        y: stubY, h: stubH,
      });
    }

    for (const run of runs) {
      const firstReal = run.find((p) => !p.stub) || run[0];
      const firstSeg = firstReal.seg, lastSeg = run.at(-1).seg;
      const sk = `${lin.id}@${firstReal.t0.toFixed(3)}`;
      const ek = `${lin.id}@${run.at(-1).t1.toFixed(3)}`;
      run.hasStub = Boolean(run[0].stub);
      run.startSplitInd = false;
      run.startOpen = openStartKeys.has(sk);
      run.startReorg = reorgStartKeys.has(sk);
      run.endOpen = openEndKeys.has(ek);
      run.endReorg = reorgEndKeys.has(ek);
      run.clippedLeft = firstSeg.rawStart != null && firstSeg.rawStart < r0 - 1e-6;
      run.continuesRight = lastSeg.end >= r1 - 0.5;
      run.abolished = /abolish|remove|deactivate|incorporate|merge/.test(String(lastSeg.exitKind || ""));
    }
    bands.push({ lineage: lin, role: lin.role, nested: nestedEver.has(lin.id), runs, contentH: contentH.get(lin.id) || 0 });
  }

  // ── 2. 由延续端口精确派生色带外轮廓描边与闭合填充路径
  const runGeoms = [];
  const renameSeams = [];
  for (const band of bands) {
    const lin = band.lineage;
    for (const run of band.runs) {
      const xs = run.map((p) => (p.stub ? [Math.max(plotLeft, x(p.t0) - p.stubWidth), x(p.t0)] : [x(p.t0), x(p.t1)]));
      let x0 = xs[0][0];
      let x1 = xs.at(-1)[1];
      const firstReal = run.find((p) => !p.stub) || run[0];
      const lastPiece = run.at(-1);

      if (!run.hasStub) {
        if (run.startOpen || run.startReorg) {
          x0 = Math.min(x1 - 6, x(firstReal.t0) + gapHalfAt(firstReal.t0));
        } else if (firstReal.seg.container != null && firstReal.t0 > r0 + 1e-6) {
          const host = lineages.get(firstReal.seg.container);
          const hostBefore = host ? segAt(host, firstReal.t0 - 1e-4) : null;
          const hostAfter = host ? segAt(host, firstReal.t0 + 1e-4) : null;
          if (hostBefore && hostAfter) {
            x0 = Math.min(x1 - 6, x(firstReal.t0) + gapHalfAt(firstReal.t0));
          } else if (host && host.role !== "frame" && hostAfter && Math.abs(hostAfter.start - firstReal.t0) < EPS_T) {
            x0 = Math.min(x1 - 6, x0 + G.COSTART_INDENT);
          }
        }
      }
      if (run.endOpen || run.endReorg) {
        x1 = Math.max(x0 + 6, x(lastPiece.t1) - gapHalfAt(lastPiece.t1));
      } else if (lastPiece.seg.container != null && lastPiece.t1 < r1 - 0.5) {
        const host = lineages.get(lastPiece.seg.container);
        if (host && segAt(host, lastPiece.t1 + 1e-4)) {
          x1 = Math.max(x0 + 6, x(lastPiece.t1) - gapHalfAt(lastPiece.t1));
        }
      }

      xs[0][0] = x0;
      xs[xs.length - 1][1] = x1;
      const pieces = run.map((p, i) => {
        const host = p.seg.container != null ? lineages.get(p.seg.container) : null;
        const isNested = p.sharedFrame?.child === lin.id || Boolean(host && host.role !== "frame" && lin.role !== "root" && lin.role !== "frame");
        return { ...p, x0: xs[i][0], x1: xs[i][1], isNested };
      });

      const joints = [];
      for (let i = 0; i < pieces.length - 1; i += 1) {
        const a = pieces[i], b = pieces[i + 1];
        const xm = x(b.t0);
        const bk = b.t0.toFixed(3);
        const cp = a.stub ? null : continuationPorts.get(`${lin.id}@${bk}`);
        const baseHw = gapHalfAt(b.t0);
        const hw = a.stub
          ? Math.max(3, Math.min(10, (b.x1 - b.x0) * 0.35))
          : cp
            ? baseHw
            : Math.max(0, Math.min(baseHw, (a.x1 - a.x0) * 0.45, (b.x1 - b.x0) * 0.45));
        const wa = a.stub ? a.x1 : xm - hw;
        const wb = a.stub ? a.x1 + hw : xm + hw;

        const yaTop = a.y, ybTop = b.y;
        const yaBot = a.y + a.h, ybBot = b.y + b.h;
        const leftContTop = cp?.leftTop ?? yaTop;
        const leftContBot = cp?.leftBot ?? yaBot;
        const rightContTop = cp?.rightTop ?? ybTop;
        const rightContBot = cp?.rightBot ?? ybBot;

        const topChange = Math.abs(yaTop - ybTop) > 0.01 || Math.abs(leftContTop - yaTop) > 0.01 || Math.abs(rightContTop - ybTop) > 0.01;
        const botChange = Math.abs(yaBot - ybBot) > 0.01 || Math.abs(yaBot - leftContBot) > 0.01 || Math.abs(ybBot - rightContBot) > 0.01;
        const rename = a.seg.entityId !== b.seg.entityId;

        joints.push({
          xm, half: hw, wa, wb, topChange, botChange, rename, a, b,
          yaTop, ybTop, yaBot, ybBot,
          leftContTop, leftContBot, rightContTop, rightContBot,
        });

        if (rename) {
          const onHeader = lin.role === "frame";
          const ownH = onHeader ? G.HEAD_H : Math.min(b.h, band.contentH || b.h);
          const flatW = topChange ? Math.max(0, b.x1 - wb) : (b.x1 - b.x0);
          const compact = ownH < 18 || (topChange && flatW < 28);
          const halfBadge = compact ? 7 : 12.5;
          const containerStartsHere = b.seg.container != null && a.seg.container !== b.seg.container
            && (() => {
              const host = lineages.get(b.seg.container);
              return Boolean(host && !segAt(host, b.t0 - 1e-4) && segAt(host, b.t0 + 1e-4));
            })();
          const seamX = !topChange
            ? (containerStartsHere ? Math.min(b.x1 - halfBadge - 1, xm + halfBadge + 5) : xm)
            : Math.max(wb + 2, Math.min(b.x1 - halfBadge - 1, wb + halfBadge + 2));
          renameSeams.push({
            lineageId: lin.id,
            role: lin.role,
            entityIdAfter: b.seg.entityId,
            t: b.t0,
            x: seamX,
            halfBadge,
            compact,
            y0: b.y,
            y1: b.y + ownH,
            inferred: Boolean(a.stub),
            fromTitle: a.seg.label,
            toTitle: b.seg.label,
            label: tm.labelOf(b.t0),
          });
        }
      }

      const buildPortAwareEdge = (which) => {
        const isTop = which === "top";
        const yOuterOf = (p) => (isTop ? p.y : p.y + p.h);

        // 1) 用于闭合 fill 的顺向路径（在端口交接面沿竖截面步进，与 PortFlow 严丝合缝贴合）
        let fullD = `M${pieces[0].x0},${yOuterOf(pieces[0])}`;
        for (const j of joints) {
          if (!(isTop ? j.topChange : j.botChange) || j.half <= 0) continue;
          const yaOut = isTop ? j.yaTop : j.yaBot;
          const ybOut = isTop ? j.ybTop : j.ybBot;
          const lCont = isTop ? j.leftContTop : j.leftContBot;
          const rCont = isTop ? j.rightContTop : j.rightContBot;
          fullD += ` H${j.wa}`;
          if (Math.abs(lCont - yaOut) > 0.01) fullD += ` L${j.wa},${lCont}`;
          if (Math.abs(rCont - lCont) > 0.01) fullD += ` ${sCurve(j.wa, lCont, j.wb, rCont)}`;
          else fullD += ` H${j.wb}`;
          if (Math.abs(ybOut - rCont) > 0.01) fullD += ` L${j.wb},${ybOut}`;
        }
        fullD += ` H${pieces.at(-1).x1}`;

        // 2) 外轮廓描边分段（竖向端口移交处断笔跳过，绝不在机构体内画内部分割竖墙）
        const startIdx = (run.hasStub && pieces.length >= 2) ? 1 : 0;
        const stubD = startIdx === 1 ? `M${pieces[0].x0},${yOuterOf(pieces[0])} H${joints[0].wa}` : null;
        const strokeParts = [];
        let cur = startIdx === 1
          ? ((isTop ? joints[0].topChange : joints[0].botChange) && joints[0].half > 0
            ? `M${joints[0].wa},${yOuterOf(pieces[0])} ${sCurve(joints[0].wa, yOuterOf(pieces[0]), joints[0].wb, yOuterOf(pieces[1]))}`
            : `M${joints[0].wa},${yOuterOf(pieces[1])}`)
          : `M${pieces[0].x0},${yOuterOf(pieces[0])}`;

        for (let k = startIdx; k < joints.length; k += 1) {
          const j = joints[k];
          if (!(isTop ? j.topChange : j.botChange) || j.half <= 0) continue;
          const yaOut = isTop ? j.yaTop : j.yaBot;
          const ybOut = isTop ? j.ybTop : j.ybBot;
          const lCont = isTop ? j.leftContTop : j.leftContBot;
          const rCont = isTop ? j.rightContTop : j.rightContBot;

          cur += ` H${j.wa}`;
          if (Math.abs(lCont - yaOut) > 0.05) {
            strokeParts.push(cur);
            cur = `M${j.wa},${lCont}`;
          }
          if (Math.abs(rCont - lCont) > 0.01) {
            cur += ` ${sCurve(j.wa, lCont, j.wb, rCont)}`;
          } else {
            cur += ` H${j.wb}`;
          }
          if (Math.abs(ybOut - rCont) > 0.05) {
            strokeParts.push(cur);
            cur = `M${j.wb},${ybOut}`;
          }
        }
        cur += ` H${pieces.at(-1).x1}`;
        strokeParts.push(cur);
        return { d: fullD, strokeParts, dashedD: stubD };
      };

      const top = buildPortAwareEdge("top");
      const bottom = buildPortAwareEdge("bottom");

      // 闭合填充路径（顶顺向 + 右端竖边 + 底逆向）
      let rev = "";
      for (let k = joints.length - 1; k >= 0; k -= 1) {
        const j = joints[k];
        if (!j.botChange || j.half <= 0) continue;
        rev += ` H${j.wb}`;
        if (Math.abs(j.rightContBot - j.ybBot) > 0.01) rev += ` L${j.wb},${j.rightContBot}`;
        if (Math.abs(j.leftContBot - j.rightContBot) > 0.01) {
          rev += ` ${sCurve(j.wb, j.rightContBot, j.wa, j.leftContBot)}`;
        } else {
          rev += ` H${j.wa}`;
        }
        if (Math.abs(j.yaBot - j.leftContBot) > 0.01) rev += ` L${j.wa},${j.yaBot}`;
      }
      rev += ` H${pieces[0].x0}`;
      const fillD = `${top.d} L${pieces.at(-1).x1},${pieces.at(-1).y + pieces.at(-1).h}${rev} Z`;

      // 文字只能落在稳态段。分合后同名的续存段、改隶后的子带都要能独立读出身份。
      const labels = [];
      const bare = lin.role !== "frame" && !dutyRowsOf(lin) && !staffOf(lin).length && !topo.childrenOf.get(lin.id)?.size && !(lin === root && contextPlan) && !contextPlanByHost?.has(lin.id);
      let first = 0;
      const candidates = [];
      for (let i = 0; i < pieces.length; i++) {
        const after = joints[i];
        if (after && !after.rename && !after.a.stub && after.a.sharedFrame === after.b.sharedFrame
          && after.a.seg.container === after.b.seg.container
          && !after.topChange && (!after.botChange || (
            !continuationPorts.has(`${lin.id}@${after.b.t0.toFixed(3)}`)
            && ![...(topo.childrenOf.get(lin.id) || [])].some(id => {
              const child = lineages.get(id);
              const from = segAt(child, after.b.t0 - 1e-4), to = segAt(child, after.b.t0 + 1e-4);
              return from && to && (from.container === lin.id) !== (to.container === lin.id);
            })
          ))) continue;
        const p = pieces[first], before = joints[first - 1];
        const badge = t => renameSeams.find(s => s.lineageId === lin.id && Math.abs(s.t - t) < 1e-4);
        const lead = before?.rename && badge(p.t0);
        const tail = after?.rename && badge(pieces[i].t1);
        const x0 = Math.max(p.x0, before?.wb ?? -Infinity, lead ? lead.x + lead.halfBadge + 3 : -Infinity);
        const x1 = Math.min(pieces[i].x1, after?.wa ?? Infinity, tail ? tail.x - tail.halfBadge - 3 : Infinity);
        const rawSpan = x1 - x0;
        const avail = rawSpan - (rawSpan < 72 ? Math.max(3, rawSpan * 0.07) : 10);
        if (avail > 0 && !p.unframed) candidates.push({
          text: p.seg.label, entityId: p.seg.entityId, cx: (x0 + x1) / 2,
          y: bare ? p.y : p.y + (p.topExtra || 0),
          headerH: bare ? p.h : titleHOf(lin), avail, seg: p.seg, x0, x1, rawSpan,
          sharedRole: p.sharedFrame ? (p.sharedFrame.child === lin.id ? "共辖机构" : "上级") : null,
        });
        first = i + 1;
      }
      // 窄片避免反复出现截断名；若全都窄，至少在最宽一片保留可读缩写。
      const widestByEntity = new Map();
      for (const c of candidates) {
        const prev = widestByEntity.get(c.entityId);
        if (!prev || c.avail > prev.avail) widestByEntity.set(c.entityId, c);
      }
      for (const c of candidates) {
        if (widestByEntity.get(c.entityId) === c || c.avail >= Math.max(40, tw(c.text, 13) + 8)) labels.push(c);
      }

      runGeoms.push({ band, run, pieces, joints, top, bottom, fillD, labels, x0: pieces[0].x0, x1: pieces.at(-1).x1 });
    }
  }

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
      return { row, bucket, key, order, origIdx };
    });
    // 同一对机构的多条脉线须按同一职事顺序切分两端，不能继承两端各自的输入顺序。
    annotated.sort((a, b) => a.bucket - b.bucket || a.key - b.key
      || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) || a.origIdx - b.origIdx);
    plan.rows = annotated.map((item, idx) => {
      item.row.rowIdx = idx;
      return item.row;
    });
  }

  const dutyRowY = (lin, piece, rowIdx) => (piece.y + (piece.topExtra || 0)) + titleHOf(lin) + 4 + rowIdx * G.DUTY_ROW + G.DUTY_ROW / 2;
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

  // ── 4. 外框标题自动避让跨轨流带
  const ribbonBBox = (rb) => {
    const ys = [rb.sTop, rb.sBot, rb.tTop, rb.tBot, rb.yEdge, rb.sy, rb.ty].filter(Number.isFinite);
    if (!ys.length) return null;
    return { x0: Math.min(rb.xs, rb.xe) - 5, x1: Math.max(rb.xs, rb.xe) + 5, y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  // Hermite 上下缘在每一小段内单调，端点包围盒能保住净空而不占用整条斜带两侧的空白。
  const ribbonBoxes = ribbons.flatMap(rb => {
    if (rb.kind !== "port_flow" || rb.xe <= rb.xs) return [ribbonBBox(rb)];
    const parts = Math.ceil((rb.xe - rb.xs) / 5);
    const edge = (a, b, x) => sCurveYAt(rb.xs, a, rb.xe, b, x);
    return Array.from({ length: parts }, (_, i) => {
      const xs = rb.xs + (rb.xe - rb.xs) * i / parts;
      const xe = rb.xs + (rb.xe - rb.xs) * (i+1) / parts;
      return ribbonBBox({ xs, xe, sTop:edge(rb.sTop,rb.tTop,xs), sBot:edge(rb.sBot,rb.tBot,xs),
        tTop:edge(rb.sTop,rb.tTop,xe), tBot:edge(rb.sBot,rb.tBot,xe) });
    });
  }).filter(Boolean);
  for (const rg of runGeoms) {
    const lin = rg.band.lineage;
    if (lin.role !== "frame") continue;
    for (const lab of rg.labels) {
      const ly0 = lab.y + 2, ly1 = lab.y + (lab.headerH ?? G.HEAD_H) - 2;
      const size = lab.seg?.stub ? 11 : 11.5;
      const textW = tw(lab.text, size);
      const textHalf = textW / 2 + 4;
      const blocked = ribbonBoxes
        .filter((b) => b.y0 < ly1 && b.y1 > ly0 && b.x1 > lab.x0 && b.x0 < lab.x1)
        .map((b) => [Math.max(lab.x0, b.x0), Math.min(lab.x1, b.x1)])
        .sort((a, b) => a[0] - b[0]);
      if (!blocked.length) continue;
      const hitsCurrent = blocked.some(([bx0, bx1]) => (lab.cx - textHalf) < bx1 && (lab.cx + textHalf) > bx0);
      if (!hitsCurrent) continue;
      const merged = [];
      for (const [a, b] of blocked) {
        const last = merged.at(-1);
        if (last && a <= last[1] + 2) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      const free = [];
      let cursor = lab.x0 + 6;
      for (const [a, b] of merged) {
        if (a - cursor > 10) free.push([cursor, a]);
        cursor = Math.max(cursor, b);
      }
      if (lab.x1 - 6 - cursor > 10) free.push([cursor, lab.x1 - 6]);
      if (!free.length) continue;
      const fitting = free.filter(([a, b]) => (b - a) >= textW + 8);
      const pool = fitting.length ? fitting : free;
      const best = pool.reduce((bestSpan, cur) => {
        if (fitting.length) {
          const dBest = Math.abs((bestSpan[0] + bestSpan[1]) / 2 - lab.cx);
          const dCur = Math.abs((cur[0] + cur[1]) / 2 - lab.cx);
          return dCur < dBest ? cur : bestSpan;
        }
        return (cur[1] - cur[0]) > (bestSpan[1] - bestSpan[0]) ? cur : bestSpan;
      });
      lab.cx = (best[0] + best[1]) / 2;
      lab.avail = Math.max(16, (best[1] - best[0]) - 6);
    }
  }

  // ── 5. 职事脉线 veins
  const veins = [];
  if (showDuty) {
    const placeVeinLabelOnSpan = (label, wx0, wx1, labelY, linId) => {
      if (!label || wx1 - wx0 < 20) return null;
      let cx = (wx0 + wx1) / 2;
      let avail = Math.max(0, wx1 - wx0 - 12);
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
      const cY = (p) => p.y + (p.topExtra || 0);
      for (const rowObj of plan.rows) {
        const row = rowObj.rowIdx ?? 0;
        const off = titleH + 4 + row * G.DUTY_ROW + G.DUTY_ROW / 2;
        const isLastRow = row === plan.rows.length - 1;
        for (const span of rowObj.spans) {
          const sub = g.pieces.filter((p) => !p.stub && p.t1 > span.start + 1e-6 && p.t0 < span.end - 1e-6);
          if (!sub.length) continue;
          const firstIdx = g.pieces.indexOf(sub[0]);
          const lastIdx = g.pieces.indexOf(sub.at(-1));
          const prevJt = firstIdx > 0 ? g.joints[firstIdx - 1] : null;
          const nextJt = lastIdx < g.pieces.length - 1 ? g.joints[lastIdx] : null;
          const hasIn = span.inTrs?.some((tr) => Math.abs(tr.moment - span.start) < 1e-3);
          const hasOut = span.outTrs?.some((tr) => Math.abs(tr.moment - span.end) < 1e-3);
          const hasStartCap = firstIdx === 0 && span.start <= sub[0].t0 + 1e-4 && !g.run.hasStub && !g.run.startOpen
            && (g.run.startReorg || sub[0].seg.restored || (sub[0].seg.startAttested && !g.run.clippedLeft));
          const hasLaterRun = g.band.runs.indexOf(g.run) < g.band.runs.length - 1;
          const bandFadeRight = lastIdx === g.pieces.length - 1 && g.run.continuesRight && !g.run.endOpen && !g.run.endReorg && !hasLaterRun;
          const fadeRight = !hasOut && bandFadeRight && span.end >= sub.at(-1).t1 - 1e-4;

          let gx0;
          if (hasIn) gx0 = dutyJointX(g, sub[0], span.start, "in");
          else if (span.start > sub[0].t0 + 1e-4) gx0 = Math.max(sub[0].x0 + 6.5, x(span.start));
          else {
            const flatStart = prevJt && (prevJt.topChange || prevJt.botChange) ? prevJt.wb : sub[0].x0;
            gx0 = flatStart + (span.startDot ? 5.5 : (hasStartCap ? 8.5 : 6.5));
          }

          let gx1;
          if (hasOut) gx1 = dutyJointX(g, sub.at(-1), span.end, "out");
          else if (span.end < sub.at(-1).t1 - 1e-4) gx1 = Math.min(sub.at(-1).x1 - 6.5, x(span.end));
          else {
            const flatEnd = nextJt && (nextJt.topChange || nextJt.botChange) ? nextJt.wa : sub.at(-1).x1;
            gx1 = flatEnd - (span.endStop ? 5.5 : (fadeRight ? 4 : 6.5));
          }

          const minVeinW = (hasIn || hasOut) ? 4 : 28;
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
          veins.push({
            d,
            ruleKeys: [...(hasIn ? [] : span.startKeys || []), ...(hasOut ? [] : span.endKeys || [])],
            label: rowObj.label,
            overflow: isLastRow ? plan.overflow : [],
            lineageId: lin.id,
            entityId: primary.entityId,
            isNested: primary.isNested,
            fadeRight,
            startDot: Boolean(span.startDot && !hasIn),
            endStop: Boolean(span.endStop && !hasOut),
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
  }

  // ── 6. 编制胶囊 capsules
  const capsules = [];
  for (const host of lineages.values()) {
    const rootGeoms = runGeoms.filter((g) => g.band.lineage === host);
    const dutyH = dutyRowsOf(host) ? dutyRowsOf(host) * G.DUTY_ROW + 3 : 0;
    const staff = staffOf(host);
    const staffLanes = new Map(staff.map((item, row) => [item, row]));
    // 改称保持同一行，职位拆合的单端对准分支中心。仅复用无并存冲突的行。
    for (const ev of tm.ruleEvents || []) {
      if (![6,9,23].includes(ev.code)) continue;
      const old = staff.filter(item => ev.rows.some(r => r.sourceIds.includes(item.official))
        && item.spans.some(s => s.end === ev.moment));
      const fresh = staff.filter(item => ev.rows.some(r => r.targetIds.includes(item.official))
        && item.spans.some(s => s.start === ev.moment));
      const [one, many] = ev.code === 6 ? [old, fresh] : [fresh, old];
      if (one.length !== 1 || !many.length) continue;
      const indexes = many.map(item => staffLanes.get(item));
      const center = (Math.min(...indexes) + Math.max(...indexes)) / 2;
      if (!staff.some(item => item !== one[0] && Math.abs(staffLanes.get(item) - center) < 1
        && item.spans.some(s => one[0].spans.some(t => s.start < t.end && t.start < s.end)))) {
        staffLanes.set(one[0], center);
      }
    }
    const lanes = [...new Set(staffLanes.values())];
    const firstLane = lanes.length ? Math.min(...lanes) : 0;
    staff.forEach(item => {
      const row = staffLanes.get(item) - firstLane;
      const off = titleHOf(host) + dutyH + 4 + row * G.STAFF_ROW + G.STAFF_ROW / 2;
      for (const span of item.spans) {
        for (const g of rootGeoms) {
          const sub = g.pieces.filter((p) => !p.stub && p.t1 > span.start + 1e-6 && p.t0 < span.end - 1e-6);
          if (!sub.length) continue;
          const firstIdx = g.pieces.indexOf(sub[0]);
          const lastIdx = g.pieces.indexOf(sub.at(-1));
          const prevJt = firstIdx > 0 ? g.joints[firstIdx - 1] : null;
          const nextJt = lastIdx < g.pieces.length - 1 ? g.joints[lastIdx] : null;
          const hasStartCap = firstIdx === 0 && !g.run.hasStub && !g.run.startOpen && (g.run.startReorg || sub[0].seg.restored || (sub[0].seg.startAttested && !g.run.clippedLeft));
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
          const capR = 6.6;
          let cx0 = Math.max(leftBound + capR, x(span.start) + (x(span.start) <= sub[0].x0 + 2 ? capR : 4));
          let cx1 = fadeRight
            ? (rightBound - capR)
            : Math.min(rightBound - capR, x(span.end) - (x(span.end) >= sub.at(-1).x1 - 2 ? capR : 4));
          if (cx1 - cx0 < 8) {
            // 区间短于端帽时保留真实锚点，精确操作由局部微标表达，不延长任职区间。
            const mid = (Math.max(sub[0].x0, x(span.start)) + Math.min(sub.at(-1).x1, x(span.end))) / 2;
            cx0 = cx1 = mid;
          }
          const cY = (p) => p.y + (p.topExtra || 0);
          let bends = "";
          for (let k = 0; k < sub.length - 1; k += 1) {
            const a = sub[k], b = sub[k + 1];
            const jt = g.joints[g.pieces.indexOf(a)];
            if (jt && Math.abs(cY(a) - cY(b)) > 0.01) bends += ` H${jt.wa} ${sCurve(jt.wa, cY(a) + off, jt.wb, cY(b) + off)}`;
          }
          const widest = sub.reduce((a, b) => ((Math.min(cx1, b.x1) - Math.max(cx0, b.x0)) > (Math.min(cx1, a.x1) - Math.max(cx0, a.x0)) ? b : a));
          const lx0 = Math.max(cx0 + 12, widest.x0), lx1 = Math.min(cx1 - (fadeRight ? 26 : 4), widest.x1);
          capsules.push({
            bends, item, span, off, host, x0: cx0, x1: cx1, y: cY(sub[0]) + off, yEnd: cY(sub.at(-1)) + off, fadeRight,
            labelX: (lx0 + lx1) / 2, labelY: cY(widest) + off, labelAvail: Math.max(0, lx1 - lx0 - 8),
            startAttested: startAttested && cx1 > cx0,
            endAbolished,
            ruleKeys: [...(startAttested && cx1 > cx0 ? starts : []), ...(endAbolished && cx1 - cx0 >= 22 ? stops : [])].map(ev => ev.key),
          });
        }
      }
    });
  }

  // ── 7. 底部事件注记、未定年下属卡片、模型透视解剖层与微标
  let contentBottom = mainBottom;
  for (const g of runGeoms) for (const p of g.pieces) contentBottom = Math.max(contentBottom, p.y + p.h);

  const calloutTop = contentBottom + 18;
  const callouts = [];
  const rowsEnd = [];
  for (const ev of tm.calloutEvents) {
    const cx = x(ev.moment);
    if (cx < plotLeft - 1 || cx > plotRight + 1) continue;
    const text = `${ev.label} ${ev.text}`;
    const maxW = 280;
    const w = Math.min(maxW, tw(text, 10) + 16);
    const alignRight = cx + w > plotRight - 4;
    const lx0 = alignRight ? cx - w : cx;
    const lx1 = alignRight ? cx : cx + w;
    let row = rowsEnd.findIndex((end) => lx0 > end + 10);
    if (row < 0) { row = rowsEnd.length; rowsEnd.push(-Infinity); }
    if (row >= 6) continue;
    rowsEnd[row] = lx1;
    const clampedT = Math.min(r1 - 1e-4, Math.max(r0 + 1e-4, ev.moment));
    let anchorY = root && segAt(root, clampedT) ? (posAt(root, clampedT).y + posAt(root, clampedT).h) : contentBottom;
    for (const g of runGeoms) {
      for (const p of g.pieces) {
        if (cx >= p.x0 - 2 && cx <= p.x1 + 2) anchorY = Math.max(anchorY, p.y + p.h);
      }
    }
    callouts.push({ ev, cx, anchorY, lx0, lx1, alignRight, row, y: calloutTop + row * G.CALLOUT_ROW, text, maxW: w - 16, iconKind: ev.iconKind || "rename" });
  }
  let cursorY = showFooterNotes
    ? calloutTop + (rowsEnd.length ? Math.min(6, rowsEnd.length) * G.CALLOUT_ROW + 8 : 0)
    : contentBottom + 10;

  const cardRow = (items, y, prefix) => {
    const cells = [];
    let cx = plotLeft + 6 + tw(prefix, 10.5) + 8, cy = y;
    for (const item of items) {
      const w = Math.max(60, tw(item.title, 11) + 22);
      if (cx > plotLeft + 80 && cx + w > plotRight - 6) { cx = plotLeft + 6; cy += G.CARD_H + 6; }
      cells.push({ item, x: cx, y: cy, w, h: G.CARD_H });
      cx += w + 8;
    }
    return { prefix, top: y, bottom: cy + G.CARD_H, cells };
  };
  const subCards = tm.undatedSubs.length ? cardRow(tm.undatedSubs, cursorY + 6, `下属机构（时间未载，${tm.undatedSubs.length} 个）：`) : null;
  if (subCards) cursorY = subCards.bottom + 8;

  let xraySpec = null;
  if (xray) {
    const slices = [];
    const gaps = [];
    const tangentDots = [];
    const seenDots = new Set();
    const pushDot = (dx, dy) => {
      const k = `${dx.toFixed(1)},${dy.toFixed(1)}`;
      if (seenDots.has(k)) return;
      seenDots.add(k);
      tangentDots.push({ x: dx, y: dy });
    };
    for (const rg of runGeoms) {
      for (const j of rg.joints) {
        if (j.topChange && j.half > 0) { pushDot(j.wa, j.leftContTop); pushDot(j.wb, j.rightContTop); }
        if (j.botChange && j.half > 0) { pushDot(j.wa, j.leftContBot); pushDot(j.wb, j.rightContBot); }
      }
    }
    for (const rb of ribbons) {
      if (rb.kind === "reorg_bundle") {
        for (const s of [...rb.incoming, ...rb.outgoing]) {
          pushDot(s.xs, s.sTop); pushDot(s.xs, s.sBot);
          pushDot(s.xe, s.tTop); pushDot(s.xe, s.tBot);
        }
        continue;
      }
      if (rb.sTop != null) { pushDot(rb.xs, rb.sTop); pushDot(rb.xs, rb.sBot); }
      if (rb.tTop != null) { pushDot(rb.xe, rb.tTop); pushDot(rb.xe, rb.tBot); }
    }

    const m = breaks.length - 1;
    for (let i = 0; i < m; i += 1) {
      const t0 = breaks[i], t1 = breaks[i + 1];
      const tMid = (t0 + t1) / 2;
      const sx0 = i === 0 ? x(t0) : x(t0) + gapHalfAt(t0);
      const sx1 = i === m - 1 ? x(t1) : x(t1) - gapHalfAt(t1);
      const activeDesc = [];
      for (const lin of lineages.values()) {
        const seg = segAt(lin, tMid);
        if (!seg) continue;
        const parentLin = seg.container != null ? lineages.get(seg.container) : null;
        const parentSeg = parentLin ? segAt(parentLin, tMid) : null;
        activeDesc.push(parentSeg ? `${seg.label}⊂${parentSeg.label}` : seg.label);
      }
      slices.push({
        index: i + 1, t0, t1, x0: sx0, x1: Math.max(sx0, sx1),
        label0: tm.labelOf(t0), label1: (tm.boundaryLabelOf ?? tm.labelOf)(t1),
        activeCount: activeDesc.length, summary: activeDesc.join(" · ") || "空窗期",
      });
    }

    const instantCuts = [];
    let gapSeq = 0;
    for (let i = 1; i < m; i += 1) {
      const tk = breaks[i];
      const hw = gapHalfAt(tk);
      if (hw <= 0.5) {
        instantCuts.push({ x: x(tk), t: tk, timeLabel: tm.labelOf(tk) });
        continue;
      }
      gapSeq += 1;
      const gx0 = x(tk) - hw, gx1 = x(tk) + hw;
      const ops = [];
      for (const rg of runGeoms) {
        for (const j of rg.joints) {
          if (Math.abs(j.b.t0 - tk) < 1e-3) {
            if (j.topChange || j.botChange) ops.push(`${j.b.seg.label}：端口延续曲线`);
            if (j.rename) ops.push(`改名：${j.a.seg.label}→${j.b.seg.label}`);
          }
        }
      }
      for (const tr of tm.transitions) {
        if (Math.abs(tr.moment - tk) < 1e-3) {
          ops.push(`PortFlow（${tr.label}：${tm.titleOf(tr.sourceEntity)}→${tm.titleOf(tr.targetEntity)}）`);
        }
      }
      for (const mg of activeMerges) {
        if (Math.abs(mg.end - tk) < 1e-3) {
          const uLin = lineages.get(mg.source), vLin = lineages.get(mg.target);
          ops.push(`复置析回（${segAt(vLin, tk - 1e-4)?.label || ""} → ${segAt(uLin, tk + 1e-4)?.label || ""}）`);
        }
      }
      gaps.push({
        index: gapSeq, t: tk, xm: x(tk), x0: gx0, x1: gx1, hw,
        timeLabel: tm.labelOf(tk), ops: [...new Set(ops)],
      });
    }

    const bannerY = cursorY + 4;
    cursorY = bannerY + 22;
    xraySpec = {
      barY: xrayBarY, barH: 20, zoneTop: xrayBarY + 20, zoneBottom: contentBottom + 4,
      bannerY, slices, gaps, instantCuts, tangentDots,
    };
  }

  const ruleMarks = placeRuleMarks(tm, { x, segAt, posAt, capsules, showDuty, showStaff, titleHOf, plotLeft, plotRight });

  // 最后统一以实际交接曲线与事件微标避让文字，避免横跨多行的线条划过官名和机构标题。
  const obstacles = [...ribbonBoxes, ...ruleMarks.map(m => m.bounds).filter(Boolean)];
  const placeName = (cx, cy, width, x0, x1) => {
    const blocks = obstacles.filter(b => cy + 7 > b.y0 && cy - 7 < b.y1 && b.x1 > x0 && b.x0 < x1)
      .sort((a,b) => a.x0-b.x0);
    if (!blocks.some(b => cx + width/2 > b.x0 && cx - width/2 < b.x1)) return cx;
    let left = x0, best = null;
    const consider = right => {
      if (right-left < width) return;
      const pos = Math.max(left+width/2, Math.min(cx, right-width/2));
      if (best == null || Math.abs(pos-cx)<Math.abs(best-cx)) best = pos;
    };
    for (const b of blocks) {
      consider(b.x0);
      left = Math.max(left,b.x1);
    }
    consider(x1);
    return best ?? cx;
  };
  for (const g of runGeoms) for (const lab of g.labels) {
    lab.cx = placeName(lab.cx, lab.y+lab.headerH/2, tw(lab.text,13)+12, lab.x0+5, lab.x1-5);
  }
  for (const c of capsules) {
    const name = c.item.title + (c.span.quota ? " " + c.span.quota + "员" : "");
    c.labelX = placeName(c.labelX, c.labelY, tw(name,9)+12, c.x0+12, c.x1-6);
    c.d = `M${c.x0},${c.y}${c.bends} H${c.x1}`;
  }

  // ── 多宿主原位 Context 细带几何、叠卡分流总览与去向束流派生（同时支持顶层母框与原位打开的大型二级抽屉框）
  let contextLayout = null;
  const activeHostPlans = contextPlanByHost?.size
    ? [...contextPlanByHost.entries()]
    : (root && contextPlan && contextOffsets ? [[root.id, contextPlan]] : []);
  if (activeHostPlans.length) {
    const itemGeoms = new Map();
    const laneRows = [];
    const sectionHeaders = [];
    const clusterTracks = [];
    const clusterInternalFlows = [];
    const clusterVerticalBundles = [];
    const receiverFrames = [];
    let topologyFocusBay = null;
    let broadChipBlock = null;
    let macroSparkline = null;
    const rootRuns = root ? runGeoms.filter((rg) => rg.band.lineage === root) : [];

    // 严格区分时间轴与分合关系：横向仅表达本机构存续（暂罢留空不画横桥），平铺/抽屉条带间的演变分合统一用竖向分束直线表达
    const classifyLinkKind = (shape) => (
      shape === "reorganize" || shape === "reorg" ? "reorg"
        : (shape === "split" || shape === "split_out" || shape === "split_whole") ? "split"
          : "merge"
    );

    // 移植并精炼早期直属版竖向分束演变连线（sansi_ribbon.js L2412–2494）：
    // 竖直落在演变时刻，来源圆点 ●、目标箭头 ▾/▴；合并实线、分拆虚线、改置石青虚线；默认细淡，悬停高亮并现单字「合/分/改」。
    const buildTrayVerticalBundles = (trk, expandedEntries, minX, maxX) => {
      const entryByLin = new Map(expandedEntries.map((e) => [e.item.lineageId, e]));
      const anchorPiece = (entry, moment, prefer) => {
        const pcs = [...(entry.pieces || [])].sort((a, b) => a.x0 - b.x0);
        if (!pcs.length) return null;
        if (prefer === "end") {
          const hit = pcs.find((p) => Math.abs(p.t1 - moment) <= 1.5);
          if (hit) return hit;
        } else if (prefer === "start") {
          const hit = pcs.find((p) => Math.abs(p.t0 - moment) <= 1.5);
          if (hit) return hit;
        }
        const spanHit = pcs.find((p) => moment >= p.t0 - 1.5 && moment <= p.t1 + 1.5);
        if (spanHit) return spanHit;
        return pcs.reduce((best, cur) => (
          Math.min(Math.abs(cur.t0 - moment), Math.abs(cur.t1 - moment))
          < Math.min(Math.abs(best.t0 - moment), Math.abs(best.t1 - moment)) ? cur : best
        ), pcs[0]);
      };
      const clampX = (px) => Math.max(minX + 1, Math.min(maxX - 1, px));

      const directEdges = [];
      for (const tr of trk.internalFlows || []) {
        const sE = entryByLin.get(tr.source);
        const tE = entryByLin.get(tr.target);
        if (!sE || !tE || Math.abs(sE.y - tE.y) < 1) continue;
        const sPc = anchorPiece(sE, tr.moment, "end");
        const tPc = anchorPiece(tE, tr.moment, "start");
        if (!sPc || !tPc) continue;
        const rawX = x(tr.moment);
        const sAtEnd = Math.abs(sPc.x1 - rawX) <= 6;
        const tAtStart = Math.abs(tPc.x0 - rawX) <= 6;
        const px = clampX((sAtEnd && tAtStart) ? (sPc.x1 + tPc.x0) / 2 : (tAtStart ? tPc.x0 : sAtEnd ? sPc.x1 : rawX));
        directEdges.push({
          source: tr.source,
          target: tr.target,
          sE,
          tE,
          sPc,
          tPc,
          px,
          moment: tr.moment,
          kind: classifyLinkKind(tr.shape),
          shape: tr.shape,
          sTitle: sE.item.shortLabel,
          tTitle: tE.item.shortLabel,
        });
      }

      const usedEdge = new Set();
      const bundles = [];
      for (let i = 0; i < directEdges.length; i += 1) {
        if (usedEdge.has(i)) continue;
        const group = [directEdges[i]];
        usedEdge.add(i);
        let grew = true;
        while (grew) {
          grew = false;
          for (let j = 0; j < directEdges.length; j += 1) {
            if (usedEdge.has(j)) continue;
            const cand = directEdges[j];
            const touches = group.some((g) => (
              g.kind === cand.kind
              && Math.abs(g.px - cand.px) <= 5.5
              && (g.source === cand.source || g.target === cand.target || g.source === cand.target || g.target === cand.source)
            ));
            if (touches) {
              group.push(cand);
              usedEdge.add(j);
              grew = true;
            }
          }
        }
        const px = group.reduce((acc, g) => acc + g.px, 0) / group.length;
        const kind = group[0].kind;
        const moment = group[0].moment;
        const srcMap = new Map();
        const tgtMap = new Map();
        for (const ed of group) {
          if (!srcMap.has(ed.source)) srcMap.set(ed.source, { entry: ed.sE, pc: ed.sPc, title: ed.sTitle });
          if (!tgtMap.has(ed.target)) tgtMap.set(ed.target, { entry: ed.tE, pc: ed.tPc, title: ed.tTitle });
        }
        const srcList = [...srcMap.values()];
        const tgtList = [...tgtMap.values()];
        const dots = srcList.map(({ entry, pc }) => {
          const cy = entry.y + entry.h / 2;
          const onWall = Math.abs(px - pc.x1) <= 4.5 || Math.abs(px - pc.x0) <= 4.5;
          const nearestTgt = tgtList.reduce((best, cur) => (
            Math.abs((cur.entry.y + cur.entry.h / 2) - cy) < Math.abs((best.entry.y + best.entry.h / 2) - cy) ? cur : best
          ), tgtList[0]);
          const dir = Math.sign((nearestTgt.entry.y + nearestTgt.entry.h / 2) - cy) || 1;
          return {
            lineageId: entry.item.lineageId,
            y: onWall ? cy : (dir > 0 ? entry.y + entry.h : entry.y),
          };
        });
        const arrows = tgtList.map(({ entry }) => {
          const cy = entry.y + entry.h / 2;
          const nearestSrc = srcList.reduce((best, cur) => (
            Math.abs((cur.entry.y + cur.entry.h / 2) - cy) < Math.abs((best.entry.y + best.entry.h / 2) - cy) ? cur : best
          ), srcList[0]);
          const dir = Math.sign(cy - (nearestSrc.entry.y + nearestSrc.entry.h / 2)) || 1;
          return {
            lineageId: entry.item.lineageId,
            y: dir > 0 ? entry.y : entry.y + entry.h,
            dir,
          };
        });
        const allYs = [...dots.map((d) => d.y), ...arrows.map((a) => a.y)];
        const minY = Math.min(...allYs);
        const maxY = Math.max(...allYs);
        const tag = kind === "reorg" ? "改" : kind === "split" ? "分" : "合";
        const verb = kind === "reorg" ? "改置为" : kind === "split" ? "分置" : "合为";
        const srcNames = srcList.map((s) => s.title).join("、");
        const tgtNames = tgtList.map((t) => t.title).join("、");
        const firstArr = arrows[0];
        bundles.push({
          clusterKey: trk.key,
          mode: "direct",
          kind,
          tag,
          px,
          minY,
          maxY,
          dots,
          arrows,
          labelY: firstArr ? firstArr.y - firstArr.dir * 6 : (minY + maxY) / 2,
          lineages: [...new Set([...srcMap.keys(), ...tgtMap.keys()])],
          title: `${tm.labelOf(moment)} · ${srcNames} → ${tgtNames}`,
          tip: `${tm.labelOf(moment)} · ${srcNames} ${verb} ${tgtNames} ｜ 单击条带查看完整演变拓扑`,
        });
      }

      const bestCoByKey = new Map();
      for (const co of trk.sharedPartnerLinks || []) {
        const members = co.memberLinIds
          .map((id) => entryByLin.get(id))
          .filter(Boolean)
          .sort((a, b) => a.y - b.y);
        if (members.length < 2) continue;
        const prefer = co.direction === "out" ? "end" : "start";
        const rawX = x(co.moment);
        const wallXs = members.map((m) => {
          const pc = anchorPiece(m, co.moment, prefer);
          if (!pc) return null;
          const wx = prefer === "end" ? pc.x1 : pc.x0;
          return Math.abs(wx - rawX) <= 6 ? wx : null;
        }).filter((v) => v != null);
        const dedupKey = `${co.partnerLinId}:${co.direction}`;
        const prev = bestCoByKey.get(dedupKey);
        if (!prev || wallXs.length > prev.wallXs.length) {
          bestCoByKey.set(dedupKey, { co, members, wallXs, rawX });
        }
      }
      for (const { co, members, wallXs, rawX } of bestCoByKey.values()) {
        const px = clampX(wallXs.length ? wallXs.reduce((a, b) => a + b, 0) / wallXs.length : rawX);
        if (bundles.some((b) => Math.abs(b.px - px) <= 5.5 && b.lineages.some((id) => co.memberLinIds.includes(id)))) continue;

        const names = members.map((m) => m.item.shortLabel).join("、");
        if (co.direction === "out") {
          const dots = members.map((m, idx) => {
            const pc = anchorPiece(m, co.moment, "end");
            const onWall = pc && (Math.abs(px - pc.x1) <= 4.5 || Math.abs(px - pc.x0) <= 4.5);
            const dir = idx === 0 ? 1 : -1;
            return {
              lineageId: m.item.lineageId,
              y: onWall ? (m.y + m.h / 2) : (dir > 0 ? m.y + m.h : m.y),
            };
          });
          const minY = Math.min(...dots.map((d) => d.y));
          const maxY = Math.max(...dots.map((d) => d.y));
          bundles.push({
            clusterKey: trk.key,
            mode: "co_merge",
            kind: "merge",
            tag: "合",
            px,
            minY,
            maxY,
            dots,
            arrows: [],
            labelY: (minY + maxY) / 2,
            lineages: members.map((m) => m.item.lineageId),
            title: `${tm.labelOf(co.moment)} · 合为${co.partnerTitle}`,
            tip: `${tm.labelOf(co.moment)} · ${names} 合并为${co.partnerTitle} ｜ 单击条带查看完整演变拓扑`,
          });
        } else {
          const yMidAll = (members[0].y + members[0].h + members.at(-1).y) / 2;
          const arrows = members.map((m) => {
            const cy = m.y + m.h / 2;
            const dir = cy < yMidAll ? -1 : 1;
            return {
              lineageId: m.item.lineageId,
              y: dir > 0 ? m.y : m.y + m.h,
              dir,
            };
          });
          const minY = Math.min(...arrows.map((a) => a.y));
          const maxY = Math.max(...arrows.map((a) => a.y));
          bundles.push({
            clusterKey: trk.key,
            mode: "co_split",
            kind: "split",
            tag: "分",
            px,
            minY,
            maxY,
            dots: [{ lineageId: null, y: (minY + maxY) / 2, hollow: true }],
            arrows,
            labelY: (minY + maxY) / 2,
            lineages: members.map((m) => m.item.lineageId),
            title: `${tm.labelOf(co.moment)} · 自${co.partnerTitle}复分`,
            tip: `${tm.labelOf(co.moment)} · 自${co.partnerTitle}复分为 ${names} ｜ 单击条带查看完整演变拓扑`,
          });
        }
      }
      return bundles;
    };

    const emitFlatVerticalBundles = (entries, keyPrefix, minX, maxX) => {
      if (entries.length < 2) return;
      const entryByLin = new Map(entries.map((e) => [e.item.lineageId, e]));
      const flatFlows = [];
      for (const e of entries) {
        for (const ev of e.item.structEvents || []) {
          if (ev.direction !== "out" || !entryByLin.has(ev.partnerLinId) || ev.partnerLinId === e.item.lineageId) continue;
          flatFlows.push({
            source: e.item.lineageId,
            target: ev.partnerLinId,
            moment: ev.moment,
            shape: ev.shape || "merge_synth",
            label: ev.label || "",
          });
        }
      }
      if (!flatFlows.length) return;
      const directed = [];
      const seenMutual = new Set();
      for (const f of flatFlows) {
        const isMutual = flatFlows.some((rev) => (
          rev !== f && rev.source === f.target && rev.target === f.source && Math.abs(rev.moment - f.moment) < 0.1
        ));
        if (!isMutual) {
          directed.push(f);
          continue;
        }
        const pairKey = `${Math.min(f.source, f.target)}:${Math.max(f.source, f.target)}@${f.moment.toFixed(2)}`;
        if (seenMutual.has(pairKey)) continue;
        seenMutual.add(pairKey);
        const eA = entryByLin.get(f.source), eB = entryByLin.get(f.target);
        if (!eA || !eB || Math.abs(eA.y - eB.y) < 1) continue;
        const topE = eA.y < eB.y ? eA : eB;
        const botE = eA.y < eB.y ? eB : eA;
        const rawX = x(f.moment);
        const hitA = [...topE.pieces].find((p) => Math.abs(p.x1 - rawX) <= 6 || Math.abs(p.x0 - rawX) <= 6);
        const px = Math.max(minX + 1, Math.min(maxX - 1, hitA ? (Math.abs(hitA.x1 - rawX) <= 6 ? hitA.x1 : hitA.x0) : rawX));
        const yTop = topE.y + topE.h / 2;
        const yBot = botE.y + botE.h / 2;
        const kind = classifyLinkKind(f.shape);
        clusterVerticalBundles.push({
          clusterKey: `${keyPrefix}:mutual`,
          mode: "mutual",
          kind,
          tag: kind === "reorg" ? "改" : kind === "split" ? "分" : "合",
          px,
          minY: yTop,
          maxY: yBot,
          dots: [
            { lineageId: topE.item.lineageId, y: yTop },
            { lineageId: botE.item.lineageId, y: yBot },
          ],
          arrows: [],
          labelY: (yTop + yBot) / 2,
          lineages: [topE.item.lineageId, botE.item.lineageId],
          title: `${tm.labelOf(f.moment)} · ${topE.item.shortLabel} ↔ ${botE.item.shortLabel}`,
          tip: `${tm.labelOf(f.moment)} · ${topE.item.shortLabel} 与 ${botE.item.shortLabel} 分置/对设 ｜ 双击条带查看完整演变详图`,
        });
      }
      if (directed.length) {
        const flatBundles = buildTrayVerticalBundles(
          { key: `${keyPrefix}:all`, internalFlows: directed, sharedPartnerLinks: [] },
          entries,
          minX,
          maxX,
        );
        for (const b of flatBundles) clusterVerticalBundles.push(b);
      }
    };

    for (const [hostId, hostPlan] of activeHostPlans) {
      const hostLin = lineages.get(hostId);
      const hostOffsets = contextOffsetsByHost?.get(hostId) || (root && hostId === root.id ? contextOffsets : null);
      if (!hostLin || !hostPlan || !hostOffsets) continue;
      const hostRuns = runGeoms.filter((rg) => rg.band.lineage === hostLin);
      if (!hostRuns.length) continue;
      const { laneH, laneGap, isCompressed, aboveLanes, belowLanes, aboveSections = [], belowSections = [] } = hostPlan;

      // ── 分支 A：纯拓扑叠卡总览与原位 Port-Flow 拓扑展开（仅顶层大枢纽非压缩态）
      if (root && hostId === root.id && hostPlan.clusterPlan && !isCompressed) {
        const widestRootRun = hostRuns.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), hostRuns[0]);
        const realRootPcs = widestRootRun.pieces.filter((p) => !p.stub);
        const midRootT = realRootPcs.length ? (realRootPcs[0].t0 + realRootPcs.at(-1).t1) / 2 : tm.range[0];
        const rp = posAt(root, midRootT);
        const rootBodyY = rp.y + (rp.topExtra || 0) + (contentH.get(root.id) || 0) + (bodyExtraAt ? bodyExtraAt(root, midRootT) : 0);
        const rootLeftX = Math.min(...hostRuns.map((r) => r.x0));
        const rootRightX = Math.max(...hostRuns.map((r) => r.x1));
        const insetL = rootLeftX + 10;
        const insetR = rootRightX - 10;
        const rightRoomTotal = plotRight - rootRightX;
        const canDrawReceivers = rightRoomTotal >= 120;
        const corridorW = canDrawReceivers ? Math.min(46, Math.max(28, rightRoomTotal * 0.2)) : 0;
        const recX0 = rootRightX + corridorW;
        const recX1 = plotRight - 2;

        const projectMemberBar = (item, laneY, memberH, hostLeftPx, hostRightPx) => {
          const geomKey = `${hostId}:${item.lineageId}`;
          const entry = {
            item,
            hostLinId: hostId,
            isCompressed: false,
            pieces: [],
            x0: Infinity,
            x1: -Infinity,
            y: laneY,
            h: memberH,
            placement: "below",
          };
          item.spans.forEach((sp, spIdx) => {
            for (const rrg of hostRuns) {
              const realHostPieces = rrg.pieces.filter((p) => !p.stub);
              if (!realHostPieces.length) continue;
              const rStart = realHostPieces[0].t0;
              const rEnd = realHostPieces.at(-1).t1;
              const a = Math.max(rStart, sp.start);
              const b = Math.min(rEnd, sp.end);
              if (b <= a + 1e-6) continue;
              const il = Math.max(hostLeftPx, rrg.x0 + 8);
              const ir = Math.min(hostRightPx, rrg.x1 - 8);
              if (ir - il < 6) continue;
              const sx0 = Math.max(il, Math.min(ir - 3, x(a)));
              const sx1 = Math.max(sx0 + 4, Math.min(ir, x(b)));
              const hasCertain = (sp.existence || []).some((ex) => ex.state === "certain" && ex.start < b && ex.end > a);
              const uncertain = !hasCertain && (sp.startUncertain || (sp.existence || []).some((ex) => ex.state === "possible" && ex.start < b && ex.end > a));
              const isFirst = spIdx === 0 && a <= sp.start + 0.05;
              const isTerminal = sp === item.spans.at(-1) && b >= sp.end - 0.05;
              const pc = {
                t0: a,
                t1: b,
                x0: sx0,
                x1: sx1,
                y: laneY,
                h: memberH,
                label: sp.label,
                entityId: sp.entityId,
                uncertain,
                startAttested: isFirst && Boolean(sp.startAttested && !uncertain),
                abolished: isTerminal && item.abolished,
                hostLeft: il,
                hostRight: ir,
              };
              entry.pieces.push(pc);
              entry.x0 = Math.min(entry.x0, sx0);
              entry.x1 = Math.max(entry.x1, sx1);
            }
          });
          if (entry.pieces.length) itemGeoms.set(geomKey, entry);
          return entry;
        };

        const projectCardGeom = (trk, yTop, faceH, boundL, boundR) => {
          const clampX = (t) => Math.max(boundL, Math.min(boundR, x(t)));
          const rawSpans = trk.cardSpans?.length ? trk.cardSpans : [{ start: trk.start, end: trk.end, staggerStart: null, staggerEnd: null }];
          const cardSegs = rawSpans.map((sp) => {
            const sx0 = clampX(sp.start);
            const sx1 = Math.max(sx0 + 12, Math.min(boundR, x(sp.end)));
            const staggerStartX1 = sp.staggerStart ? Math.max(sx0 + 6, Math.min(sx1 - 12, clampX(sp.staggerStart.to))) : null;
            const staggerEndX0 = sp.staggerEnd ? Math.max(sx0 + 12, Math.min(sx1 - 6, clampX(sp.staggerEnd.from))) : null;
            return {
              start: sp.start,
              end: sp.end,
              x0: sx0,
              x1: sx1,
              y: yTop,
              h: faceH,
              staggerStartX1: staggerStartX1 != null && staggerStartX1 - sx0 >= 8 ? staggerStartX1 : null,
              staggerEndX0: staggerEndX0 != null && sx1 - staggerEndX0 >= 8 ? staggerEndX0 : null,
            };
          });
          const cardGapsPx = (trk.cardGaps || []).map((gp) => {
            const gx0 = clampX(gp.t0);
            const gx1 = clampX(gp.t1);
            return gx1 - gx0 >= 8 ? { x0: gx0, x1: gx1, yMid: yTop + faceH / 2, tip: gp.tip } : null;
          }).filter(Boolean);
          return {
            x0: cardSegs[0].x0,
            x1: cardSegs.at(-1).x1,
            cardSegs,
            cardGapsPx,
          };
        };

        const geomByTrackKey = new Map();
        const expandedEntryByLin = new Map();

        const projectOneTrack = (trk, yTop, faceH, boundL, boundR) => {
          if (trk.isExpanded) {
            const trayX0 = insetL - 2;
            const trayX1 = insetR + 2;
            const trayInnerL = trayX0 + 10;
            const trayInnerR = trayX1 - 10;
            const expandedEntries = [];
            for (const ln of trk.expandedLanes || []) {
              const laneY = yTop + ln.relY;
              const rowEntries = [];
              for (const item of ln.items) {
                const entry = projectMemberBar(item, laneY, trk.memberH, trayInnerL, trayInnerR);
                if (entry.pieces.length) {
                  rowEntries.push(entry);
                  expandedEntries.push(entry);
                  expandedEntryByLin.set(item.lineageId, entry);
                }
              }
              rowEntries.sort((a, b) => a.x0 - b.x0);
              rowEntries.forEach((e, idx) => {
                e.freeLeft = idx > 0 ? rowEntries[idx - 1].x1 + 5 : trayInnerL;
                e.freeRight = idx + 1 < rowEntries.length ? rowEntries[idx + 1].x0 - 5 : trayInnerR;
              });
            }
            if (canDrawReceivers && trk.destTitle) {
              for (const e of expandedEntries) {
                if (e.item.destTitle === trk.destTitle) e.hideInlineDest = true;
              }
            }
            const vBundles = buildTrayVerticalBundles(trk, expandedEntries, trayInnerL, trayInnerR);
            for (const b of vBundles) clusterVerticalBundles.push(b);
            const out = {
              ...trk,
              x0: trayX0,
              x1: trayX1,
              y: yTop,
              expandedEntries,
            };
            clusterTracks.push(out);
            geomByTrackKey.set(trk.key, out);
            if (canDrawReceivers && trk.destTitle) {
              const directOutEntries = expandedEntries.filter((e) => e.item.destTitle === trk.destTitle);
              if (directOutEntries.length) {
                receiverFrames.push({
                  clusterKey: trk.key,
                  destTitle: trk.destTitle,
                  destEntityId: trk.destEntityId,
                  count: directOutEntries.length,
                  isExpanded: true,
                  isCluster: true,
                  x0: recX0,
                  x1: recX1,
                  yTop,
                  yBot: yTop + trk.h,
                  srcX: trayX1,
                  members: directOutEntries.map((e) => {
                    const lastPc = e.pieces.reduce((best, p) => (p.x1 > best.x1 ? p : best), e.pieces[0]);
                    return {
                      entityId: e.item.entityId,
                      lineageId: e.item.lineageId,
                      label: lastPc?.label || e.item.shortLabel,
                      srcX: e.x1,
                      y0: e.y,
                      y1: e.y + e.h,
                    };
                  }),
                });
              }
            }
            return out;
          }
          if (!trk.isCluster && trk.members.length === 1) {
            const item = trk.members[0];
            const entry = projectMemberBar(item, yTop, faceH, boundL, boundR);
            if (entry.pieces.length) {
              entry.freeLeft = boundL;
              entry.freeRight = boundR;
              entry.isOverviewSingleTrack = true;
              expandedEntryByLin.set(item.lineageId, entry);
            }
            const out = {
              ...trk,
              x0: entry.pieces.length ? entry.x0 : Math.max(boundL, Math.min(boundR - 14, x(trk.start))),
              x1: entry.pieces.length ? entry.x1 : Math.min(boundR, x(trk.end)),
              y: yTop,
              faceH,
              singleEntry: entry,
            };
            clusterTracks.push(out);
            geomByTrackKey.set(trk.key, out);
            if (canDrawReceivers && trk.destTitle && entry.pieces.length) {
              entry.hideInlineDest = true;
              const lastPc = entry.pieces.reduce((best, p) => (p.x1 > best.x1 ? p : best), entry.pieces[0]);
              receiverFrames.push({
                clusterKey: trk.key,
                destTitle: trk.destTitle,
                destEntityId: trk.destEntityId,
                count: 1,
                isExpanded: false,
                isCluster: false,
                x0: recX0,
                x1: recX1,
                yTop: yTop - 16,
                yBot: yTop + faceH + 5,
                srcX: entry.x1,
                srcY0: yTop,
                srcY1: yTop + faceH,
                barLabel: lastPc?.label || item.shortLabel,
                entityId: item.entityId,
                lineageId: item.lineageId,
              });
            }
            return out;
          }
          const cg = projectCardGeom(trk, yTop, faceH, boundL, boundR);
          const out = {
            ...trk,
            x0: cg.x0,
            x1: cg.x1,
            y: yTop,
            faceH,
            freeLeft: boundL,
            freeRight: boundR,
            cardSegs: cg.cardSegs,
            cardGapsPx: cg.cardGapsPx,
          };
          clusterTracks.push(out);
          geomByTrackKey.set(trk.key, out);
          if (canDrawReceivers && trk.destTitle) {
            const directOutCount = (trk.members || []).filter((m) => m.destTitle === trk.destTitle).length || trk.count;
            receiverFrames.push({
              clusterKey: trk.key,
              destTitle: trk.destTitle,
              destEntityId: trk.destEntityId,
              count: directOutCount,
              isExpanded: false,
              isCluster: true,
              x0: recX0,
              x1: recX1,
              yTop: yTop - 16,
              yBot: yTop + faceH + 7,
              srcX: cg.x1,
              srcY0: yTop,
              srcY1: yTop + faceH,
              barLabel: `改隶${trk.destTitle}（×${directOutCount}）`,
              entityId: trk.members[0]?.entityId ?? null,
            });
          }
          return out;
        };

        const projectClusterTrackList = (trackList, baseRelTop) => {
          for (const trk of trackList || []) {
            const yTop = rootBodyY + baseRelTop + trk.relY;
            if (trk.isPackedRow && trk.packedItems?.length) {
              const rowOuts = trk.packedItems.map((pi) => {
                const h = pi.isCluster ? trk.faceH : Math.min(trk.faceH, 21);
                const py = yTop + (trk.faceH - h) / 2;
                return projectOneTrack(pi, py, h, insetL, insetR);
              });
              rowOuts.sort((a, b) => a.x0 - b.x0);
              rowOuts.forEach((ro, idx) => {
                const fl = idx > 0 ? rowOuts[idx - 1].x1 + 8 : insetL;
                const fr = idx + 1 < rowOuts.length ? rowOuts[idx + 1].x0 - 8 : insetR;
                ro.freeLeft = fl;
                ro.freeRight = fr;
                if (ro.singleEntry) {
                  ro.singleEntry.freeLeft = fl;
                  ro.singleEntry.freeRight = fr;
                }
              });
            } else {
              projectOneTrack(trk, yTop, trk.faceH, insetL, insetR);
            }
          }
        };

        const topoExp = hostPlan.clusterPlan.topologyExpansion || null;
        if (topoExp) {
          projectClusterTrackList(hostPlan.clusterPlan.aboveTracks || [], hostOffsets.aboveTopRel);
          projectClusterTrackList(hostPlan.clusterPlan.belowTracks || [], hostOffsets.belowTopRel);
          if (topoExp.isVirtualGroup && hostPlan.clusterPlan.topologyHeaderRelY != null) {
            const headerH = hostPlan.clusterPlan.topologyHeaderH || 22;
            const bayTop = rootBodyY + hostOffsets.aboveTopRel + hostPlan.clusterPlan.topologyHeaderRelY;
            const bayBot = Math.max(
              bayTop + headerH + 28,
              rootBodyY + hostOffsets.belowTopRel - 4,
            );
            topologyFocusBay = {
              clusterKey: topoExp.clusterKey,
              title: topoExp.title,
              count: topoExp.count,
              memberCount: topoExp.memberLinIds?.length || topoExp.count,
              isDrawerSubFocus: Boolean(topoExp.isDrawerSubFocus),
              hostDrawerTitle: topoExp.hostDrawerTitle || "",
              hostDrawerCount: topoExp.hostDrawerCount || 0,
              x0: insetL,
              x1: insetR,
              yTop: bayTop,
              yBot: bayBot,
              headerH,
            };
          }
        } else {
          projectClusterTrackList(hostPlan.clusterPlan.tracks, hostOffsets.belowTopRel);
        }

        // 对全部平铺展开条带之间直接存在的同层结构演变边（例如超大 22 房变化团如枢密院、北/南作坊 976.9 分置）补绘竖向分束直线
        emitFlatVerticalBundles([...expandedEntryByLin.values()], "flat", insetL, insetR);

        // 跨顶层总览轨的真实竖向分束演变连线（如 核心三部→左/右计司 @993.8；粮料院/在京粮料院→改隶太府寺 @980.1）
        const resolveCrossAnchor = (linId, trkKey, moment, prefer) => {
          const entry = expandedEntryByLin.get(linId);
          if (entry && entry.pieces?.length) {
            const pcs = [...entry.pieces].sort((a, b) => a.x0 - b.x0);
            const hit = prefer === "end"
              ? pcs.find((p) => Math.abs(p.t1 - moment) <= 1.5)
              : pcs.find((p) => Math.abs(p.t0 - moment) <= 1.5);
            const pc = hit || pcs.find((p) => moment >= p.t0 - 1.5 && moment <= p.t1 + 1.5) || pcs[0];
            return {
              anchorKey: `lin:${linId}`,
              lineageId: linId,
              trackKey: trkKey,
              title: entry.item.shortLabel,
              y: entry.y,
              h: entry.h,
              x0: pc.x0,
              x1: pc.x1,
            };
          }
          const trk = geomByTrackKey.get(trkKey);
          if (!trk) return null;
          const segs = trk.cardSegs?.length ? trk.cardSegs : [{ x0: trk.x0, x1: trk.x1, start: trk.start, end: trk.end }];
          const hit = prefer === "end"
            ? segs.find((s) => Math.abs(s.end - moment) <= 1.8)
            : segs.find((s) => Math.abs(s.start - moment) <= 1.8);
          const seg = hit || segs.find((s) => moment >= s.start - 1.8 && moment <= s.end + 1.8) || segs[0];
          return {
            anchorKey: `trk:${trkKey}`,
            lineageId: linId,
            trackKey: trkKey,
            title: trk.title,
            y: trk.y,
            h: trk.faceH || trk.h || 24,
            x0: seg.x0,
            x1: seg.x1,
          };
        };

        const rawCross = [];
        for (const cl of hostPlan.clusterPlan.crossTrackLinks || []) {
          const sa = resolveCrossAnchor(cl.source, cl.sourceTrackKey, cl.moment, "end");
          const ta = resolveCrossAnchor(cl.target, cl.targetTrackKey, cl.moment, "start");
          if (!sa || !ta || Math.abs(sa.y - ta.y) < 1) continue;
          const rawX = x(cl.moment);
          const sAtEnd = Math.abs(sa.x1 - rawX) <= 6;
          const tAtStart = Math.abs(ta.x0 - rawX) <= 6;
          const px = Math.max(insetL + 1, Math.min(insetR - 1, (sAtEnd && tAtStart) ? (sa.x1 + ta.x0) / 2 : (tAtStart ? ta.x0 : sAtEnd ? sa.x1 : rawX)));
          rawCross.push({
            ...cl,
            sa,
            ta,
            px,
            kind: classifyLinkKind(cl.shape),
          });
        }
        const usedCross = new Set();
        for (let i = 0; i < rawCross.length; i += 1) {
          if (usedCross.has(i)) continue;
          const grp = [rawCross[i]];
          usedCross.add(i);
          let grew = true;
          while (grew) {
            grew = false;
            for (let j = 0; j < rawCross.length; j += 1) {
              if (usedCross.has(j)) continue;
              const cand = rawCross[j];
              const touches = grp.some((g) => (
                g.kind === cand.kind
                && Math.abs(g.px - cand.px) <= 6
                && (g.sa.anchorKey === cand.sa.anchorKey || g.ta.anchorKey === cand.ta.anchorKey)
              ));
              if (touches) {
                grp.push(cand);
                usedCross.add(j);
                grew = true;
              }
            }
          }
          const px = grp.reduce((acc, g) => acc + g.px, 0) / grp.length;
          const kind = grp[0].kind;
          const moment = grp[0].moment;
          const srcByKey = new Map();
          const tgtByKey = new Map();
          const allLins = new Set();
          const allTrkKeys = new Set();
          for (const g of grp) {
            if (!srcByKey.has(g.sa.anchorKey)) srcByKey.set(g.sa.anchorKey, g.sa);
            if (!tgtByKey.has(g.ta.anchorKey)) tgtByKey.set(g.ta.anchorKey, g.ta);
            allLins.add(g.source);
            allLins.add(g.target);
            allTrkKeys.add(g.sa.trackKey);
            allTrkKeys.add(g.ta.trackKey);
          }
          const srcList = [...srcByKey.values()];
          const tgtList = [...tgtByKey.values()];
          const dots = srcList.map((s) => {
            const cy = s.y + s.h / 2;
            const onWall = Math.abs(px - s.x1) <= 5 || Math.abs(px - s.x0) <= 5;
            const nearest = tgtList.reduce((best, cur) => (
              Math.abs((cur.y + cur.h / 2) - cy) < Math.abs((best.y + best.h / 2) - cy) ? cur : best
            ), tgtList[0]);
            const dir = Math.sign((nearest.y + nearest.h / 2) - cy) || 1;
            return {
              lineageId: s.lineageId,
              y: onWall ? cy : (dir > 0 ? s.y + s.h : s.y),
            };
          });
          const arrows = tgtList.map((t) => {
            const cy = t.y + t.h / 2;
            const nearest = srcList.reduce((best, cur) => (
              Math.abs((cur.y + cur.h / 2) - cy) < Math.abs((best.y + best.h / 2) - cy) ? cur : best
            ), srcList[0]);
            const dir = Math.sign(cy - (nearest.y + nearest.h / 2)) || 1;
            return {
              lineageId: t.lineageId,
              y: dir > 0 ? t.y : t.y + t.h,
              dir,
            };
          });
          const allYs = [...dots.map((d) => d.y), ...arrows.map((a) => a.y)];
          const minY = Math.min(...allYs);
          const maxY = Math.max(...allYs);
          const tag = kind === "reorg" ? "改" : kind === "split" ? "分" : "合";
          const verb = kind === "reorg" ? "改置为" : kind === "split" ? "分置" : "合为";
          const srcNames = srcList.map((s) => s.title).join("、");
          const tgtNames = tgtList.map((t) => t.title).join("、");
          const firstArr = arrows[0];
          clusterVerticalBundles.push({
            clusterKey: [...allTrkKeys].join(","),
            trackKeys: [...allTrkKeys],
            mode: "cross_track",
            kind,
            tag,
            px,
            minY,
            maxY,
            dots,
            arrows,
            labelY: firstArr ? firstArr.y - firstArr.dir * 6 : (minY + maxY) / 2,
            lineages: [...allLins],
            title: `${tm.labelOf(moment)} · ${srcNames} → ${tgtNames}`,
            tip: `${tm.labelOf(moment)} · ${srcNames} ${verb} ${tgtNames}`,
          });
        }

        // 把直接前身轨关联键写到对应右侧外部承接框，供「去向索引」悬停高亮整条来路（12 方案 §4.2）
        for (const rf of receiverFrames) {
          const predKeys = clusterTracks
            .filter((ct) => ct.feedsDestTitle && ct.feedsDestTitle === rf.destTitle)
            .map((ct) => ct.key);
          rf.linkedTrackKeys = [rf.clusterKey, ...predKeys];
        }

        // 右侧外部承接框纵向避让：保证任意两个青绿承接框零重叠，且不越出顶栏
        if (receiverFrames.length) {
          receiverFrames.sort((a, b) => a.yTop - b.yTop);
          let prevBot = rootBodyY - 6;
          for (const rf of receiverFrames) {
            const minH = rf.isExpanded ? Math.max(44, rf.yBot - rf.yTop) : 36;
            const curH = Math.max(minH, rf.yBot - rf.yTop);
            if (rf.yTop < prevBot + 6) {
              rf.yTop = prevBot + 6;
            }
            rf.yBot = rf.yTop + curH;
            prevBot = rf.yBot;
          }
          const maxRfBot = Math.max(...receiverFrames.map((r) => r.yBot));
          if (maxRfBot > contentBottom) {
            contentBottom = maxRfBot + 4;
            cursorY = Math.max(cursorY, contentBottom + 8);
          }
        }
      } else {
        const projectSections = (secs, baseRelTop) => {
          if (!secs.length) return;
          const widestRun = hostRuns.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), hostRuns[0]);
          const realPcs = widestRun.pieces.filter((p) => !p.stub);
          const midT = realPcs.length ? (realPcs[0].t0 + realPcs.at(-1).t1) / 2 : tm.range[0];
          const hp = posAt(hostLin, midT);
          const hostBodyY = hp.y + (hp.topExtra || 0) + (contentH.get(hostLin.id) || 0) + (bodyExtraAt ? bodyExtraAt(hostLin, midT) : 0);
          const sx0 = Math.min(...hostRuns.map((r) => r.x0)) + 8;
          const sx1 = Math.max(...hostRuns.map((r) => r.x1)) - 8;
          for (const sec of secs) {
            sectionHeaders.push({
              hostLinId: hostId,
              x0: sx0,
              x1: sx1,
              y: hostBodyY + baseRelTop + sec.relY,
              h: sec.h,
              sectionKey: sec.sectionKey,
              sectionLabel: sec.sectionLabel,
              count: sec.count,
            });
          }
        };

        const projectLaneBlock = (lanes, baseRelTop, placement) => {
          lanes.forEach((lane, idx) => {
            const relY = baseRelTop + (Number.isFinite(lane.relY) ? lane.relY : (3 + idx * (laneH + laneGap)));
            const laneBoxes = [];
            const laneEntries = [];
            for (const item of lane.items) {
              const geomKey = `${hostId}:${item.lineageId}`;
              let entry = itemGeoms.get(geomKey);
              if (!entry) {
                entry = {
                  item,
                  hostLinId: hostId,
                  isCompressed: Boolean(isCompressed),
                  pieces: [],
                  x0: Infinity,
                  x1: -Infinity,
                  y: 0,
                  h: laneH,
                  placement,
                };
                itemGeoms.set(geomKey, entry);
              }
              laneEntries.push(entry);
              item.spans.forEach((sp, spIdx) => {
                for (const rrg of hostRuns) {
                  const realHostPieces = rrg.pieces.filter((p) => !p.stub);
                  if (!realHostPieces.length) continue;
                  const rStart = realHostPieces[0].t0;
                  const rEnd = realHostPieces.at(-1).t1;
                  const a = Math.max(rStart, sp.start);
                  const b = Math.min(rEnd, sp.end);
                  if (b <= a + 1e-6) continue;
                  const insetL = rrg.x0 + 6;
                  const insetR = rrg.x1 - 6;
                  if (insetR - insetL < 6) continue;
                  const sx0 = Math.max(insetL, Math.min(insetR - 3, x(a)));
                  const sx1 = Math.max(sx0 + 3.5, Math.min(insetR, x(b)));
                  const mid = (a + b) / 2;
                  const hp = posAt(hostLin, mid);
                  const hostBodyY = hp.y + (hp.topExtra || 0) + (contentH.get(hostLin.id) || 0) + (bodyExtraAt ? bodyExtraAt(hostLin, mid) : 0);
                  const y = hostBodyY + relY;
                  const hasCertain = (sp.existence || []).some((ex) => ex.state === "certain" && ex.start < b && ex.end > a);
                  const uncertain = !hasCertain && (sp.startUncertain || (sp.existence || []).some((ex) => ex.state === "possible" && ex.start < b && ex.end > a));
                  const isFirst = spIdx === 0 && a <= sp.start + 0.05;
                  const isTerminal = sp === item.spans.at(-1) && b >= sp.end - 0.05;
                  const pc = {
                    t0: a,
                    t1: b,
                    x0: sx0,
                    x1: sx1,
                    y,
                    h: laneH,
                    label: sp.label,
                    entityId: sp.entityId,
                    uncertain,
                    startAttested: isFirst && Boolean(sp.startAttested && !uncertain),
                    abolished: isTerminal && item.abolished,
                    hostLeft: insetL,
                    hostRight: insetR,
                  };
                  entry.pieces.push(pc);
                  entry.x0 = Math.min(entry.x0, sx0);
                  entry.x1 = Math.max(entry.x1, sx1);
                  entry.y = y;
                  laneBoxes.push(pc);
                }
              });
            }
            const sortedEntries = laneEntries.filter((e) => e.pieces.length > 0).sort((a, b) => a.x0 - b.x0);
            sortedEntries.forEach((entry, eIdx) => {
              const hostL = Math.min(...entry.pieces.map((p) => p.hostLeft));
              const hostR = Math.max(...entry.pieces.map((p) => p.hostRight));
              entry.freeLeft = eIdx > 0 ? sortedEntries[eIdx - 1].x1 + 5 : hostL;
              entry.freeRight = eIdx + 1 < sortedEntries.length ? sortedEntries[eIdx + 1].x0 - 5 : hostR;
            });
            if (laneBoxes.length && root && hostId === root.id) {
              laneRows.push({
                destKey: lane.destKey,
                destTitle: lane.destTitle,
                destLinId: lane.destLinId,
                destEntityId: lane.destEntityId,
                destMoment: lane.destMoment,
                placement,
                laneGap,
                yTop: Math.min(...laneBoxes.map((b) => b.y)),
                yBot: Math.max(...laneBoxes.map((b) => b.y + b.h)),
                xRight: Math.max(...laneBoxes.map((b) => b.x1)),
                items: lane.items,
              });
            }
          });
        };

        projectSections(aboveSections, hostOffsets.aboveTopRel);
        projectSections(belowSections, hostOffsets.belowTopRel);
        projectLaneBlock(aboveLanes, hostOffsets.aboveTopRel, "above");
        projectLaneBlock(belowLanes, hostOffsets.belowTopRel, "below");
      }

      if (root && hostId === root.id && hostPlan.broadRows?.length && hostRuns.length) {
        const widestRootRun = hostRuns.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), hostRuns[0]);
        const realPcs = widestRootRun.pieces.filter((p) => !p.stub);
        const midT = realPcs.length ? (realPcs[0].t0 + realPcs.at(-1).t1) / 2 : tm.range[0];
        const rp = posAt(root, midT);
        const rootBodyY = rp.y + (rp.topExtra || 0) + (contentH.get(root.id) || 0) + (bodyExtraAt ? bodyExtraAt(root, midT) : 0);
        const datedBelowH = hostPlan.datedBelowH || 0;
        const blockTopY = rootBodyY + hostOffsets.belowTopRel + datedBelowH + (datedBelowH > 0 ? 6 : 0);
        const baseX = widestRootRun.x0 + 10;
        const maxRight = widestRootRun.x1 - 8;
        const cells = [];
        hostPlan.broadRows.forEach((row, rIdx) => {
          const cy = blockTopY + hostPlan.broadHeaderH + rIdx * (hostPlan.chipH + hostPlan.chipGapY);
          for (const cell of row) {
            const cx = baseX + cell.relX;
            const cw = Math.max(28, Math.min(cell.w, maxRight - cx));
            if (cx + 24 > maxRight) continue;
            cells.push({
              item: cell.item,
              x: cx,
              y: cy,
              w: cw,
              h: hostPlan.chipH,
              fontSize: hostPlan.chipFont,
            });
          }
        });
        if (cells.length) {
          broadChipBlock = {
            x0: widestRootRun.x0 + 8,
            x1: widestRootRun.x1 - 8,
            topY: blockTopY,
            headerH: hostPlan.broadHeaderH,
            count: hostPlan.broadItems.length,
            hasSubFocus: Boolean(isCompressed),
            cells,
          };
        }
      }
    }

    // ── 展开态二级抽屉子司的竖向分合直线：
    // 1) 同抽屉内部（如左藏库 1015.12 左藏生色匹帛库 → 左藏南库）
    // 2) 跨层连接已可见的一级机构（如户部抽屉展开后，户部勾院 ↔ 盐铁户部勾院/三司勾院/三司都勾院、户部凭由司 → 三司都凭由司）
    const openDrawerEntries = [...itemGeoms.values()].filter(
      (e) => e.pieces.length && !e.isCompressed && (!root || e.hostLinId !== root.id),
    );
    if (openDrawerEntries.length) {
      const visibleAnchorByLin = new Map();
      for (const rg of runGeoms) {
        const lin = rg.band.lineage;
        if (!lin || lin.role === "root" || lin.role === "frame") continue;
        const realPcs = rg.pieces.filter((p) => !p.stub);
        if (!realPcs.length) continue;
        const prev = visibleAnchorByLin.get(lin.id);
        const mappedPcs = realPcs.map((p) => ({ t0: p.t0, t1: p.t1, x0: p.x0, x1: p.x1, y: p.y, h: p.h }));
        if (prev) {
          prev.pieces.push(...mappedPcs);
        } else {
          visibleAnchorByLin.set(lin.id, {
            item: { lineageId: lin.id, shortLabel: realPcs[0].seg?.label || lin.label || "" },
            y: realPcs[0].y,
            h: realPcs[0].h,
            pieces: mappedPcs,
            isNativeBand: true,
          });
        }
      }
      for (const e of itemGeoms.values()) {
        if (!e.pieces.length || e.isCompressed) continue;
        visibleAnchorByLin.set(e.item.lineageId, e);
      }
      const rootBoundsL = rootRuns.length ? Math.min(...rootRuns.map((r) => r.x0)) + 6 : plotLeft;
      const rootBoundsR = rootRuns.length ? Math.max(...rootRuns.map((r) => r.x1)) - 6 : plotRight;
      const drawerFlows = [];
      const seenDrawerEdge = new Set();
      for (const e of openDrawerEntries) {
        for (const ev of e.item.structEvents || []) {
          if (ev.partnerLinId == null || ev.partnerLinId === e.item.lineageId) continue;
          if (!visibleAnchorByLin.has(ev.partnerLinId)) continue;
          const src = ev.direction === "out" ? e.item.lineageId : ev.partnerLinId;
          const tgt = ev.direction === "out" ? ev.partnerLinId : e.item.lineageId;
          const key = `${src}:${tgt}@${Math.round((ev.moment ?? 0) * 100)}`;
          if (seenDrawerEdge.has(key)) continue;
          seenDrawerEdge.add(key);
          drawerFlows.push({
            source: src,
            target: tgt,
            moment: ev.moment,
            shape: ev.shape || (ev.direction === "out" ? "merge_synth" : "split_whole"),
            label: ev.label || "",
          });
        }
      }
      if (drawerFlows.length) {
        const drawerBundles = buildTrayVerticalBundles(
          { key: "drawer:cross", internalFlows: drawerFlows, sharedPartnerLinks: [] },
          [...visibleAnchorByLin.values()],
          rootBoundsL,
          rootBoundsR,
        );
        for (const b of drawerBundles) {
          b.isCrossDrawerLink = true;
          clusterVerticalBundles.push(b);
        }
      }
    }

    const rootPlan = (root && contextPlanByHost?.get(root.id)) || contextPlan || activeHostPlans[0][1];
    const rootGap = rootPlan?.laneGap ?? 2.5;
    const destBundles = [];
    for (const lr of laneRows) {
      if (!lr.destTitle || lr.destKey === "__self__") continue;
      const prev = destBundles.at(-1);
      if (prev && prev.destKey === lr.destKey && prev.placement === lr.placement && lr.yTop - prev.yBot <= (lr.laneGap ?? rootGap) + 4) {
        prev.yBot = Math.max(prev.yBot, lr.yBot);
        prev.xRight = Math.max(prev.xRight, lr.xRight);
        for (const it of lr.items) if (!prev.items.includes(it)) prev.items.push(it);
      } else {
        destBundles.push({
          destKey: lr.destKey,
          destTitle: lr.destTitle,
          destLinId: lr.destLinId,
          destEntityId: lr.destEntityId,
          destMoment: lr.destMoment,
          placement: lr.placement,
          yTop: lr.yTop,
          yBot: lr.yBot,
          xRight: lr.xRight,
          items: [...lr.items],
        });
      }
    }
    for (const bundle of destBundles) {
      const targetFrameRg = bundle.destLinId != null
        ? runGeoms.find((rg) => rg.band.lineage.id === bundle.destLinId
          && (bundle.destMoment == null || rg.pieces.some((p) => !p.stub && p.t1 > bundle.destMoment - 0.5)))
        : null;
      if (targetFrameRg) {
        const hitP = targetFrameRg.pieces.find((p) => !p.stub && (bundle.destMoment == null || p.t1 > bundle.destMoment - 0.5)) || targetFrameRg.pieces[0];
        bundle.targetFrameBox = {
          x0: Math.max(bundle.xRight + 6, hitP.x0),
          y0: hitP.y,
          y1: hitP.y + hitP.h,
        };
      } else {
        bundle.targetFrameBox = null;
      }
    }

    contextLayout = {
      hasSubFocus: Boolean(rootPlan?.hasSubFocus),
      isSelfFocus: Boolean(rootPlan?.isSelfFocus),
      isCompressed: Boolean(rootPlan?.isCompressed ?? rootPlan?.hasSubFocus),
      laneH: rootPlan?.laneH ?? 0,
      laneGap: rootGap,
      totalSubCount: tm.focusContext?.totalSubCount || 0,
      directSubCount: tm.focusContext?.directSubCount || tm.focusContext?.totalSubCount || 0,
      focusedSubCount: tm.focusContext?.focusSubIds?.size || 0,
      items: [...itemGeoms.values()].filter((e) => e.pieces.length > 0),
      sectionHeaders,
      macroSparkline,
      clusterTracks,
      clusterInternalFlows,
      clusterVerticalBundles,
      topologyFocusBay,
      receiverFrames,
      broadChipBlock,
      destBundles,
      rootRightX: rootRuns.length ? Math.max(...rootRuns.map((r) => r.x1)) : plotRight,
    };
  }

  return {
    root, frames, D, topY, rootInsideY, mainBottom, contentBottom, bottom: cursorY,
    runGeoms, renameSeams, restoreBridges, ribbons, veins, capsules: showStaff ? capsules : [],
    callouts, supCards, subCards, ruleMarks, xray: xraySpec,
    contextLayout,
    breaks, posAt, segAt, contentH, titleHOf,
    layoutMode: "v2",
    portAudit: { seams: portAuditSeams, gapHalfAt },
  };
}

/**
 * 五层统一几何管线入口（第②层拓扑定序 → 第③层稳态切片求高 → 第④层交界缝端口流 → 第⑤层轮廓派生）。
 */
export function layoutTrackModelV2(tm, opts) {
  const topo = computeTopologicalOrder(tm, { x: opts.x, bendW: GEO.BEND_W });
  const st = computeSliceThickness(tm, topo, { ...opts, GEO });
  const pf = solvePortFlows(tm, st, { x: opts.x, GEO });
  return buildTrackShapes(tm, topo, st, pf, { ...opts, GEO });
}

export { realSegsOf };
