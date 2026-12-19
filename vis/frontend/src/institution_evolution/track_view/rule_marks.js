import { dutyRole } from "./rule_events.js";
import { isDutyCode, isOfficeDutyCode, isStaffOpCode } from "../evolution_rules.js";
import { sCurve } from "./port_flow.js";
import { buildRuleMarkFact } from "./fact_provenance.js";
import { OFFICE_DUTY_SUB_H } from "./row_packing.js";

// #20a 只有同一事件中明确省罢/恢复的专官才可作为兼领线落点。
// 多名候选或无配套证据时仍连接机构，不猜测哪一个职位被替代。
function linkConcurrentOffices(marks, capsules) {
  const pending = new Map();
  for (const mark of marks.filter(m => m.code === 20).sort((a,b) => a.moment-b.moment)) {
    for (const b of mark.anchors.filter(a => a.domain === "institution" && a.role === "target")) {
      const start = b.op === "Assign";
      const related = marks.filter(m => m.code === (start ? 19 : 18) && m.moment === mark.moment
        && m.eventId != null && m.eventId === mark.eventId);
      const matches = related.flatMap(m => m.anchors.filter(a => a.domain === "staff" && a.host === b.id
        && a.capsule.span[start ? "end" : "start"] === mark.moment));
      const key = JSON.stringify([b.row.sourceIds, b.id]);
      const prior = pending.get(key);
      pending.delete(key);
      if (matches.length !== 1) continue;
      const [office] = matches;
      b.y = office.y;
      b.dedicated = office.id;
      if (start) {
        pending.set(key,{ b, mark });
      } else if (prior && prior.b.dedicated === office.id && prior.mark.moment < mark.moment
        && !capsules.some(c => c.item.org === b.id && c.item.official === office.id
          && c.span.start < mark.moment && c.span.end > prior.mark.moment)) {
        prior.b.concurrentEnd = { x:mark.x, y:b.y };
        b.restored = true;
      }
    }
  }
}

