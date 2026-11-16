/**
 * 宋代官制时间点时刻换算、实体生命周期存续区间判定与一对一改名链解析模块。
 */

import {
  classifyExistenceEffect,
  evolutionDeactivationYears,
} from "../../../shared/entity_lifecycle.js";

export { classifyExistenceEffect };

export const SNAPSHOT_TIME_TYPES = new Set(["exact", "range", "bounded"]);
// 推定存续分档：最后一条记载后 30 年内为推定，超过 30 年或跨过全面重组为弱推定。
// 30 年依据库内记载间隔的存续估计（约四分之三仍存续），两个断点为元丰改制与南渡。
export const PRESUMPTION_STRONG_YEARS = 30;
export const PRESUMPTION_BREAKPOINTS = [1082, 1127];

/**
 * 推算时间点确定已发生的日历年份（`bounded` 纪年取区间上界年，避免把存废变化提前到区间起点）。
 * @param {object|null} timepoint 时间点记录
 * @returns {number|null} 确定生效公元年份或 `null`
 */
export function effectiveCalendarYear(timepoint) {
  if (!SNAPSHOT_TIME_TYPES.has(timepoint?.time_type) || timepoint?.year_start == null) return null;
  // “元祐初/熙宁末”等 bounded 纪年只知道事件落在一个区间内；到上界年后
  // 才能确定事件已经发生，避免把存废变化提前到区间起点。
  if (timepoint.time_type === "bounded") return timepoint.year_end ?? timepoint.year_start;
  return timepoint.year_start;
}

// 年内位置：闰月排在同名月之后，日在月内。结果落在 (0, 1) 内，只用于同一年内排先后。
const MONTH_SLOTS = 26;
const DAY_SLOTS = 32;
/**
 * 将农历月份、是否闰月与日期换算为 `[0, 1)` 区间内的单调年内小数偏移。
 * @param {number|string|null} month 月份数字
 * @param {boolean} [isLeapMonth=false] 是否闰月
 * @param {number|string|null} [day=null] 日期数字
 * @returns {number} 年内浮点小数偏移
 */
export function intraYearFraction(month, isLeapMonth = false, day = null) {
  const monthNumber = Number(month);
  if (!Number.isFinite(monthNumber) || monthNumber < 1) return 0;
  const slot = monthNumber * 2 + (isLeapMonth ? 1 : 0);
  const dayNumber = Number.isFinite(Number(day)) ? Number(day) : 0;
  return (slot * DAY_SLOTS + dayNumber) / (MONTH_SLOTS * DAY_SLOTS);
}

// 取某年年末的时刻：该年所有事件（含有月日的）都已生效。
export const YEAR_END_FRACTION = 0.9999;

/**
 * 时间点的生效时刻 = 生效年 + 年内位置。只知道年份（或 bounded 区间）的记载
 * 位于该年年初，即选中该年的任一年内阶段都已生效。
 * @param {object|null} timepoint 时间点记录
 * @returns {number|null} 生效浮点时刻或 `null`
 */
export function timepointMoment(timepoint) {
  const year = effectiveCalendarYear(timepoint);
  if (year == null) return null;
  if (timepoint.time_type === "bounded" || year !== timepoint.year_start) return year;
  return year + intraYearFraction(timepoint.month, Boolean(timepoint.is_leap_month), timepoint.day);
}

const effectiveYear = timepointMoment;

// 区间内的罢废按区间终点生效，但不能晚于同一实体此后（按区间起点排序）的下一条纪年记载：
// 如三衙“南宋初（1127—1162）体制几近废坏”之后紧接“绍兴五年至七年渐次恢复”，
// 罢废须落在恢复之前，否则会把已恢复的三衙在 1162 年再次撤掉。
/**
 * 防止 `bounded` 罢废时间点的上界越过同一实体后续已确证复置时间点。
 * @param {object} timepoint 待裁剪时间点
 * @param {Array<object>} datedTimepoints 同实体有纪年时间点列表
 * @returns {number|null} 修正后的生效时刻
 */
