/**
 * 机构沿革单体详图 · 第 ③ 层：稳态时间片 + 膨胀交界缝统一几何布局器。
 *
 * 严格遵循三层清晰建模与 2026.11.24 方案 B 规范：
 * 1. 稳态片内只看状态四元组 S(L, I_k) = (life, name, parent, content)：
 *    - 机构高度仅由「自身内容 + 当前内嵌下属 + 方案 B 逐层留白（内 8 / 中 12 / 外 14px）」决定；
 *    - 跨轨 Flow 绝不篡改目标机构后续高度（零突兀台阶、零断头悬崖）；
 * 2. 所有分界时刻 t_k 共享唯一单调交界缝 [x_k^-, x_k^+]：
 *    - 缝内上下边统一采用两端水平相切的三次 Hermite 贝塞尔曲线；
 *    - 未变机构自动退化为连续通长直线；
 *    - 由 Bernstein 多项式凸组合保序性严格保证外框、主带、内嵌子带在缝内 100% 同心不穿模；
 * 3. 非隶属零粘连：未统辖前身段与主带保持纯纸底间隙，不同上级交替时在交界缝断开留白；
 * 4. 改名采用顶边骑缝「改名」圆角微徽 + 轻柔暖灰细虚线界缝；原地暂罢复设采用 | 留空 ||，暂并后析回采用实流敞口衔接（不画双细虚线桥）。
 */
import { EPS_T } from "./track_model.js";
import { placeRuleMarks } from "./rule_marks.js";

export const GEO = {
  RULER_TOP: 16,
  RULER_H: 30,
  HEAD_H: 22,
  PAD_IN_INNER: 8,   // 方案 B 内层底边留白 8px
  PAD_IN_L1: 12,     // 方案 B 中层外框底边留白 12px
  PAD_IN_L2: 14,     // 方案 B 外层外框底边留白 14px
  P3_HEAD: 18,       // 关联机构外部上级 p_3 套框顶栏高 18px
  P3_PAD: 6,         // 关联机构外部上级 p_3 套框底边留白 6px
  NON_STICK_GAP: 6,  // 非隶属零粘连纸底间隙
  COSTART_INDENT: 8, // 方案 B 共起点左缩进 8px
  ROOT_TITLE_H: 22,
  TITLE_H: 18,
  DUTY_ROW: 13,
  STAFF_ROW: 15,
  INNER_TOP: 3,
  SLOT_GAP: 6,
  OUT_GAP: 26,
  OUT_SLOT_GAP: 12,
  BEND_W: 36,
  CARD_H: 20,
  CALLOUT_ROW: 16,
  LEGEND_H: 22,
};

const ROOT_DUTY_MAX = 6;
const OTHER_DUTY_MAX = 2;
const STAFF_MAX = 12;
const MERGE_STEP = 12; // fig05 #10 并入既有机构：每吸纳一个处于并入态的机构加厚 12px