export function placeRuleMarks(tm, { x, segAt, posAt, capsules, runGeoms = [], showDuty, showStaff, titleHOf, plotLeft = -Infinity, plotRight = Infinity }) {
  const lineages = new Map([...tm.lineages.values()].flatMap(lin => lin.members.map(id => [id, lin])));
  const piecesByLin = new Map();
  for (const rg of runGeoms || []) {
    const lid = rg.band?.lineage?.id;
    if (lid == null) continue;
    if (!piecesByLin.has(lid)) piecesByLin.set(lid, []);
    for (const p of rg.pieces || []) {
      if (!p.stub) piecesByLin.get(lid).push(p);
    }
  }
  const drawnSpanOf = (lin, seg) => {
    if (!lin || !seg) return null;
    const pcs = piecesByLin.get(lin.id);
    if (!pcs?.length) return null;
    const matched = pcs.filter((p) => p.seg === seg || (p.t0 < seg.end - 1e-4 && p.t1 > seg.start + 1e-4));
    if (!matched.length) return null;
    const x0 = Math.min(...matched.map((p) => p.x0));
    const x1 = Math.max(...matched.map((p) => p.x1));
    return x1 > x0 ? { x0, x1 } : null;
  };
  const marks = [];
  for (const event of tm.ruleEvents) {
    const { rule, moment, rows, code } = event;
    if (code === 15 && event.monthOnly) continue;
    if ((!showDuty && rule.channel === "duty") || (!showStaff && rule.channel === "staff")) continue;
    const cx = x(moment);
    const anchors = [];
    function locate(id, side, preferredHost) {
      const delta = side === "source" ? -1e-4 : 1e-4;
      const lin = lineages.get(id);
      if (lin) {
        const t = segAt(lin, moment + delta) ? moment + delta : moment - delta;
        if (!segAt(lin,t)) return null;
        const pos = posAt(lin,t);
        const top = pos.y + (pos.topExtra || 0) + (pos.contentPadTop || 0);
        const bandBottom = pos.y + pos.h;
        return { id, domain:"institution", host:id, label:tm.titleOf(id), y:top + titleHOf(lin)/2, top, bottom:top+titleHOf(lin), bandBottom, ruleDutyY: pos.ruleDutyY ?? null };
      }
      const choices = capsules.filter(c => c.item.official === id && c.span.start <= moment && moment <= c.span.end);
      const candidates = choices.filter(c => c.item.org === preferredHost);
      // 编制按机构和官职共同定位。短段折叠后不能借用另一机构的同一官职。
      if ([18,19,21].includes(code) && preferredHost != null && !candidates.length) return null;
      const eligible = candidates.length ? candidates : choices;
      const c = eligible.find(c=>c.span.start < moment+delta && moment+delta < c.span.end) || eligible[0];
      if (!c) return null;
      const t = moment + (moment === c.span.end ? -1e-4 : moment === c.span.start ? 1e-4 : delta);
      const pos = posAt(c.host, t);
      const y = pos.y + (pos.topExtra || 0) + (pos.contentPadTop || 0) + c.off;
      return { id, domain:"staff", host:c.item.org, label:c.item.title, y, top:y-5, bottom:y+5, capsule:c,
        capDrawn: c.ruleKeys?.includes(event.key) };
    }
    // 同事件可有多个父共用一个子节点，不能因子节点去重而吞掉后续行的边。
    const add = (a, role, op, row) => { if (a && !anchors.some(b=>b.row===row && b.id===a.id && b.role===role && b.host===a.host && b.op===op && b.domain===a.domain)) anchors.push({...a,role,op,row,x:cx}); };
    for (const row of rows) {
      for (const side of ["source","target"]) {
        const ids = row[side+"Ids"] || [];
        const holder = (side === "target" && !dutyRole(row,"source") && row.sourceIds?.[0]) || row.entityId;
        const preferredHost = side === "target" ? row.sourceIds?.[0] : null;
        for (const [i,id] of ids.entries()) {
          if (!dutyRole(row,side)) { add(locate(id,side,preferredHost),side,row.op,row); continue; }
          const owner = locate(holder,row.op === "Revoke" ? "source" : side);
          if (!owner) continue;
          const offset = (i - (ids.length-1)/2)*5;
          add({id,domain:"duty",host:holder,owner,label:tm.dutyNames[id] ?? row.payload?.duty ?? String(id), y:owner.y+offset, top:owner.top, bottom:owner.bottom},side,row.op,row);
        }
      }
    }
    if (!anchors.length) continue;
    const mark = {...event,anchors,x:cx,y:anchors[0].y,showStaff};
    if ([6,9,21,23,24].includes(code)) {
      const offices = anchors.filter(a => a.domain === "staff");
      const left = offices.filter(a => code === 21 ? a.op === "Revoke" : a.role === "source");
      const right = offices.filter(a => code === 21 ? a.op === "Assign" : a.role === "target");
      if (code === 24 && right.length) {
        const prior = locate(right[0].id, "source", right[0].host);
        if (prior) left.push(prior);
      }
      if (left.length && right.length && left.every(a => a.capsule.span.end === moment)
          && right.every(a => a.capsule.span.start === moment)) {
        const drop = Math.max(...left.flatMap(a => right.map(b => Math.abs(a.y-b.y))));
        const half = Math.min(Math.max(22, drop * .42), ...[...left,...right].map(a=>(a.capsule.x1-a.capsule.x0)*.3));
        if (half > 0) {
          for (const {capsule:c} of left) {
            c.openEnd = true;
            c.x1 = Math.min(c.x1, cx-half);
          }
          for (const {capsule:c} of right) {
            c.openStart = true;
            c.x0 = Math.max(c.x0, cx+half);
          }
          mark.join = {left,right};
        }
      }
    }
    marks.push(mark);
  }
  // #24a 员额数值增减：按同一机构同官职在全图内的真实员额区间做对数单调宽窄映射（保证同额同宽、大额如 1000→897 与小额如 5→3 均肉眼可辨，且不越出 15px 官职行）。
  // #24b 定额方式变化（未载/不定额 → 单一定额，无两个以上明确数值）保持标准宽度，不画从 0 起算的伪增长。
  const quotaGroupCaps = new Map();
  const quotaChangedKeys = new Set();
  for (const c of capsules) {
    const gk = `${c.host?.id ?? c.item.org}|${c.item.official}`;
    if (!quotaGroupCaps.has(gk)) quotaGroupCaps.set(gk, []);
    quotaGroupCaps.get(gk).push(c);
  }
  for (const mark of marks) {
    if (mark.code !== 24 || !mark.join) continue;
    for (const { capsule: c } of [...mark.join.left, ...mark.join.right]) {
      quotaChangedKeys.add(`${c.host?.id ?? c.item.org}|${c.item.official}`);
    }
  }
  for (const gk of quotaChangedKeys) {
    const grp = quotaGroupCaps.get(gk) || [];
    const nums = grp.map(c => Number(c.span?.quota)).filter(n => Number.isFinite(n) && n >= 1);
    if (nums.length < 2) continue;
    const qMin = Math.min(...nums), qMax = Math.max(...nums);
    if (!(qMax > qMin)) continue;
    const span = Math.min(4.4, Math.max(2.2, 2.2 + 2.2 * Math.min(1, Math.log2(qMax / qMin) / 2)));
    const loW = 10.4 - span / 2;
    const logDen = Math.log(qMax) - Math.log(qMin);
    for (const c of grp) {
      const n = Number(c.span?.quota);
      if (Number.isFinite(n) && n >= 1) {
        const t = logDen > 0 ? (Math.log(n) - Math.log(qMin)) / logDen : 0.5;
        c.strokeWidth = Math.round((loW + t * span) * 100) / 100;
      }
    }
  }
  // #24b 无定额 ↔ 立定额等宽继承：若同一官职另有数值增减（如推官 未载→5员→3员），未载定额段继承相邻立额段宽度，杜绝从无定额起算的伪变粗斜坡。
  for (const mark of marks) {
    if (mark.code !== 24 || !mark.join) continue;
    const leftCap = mark.join.left?.[0]?.capsule;
    const rightCap = mark.join.right?.[0]?.capsule;
    if (!leftCap || !rightCap) continue;
    const lNum = Number(leftCap.span?.quota);
    const rNum = Number(rightCap.span?.quota);
    const lHasNum = Number.isFinite(lNum) && lNum >= 1;
    const rHasNum = Number.isFinite(rNum) && rNum >= 1;
    if (!lHasNum && rHasNum && rightCap.strokeWidth != null) {
      leftCap.strokeWidth = rightCap.strokeWidth;
    } else if (lHasNum && !rHasNum && leftCap.strokeWidth != null) {
      rightCap.strokeWidth = leftCap.strokeWidth;
    }
  }
  linkConcurrentOffices(marks, capsules);
  // 职事脉线限于当前持有者的可见区段和下一条同职事操作，不穿越空窗。
  const byHolder = new Map();
  for (const mark of marks) {
    if (!isDutyCode(mark.code)) continue;
    for (const a of mark.anchors.filter(a => a.domain === "duty")) {
      const key = JSON.stringify([a.host,a.owner.host,a.id]);
      if (!byHolder.has(key)) byHolder.set(key,[]);
      byHolder.get(key).push({mark,a});
    }
  }
  for (const group of byHolder.values()) {
    group.sort((a,b) => a.mark.moment - b.mark.moment);
    for (const [i,{mark,a}] of group.entries()) {
      const {capsule:c} = a.owner;
      const start = a.op === "Assign";
      const side = start ? 1 : -1;
      const lin = c?.host ?? lineages.get(a.host);
      const exactSeg = segAt(lin,mark.moment+side*1e-4);
      // 若数据异常导致 Assign 接收方在 moment 之后无存续段（或 Revoke 转出方之前无段），退回另一侧真实切片夹紧，绝不把箭头戳进交界缝悬空
      const seg = exactSeg || segAt(lin,mark.moment-side*1e-4);
      const span = !c ? drawnSpanOf(lin, seg) : null;
      const pad = span ? Math.min(4, Math.max(1, (span.x1 - span.x0) * 0.12)) : 0;
      const lo = c ? c.x0 : (span ? span.x0 + pad : plotLeft);
      const hi = c ? c.x1 : (span ? span.x1 - pad : plotRight);
      // 职事脉线端点必须对齐持有者的真实绘制区间 [lo, hi]，绝不伸出膨胀交界缝 Δ_k 悬在空处
      const anchorX = Math.max(lo, Math.min(hi, mark.x));
      const bound = start ? Math.min(plotRight, hi, group[i+1]?.mark.x ?? Infinity)
        : Math.max(plotLeft, lo, group[i-1]?.mark.x ?? -Infinity);
      const limit = exactSeg
        ? (span ? (start ? hi : lo) : x(start ? exactSeg.end : exactSeg.start))
        : anchorX;
      a.anchorX = anchorX;
      a.clampedNoSideSeg = !exactSeg && Boolean(span);
      a.outerX = start ? Math.max(anchorX, Math.min(limit, bound)) : Math.min(anchorX, Math.max(limit, bound));
      if (c) {
        if (showStaff) {
          // B2 · 保持梅紫官职胶囊标准细条（绝不拉胖干扰 #24a 员额粗细编码），
          // 仅在 #16/#17 职事生效区间紧贴胶囊外底边下挂淡花青附属托屉（高 14.5px）。
          const sr = c.dutySubRows?.get(String(a.id)) ?? 0;
          const capOuterBot = a.y + (c.strokeWidth ?? 10.2) / 2 + 1.0;
          const shelfH = OFFICE_DUTY_SUB_H;
          const shelfTop = capOuterBot + sr * shelfH;
          const shelfBot = shelfTop + shelfH;
          a.lineY = shelfTop + shelfH / 2;
          a.shelf = { top: shelfTop, bot: shelfBot, h: shelfH, sr, capOuterBot };
        } else {
          a.lineY = a.y;
        }
      } else if (a.owner.ruleDutyY != null) {
        // 与光学居中的常设职事脉线网格严格对齐，使相邻合流段的标题与职事基线保持水平一致
        a.lineY = a.owner.ruleDutyY;
      } else if (a.owner.bandBottom != null && a.owner.bandBottom >= a.bottom + 10) {
        // 严格落在标题栏下方预留的独立职事行内，不与机构名及上方常设职事脉线重叠
        a.lineY = a.owner.bandBottom - 8;
      } else {
        a.lineY = a.y + (a.bottom - a.top) / 2 - 2;
      }
      if (
        i > 0
        && a.op === "Revoke"
        && group[i - 1].a.op === "Assign"
        && mark.rule?.variant !== "transfer"
        && Math.abs(group[i - 1].a.lineY - a.lineY) < 1.5
        && Math.abs(group[i - 1].a.outerX - a.anchorX) <= 2
        && Math.abs(a.outerX - group[i - 1].a.anchorX) <= 2
      ) {
        // 同持有者同职事已由紧邻的前置 Assign 完整画出蓝线与文字，Revoke 仅补右端红杠止符，绝不叠印重影文字。
        a.pairedWithPrevAssign = true;
        group[i - 1].a.hasPairedRevoke = true;
      }
    }
  }
  // 独立事件共享时刻时，微标避让已占用的同一行。真实时刻 x 保留，偏移以引线相连。
  // 避让包围盒严格限定在实际绘墨的锚点行高内，不把仅作归属定位的机构顶栏锚点算成贯穿整带的隐形竖墙。
  const occupied = [];
  for (const mark of marks) {
    if (![6,9,13,14,15,16,17,18,19,20,21,23,24,25].includes(mark.code)) continue;
    let y0, y1;
    if (mark.code === 18 || mark.code === 19) {
      const undrawnStaff = mark.anchors.filter(a => a.domain === "staff" && !a.capDrawn);
      if (!undrawnStaff.length) continue;
      y0 = Math.min(...undrawnStaff.map(a => a.y)) - 7;
      y1 = Math.max(...undrawnStaff.map(a => a.y)) + 7;
    } else if ([6, 9, 21, 23, 24, 25].includes(mark.code)) {
      if (mark.code === 24) {
        const staffTargets = mark.anchors.filter(a => a.domain === "staff" && a.role === "target");
        const qInfo = resolveQuotaTransition(mark, staffTargets[0]?.row ?? mark.rows?.[0]);
        if (!qInfo || qInfo.redundantMidSpan) continue;
      }
      const staffAnchors = mark.anchors.filter(a => a.domain === "staff");
      const pts = staffAnchors.length ? staffAnchors : mark.anchors;
      y0 = Math.min(...pts.map(a => a.y)) - 7;
      y1 = Math.max(...pts.map(a => a.y)) + 7;
    } else if (isDutyCode(mark.code)) {
      const dutyAnchors = mark.anchors.filter(a => a.domain === "duty");
      const pts = dutyAnchors.length ? dutyAnchors : mark.anchors;
      const ys = mark.code === 17
        ? [...mark.anchors.map(a => a.y), ...pts.map(a => a.lineY ?? a.y)]
        : pts.map(a => a.lineY ?? a.y);
      y0 = Math.min(...ys) - (mark.code === 17 ? 7 : 6);
      y1 = Math.max(...ys) + (mark.code === 17 ? 7 : 6);
    } else {
      y0 = Math.min(...mark.anchors.map(a => a.y)) - 7;
      y1 = Math.max(...mark.anchors.map(a => a.y)) + 7;
    }
    const joinW = mark.join?.left?.[0]?.capsule && mark.join?.right?.[0]?.capsule
      ? Math.max(0, mark.join.right[0].capsule.x0 - mark.join.left[0].capsule.x1)
      : 0;
    let half = mark.code === 24 && mark.join
      ? Math.max(18, Math.min(34, joinW / 2))
      : mark.code === 24 || mark.code === 25
      ? 12 + Math.max(mark.code === 24 ? 22 : 12, ...mark.rows.flatMap(row => attrLabels(row, mark.code).map(v => String(v ?? "").length * 9 + 4)))
      : isOfficeDutyCode(mark.code) || mark.rule.variant === "shared" ? 54
      : mark.code === 20 || mark.rule.kind === "concurrent_control" ? 40 : 16;
    if (!showStaff && isOfficeDutyCode(mark.code)) {
      const duties = mark.anchors.filter(a => a.domain === "duty");
      for (const a of mark.anchors.filter(a => a.domain === "staff")) {
        a.caption = [a.label, ...duties.filter(d => d.host === a.id).map(d => d.label)].join("·");
        half = Math.max(half, 18 + a.caption.length * 9);
      }
    }
    const blocks = occupied.filter(b => b.y0 < y1 && b.y1 > y0);
    let left = plotLeft, best = null;
    const consider = right => {
      if (right - left < 2 * half) return;
      const center = Math.max(left + half, Math.min(mark.x, right - half));
      if (best == null || Math.abs(mark.x - center) < Math.abs(mark.x - best)) best = center;
    };
    for (const block of blocks.sort((a,b) => a.x0 - b.x0)) {
      consider(block.x0 - 2);
      left = Math.max(left, block.x1 + 2);
    }
    consider(plotRight);
    const fixed = mark.monthOnly || mark.join || [13,14,15,16,17,18,19,20].includes(mark.code);
    mark.symbolX = fixed ? mark.x : best ?? mark.x;
    mark.bounds = {x0:mark.symbolX-half, x1:mark.symbolX+half, y0, y1};
    occupied.push(mark.bounds);
  }
  return marks;
}