export function clampedEffectiveYear(timepoint, datedTimepoints) {
  const year = effectiveYear(timepoint);
  if (timepoint.time_type !== "bounded" || timepoint.lifecycle_effect !== "deactivate") return year;
  const next = datedTimepoints
    .filter((other) => other !== timepoint && other.year_start > timepoint.year_start)
    .map((other) => other.year_start);
  // 落在下一条记载的前一年：同一年内排序会按区间终点比较，不能与下一条同年。
  return next.length ? Math.max(timepoint.year_start, Math.min(year, Math.min(...next) - 1)) : year;
}

/**
 * 判断时间点是否具备可参与截面推算的有效纪年时刻。
 * @param {object|null} timepoint 时间点记录
 * @returns {boolean} 是否有确定时刻
 */
export function isDated(timepoint) {
  return effectiveYear(timepoint) != null;
}

/**
 * 为标注“单次存在证据”等仅能证明当次见存的实体生成不向外无限延展的瞬时存续窗口。
 * @param {object} entity 实体对象
 * @param {Array<object>} timepoints 实体时间点列表
 * @returns {Array<{ start: number, end: number }>|null} 瞬时见存区间数组或常规生命周期下的 `null`
 */
export function temporaryEvidenceIntervals(entity, timepoints) {
  const singleEvidence = timepoints.some((timepoint) => (
    String(timepoint.attr_category || "").includes("单次存在证据")
  ));
  if (singleEvidence) {
    return timepoints.filter(isDated).map((timepoint) => ({
      start: timepoint.year_start,
      end: (timepoint.year_end ?? timepoint.year_start) + 1,
    }));
  }
  if (!timepoints.some((timepoint) => String(timepoint.attr_category || "").includes("临时"))) {
    return null;
  }
  const dated = timepoints.filter(isDated).sort((a, b) => effectiveYear(a) - effectiveYear(b) || a.id - b.id);
  const intervals = [];
  let active = null;
  for (const timepoint of dated) {
    const effect = classifyExistenceEffect(timepoint, entity);
    const start = timepoint.time_type === "bounded" && effect === "activate"
      ? timepoint.year_start : effectiveYear(timepoint);
    // 半开时刻区间：普通见存仍保留到记载年末，明确罢废则在实际月日终止。
    const end = (timepoint.year_end ?? timepoint.year_start) + 1;
    if (effect === "activate") {
      if (active) intervals.push(active);
      active = { start, end };
    } else if (effect === "deactivate") {
      if (active) intervals.push({ ...active, end: start });
      active = null;
    } else if (effect !== "ignore" && active) {
      active.end = Math.max(active.end, end);
    } else if (effect !== "ignore") {
      intervals.push({ start, end });
    }
  }
  if (active) intervals.push(active);
  return intervals;
}

/**
 * 沿 `prev_id` 前驱指针计算时间点在同实体事件链中的拓扑深度（带环路保护）。
 * @param {object} timepoint 时间点记录
 * @param {Map<number, object>} byId 时间点 ID 索引
 * @returns {number} 链深度计数
 */
export function chainDepth(timepoint, byId) {
  let depth = 0;
  let current = timepoint;
  const seen = new Set();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    const previous = byId.get(current.prev_id);
    if (!previous || previous.entity_id !== timepoint.entity_id) break;
    depth += 1;
    current = previous;
  }
  return depth;
}

/**
 * 按生效时刻、区间上界、事件链拓扑深度与主键 ID 对时间点做确定性全序比较。
 * @param {object} a 时间点 A
 * @param {object} b 时间点 B
 * @param {Map<number, object>} byId 时间点 ID 索引
 * @returns {number} 比较差值
 */
export function compareTimepoints(a, b, byId) {
  return (effectiveYear(a) - effectiveYear(b))
    || ((a.year_end ?? a.year_start) - (b.year_end ?? b.year_start))
    || (chainDepth(a, byId) - chainDepth(b, byId))
    || (a.id - b.id);
}

