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
import { buildShapeRibbons } from "./shape_ribbons.js";
import { buildShapeChannels, buildStaffBridges } from "./shape_channels.js";
import { buildShapeContextLayout } from "./shape_context.js";
import { endCapOf, startCapOf } from "./transition_semantics.js";
import { RelationType } from "../../../../shared/v3_enums.js";
import { GEO } from "./layout.js";

export function buildTrackShapes(tm, topo, st, pf, { x, plotLeft, plotRight, textWidth, xray = false, showFooterNotes = true, GEO: G = GEO }) {
  const tw = textWidth || ((s, size) => String(s).length * size);
  const [r0, r1] = tm.range;
  const lineages = tm.lineages;
  const {
    root, frames, D, showDuty, showStaff, xrayBarY, topY, supCards,
    dutyPlanByLin, dutyLinkBindings, dutyRowsOf, staffOf, staffLayoutByLin, titleHOf, contentH,
    activeMerges, bodyExtraAt, posAt, segAt, breaks, mainBottom, rootInsideY,
    contextPlan, contextOffsets, contextPlanByHost, contextOffsetsByHost,
  } = st;
  const {
    gapHalfAt, seamLeftAt, seamRightAt, seamAnchorAt, continuationPorts, portFlowsByBreak, specialFlows, portAuditSeams,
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
        const { y, h, topExtra = 0, contentPadTop = 0, unframed = false } = posAt(lin, mid);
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
          && Math.abs((last.contentPadTop || 0) - contentPadTop) < 0.01
          && Math.abs(last.t1 - t0) < 1e-9
          && !continuationPorts.has(`${lin.id}@${t0.toFixed(3)}`)
        ) {
          last.t1 = t1;
        } else {
          pieces.push({ seg, t0, t1, y, h, topExtra, contentPadTop, sharedFrame, unframed });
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
      const startInfo = startCapOf(firstSeg, {
        hasStub: run.hasStub,
        startOpen: run.startOpen,
        startReorg: run.startReorg,
        startSplitInd: run.startSplitInd,
        clippedLeft: run.clippedLeft,
      });
      run.startCap = startInfo.kind;
      run.hasStartCap = startInfo.hasStartCap;
      run.uncertainStart = startInfo.uncertainStart;
      run.endCap = endCapOf(lastSeg.exitKind, {
        endOpen: run.endOpen,
        endReorg: run.endReorg,
        continuesRight: run.continuesRight,
      });
      run.abolished = run.endCap === "stop";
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
          x0 = Math.min(x1 - 6, x(firstReal.t0) + seamRightAt(firstReal.t0));
        } else if (firstReal.seg.container != null && firstReal.t0 > r0 + 1e-6) {
          const host = lineages.get(firstReal.seg.container);
          const hostBefore = host ? segAt(host, firstReal.t0 - 1e-4) : null;
          const hostAfter = host ? segAt(host, firstReal.t0 + 1e-4) : null;
          if (hostBefore && hostAfter) {
            x0 = Math.min(x1 - 6, x(firstReal.t0) + seamRightAt(firstReal.t0));
          } else if (host && host.role !== "frame" && hostAfter && Math.abs(hostAfter.start - firstReal.t0) < EPS_T) {
            x0 = Math.min(x1 - 6, x0 + G.COSTART_INDENT);
          }
        }
      }
      if (run.endOpen || run.endReorg) {
        x1 = Math.max(x0 + 6, x(lastPiece.t1) - seamLeftAt(lastPiece.t1));
      } else if (lastPiece.seg.container != null && lastPiece.t1 < r1 - 0.5) {
        const host = lineages.get(lastPiece.seg.container);
        if (host && segAt(host, lastPiece.t1 + 1e-4)) {
          x1 = Math.max(x0 + 6, x(lastPiece.t1) - seamLeftAt(lastPiece.t1));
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
        const anchor = a.stub ? "center" : seamAnchorAt(b.t0);
        const baseHw = gapHalfAt(b.t0);
        let hw, wa, wb;
        if (a.stub) {
          hw = Math.max(3, Math.min(10, (b.x1 - b.x0) * 0.35));
          wa = a.x1;
          wb = a.x1 + hw;
        } else if (anchor === "left") {
          const rightW = cp ? seamRightAt(b.t0) : Math.max(0, Math.min(seamRightAt(b.t0), (b.x1 - b.x0) * 0.45));
          hw = rightW / 2;
          wa = xm;
          wb = xm + rightW;
        } else {
          hw = cp
            ? baseHw
            : Math.max(0, Math.min(baseHw, (a.x1 - a.x0) * 0.45, (b.x1 - b.x0) * 0.45));
          wa = xm - hw;
          wb = xm + hw;
        }

        const yaTop = a.y, ybTop = b.y;
        const yaBot = a.y + a.h, ybBot = b.y + b.h;
        const leftContTop = cp?.leftTop ?? yaTop;
        const leftContBot = cp?.leftBot ?? yaBot;
        const rightContTop = cp?.rightTop ?? ybTop;
        const rightContBot = cp?.rightBot ?? ybBot;

        const topChange = Math.abs(yaTop - ybTop) > 0.01 || Math.abs(leftContTop - yaTop) > 0.01 || Math.abs(rightContTop - ybTop) > 0.01;
        const botChange = Math.abs(yaBot - ybBot) > 0.01 || Math.abs(yaBot - leftContBot) > 0.01 || Math.abs(ybBot - rightContBot) > 0.01;
        const rename = a.seg.entityId !== b.seg.entityId;

        const relEvList = Object.values(tm.evidence?.relationEvidence || {});
        const matchedOp = rename
          ? (tm.ruleEvents || []).find((ev) => ev.code === 22 && Math.abs(ev.moment - b.t0) <= EPS_T
            && ev.rows.some((r) => (r.sourceIds || []).includes(a.seg.entityId) && (r.targetIds || []).includes(b.seg.entityId)))
          : null;
        const matchedRenameRels = rename
          ? relEvList.filter((re) => Number(re.source) === Number(a.seg.entityId)
            && Number(re.target) === Number(b.seg.entityId)
            && Number.isFinite(Number(re.timeBasis?.sourceMoment))
            && Math.abs(Number(re.timeBasis.sourceMoment) - b.t0) <= EPS_T)
          : [];
        const rampParentChanged = a.seg.container !== b.seg.container;
        const rampOps = rampParentChanged
          ? (tm.ruleEvents || []).filter((ev) => [10, 11, 12].includes(ev.code) && Math.abs(ev.moment - b.t0) <= EPS_T
            && ev.rows.some((r) => {
              const all = [...(r.sourceIds || []), ...(r.targetIds || []), r.entityId];
              return all.includes(b.seg.entityId) || all.includes(a.seg.entityId);
            }))
          : [];
        const childMemberSet = rampParentChanged ? new Set((lin.members || [b.seg.entityId, a.seg.entityId]).map(Number)) : null;
        const rampParentIds = rampParentChanged ? new Set(
          [a.seg.container, b.seg.container]
            .filter((cid) => cid != null)
            .flatMap((cid) => lineages.get(cid)?.members || [cid])
            .map(Number),
        ) : null;
        const matchedRampRels = rampParentChanged
          ? relEvList.filter((re) => re.relationType === RelationType.HIERARCHY
            && childMemberSet.has(Number(re.target))
            && (!rampParentIds.size || rampParentIds.has(Number(re.source)))
            && Number.isFinite(Number(re.timeBasis?.sourceMoment))
            && Math.abs(Number(re.timeBasis.sourceMoment) - b.t0) <= EPS_T)
          : [];
        const rampEvidence = rampParentChanged ? {
          relationIds: [...new Set([
            ...rampOps.flatMap((ev) => (ev.rows || []).map((r) => r.relationId)),
            ...matchedRampRels.map((r) => r.id),
          ].filter((v) => v != null && v !== ""))],
          atomicOpIds: [...new Set(rampOps.flatMap((ev) => (ev.rows || []).map((r) => r.id)).filter((v) => v != null && v !== ""))],
          stateIds: [...new Set(rampOps.flatMap((ev) => (ev.rows || []).map((r) => r.stateId ?? r.timepointId)).filter((v) => v != null && v !== ""))],
          eventIds: [...new Set(rampOps.map((ev) => ev.eventId).filter((v) => v != null && v !== ""))],
        } : null;

        joints.push({
          xm, half: hw, wa, wb, anchor, topChange, botChange, rename, a, b,
          yaTop, ybTop, yaBot, ybBot,
          leftContTop, leftContBot, rightContTop, rightContBot,
          ...(rampEvidence ? { rampEvidence } : {}),
        });

        if (rename) {
          const onHeader = lin.role === "frame";
          const isLeafBand = !onHeader && !topo.childrenOf.get(lin.id)?.size && !(lin === root && contextPlan) && !contextPlanByHost?.has(lin.id);
          const ownH = onHeader ? G.HEAD_H : (isLeafBand ? b.h : Math.min(b.h, band.contentH || b.h));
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
          const renameRelIds = [...new Set([
            ...(matchedOp ? (matchedOp.rows || []).map((r) => r.relationId) : []),
            ...matchedRenameRels.map((r) => r.id),
          ].filter((v) => v != null && v !== ""))];
          renameSeams.push({
            lineageId: lin.id,
            role: lin.role,
            entityIdBefore: a.seg.entityId,
            entityIdAfter: b.seg.entityId,
            t: b.t0,
            x: seamX,
            halfBadge,
            compact,
            y0: b.y,
            y1: b.y + ownH,
            inferred: Boolean(a.stub || (!matchedOp && !matchedRenameRels.length)),
            fromTitle: a.seg.label,
            toTitle: b.seg.label,
            label: tm.labelOf(b.t0),
            relationIds: renameRelIds,
            atomicOpIds: matchedOp ? [...new Set((matchedOp.rows || []).map((r) => r.id).filter((v) => v != null && v !== ""))] : [],
            stateIds: matchedOp ? [...new Set((matchedOp.rows || []).map((r) => r.stateId ?? r.timepointId).filter((v) => v != null && v !== ""))] : [],
            eventIds: matchedOp?.eventId != null ? [matchedOp.eventId] : [],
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
        const beforeStart = before && before.anchor === "left" && !before.topChange ? before.wa : (before?.wb ?? -Infinity);
        const x0 = Math.max(p.x0, beforeStart, lead ? lead.x + lead.halfBadge + 3 : -Infinity);
        const x1 = Math.min(pieces[i].x1, after?.wa ?? Infinity, tail ? tail.x - tail.halfBadge - 3 : Infinity);
        const rawSpan = x1 - x0;
        const avail = rawSpan - (rawSpan < 72 ? Math.max(3, rawSpan * 0.07) : 10);
        if (avail > 0 && !p.unframed) candidates.push({
          text: p.seg.label, entityId: p.seg.entityId, cx: (x0 + x1) / 2,
          y: bare ? p.y : p.y + (p.topExtra || 0) + (p.contentPadTop || 0),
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
        if (widestByEntity.get(c.entityId) === c || c.avail >= Math.max(40, Math.min(tw(c.text, 13) + 8, 56))) labels.push(c);
      }

      runGeoms.push({ band, run, pieces, joints, top, bottom, fillD, labels, x0: pieces[0].x0, x1: pieces.at(-1).x1 });
    }
  }

  const { geomAt, dutyJointX, ribbons } = buildShapeRibbons({
    tm, topo, pf, runGeoms, lineages, showDuty, x, plotLeft, plotRight, tw, G,
    portFlowsByBreak, specialFlows, gapHalfAt, seamLeftAt, seamRightAt, seamAnchorAt,
    dutyPlanByLin, dutyLinkBindings, posAt, segAt, titleHOf,
  });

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
      const narrow = (lab.rawSpan ?? (lab.x1 - lab.x0)) < 52;
      const size = lab.seg?.stub ? 11 : (narrow ? 10.2 : 11.5);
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
      const nextAvail = Math.max(16, (best[1] - best[0]) - 6);
      // 严禁因流带避让把原本可读的外部上级窄框（avail >= 24）压到 < 24px 进而被 pipeline 误删
      if (lab.avail >= 24 && nextAvail < 24) continue;
      lab.cx = (best[0] + best[1]) / 2;
      lab.avail = nextAvail;
    }
  }

  const { buildBridgePaths, veins, geoVeinBridges, capsules } = buildShapeChannels({
    tm, topo, runGeoms, renameSeams, lineages, showDuty, showStaff, x, r1, tw, G,
    dutyPlanByLin, dutyRowsOf, dutyJointX, titleHOf, ribbonBoxes, staffOf, staffLayoutByLin, segAt,
  });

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

  // 编制通道「时间未载官职」单行紧凑托盘（最多预览前数项 + 展开全部 N 职交互胶囊，避免 90 职把画布拉成超长列表）
  const staffCards = showStaff && (tm.undatedStaff || []).length ? (() => {
    const items = tm.undatedStaff;
    const y = cursorY + 6;
    const prefix = `时间未载官职（${items.length} 职）：`;
    const cells = [];
    let cx = plotLeft + 6 + tw(prefix, 10.5) + 8;
    const moreText = `查看全部 ${items.length} 职 ▾`;
    const moreW = Math.max(88, tw(moreText, 10) + 18);
    const maxRight = plotRight - 6;
    let hiddenCount = 0;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const lbl = `${it.title}${it.quota ? ` ${it.quota}员` : ""}`;
      const w = Math.max(54, tw(lbl, 10) + 18);
      const remaining = items.length - i;
      const reserve = remaining > 1 ? moreW + 8 : 0;
      if (cx + w + reserve > maxRight) {
        hiddenCount = remaining;
        break;
      }
      cells.push({ item: it, label: lbl, x: cx, y, w, h: G.CARD_H });
      cx += w + 8;
    }
    const morePill = hiddenCount > 0 ? { text: moreText, x: cx, y, w: moreW, h: G.CARD_H, total: items.length } : null;
    return { prefix, top: y, bottom: y + G.CARD_H, cells, morePill, allItems: items };
  })() : null;
  if (staffCards) cursorY = staffCards.bottom + 8;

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
      const sx0 = i === 0 ? x(t0) : x(t0) + seamRightAt(t0);
      const sx1 = i === m - 1 ? x(t1) : x(t1) - seamLeftAt(t1);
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
      const gx0 = x(tk) - seamLeftAt(tk), gx1 = x(tk) + seamRightAt(tk);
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

  const ruleMarks = placeRuleMarks(tm, { x, segAt, posAt, capsules, runGeoms, showDuty, showStaff, titleHOf, plotLeft, plotRight });
  const depictedDuties = new Set(veins.flatMap((v) => v.ruleKeys || []));
  for (const mark of ruleMarks) {
    mark.suppressDutyOverlay = depictedDuties.has(mark.key) || (mark.code === 15 && ribbons.some(({ kind, tr }) =>
      kind === (mark.rule.kind === "duty_transfer" ? "duty" : mark.rule.kind)
      && tr.eventId != null
      && tr.eventId === mark.eventId
      && tr.moment === mark.moment
      && mark.rows.some((r) => r.targetIds.includes(tr.dutyId))));
  }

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
    if (c.openStart || c.openEnd) {
      const leftClear = c.openStart ? 1.5 : (c.startAttested ? 7.4 : 5.6);
      const rightClear = c.openEnd ? 1.5 : (c.fadeRight ? 22 : (c.endAbolished ? 7.0 : -1.5));
      const lx0 = Math.max(c.x0 + leftClear, (c.flatSpanX0 ?? c.x0) + 1.5);
      const lx1 = Math.min(c.x1 - rightClear, (c.flatSpanX1 ?? c.x1) - (c.fadeRight ? 2 : 0.5));
      c.labelX = (lx0 + lx1) / 2;
      c.labelAvail = Math.max(0, lx1 - lx0 - 1);
    }
    const name = c.item.title + (c.span.quota ? " " + c.span.quota + "员" : "");
    c.labelX = placeName(c.labelX, c.labelY, tw(name,9)+12, c.x0+12, c.x1-6);
    c.d = `M${c.x0},${c.y}${c.bends} H${c.x1}`;
  }

  const geoStaffBridges = buildStaffBridges({
    showStaff, capsules, runGeoms, buildBridgePaths, tw,
  });

  const ctxRes = buildShapeContextLayout({
    tm, root, lineages, runGeoms, contextPlan, contextOffsets, contextPlanByHost, contextOffsetsByHost,
    contentH, bodyExtraAt, posAt, segAt, x, plotLeft, plotRight, tw, topY,
    contentBottom, cursorY, ribbons,
  });
  const contextLayout = ctxRes.contextLayout;
  contentBottom = ctxRes.contentBottom;
  cursorY = ctxRes.cursorY;


  return {
    root, frames, D, topY, rootInsideY, mainBottom, contentBottom, bottom: cursorY,
    runGeoms, renameSeams, restoreBridges, ribbons, veins, veinBridges: geoVeinBridges,
    capsules: showStaff ? capsules : [], staffBridges: showStaff ? geoStaffBridges : [],
    callouts, supCards, subCards, staffCards, ruleMarks, xray: xraySpec,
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