function parseQuotaNumeric(val) {
  if (val == null || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) && val > 0 ? val : null;
  const s = String(val).trim();
  if (!s) return null;
  const dm = s.match(/\d+/);
  if (dm) {
    const n = Number(dm[0]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const zh = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const zm = s.match(/^[一二两三四五六七八九十]{1,3}/);
  if (zm) {
    const tok = zm[0];
    if (tok.length === 1) return zh[tok] ?? null;
    if (tok === "十") return 10;
    if (tok.startsWith("十")) return 10 + (zh[tok[1]] || 0);
    if (tok.endsWith("十")) return (zh[tok[0]] || 1) * 10;
    if (tok.length === 3 && tok[1] === "十") return (zh[tok[0]] || 1) * 10 + (zh[tok[2]] || 0);
  }
  return null;
}

function resolveQuotaTransition(mark, row) {
  const p = row?.payload || {};
  const leftCap = mark?.join?.left?.[0]?.capsule ?? null;
  const rightCap = mark?.join?.right?.[0]?.capsule ?? null;
  const anchorCap = (!mark?.join && mark?.anchors)
    ? (mark.anchors.find(a => a.domain === "staff" && a.capsule)?.capsule ?? null)
    : null;
  const midSpanSameCap = Boolean(
    anchorCap && mark?.moment != null
    && anchorCap.span?.start < mark.moment - 1e-4
    && anchorCap.span?.end > mark.moment + 1e-4
  );
  const rawBefore = p.quota_before != null && String(p.quota_before).trim() !== ""
    ? String(p.quota_before).trim()
    : (leftCap?.span?.quota != null && String(leftCap.span.quota).trim() !== ""
      ? String(leftCap.span.quota).trim()
      : (midSpanSameCap && anchorCap?.span?.quota != null && String(anchorCap.span.quota).trim() !== ""
        ? String(anchorCap.span.quota).trim() : null));
  let rawAfter = p.quota_after != null && String(p.quota_after).trim() !== ""
    ? String(p.quota_after).trim()
    : (rightCap?.span?.quota != null && String(rightCap.span.quota).trim() !== "" ? String(rightCap.span.quota).trim() : null);
  if (rawAfter == null) {
    const qMin = p.quota_min != null ? Number(p.quota_min) : null;
    const qMax = p.quota_max != null ? Number(p.quota_max) : null;
    if (Number.isFinite(qMin) && qMin > 0) {
      rawAfter = Number.isFinite(qMax) && qMax > qMin ? `${qMin}–${qMax}` : String(qMin);
    } else if (p.quota_text) {
      rawAfter = String(p.quota_text).trim();
    }
  }
  const beforeNum = parseQuotaNumeric(leftCap?.span?.quota)
    ?? (midSpanSameCap ? parseQuotaNumeric(anchorCap?.span?.quota) : null)
    ?? parseQuotaNumeric(rawBefore);
  const afterNum = parseQuotaNumeric(rightCap?.span?.quota) ?? (Number.isFinite(Number(p.quota_min)) && Number(p.quota_min) > 0 ? Number(p.quota_min) : null) ?? parseQuotaNumeric(rawAfter);
  if (beforeNum != null && afterNum != null) {
    const dir = afterNum > beforeNum ? "up" : afterNum < beforeNum ? "down" : "same";
    const arrow = dir === "up" ? "↗" : dir === "down" ? "↘" : "→";
    return {
      mode: "numeric",
      dir,
      redundantMidSpan: dir === "same" && midSpanSameCap,
      beforeLabel: `${beforeNum}员`,
      afterLabel: `${afterNum}员`,
      badge: dir === "same" ? `${afterNum}员` : `${beforeNum}${arrow}${afterNum}`,
    };
  }
  if (beforeNum == null && afterNum != null) {
    return {
      mode: "regime_set",
      dir: "regime",
      beforeLabel: rawBefore || "未载定额",
      afterLabel: `${afterNum}员`,
      badge: `立额 ${afterNum}员`,
      shortBadge: `→${afterNum}员`,
    };
  }
  if (beforeNum != null && afterNum == null) {
    return {
      mode: "regime_unset",
      dir: "regime",
      beforeLabel: `${beforeNum}员`,
      afterLabel: rawAfter || "不定额",
      badge: "不定额",
      shortBadge: "不定",
    };
  }
  if (rawBefore || rawAfter) {
    return {
      mode: "text",
      dir: "same",
      beforeLabel: rawBefore || "未载",
      afterLabel: rawAfter || "未载",
      badge: rawBefore && rawAfter ? `${rawBefore}→${rawAfter}` : (rawAfter || rawBefore),
    };
  }
  return null;
}

function attrLabels(row, code) {
  const p = row.payload || {};
  if (code === 24) {
    const before = p.quota_before != null && String(p.quota_before).trim() !== "" ? p.quota_before : null;
    const after = p.quota_after != null && String(p.quota_after).trim() !== ""
      ? p.quota_after
      : (p.quota_min != null ? String(p.quota_min) : (p.quota_text || null));
    return [before, after];
  }
  return ["before", "after"].map(side => [p["grade_" + side], p["role_" + side] ?? p["type_" + side]]
    .filter(v => v != null && v !== "").join("·") || null);
}

// 日期线、职事脉线和实际胶囊开口固定，只有局部文字徽记可另带引线避让。
export function drawRuleMark(mark, {el, g, palette:p, font, suppressDutyOverlay = false, tw = null, clipText = null, fmtMoment = null, tm = null}) {
  const {anchors, rule, code} = mark;
  const x = mark.symbolX ?? mark.x;
  const nodes = [];
  const stroke = (d,color,width=1.4,extras={}) => nodes.push(el("path",{d,fill:"none",stroke:color,"stroke-width":width,...extras}));
  const dot = (cx,cy,color) => nodes.push(el("circle",{cx,cy,r:2.4,fill:color}));
  const head = (cx,cy,color,dy=0) => nodes.push(el("path",{
    d:dy ? `M${cx},${cy} l-3,${-5*dy} h6 Z` : `M${cx},${cy} l-5,-3 v6 Z`,
    fill:color,stroke:"none","data-direction":dy ? (dy>0?"down":"up") : "right",
  }));
  const label = (cx,cy,text) => { if (text != null && text !== "") nodes.push(el("text",{x:cx,y:cy,"font-size":9,"text-anchor":"middle","font-family":font,fill:p.ink,stroke:p.paper,"stroke-width":2,"paint-order":"stroke"},{text:String(text)})); };
  const edge = (from,to,color,width,dashed=false) => {
    const a=x-10,b=x+10;
    stroke(`M${a},${from.y} C${x},${from.y} ${x},${to.y} ${b},${to.y}`,color,width, dashed?{"stroke-dasharray":"3 2"}:{});
  };
  const caps = (a,at,start) => {
    if (a.domain === "staff") {
      const isClerk = Boolean(a.capsule?.isClerk);
      const isInferredClerk = isClerk && Boolean(a.capsule?.staffRoleInferred);
      const sStroke = isClerk ? p.clerkStroke : p.staffStroke;
      const sOuter = isClerk ? p.clerkOuterRing : p.staffOuterRing;
      const badgeChar = isClerk ? "吏" : "官";
      if (start) {
        nodes.push(
          el("circle",{cx:at,cy:a.y,r:6.0,fill:p.paperCream,stroke:sOuter,"stroke-width":1.35,...(isInferredClerk ? {"stroke-dasharray":"2.2 1.3"} : {})}),
          el("circle",{cx:at,cy:a.y,r:4.2,fill:sStroke}),
          el("text",{x:at,y:a.y+2.1,"text-anchor":"middle","font-size":5.5,fill:p.white,"font-family":font,"font-weight":700},{text:badgeChar}),
        );
      } else {
        nodes.push(
          el("circle",{cx:at,cy:a.y,r:4.6,fill:p.stop}),
          el("path",{d:`M${at-1.9},${a.y-1.9} L${at+1.9},${a.y+1.9} M${at+1.9},${a.y-1.9} L${at-1.9},${a.y+1.9}`,fill:"none",stroke:p.white,"stroke-width":1.25,"stroke-linecap":"round"}),
        );
      }
      return;
    }
    const d = `M${at},${a.top} V${a.bottom}`;
    stroke(d,start?p.bandStroke:p.stop,start?1.5:2.2);
  };
  const ss=anchors.filter(a=>a.role==="source"), ts=anchors.filter(a=>a.role==="target");
  const office=anchors.filter(a=>a.domain==="staff"), duties=anchors.filter(a=>a.domain==="duty");
  const drawPairs=(from,to,color,width,dashed=false)=>{ for(const a of from) for(const b of to) edge(a,b,color,width,dashed); };
  const staffShape=(from,to,dashed=false)=>{
    const joinCaps = mark.join ? [...mark.join.left, ...mark.join.right].map(x => x.capsule).filter(Boolean) : [];
    const shapeIsClerk = joinCaps.length
      ? joinCaps.every(c => c.isClerk)
      : ([...from, ...to].length > 0 && [...from, ...to].every(a => a.capsule?.isClerk));
    const sStroke = shapeIsClerk ? p.clerkStroke : p.staffStroke;
    const sFill = shapeIsClerk ? p.clerkFill : p.staffFill;
    if (mark.join) {
      if (code === 24) {
        const a = mark.join.left[0].capsule, b = mark.join.right[0].capsule;
        const r0 = (a.strokeWidth ?? 10.2) / 2 + 0.5, r1 = (b.strokeWidth ?? 10.2) / 2 + 0.5;
        const ax = a.x1, bx = b.x0;
        const upper = sCurve(ax, a.yEnd - r0, bx, b.y - r1);
        const lower = sCurve(bx, b.y + r1, ax, a.yEnd + r0);
        // 填芯向左右胶囊各伸入 1.2px 消除 SVG 抗锯齿竖缝；上下外缘精确对齐胶囊边界。
        const pad = 1.2;
        const fillD = `M${ax - pad},${a.yEnd - r0 + 0.5} H${ax} L${ax},${a.yEnd - r0} ${upper} L${bx + pad},${b.y - r1 + 0.5} V${b.y + r1 - 0.5} L${bx},${b.y + r1} ${lower} L${ax - pad},${a.yEnd + r0 - 0.5} Z`;
        nodes.push(el("path", { class: "tv-quota-join-fill", d: fillD, fill: sFill }));
        stroke(`M${ax - 0.5},${a.yEnd - r0} H${ax} ${upper} H${bx + 0.5} M${bx + 0.5},${b.y + r1} H${bx} ${lower} H${ax - 0.5}`, sStroke, 1);
        return;
      }
      // 先绘所有外缘、再统一填芯，分叉内部不留原胶囊端帽或相互遮挡的边线。
      for (const [color,width] of [[sStroke,12.2],[sFill,10.2]]) {
        for (const {capsule:a} of mark.join.left) for (const {capsule:b} of mark.join.right) {
          stroke(`M${a.x1},${a.yEnd} ${sCurve(a.x1,a.yEnd,b.x0,b.y)}`,color,width);
        }
      }
      return;
    }
    for(const a of from) for(const b of to) {
      if (dashed) {
        const ax = x - 11, bx = x + 11, r = 5.0;
        const fillD = `M${ax},${a.y-r} C${x},${a.y-r} ${x},${b.y-r} ${bx},${b.y-r} L${bx},${b.y+r} C${x},${b.y+r} ${x},${a.y+r} ${ax},${a.y+r} Z`;
        nodes.push(el("path",{d:fillD,fill:sFill,"fill-opacity":0.85,stroke:"none"}));
        stroke(`M${ax},${a.y-r} C${x},${a.y-r} ${x},${b.y-r} ${bx},${b.y-r}`,sStroke,0.95,{"stroke-dasharray":"2.8 2.2"});
        stroke(`M${ax},${a.y+r} C${x},${a.y+r} ${x},${b.y+r} ${bx},${b.y+r}`,sStroke,0.95,{"stroke-dasharray":"2.8 2.2"});
      } else {
        edge(a,b,sStroke,7,false);
        edge(a,b,sFill,5,false);
      }
    }
  };
  const staffSources = ss.filter(a=>a.domain==="staff"), staffTargets = ts.filter(a=>a.domain==="staff");
  const kind = rule.kind;
  if (kind === "establish" || kind === "abolish") {
    if (!suppressDutyOverlay) {
      for (const a of anchors) if (a.domain !== "institution" && a.domain !== "staff") caps(a,x,kind !== "abolish");
    }
  } else if (["office_convert", "staff_split", "staff_merge", "staff_rename"].includes(kind)) {
    staffShape(staffSources,staffTargets,kind === "office_convert");
    if(kind === "office_convert"){ for(const a of staffSources) caps(a,x-11,false); for(const b of staffTargets) caps(b,x+11,true); }
    if(kind === "staff_rename" && staffTargets.length) {
      const cy = staffTargets[0].top - 2;
      stroke(`M${x},${cy} v13`,p.staffStroke,.9,{"stroke-dasharray":"2 1.5"});
      nodes.push(el("rect",{x:x-12,y:cy-5,width:24,height:10,rx:5,fill:p.paperCream,stroke:p.staffStroke,"stroke-width":0.85}));
      nodes.push(el("text",{x,y:cy+2.4,"font-size":7.4,"text-anchor":"middle","font-family":font,fill:p.ink,"pointer-events":"none"},{text:"改称"}));
    }
  } else if (kind === "duty_split" || kind === "duty_merge") {
    if (!suppressDutyOverlay) {
      drawPairs(ss.filter(a=>a.domain==="duty"),ts.filter(a=>a.domain==="duty"),p.duty,1.8);
    }
  } else if (["control_unspecified", "dual_parent", "concurrent_control", "staff_concurrent"].includes(kind)) {
    const isInstControl = kind !== "staff_concurrent";
    const drawn = new Set();
    for(const row of mark.rows){
      const from=anchors.filter(a=>a.role==="source" && a.row===row), to=anchors.filter(a=>a.role==="target" && a.row===row);
      for(const a of from) for(const b of to){
        const pair = JSON.stringify([a.id,a.host,b.id,b.host,row.op]);
        if (drawn.has(pair)) continue;
        drawn.add(pair);
        const color=isInstControl?p.frameStroke:p.staffStroke;
        if (kind === "concurrent_control" || kind === "staff_concurrent") {
          const stop = row.op === "Revoke" || row.op === "Detach";
          const name = isInstControl ? "兼管" : b.domain === "staff" ? "兼任" : "兼领";
          const dir = Math.sign(b.y-a.y);
          const tint = stop ? p.stop : color;
          if (b.restored) {
            label(x+24,b.y+3,"复专官");
            continue;
          }
          if (b.concurrentEnd) {
            const end = b.concurrentEnd;
            const d = end.y === b.y ? `H${end.x}` : sCurve(x,b.y,end.x,end.y);
            stroke(`M${x},${b.y} ${d}`,color,1.4,{"stroke-dasharray":"3 2"});
            if (end.x-x >= 46) label((x+end.x)/2,(end.y+b.y)/2-3,"兼领期");
          }
          const endY = b.y - dir*(b.dedicated ? 2 : 0);
          stroke(`M${x},${a.y} V${endY}`,tint,1.45,isInstControl?{"stroke-dasharray":"3 2"}:{});
          dot(x,a.y,tint);
          if (dir) head(x,endY,tint,dir);
          label(x+19,(a.y+b.y)/2+3,(stop?"解":"")+name);
          continue;
        }
        const dashed=rule.variant!=="multi_parent";
        stroke(`M${x-5},${a.y} H${x} V${b.y} H${x+6}`,color,1.2,dashed?{"stroke-dasharray":"3 2"}:{});
        dot(x-5,a.y,color); dot(x+6,b.y,color);
        if(rule.variant==="multi_parent") stroke(`M${x+1},${b.top+1} h10 v${b.bottom-b.top-2} h-10 Z`, color,0.8);
      }
    }
  } else if (isDutyCode(code)) {
    if (!suppressDutyOverlay || kind.startsWith("office_duty_")) {
      const shared = rule.variant === "shared";
      const from = duties.filter(a => a.op === "Revoke");
      const to = duties.filter(a => a.op === "Assign");
      for (const a of duties) {
        const sign = a.op === "Assign" ? 1 : -1;
        const other = sign > 0 ? from : to;
        const transfer = rule.variant === "transfer" && other.some(b => b.id === a.id);
        const ax = a.anchorX ?? x;
        const distance = Math.abs(a.outerX - ax);
        const inset = transfer && !a.clampedNoSideSeg && Math.abs(ax - x) < 1 ? Math.min(13, distance / 3) : 0;
        const cx = ax + sign * inset;
        const y = a.lineY;
        const hasShelf = Boolean(mark.showStaff && a.owner.capsule && a.shelf);
        const cap = hasShelf ? a.owner.capsule : null;
        const segX0 = Math.min(cx, a.outerX), segX1 = Math.max(cx, a.outerX);
        // B2 托屉左右外墙严格对齐上方官职胶囊平直底边 [cap.x0, cap.x1]（绝不越过圆角底切点悬空）；
        // 托屉内的增掌圆点 ● 与罢掌红杠 ┃ 统一向内缩进，绝不压在托屉边框上或戳出框外。
        const sx0 = hasShelf ? Math.max(cap.x0, segX0 - 6) : segX0;
        const sx1 = hasShelf ? Math.min(cap.x1, segX1 + 6) : segX1;
        const shelfW = sx1 - sx0;
        const shelfInset = hasShelf ? Math.min(5.5, Math.max(2.5, shelfW * 0.12)) : 0;
        const drawShelfStop = (atX, isBounded = false) => {
          stroke(`M${atX},${y - 3.0} V${y + 3.0}`, p.stop, 1.75, {
            "stroke-linecap": "round",
            ...(isBounded ? { "stroke-dasharray": "2 1.4" } : {}),
          });
        };
        const drawShelfDot = (atX, isBounded = false) => {
          if (isBounded) {
            nodes.push(el("circle", { cx: atX, cy: y, r: 2.25, fill: p.dutyShelfFill, stroke: p.duty, "stroke-width": 1.3 }));
          } else {
            nodes.push(el("circle", { cx: atX, cy: y, r: 2.05, fill: p.duty }));
          }
        };
        const isBoundedRow = a.row?.timeType === "bounded";
        if (!transfer && a.pairedWithPrevAssign) {
          if (hasShelf) {
            const stopX = Math.max(sx0 + 3, Math.min(sx1 - shelfInset, ax));
            drawShelfStop(stopX, isBoundedRow);
          } else {
            caps({...a,top:y-3.5,bottom:y+3.5},ax,false);
          }
          continue;
        }
        if (hasShelf && segX1 - segX0 >= 4) {
          const { top: sTop, bot: sBot, h: sH } = a.shelf;
          const rx = Math.min(5, sH / 2, Math.max(0, shelfW / 2));
          if (shelfW >= 6) {
            const fillD = `M${sx0},${sTop} L${sx1},${sTop} L${sx1},${sBot - rx} A${rx},${rx} 0 0 1 ${sx1 - rx},${sBot} L${sx0 + rx},${sBot} A${rx},${rx} 0 0 1 ${sx0},${sBot - rx} Z`;
            const borderD = `M${sx0},${sTop} L${sx0},${sBot - rx} A${rx},${rx} 0 0 0 ${sx0 + rx},${sBot} L${sx1 - rx},${sBot} A${rx},${rx} 0 0 0 ${sx1},${sBot - rx} L${sx1},${sTop}`;
            nodes.push(
              el("path", { class: "tv-duty-shelf-fill", d: fillD, fill: p.dutyShelfFill, stroke: "none" }),
              el("path", { class: "tv-duty-shelf-border", d: borderD, fill: "none", stroke: p.dutyShelfBorder, "stroke-width": 0.9 }),
            );
          }
        }
        let lineStartX = sign > 0 ? cx : a.outerX;
        let lineEndX = sign > 0 ? a.outerX : cx;
        let markDotX = ax;
        let markStopX = ax;
        if (hasShelf && !transfer && shelfW >= 6) {
          const endMargin = Math.min(4.5, shelfInset);
          if (sign > 0) {
            markDotX = Math.min(sx1 - 3, Math.max(sx0 + shelfInset, cx));
            lineStartX = markDotX;
            lineEndX = Math.max(lineStartX, Math.min(sx1 - (a.hasPairedRevoke ? shelfInset : endMargin), a.outerX));
          } else {
            lineStartX = Math.max(sx0 + endMargin, a.outerX);
            markStopX = Math.max(lineStartX, Math.min(sx1 - shelfInset, cx));
            lineEndX = markStopX;
          }
        }
        const d = `M${lineStartX},${y} H${lineEndX}`;
        stroke(d, p.duty, hasShelf ? 1.5 : 1.75, shared ? {"stroke-dasharray":"3 2"} : {});
        if (transfer && sign > 0) {
          for (const b of other.filter(b => b.id === a.id)) {
            const bx0 = b.anchorX ?? x;
            const bInset = !b.clampedNoSideSeg && Math.abs(bx0 - x) < 1 ? Math.min(13, Math.abs(b.outerX - bx0) / 3) : 0;
            const sx = bx0 - bInset;
            if (Math.abs(sx - cx) > 0.5 || Math.abs(b.lineY - y) > 0.5) {
              stroke(`M${sx},${b.lineY} ${sCurve(sx,b.lineY,cx,y)}`,p.duty,2);
            }
          }
          head(a.clampedNoSideSeg ? cx : cx + 3, y, p.duty);
        } else if (!transfer) {
          if (hasShelf) {
            if (sign > 0) drawShelfDot(markDotX, isBoundedRow);
            else drawShelfStop(markStopX, isBoundedRow);
          } else {
            if (sign > 0) dot(ax,y,p.duty);
            else caps({...a,top:y-3.5,bottom:y+3.5},ax,false);
          }
        }
        const caption = mark.showStaff || code < 16 ? a.label : a.owner.label + "·" + a.label;
        const textSegX0 = hasShelf && !transfer ? lineStartX : segX0;
        const textSegX1 = hasShelf && !transfer ? lineEndX : segX1;
        const leftPad = hasShelf ? (sign > 0 ? 5 : 2) : 2;
        const rightPad = hasShelf ? (sign < 0 || a.hasPairedRevoke ? 5 : 2) : 2;
        const avail = Math.max(0, (textSegX1 - textSegX0) - leftPad - rightPad);
        if (avail >= 20 && caption) {
          const baseFs = hasShelf ? 8.2 : 8.6;
          const minFs = hasShelf ? 6.8 : 7.2;
          const measure = tw || ((s, size) => String(s).length * size);
          const fullW = measure(caption, baseFs);
          const fs = fullW > avail && fullW > 0
            ? Math.max(minFs, Math.floor((baseFs * ((avail - 0.5) / fullW)) * 20) / 20)
            : baseFs;
          const shown = clipText
            ? clipText(caption, fs, avail, measure)
            : (measure(caption, fs) <= avail ? caption : `${String(caption).slice(0, Math.max(2, Math.floor(avail / fs) - 1))}…`);
          if (shown && (shown === caption || shown.length >= 3)) {
            const tx = (textSegX0 + leftPad + textSegX1 - rightPad) / 2;
            if (hasShelf) {
              // B2 淡花青托屉内以同底色留白断开蓝线，职事名居中嵌于蓝线正中（●━━ 职事名 ━━）
              const shownW = Math.min(avail, measure(shown, fs));
              const padX = Math.min(4, Math.max(1.5, (avail - shownW) / 2));
              nodes.push(
                el("rect", {
                  class: "tv-duty-inline-bg",
                  x: tx - shownW / 2 - padX,
                  y: y - fs * 0.62,
                  width: shownW + padX * 2,
                  height: fs * 1.24,
                  rx: 2,
                  fill: p.dutyShelfFill,
                  "pointer-events": "none",
                }),
                el("text", {
                  x: tx,
                  y: y + fs * 0.34,
                  "font-size": fs,
                  "text-anchor": "middle",
                  "font-family": font,
                  fill: p.dutyText || p.ink,
                }, { text: String(shown) }),
              );
            } else {
              // 机构级或纯职事模式：职事文字居中坐落于蓝线正上方
              nodes.push(el("text", {
                x: (segX0 + segX1) / 2,
                y: y - 3.4,
                "font-size": fs,
                "text-anchor": "middle",
                "font-family": font,
                fill: p.dutyText || p.ink,
              }, { text: String(shown) }));
            }
          }
        }
      }
      if (shared && duties.length > 1) {
        const sx = duties[0].anchorX ?? x;
        const top = Math.min(...duties.map(a => a.lineY)), bottom = Math.max(...duties.map(a => a.lineY));
        stroke(`M${sx},${top} V${bottom}`,p.duty,1);
        label(sx+16,(top+bottom)/2+3,"共掌");
      }
    }
  } else if (kind === "staff_add" || kind === "staff_remove") {
    for (const a of office) {
      if (a.capDrawn) continue;
      const capX = a.capsule ? Math.max(a.capsule.x0, Math.min(a.capsule.x1, x)) : x;
      caps(a, capX, kind === "staff_add");
    }
  } else if (kind === "staff_reparent") {
    staffShape(office.filter(a=>a.op==="Revoke"),office.filter(a=>a.op==="Assign"));
  } else if (kind === "staff_quota") {
    if (mark.join) staffShape([], []);
    const aCap = mark.join?.left?.[0]?.capsule ?? null;
    const bCap = mark.join?.right?.[0]?.capsule ?? null;
    const joinW = aCap && bCap ? Math.max(0, bCap.x0 - aCap.x1) : 0;
    const midX = aCap && bCap ? (aCap.x1 + bCap.x0) / 2 : x;
    const midY = aCap && bCap ? (aCap.yEnd + bCap.y) / 2 : (staffTargets[0]?.y ?? mark.y);
    const measure = tw || ((s, size) => {
      let total = 0;
      for (const ch of String(s ?? "")) total += ch.charCodeAt(0) > 127 ? size : size * 0.58;
      return total;
    });
    const info = resolveQuotaTransition(mark, staffTargets[0]?.row ?? mark.rows?.[0]);
    if (info && !info.redundantMidSpan) {
      const isClerkQuota = Boolean(aCap?.isClerk || bCap?.isClerk || staffTargets[0]?.capsule?.isClerk);
      const qStroke = isClerkQuota ? p.clerkStroke : p.staffStroke;
      const qText = isClerkQuota ? p.clerkText : p.staffText;
      const isRegime = info.mode === "regime_set" || info.mode === "regime_unset";
      const isDown = info.dir === "down";
      const pillBorder = isDown ? p.stopBorderDark : qStroke;
      const pillTextFill = isDown ? p.stopTextDark : qText;
      const rawText = isRegime && info.shortBadge && joinW > 0 && joinW < 36 ? info.shortBadge : info.badge;
      let fs = 7.4;
      let textW = measure(rawText, fs);
      if (joinW > 14 && textW + 8 > joinW + 6) {
        fs = Math.max(6.4, Math.floor((fs * ((joinW + 2) / (textW + 8))) * 20) / 20);
        textW = measure(rawText, fs);
      }
      const pillW = Math.max(20, Math.ceil(textW + 8));
      const pillH = 11;
      const isBoundedMark = (mark.rows || []).some((r) => r.timeType === "bounded" && Number.isFinite(r.yearStart));
      if (isRegime && aCap && bCap) {
        const seamR = Math.max(aCap.strokeWidth ?? 10.2, bCap.strokeWidth ?? 10.2) / 2 + 0.5;
        stroke(`M${midX},${midY - seamR} V${midY + seamR}`, qStroke, 0.85, { "stroke-dasharray": "2 1.5", "stroke-opacity": 0.55 });
      }
      nodes.push(
        el("rect", {
          class: "tv-quota-badge",
          x: midX - pillW / 2,
          y: midY - pillH / 2,
          width: pillW,
          height: pillH,
          rx: pillH / 2,
          fill: isRegime ? p.paperTray : p.paperCream,
          stroke: pillBorder,
          "stroke-width": 0.9,
          // 虚边专归区间模糊（bounded）；精确单点 #24b 改用暖宣底实边＋中缝，杜绝与方案 B 模糊浅窗混淆
          ...(isBoundedMark ? { "stroke-dasharray": "2.4 1.3" } : {}),
        }),
        el("text", {
          class: "tv-quota-badge-text",
          x: midX,
          y: midY + fs * 0.35,
          "text-anchor": "middle",
          "font-size": fs,
          "font-family": font,
          "font-weight": 600,
          fill: pillTextFill,
          "pointer-events": "none",
        }, { text: rawText }),
      );
    }
  } else if (kind === "staff_retype") {
    if (mark.join) staffShape([], []);
    for (const a of staffTargets) {
      const [before, after] = attrLabels(a.row, code);
      for (const [sign, value] of [[-1, before], [1, after]]) if (value != null) {
        const w = Math.max(12, String(value).length * 9 + 4);
        const dx = sign * (w / 2 + 7);
        const fill = sign < 0 ? p.staffAttrPrev : p.staffStroke;
        nodes.push(el("rect", { x: x + dx - w / 2, y: a.y - 6, width: w, height: 12, rx: 6, fill, stroke: p.staffStroke }));
        nodes.push(el("text", { x: x + dx, y: a.y + 3, "text-anchor": "middle", "font-size": 9, "font-family": font,
          fill: fill === p.staffStroke ? p.white : p.ink }, { text: String(value) }));
      }
      if (before != null && after != null) {
        stroke(`M${x - 5},${a.y} h8`, p.staffStroke);
        head(x + 5, a.y, p.staffStroke);
      }
    }
  }
  if (nodes.length && x !== mark.x) {
    nodes.unshift(el("path",{d:`M${mark.x},${mark.y} H${x}`,fill:"none",stroke:p.ink,"stroke-width":0.7,"stroke-dasharray":"1.5 2"}));
  }
  // Institution changes already have full track geometry; keep the same
  // event identity on a transparent hit target for navigation and comparison.
  if (!nodes.length) nodes.push(el("rect",{x:x-4,y:mark.y-5,width:8,height:10,fill:"transparent"}));
  const rawEventTime = String((mark.rows || []).find((r) => r.time)?.time || "").trim();
  const momentTxt = Number.isFinite(mark.moment)
    ? (fmtMoment ? fmtMoment(mark.moment) : String(Math.round(mark.moment)))
    : "";
  const eventDateLabel = rawEventTime
    ? (momentTxt && !rawEventTime.includes(momentTxt.split(".")[0]) ? `${momentTxt} ${rawEventTime}` : rawEventTime)
    : momentTxt;
  let title = rule.label;
  let tip = [...new Set(anchors.map(a => a.label))].join(" · ");
  if (code === 24) {
    const qInfo = resolveQuotaTransition(mark, staffTargets[0]?.row ?? mark.rows?.[0]);
    if (qInfo) {
      title = qInfo.mode === "regime_set" || qInfo.mode === "regime_unset" ? "定额方式变化" : "员额增减";
      const offLabel = [...new Set(staffTargets.map(a => a.label).filter(Boolean))].join("、");
      tip = `${eventDateLabel ? `${eventDateLabel} · ` : ""}${offLabel ? `${offLabel} · ` : ""}${qInfo.beforeLabel} → ${qInfo.afterLabel}`;
    }
  }
  if (code === 15 || code === 17) {
    const subject = code === 17 ? "官职" : "机构";
    const fromHolders = [...new Set(duties.filter(a => a.op === "Revoke").map(a => a.owner?.label).filter(Boolean))];
    const toHolders = [...new Set(duties.filter(a => a.op === "Assign").map(a => a.owner?.label).filter(Boolean))];
    const dutyLabels = [...new Set(duties.map(a => a.label).filter(Boolean))];
    const isShared = rule.variant === "shared" || rule.variant === "shared_revoke" || (!fromHolders.length && toHolders.length >= 2);
    const isTransfer = rule.variant === "transfer" || (fromHolders.length > 0 && toHolders.length > 0);
    if (isShared) {
      title = rule.variant === "shared_revoke" ? `解除${subject}同期共掌` : `${subject}同期共掌`;
      const holders = [...new Set([...toHolders, ...fromHolders])];
      if (holders.length && dutyLabels.length) tip = `${holders.join("、")} 共掌 ${dutyLabels.join("、")}`;
    } else if (isTransfer) {
      title = `${subject}职事移交`;
      if (fromHolders.length && toHolders.length && dutyLabels.length) {
        tip = `${fromHolders.join("、")} → ${toHolders.join("、")} · ${dutyLabels.join("、")}`;
      }
    }
  }
  const dutyHoverKeys = [...new Set(duties.map(a => String(a.label || "").trim()).filter(Boolean))];
  const staffHoverKeys = [...new Set(office.map(a => {
    const hostLinId = a.capsule?.host?.id ?? a.host;
    return hostLinId != null ? `${hostLinId}:${a.id}` : String(a.id);
  }).filter(Boolean))];
  const isClerkRule = office.length > 0 && office.every(a => a.capsule?.isClerk);
  const attrs = {
    class: `tv-rule tv-rule-${rule.kind}${isClerkRule ? " is-clerk" : ""}`,
    "data-subtype": code,
    "data-rule-key": mark.key,
    "data-event-id": mark.eventId,
    "data-variant": rule.variant,
    "data-source-ids": ss.map(a => a.id).join(","),
    "data-target-ids": ts.map(a => a.id).join(","),
  };
  if (dutyHoverKeys.length) attrs["data-duty-keys"] = dutyHoverKeys.join("|");
  if (staffHoverKeys.length) attrs["data-staff-keys"] = staffHoverKeys.join(",");
  const boundedRow = (mark.rows || []).find(r => r.timeType === "bounded" && Number.isFinite(r.yearStart));
  const boundedInfo = boundedRow
    ? { t0: Number(boundedRow.yearStart), t1: Number.isFinite(boundedRow.yearEnd) ? Number(boundedRow.yearEnd) : Number(boundedRow.yearStart), rawTime: String(boundedRow.time || ""), oneSided: (boundedRow.yearEnd ?? boundedRow.yearStart) <= boundedRow.yearStart }
    : null;
  const meta = { title, tip };
  const factInspect = buildRuleMarkFact(tm, mark);
  if (factInspect) meta.factInspect = factInspect;
  if (boundedInfo) {
    meta.boundedHover = {
      ...boundedInfo,
      label: boundedInfo.rawTime || (boundedInfo.oneSided ? `约${boundedInfo.t0}` : `${boundedInfo.t0}–${boundedInfo.t1}`),
      kind: code === 19 ? "stop" : "event",
    };
  } else if (Number.isFinite(mark.x) && Number.isFinite(mark.moment) && [6, 9, 21, 23, 24, 25].includes(code)) {
    meta.snapMoment = {
      x: mark.x,
      moment: mark.moment,
      label: eventDateLabel || momentTxt || String(Math.round(mark.moment)),
    };
  }
  if (dutyHoverKeys.length && isDutyCode(code)) meta.dutyHover = { keys: dutyHoverKeys };
  if (staffHoverKeys.length && isStaffOpCode(code)) meta.staffHover = { keys: staffHoverKeys };
  return g(attrs, nodes, meta);
}