/**
 * 判断同实体的两个时间点在显式 `prev_id` 链中是否存在已知先后偏序。
 * @param {object} a 时间点 A
 * @param {object} b 时间点 B
 * @param {Map<number, object>} byId 时间点 ID 索引
 * @returns {number} `-1`、`1` 或无直接链序时的 `0`
 */
export function compareKnownChainOrder(a, b, byId) {
  if (!a || !b || a.id === b.id || a.entity_id !== b.entity_id) return 0;
  let current = b;
  const seen = new Set();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    current = byId.get(current.prev_id);
    if (!current || current.entity_id !== b.entity_id) break;
    if (current.id === a.id) return -1;
  }
  current = a;
  seen.clear();
  while (current?.prev_id != null && !seen.has(current.prev_id)) {
    seen.add(current.prev_id);
    current = byId.get(current.prev_id);
    if (!current || current.entity_id !== a.entity_id) break;
    if (current.id === b.id) return 1;
  }
  return 0;
}

/**
 * 综合关系显式生效年或主客体两端时间点推算关系状态的生效时刻。
 * @param {object} state 关系状态记录
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {number|null} 关系状态生效时刻
 */
export function relationEffectiveYear(state, timepointById) {
  if (state.effective_year != null) return state.effective_year;
  const endpointYears = [state.subject_timepoint_id, state.object_timepoint_id]
    .map((id) => timepointById.get(id))
    .filter(isDated)
    .map(effectiveYear);
  return endpointYears.length ? Math.max(...endpointYears) : null;
}

// 隶属、编制、统称成员等关系：端点是模糊时期（bounded）时，与机构自身记载一致，
// 从区间起点生效（可能），到区间终点才确定。前后演变（改名、并入）不用此规则，仍按区间终点。
/**
 * 计算隶属关系端点的起始可见时刻（`bounded` 取下界以允许虚线展示可能存续态）。
 * @param {object|null} timepoint 端点时间点
 * @returns {number|null} 隶属可见起始时刻
 */
export function affiliationMoment(timepoint) {
  if (timepoint?.time_type === "bounded" && isDated(timepoint)) return timepoint.year_start;
  return effectiveYear(timepoint);
}

/**
 * 推算上下级或编制隶属状态开始进入截面的最早可见时刻。
 * @param {object} state 关系状态记录
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {number|null} 隶属生效时刻
 */
export function affiliationEffectiveYear(state, timepointById) {
  if (state.effective_year != null) return state.effective_year;
  const years = [state.subject_timepoint_id, state.object_timepoint_id]
    .map((id) => timepointById.get(id)).filter(isDated).map(affiliationMoment);
  return years.length ? Math.max(...years) : null;
}

// 关系确定的时刻：模糊端点到区间终点才确定；起止同年的模糊锚点（如“X以前”）始终不确定。
/**
 * 推算上下级或编制隶属状态完全落定（不再带 `bounded` 不确定性）的时刻。
 * @param {object} state 关系状态记录
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {number|null} 完全确证时刻
 */
export function affiliationCertainYear(state, timepointById) {
  if (state.effective_year != null) return state.effective_year;
  const years = [state.subject_timepoint_id, state.object_timepoint_id]
    .map((id) => timepointById.get(id)).filter(isDated)
    .map((point) => point.time_type !== "bounded" ? effectiveYear(point)
      : (point.year_end ?? point.year_start) > point.year_start ? point.year_end : Infinity);
  return years.length ? Math.max(...years) : null;
}

/**
 * 识别“下设分库/分案”型拆分事件（同一实体同年或后继仍充当父机构时，分设子机构不导致母机构自身废止）。
 * @param {object} timepoint `split` 类型时间点
 * @param {Set<number>} parentTimepointIds 充当上下级父端的时间点集合
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {boolean} 母机构是否继续存续
 */
