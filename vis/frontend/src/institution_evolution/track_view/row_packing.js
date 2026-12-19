/**
 * 单机构沿革详图 · 带内编制与职事紧凑合行算法（row_packing.js）。
 *
 * 原则（零单机构特判，全系统通用）：
 * 1. 同一官职/职事（含同机构水平虚线续连桥）全程锁死在同一水平行，绝不中途折行；
 * 2. 同实体下不同官职/职事复用同行须满足严格时间错开与足够像素呼吸间距（>= 28px），
 *    杜绝同一时刻一罢一设贴脸拼在一起被误读为「改称」；跨改名界缝（不同 entityId）可自然头对头复用；
 * 3. 编制按结构化职级（长官/副贰 → 属官 → 吏人）分带保序，不把吏人塞入长官行；
 * 4. 当「职事 + 编制」双通道同开且某官职挂有 #16/#17 官职职事时，在该行胶囊下方动态预留专属附属职事子行
 *    （OFFICE_DUTY_SUB_H），彻底消除蓝线/职事文字与编制胶囊文字叠压打架。
 */
import { MOMENT_EPS as EPS_T } from "./track_model.js";
import { dutyRole } from "./rule_events.js";
import { isOfficeDutyCode } from "../evolution_rules.js";

export const SAME_ENTITY_MIN_GAP_PX = 28;
export const DIFF_ENTITY_MIN_GAP_PX = 4;
export const OFFICE_DUTY_SUB_H = 16;

function hasIntermediateSeg(hostSegs, tEnd, tStart, entityId) {
  return (hostSegs || []).some((s) => (
    (s.start >= tEnd - 1e-4 && s.end <= tStart + 1e-4 && s.end - s.start > 1e-4)
    || (entityId != null && s.entityId != null && s.entityId !== entityId && s.start < tStart - 1e-4 && s.end > tEnd + 1e-4)
  ));
}

function buildOccupiedIntervals(spans, hostSegs, x, entityIdFn) {
  const raw = [];
  const segs = (hostSegs || []).filter((s) => s.end > s.start + EPS_T);
  for (const sp of spans || []) {
    if (!(sp.end > sp.start + EPS_T)) continue;
    const eid = entityIdFn ? entityIdFn(sp) : (sp.entityId ?? null);
    if (segs.length) {
      let hit = false;
      for (const s of segs) {
        if (eid != null && s.entityId != null && s.entityId !== eid) continue;
        const t0 = Math.max(sp.start, s.start);
        const t1 = Math.min(sp.end, s.end);
        if (!(t1 > t0 + EPS_T)) continue;
        hit = true;
        raw.push({ t0, t1, x0: x(t0), x1: x(t1), entityId: eid ?? s.entityId ?? null });
      }
      if (!hit) raw.push({ t0: sp.start, t1: sp.end, x0: x(sp.start), x1: x(sp.end), entityId: eid });
    } else {
      raw.push({ t0: sp.start, t1: sp.end, x0: x(sp.start), x1: x(sp.end), entityId: eid });
    }
  }
  raw.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const merged = [];
  for (const iv of raw) {
    const prev = merged.at(-1);
    if (
      prev
      && prev.entityId === iv.entityId
      && (
        iv.t0 <= prev.t1 + 1e-4
        || (prev.entityId != null && !hasIntermediateSeg(segs, prev.t1, iv.t0, prev.entityId))
      )
    ) {
      prev.t1 = Math.max(prev.t1, iv.t1);
      prev.x1 = Math.max(prev.x1, iv.x1);
    } else {
      merged.push({ ...iv });
    }
  }
  return merged;
}

