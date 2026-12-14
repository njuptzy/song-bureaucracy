/**
 * 单机构沿革详图 · 第 ③ 层：单向稳态切片厚度与纵坐标求解器（slice_thickness.js）。
 *
 * 核心不变量：
 * 1. 无循环单向求值：基于第 ② 层已确定的拓扑上下序（fromBelow / toBelow），单次前向计算全部高度与纵坐标，
 *    零 topMergeDirectionResolved 翻转、零二次重排；
 * 2. #04 空带从现有截面析出；有内嵌下属时从顶侧独立端口析出。
 * 3. #07 并入既有机构：并入后目标机构在吸纳存续期加厚 MERGE_RESERVE_STEP（暂并复置时析回）。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { MERGE_RESERVE_STEP, classifyTransitionPortRule } from "./port_rules.js";
import { realSegsOf, segAtTime, runIntervalsOf, optimizeLaneOrder } from "./lane_order.js";
import { centerTransforms, wholeTransforms } from "./center_transforms.js";
import { packContextLanes } from "./focus_context.js";

const ROOT_DUTY_MAX = 6;
const OTHER_DUTY_MAX = 2;

export function computeSliceThickness(tm, topo, { x, plotLeft, plotRight, channel = "duty", textWidth, xray = false, GEO }) {
  const G = GEO;
  const tw = textWidth || ((s, size) => String(s).length * size);
  const [r0, r1] = tm.range;
  const lineages = tm.lineages;
  const root = tm.rootLineageId != null ? lineages.get(tm.rootLineageId) : null;
  const frames = [...lineages.values()].filter((lin) => lin.role === "frame" && lin.level > 0).sort((a, b) => b.level - a.level);
  const D = frames.length ? Math.max(...frames.map((f) => f.level)) : 0;
  const showDuty = channel === "duty" || channel === "both";
  const showStaff = channel === "staff" || channel === "both";

  const xrayBarY = xray ? (G.RULER_TOP + G.RULER_H - 2) : null;
  let topY = G.RULER_TOP + G.RULER_H + (xray ? 30 : 0);
  const supCards = tm.undatedSuperiors.length ? (() => {
    const prefix = `上级机构（隶属时间未载，${tm.undatedSuperiors.length} 个）：`;
    const cells = [];
    let cx = plotLeft + 6 + tw(prefix, 10.5) + 8, cy = topY;
    for (const item of tm.undatedSuperiors) {
      const label = item.id != null ? `${item.title} ↗` : item.title;
      const w = Math.max(60, tw(label, 11) + 22);
      if (cx > plotLeft + 120 && cx + w > plotRight - 6) { cx = plotLeft + 6; cy += G.CARD_H + 6; }
      cells.push({ item, x: cx, y: cy, w, h: G.CARD_H });
      cx += w + 8;
    }
    const bottom = cy + G.CARD_H;
    const out = { prefix, top: topY, bottom, cells };
    topY = bottom + 12;
    return out;
  })() : null;

  // ── 1. 职事脉线行规划与自身基础内容高度 contentH
  const dutyPlanByLin = new Map();
  const dutyLinkBindings = new Map();
  if (showDuty) {
    // 收集与焦点本体主干实际发生跨带移交/月内接力的具体职事，允许对端机构仅保留该交接职事原始起止
    const transferDutyLabelsByLin = new Map();
    const noteTransferDuty = (linId, label) => {
      if (linId == null || !label) return;
      if (!transferDutyLabelsByLin.has(linId)) transferDutyLabelsByLin.set(linId, new Set());
      transferDutyLabelsByLin.get(linId).add(label);
    };
    for (const tr of tm.transitions) {
      if (tr.shape !== "duty" && tr.shape !== "duty_shared") continue;
      const lb = String(tr.dutyName || (tr.dutyId != null ? tm.dutyNames?.[tr.dutyId] : "") || "").trim();
      noteTransferDuty(tr.source, lb);
      noteTransferDuty(tr.target, lb);
    }
    for (const chain of tm.monthTransfers || []) {
      const first = chain[0], last = chain.at(-1);
      const lb = String(first.dutyName || tm.dutyNames?.[first.dutyId] || "").trim();
      noteTransferDuty(first.source, lb);
      noteTransferDuty(last.target, lb);
    }
    for (const lin of lineages.values()) {
      if (lin.role === "frame") continue;
      const isSelfTrunk = tm.selfTrunkIds ? tm.selfTrunkIds.has(lin.id) : lin.role === "root";
      const rootCap = tm.focusContext?.isSelfFocus ? 12 : ROOT_DUTY_MAX;
      const baseMax = lin.role === "root" ? rootCap : isSelfTrunk ? OTHER_DUTY_MAX : 0;
      const allowedTransferLabels = transferDutyLabelsByLin.get(lin.id);
      const runs = runIntervalsOf(lin);
      const grouped = [];
      const duties = isSelfTrunk
        ? [...lin.duties]
        : (allowedTransferLabels ? lin.duties.filter((d) => allowedTransferLabels.has(d.label)) : []);
      for (const chain of tm.monthTransfers || []) {
        const first = chain[0], last = chain.at(-1), m = first.moment;
        if (first.source !== lin.id && last.target !== lin.id) continue;
        // 投影前已有起止记录（含月内短段）时，不用机构存续期覆盖职事边界。
        if (lin.recordedDutyIds.has(first.dutyId) || lin.recordedDutyIds.has(null)) continue;
        const label = first.dutyName || tm.dutyNames[first.dutyId] || String(first.dutyId);
        for (const run of runs) {
          if (run.start > m || run.end < m) continue;
          const start = first.source === lin.id ? run.start : m;
          const end = last.target === lin.id ? run.end : m;
          if (start < end && !duties.some(d => d.label === label && d.start <= start && d.end >= end)) {
            duties.push({label,start,end});
          }
        }
      }
      for (const d of duties) {
        let entry = grouped.find((g) => g.label === d.label);
        if (!entry) {
          entry = { label: d.label, spans: [], outTrs: [], inTrs: [], isTransferOnly: false };
          grouped.push(entry);
        }
        if (d.start != null && d.end != null) {
          for (const r of runs) {
            const a = Math.max(r.start, d.start), b = Math.min(r.end, d.end);
            if (b > a + 1e-6) entry.spans.push({ start: a, end: b, outTrs: [], inTrs: [] });
          }
        } else if (d.entityId != null) {
          for (const s of realSegsOf(lin).filter((sg) => sg.entityId === d.entityId)) {
            const last = entry.spans.at(-1);
            if (last && Math.abs(last.end - s.start) < EPS_T) last.end = Math.max(last.end, s.end);
            else entry.spans.push({ start: s.start, end: s.end, outTrs: [], inTrs: [] });
          }
        } else {
          for (const r of runs) entry.spans.push({ start: r.start, end: r.end, outTrs: [], inTrs: [] });
        }
      }
      const valid = grouped.filter((g) => g.spans.length > 0);
      const rowCap = isSelfTrunk ? baseMax : Math.max(baseMax, allowedTransferLabels ? allowedTransferLabels.size : 0);
      dutyPlanByLin.set(lin.id, {
        baseMax,
        rows: valid.slice(0, rowCap),
        overflow: valid.slice(rowCap).map((g) => g.label),
      });
    }
    for (const tr of tm.transitions) {
      if (tr.shape !== "duty" && tr.shape !== "duty_shared") continue;
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (!u || !v || u.role === "frame" || v.role === "frame" || u.id === v.id) continue;
      const m = tr.moment;
      const uRuns = runIntervalsOf(u), vRuns = runIntervalsOf(v);
      const uRun = uRuns.find((r) => r.start < m - 1e-6 && r.end >= m - 1e-4)
        || uRuns.find((r) => r.start <= m + 1e-4 && r.end > m + 1e-6);
      const vRun = vRuns.find((r) => r.start <= m + 1e-4 && r.end > m + 1e-6)
        || vRuns.find((r) => r.start < m - 1e-6 && r.end >= m - 1e-4);
      if (!uRun || !vRun) continue;
      const uPlan = dutyPlanByLin.get(u.id), vPlan = dutyPlanByLin.get(v.id);
      if (!uPlan || !vPlan) continue;
      const dName = String(tr.dutyName || "").trim();

      let srcRow = null, srcSpan = null;
      if (dName) srcRow = uPlan.rows.find((r) => r.label === dName && r.spans.some((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4));
      else srcRow = uPlan.rows.find((r) => !r.outTrs.length && r.spans.some((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4));
      if (srcRow) {
        srcSpan = srcRow.spans.find((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4) || srcRow.spans[0];
        if (tr.shape === "duty" && srcSpan.start < m - 1e-4 && srcSpan.end > m + 1e-4) srcSpan.end = m;
        srcSpan.outTrs.push(tr);
        srcRow.outTrs.push(tr);
      } else {
        const sEnd = tr.shape === "duty" && uRun.start < m - 1e-4 ? m : uRun.end;
        srcSpan = { start: uRun.start, end: sEnd, outTrs: [tr], inTrs: [] };
        srcRow = { label: dName, spans: [srcSpan], outTrs: [tr], inTrs: [], isTransferOnly: true };
        uPlan.rows.push(srcRow);
        if (dName) uPlan.overflow = uPlan.overflow.filter((lb) => lb !== dName);
      }

      let tgtRow = null, tgtSpan = null;
      if (dName) tgtRow = vPlan.rows.find((r) => r.label === dName && r.spans.some((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4));
      else tgtRow = vPlan.rows.find((r) => !r.inTrs.length && r.spans.some((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4));
      if (tgtRow) {
        tgtSpan = tgtRow.spans.find((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4) || tgtRow.spans[0];
        tgtSpan.inTrs.push(tr);
        tgtRow.inTrs.push(tr);
      } else {
        const tStart = vRun.end > m + 1e-4 ? m : vRun.start;
        tgtSpan = { start: tStart, end: vRun.end, outTrs: [], inTrs: [tr] };
        tgtRow = { label: dName, spans: [tgtSpan], outTrs: [], inTrs: [tr], isTransferOnly: true };
        vPlan.rows.push(tgtRow);
        if (dName) vPlan.overflow = vPlan.overflow.filter((lb) => lb !== dName);
      }
      if (srcRow && tgtRow) dutyLinkBindings.set(tr, { srcRow, srcSpan, tgtRow, tgtSpan });
    }
    for (const ev of tm.ruleEvents || []) {
      if (ev.rule?.kind !== "duty_change" || ev.monthOnly) continue;
      const m = ev.moment;
      for (const row of ev.rows || []) {
        const holderId = row.sourceIds?.[0] ?? row.entityId;
        const u = [...lineages.values()].find((l) => l.members.includes(holderId));
        if (!u || u.role === "frame") continue;
        const uPlan = dutyPlanByLin.get(u.id);
        if (!uPlan) continue;
        const dName = String(
          row.payload?.duty
          || (row.targetIds?.[0] != null ? tm.dutyNames?.[row.targetIds[0]] : "")
          || "",
        ).trim();
        if (!dName) continue;
        const uRun = runIntervalsOf(u).find((r) => m >= r.start - 1e-4 && m <= r.end + 1e-4);
        if (!uRun) continue;
        const existingRow = uPlan.rows.find((r) => r.label === dName);
        if (row.op === "Assign" && m < uRun.end - 1e-4) {
          const isMidStart = m > uRun.start + 1e-4;
          if (existingRow) {
            if (!existingRow.spans.some((sp) => sp.start <= m + 1e-4 && sp.end > m + 1e-4)) {
              existingRow.spans.push({ start: m, end: uRun.end, startDot: isMidStart, outTrs: [], inTrs: [] });
              existingRow.spans.sort((a, b) => a.start - b.start);
            }
          } else if (isMidStart || !uPlan.baseMax) {
            uPlan.rows.push({
              label: dName,
              spans: [{ start: m, end: uRun.end, startDot: isMidStart, outTrs: [], inTrs: [] }],
              outTrs: [],
              inTrs: [],
              isTransferOnly: !uPlan.baseMax,
            });
            uPlan.overflow = uPlan.overflow.filter((lb) => lb !== dName);
          }
        } else if (row.op === "Revoke" && m > uRun.start + 1e-4 && m < uRun.end - 1e-4) {
          if (existingRow) {
            const cov = existingRow.spans.find((sp) => sp.start < m - 1e-4 && sp.end > m + 1e-4 && !sp.outTrs?.length);
            if (cov) { cov.end = m; cov.endStop = true; }
          } else {
            uPlan.rows.push({
              label: dName,
              spans: [{ start: uRun.start, end: m, endStop: true, outTrs: [], inTrs: [] }],
              outTrs: [],
              inTrs: [],
              isTransferOnly: false,
            });
            uPlan.overflow = uPlan.overflow.filter((lb) => lb !== dName);
          }
        }
        const planned = uPlan.rows.find((r) => r.label === dName);
        const start = row.op === "Assign";
        const span = planned?.spans.find((s) => Math.abs((start ? s.start : s.end) - m) < 1e-6);
        if (span) {
          span[start ? "startDot" : "endStop"] = true;
          (span[start ? "startKeys" : "endKeys"] ??= []).push(ev.key);
        }
      }
    }
  }

  const dutyRowsOf = (lin) => (!showDuty || lin.role === "frame" ? 0 : (dutyPlanByLin.get(lin.id)?.rows.length || 0));
  // 职事版仅为 #16、#17 的参与官职预留定位行，不显示整套编制。
  const dutyOffices = new Set((tm.ruleEvents || []).filter(ev => ev.code === 16 || ev.code === 17)
    .flatMap(ev => ev.rows.flatMap(row => row.sourceIds || [])));
  const staffOf = (lin) => lin.role === "frame" ? [] : tm.staff.filter(s =>
    lin.members.includes(s.org) && (showStaff || (showDuty && dutyOffices.has(s.official))));
  const staffRowsOf = (lin) => staffOf(lin).length;
  const titleHOf = (lin) => (lin.role === "root" ? G.ROOT_TITLE_H : lin.role === "frame" ? G.HEAD_H : G.TITLE_H);
  const contentH = new Map();
  for (const lin of lineages.values()) {
    if (lin.role === "frame") { contentH.set(lin.id, G.HEAD_H); continue; }
    const dr = dutyRowsOf(lin), sr = staffRowsOf(lin);
    const body = (dr ? dr * G.DUTY_ROW + 6 : 0) + (sr ? sr * G.STAFF_ROW + 6 : 0);
    contentH.set(lin.id, Math.max(lin.role === "root" ? 30 : 22, titleHOf(lin) + body + 4));
  }

  const { childrenOf, containsFocus, subtreeLineages, siblingPlanByHost, compareLineageOrder } = topo;
  const segAt = (lin, t) => segAtTime(lin, t);
  const shared = tm.sharedFrames || [];
  const jointChildren = new Set(shared.map(p => p.child));
  const jointHosts = new Set(shared.map(p => p.parents[0]));
  const sharedMembers = new Set(shared.flatMap(p => [p.child,...p.parents]));

  // 多宿主原位 Context 排轨：同时支持顶层母框（如三司）与原位撑开的大型二级抽屉框（如盐铁部 16 司）
  const contextPlanByHost = new Map();
  if (tm.focusContext?.active && tm.focusContext.contextByHost?.size) {
    for (const [hostId, hSpec] of tm.focusContext.contextByHost) {
      const hostLin = lineages.get(hostId);
      if (!hostLin || !hSpec?.items?.length) continue;
      const hRuns = runIntervalsOf(hostLin);
      const hSpanPx = hRuns.length
        ? Math.max(180, ...hRuns.map((r) => (x(r.end) - x(r.start)) - 22))
        : Math.max(180, plotRight - plotLeft - 24);
      const hRange = hRuns.length
        ? [Math.min(...hRuns.map((r) => r.start)), Math.max(...hRuns.map((r) => r.end))]
        : tm.range;
      contextPlanByHost.set(hostId, packContextLanes(hSpec.items, {
        hasSubFocus: hSpec.hasSubFocus,
        isSelfFocus: hSpec.isSelfFocus,
        isCompressed: hSpec.isCompressed,
        overviewClusters: hSpec.overviewClusters || null,
        range: hRange,
        availablePx: hSpanPx,
        textWidth: tw,
      }));
    }
  }
  const contextPlan = root ? (contextPlanByHost.get(root.id) || null) : null;

  // 无内部内容的独立色带以双行高起步，析出后各保留一行。只从事件之后收窄，
  // 不把新机构的未来子框、员额或职事高度反向加到母体上。
  const simpleBands = new Set();
  const reducedRuns = new Map();
  for (const lin of lineages.values()) {
    if (lin.role === "frame" || childrenOf.get(lin.id)?.size || (lin === root && contextPlan) || dutyRowsOf(lin) || staffRowsOf(lin)
      || realSegsOf(lin).some(s => s.container != null)) continue;
    simpleBands.add(lin.id);
    contentH.set(lin.id, 2 * G.TITLE_H);
  }
  for (const tr of tm.transitions) {
    if (tr.shape !== "split_out" || tr.source === tr.target) continue;
    const u = lineages.get(tr.source), v = lineages.get(tr.target);
    if (!u || !v || !segAt(u, tr.moment - 1e-4) || !segAt(u, tr.moment + 1e-4)
      || segAt(v, tr.moment - 1e-4) || !segAt(v, tr.moment + 1e-4)
      || compareLineageOrder(v.id, u.id, tr.moment + 1e-4) < 0) continue;
    for (const lin of [u, v]) {
      if (!simpleBands.has(lin.id)) continue;
      const run = runIntervalsOf(lin).find(r => r.start <= tr.moment + EPS_T && r.end > tr.moment + EPS_T);
      if (!run) continue;
      if (!reducedRuns.has(lin.id)) reducedRuns.set(lin.id, []);
      reducedRuns.get(lin.id).push({ start: tr.moment, end: run.end });
    }
  }

  // #5/#8 纯色带以一行标题为最小支流，主端取各支流总厚，不把轨间留白算作带高。
  // 仅调整紧邻事件的连续实存段，不影响同名机构的其他存续期。
  const wholeRuns = new Map();
  for (const {single, split, moment, branches} of wholeTransforms(tm)) {
    const ids = [single, ...branches];
    if (!ids.every(id => simpleBands.has(id))) continue;
    const runs = ids.map(id => runIntervalsOf(lineages.get(id)).find(run =>
      Math.abs(((id === single) === split ? run.end : run.start) - moment) < EPS_T));
    if (!runs.every(Boolean)) continue;
    for (const [index, id] of ids.entries()) {
      if (!wholeRuns.has(id)) wholeRuns.set(id, []);
      const h = (id === single ? branches.size : 1) * G.TITLE_H;
      wholeRuns.get(id).push({...runs[index], h});
    }
  }

  for (const id of sharedMembers) {
    const l = lineages.get(id);
    if (!dutyRowsOf(l) && !staffRowsOf(l)) contentH.set(id, G.HEAD_H);
  }

  // ── 2. 并入吸纳条与顶侧分出预备条。
  const activeMerges = [];
  for (const tr of tm.transitions) {
    if (tr.source === tr.target) continue;
    const u = lineages.get(tr.source), v = lineages.get(tr.target);
    if (!u || !v || v.role === "frame") continue;
    const rule = classifyTransitionPortRule(tr, {
      srcAliveBefore: Boolean(segAt(u, tr.moment - 1e-4)),
      srcAliveAfter: Boolean(segAt(u, tr.moment + 1e-4)),
      tgtAliveBefore: Boolean(segAt(v, tr.moment - 1e-4)),
      tgtAliveAfter: Boolean(segAt(v, tr.moment + 1e-4)),
    });
    if (rule?.portMode !== "merge_into") continue;
    const nextSeg = realSegsOf(u).find((s) => s.start > tr.moment + 1e-4);
    const releaseAt = nextSeg ? nextSeg.start : Infinity;
    const hadInnerAtMerge = [...(childrenOf.get(v.id) || [])].some((k) => {
      const ks = segAt(lineages.get(k), tr.moment - 1e-4);
      return Boolean(ks && ks.container === v.id);
    });
    const vs = segAt(v, tr.moment + 1e-4);
    const fromBelow = (vs && vs.container != null)
      ? true
      : compareLineageOrder(u.id, v.id, tr.moment - 1e-4) >= 0;
    activeMerges.push({
      tr,
      source: u.id,
      target: v.id,
      start: tr.moment,
      end: releaseAt,
      inRim: hadInnerAtMerge,
      fromBelow,
      step: MERGE_RESERVE_STEP,
    });
  }

  // 先建立不依赖母体未来分出条的子树基础高度函数，用于精确求取 #05 新生子机构在 m^+ 的真实带高
  const innerPadBottom = (lin) => jointHosts.has(lin?.id) ? G.OUT_SLOT_GAP : (lin?.role === "frame"
    ? ((lin.frameDepth || 0) === 0 ? G.PAD_IN_L2 : G.PAD_IN_L1)
    : G.PAD_IN_INNER);
  const innerTopPad = (lin) => jointHosts.has(lin?.id) ? G.OUT_SLOT_GAP : (lin?.role === "frame" ? 0 : G.INNER_TOP);
  const hostGap = (lin) => (lin?.role === "frame" ? G.OUT_SLOT_GAP : G.SLOT_GAP);

  // 方案 A · 顶侧等宽析出：仅对排在母体无子框顶侧（!toBelow）的 #04 分出独立机构保留顶侧等高预备条，
  // 绝不向内嵌子框底边叠加未来分出空气层（底侧保持严格因果局部性）。
  const topSplitCandidates = [];
  for (const tr of tm.transitions) {
    if (tr.source === tr.target) continue;
    const u = lineages.get(tr.source), v = lineages.get(tr.target);
    if (!u || !v || u.role === "frame" || v.role === "frame") continue;
    const uBefore = segAt(u, tr.moment - 1e-4), uAfter = segAt(u, tr.moment + 1e-4);
    const vBefore = segAt(v, tr.moment - 1e-4), vAfter = segAt(v, tr.moment + 1e-4);
    const rule = classifyTransitionPortRule(tr, {
      srcAliveBefore: Boolean(uBefore),
      srcAliveAfter: Boolean(uAfter),
      tgtAliveBefore: Boolean(vBefore),
      tgtAliveAfter: Boolean(vAfter),
    });
    if (rule?.portMode !== "split_out") continue;
    if (vAfter.container === u.id || (uBefore.container != null && lineages.get(uBefore.container)?.role !== "frame")) continue;
    const toBelow = compareLineageOrder(v.id, u.id, tr.moment + 1e-4) >= 0;
    if (toBelow) continue;
    const segs = realSegsOf(u);
    let idx = segs.findIndex((s) => s.start <= tr.moment - 1e-6 && s.end >= tr.moment + 1e-6);
    if (idx < 0) idx = segs.findIndex((s) => s.start <= tr.moment + 1e-4 && s.end >= tr.moment - 1e-4);
    if (idx < 0) continue;
    let runStart = segs[idx].start;
    const baseContainer = segs[idx].container ?? null;
    while (idx > 0 && Math.abs(segs[idx - 1].end - segs[idx].start) < EPS_T && (segs[idx - 1].container ?? null) === baseContainer) {
      idx -= 1;
      runStart = segs[idx].start;
    }
    topSplitCandidates.push({
      tr,
      source: u.id,
      target: v.id,
      start: runStart,
      end: tr.moment,
      toBelow: false,
      reserveH: 0,
    });
  }

  const activeSplits = [];
  const topMergeExtraAt = (lin, t) => Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && !m.fromBelow && t > m.start + 1e-6 && t < m.end - 1e-6)
      .reduce((acc, m) => acc + m.step, 0),
  );
  const topSplitExtraAt = (lin, t) => activeSplits
    .filter((s) => s.source === lin.id && !s.toBelow && t > s.start + 1e-6 && t < s.end - 1e-6)
    .reduce((acc, s) => acc + s.reserveH, 0);
  const topExtraAt = (lin, t) => topMergeExtraAt(lin, t) + topSplitExtraAt(lin, t);

  const bodyMergeExtraAt = (lin, t) => Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && m.fromBelow && !m.inRim && t > m.start + 1e-6 && t < m.end - 1e-6)
      .reduce((acc, m) => acc + m.step, 0),
  );
  const bodyExtraAt = (lin, t) => bodyMergeExtraAt(lin, t);

  const rimMergeExtraAt = (lin, t) => Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && m.fromBelow && m.inRim && t > m.start + 1e-6 && t < m.end - 1e-6)
      .reduce((acc, m) => acc + m.step, 0),
  );
  const rimExtraAt = (lin, t) => rimMergeExtraAt(lin, t);

  const hostHasNonGovTopPad = (host) => {
    if (!host || host.role !== "frame" || jointHosts.has(host.id)) return false;
    return [...(childrenOf.get(host.id) || [])].some((kidId) => {
      const kid = lineages.get(kidId);
      return kid && realSegsOf(kid).some((s) => s.container == null && realSegsOf(host).some((hs) => hs.start < s.end + EPS_T && s.start < hs.end + EPS_T));
    });
  };

  let slotPackByHost = new Map();
  const ctxAbovePadOf = (hostId) => {
    const cp = contextPlanByHost.get(hostId);
    if (!cp || !(cp.aboveH > 0)) return 0;
    const hasFocusKids = Boolean(siblingPlanByHost.get(hostId)?.orderedLanes.length);
    return cp.aboveH + (hasFocusKids ? G.SLOT_GAP : 0);
  };
  const slotOffset = (hostId, kidId) => innerTopPad(lineages.get(hostId))
    + ctxAbovePadOf(hostId)
    + (slotPackByHost.get(hostId)?.offsetByKid.get(kidId) || 0);

  const contextOffsetsOfHost = (hostId) => {
    const hostLin = lineages.get(hostId);
    const cp = contextPlanByHost.get(hostId);
    if (!hostLin || !cp) return null;
    const baseTop = innerTopPad(hostLin);
    const abovePad = ctxAbovePadOf(hostId);
    const focusTotal = slotPackByHost.get(hostId)?.total || 0;
    const aboveTopRel = baseTop;
    const belowTopRel = baseTop + abovePad + (focusTotal > 0 ? focusTotal + G.SLOT_GAP : 0);
    const totalInnerBottom = cp.belowH > 0
      ? belowTopRel + cp.belowH
      : (cp.aboveH > 0 ? Math.max(aboveTopRel + cp.aboveH, baseTop + abovePad + focusTotal) : baseTop + focusTotal);
    return { aboveTopRel, belowTopRel, totalInnerBottom, focusTotal };
  };

  const frameRimEnvelopeAt = (lin, t) => {
    const curInner = innerAt(lin, t);
    if (curInner <= 0) return rimExtraAt(lin, t);
    const matchingM = activeMerges.filter((m) => m.target === lin.id && m.fromBelow && m.inRim && (
      (t > m.start + 1e-6 && t < m.end - 1e-6)
      || (Number.isFinite(m.end) && Math.abs(innerAt(lin, (m.start + m.end) / 2) - curInner) < 0.5)
    ));
    return Math.min(24, matchingM.reduce((a, m) => a + m.step, 0));
  };

  function innerAt(lin, t, visiting = new Set()) {
    const kids = childrenOf.get(lin.id);
    const hasCtxHere = Boolean(contextPlanByHost.has(lin.id) && segAt(lin, t));
    if (!kids && !hasCtxHere) return 0;
    let maxBottom = -1;
    const padTop = hostHasNonGovTopPad(lin) ? G.NON_STICK_GAP : 0;
    for (const kid of kids || []) {
      if (visiting.has(kid)) continue;
      const kidLin = lineages.get(kid);
      const seg = segAt(kidLin, t);
      if (!seg || seg.container !== lin.id) continue;
      const envExtra = lin.role === "frame" ? Math.max(0, frameRimEnvelopeAt(kidLin, t) - rimExtraAt(kidLin, t)) : 0;
      const bottom = padTop + slotOffset(lin.id, kid) + heightAt(kidLin, t, visiting) + envExtra;
      maxBottom = Math.max(maxBottom, bottom);
    }
    if (hasCtxHere) {
      const co = contextOffsetsOfHost(lin.id);
      if (co && co.totalInnerBottom > 0) {
        maxBottom = Math.max(maxBottom, padTop + co.totalInnerBottom);
      }
    }
    return maxBottom < 0 ? 0 : maxBottom + innerPadBottom(lin);
  }

  function heightAt(lin, t, visiting = new Set()) {
    if (visiting.has(lin.id)) return contentH.get(lin.id) || G.HEAD_H;
    visiting.add(lin.id);
    const whole = wholeRuns.get(lin.id)?.find(r => t >= r.start && t < r.end);
    const ownH = whole?.h ?? (reducedRuns.get(lin.id)?.some(r => t >= r.start && t < r.end)
      ? G.TITLE_H : (contentH.get(lin.id) || 0));
    const res = ownH + topExtraAt(lin, t) + bodyExtraAt(lin, t) + innerAt(lin, t, visiting) + rimExtraAt(lin, t);
    visiting.delete(lin.id);
    return res;
  }

  const peakExtraOf = (linId) => {
    const mineM = activeMerges.filter((m) => m.target === linId);
    const mExtra = Math.min(24, mineM.filter((m) => !m.inRim).length * MERGE_RESERVE_STEP)
      + Math.min(24, mineM.filter((m) => m.inRim).length * MERGE_RESERVE_STEP);
    return mExtra;
  };

  const rebuildSlotOffsets = () => {
    const maxHeightMemo = new Map();
    const maxHeightOf = (linId, guard = 0) => {
      if (maxHeightMemo.has(linId)) return maxHeightMemo.get(linId);
      const lin = lineages.get(linId);
      const base = (contentH.get(linId) || 0) + peakExtraOf(linId);
      const plan = siblingPlanByHost.get(linId);
      const cp = contextPlanByHost.get(linId);
      const hasHostCtx = Boolean(cp);
      if ((!plan || !plan.orderedLanes.length) && !hasHostCtx || guard > 10) {
        maxHeightMemo.set(linId, base);
        return base;
      }
      const gap = hostGap(lin);
      const lanesList = plan?.orderedLanes || [];
      let acc = 0;
      for (let idx = 0; idx < lanesList.length; idx += 1) {
        const ln = lanesList[idx];
        if (idx > 0) {
          const prev = lanesList[idx - 1];
          const groupSep = (prev.groupKey != null && ln.groupKey != null && prev.groupKey !== ln.groupKey) ? 7 : 0;
          acc += gap + groupSep;
        }
        let lh = 0;
        for (const k of ln.kids) lh = Math.max(lh, maxHeightOf(k, guard + 1));
        acc += lh;
      }
      const focusPart = acc;
      const abovePad = ctxAbovePadOf(linId);
      const ctxPart = hasHostCtx
        ? abovePad + focusPart + (cp.belowH > 0 ? (focusPart > 0 ? G.SLOT_GAP : 0) + cp.belowH : 0)
        : focusPart;
      const total = base + (ctxPart > 0 ? innerTopPad(lin) + ctxPart + innerPadBottom(lin) : 0);
      maxHeightMemo.set(linId, total);
      return total;
    };

    const nextMap = new Map();
    for (const [hostId, plan] of siblingPlanByHost) {
      const hostLin = lineages.get(hostId);
      const gap = hostGap(hostLin);
      const offsetByKid = new Map();
      let acc = 0;
      const lanesList = plan.orderedLanes;
      for (let idx = 0; idx < lanesList.length; idx += 1) {
        const ln = lanesList[idx];
        if (idx > 0) {
          const prev = lanesList[idx - 1];
          const groupSep = (prev.groupKey != null && ln.groupKey != null && prev.groupKey !== ln.groupKey) ? 7 : 0;
          acc += gap + groupSep;
        }
        let lh = 0;
        for (const k of ln.kids) {
          offsetByKid.set(k, acc);
          lh = Math.max(lh, maxHeightOf(k));
        }
        acc += lh;
      }
      nextMap.set(hostId, { offsetByKid, total: acc });
    }
    slotPackByHost = nextMap;
  };

  rebuildSlotOffsets();
  if (topSplitCandidates.length) {
    topSplitCandidates.sort((a, b) => b.end - a.end);
    for (const sc of topSplitCandidates) {
      const tgtLin = lineages.get(sc.target);
      sc.reserveH = heightAt(tgtLin, sc.end + 1e-4);
      activeSplits.push(sc);
    }
    rebuildSlotOffsets();
  }

  // ── 3. 全局稳态断点序列 breaks 与顶层紧凑打包定位 posAt
  const breakSet = new Set([r0, r1]);
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) { breakSet.add(seg.start); breakSet.add(seg.end); }
  }
  for (const tr of tm.transitions) breakSet.add(tr.moment);
  for (const m of activeMerges) { breakSet.add(m.start); if (Number.isFinite(m.end)) breakSet.add(m.end); }
  for (const s of activeSplits) { breakSet.add(s.start); breakSet.add(s.end); }
  const rawBreaks = [...breakSet].filter((t) => t >= r0 - 1e-9 && t <= r1 + 1e-9).sort((a, b) => a - b);
  const breaks = [];
  for (const t of rawBreaks) {
    if (!breaks.length || t - breaks.at(-1) > 1e-5) breaks.push(t);
  }
  const sampleTimes = [];
  for (let i = 0; i < breaks.length - 1; i += 1) sampleTimes.push((breaks[i] + breaks[i + 1]) / 2);

  const topMaxH = (lin) => {
    let mh = contentH.get(lin.id) || 0;
    for (const t of sampleTimes) {
      const seg = segAt(lin, t);
      if (seg && seg.container == null) mh = Math.max(mh, heightAt(lin, t));
    }
    return mh;
  };

  const orderedTopLanes = topo.orderedPureTopLanes.map((ln) => ({
    ...ln,
    h: Math.max(0, ...ln.lins.map((l) => topMaxH(l))),
  }));

  const topSlotY = new Map();
  const topBoxes = [];
  const collidesTopBox = (t0, t1, y0, y1) => topBoxes.some(([bt0, bt1, by0, by1]) => t0 < bt1 - EPS_T && bt0 < t1 - EPS_T && y0 < by1 + 3 && y1 > by0 - 3);
  const alignedChildrenOf = new Map();

  const peakTopReserveOf = (linId) => {
    let pk = 0;
    for (const t of sampleTimes) {
      const lin = lineages.get(linId);
      if (lin && segAt(lin, t)?.container == null) pk = Math.max(pk, topExtraAt(lin, t));
    }
    return pk;
  };

  const compactOrderedLanes = (orderedList) => {
    const placed = [];
    const slicePairsOf = (lin) => {
      const pairs = [];
      for (const seg of realSegsOf(lin).filter((s) => s.container == null)) {
        const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
        const pts = [seg.start, ...cuts, seg.end];
        for (let i = 0; i < pts.length - 1; i += 1) {
          const mid = (pts[i] + pts[i + 1]) / 2;
          const te = topExtraAt(lin, mid);
          pairs.push([pts[i], pts[i + 1], heightAt(lin, mid) - te, -te]);
        }
      }
      for (const stub of lin.segments.filter((s) => s.stub)) {
        pairs.push([stub.start - 2, stub.start, G.HEAD_H, 0]);
      }
      for (const cid of alignedChildrenOf.get(lin.id) || []) {
        const cLin = lineages.get(cid);
        if (!cLin) continue;
        for (const seg of realSegsOf(cLin).filter((s) => s.container == null)) {
          const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
          const pts = [seg.start, ...cuts, seg.end];
          for (let i = 0; i < pts.length - 1; i += 1) {
            const mid = (pts[i] + pts[i + 1]) / 2;
            const te = topExtraAt(cLin, mid);
            const relOff = (topSlotY.get(cid) ?? 0) - (topSlotY.get(lin.id) ?? 0) - te;
            pairs.push([pts[i], pts[i + 1], relOff + heightAt(cLin, mid), relOff]);
          }
        }
      }
      return pairs;
    };

    for (let r = 0; r < orderedList.length; r += 1) {
      const ln = orderedList[r];
      const maxTopRes = Math.max(0, ...ln.lins.map((l) => peakTopReserveOf(l.id)));
      let laneY = topY + maxTopRes;
      const linSlices = new Map();
      for (const lin of ln.lins) {
        const slices = slicePairsOf(lin);
        linSlices.set(lin.id, slices);
        for (const [ta, tb, , relOff = 0] of slices) {
          for (const [pa, pb, , py1] of placed) {
            if (ta < pb - EPS_T && pa < tb - EPS_T) {
              laneY = Math.max(laneY, py1 + G.OUT_SLOT_GAP - relOff);
            }
          }
        }
      }
      for (const lin of ln.lins) {
        const oldY = topSlotY.get(lin.id);
        topSlotY.set(lin.id, laneY);
        if (oldY != null && Math.abs(laneY - oldY) > 0.01) {
          for (const cid of alignedChildrenOf.get(lin.id) || []) {
            if (topSlotY.has(cid)) topSlotY.set(cid, topSlotY.get(cid) + (laneY - oldY));
          }
        }
        for (const [ta, tb, sh, relOff = 0] of linSlices.get(lin.id) || []) {
          placed.push([ta, tb, laneY + relOff, laneY + sh]);
        }
      }
    }
  };

  let curTopY = topY;
  for (const ln of orderedTopLanes) {
    const yLane = curTopY + Math.max(0, ...ln.lins.map((l) => peakTopReserveOf(l.id)));
    for (const lin of ln.lins) topSlotY.set(lin.id, yLane);
    curTopY += ln.h + G.OUT_SLOT_GAP;
  }
  compactOrderedLanes(orderedTopLanes);
  for (const lin of orderedTopLanes.flatMap((ln) => ln.lins)) {
    const yLane = topSlotY.get(lin.id) ?? topY;
    for (const seg of realSegsOf(lin)) {
      const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
      const pts = [seg.start, ...cuts, seg.end];
      for (let i = 0; i < pts.length - 1; i += 1) {
        const mid = (pts[i] + pts[i + 1]) / 2;
        const te = topExtraAt(lin, mid);
        topBoxes.push([pts[i], pts[i + 1], yLane - te, yLane - te + heightAt(lin, mid)]);
      }
    }
    for (const stub of lin.segments.filter((s) => s.stub)) {
      topBoxes.push([stub.start - 2, stub.start, yLane, yLane + G.HEAD_H]);
    }
  }

  const memo = new Map();
  const edgeRows = new Map();
  const posAt = (lin, t, visiting = new Set()) => {
    const key = `${lin.id}@${t.toFixed(5)}`;
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(lin.id)) return { y: topSlotY.get(lin.id) ?? topY, h: contentH.get(lin.id) || G.HEAD_H, topExtra: 0 };
    visiting.add(lin.id);
    const seg = segAt(lin, t);
    const host = seg?.container != null ? lineages.get(seg.container) : null;
    const te = topExtraAt(lin, t);
    let y;
    if (host && host !== lin && segAt(host, t)) {
      const hp = posAt(host, t, visiting);
      const padTop = hostHasNonGovTopPad(host) ? G.NON_STICK_GAP : 0;
      y = hp.y + (hp.topExtra || 0) + (contentH.get(host.id) || 0) + bodyExtraAt(host, t) + padTop + slotOffset(host.id, lin.id);
    } else {
      y = (topSlotY.get(lin.id) ?? topY) - te;
    }
    const h = heightAt(lin, t);
    visiting.delete(lin.id);
    const result = edgeRows.has(seg)
      ? { y: edgeRows.get(seg), h, topExtra: te, unframed: true }
      : { y, h, topExtra: te };
    memo.set(key, result);
    return result;
  };

  const extraLanes = [];
  for (const lin of topo.topMixed) {
    const [a, b] = topo.topExtent(lin);
    const h = topMaxH(lin);
    const topSegs = realSegsOf(lin).filter((s) => s.container == null);
    const segDistToTop = (ns) => Math.min(
      ...topSegs.map((ts) => Math.max(0, ts.start - ns.end, ns.start - ts.end)),
    );
    const nestedSegs = realSegsOf(lin)
      .filter((s) => s.container != null && lineages.has(s.container))
      .sort((s1, s2) => segDistToTop(s1) - segDistToTop(s2));
    let aligned = false;
    for (const nestedSeg of nestedSegs) {
      const host = lineages.get(nestedSeg.container);
      if (!host || (host.role !== "frame" && !jointChildren.has(lin.id))) continue;
      const targetMid = (nestedSeg.start + nestedSeg.end) / 2;
      const candBaseY = posAt(lin, targetMid).y + topExtraAt(lin, targetMid);
      const buildPiecesAt = (baseY) => topSegs.flatMap((s) => {
        const cuts = breaks.filter((t) => t > s.start + 1e-6 && t < s.end - 1e-6);
        const pts = [s.start, ...cuts, s.end];
        const out = [];
        for (let i = 0; i < pts.length - 1; i += 1) {
          const mid = (pts[i] + pts[i + 1]) / 2;
          const te = topExtraAt(lin, mid);
          out.push([pts[i], pts[i + 1], baseY - te, baseY - te + heightAt(lin, mid), te]);
        }
        return out;
      });
      let resolvedBaseY = candBaseY;
      let segPieces = buildPiecesAt(resolvedBaseY);
      let clash = segPieces.some(([t0, t1, y0, y1]) => collidesTopBox(t0, t1, y0, y1) || y0 < topY - 0.5);
      if (clash) {
        // 若仅与紧邻上方的祖先框底缘轻度重叠（如上级框短暂停摆复设产生半步错位），顺势下移至刚好避开底缘，避免跌落到底部备用槽
        let nudgedY = candBaseY;
        for (let iter = 0; iter < 6; iter += 1) {
          let nextY = nudgedY;
          for (const [t0, t1, y0, y1, te] of buildPiecesAt(nudgedY)) {
            if (y0 < topY - 0.5) nextY = Math.max(nextY, topY + te);
            for (const [a0, a1, ay0, ay1] of topBoxes) {
              if (t0 < a1 - EPS_T && a0 < t1 - EPS_T && y0 < ay1 + G.OUT_SLOT_GAP - 0.5 && ay0 < y1 + G.OUT_SLOT_GAP - 0.5) {
                nextY = Math.max(nextY, ay1 + G.OUT_SLOT_GAP + te);
              }
            }
          }
          if (nextY <= nudgedY + 0.01) break;
          nudgedY = nextY;
        }
        const nudgedPieces = buildPiecesAt(nudgedY);
        const nudgedClash = nudgedPieces.some(([t0, t1, y0, y1]) => collidesTopBox(t0, t1, y0, y1) || y0 < topY - 0.5);
        if (!nudgedClash && nudgedY - candBaseY <= Math.max(80, G.HEAD_H * 3 + G.OUT_SLOT_GAP * 2)) {
          resolvedBaseY = nudgedY;
          segPieces = nudgedPieces;
          clash = false;
        }
      }
      if (!clash) {
        topSlotY.set(lin.id, resolvedBaseY);
        // 挂载到顶层祖先框下，使后续 compactOrderedLanes 位移或碰撞预留能同步生效
        let rootHostId = host.id;
        const seenAnc = new Set([rootHostId]);
        while (true) {
          const ancLin = lineages.get(rootHostId);
          const ancSeg = ancLin ? segAt(ancLin, targetMid) : null;
          if (!ancSeg || ancSeg.container == null || !lineages.has(ancSeg.container) || seenAnc.has(ancSeg.container)) break;
          rootHostId = ancSeg.container;
          seenAnc.add(rootHostId);
        }
        if (!alignedChildrenOf.has(rootHostId)) alignedChildrenOf.set(rootHostId, []);
        alignedChildrenOf.get(rootHostId).push(lin.id);
        memo.clear();
        for (const [t0, t1, y0, y1] of segPieces) topBoxes.push([t0, t1, y0, y1]);
        aligned = true;
        break;
      }
    }
    if (aligned) continue;
    let lane = extraLanes.findIndex((ln) => ln.items.every(([p, q]) => b < p - 10 || a > q + 10));
    if (lane < 0) { lane = extraLanes.length; extraLanes.push({ items: [], spans: [], h: 0, lins: [], isFocus: false }); }
    extraLanes[lane].items.push([a, b]);
    extraLanes[lane].spans.push(...topSegs);
    extraLanes[lane].h = Math.max(extraLanes[lane].h, h);
    extraLanes[lane].lins.push(lin);
  }

  if (extraLanes.length) {
    const combined = [...orderedTopLanes, ...extraLanes];
    const combMembers = combined.map((ln) => {
      const set = new Set();
      for (const l of ln.lins) for (const id of subtreeLineages(l.id)) set.add(id);
      return set;
    });
    const combLaneByLin = new Map();
    combined.forEach((ln, idx) => { for (const l of ln.lins) combLaneByLin.set(l.id, idx); });
    const combLaneAt = (linId, t) => {
      let cur = linId;
      const seen = new Set();
      while (cur != null && !seen.has(cur)) {
        if (combLaneByLin.has(cur)) return combLaneByLin.get(cur);
        seen.add(cur);
        const lin = lineages.get(cur);
        const seg = lin ? (segAt(lin, t) || segAt(lin, t + 2e-4) || segAt(lin, t - 2e-4)) : null;
        cur = (seg?.container != null && seg.container !== cur && lineages.has(seg.container)) ? seg.container : null;
      }
      return null;
    };
    const combPerm = optimizeLaneOrder({
      lanes: combined,
      memberIdsList: combMembers,
      laneOfAt: combLaneAt,
      subRankOf: (linId, _laneIdx, dir, tr) => topo.innerRelativeRank(linId, dir, tr),
      transitions: tm.transitions,
      releaseEdges: topo.releaseEdges,
      reparentEdges: topo.reparentEdges,
      pinFirst: false,
    });
    compactOrderedLanes(combPerm.map((idx) => combined[idx]));
    memo.clear();
  }

  // 将「方案 A · 顶侧等宽析出」目标就近贴靠在其母体所在顶层框的上缘，避免上方大块空白导致长竖向牵引带
  if (topo.topPeelHostOf?.size) {
    for (const [vId, { hostTopId, moment }] of topo.topPeelHostOf) {
      const vLin = lineages.get(vId);
      const hLin = lineages.get(hostTopId);
      if (!vLin || !hLin || !topSlotY.has(vId)) continue;
      const vSegs = realSegsOf(vLin);
      if (!vSegs.length) continue;
      const curY = topSlotY.get(vId);
      const vH = topMaxH(vLin);
      const hPos = posAt(hLin, moment - 1e-4);
      const targetDockY = hPos.y - G.OUT_SLOT_GAP - vH;
      if (targetDockY <= curY + 1) continue;
      const vMinT = Math.min(...vSegs.map((s) => s.start));
      const vMaxT = Math.max(...vSegs.map((s) => s.end));
      let clash = false;
      for (const other of lineages.values()) {
        if (other.id === vId || other.id === hostTopId) continue;
        for (const os of realSegsOf(other)) {
          if (os.container != null) continue;
          if (os.start >= vMaxT - EPS_T || os.end <= vMinT + EPS_T) continue;
          const mid = (Math.max(os.start, vMinT) + Math.min(os.end, vMaxT)) / 2;
          const op = posAt(other, mid);
          if (targetDockY < op.y + op.h + G.OUT_SLOT_GAP - 0.5 && op.y < targetDockY + vH + G.OUT_SLOT_GAP - 0.5) {
            clash = true;
            break;
          }
        }
        if (clash) break;
      }
      if (!clash) {
        topSlotY.set(vId, targetDockY);
        memo.clear();
      }
    }
  }

  // 划入/脱离时，让独立段与嵌入段错开一行。若会跨越别的顶层轨，保留原位。
  for (const lin of topo.topMixed) {
    const base = topSlotY.get(lin.id);
    if (base == null || jointChildren.has(lin.id)) continue;
    const free = sampleTimes.filter(t => segAt(lin, t)?.container === null);
    if (!free.length) continue;
    let target = base;
    for (const t of sampleTimes) {
      const parent = segAt(lin, t)?.container;
      if (parent == null) continue;
      const host = lineages.get(parent);
      if (!host || !free.some(s => segAt(host, s))) continue;
      const p = posAt(lin, t);
      target = Math.max(target, p.y + p.h + G.OUT_SLOT_GAP);
    }
    if (target === base) continue;
    const blocked = free.some(t => {
      const p = posAt(lin, t);
      return [...lineages.values()].some(other => {
        const s = segAt(other, t);
        if (other === lin || !s || s.container != null) return false;
        const q = posAt(other, t);
        return q.y >= p.y && q.y < p.y + p.h + target - base + G.OUT_SLOT_GAP;
      });
    });
    if (!blocked) {
      topSlotY.set(lin.id, target);
      memo.clear();
    }
  }
  centerTransforms({ tm, topSlotY, sampleTimes, posAt, segAt, memo, topY, gap: G.OUT_SLOT_GAP });

  // 改置的纪年和父框的记载边界可能不齐。未载隶属的端段沿用相邻行，
  // 但保持 container 为空；明确划入、脱离或改隶不能按此处理。
  for (const lin of topo.topMixed) {
    if (childrenOf.get(lin.id)?.size) continue;
    const segs = realSegsOf(lin);
    for (const [i,s] of segs.entries()) {
      if (s.container != null) continue;
      const prev = segs[i-1], next = segs[i+1];
      const hasPrev = prev && Math.abs(prev.end-s.start) < EPS_T;
      const hasNext = next && Math.abs(next.start-s.end) < EPS_T;
      if (!!hasPrev === !!hasNext) continue;
      const inner = hasNext ? next : prev;
      if (inner.container == null || inner.entityId !== s.entityId) continue;
      const joint = hasNext ? s.end : s.start;
      const edge = hasNext ? s.start : s.end;
      if (tm.ruleEvents?.some(e => e.code >= 10 && e.code <= 13 && Math.abs(e.moment-joint) < EPS_T
        && e.rows.some(row => row.targetIds?.includes(s.entityId)))) continue;
      const linked = tm.transitions.some(tr => tr.shape === "reorganize"
        && (hasNext ? tr.target : tr.source) === lin.id && Math.abs(tr.moment-edge) < EPS_T);
      const missingHost = s.rawContainers?.includes(inner.container);
      if (!linked || (!missingHost && !(hasNext ? s.endUncertain : s.startUncertain))) continue;
      const tIn = joint + (hasNext ? 1 : -1) * Math.min(1e-4, (inner.end-inner.start)/2);
      const target = posAt(lin,tIn);
      const ancestors = new Set();
      let parent = lineages.get(inner.container);
      while (parent && !ancestors.has(parent)) {
        ancestors.add(parent);
        parent = lineages.get(segAt(parent,tIn)?.container);
      }
      const safe = sampleTimes.filter(t => t >= s.start && t < s.end).every(t => {
        if (segAt(lineages.get(inner.container),t)) return false;
        const end = target.y + posAt(lin,t).h;
        for (const other of lineages.values()) {
          if (other === lin || !segAt(other,t)) continue;
          const p = posAt(other,t);
          if (p.y >= end+1 || p.y+p.h <= target.y-1) continue;
          if (other.role === "frame" && ancestors.has(other)
            && target.y >= p.y + contentH.get(other.id) && end <= p.y+p.h) continue;
          return false;
        }
        return true;
      });
      if (safe) {
        edgeRows.set(s, target.y);
        memo.clear();
      }
    }
  }
  let mainBottom = topY;
  for (const t of sampleTimes) {
    for (const lin of lineages.values()) {
      if (segAt(lin, t)) { const p = posAt(lin, t); mainBottom = Math.max(mainBottom, p.y + p.h); }
    }
  }
  const rootInsideY = root && sampleTimes.length
    ? (realSegsOf(root).length ? posAt(root, (realSegsOf(root)[0].start + realSegsOf(root)[0].end) / 2).y : topY)
    : topY;

  return {
    root,
    frames,
    D,
    showDuty,
    showStaff,
    xrayBarY,
    topY,
    supCards,
    dutyPlanByLin,
    dutyLinkBindings,
    dutyRowsOf,
    staffOf,
    staffRowsOf,
    titleHOf,
    contentH,
    activeMerges,
    activeSplits,
    topExtraAt,
    bodyExtraAt,
    rimExtraAt,
    slotOffset,
    heightAt,
    posAt,
    segAt,
    breaks,
    sampleTimes,
    mainBottom,
    rootInsideY,
    contextPlan,
    contextOffsets: root ? contextOffsetsOfHost(root.id) : null,
    contextPlanByHost,
    contextOffsetsByHost: new Map([...contextPlanByHost.keys()].map((hid) => [hid, contextOffsetsOfHost(hid)])),
  };
}