export function subdivisionKeepsParent(timepoint, parentTimepointIds, timepointById) {
  if ((timepoint.event_type ?? timepoint.eventType) !== "split") return false;
  // 分设关系可能抽取在同一实体链的稍后节点（如“分三库”后下一节点详列四库）。
  // 只要同一链上同年或后继节点仍作为上下级关系父端，就证明这是“下设”，
  // 不是上级实体自身终止。
  for (const parentId of parentTimepointIds) {
    const parentState = timepointById.get(parentId);
    if (!parentState || parentState.entity_id !== timepoint.entity_id) continue;
    if (parentId === timepoint.id || compareKnownChainOrder(timepoint, parentState, timepointById) < 0) {
      return true;
    }
  }
  return false;
}

/**
 * 有纪年的一对一改名：前后演变的后继端时间点为“改名”，且同一时刻旧名只有这一条
 * 出边、新名只有这一条入边。并入、职事转移、拆分等一对一演变不在此列，否则会把
 * 随旧机构罢废的下级长期挂到接收机构之下（如元丰改制三司职事归户部）。
 * 返回 Map：旧名实体 → 按时刻升序的 [{ target, moment }]。
 * @param {Array<object>} evolutionEdges 前后演变关系边列表
 * @param {Map<number, object>} timepointById 时间点索引
 * @returns {Map<number, Array<{ target: number, moment: number }>>} 旧名实体到改名迁移记录的映射
 */
export function renameTransitions(evolutionEdges, timepointById) {
  const items = [];
  for (const edge of evolutionEdges || []) {
    for (const state of edge.states || []) {
      const moment = relationEffectiveYear(state, timepointById);
      if (moment == null) continue;
      items.push({
        source: edge.source,
        target: edge.target,
        moment,
        renamed: timepointById.get(state.object_timepoint_id)?.event_type === "rename",
      });
    }
  }
  const outgoing = new Map();
  const incoming = new Map();
  const bump = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1);
  for (const item of items) {
    bump(outgoing, `${item.source}@${item.moment}`);
    bump(incoming, `${item.target}@${item.moment}`);
  }
  const result = new Map();
  for (const item of items) {
    if (!item.renamed) continue;
    if (outgoing.get(`${item.source}@${item.moment}`) !== 1) continue;
    if (incoming.get(`${item.target}@${item.moment}`) !== 1) continue;
    if (!result.has(item.source)) result.set(item.source, []);
    result.get(item.source).push({ target: item.target, moment: item.moment });
  }
  for (const list of result.values()) list.sort((a, b) => a.moment - b.moment);
  return result;
}

/**
 * 在升序数值数组中二分查找首个严格大于 `value` 的位置索引。
 * @param {number[]} values 升序数值数组
 * @param {number} value 目标数值
 * @returns {number} 上界下标
 */
export function upperBound(values, value) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// 某时刻各实体的基础存续（自身设撤记载、关系证据与演变终止；尚未做上级连带隐去）。
// 年末时刻的结果按索引缓存，供判断“上级是否在某年末重新出现过”时复用。
/**
 * 计算指定浮点时刻下全集实体的存续集合、确定/可能存在状态与同源改名映射。
 * @param {object} index `snapshotIndex` 返回的加速索引
 * @param {number} year 目标浮点时刻
 * @returns {object} 实体存续判定结果
 */