function intervalsConflict(ivsA, ivsB, sameEntityMinGapPx = SAME_ENTITY_MIN_GAP_PX) {
  for (const a of ivsA) {
    for (const b of ivsB) {
      if (a.t0 < b.t1 - 1e-4 && b.t0 < a.t1 - 1e-4) return true;
      const tGap = Math.max(b.t0 - a.t1, a.t0 - b.t1);
      const pxGap = Math.max(b.x0 - a.x1, a.x0 - b.x1);
      const diffEntity = a.entityId != null && b.entityId != null && a.entityId !== b.entityId;
      if (diffEntity) {
        // 跨改名界缝的不同实体（如三司 ↔ 总计司）以界缝内缩天然隔离，只需时间不重叠即可同行头对头对齐。
        if (tGap < -1e-4) return true;
      } else if (tGap <= 1e-3 || pxGap < sameEntityMinGapPx) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 内部非移交常设职事脉线紧凑合行（保留移交脉线的上下端排序不变）。
 */
export function packDutyInternalRows(rows, hostRuns, x, { sameEntityMinGapPx = SAME_ENTITY_MIN_GAP_PX } = {}) {
  const lanes = [];
  for (const row of rows || []) {
    const ivs = buildOccupiedIntervals(row.spans, hostRuns, x, (sp) => sp.entityId ?? null);
    let placed = -1;
    for (let i = 0; i < lanes.length; i += 1) {
      if (!lanes[i].some((other) => intervalsConflict(ivs, other.ivs, sameEntityMinGapPx))) {
        placed = i;
        break;
      }
    }
    if (placed < 0) {
      placed = lanes.length;
      lanes.push([]);
    }
    row.packedInternalLane = placed;
    lanes[placed].push({ row, ivs });
  }
  return { laneCount: lanes.length, lanes };
}

const CLERK_TYPE_RE = /吏|胥|役|卒|兵|匠/;
const CLERK_TITLE_RE = /吏人?$|书手$|孔目官?$|贴司$|兵士$|工匠$/;

/**
 * 识别编制条目是否为吏员：
 * - 显式 type 字段命中时 staffRoleInferred = false；
 * - 无 type 字段时回退至称谓后缀推断，并显式标记 staffRoleInferred = true。
 */
export function classifyStaffClerk(item) {
  const types = (item?.spans || []).map((s) => String(s?.type || "").trim()).filter(Boolean);
  if (types.length) {
    return { isClerk: types.some((t) => CLERK_TYPE_RE.test(t)), staffRoleInferred: false };
  }
  const titleMatch = CLERK_TITLE_RE.test(String(item?.title || "").trim());
  return { isClerk: titleMatch, staffRoleInferred: titleMatch };
}

export function isClerkStaff(item) {
  return classifyStaffClerk(item).isClerk;
}

function classifyStaffRoleTier(item) {
  const types = (item.spans || []).map((s) => String(s.type || "").trim()).filter(Boolean);
  if (types.length) {
    if (types.some((t) => /长官|正官|主官|长贰|副贰|副官|佐贰|贰官/.test(t))) return 0;
    if (isClerkStaff(item)) return 2;
    return 1;
  }
  if (isClerkStaff(item)) return 2;
  return 1;
}

/**
 * 单机构谱系编制胶囊紧凑合行 + #16/#17 官职职事附属子行高度求解。
 * 同时供 slice_thickness.js（求 contentH / botVis）与 shape_builder.js（落胶囊与子行坐标）共享，保证单一真源。
 */
export function packStaffLanes(staff, hostRuns, x, { tm, showDuty = false, showStaff = false, G }) {
  const items = staff || [];
  if (!items.length) {
    return {
      laneCount: 0,
      laneTops: [0],
      laneHeights: [],
      itemLane: new Map(),
      itemOffsetY: new Map(),
      itemDutySubOffsets: new Map(),
      itemDutySubRows: new Map(),
      totalH: 0,
    };
  }

  const ivsByItem = new Map(
    items.map((item) => [item, buildOccupiedIntervals(item.spans, hostRuns, x, () => item.org ?? null)]),
  );

  // 1. 先合并显式 #23（官职改称）一对一承继链，保证改称前后必然同行衔接。
  const parentOf = new Map(items.map((it) => [it, it]));
  const find = (it) => {
    let cur = it;
    while (parentOf.get(cur) !== cur) cur = parentOf.get(cur);
    let walk = it;
    while (walk !== cur) {
      const nxt = parentOf.get(walk);
      parentOf.set(walk, cur);
      walk = nxt;
    }
    return cur;
  };
  const unite = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parentOf.set(rb, ra);
  };
  for (const ev of tm?.ruleEvents || []) {
    if (ev.code !== 23) continue;
    const oldItems = items.filter((it) => ev.rows.some((r) => r.sourceIds.includes(it.official))
      && it.spans.some((s) => Math.abs(s.end - ev.moment) < 1e-4));
    const freshItems = items.filter((it) => ev.rows.some((r) => r.targetIds.includes(it.official))
      && it.spans.some((s) => Math.abs(s.start - ev.moment) < 1e-4));
    if (oldItems.length === 1 && freshItems.length === 1 && oldItems[0] !== freshItems[0]) {
      const overlap = oldItems[0].spans.some((a) => freshItems[0].spans.some((b) => a.start < b.end - 1e-4 && b.start < a.end - 1e-4));
      if (!overlap) unite(oldItems[0], freshItems[0]);
    }
  }

  const chainMap = new Map();
  for (const it of items) {
    const root = find(it);
    if (!chainMap.has(root)) chainMap.set(root, []);
    chainMap.get(root).push(it);
  }
  const chains = [...chainMap.values()].map((members, orderIdx) => ({
    members,
    orderIdx,
    tier: Math.min(...members.map(classifyStaffRoleTier)),
    ivs: members.flatMap((m) => ivsByItem.get(m) || []),
  }));

  // 2. 按职级分带（长官/副贰 → 属官 → 吏人）分别执行非重叠区间贪心合行。
  const itemLane = new Map();
  let laneOffset = 0;
  for (const tier of [0, 1, 2]) {
    const tierChains = chains.filter((c) => c.tier === tier);
    if (!tierChains.length) continue;
    const tierLanes = [];
    for (const ch of tierChains) {
      let placed = -1;
      for (let i = 0; i < tierLanes.length; i += 1) {
        if (!tierLanes[i].some((other) => intervalsConflict(ch.ivs, other.ivs, SAME_ENTITY_MIN_GAP_PX))) {
          placed = i;
          break;
        }
      }
      if (placed < 0) {
        placed = tierLanes.length;
        tierLanes.push([]);
      }
      tierLanes[placed].push(ch);
      for (const m of ch.members) itemLane.set(m, laneOffset + placed);
    }
    laneOffset += tierLanes.length;
  }

  // 3. 保留 #6（职位分拆）与 #9（职位合并）的单端居中对齐，仅复用无并存冲突的行位。
  for (const ev of tm?.ruleEvents || []) {
    if (ev.code !== 6 && ev.code !== 9) continue;
    const oldItems = items.filter((it) => ev.rows.some((r) => r.sourceIds.includes(it.official))
      && it.spans.some((s) => Math.abs(s.end - ev.moment) < 1e-4));
    const freshItems = items.filter((it) => ev.rows.some((r) => r.targetIds.includes(it.official))
      && it.spans.some((s) => Math.abs(s.start - ev.moment) < 1e-4));
    const [one, many] = ev.code === 6 ? [oldItems, freshItems] : [freshItems, oldItems];
    if (one.length !== 1 || !many.length) continue;
    const indexes = many.map((it) => itemLane.get(it));
    const center = (Math.min(...indexes) + Math.max(...indexes)) / 2;
    const oneIvs = ivsByItem.get(one[0]) || [];
    const blocked = items.some((other) => (
      other !== one[0]
      && Math.abs(itemLane.get(other) - center) < 1 - 1e-6
      && intervalsConflict(oneIvs, ivsByItem.get(other) || [], SAME_ENTITY_MIN_GAP_PX)
    ));
    if (!blocked) itemLane.set(one[0], center);
  }

  // 压除因 #6/#9 居中移走后可能留下的完全空整行，保持行号紧致连续。
  const usedInts = new Set();
  for (const ln of itemLane.values()) {
    usedInts.add(Math.floor(ln));
    usedInts.add(Math.ceil(ln));
  }
  const sortedInts = [...usedInts].sort((a, b) => a - b);
  const intRemap = new Map(sortedInts.map((oldIdx, newIdx) => [oldIdx, newIdx]));
  for (const [it, ln] of itemLane) {
    const lo = Math.floor(ln), hi = Math.ceil(ln);
    const frac = ln - lo;
    const nLo = intRemap.get(lo) ?? 0;
    const nHi = intRemap.get(hi) ?? nLo;
    itemLane.set(it, nLo + frac * (nHi - nLo));
  }
  const laneCount = sortedInts.length;

  // 4. 双通道（职事 + 编制）同时开启时，为挂有 #16/#17 官职职事的行预留附属子行，彻底杜绝压字。
  const laneDutyGroups = new Map();
  if (showDuty && showStaff && tm?.ruleEvents?.length) {
    const itemByOfficial = new Map();
    for (const it of items) {
      if (!itemByOfficial.has(it.official)) itemByOfficial.set(it.official, []);
      itemByOfficial.get(it.official).push(it);
    }
    const perHolderDuty = new Map();
    for (const ev of tm.ruleEvents) {
      if (!isOfficeDutyCode(ev.code) || ev.monthOnly) continue;
      for (const row of ev.rows || []) {
        const dutySide = dutyRole(row, "target") ? "target" : (dutyRole(row, "source") ? "source" : null);
        if (!dutySide) continue;
        const holderId = (dutySide === "target" && !dutyRole(row, "source") && row.sourceIds?.[0]) || row.entityId;
        const candidates = itemByOfficial.get(holderId) || [];
        if (!candidates.length) continue;
        const matched = candidates.find((it) => it.spans.some((s) => s.start <= ev.moment + 1e-4 && s.end >= ev.moment - 1e-4))
          || candidates[0];
        const capSpan = matched.spans.find((s) => s.start <= ev.moment + 1e-4 && s.end >= ev.moment - 1e-4) || matched.spans[0];
        if (!capSpan) continue;
        for (const dId of row[`${dutySide}Ids`] || []) {
          const key = `${matched.org}|${matched.official}|${dId}`;
          if (!perHolderDuty.has(key)) perHolderDuty.set(key, { item: matched, dutyId: dId, events: [], capSpan });
          perHolderDuty.get(key).events.push({ moment: ev.moment, op: row.op, span: capSpan });
        }
      }
    }
    for (const rec of perHolderDuty.values()) {
      rec.events.sort((a, b) => a.moment - b.moment);
      const segs = [];
      for (let i = 0; i < rec.events.length; i += 1) {
        const cur = rec.events[i];
        const next = rec.events[i + 1];
        const sp = cur.span;
        if (cur.op === "Assign") {
          const t0 = Math.max(sp.start, cur.moment);
          const t1 = Math.min(sp.end, next ? next.moment : sp.end);
          if (t1 >= t0 - 1e-4) segs.push({ t0, t1, x0: x(t0), x1: x(t1) });
        } else if (i === 0 || rec.events[i - 1].op !== "Assign") {
          const t0 = sp.start;
          const t1 = Math.min(sp.end, cur.moment);
          if (t1 >= t0 - 1e-4) segs.push({ t0, t1, x0: x(t0), x1: x(t1) });
        }
      }
      if (!segs.length) segs.push({ t0: rec.capSpan.start, t1: rec.capSpan.end, x0: x(rec.capSpan.start), x1: x(rec.capSpan.end) });
      const laneIdx = Math.floor(itemLane.get(rec.item) ?? 0);
      if (!laneDutyGroups.has(laneIdx)) laneDutyGroups.set(laneIdx, []);
      laneDutyGroups.get(laneIdx).push({ item: rec.item, dutyId: rec.dutyId, segs });
    }
  }

  const laneSubDutyCount = new Array(laneCount).fill(0);
  const subRowByItemDuty = new Map();
  for (const [laneIdx, groups] of laneDutyGroups) {
    const subRows = [];
    for (const grp of groups) {
      let sr = -1;
      for (let i = 0; i < subRows.length; i += 1) {
        const clash = subRows[i].some((other) => other.segs.some((a) => grp.segs.some((b) => (
          (a.t0 < b.t1 - 1e-4 && b.t0 < a.t1 - 1e-4)
          || Math.max(b.x0 - a.x1, a.x0 - b.x1) < 16
        ))));
        if (!clash) { sr = i; break; }
      }
      if (sr < 0) {
        sr = subRows.length;
        subRows.push([]);
      }
      subRows[sr].push(grp);
      if (!subRowByItemDuty.has(grp.item)) subRowByItemDuty.set(grp.item, new Map());
      subRowByItemDuty.get(grp.item).set(String(grp.dutyId), sr);
    }
    laneSubDutyCount[laneIdx] = subRows.length;
  }

  const laneHeights = [];
  const laneTops = [0];
  for (let i = 0; i < laneCount; i += 1) {
    const h = G.STAFF_ROW + (laneSubDutyCount[i] || 0) * OFFICE_DUTY_SUB_H;
    laneHeights.push(h);
    laneTops.push(laneTops[i] + h);
  }
  const totalH = laneTops[laneCount] || 0;
  const topAtLane = (ln) => {
    const lo = Math.max(0, Math.min(laneCount - 1, Math.floor(ln)));
    const hi = Math.max(0, Math.min(laneCount - 1, Math.ceil(ln)));
    return laneTops[lo] + (ln - lo) * (laneTops[hi] - laneTops[lo]);
  };

  const itemOffsetY = new Map();
  const itemDutySubOffsets = new Map();
  const itemDutySubRows = new Map();
  for (const it of items) {
    const ln = itemLane.get(it) ?? 0;
    const top = topAtLane(ln);
    itemOffsetY.set(it, top + G.STAFF_ROW / 2);
    const subMap = subRowByItemDuty.get(it);
    if (subMap && subMap.size) {
      const offMap = new Map();
      for (const [dKey, sr] of subMap) {
        // B2 淡花青附属托屉紧贴标准细梅紫胶囊下沿，每子行高与 OFFICE_DUTY_SUB_H 保持一致。
        offMap.set(dKey, top + G.STAFF_ROW + sr * OFFICE_DUTY_SUB_H + 5.8);
      }
      itemDutySubOffsets.set(it, offMap);
      itemDutySubRows.set(it, new Map(subMap));
    }
  }

  return {
    laneCount,
    laneTops,
    laneHeights,
    itemLane,
    itemOffsetY,
    itemDutySubOffsets,
    itemDutySubRows,
    totalH,
  };
}
