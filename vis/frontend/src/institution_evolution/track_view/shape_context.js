/**
 * 单机构沿革详图 · 第 ⑤ 层子模块：多宿主原位 Context 细带、叠卡总览与去向束流（shape_context.js）。
 * 由 `shape_builder.js` 机械拆出，保持像素级输出 100% 一致。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { sCurve } from "./port_flow.js";
import { gatherUnitKeyOf, ribbonEdges } from "./flow_geometry.js";

export function buildShapeContextLayout({
  tm, root, lineages, runGeoms, contextPlan, contextOffsets, contextPlanByHost, contextOffsetsByHost,
  contentH, bodyExtraAt, posAt, segAt, x, plotLeft, plotRight, tw, topY,
  contentBottom, cursorY, ribbons,
}) {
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

    const unitOf = entry => gatherUnitKeyOf(entry.item.lineageId, entry.hostLinId, tm.rootLineageId);
    // 宿主有效性已在日级筛选。月级投影只在有效切片中定位，不吸附到远处的旧实例。
    const anchorPiece = (entry, moment, prefer, entity) => {
      const pieces = entry.pieces.filter(p => (entity == null || (p.entityId ?? p.seg?.entityId) === entity)
        && p.t0 <= moment + EPS_T && p.t1 >= moment - EPS_T);
      return pieces.find(p => prefer === "end" ? p.t0 < moment - EPS_T : p.t1 > moment + EPS_T) || pieces[0];
    };
    const sameEvent = (a,b) => a.eventId != null && a.eventId === b.eventId
      && (a.sourceMoment ?? a.moment) === (b.sourceMoment ?? b.moment);

    const groupEdges = (edges, touches) => {
      const used = new Set();
      const groups = [];
      for (const edge of edges) {
        if (used.has(edge)) continue;
        const group = [edge];
        groups.push(group);
        used.add(edge);
        for (const current of group) {
          for (const other of edges) {
            if (used.has(other) || current.kind !== other.kind || !sameEvent(current, other)) continue;
            if (!touches(current, other)) continue;
            group.push(other);
            used.add(other);
          }
        }
      }
      return groups;
    };
    // 平铺和抽屉均从原始承继边取端点，事件、关系及宿主身份不从标签和像素反推。
    const collectFlows = (origins, visible) => {
      const entries = new Map();
      for (const e of visible) {
        const id = e.item.lineageId;
        if (!entries.has(id)) entries.set(id, []);
        entries.get(id).push(e);
      }
      const flows = new Map();
      for (const e of origins) {
        for (const ev of e.item.structEvents || []) {
          const out = ev.direction === "out";
          for (const tr of ev.members) {
            const partnerId = out ? tr.target : tr.source;
            if (partnerId === e.item.lineageId) continue;
            const candidates = (entries.get(partnerId) || []).filter(other => {
              if (!other.isNativeBand && !other.item.structEvents.some(record => record.members.some(edge => edge.key === tr.key))) return false;
              return anchorPiece(other, ev.moment, out ? "start" : "end", out ? tr.targetEntity : tr.sourceEntity);
            });
            const peer = candidates.find(other => other.hostLinId === e.hostLinId)
              || candidates.find(other => other.isNativeBand || other.hostLinId === tm.rootLineageId)
              || (candidates.length === 1 ? candidates[0] : null);
            if (!peer) continue;
            const sourceUnitKey = unitOf(out ? e : peer);
            const targetUnitKey = unitOf(out ? peer : e);
            const key = JSON.stringify([tr.key, sourceUnitKey, targetUnitKey]);
            flows.set(key, { ...tr, sourceUnitKey, targetUnitKey, moment: ev.moment, sourceMoment: tr.moment });
          }
        }
      }
      return [...flows.values()];
    };
    const buildTrayVerticalBundles = (trk, expandedEntries, minX, maxX) => {
      const entryByLin = new Map(expandedEntries.map((e) => [e.item.lineageId, e]));
      const entryByUnit = new Map(expandedEntries.map(e => [unitOf(e), e]));
      const clampX = (px) => Math.max(minX + 1, Math.min(maxX - 1, px));

      const directEdges = [];
      for (const tr of trk.internalFlows || []) {
        const sE = tr.sourceUnitKey ? entryByUnit.get(tr.sourceUnitKey) : entryByLin.get(tr.source);
        const tE = tr.targetUnitKey ? entryByUnit.get(tr.targetUnitKey) : entryByLin.get(tr.target);
        if (!sE || !tE) continue;
        const sPc = anchorPiece(sE, tr.moment, "end", tr.sourceEntity);
        const tPc = anchorPiece(tE, tr.moment, "start", tr.targetEntity);
        if (!sPc || !tPc || Math.abs(sPc.y - tPc.y) < 1) continue;
        const rawX = x(tr.moment);
        const sAtEnd = Math.abs(sPc.x1 - rawX) <= 6;
        const tAtStart = Math.abs(tPc.x0 - rawX) <= 6;
        const px = clampX((sAtEnd && tAtStart) ? (sPc.x1 + tPc.x0) / 2 : (tAtStart ? tPc.x0 : sAtEnd ? sPc.x1 : rawX));
        directEdges.push({
          ...tr,
          member: tr,
          sE,
          tE,
          sPc,
          tPc,
          px,
          kind: classifyLinkKind(tr.shape),
          sTitle: sE.item.shortLabel,
          tTitle: tE.item.shortLabel,
        });
      }

      const bundles = [];
      const directGroups = groupEdges(directEdges, (a, b) =>
        a.sE === b.sE || a.tE === b.tE || a.sE === b.tE || a.tE === b.sE);
      for (const group of directGroups) {
        const px = group.reduce((acc, g) => acc + g.px, 0) / group.length;
        const kind = group[0].kind;
        const moment = group[0].moment;
        const srcMap = new Map();
        const tgtMap = new Map();
        for (const ed of group) {
          srcMap.set(unitOf(ed.sE), { entry: ed.sE, pc: ed.sPc, title: ed.sTitle });
          tgtMap.set(unitOf(ed.tE), { entry: ed.tE, pc: ed.tPc, title: ed.tTitle });
        }
        const srcList = [...srcMap.values()];
        const tgtList = [...tgtMap.values()];
        const dots = srcList.map(({ entry, pc }) => {
          const cy = pc.y + pc.h / 2;
          const outOfSpan = px < pc.x0 - 0.5 || px > pc.x1 + 0.5;
          const ax = outOfSpan ? (px > pc.x1 ? pc.x1 : pc.x0) : px;
          const onWall = outOfSpan || Math.abs(px - pc.x1) <= 4.5 || Math.abs(px - pc.x0) <= 4.5;
          const nearestTgt = tgtList.reduce((best, cur) => (
            Math.abs((cur.pc.y + cur.pc.h / 2) - cy) < Math.abs((best.pc.y + best.pc.h / 2) - cy) ? cur : best
          ), tgtList[0]);
          const dir = Math.sign((nearestTgt.pc.y + nearestTgt.pc.h / 2) - cy) || 1;
          return {
            lineageId: entry.item.lineageId, unitKey: unitOf(entry),
            x: ax,
            y: onWall ? cy : (dir > 0 ? pc.y + pc.h : pc.y),
          };
        });
        const arrows = tgtList.map(({ entry, pc }) => {
          const cy = pc.y + pc.h / 2;
          const outOfSpan = px < pc.x0 - 0.5 || px > pc.x1 + 0.5;
          const ax = outOfSpan ? (px < pc.x0 ? pc.x0 : pc.x1) : px;
          const nearestSrc = srcList.reduce((best, cur) => (
            Math.abs((cur.pc.y + cur.pc.h / 2) - cy) < Math.abs((best.pc.y + best.pc.h / 2) - cy) ? cur : best
          ), srcList[0]);
          const dir = Math.sign(cy - (nearestSrc.pc.y + nearestSrc.pc.h / 2)) || 1;
          return {
            lineageId: entry.item.lineageId, unitKey: unitOf(entry),
            x: ax,
            y: outOfSpan ? cy : (dir > 0 ? pc.y : pc.y + pc.h),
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
          moment, sourceMoment: group[0].sourceMoment, eventId: group[0].eventId,
          members: group.map(g => g.member),
          kind,
          tag,
          px,
          minY,
          maxY,
          dots,
          arrows,
          labelY: firstArr ? firstArr.y - firstArr.dir * 6 : (minY + maxY) / 2,
          lineages: [...new Set(group.flatMap(g => [g.source, g.target]))],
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
              lineageId: m.item.lineageId, unitKey: unitOf(m),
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
              lineageId: m.item.lineageId, unitKey: unitOf(m),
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
      const flatFlows = collectFlows(entries, entries);
      if (!flatFlows.length) return;
      const directed = [];
      const seenMutual = new Set();
      for (const f of flatFlows) {
        const isMutual = flatFlows.some((rev) => (
          rev !== f && rev.source === f.target && rev.target === f.source && sameEvent(rev, f)
        ));
        if (!isMutual) {
          directed.push(f);
          continue;
        }
        const pairKey = JSON.stringify([f.eventId, f.sourceMoment, Math.min(f.source, f.target), Math.max(f.source, f.target)]);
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
          eventId: f.eventId, moment: f.moment, sourceMoment: f.sourceMoment,
          members: flatFlows.filter(e => sameEvent(e, f) && ((e.source === f.source && e.target === f.target) || (e.source === f.target && e.target === f.source))),
          kind,
          tag: kind === "reorg" ? "改" : kind === "split" ? "分" : "合",
          px,
          minY: yTop,
          maxY: yBot,
          dots: [
            { lineageId: topE.item.lineageId, unitKey: unitOf(topE), y: yTop },
            { lineageId: botE.item.lineageId, unitKey: unitOf(botE), y: yBot },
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

      // 平铺、同行、抽屉共用月级片段裁切；若宿主色带跨时段存在纵坐标跃迁（如展开后的盐铁部在 983–993 脱离三司下移），
      // 必须按同高度稳态平台（plateau）分段切窗，确保抽屉内子条带始终紧贴宿主所在平台而不悬空横穿外部白洞。
      const hostWindows = hostRuns.flatMap((run) => {
        const realIndices = [];
        run.pieces.forEach((p, idx) => { if (!p.stub) realIndices.push(idx); });
        if (!realIndices.length || run.x1 <= run.x0) return [];
        const out = [];
        let grpStart = 0;
        for (let i = 0; i < realIndices.length; i += 1) {
          const curIdx = realIndices[i];
          const nextIdx = i + 1 < realIndices.length ? realIndices[i + 1] : -1;
          const jt = nextIdx >= 0 ? run.joints?.[curIdx] : null;
          const yChanged = nextIdx >= 0 && Math.abs(run.pieces[nextIdx].y - run.pieces[curIdx].y) > 0.5;
          if (nextIdx < 0 || yChanged) {
            const firstIdx = realIndices[grpStart];
            const prevJt = firstIdx > 0 ? run.joints?.[firstIdx - 1] : null;
            const firstP = run.pieces[firstIdx], lastP = run.pieces[curIdx];
            const left = prevJt && Math.abs(firstP.y - run.pieces[firstIdx - 1].y) > 0.5 ? prevJt.wb : firstP.x0;
            const right = yChanged && jt ? jt.wa : lastP.x1;
            if (right > left + 1) {
              out.push({ start: firstP.t0, end: lastP.t1, left, right });
            }
            grpStart = i + 1;
          }
        }
        return out;
      });
      const projectMember = (entry, yAt, boundL = -Infinity, boundR = Infinity) => {
        const { item, h } = entry;
        for (const sp of item.spans) {
          for (const win of hostWindows) {
            const t0 = Math.max(win.start, sp.start);
            const t1 = Math.min(win.end, sp.end);
            if (t1 < t0 || (!sp.monthOnly && t1 <= t0 + EPS_T)) continue;
            const pad = Math.min(6, (win.right - win.left) / 4);
            const left = Math.max(win.left + pad, boundL);
            const right = Math.min(win.right - pad, boundR);
            const hostLeft = right > left ? left : win.left + pad;
            const hostRight = right > left ? right : win.right - pad;
            const clampX = t => Math.max(hostLeft, Math.min(hostRight, x(t)));
            const x0 = clampX(t0);
            const x1 = clampX(t1);
            const y = yAt((t0 + t1) / 2);
            const hasState = state => sp.existence.some(ex => ex.state === state && ex.start < t1 && ex.end > t0);
            const uncertain = !hasState("certain") && (sp.startUncertain || hasState("possible"));
            entry.pieces.push({
              t0, t1, x0, x1, y, h, hostLeft, hostRight,
              label: sp.label, entityId: sp.entityId, uncertain, monthOnly: Boolean(sp.monthOnly),
              startAttested: sp === item.spans[0] && t0 === sp.start && Boolean(sp.startAttested && !uncertain),
              abolished: sp === item.spans.at(-1) && t1 === sp.end && item.abolished,
            });
            entry.x0 = Math.min(entry.x0, x0);
            entry.x1 = Math.max(entry.x1, x1);
            entry.y = y;
            if (sp.monthOnly) break;
          }
        }
        // 事件驱动生成从属机构 #22 改名接缝元数据（替代渲染层字符串比对猜测）。
        const ctxRenameSeams = [];
        let lastRenameSx = -Infinity;
        for (const rn of item.renameMoments || []) {
          let prev = null, cur = null;
          for (let i = 1; i < entry.pieces.length; i += 1) {
            const p0 = entry.pieces[i - 1], p1 = entry.pieces[i];
            if (Math.abs(p1.t0 - rn.moment) <= 0.6 && p0.entityId !== p1.entityId && Math.abs(p1.x0 - p0.x1) <= 3 && Math.abs(p1.y - p0.y) < 1) {
              prev = p0;
              cur = p1;
              break;
            }
          }
          if (!prev || !cur) continue;
          const sx = (prev.x1 + cur.x0) / 2;
          if (sx - lastRenameSx < 26) continue;
          lastRenameSx = sx;
          ctxRenameSeams.push({
            lineageId: item.lineageId,
            role: "sub",
            entityIdBefore: rn.entityIdBefore ?? prev.entityId ?? item.entityId,
            entityIdAfter: rn.entityIdAfter ?? cur.entityId ?? item.entityId,
            fromTitle: rn.from || prev.label,
            toTitle: rn.to || cur.label,
            t: rn.moment,
            x: sx,
            y: cur.y,
            h: cur.h,
            inferred: Boolean(rn.inferred),
            relationIds: rn.relationIds || [],
            atomicOpIds: rn.atomicOpIds || [],
          });
        }
        entry.ctxRenameSeams = ctxRenameSeams;
      };

      // ── 分支 A：纯拓扑叠卡总览与原位 Port-Flow 拓扑展开（仅顶层大枢纽非压缩态）
      if (root && hostId === root.id && hostPlan.clusterPlan && !isCompressed) {
        const widestRootRun = hostRuns.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), hostRuns[0]);
        const realRootPcs = widestRootRun.pieces.filter((p) => !p.stub);
        const midRootT = realRootPcs.length ? (realRootPcs[0].t0 + realRootPcs.at(-1).t1) / 2 : tm.range[0];
        const rp = posAt(root, midRootT);
        const rootBodyY = rp.y + (rp.topExtra || 0) + (contentH.get(root.id) || 0) + (bodyExtraAt ? bodyExtraAt(root, midRootT) : 0);
        const rootLeftX = Math.min(...hostRuns.map((r) => r.x0));
        const rootRightX = Math.max(...hostRuns.map((r) => r.x1));
        const rootPadding = Math.min(10, (rootRightX - rootLeftX) / 4);
        const insetL = rootLeftX + rootPadding;
        const insetR = rootRightX - rootPadding;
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
          projectMember(entry, () => laneY, hostLeftPx, hostRightPx);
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
            const pc = anchorPiece(entry, moment, prefer);
            if (!pc) return null;
            return {
              anchorKey: `lin:${linId}`,
              unitKey: unitOf(entry),
              lineageId: linId,
              trackKey: trkKey,
              title: entry.item.shortLabel,
              y: pc.y,
              h: pc.h,
              x0: pc.x0,
              x1: pc.x1,
            };
          }
          const trk = geomByTrackKey.get(trkKey);
          if (!trk) return null;
          const segs = trk.cardSegs?.length ? trk.cardSegs : [{ x0: trk.x0, x1: trk.x1, start: trk.start, end: trk.end }];
          const seg = segs.find(s => moment >= s.start - EPS_T && moment <= s.end + EPS_T);
          if (!seg) return null;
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
            member: { ...cl, sourceUnitKey: sa.unitKey, targetUnitKey: ta.unitKey },
            sa,
            ta,
            px,
            kind: classifyLinkKind(cl.shape),
          });
        }
        const crossGroups = groupEdges(rawCross, (a, b) =>
          a.sa.anchorKey === b.sa.anchorKey || a.ta.anchorKey === b.ta.anchorKey);
        for (const grp of crossGroups) {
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
            const outOfSpan = px < s.x0 - 0.5 || px > s.x1 + 0.5;
            const ax = outOfSpan ? (px > s.x1 ? s.x1 : s.x0) : px;
            const onWall = outOfSpan || Math.abs(px - s.x1) <= 5 || Math.abs(px - s.x0) <= 5;
            const nearest = tgtList.reduce((best, cur) => (
              Math.abs((cur.y + cur.h / 2) - cy) < Math.abs((best.y + best.h / 2) - cy) ? cur : best
            ), tgtList[0]);
            const dir = Math.sign((nearest.y + nearest.h / 2) - cy) || 1;
            return {
              lineageId: s.lineageId, unitKey: s.unitKey,
              x: ax,
              y: onWall ? cy : (dir > 0 ? s.y + s.h : s.y),
            };
          });
          const arrows = tgtList.map((t) => {
            const cy = t.y + t.h / 2;
            const outOfSpan = px < t.x0 - 0.5 || px > t.x1 + 0.5;
            const ax = outOfSpan ? (px < t.x0 ? t.x0 : t.x1) : px;
            const nearest = srcList.reduce((best, cur) => (
              Math.abs((cur.y + cur.h / 2) - cy) < Math.abs((best.y + best.h / 2) - cy) ? cur : best
            ), srcList[0]);
            const dir = Math.sign(cy - (nearest.y + nearest.h / 2)) || 1;
            return {
              lineageId: t.lineageId, unitKey: t.unitKey,
              x: ax,
              y: outOfSpan ? cy : (dir > 0 ? t.y : t.y + t.h),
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
            moment, sourceMoment: grp[0].sourceMoment, eventId: grp[0].eventId,
            members: grp.map(g => g.member),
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
              projectMember(entry, mid => {
                const hp = posAt(hostLin, mid);
                const hostBodyY = hp.y + (hp.topExtra || 0) + (contentH.get(hostLin.id) || 0) + (bodyExtraAt ? bodyExtraAt(hostLin, mid) : 0);
                return hostBodyY + relY;
              });
              laneBoxes.push(...entry.pieces);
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
        const datedAboveH = hostPlan.datedAboveH || 0;
        const datedBelowH = hostPlan.datedBelowH || 0;
        const blockTopY = hostPlan.broadInAbove
          ? rootBodyY + hostOffsets.aboveTopRel + datedAboveH + (datedAboveH > 0 ? 6 : 0)
          : rootBodyY + hostOffsets.belowTopRel + datedBelowH + (datedBelowH > 0 ? 6 : 0);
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
      const nativeByLin = new Map();
      for (const rg of runGeoms) {
        const lin = rg.band.lineage;
        if (!lin || lin.role === "root" || lin.role === "frame") continue;
        const pieces = rg.pieces.filter(p => !p.stub);
        if (!pieces.length) continue;
        if (!nativeByLin.has(lin.id)) nativeByLin.set(lin.id, {
          item: { lineageId: lin.id, shortLabel: pieces[0].seg?.label || lin.label || "" },
          pieces: [], isNativeBand: true,
        });
        nativeByLin.get(lin.id).pieces.push(...pieces);
      }
      const visible = [...nativeByLin.values(), ...[...itemGeoms.values()].filter(e => e.pieces.length && !e.isCompressed)];
      const rootBoundsL = rootRuns.length ? Math.min(...rootRuns.map((r) => r.x0)) + 6 : plotLeft;
      const rootBoundsR = rootRuns.length ? Math.max(...rootRuns.map((r) => r.x1)) - 6 : plotRight;
      // 同一承继边已在原生条带上完整呈现时，抽屉不重复连接它的另一个实例。
      const nativeKeys = new Set(ribbons.flatMap(ribbonEdges).map(tr => tr.key).filter(key => key != null));
      const drawerFlows = collectFlows(openDrawerEntries, visible).filter(tr => !nativeKeys.has(tr.key));
      if (drawerFlows.length) {
        const drawerBundles = buildTrayVerticalBundles(
          { key: "drawer:cross", internalFlows: drawerFlows, sharedPartnerLinks: [] },
          visible,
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
  return { contextLayout, contentBottom, cursorY };
}