export function entityPresence(index, year) {
  const { timepointById, transitions, transitionMoments, deactivationsByBucket, localEntries, activationMomentsByEntity, effects } = index;
  const calendarYear = Math.floor(year);
  const cacheable = Math.abs(year - calendarYear - YEAR_END_FRACTION) < 1e-9;
  if (cacheable && index.presenceByYearEnd?.has(year)) return index.presenceByYearEnd.get(year);
  const currentTimepointByEntity = new Map();
  const possibleEntityIds = new Set();
  // 推定存在：最后一条记载之后、无罢废记载（含弱推定）。视图按推定强弱淡化，不画虚线。
  const presumedEntityIds = new Set();
  const weakPresumedEntityIds = new Set();
  // 自身存续有明确起止（明确设立之后、其后有明确撤销）的实体：上级消失时不连带隐去。
  // 例如三司勾院 980 年设、986 年撤，983 年三司分为三部后它仍存续。
  const boundedEntityIds = new Set();
  const activatedAtByEntity = new Map(); // 最近一次明确设立的生效时刻
  for (const [entityId, local] of localEntries) {
    const intervalIndex = upperBound(local.boundaries, year);
    let state = local.states[intervalIndex];
    if (!state) {
      const hierarchyParentTimepointIds = new Set(local.parents.filter(item => item.moment <= year).map(item => item.id));
      // Preserve sorting of the eligible subset: chain order can override dates,
      // so sorting the full history once and slicing it would alter semantics.
      // 关系可借另一端的纪年证明实体在场；但实体有明确“始置”记载、且此前没有自身
      // 纪年记录时，早于始置的关系证据不能证明它已存在（如三司都磨勘司端拱二年始置，
      // 却因隶属关系挂在三司“宋初”而被判 960 年即存在）。
      const firstEstablish = Math.min(...local.evidence
        .filter((item) => item.kind === "timepoint" && item.timepoint?.event_type === "establish"
          && effects.get(item.timepoint) === "activate")
        .map((item) => item.effectiveYear));
      const guardBeforeEstablish = Number.isFinite(firstEstablish)
        && !local.evidence.some((item) => item.kind === "timepoint" && item.effectiveYear < firstEstablish);
      const evidenceTimeline = local.evidence.filter(item => item.effectiveYear <= year
        && !(guardBeforeEstablish && item.kind === "relation" && item.effectiveYear < firstEstablish)).sort((a, b) => (
        // 关系证据挂在实体自身的时间点上；若链已明确先后，就不能让一个宽泛
        // “熙宁间”关系按区间上界排到其后继的明确废罢事件之后，造成旧机构复活。
        compareKnownChainOrder(a.timepoint, b.timepoint, timepointById)
        || a.effectiveYear - b.effectiveYear
        // 同年关系先证明“这一年存在”，自身的明确罢废事件随后覆盖它。
        || (a.kind === b.kind ? 0 : a.kind === "relation" ? -1 : 1)
        || (a.kind === "timepoint" && b.kind === "timepoint"
          ? compareTimepoints(a.timepoint, b.timepoint, timepointById)
          : 0)
      ));
      let exists = null;
      let currentState = null;
      let explicitlyDeactivated = false;
      let certain = false;
      // 有“时间不精确”的证据支撑（模糊时期未到终点等，不含借年）：画虚线的“可能存在”。
      let vague = false;
      let activatedAt = null; // 最近一次明确设立的生效时刻；明确撤销后清空
      for (const evidence of evidenceTimeline) {
        if (evidence.kind === "relation") {
          // 关系只能补足“尚无明确存废结论”的存在证据。实体已经由自身时间点
          // 明确罢废后，旧关系或名义隶属不能把它重新复活；必须等实体自身出现
          // “复置、重建”等激活时间点。
          if (!explicitlyDeactivated) {
            exists = true;
            const settled = evidence.certain && (evidence.certainYear ?? evidence.effectiveYear) <= year;
            certain ||= settled;
            if (!settled && !evidence.borrowed) vague = true;
          }
          if (!currentState && evidence.timepoint) currentState = evidence.timepoint;
          continue;
        }
        const { timepoint } = evidence;
        const effect = effects.get(timepoint);
        if (effect === "activate") {
          exists = true;
          certain ||= evidence.certainYear <= year;
          if (evidence.certainYear > year) vague = true;
          explicitlyDeactivated = false;
          activatedAt = evidence.effectiveYear;
        }
        else if (effect === "deactivate") {
          // “分为四库”既可能表示原机构拆分终止，也可能表示仍存的上级下设四库。
          // 同一时间点若确实是上下级关系的父端，结构化关系证明后者成立。
          exists = subdivisionKeepsParent(timepoint, hierarchyParentTimepointIds, timepointById);
          explicitlyDeactivated = !exists;
          certain = exists;
          vague = false;
          if (!exists) activatedAt = null;
        }
        else if (effect === "ignore") {
          currentState = timepoint;
          continue;
        }
        // 模糊见存先允许可能存在；确切见存可提前确认，但不能覆盖明确罢废。
        else {
          if (exists == null) exists = true;
          if (exists && evidence.certainYear <= year) certain = true;
          else if (exists) vague = true;
        }
        currentState = timepoint;
      }
      // 有界：其后（晚于当前时刻、不早于该次设立）还有自身的明确撤销。
      const bounded = activatedAt != null && local.evidence.some((item) => (
        item.kind === "timepoint"
        && item.effectiveYear > year
        && item.effectiveYear >= activatedAt
        && effects.get(item.timepoint) === "deactivate"
      ));
      // 推定存在：最后一条记载之后没有罢废记载；或当年只有借年证据支撑（年份来自对端事件）。
      const presumed = exists && (year >= local.presumedFrom || (!certain && !vague));
      if (presumed) certain = false;
      const weakPresumed = presumed && year >= local.weakPresumedFrom;
      state = { exists, currentState, bounded, activatedAt, certain, presumed, weakPresumed };
      local.states[intervalIndex] = state;
    }
    let { exists, currentState } = state;
    const temporaryIntervals = local.temporaryIntervals;
    if (exists && temporaryIntervals
      && !temporaryIntervals.some((interval) => interval.start <= year && year < interval.end)) exists = false;
    if (exists) currentTimepointByEntity.set(entityId, currentState);
    if (exists && !state.certain) possibleEntityIds.add(entityId);
    if (exists && state.presumed) presumedEntityIds.add(entityId);
    if (exists && state.weakPresumed) weakPresumedEntityIds.add(entityId);
    if (exists && state.bounded) boundedEntityIds.add(entityId);
    if (exists && state.activatedAt != null) activatedAtByEntity.set(entityId, state.activatedAt);
  }

  const transitionBucket = upperBound(transitionMoments, year);
  let evolutionDeactivations = deactivationsByBucket.get(transitionBucket);
  if (!evolutionDeactivations) {
    evolutionDeactivations = evolutionDeactivationYears(transitions, year);
    deactivationsByBucket.set(transitionBucket, evolutionDeactivations);
  }
  for (const [entityId, deactivationYear] of evolutionDeactivations) {
    const activations = activationMomentsByEntity.get(entityId);
    const idx = activations ? upperBound(activations, year) - 1 : -1;
    const restoredLater = idx >= 0 && activations[idx] > deactivationYear;
    if (!restoredLater) {
      currentTimepointByEntity.delete(entityId);
      possibleEntityIds.delete(entityId);
      presumedEntityIds.delete(entityId);
      weakPresumedEntityIds.delete(entityId);
    }
  }
  const result = { currentTimepointByEntity, boundedEntityIds, activatedAtByEntity, possibleEntityIds, presumedEntityIds, weakPresumedEntityIds };
  if (cacheable) {
    if (!index.presenceByYearEnd) index.presenceByYearEnd = new Map();
    index.presenceByYearEnd.set(year, result);
  }
  return result;
}

/**
 * 截面中某实体的存在状态：certain 确定、possible 可能（时间不精确）、presumed 推定、weak 弱推定；不存在为 null。
 * @param {object} snapshot 截面快照对象
 * @param {number} entityId 实体 ID
 * @returns {"certain"|"possible"|"presumed"|"weak"|null} 存在状态标签或 `null`
 */
export function existenceStateOf(snapshot, entityId) {
  if (!snapshot.entityIds.has(entityId)) return null;
  if (snapshot.presumedEntityIds?.has(entityId)) return snapshot.weakPresumedEntityIds?.has(entityId) ? "weak" : "presumed";
  return snapshot.possibleEntityIds?.has(entityId) ? "possible" : "certain";
}