/** 两端水平相切三次贝塞尔曲线（Hermite 插值）。 */
const sCurve = (xa, ya, xb, yb) => {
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

export function layoutTrackModel(tm, { x, plotLeft, plotRight, channel = "duty", textWidth, xray = false }) {
  const G = GEO;
  const tw = textWidth || ((s, size) => String(s).length * size);
  const [r0, r1] = tm.range;
  const lineages = tm.lineages;
  const root = tm.rootLineageId != null ? lineages.get(tm.rootLineageId) : null;
  const frames = [...lineages.values()].filter((lin) => lin.role === "frame" && lin.level > 0).sort((a, b) => b.level - a.level);
  const D = frames.length ? Math.max(...frames.map((f) => f.level)) : 0;
  const showDuty = channel === "duty" || channel === "both";
  const showStaff = channel === "staff" || channel === "both";

  // ── 顶部隶属时间未载的上级卡片（模型透视开启时预留顶部切片解剖条高度）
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

  // ── 1. 各谱系职事脉线规划（含常设存留脉线与 #20 跨带移交/共掌脉线）及自身内容高度 contentH
  const realSegs = (lin) => lin.segments.filter((s) => !s.stub);
  const runIntervalsOf = (lin) => {
    const out = [];
    for (const s of realSegs(lin)) {
      const last = out.at(-1);
      if (last && Math.abs(last.end - s.start) < EPS_T) last.end = Math.max(last.end, s.end);
      else out.push({ start: s.start, end: s.end });
    }
    return out;
  };
  const dutyPlanByLin = new Map();
  const dutyLinkBindings = new Map();
  if (showDuty) {
    for (const lin of lineages.values()) {
      if (lin.role === "frame") continue;
      const baseMax = lin.role === "root" ? ROOT_DUTY_MAX : OTHER_DUTY_MAX;
      const runs = runIntervalsOf(lin);
      const grouped = [];
      for (const d of lin.duties) {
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
          for (const s of realSegs(lin).filter((sg) => sg.entityId === d.entityId)) {
            const last = entry.spans.at(-1);
            if (last && Math.abs(last.end - s.start) < EPS_T) last.end = Math.max(last.end, s.end);
            else entry.spans.push({ start: s.start, end: s.end, outTrs: [], inTrs: [] });
          }
        } else {
          for (const r of runs) entry.spans.push({ start: r.start, end: r.end, outTrs: [], inTrs: [] });
        }
      }
      const valid = grouped.filter((g) => g.spans.length > 0);
      dutyPlanByLin.set(lin.id, {
        baseMax,
        rows: valid.slice(0, baseMax),
        overflow: valid.slice(baseMax).map((g) => g.label),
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
      if (dName) {
        srcRow = uPlan.rows.find((r) => r.label === dName && r.spans.some((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4));
      } else {
        srcRow = uPlan.rows.find((r) => !r.outTrs.length && r.spans.some((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4));
      }
      if (srcRow) {
        srcSpan = srcRow.spans.find((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4) || srcRow.spans[0];
        if (tr.shape === "duty" && srcSpan.start < m - 1e-4 && srcSpan.end > m + 1e-4) {
          srcSpan.end = m;
        }
        srcSpan.outTrs.push(tr);
        srcRow.outTrs.push(tr);
      } else if (uPlan.rows.length < uPlan.baseMax + 4) {
        const sEnd = tr.shape === "duty" && uRun.start < m - 1e-4 ? m : uRun.end;
        srcSpan = { start: uRun.start, end: sEnd, outTrs: [tr], inTrs: [] };
        srcRow = { label: dName, spans: [srcSpan], outTrs: [tr], inTrs: [], isTransferOnly: true };
        uPlan.rows.push(srcRow);
        if (dName) uPlan.overflow = uPlan.overflow.filter((lb) => lb !== dName);
      } else {
        srcRow = uPlan.rows.at(-1);
        srcSpan = srcRow?.spans.find((sp) => sp.start < m + 1e-4 && sp.end >= m - 1e-4) || srcRow?.spans.at(-1);
        if (srcRow && srcSpan) { srcSpan.outTrs.push(tr); srcRow.outTrs.push(tr); }
      }

      let tgtRow = null, tgtSpan = null;
      if (dName) {
        tgtRow = vPlan.rows.find((r) => r.label === dName && r.spans.some((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4));
      } else {
        tgtRow = vPlan.rows.find((r) => !r.inTrs.length && r.spans.some((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4));
      }
      if (tgtRow) {
        tgtSpan = tgtRow.spans.find((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4) || tgtRow.spans[0];
        tgtSpan.inTrs.push(tr);
        tgtRow.inTrs.push(tr);
      } else if (vPlan.rows.length < vPlan.baseMax + 4) {
        const tStart = vRun.end > m + 1e-4 ? m : vRun.start;
        tgtSpan = { start: tStart, end: vRun.end, outTrs: [], inTrs: [tr] };
        tgtRow = { label: dName, spans: [tgtSpan], outTrs: [], inTrs: [tr], isTransferOnly: true };
        vPlan.rows.push(tgtRow);
        if (dName) vPlan.overflow = vPlan.overflow.filter((lb) => lb !== dName);
      } else {
        tgtRow = vPlan.rows.at(-1);
        tgtSpan = tgtRow?.spans.find((sp) => sp.end > m - 1e-4 && sp.start <= m + 1e-4) || tgtRow?.spans[0];
        if (tgtRow && tgtSpan) { tgtSpan.inTrs.push(tr); tgtRow.inTrs.push(tr); }
      }
      if (srcRow && tgtRow) dutyLinkBindings.set(tr, { srcRow, srcSpan, tgtRow, tgtSpan });
    }
    // #19 机构职事增减（Assign 圆点起线增掌/恢复 · Revoke 短红杠截断罢掌）：与同脉线行无缝合并（如 1126.1 御药院恢复供御汤药、供御衣）
    for (const ev of tm.ruleEvents || []) {
      if (ev.rule?.kind !== "duty_change") continue;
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
          } else if (isMidStart && uPlan.rows.length < uPlan.baseMax + 4) {
            uPlan.rows.push({
              label: dName,
              spans: [{ start: m, end: uRun.end, startDot: true, outTrs: [], inTrs: [] }],
              outTrs: [],
              inTrs: [],
              isTransferOnly: false,
            });
            uPlan.overflow = uPlan.overflow.filter((lb) => lb !== dName);
          }
        } else if (row.op === "Revoke" && m > uRun.start + 1e-4 && m < uRun.end - 1e-4) {
          if (existingRow) {
            const cov = existingRow.spans.find((sp) => sp.start < m - 1e-4 && sp.end > m + 1e-4 && !sp.outTrs?.length);
            if (cov) { cov.end = m; cov.endStop = true; }
          } else if (uPlan.rows.length < uPlan.baseMax + 4) {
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
      }
    }
  }

  const dutyRowsOf = (lin) => (!showDuty || lin.role === "frame" ? 0 : (dutyPlanByLin.get(lin.id)?.rows.length || 0));
  const staffOf = (lin) => (!showStaff || lin.role === "frame" ? [] : tm.staff.filter((s) => lin.members.includes(s.org)));
  const staffRowsOf = (lin) => Math.min(STAFF_MAX, staffOf(lin).length);
  const titleHOf = (lin) => (lin.role === "root" ? G.ROOT_TITLE_H : lin.role === "frame" ? G.HEAD_H : G.TITLE_H);
  const contentH = new Map();
  for (const lin of lineages.values()) {
    if (lin.role === "frame") { contentH.set(lin.id, G.HEAD_H); continue; }
    const dr = dutyRowsOf(lin), sr = staffRowsOf(lin);
    const body = (dr ? dr * G.DUTY_ROW + 6 : 0) + (sr ? sr * G.STAFF_ROW + 6 : 0);
    contentH.set(lin.id, Math.max(lin.role === "root" ? 30 : 22, titleHOf(lin) + body + 4));
  }

  // ── 2. 统一递归隶属森林与兄弟子槽打包（焦点机构 v_1、下属 c_1、关联 v_2、各级上级完全同构）
  const childrenOf = new Map();
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) {
      if (seg.stub || seg.container == null || seg.container === lin.id) continue;
      if (!lineages.has(seg.container)) continue;
      if (!childrenOf.has(seg.container)) childrenOf.set(seg.container, new Set());
      childrenOf.get(seg.container).add(lin.id);
    }
  }
  const segAt = (lin, t) => realSegs(lin).find((s) => s.start <= t + 1e-7 && t <= s.end - 1e-7) || null;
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

  // ── 2b. #10 并入既有机构吸纳厚度（永久并入永久加厚；暂并后复置则在复置时刻退回；支持上下双向实色同体融合）
  const activeMerges = [];
  for (const tr of tm.transitions) {
    if ((tr.shape !== "merge_into" && tr.shape !== "merge_synth") || tr.source === tr.target) continue;
    const u = lineages.get(tr.source);
    const v = lineages.get(tr.target);
    if (!u || !v || v.role === "frame") continue;
    if (!segAt(u, tr.moment - 1e-4) || segAt(u, tr.moment + 1e-4)) continue;
    if (!segAt(v, tr.moment - 1e-4) || !segAt(v, tr.moment + 1e-4)) continue;
    const nextSeg = realSegs(u).find((s) => s.start > tr.moment + 1e-4);
    const releaseAt = nextSeg ? nextSeg.start : Infinity;
    const hadInnerAtMerge = [...(childrenOf.get(v.id) || [])].some((k) => {
      const ks = segAt(lineages.get(k), tr.moment - 1e-4);
      return Boolean(ks && ks.container === v.id);
    });
    activeMerges.push({ tr, source: u.id, target: v.id, start: tr.moment, end: releaseAt, inRim: hadInnerAtMerge, fromBelow: true });
  }
  // ── 2c. #05 分出独立机构不再从未来事件倒推虚垫母体高度，保持母体每段高度严格由当前自身内容与当前下属决定
  let topMergeDirectionResolved = false;
  const topExtraAt = (lin, t) => (!topMergeDirectionResolved ? 0 : Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && !m.fromBelow && t > m.start + 1e-6 && t < m.end - 1e-6).length * MERGE_STEP,
  ));
  const bodyExtraAt = (lin, t) => Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && (!topMergeDirectionResolved || m.fromBelow) && !m.inRim && t > m.start + 1e-6 && t < m.end - 1e-6).length * MERGE_STEP,
  );
  const rimExtraAt = (lin, t) => Math.min(24,
    activeMerges.filter((m) => m.target === lin.id && (!topMergeDirectionResolved || m.fromBelow) && m.inRim && t > m.start + 1e-6 && t < m.end - 1e-6).length * MERGE_STEP,
  );
  // 外层上级框对短期暂并取包络：若宿主在同一内嵌周期内有短期暂并（end < Infinity），外框底边保持水平包络不跟着鼓小包
  const frameRimEnvelopeAt = (lin, t) => {
    const curInner = innerAt(lin, t);
    if (curInner <= 0) return rimExtraAt(lin, t);
    const matching = activeMerges.filter((m) => m.target === lin.id && m.inRim && (
      (t > m.start + 1e-6 && t < m.end - 1e-6)
      || (Number.isFinite(m.end) && Math.abs(innerAt(lin, (m.start + m.end) / 2) - curInner) < 0.5)
    ));
    return Math.min(24, matching.length * MERGE_STEP);
  };
  const peakExtraOf = (linId) => {
    const mineM = activeMerges.filter((m) => m.target === linId);
    return Math.min(24, mineM.filter((m) => !m.inRim).length * MERGE_STEP)
      + Math.min(24, mineM.filter((m) => m.inRim).length * MERGE_STEP);
  };

  const innerPadBottom = (lin) => (lin?.role === "frame"
    ? ((lin.frameDepth || 0) === 0 ? G.PAD_IN_L2 : G.PAD_IN_L1)
    : G.PAD_IN_INNER);
  const innerTopPad = (lin) => (lin?.role === "frame" ? 0 : G.INNER_TOP);
  const hostGap = (lin) => (lin?.role === "frame" ? G.OUT_SLOT_GAP : G.SLOT_GAP);

  const maxHeightMemo = new Map();
  const maxHeightOf = (linId, guard = 0) => {
    if (maxHeightMemo.has(linId)) return maxHeightMemo.get(linId);
    const lin = lineages.get(linId);
    const base = (contentH.get(linId) || 0) + peakExtraOf(linId);
    const kids = [...(childrenOf.get(linId) || [])];
    if (!kids.length || guard > 10) { maxHeightMemo.set(linId, base); return base; }
    const kidSpans = new Map(kids.map((k) => [k, realSegs(lineages.get(k)).filter((s) => s.container === linId)]));
    const lanes = packSiblingSlots(kids, kidSpans, (k) => maxHeightOf(k, guard + 1), hostGap(lin));
    const inner = lanes.total > 0 ? innerTopPad(lin) + lanes.total + innerPadBottom(lin) : 0;
    const total = base + inner;
    maxHeightMemo.set(linId, total);
    return total;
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

  /** 统一泳道最小交叉重排：最小化「流带穿透在位色带 + 同刻流带交叉 + 跨距」，槽数 <= 8 精确求全局最优，> 8 用 2-opt 收敛。 */
  function optimizeLaneOrder(lanes, memberIdsList, pinFirst = true) {
    const n = lanes.length;
    if (n <= 2) return lanes.map((_, i) => i);
    const laneOfLin = new Map();
    memberIdsList.forEach((set, idx) => { for (const id of set) laneOfLin.set(id, idx); });
    const edges = [];
    for (const tr of tm.transitions) {
      const a = laneOfLin.get(tr.source), b = laneOfLin.get(tr.target);
      if (a != null && b != null && a !== b) edges.push({ a, b, t: tr.moment });
    }
    for (const m of activeMerges) {
      if (!Number.isFinite(m.end)) continue;
      const a = laneOfLin.get(m.target), b = laneOfLin.get(m.source);
      if (a != null && b != null && a !== b) edges.push({ a, b, t: m.end });
    }
    // 跨泳道改隶（同一谱系在时刻 t 前后归属不同泳道，例如 5244 榷货务 1072.7 进 / 1084.4 出在京市易务）
    for (const lin of lineages.values()) {
      const segs = realSegs(lin);
      for (let i = 0; i < segs.length - 1; i += 1) {
        const s1 = segs[i], s2 = segs[i + 1];
        if (Math.abs(s2.start - s1.end) > EPS_T || s1.container === s2.container) continue;
        const a = laneOfLin.get(s1.container ?? lin.id);
        const b = laneOfLin.get(s2.container ?? lin.id);
        if (a != null && b != null && a !== b) edges.push({ a, b, t: s2.start });
      }
    }
    if (!edges.length) return lanes.map((_, i) => i);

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
        score += 0.15 * (hi - lo);
        for (let j = i + 1; j < edges.length; j += 1) {
          const e2 = edges[j];
          if (Math.abs(e.t - e2.t) >= EPS_T) continue;
          if ((pos[e.a] - pos[e2.a]) * (pos[e.b] - pos[e2.b]) < 0) score += 4;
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

  function packSiblingSlots(kids, spansByKid, heightFn, gap) {
    const ordered = [...kids].sort((a, b) => {
      const fa = Number(containsFocus(a)), fb = Number(containsFocus(b));
      if (fa !== fb) return fb - fa;
      const sa = spansByKid.get(a)[0]?.start ?? Infinity;
      const sb = spansByKid.get(b)[0]?.start ?? Infinity;
      return sa - sb || a - b;
    });
    const lanes = [];
    const slotOf = new Map();
    for (const k of ordered) {
      const mySpans = spansByKid.get(k);
      let placed = -1;
      for (let i = 0; i < lanes.length; i += 1) {
        const clash = lanes[i].spans.some((os) => mySpans.some((ms) => ms.start < os.end - EPS_T && os.start < ms.end - EPS_T));
        if (!clash) { placed = i; break; }
      }
      if (placed < 0) { placed = lanes.length; lanes.push({ spans: [], h: 0, kids: [] }); }
      lanes[placed].spans.push(...mySpans);
      lanes[placed].h = Math.max(lanes[placed].h, heightFn(k));
      lanes[placed].kids.push(k);
      slotOf.set(k, placed);
    }
    const memberLists = lanes.map((ln) => {
      const set = new Set();
      for (const k of ln.kids) for (const id of subtreeLineages(k)) set.add(id);
      return set;
    });
    const perm = optimizeLaneOrder(lanes, memberLists, lanes.length > 0 && lanes[0].kids.some((k) => containsFocus(k)));
    const reordered = perm.map((idx) => lanes[idx]);
    const newRank = new Map(perm.map((origIdx, r) => [origIdx, r]));
    const offsets = [];
    let acc = 0;
    for (const lane of reordered) { offsets.push(acc); acc += lane.h + gap; }
    const offsetByKid = new Map();
    for (const [k, origIdx] of slotOf) offsetByKid.set(k, offsets[newRank.get(origIdx)]);
    return { offsetByKid, total: reordered.length ? acc - gap : 0 };
  }

  const slotPackByHost = new Map();
  for (const [hostId, kidSet] of childrenOf) {
    const hostLin = lineages.get(hostId);
    const kids = [...kidSet];
    const kidSpans = new Map(kids.map((k) => [k, realSegs(lineages.get(k)).filter((s) => s.container === hostId)]));
    slotPackByHost.set(hostId, packSiblingSlots(kids, kidSpans, (k) => maxHeightOf(k), hostGap(hostLin)));
  }
  const slotOffset = (hostId, kidId) => innerTopPad(lineages.get(hostId)) + (slotPackByHost.get(hostId)?.offsetByKid.get(kidId) || 0);

  // ── 3. 统一递归高度与纵坐标（所有机构共用同一条规则，无 frame/peerFrames 分叉）
  const hostHasNonGovTopPad = (host) => {
    if (!host || host.role !== "frame") return false;
    // 若某子机构在进入 host 前后紧邻时段处于非隶属态（如 5244 在京市易务 1072.3..1073.8），为 host 顶栏预留 6px 非粘连间隙使子带平直进出
    return [...(childrenOf.get(host.id) || [])].some((kidId) => {
      const kid = lineages.get(kidId);
      return kid && realSegs(kid).some((s) => s.container == null && realSegs(host).some((hs) => hs.start < s.end + EPS_T && s.start < hs.end + EPS_T));
    });
  };
  const innerAt = (lin, t, visiting = new Set()) => {
    const kids = childrenOf.get(lin.id);
    if (!kids) return 0;
    let maxBottom = -1;
    const padTop = hostHasNonGovTopPad(lin) ? G.NON_STICK_GAP : 0;
    for (const kid of kids) {
      if (visiting.has(kid)) continue;
      const kidLin = lineages.get(kid);
      const seg = segAt(kidLin, t);
      if (!seg || seg.container !== lin.id) continue;
      const envExtra = lin.role === "frame" ? Math.max(0, frameRimEnvelopeAt(kidLin, t) - rimExtraAt(kidLin, t)) : 0;
      const bottom = padTop + slotOffset(lin.id, kid) + heightAt(kidLin, t, visiting) + envExtra;
      maxBottom = Math.max(maxBottom, bottom);
    }
    return maxBottom < 0 ? 0 : maxBottom + innerPadBottom(lin);
  };
  function heightAt(lin, t, visiting = new Set()) {
    if (visiting.has(lin.id)) return contentH.get(lin.id) || G.HEAD_H;
    visiting.add(lin.id);
    const res = (contentH.get(lin.id) || 0) + topExtraAt(lin, t) + bodyExtraAt(lin, t) + innerAt(lin, t, visiting) + rimExtraAt(lin, t);
    visiting.delete(lin.id);
    return res;
  }

  // ── 4. 全局稳态片断点与顶层森林泳道打包
  const breakSet = new Set([r0, r1]);
  for (const lin of lineages.values()) {
    for (const seg of lin.segments) { breakSet.add(seg.start); breakSet.add(seg.end); }
  }
  for (const tr of tm.transitions) breakSet.add(tr.moment);
  const rawBreaks = [...breakSet].filter((t) => t >= r0 - 1e-9 && t <= r1 + 1e-9).sort((a, b) => a - b);
  const breaks = [];
  for (const t of rawBreaks) {
    if (!breaks.length || t - breaks.at(-1) > 1e-5) breaks.push(t);
  }
  const sampleTimes = [];
  for (let i = 0; i < breaks.length - 1; i += 1) sampleTimes.push((breaks[i] + breaks[i + 1]) / 2);

  const nestedEver = new Set();
  for (const [, kids] of childrenOf) for (const kid of kids) nestedEver.add(kid);

  // 所有至少有一段处于顶层（container == null）的谱系按统一森林泳道打包
  const topLineages = [...lineages.values()].filter((lin) => realSegs(lin).some((seg) => seg.container == null));
  const topExtent = (lin) => {
    const segs = realSegs(lin).filter((seg) => seg.container == null);
    return [x(Math.min(...segs.map((s) => s.start))) - G.BEND_W, x(Math.max(...segs.map((s) => s.end))) + G.BEND_W];
  };
  const topMaxH = (lin) => {
    let mh = contentH.get(lin.id) || 0;
    for (const t of sampleTimes) {
      const seg = segAt(lin, t);
      if (seg && seg.container == null) mh = Math.max(mh, heightAt(lin, t));
    }
    return mh;
  };
  topLineages.sort((a, b) => Number(containsFocus(b.id)) - Number(containsFocus(a.id))
    || Number(b.role === "frame") - Number(a.role === "frame")
    || topExtent(a)[0] - topExtent(b)[0]);

  const topSlotY = new Map();
  const topLanes = [];
  const topBoxes = []; // 已占位顶层时间×纵向矩形 [t0, t1, y0, y1]
  const collidesTopBox = (t0, t1, y0, y1) => topBoxes.some(([bt0, bt1, by0, by1]) => t0 < bt1 - EPS_T && bt0 < t1 - EPS_T && y0 < by1 + 3 && y1 > by0 - 3);
  const topPureContainers = topLineages.filter((lin) => realSegs(lin).every((s) => s.container == null));
  const topMixed = topLineages
    .filter((lin) => realSegs(lin).some((s) => s.container != null))
    .sort((a, b) => Number(b.role === "frame") - Number(a.role === "frame") || Number(containsFocus(b.id)) - Number(containsFocus(a.id)));

  // 先为纯顶层容器分配行道（焦点树独占最顶行 topY，避免非焦点小段挤占焦点树顶行）
  for (const lin of topPureContainers) {
    const [a, b] = topExtent(lin);
    const h = topMaxH(lin);
    const isFoc = containsFocus(lin.id);
    let lane = topLanes.findIndex((ln) => ln.isFocus === isFoc && ln.items.every(([p, q]) => b < p - 10 || a > q + 10));
    if (lane < 0) { lane = topLanes.length; topLanes.push({ items: [], spans: [], h: 0, lins: [], isFocus: isFoc }); }
    topLanes[lane].items.push([a, b]);
    topLanes[lane].spans.push(...realSegs(lin));
    topLanes[lane].h = Math.max(topLanes[lane].h, h);
    topLanes[lane].lins.push(lin);
  }
  const topPerm = optimizeLaneOrder(
    topLanes,
    topLanes.map((ln) => {
      const set = new Set();
      for (const l of ln.lins) for (const id of subtreeLineages(l.id)) set.add(id);
      return set;
    }),
    topLanes.length > 0 && topLanes[0].isFocus,
  );
  const orderedTopLanes = topPerm.map((idx) => topLanes[idx]);
  // 按实际时间切片包络紧凑排布各泳道纵坐标（保持泳道拓扑上下次序不变，消除因某泳道局部时段内嵌膨胀而造成的跨时段纵向大空白）
  const compactOrderedLanes = (orderedList) => {
    const placed = []; // [t0, t1, y0, y1]
    const slicePairsOf = (lin) => {
      const pairs = [];
      for (const seg of realSegs(lin).filter((s) => s.container == null)) {
        const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
        const pts = [seg.start, ...cuts, seg.end];
        for (let i = 0; i < pts.length - 1; i += 1) {
          const mid = (pts[i] + pts[i + 1]) / 2;
          pairs.push([pts[i], pts[i + 1], heightAt(lin, mid)]);
        }
      }
      for (const stub of lin.segments.filter((s) => s.stub)) {
        pairs.push([stub.start - 2, stub.start, G.HEAD_H]);
      }
      for (const cid of alignedChildrenOf.get(lin.id) || []) {
        const cLin = lineages.get(cid);
        if (!cLin) continue;
        for (const seg of realSegs(cLin).filter((s) => s.container == null)) {
          const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
          const pts = [seg.start, ...cuts, seg.end];
          for (let i = 0; i < pts.length - 1; i += 1) {
            const mid = (pts[i] + pts[i + 1]) / 2;
            const relOff = (topSlotY.get(cid) ?? 0) - (topSlotY.get(lin.id) ?? 0);
            pairs.push([pts[i], pts[i + 1], relOff + heightAt(cLin, mid), relOff]);
          }
        }
      }
      return pairs;
    };
    for (let r = 0; r < orderedList.length; r += 1) {
      const ln = orderedList[r];
      let laneY = topY;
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
      // 若同道无时间重叠的上方泳道，也至少不高于上一泳道基底 + 最小头高，保持宏观次序清晰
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
    const yLane = curTopY;
    for (const lin of ln.lins) topSlotY.set(lin.id, yLane);
    curTopY += ln.h + G.OUT_SLOT_GAP;
  }
  const alignedChildrenOf = new Map();
  compactOrderedLanes(orderedTopLanes);
  for (const lin of orderedTopLanes.flatMap((ln) => ln.lins)) {
    const yLane = topSlotY.get(lin.id) ?? topY;
    for (const seg of realSegs(lin)) {
      const cuts = breaks.filter((t) => t > seg.start + 1e-6 && t < seg.end - 1e-6);
      const pts = [seg.start, ...cuts, seg.end];
      for (let i = 0; i < pts.length - 1; i += 1) {
        const mid = (pts[i] + pts[i + 1]) / 2;
        topBoxes.push([pts[i], pts[i + 1], yLane, yLane + heightAt(lin, mid)]);
      }
    }
    for (const stub of lin.segments.filter((s) => s.stub)) {
      topBoxes.push([stub.start - 2, stub.start, yLane, yLane + G.HEAD_H]);
    }
  }

  // 再为「部分时段无上级、部分时段进入上级」的谱系定位：优先与其目标上级槽位水平对齐（平直进出），若碰撞则落入下方新行道
  const memo = new Map();
  const posAt = (lin, t, visiting = new Set()) => {
    const key = `${lin.id}@${t.toFixed(5)}`;
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(lin.id)) return { y: topSlotY.get(lin.id) ?? topY, h: contentH.get(lin.id) || G.HEAD_H };
    visiting.add(lin.id);
    const seg = segAt(lin, t);
    const host = seg?.container != null ? lineages.get(seg.container) : null;
    const te = topExtraAt(lin, t);
    let y;
    if (host && host !== lin && segAt(host, t)) {
      const hp = posAt(host, t, visiting);
      const padTop = hostHasNonGovTopPad(host) ? G.NON_STICK_GAP : 0;
      y = hp.y + (hp.topExtra || 0) + (contentH.get(host.id) || 0) + bodyExtraAt(host, t) + padTop + slotOffset(host.id, lin.id) - te;
    } else {
      y = (topSlotY.get(lin.id) ?? topY) - te;
    }
    const h = heightAt(lin, t);
    visiting.delete(lin.id);
    const result = { y, h, topExtra: te };
    memo.set(key, result);
    return result;
  };

  const extraLanes = [];
  for (const lin of topMixed) {
    const [a, b] = topExtent(lin);
    const h = topMaxH(lin);
    const nestedSeg = realSegs(lin).find((s) => s.container != null && lineages.has(s.container));
    let alignedY = null;
    let alignedHostId = null;
    if (nestedSeg) {
      const host = lineages.get(nestedSeg.container);
      if (host && host.role === "frame") {
        const targetMid = (nestedSeg.start + nestedSeg.end) / 2;
        const candY = posAt(lin, targetMid).y;
        const topSegs = realSegs(lin).filter((s) => s.container == null);
        const segPieces = topSegs.flatMap((s) => {
          const cuts = breaks.filter((t) => t > s.start + 1e-6 && t < s.end - 1e-6);
          const pts = [s.start, ...cuts, s.end];
          const out = [];
          for (let i = 0; i < pts.length - 1; i += 1) {
            const mid = (pts[i] + pts[i + 1]) / 2;
            out.push([pts[i], pts[i + 1], candY, candY + heightAt(lin, mid)]);
          }
          return out;
        });
        const clash = segPieces.some(([t0, t1, y0, y1]) => collidesTopBox(t0, t1, y0, y1));
        if (!clash) {
          alignedY = candY;
          alignedHostId = host.id;
          topSlotY.set(lin.id, alignedY);
          if (!alignedChildrenOf.has(alignedHostId)) alignedChildrenOf.set(alignedHostId, []);
          alignedChildrenOf.get(alignedHostId).push(lin.id);
          memo.clear();
          for (const box of segPieces) topBoxes.push(box);
          continue;
        }
      }
    }
    if (alignedY != null) {
      topSlotY.set(lin.id, alignedY);
      if (alignedHostId != null) {
        if (!alignedChildrenOf.has(alignedHostId)) alignedChildrenOf.set(alignedHostId, []);
        alignedChildrenOf.get(alignedHostId).push(lin.id);
      }
      memo.clear();
      for (const s of realSegs(lin).filter((sg) => sg.container == null)) topBoxes.push([s.start, s.end, alignedY, alignedY + h]);
    } else {
      let lane = extraLanes.findIndex((ln) => ln.items.every(([p, q]) => b < p - 10 || a > q + 10));
      if (lane < 0) { lane = extraLanes.length; extraLanes.push({ items: [], spans: [], h: 0, lins: [] }); }
      extraLanes[lane].items.push([a, b]);
      extraLanes[lane].spans.push(...realSegs(lin).filter((s) => s.container == null));
      extraLanes[lane].h = Math.max(extraLanes[lane].h, h);
      extraLanes[lane].lins.push(lin);
    }
  }
  if (extraLanes.length) {
    const combined = [...orderedTopLanes, ...extraLanes];
    const combMembers = combined.map((ln) => {
      const set = new Set();
      for (const l of ln.lins) for (const id of subtreeLineages(l.id)) set.add(id);
      return set;
    });
    const combPerm = optimizeLaneOrder(combined, combMembers, combined.length > 0 && Boolean(combined[0].isFocus));
    compactOrderedLanes(combPerm.map((idx) => combined[idx]));
    memo.clear();
  }
  // 依据确定后的纵向泳道次序判定每次 #10 并入来自上方还是下方，并为上方汇入预留向上加厚余量
  const alignedSet = new Set([...alignedChildrenOf.values()].flat());
  for (const m of activeMerges) {
    const u = lineages.get(m.source), v = lineages.get(m.target);
    const vs = v ? segAt(v, m.start + 1e-4) : null;
    if (!u || !v || (vs && vs.container != null)) { m.fromBelow = true; continue; }
    const pu = posAt(u, m.start - 1e-4);
    const pv = posAt(v, m.start - 1e-4);
    m.fromBelow = (pu.y + pu.h / 2) >= (pv.y + pv.h / 2);
  }
  topMergeDirectionResolved = true;
  for (const lin of topLineages) {
    const peakTop = Math.min(24,
      activeMerges.filter((m) => m.target === lin.id && !m.fromBelow).length * MERGE_STEP,
    );
    if (peakTop <= 0) continue;
    const baseY = topSlotY.get(lin.id);
    if (baseY == null) continue;
    if (!alignedSet.has(lin.id)) {
      topSlotY.set(lin.id, baseY + peakTop);
    } else {
      const topMer = activeMerges.filter((m) => m.target === lin.id && !m.fromBelow);
      const clashAbove = topMer.some((m) => collidesTopBox(m.start, Math.min(r1, m.end), baseY - peakTop, baseY - 0.5))
        || (baseY - peakTop < topY);
      if (clashAbove) topSlotY.set(lin.id, baseY + peakTop);
    }
  }
  memo.clear();

  let mainBottom = topY;
  for (const t of sampleTimes) {
    for (const lin of lineages.values()) {
      if (segAt(lin, t)) { const p = posAt(lin, t); mainBottom = Math.max(mainBottom, p.y + p.h); }
    }
  }
  const rootInsideY = root && sampleTimes.length
    ? (realSegs(root).length ? posAt(root, (realSegs(root)[0].start + realSegs(root)[0].end) / 2).y : topY)
    : topY;

  // ── 6. 跨轨 Flow 索引与交界缝触发判定（仅在存在 Flow 或纵向几何变形时张开 Δ_k = [x_k^-, x_k^+]）
  const flowEndShapes = new Set(["merge_into", "merge_synth", "split_whole", "reorganize"]);
  const flowStartShapes = new Set(["merge_into", "split_out", "merge_synth", "split_whole", "reorganize"]);
  const transitionByEnd = new Map();
  const transitionByStart = new Map();
  for (const tr of tm.transitions) {
    if (flowEndShapes.has(tr.shape)) transitionByEnd.set(`${tr.source}@${tr.moment.toFixed(3)}`, tr);
    if (flowStartShapes.has(tr.shape)) transitionByStart.set(`${tr.target}@${tr.moment.toFixed(3)}`, tr);
  }

  // 判断分界时刻 tk 是否需要水平过渡走廊 Δ_k（0 宽瞬时竖切事件如 || / | / 平直改名返回 false）
  const needsTransitionGap = (tk) => {
    if (tm.transitions.some((tr) => Math.abs(tr.moment - tk) < 1e-3)) return true;
    for (const lin of lineages.values()) {
      if (lin.segments.some((s) => s.stub && Math.abs(s.start - tk) < 1e-3)) {
        const pb = posAt(lin, tk + 1e-4);
        const stubY = pb.y;
        const stubH = lin.role === "frame" ? G.HEAD_H : Math.min(pb.h, contentH.get(lin.id) || 0);
        if (Math.abs(stubY - pb.y) > 0.5 || Math.abs(stubH - pb.h) > 0.5) return true;
      }
      const sa = segAt(lin, tk - 1e-4), sb = segAt(lin, tk + 1e-4);
      if (sa && sb) {
        const pa = posAt(lin, tk - 1e-4), pb = posAt(lin, tk + 1e-4);
        if (Math.abs(pa.y - pb.y) > 0.5 || Math.abs(pa.h - pb.h) > 0.5) return true;
      }
    }
    return false;
  };

  // 计算分界时刻 tk 的最大纵向跃迁落差 maxDy(tk)：为大落差流转自动匹配舒展横向半宽，杜绝 80° 陡直细面条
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
          maxDy = Math.max(maxDy, Math.abs(pu.y - (pv.y + pv.h)));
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
  const endToEndShapes = new Set(["merge_into", "merge_synth", "split_out", "split_whole"]);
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
    const hasCompoundRetractSplit = tm.transitions.some((tr) => {
      if (!endToEndShapes.has(tr.shape) || Math.abs(tr.moment - tk) >= 1e-3) return false;
      const u = lineages.get(tr.source), v = lineages.get(tr.target);
      if (!u || !v) return false;
      const uBefore = segAt(u, tk - 1e-4), uAfter = segAt(u, tk + 1e-4);
      const vBefore = segAt(v, tk - 1e-4), vAfter = segAt(v, tk + 1e-4);
      return Boolean(uBefore && uAfter && !vBefore && vAfter && posAt(u, tk - 1e-4).h > posAt(u, tk + 1e-4).h + 6);
    });
    const desiredHalf = isBundle
      ? Math.min(24, Math.max(16, maxDy * 0.16))
      : hasCompoundRetractSplit
        ? Math.min(22, Math.max(18, maxDy * 0.16))
        : hasCompoundDuty
          ? Math.min(22, Math.max(16, maxDy * 0.15))
          : Math.min(16, Math.max(9.5, maxDy * 0.14));
    const ratioCap = isBundle || hasCompoundRetractSplit ? 0.28 : hasCompoundDuty ? 0.26 : 0.23;
    const hw = Math.max(3, Math.min(desiredHalf, leftPx * ratioCap, rightPx * ratioCap));
    halfWidthByBreak.set(tk.toFixed(5), hw);
  }
  const gapHalfAt = (t) => halfWidthByBreak.get((+t).toFixed(5)) ?? 0;

  // ── 7. 为每条谱系生成稳态片序列与保序贝塞尔轮廓
  const bands = [];
  const restoreBridges = [];
  for (const lin of lineages.values()) {
    const pieces = [];
    for (const seg of lin.segments) {
      if (seg.stub) continue;
      const cuts = breaks.filter((t) => t > seg.start + 1e-9 && t < seg.end - 1e-9);
      const bounds = [seg.start, ...cuts, seg.end];
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const t0 = bounds[i], t1 = bounds[i + 1];
        const mid = (t0 + t1) / 2;
        const { y, h, topExtra = 0 } = posAt(lin, mid);
        const last = pieces.at(-1);
        if (last && last.seg === seg && Math.abs(last.y - y) < 0.01 && Math.abs(last.h - h) < 0.01 && Math.abs((last.topExtra || 0) - topExtra) < 0.01 && Math.abs(last.t1 - t0) < 1e-9) {
          last.t1 = t1;
        } else {
          pieces.push({ seg, t0, t1, y, h, topExtra });
        }
      }
    }

    const runs = [];
    for (const piece of pieces) {
      const run = runs.at(-1);
      if (run && Math.abs(run.at(-1).t1 - piece.t0) < EPS_T) run.push(piece);
      else runs.push([piece]);
    }

    // 前身短桩接在对应 run 头部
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
      run.hasStub = Boolean(run[0].stub);
      const startTr = transitionByStart.get(`${lin.id}@${firstReal.t0.toFixed(3)}`);
      const endTr = transitionByEnd.get(`${lin.id}@${run.at(-1).t1.toFixed(3)}`);
      const releasesMergeAtStart = activeMerges.some((m) => m.source === lin.id && Math.abs(m.end - firstReal.t0) < 1e-3);
      const startSrcLin = startTr ? lineages.get(startTr.source) : null;
      const isSplitIndStart = Boolean(
        startTr && startTr.shape === "split_out" && !releasesMergeAtStart
        && startSrcLin && segAt(startSrcLin, firstReal.t0 - 1e-4) && segAt(startSrcLin, firstReal.t0 + 1e-4),
      );
      run.startSplitInd = isSplitIndStart;
      run.startOpen = Boolean(((startTr && startTr.shape !== "reorganize" && !isSplitIndStart)) || releasesMergeAtStart);
      run.startReorg = Boolean(startTr && startTr.shape === "reorganize");
      run.endOpen = Boolean(endTr && endTr.shape !== "reorganize");
      run.endReorg = Boolean(endTr && endTr.shape === "reorganize");
      run.clippedLeft = firstSeg.rawStart != null && firstSeg.rawStart < r0 - 1e-6;
      run.continuesRight = lastSeg.end >= r1 - 0.5;
      run.abolished = /abolish|remove|deactivate|incorporate|merge/.test(String(lastSeg.exitKind || ""));
    }
    bands.push({ lineage: lin, role: lin.role, nested: nestedEver.has(lin.id), runs, contentH: contentH.get(lin.id) || 0 });
  }

  const runGeoms = [];
  const renameSeams = [];
  for (const band of bands) {
    const lin = band.lineage;
    const prevRunGeoms = [];
    for (const run of band.runs) {
      const xs = run.map((p) => (p.stub ? [Math.max(plotLeft, x(p.t0) - p.stubWidth), x(p.t0)] : [x(p.t0), x(p.t1)]));
      let x0 = xs[0][0];
      let x1 = xs.at(-1)[1];
      const firstReal = run.find((p) => !p.stub) || run[0];
      const lastPiece = run.at(-1);

      // 终点/起点退让：流带接入 / #05 析出 / 父框中途起笔退让 / 方案 B 共起点缩进（全图统一规则）
      if (!run.hasStub) {
        if (run.startOpen || run.startReorg || run.startSplitInd) {
          x0 = Math.min(x1 - 8, x(firstReal.t0) + gapHalfAt(firstReal.t0));
        } else if (firstReal.seg.container != null && firstReal.t0 > r0 + 1e-6) {
          const host = lineages.get(firstReal.seg.container);
          const hostBefore = host ? segAt(host, firstReal.t0 - 1e-4) : null;
          const hostAfter = host ? segAt(host, firstReal.t0 + 1e-4) : null;
          if (hostBefore && hostAfter) {
            x0 = Math.min(x1 - 8, x(firstReal.t0) + gapHalfAt(firstReal.t0));
          } else if (host && host.role !== "frame" && hostAfter && Math.abs(hostAfter.start - firstReal.t0) < EPS_T) {
            x0 = Math.min(x1 - 8, x0 + G.COSTART_INDENT);
          }
        }
      }
      // 终点退让：流带送出 / 在父框中途终止（全图统一规则）
      if (run.endOpen || run.endReorg) {
        x1 = Math.max(x0 + 8, x(lastPiece.t1) - gapHalfAt(lastPiece.t1));
      } else if (lastPiece.seg.container != null && lastPiece.t1 < r1 - 0.5) {
        const host = lineages.get(lastPiece.seg.container);
        if (host && segAt(host, lastPiece.t1 + 1e-4)) {
          x1 = Math.max(x0 + 8, x(lastPiece.t1) - gapHalfAt(lastPiece.t1));
        }
      }

      xs[0][0] = x0;
      xs[xs.length - 1][1] = x1;
      const pieces = run.map((p, i) => {
        const host = p.seg.container != null ? lineages.get(p.seg.container) : null;
        const isNested = Boolean(host && host.role !== "frame" && lin.role !== "root" && lin.role !== "frame");
        return { ...p, x0: xs[i][0], x1: xs[i][1], isNested };
      });

      // 相邻稳态片之间的统一共享交界缝 [wa, wb]
      const joints = [];
      for (let i = 0; i < pieces.length - 1; i += 1) {
        const a = pieces[i], b = pieces[i + 1];
        const xm = a.x1;
        const botMergeReleases = activeMerges.filter((m) => m.target === lin.id && m.fromBelow && Math.abs(m.end - b.t0) < 1e-3);
        const topMergeReleases = activeMerges.filter((m) => m.target === lin.id && !m.fromBelow && Math.abs(m.end - b.t0) < 1e-3);
        const yaBot = a.y + a.h, ybBot = b.y + b.h;
        const expectedBotSplitDrop = botMergeReleases.length * MERGE_STEP;
        const isCompoundBotSplit = expectedBotSplitDrop > 0 && (yaBot - ybBot > expectedBotSplitDrop + 8);
        const hasOutBotSplit = tm.transitions.some((tr) => {
          if (!endToEndShapes.has(tr.shape) || tr.source !== lin.id || Math.abs(tr.moment - b.t0) >= 1e-3) return false;
          const dstLin = lineages.get(tr.target);
          if (!dstLin || segAt(dstLin, b.t0 - 1e-4) || !segAt(dstLin, b.t0 + 1e-4)) return false;
          const dp = posAt(dstLin, b.t0 + 1e-4);
          return (dp.y + dp.h / 2) >= (b.y + b.h / 2);
        });
        const isRetractBeforeSplit = expectedBotSplitDrop === 0 && hasOutBotSplit && (yaBot > ybBot + 3);
        const baseGapHw = (isCompoundBotSplit || isRetractBeforeSplit) ? Math.max(gapHalfAt(b.t0), 18) : gapHalfAt(b.t0);
        const hw = a.stub
          ? Math.max(3, Math.min(10, (b.x1 - b.x0) * 0.35))
          : Math.max(2, Math.min(baseGapHw, (a.x1 - a.x0) * 0.45, (b.x1 - b.x0) * 0.45));
        const wa = a.stub ? xm : xm - hw;
        const wb = a.stub ? xm + hw : xm + hw;
        const topChange = Math.abs(a.y - b.y) > 0.01;
        const botChange = Math.abs(yaBot - ybBot) > 0.01;
        const rename = a.seg.entityId !== b.seg.entityId;
        const hasTopFusion = topChange && (b.y < a.y - 4) && activeMerges.some((m) => m.target === lin.id && !m.fromBelow && Math.abs(m.start - b.t0) < 1e-3);
        const hasTopSplitOut = topChange && (b.y > a.y + 3) && topMergeReleases.length > 0;
        const hasBottomFusion = botChange && (ybBot > yaBot + 4) && activeMerges.some((m) => m.target === lin.id && m.fromBelow && Math.abs(m.start - b.t0) < 1e-3);
        const hasBottomSplitOut = botChange && (yaBot > ybBot + 3) && botMergeReleases.length > 0;
        const topSplitStartX = hasTopSplitOut ? wa : null;
        const topSplitStartY = hasTopSplitOut ? a.y : null;
        const splitStartX = hasBottomSplitOut ? (isCompoundBotSplit ? (wa + (wb - wa) * 0.46) : wa) : null;
        const splitStartY = hasBottomSplitOut ? (isCompoundBotSplit ? (ybBot + Math.min(yaBot - ybBot, expectedBotSplitDrop)) : yaBot) : null;
        const topFusionCuspX = hasTopFusion ? (wa + (wb - wa) * 0.65) : null;
        const topSplitCuspX = hasTopSplitOut ? (topSplitStartX + (wb - topSplitStartX) * 0.38) : null;
        const fusionCuspX = hasBottomFusion ? (wa + (wb - wa) * 0.65) : null;
        const splitCuspX = hasBottomSplitOut ? (splitStartX + (wb - splitStartX) * 0.38) : null;
        const retractEndX = isRetractBeforeSplit ? (wa + (wb - wa) * 0.46) : null;
        joints.push({
          xm, half: hw, wa, wb, topChange, botChange, rename, a, b,
          topFusionCuspX, topSplitCuspX, topSplitStartX, topSplitStartY,
          fusionCuspX, splitCuspX, splitStartX, splitStartY, isCompoundBotSplit, retractEndX,
        });

        if (rename) {
          // 顶边骑缝「改名」微徽 + 本层全高细虚线界缝：
          // 平直顶边直接骑在 xm；若顶边随 S 弯升降，则贴在进入新稳态片平直顶边的起点，避开弯道拐角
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

      const buildEdge = (which) => {
        const yOf = (p) => (which === "top" ? p.y : p.y + p.h);
        let fullD = `M${pieces[0].x0},${yOf(pieces[0])}`;
        joints.forEach((j) => {
          const ya = yOf(j.a), yb = yOf(j.b);
          const change = which === "top" ? j.topChange : j.botChange;
          if (!change) return;
          if (which === "bottom" && j.retractEndX != null) {
            fullD += ` H${j.wa} ${sCurve(j.wa, ya, j.retractEndX, yb)}`;
          } else {
            fullD += ` H${j.wa} ${sCurve(j.wa, ya, j.wb, yb)}`;
          }
        });
        fullD += ` H${pieces.at(-1).x1}`;

        const startIdx = (run.hasStub && pieces.length >= 2) ? 1 : 0;
        const stubD = startIdx === 1 ? `M${pieces[0].x0},${yOf(pieces[0])} H${joints[0].wa}` : null;
        const strokeParts = [];
        let cur = startIdx === 1
          ? ((which === "top" ? joints[0].topChange : joints[0].botChange)
            ? `M${joints[0].wa},${yOf(pieces[0])} ${sCurve(joints[0].wa, yOf(pieces[0]), joints[0].wb, yOf(pieces[1]))}`
            : `M${joints[0].wa},${yOf(pieces[1])}`)
          : `M${pieces[0].x0},${yOf(pieces[0])}`;
        for (let k = startIdx; k < joints.length; k += 1) {
          const j = joints[k];
          const ya = yOf(j.a), yb = yOf(j.b);
          const change = which === "top" ? j.topChange : j.botChange;
          if (!change) continue;
          if (which === "top" && j.topFusionCuspX != null) {
            cur += ` H${j.topFusionCuspX}`;
            strokeParts.push(cur);
            cur = `M${j.wb},${yb}`;
          } else if (which === "top" && j.topSplitCuspX != null) {
            cur += ` H${j.wa}`;
            strokeParts.push(cur);
            cur = `M${j.topSplitCuspX},${yb}`;
          } else if (which === "bottom" && j.fusionCuspX != null) {
            cur += ` H${j.fusionCuspX}`;
            strokeParts.push(cur);
            cur = `M${j.wb},${yb}`;
          } else if (which === "bottom" && j.splitCuspX != null) {
            if (j.isCompoundBotSplit) {
              cur += ` H${j.wa} ${sCurve(j.wa, ya, j.splitStartX, j.splitStartY)}`;
            } else {
              cur += ` H${j.wa}`;
            }
            strokeParts.push(cur);
            cur = `M${j.splitCuspX},${yb}`;
          } else if (which === "bottom" && j.retractEndX != null) {
            cur += ` H${j.wa} ${sCurve(j.wa, ya, j.retractEndX, yb)}`;
          } else {
            cur += ` H${j.wa} ${sCurve(j.wa, ya, j.wb, yb)}`;
          }
        }
        cur += ` H${pieces.at(-1).x1}`;
        strokeParts.push(cur);
        return { d: fullD, strokeParts, dashedD: stubD };
      };

      const top = buildEdge("top");
      const bottom = buildEdge("bottom");

      // 闭合填充路径
      const bottomPts = [["M", pieces[0].x0, pieces[0].y + pieces[0].h]];
      for (const j of joints) {
        const ya = j.a.y + j.a.h, yb = j.b.y + j.b.h;
        if (j.botChange) {
          bottomPts.push(["L", j.wa, ya]);
          if (j.isCompoundBotSplit) {
            bottomPts.push(["S", j.wa, ya, j.splitStartX, j.splitStartY]);
            bottomPts.push(["S", j.splitStartX, j.splitStartY, j.wb, yb]);
          } else if (j.retractEndX != null) {
            bottomPts.push(["S", j.wa, ya, j.retractEndX, yb]);
          } else {
            bottomPts.push(["S", j.wa, ya, j.wb, yb]);
          }
        }
      }
      bottomPts.push(["L", pieces.at(-1).x1, pieces.at(-1).y + pieces.at(-1).h]);
      let rev = "";
      for (let i = bottomPts.length - 1; i >= 1; i -= 1) {
        const cmd = bottomPts[i], prev = bottomPts[i - 1];
        const prevEnd = prev[0] === "S" ? [prev[3], prev[4]] : [prev[1], prev[2]];
        if (cmd[0] === "S") rev += ` ${sCurve(cmd[3], cmd[4], cmd[1], cmd[2])}`;
        else rev += ` L${prevEnd[0]},${prevEnd[1]}`;
      }
      const fillD = `${top.d} L${pieces.at(-1).x1},${pieces.at(-1).y + pieces.at(-1).h}${rev} Z`;

      // 标签定位（同实体连续片合组，取最宽稳态片居中；按 contentY 对齐使顶部并入加厚不偏移标题基线）
      const contentYOf = (p) => p.y + (p.topExtra || 0);
      const labels = [];
      let group = [];
      const emitLabelForSubgroup = (sub) => {
        if (!sub.length) return;
        const widest = sub.reduce((a, b) => ((b.x1 - b.x0) > (a.x1 - a.x0) ? b : a));
        const gx0 = sub[0].x0, gx1 = sub.at(-1).x1;
        const flat = sub.every((p) => Math.abs(contentYOf(p) - contentYOf(sub[0])) < 0.01);
        const rawSpan = flat ? (gx1 - gx0) : (widest.x1 - widest.x0);
        const sidePad = rawSpan < 72 ? Math.max(3, Math.round(rawSpan * 0.07)) : 10;
        const leadSeam = renameSeams.find((s) => s.lineageId === lin.id && Math.abs(s.t - sub[0].t0) < 1e-4 && Math.abs(s.y0 - widest.y) < 0.5);
        const safeLeft = leadSeam ? Math.max(gx0, leadSeam.x + leadSeam.halfBadge + 4) : gx0;
        let cx = flat ? (gx0 + gx1) / 2 : (widest.x0 + widest.x1) / 2;
        let avail = rawSpan - sidePad;
        if (leadSeam) {
          const textHalf = tw(sub[0].seg.label, lin.role === "root" ? 13 : 11.5) / 2;
          if (cx - textHalf < safeLeft && gx1 - safeLeft >= 24) {
            cx = (safeLeft + (flat ? gx1 : widest.x1)) / 2;
            avail = Math.max(16, (flat ? gx1 : widest.x1) - safeLeft - 6);
          }
        }
        const headerH = lin.role === "frame" ? G.HEAD_H : titleHOf(lin);
        labels.push({ text: sub[0].seg.label, entityId: sub[0].seg.entityId, cx, y: contentYOf(widest), headerH, avail, seg: sub[0].seg, x0: gx0, x1: gx1, rawSpan });
      };
      const flush = () => {
        if (!group.length) return;
        const flat = group.every((p) => Math.abs(p.y - group[0].y) < 0.01);
        // 若长跨度 frame 因让位发生上下变道（如御药院中「入内内侍省」前后两段宽阔统辖期），在各宽平段分别给出标签，避免左半幅无名
        if (!flat && lin.role === "frame") {
          const plateaus = [];
          for (const p of group) {
            const last = plateaus.at(-1);
            if (last && Math.abs(last[0].y - p.y) < 0.01) last.push(p);
            else plateaus.push([p]);
          }
          const widePlateaus = plateaus.filter((pl) => (pl.at(-1).x1 - pl[0].x0) >= 130);
          if (widePlateaus.length >= 2) {
            for (const pl of widePlateaus) emitLabelForSubgroup(pl);
            group = [];
            return;
          }
        }
        emitLabelForSubgroup(group);
        group = [];
      };
      for (const p of pieces) {
        if (group.length && group[0].seg.entityId !== p.seg.entityId) flush();
        group.push(p);
      }
      flush();

      const rg = { band, run, pieces, joints, top, bottom, fillD, labels, x0: pieces[0].x0, x1: pieces.at(-1).x1 };
      runGeoms.push(rg);
      prevRunGeoms.push(rg);
    }
  }

  // ── 8. 跨谱系 Flow 流带（严格查询时刻 t 两侧实存片，杜绝 ±0.05 跨分界误命中）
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

  const flowSlotsAt = (tr) => {
    const isE2E = (o) => endToEndShapes.has(o.shape) && Math.abs(o.moment - tr.moment) < EPS_T
      && geomAt(o.source, o.moment, "before") && !geomAt(o.source, o.moment, "after")
      && geomAt(o.target, o.moment, "after") && !geomAt(o.target, o.moment, "before");
    const sameSrc = tm.transitions.filter((o) => o.source === tr.source && isE2E(o))
      .sort((a, b) => (geomAt(a.target, a.moment, "after")?.p.y ?? 0) - (geomAt(b.target, b.moment, "after")?.p.y ?? 0));
    const sameTgt = tm.transitions.filter((o) => o.target === tr.target && isE2E(o))
      .sort((a, b) => (geomAt(a.source, a.moment, "before")?.p.y ?? 0) - (geomAt(b.source, b.moment, "before")?.p.y ?? 0));
    const sIdx = Math.max(0, sameSrc.indexOf(tr)), sN = Math.max(1, sameSrc.length);
    const tIdx = Math.max(0, sameTgt.indexOf(tr)), tN = Math.max(1, sameTgt.length);
    return { sLo: sIdx / sN, sHi: (sIdx + 1) / sN, tLo: tIdx / tN, tHi: (tIdx + 1) / tN };
  };

  // 依据最终确定的各谱系纵向位置，对各机构内部的职事脉线行按跨带去向/来源排序（Bernstein 保序零交叉）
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
      } else if (row.inTrs.length && row.isTransferOnly) {
        const tr = row.inTrs[0];
        const srcY = centerYAt(tr.source, tr.moment, "before");
        const tgtY = centerYAt(linId, tr.moment, "after");
        if (srcY != null && tgtY != null) {
          bucket = srcY < tgtY - 1 ? 1 : 3;
          key = srcY;
        }
      }
      return { row, bucket, key, origIdx };
    });
    annotated.sort((a, b) => a.bucket - b.bucket || a.key - b.key || a.origIdx - b.origIdx);
    plan.rows = annotated.map((item, idx) => {
      item.row.rowIdx = idx;
      return item.row;
    });
  }

  const dutyRowY = (lin, piece, rowIdx) => (piece.y + (piece.topExtra || 0)) + titleHOf(lin) + 4 + rowIdx * G.DUTY_ROW + G.DUTY_ROW / 2;
  const dutyJointX = (g, piece, t, side) => {
    const jt = g.joints?.find((j) => Math.abs(j.b.t0 - t) < 1e-3);
    if (jt) return side === "out" ? jt.wa : jt.wb;
    const hw = Math.min(gapHalfAt(t), (piece.x1 - piece.x0) * 0.42);
    return side === "out"
      ? Math.max(piece.x0 + 4, x(t) - hw)
      : Math.min(piece.x1 - 4, x(t) + hw);
  };
  // 在交界缝 Δ_k 内为 #20 跨带脉线挑选处于纸底留白区（不压边框线）的顺向箭头参数 u ∈ (0, 1)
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
        if (jt) {
          const yt = sCurveYAt(jt.wa, jt.a.y, jt.wb, jt.b.y, xq);
          const yb = sCurveYAt(jt.wa, jt.a.y + jt.a.h, jt.wb, jt.b.y + jt.b.h, xq);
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
  const handledBundleMoments = new Set();
  for (const tr of tm.transitions) {
    const xm = x(tr.moment);
    const hw = gapHalfAt(tr.moment);
    const xs = xm - hw, xe = xm + hw;

    if (tr.shape === "reorganize" && reorgBundleMoments.has(tr.moment.toFixed(3))) {
      const mk = tr.moment.toFixed(3);
      if (handledBundleMoments.has(mk)) continue;
      handledBundleMoments.add(mk);
      const group = tm.transitions.filter((o) => o.shape === "reorganize" && o.moment.toFixed(3) === mk);
      const srcMap = new Map(), tgtMap = new Map();
      for (const o of group) {
        if (!srcMap.has(o.source)) { const g0 = geomAt(o.source, o.moment, "before"); if (g0) srcMap.set(o.source, { tr: o, geom: g0 }); }
        if (!tgtMap.has(o.target)) { const g1 = geomAt(o.target, o.moment, "after"); if (g1) tgtMap.set(o.target, { tr: o, geom: g1 }); }
      }
      const srcs = [...srcMap.values()].sort((a, b) => a.geom.p.y - b.geom.p.y);
      const tgts = [...tgtMap.values()].sort((a, b) => a.geom.p.y - b.geom.p.y);
      if (srcs.length >= 2 && tgts.length >= 2) {
        const rx0 = Math.max(...srcs.map((s) => (Math.abs(s.geom.g.x1 - xm) <= hw + 8 ? s.geom.g.x1 : xs)));
        const rx1 = Math.min(...tgts.map((t) => (Math.abs(t.geom.g.x0 - xm) <= hw + 8 ? t.geom.g.x0 : xe)));
        const cx = (rx0 + rx1) / 2;
        const waistW = Math.min(14, Math.max(10, (rx1 - rx0) * 0.24));
        const wx0 = cx - waistW / 2, wx1 = cx + waistW / 2;
        const avgSrcY = srcs.reduce((s, o) => s + o.geom.p.y + o.geom.p.h / 2, 0) / srcs.length;
        const avgTgtY = tgts.reduce((s, o) => s + o.geom.p.y + o.geom.p.h / 2, 0) / tgts.length;
        const midY = (avgSrcY + avgTgtY) / 2;
        const waistH = Math.min(46, Math.max(28, Math.max(srcs.length, tgts.length) * 11.5));
        const wy0 = midY - waistH / 2, wy1 = midY + waistH / 2;
        const incoming = srcs.map((s, idx) => ({
          xs: Math.abs(s.geom.g.x1 - xm) <= hw + 8 ? s.geom.g.x1 : xs,
          xe: wx0,
          sTop: s.geom.p.y,
          sBot: s.geom.p.y + s.geom.p.h,
          tTop: wy0 + (idx / srcs.length) * waistH,
          tBot: wy0 + ((idx + 1) / srcs.length) * waistH,
        }));
        const outgoing = tgts.map((t, idx) => ({
          xs: wx1,
          xe: Math.abs(t.geom.g.x0 - xm) <= hw + 8 ? t.geom.g.x0 : xe,
          sTop: wy0 + (idx / tgts.length) * waistH,
          sBot: wy0 + ((idx + 1) / tgts.length) * waistH,
          tTop: t.geom.p.y,
          tBot: t.geom.p.y + t.geom.p.h,
        }));
        const allY = [...srcs.flatMap((s) => [s.geom.p.y, s.geom.p.y + s.geom.p.h]), ...tgts.flatMap((t) => [t.geom.p.y, t.geom.p.y + t.geom.p.h])];
        ribbons.push({
          tr: {
            ...tr,
            sourceNames: srcs.map((s) => tm.titleOf(s.tr.sourceEntity)),
            targetNames: tgts.map((t) => tm.titleOf(t.tr.targetEntity)),
          },
          kind: "reorg_bundle",
          xs: rx0,
          xe: rx1,
          sTop: Math.min(...allY),
          sBot: Math.max(...allY),
          incoming,
          outgoing,
          waist: { x: wx0, y: wy0 - 2.5, w: waistW, h: waistH + 5, cx, cy: midY },
        });
        continue;
      }
    }

    if (tr.shape === "merge_partial") {
      const src = geomAt(tr.source, tr.moment, "before") || geomAt(tr.source, tr.moment, "after");
      const dstAfter = geomAt(tr.target, tr.moment, "after") || geomAt(tr.target, tr.moment, "before");
      if (!src || !dstAfter) continue;
      const sTop = src.p.y + src.p.h * 0.2;
      const sBot = src.p.y + src.p.h * 0.8;
      const fromBelow = (src.p.y + src.p.h / 2) >= (dstAfter.p.y + dstAfter.p.h / 2);
      const yEdge = fromBelow ? (dstAfter.p.y + dstAfter.p.h) : dstAfter.p.y;
      ribbons.push({
        tr, kind: "merge_partial", xs, xe: Math.max(xs + 14, xe),
        sTop, sBot, yEdge, fromBelow, fillLineage: tr.source,
      });
    } else if (tr.shape === "merge_into" || tr.shape === "merge_synth" || tr.shape === "split_out" || tr.shape === "split_whole") {
      // 严格按时刻 t_k 处源/目标的实际端点拓扑（2×2 边界态）路由几何形态，杜绝流带悬空或斜切穿透未断带体：
      // 1) srcEnds && tgtStarts   -> 端对端全高流带（merge_synth / split_whole）
      // 2) srcEnds && !tgtStarts  -> 端对边汇入（merge_fusion / merge_into）
      // 3) !srcEnds && tgtStarts  -> 边对端分出（split_out）
      // 4) !srcEnds && !tgtStarts -> 边对边平行桥接（edge_transfer）
      const srcBefore = geomAt(tr.source, tr.moment, "before");
      const srcAfter = geomAt(tr.source, tr.moment, "after");
      const dstBefore = geomAt(tr.target, tr.moment, "before");
      const dstAfter = geomAt(tr.target, tr.moment, "after");
      const src = srcBefore || srcAfter;
      const dst = dstAfter || dstBefore;
      if (!src || !dst) continue;
      const srcEnds = Boolean(srcBefore && !srcAfter);
      const tgtStarts = Boolean(dstAfter && !dstBefore);
      if (srcEnds && tgtStarts) {
        const { sLo, sHi, tLo, tHi } = flowSlotsAt(tr);
        const split = tr.shape === "split_whole" || tr.shape === "split_out";
        const rx0 = Math.abs(srcBefore.g.x1 - xm) <= hw + 6 ? srcBefore.g.x1 : xs;
        const rx1 = Math.abs(dstAfter.g.x0 - xm) <= hw + 6 ? dstAfter.g.x0 : xe;
        ribbons.push({
          tr, kind: split ? "split_whole" : "merge_synth", xs: rx0, xe: Math.max(rx0 + 10, rx1),
          sTop: srcBefore.p.y + sLo * srcBefore.p.h,
          sBot: srcBefore.p.y + sHi * srcBefore.p.h,
          tTop: dstAfter.p.y + tLo * dstAfter.p.h,
          tBot: dstAfter.p.y + tHi * dstAfter.p.h,
        });
      } else if (srcEnds && !tgtStarts) {
        const fromBelow = (srcBefore.p.y + srcBefore.p.h / 2) >= (dst.p.y + dst.p.h / 2);
        const rx0 = Math.abs(srcBefore.g.x1 - xm) <= hw + 6 ? srcBefore.g.x1 : xs;
        const dstJoint = dst.g.joints?.find((j) => Math.abs(j.b.t0 - tr.moment) < 1e-3);
        if (fromBelow && dstBefore && dstJoint?.fusionCuspX != null) {
          ribbons.push({
            tr, kind: "merge_fusion", fromBelow: true, xs: rx0, xe: dstJoint.wb, cuspX: dstJoint.fusionCuspX,
            sTop: srcBefore.p.y, sBot: srcBefore.p.y + srcBefore.p.h,
            yOld: dstBefore.p.y + dstBefore.p.h, yNew: dst.p.y + dst.p.h, fillLineage: tr.target,
          });
        } else if (!fromBelow && dstBefore && dstJoint?.topFusionCuspX != null) {
          ribbons.push({
            tr, kind: "merge_fusion", fromBelow: false, xs: rx0, xe: dstJoint.wb, cuspX: dstJoint.topFusionCuspX,
            sTop: srcBefore.p.y, sBot: srcBefore.p.y + srcBefore.p.h,
            yOld: dstBefore.p.y, yNew: dst.p.y, fillLineage: tr.target,
          });
        } else {
          const yEdge = fromBelow ? (dst.p.y + dst.p.h) : dst.p.y;
          const dstEdgeAt = (xq) => {
            if (!dstJoint || !(fromBelow ? dstJoint.botChange : dstJoint.topChange)) return yEdge;
            const ya = fromBelow ? (dstJoint.a.y + dstJoint.a.h) : dstJoint.a.y;
            const yb = fromBelow ? (dstJoint.b.y + dstJoint.b.h) : dstJoint.b.y;
            return sCurveYAt(dstJoint.wa, ya, dstJoint.wb, yb, xq);
          };
          const sibs = tm.transitions.filter((o) => endToEndShapes.has(o.shape) && Math.abs(o.moment - tr.moment) < EPS_T && o.target === tr.target)
            .filter((o) => {
              const sb = geomAt(o.source, o.moment, "before"), sa = geomAt(o.source, o.moment, "after");
              const db = geomAt(o.target, o.moment, "before"), da = geomAt(o.target, o.moment, "after");
              if (!(sb && !sa && (da || db) && Boolean(db))) return false;
              const fb = (sb.p.y + sb.p.h / 2) >= ((da || db).p.y + (da || db).p.h / 2);
              return fb === fromBelow;
            })
            .sort((a, b) => {
              const ay = geomAt(a.source, a.moment, "before").p.y;
              const by = geomAt(b.source, b.moment, "before").p.y;
              return fromBelow ? (ay - by) : (by - ay);
            });
          const slotIdx = Math.max(0, sibs.indexOf(tr)), slotN = Math.max(1, sibs.length);
          const rx1 = Math.max(rx0 + 14, xe);
          const totalMouth = slotN === 1
            ? Math.min(22, Math.max(12, (rx1 - rx0) * 0.58))
            : Math.min(Math.max(18, (rx1 - rx0) * 0.78), 12.5 * slotN);
          const landStart = rx1 - totalMouth;
          const landL = landStart + (slotIdx / slotN) * totalMouth;
          const landR = landStart + ((slotIdx + 1) / slotN) * totalMouth;
          const edgeSamples = [0, 0.25, 0.5, 0.75, 1].map((u) => {
            const xq = landL + (landR - landL) * u;
            return [xq, dstEdgeAt(xq)];
          });
          ribbons.push({
            tr, kind: "merge_into", xs: rx0, xe: rx1,
            sTop: srcBefore.p.y, sBot: srcBefore.p.y + srcBefore.p.h,
            landL, landR, yEdgeL: dstEdgeAt(landL), yEdgeR: dstEdgeAt(landR), edgeSamples,
            yEdge, fromBelow, fillLineage: tr.target,
          });
        }
      } else if (!srcEnds && tgtStarts) {
        const refSrcP = (srcAfter || src).p;
        const toBelow = (dstAfter.p.y + dstAfter.p.h / 2) >= (refSrcP.y + refSrcP.h / 2);
        const srcJoint = src.g.joints?.find((j) => Math.abs(j.b.t0 - tr.moment) < 1e-3);
        const rx1 = Math.abs(dstAfter.g.x0 - xm) <= hw + 8 ? dstAfter.g.x0 : xe;
        const sibs = tm.transitions.filter((o) => endToEndShapes.has(o.shape) && Math.abs(o.moment - tr.moment) < EPS_T && o.source === tr.source)
          .filter((o) => {
            const sb = geomAt(o.source, o.moment, "before"), sa = geomAt(o.source, o.moment, "after");
            const db = geomAt(o.target, o.moment, "before"), da = geomAt(o.target, o.moment, "after");
            if (!((sb && sa) && (da && !db))) return false;
            const tb = (da.p.y + da.p.h / 2) >= ((sa || sb).p.y + (sa || sb).p.h / 2);
            return tb === toBelow;
          })
          // 由近及远排序：idx=0 最贴近母体，idx=slotN-1 最外侧，数学保证 0 交叉
          .sort((a, b) => {
            const ay = geomAt(a.target, a.moment, "after").p.y;
            const by = geomAt(b.target, b.moment, "after").p.y;
            return toBelow ? (ay - by) : (by - ay);
          });
        const slotIdx = Math.max(0, sibs.indexOf(tr)), slotN = Math.max(1, sibs.length);
        if (toBelow && srcAfter && srcJoint?.splitCuspX != null) {
          const yInner = srcAfter.p.y + srcAfter.p.h;
          const xInner = srcJoint.splitCuspX;
          const xOuter = srcJoint.splitStartX ?? srcJoint.wa;
          const yOuter = srcJoint.splitStartY ?? (srcBefore.p.y + srcBefore.p.h);
          const u0 = slotIdx / slotN, u1 = (slotIdx + 1) / slotN;
          const pTop = [xInner + (xOuter - xInner) * u0, yInner + (yOuter - yInner) * u0];
          const pBot = [xInner + (xOuter - xInner) * u1, yInner + (yOuter - yInner) * u1];
          ribbons.push({
            tr, kind: "split_fusion", toBelow: true,
            xs: pBot[0], xe: rx1, cuspX: pTop[0],
            yOld: pTop[1], yNew: pBot[1], pTop, pBot, coverY: yInner - 1.5,
            tTop: dstAfter.p.y, tBot: dstAfter.p.y + dstAfter.p.h, fillLineage: tr.source,
          });
        } else if (!toBelow && srcAfter && srcJoint?.topSplitCuspX != null) {
          const yInner = srcAfter.p.y;
          const xInner = srcJoint.topSplitCuspX;
          const xOuter = srcJoint.topSplitStartX ?? srcJoint.wa;
          const yOuter = srcJoint.topSplitStartY ?? srcBefore.p.y;
          const u0 = slotIdx / slotN, u1 = (slotIdx + 1) / slotN;
          const pBot = [xInner + (xOuter - xInner) * u0, yInner + (yOuter - yInner) * u0];
          const pTop = [xInner + (xOuter - xInner) * u1, yInner + (yOuter - yInner) * u1];
          ribbons.push({
            tr, kind: "split_fusion", toBelow: false,
            xs: pTop[0], xe: rx1, cuspX: pBot[0],
            yOld: pBot[1], yNew: pTop[1], pTop, pBot, coverY: yInner + 1.5,
            tTop: dstAfter.p.y, tBot: dstAfter.p.y + dstAfter.p.h, fillLineage: tr.source,
          });
        } else {
          const yEdge = toBelow ? (refSrcP.y + refSrcP.h) : refSrcP.y;
          const srcEdgeAt = (xq) => {
            if (!srcJoint || !(toBelow ? srcJoint.botChange : srcJoint.topChange)) return yEdge;
            if (toBelow && srcJoint.retractEndX != null && xq >= srcJoint.retractEndX - 1e-3) {
              return srcJoint.b.y + srcJoint.b.h;
            }
            const ya = toBelow ? (srcJoint.a.y + srcJoint.a.h) : srcJoint.a.y;
            const yb = toBelow ? (srcJoint.b.y + srcJoint.b.h) : srcJoint.b.y;
            const endX = (toBelow && srcJoint.retractEndX != null) ? srcJoint.retractEndX : srcJoint.wb;
            return sCurveYAt(srcJoint.wa, ya, endX, yb, xq);
          };
          const departStart = (toBelow && srcJoint?.retractEndX != null) ? srcJoint.retractEndX : xs;
          const rx0 = Math.min(rx1 - 10, departStart);
          const spanW = Math.max(10, rx1 - rx0);
          const totalMouth = slotN === 1
            ? Math.min(20, Math.max(9, spanW * 0.56))
            : Math.min(Math.max(14, spanW * 0.76), 12 * slotN);
          const revIdx = slotN - 1 - slotIdx;
          const depL = rx0 + (revIdx / slotN) * totalMouth;
          const depR = rx0 + ((revIdx + 1) / slotN) * totalMouth;
          const edgeSamples = [0, 0.25, 0.5, 0.75, 1].map((u) => {
            const xq = depL + (depR - depL) * u;
            return [xq, srcEdgeAt(xq)];
          });
          ribbons.push({
            tr, kind: "split_out", xs: rx0, xe: rx1,
            depL, depR, yEdgeL: srcEdgeAt(depL), yEdgeR: srcEdgeAt(depR), edgeSamples,
            tTop: dstAfter.p.y, tBot: dstAfter.p.y + dstAfter.p.h,
            yEdge: srcEdgeAt((depL + depR) / 2), toBelow, fillLineage: tr.target,
          });
        }
      } else {
        const sTop = src.p.y + src.p.h * 0.2;
        const sBot = src.p.y + src.p.h * 0.8;
        const fromBelow = (src.p.y + src.p.h / 2) >= (dst.p.y + dst.p.h / 2);
        const yEdge = fromBelow ? (dst.p.y + dst.p.h) : dst.p.y;
        ribbons.push({
          tr, kind: "merge_partial", xs, xe: Math.max(xs + 14, xe),
          sTop, sBot, yEdge, fromBelow, fillLineage: tr.source,
        });
      }
    } else if (tr.shape === "reorganize") {
      const src = geomAt(tr.source, tr.moment, "before");
      const tgt = geomAt(tr.target, tr.moment, "after");
      if (!src || !tgt) continue;
      const sameSrc = tm.transitions.filter((o) => o.shape === "reorganize" && Math.abs(o.moment - tr.moment) < EPS_T && o.source === tr.source)
        .sort((a, b) => ((geomAt(a.target, a.moment, "after")?.p.y ?? 0) - (geomAt(b.target, b.moment, "after")?.p.y ?? 0)));
      const sameTgt = tm.transitions.filter((o) => o.shape === "reorganize" && Math.abs(o.moment - tr.moment) < EPS_T && o.target === tr.target)
        .sort((a, b) => ((geomAt(a.source, a.moment, "before")?.p.y ?? 0) - (geomAt(b.source, b.moment, "before")?.p.y ?? 0)));
      const sIdx = Math.max(0, sameSrc.indexOf(tr)), sN = Math.max(1, sameSrc.length);
      const tIdx = Math.max(0, sameTgt.indexOf(tr)), tN = Math.max(1, sameTgt.length);
      const rx0 = Math.abs(src.g.x1 - xm) <= hw + 6 ? src.g.x1 : xs;
      const rx1 = Math.abs(tgt.g.x0 - xm) <= hw + 6 ? tgt.g.x0 : xe;
      ribbons.push({
        tr, kind: "reorganize", xs: rx0, xe: Math.max(rx0 + 10, rx1),
        sTop: src.p.y + (sIdx / sN) * src.p.h,
        sBot: src.p.y + ((sIdx + 1) / sN) * src.p.h,
        tTop: tgt.p.y + (tIdx / tN) * tgt.p.h,
        tBot: tgt.p.y + ((tIdx + 1) / tN) * tgt.p.h,
      });
    } else if (tr.shape === "duty" || tr.shape === "duty_shared") {
      if (!showDuty) continue;
      const bind = dutyLinkBindings.get(tr);
      const src = geomAt(tr.source, tr.moment, "before") || geomAt(tr.source, tr.moment, "after");
      const tgt = geomAt(tr.target, tr.moment, "after") || geomAt(tr.target, tr.moment, "before");
      if (!src || !tgt) continue;
      const uLin = lineages.get(tr.source), vLin = lineages.get(tr.target);
      if (bind && uLin && vLin && Number.isFinite(bind.srcRow?.rowIdx) && Number.isFinite(bind.tgtRow?.rowIdx)) {
        const ax0 = dutyJointX(src.g, src.p, tr.moment, "out");
        const ax1 = Math.max(ax0 + 4, dutyJointX(tgt.g, tgt.p, tr.moment, "in"));
        const sy = dutyRowY(uLin, src.p, bind.srcRow.rowIdx);
        const ty = dutyRowY(vLin, tgt.p, bind.tgtRow.rowIdx);
        const arrowU = pickOpenPaperArrowU(ax0, sy, ax1, ty, tr.moment);
        ribbons.push({ tr, kind: tr.shape, xs: ax0, xe: ax1, sy, ty, arrowU, isVeinFlow: true });
      } else {
        const toBelow = (tgt.p.y + tgt.p.h / 2) >= (src.p.y + src.p.h / 2);
        const sy = toBelow ? (src.p.y + src.p.h - 1) : (src.p.y + 1);
        const ty = toBelow ? (tgt.p.y + 1) : (tgt.p.y + tgt.p.h - 1);
        const ax0 = Math.max(plotLeft + 4, Math.min(plotRight - 18, xm - Math.min(8, hw)));
        const ax1 = Math.max(ax0 + 6, Math.min(plotRight - 4, xm + Math.min(8, hw)));
        ribbons.push({ tr, kind: tr.shape, xs: ax0, xe: ax1, sy, ty });
      }
    } else {
      const src = geomAt(tr.source, tr.moment, "before") || geomAt(tr.source, tr.moment, "after");
      const tgt = geomAt(tr.target, tr.moment, "after") || geomAt(tr.target, tr.moment, "before");
      if (!src || !tgt) continue;
      const toBelow = (tgt.p.y + tgt.p.h / 2) >= (src.p.y + src.p.h / 2);
      const sy = toBelow ? (src.p.y + src.p.h - 1) : (src.p.y + 1);
      const ty = toBelow ? (tgt.p.y + 1) : (tgt.p.y + tgt.p.h - 1);
      const ax0 = Math.max(plotLeft + 4, Math.min(plotRight - 18, xm - Math.min(8, hw)));
      const ax1 = Math.max(ax0 + 6, Math.min(plotRight - 4, xm + Math.min(8, hw)));
      ribbons.push({ tr, kind: tr.shape, xs: ax0, xe: ax1, sy, ty });
    }
  }

  // 暂并后复置析回：按 #05 实线实色上下对称敞口分出（零虚线、零穿边交叉）
  for (const m of activeMerges) {
    if (!Number.isFinite(m.end)) continue;
    const srcBefore = geomAt(m.target, m.end, "before");
    const srcAfter = geomAt(m.target, m.end, "after");
    const tgtAfter = geomAt(m.source, m.end, "after");
    if (!srcBefore || !srcAfter || !tgtAfter) continue;
    const srcJoint = srcBefore.g.joints?.find((j) => Math.abs(j.b.t0 - m.end) < 1e-3);
    const cuspX = m.fromBelow ? srcJoint?.splitCuspX : srcJoint?.topSplitCuspX;
    if (!srcJoint || cuspX == null) continue;
    const yNew = m.fromBelow ? (srcBefore.p.y + srcBefore.p.h) : srcBefore.p.y;
    const yOld = m.fromBelow ? (srcAfter.p.y + srcAfter.p.h) : srcAfter.p.y;
    ribbons.push({
      tr: {
        label: tm.labelOf(m.end),
        sourceEntity: srcBefore.p.seg.entityId,
        targetEntity: tgtAfter.p.seg.entityId,
        text: `自${srcBefore.p.seg.label}分出复置${tgtAfter.p.seg.label}`,
      },
      kind: "split_fusion",
      toBelow: m.fromBelow,
      xs: srcJoint.wa,
      xe: tgtAfter.g.x0,
      cuspX,
      yOld,
      yNew,
      tTop: tgtAfter.p.y,
      tBot: tgtAfter.p.y + tgtAfter.p.h,
      fillLineage: m.target,
    });
  }

  // ── 8b. 标题自动避让跨轨流带：若外框顶栏文字（如盐铁部、度支部）恰好落在斜穿流带上，自动滑移到同段最宽的无流带空白处居中
  const ribbonBBox = (rb) => {
    const ys = [rb.sTop, rb.sBot, rb.tTop, rb.tBot, rb.yOld, rb.yNew, rb.yEdge, rb.ySrcEdge, rb.yDstEdge, rb.sy, rb.ty].filter(Number.isFinite);
    if (!ys.length) return null;
    return { x0: Math.min(rb.xs, rb.xe) - 5, x1: Math.max(rb.xs, rb.xe) + 5, y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const ribbonBoxes = ribbons.map(ribbonBBox).filter(Boolean);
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
      // 合并障碍区间并提取全部无遮挡空白区间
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
      // 优先挑选能放下完整文字且距原中心最近的空白区间，否则选最宽空白区间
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

  // ── 9. 职事脉线（常设存留沿谱系连续跟弯，#20 移交脉线在 Δ_k 交界缝两端零斜率平滑交接）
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
          if (hasIn) {
            gx0 = dutyJointX(g, sub[0], span.start, "in");
          } else if (span.start > sub[0].t0 + 1e-4) {
            gx0 = Math.max(sub[0].x0 + 6.5, x(span.start));
          } else {
            const flatStart = prevJt && (prevJt.topChange || prevJt.botChange) ? prevJt.wb : sub[0].x0;
            gx0 = flatStart + (span.startDot ? 5.5 : (hasStartCap ? 8.5 : 6.5));
          }

          let gx1;
          if (hasOut) {
            gx1 = dutyJointX(g, sub.at(-1), span.end, "out");
          } else if (span.end < sub.at(-1).t1 - 1e-4) {
            gx1 = Math.min(sub.at(-1).x1 - 6.5, x(span.end));
          } else {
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

          // 按水平层级平台与更名阶段分段标注脉线名称（同阶段各脉线纵向严格成列对齐，不跨改名虚线，且自动避让跨轨流带）
          const plateaus = [];
          for (const pc of sub) {
            const last = plateaus.at(-1);
            if (last && Math.abs(cY(last.pieces.at(-1)) - cY(pc)) <= 1 && last.entityId === pc.seg.entityId) {
              last.pieces.push(pc);
            } else {
              plateaus.push({ entityId: pc.seg.entityId, pieces: [pc] });
            }
          }
          // 相邻同实体名但发生纵向移道的过渡短段（如 1126..1126.1 内药局回迁后的 1 个月短片）仅保留较宽主段标签，避免同实体紧邻重标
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
              if (cand === widestCand || cand.avail >= Math.max(44, fullTextW + 10)) {
                labels.push(cand);
              }
            }
          }
          const primary = labels[0] || { x: (gx0 + gx1) / 2, y: cY(sub[0]) + off, avail: Math.max(0, gx1 - gx0 - 16), isNested: Boolean(sub[0].isNested), entityId: sub[0].seg.entityId };
          veins.push({
            d,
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

  // ── 10. 编制胶囊
  const capsules = [];
  for (const host of lineages.values()) {
    const rootGeoms = runGeoms.filter((g) => g.band.lineage === host);
    const dutyH = dutyRowsOf(host) ? dutyRowsOf(host) * G.DUTY_ROW + 3 : 0;
    staffOf(host).slice(0, STAFF_MAX).forEach((item, row) => {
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
          const fadeRight = bandFadeRight && span.end >= r1 - 0.5;
          const leftBound = prevJt && (prevJt.topChange || prevJt.botChange) ? prevJt.wb : (sub[0].x0 + (hasStartCap ? 4.8 : 1.5));
          const rightBound = nextJt && (nextJt.topChange || nextJt.botChange) ? nextJt.wa : (sub.at(-1).x1 - (fadeRight ? 0 : 2.0));
          // stroke-width=12.2 且 round 端帽向左右各延伸 6.1px，预留 6.6px 使圆端严格落在边框内侧
          const capR = 6.6;
          const cx0 = Math.max(leftBound + capR, x(span.start) + (x(span.start) <= sub[0].x0 + 2 ? capR : 4));
          const cx1 = fadeRight
            ? (rightBound - capR)
            : Math.min(rightBound - capR, x(span.end) - (x(span.end) >= sub.at(-1).x1 - 2 ? capR : 4));
          if (cx1 - cx0 < 8) continue;
          const cY = (p) => p.y + (p.topExtra || 0);
          let d = `M${cx0},${cY(sub[0]) + off}`;
          for (let k = 0; k < sub.length - 1; k += 1) {
            const a = sub[k], b = sub[k + 1];
            const jt = g.joints[g.pieces.indexOf(a)];
            if (jt && Math.abs(cY(a) - cY(b)) > 0.01) d += ` H${jt.wa} ${sCurve(jt.wa, cY(a) + off, jt.wb, cY(b) + off)}`;
          }
          d += ` H${cx1}`;
          const widest = sub.reduce((a, b) => ((Math.min(cx1, b.x1) - Math.max(cx0, b.x0)) > (Math.min(cx1, a.x1) - Math.max(cx0, a.x0)) ? b : a));
          const lx0 = Math.max(cx0 + 12, widest.x0), lx1 = Math.min(cx1 - (fadeRight ? 26 : 4), widest.x1);
          capsules.push({
            d, item, span, off, host, x0: cx0, x1: cx1, y: cY(sub[0]) + off, yEnd: cY(sub.at(-1)) + off, fadeRight,
            labelX: (lx0 + lx1) / 2, labelY: cY(widest) + off, labelAvail: Math.max(0, lx1 - lx0 - 8),
            startAttested: Boolean(span.startLabel && !/未载|显示范围/.test(span.startLabel)),
            endAbolished: Boolean(!fadeRight && span.endLabel && !/未载|显示范围/.test(span.endLabel)),
          });
        }
      }
    });
  }

  // ── 11. 内容下沿与带垂直引导线的事件注记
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
    // 计算引导线起点 y（取该时刻主图最底部元素下沿）
    let anchorY = root ? (posAt(root, Math.min(r1 - 1e-4, Math.max(r0 + 1e-4, ev.moment))).y + posAt(root, Math.min(r1 - 1e-4, Math.max(r0 + 1e-4, ev.moment))).h) : contentBottom;
    for (const g of runGeoms) {
      for (const p of g.pieces) {
        if (cx >= p.x0 - 2 && cx <= p.x1 + 2) anchorY = Math.max(anchorY, p.y + p.h);
      }
    }
    callouts.push({ ev, cx, anchorY, lx0, lx1, alignRight, row, y: calloutTop + row * G.CALLOUT_ROW, text, maxW: w - 16, iconKind: ev.iconKind || "rename" });
  }
  let cursorY = calloutTop + (rowsEnd.length ? Math.min(6, rowsEnd.length) * G.CALLOUT_ROW + 8 : 0);

  // ── 12. 底部未载下属卡片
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

  // ── 13. 模型透视（X-Ray）解剖层几何：直接暴露真实计算的稳态片 S_k 与膨胀交界缝 Δ_k = [x_k^-, x_k^+]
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
        if (j.topChange) { pushDot(j.wa, j.a.y); pushDot(j.wb, j.b.y); }
        if (j.botChange) { pushDot(j.wa, j.a.y + j.a.h); pushDot(j.wb, j.b.y + j.b.h); }
      }
    }
    for (const rb of ribbons) {
      if (rb.kind === "reorg_bundle") {
        for (const st of [...rb.incoming, ...rb.outgoing]) {
          pushDot(st.xs, st.sTop); pushDot(st.xs, st.sBot);
          pushDot(st.xe, st.tTop); pushDot(st.xe, st.tBot);
        }
        continue;
      }
      if (rb.sTop != null) { pushDot(rb.xs, rb.sTop); pushDot(rb.xs, rb.sBot); }
      if (rb.tTop != null) { pushDot(rb.xe, rb.tTop); pushDot(rb.xe, rb.tBot); }
      if (rb.yNew != null) pushDot(rb.kind === "split_fusion" ? rb.xs : rb.xe, rb.yNew);
      if (rb.cuspX != null && rb.yOld != null) pushDot(rb.cuspX, rb.yOld);
      if (rb.yEdge != null) pushDot(rb.kind === "split_out" ? rb.xs : rb.xe, rb.yEdge);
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
        index: i + 1,
        t0,
        t1,
        x0: sx0,
        x1: Math.max(sx0, sx1),
        label0: tm.labelOf(t0),
        label1: t1 >= 1278.5 ? "宋末" : tm.labelOf(t1),
        activeCount: activeDesc.length,
        summary: activeDesc.join(" · ") || "空窗期",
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
            if (j.topChange || j.botChange) ops.push(`${j.b.seg.label}：纵向过渡曲线`);
            if (j.rename) ops.push(`改名：${j.a.seg.label}→${j.b.seg.label}`);
          }
        }
      }
      for (const tr of tm.transitions) {
        if (Math.abs(tr.moment - tk) < 1e-3) {
          ops.push(`Flow（${tr.label}：${tm.titleOf(tr.sourceEntity)}→${tm.titleOf(tr.targetEntity)}）`);
        }
      }
      for (const m of activeMerges) {
        if (Math.abs(m.end - tk) < 1e-3) {
          const uLin = lineages.get(m.source), vLin = lineages.get(m.target);
          ops.push(`复置析回（${segAt(vLin, tk - 1e-4)?.label || ""} → ${segAt(uLin, tk + 1e-4)?.label || ""}）`);
        }
      }
      gaps.push({
        index: gapSeq,
        t: tk,
        xm: x(tk),
        x0: gx0,
        x1: gx1,
        hw,
        timeLabel: tm.labelOf(tk),
        ops: [...new Set(ops)],
      });
    }

    const bannerY = cursorY + 4;
    cursorY = bannerY + 22;
    xraySpec = {
      barY: xrayBarY,
      barH: 20,
      zoneTop: xrayBarY + 20,
      zoneBottom: contentBottom + 4,
      bannerY,
      slices,
      gaps,
      instantCuts,
      tangentDots,
    };
  }

  const ruleMarks = placeRuleMarks(tm, { x, segAt, posAt, capsules: showStaff ? capsules : [], showDuty, showStaff, titleHOf });

  return {
    root, frames, D, topY, rootInsideY, mainBottom, contentBottom, bottom: cursorY,
    runGeoms, renameSeams, restoreBridges, ribbons, veins, capsules: showStaff ? capsules : [],
    callouts, supCards, subCards, ruleMarks, xray: xraySpec,
    breaks, posAt, segAt, contentH, titleHOf,
  };
}
