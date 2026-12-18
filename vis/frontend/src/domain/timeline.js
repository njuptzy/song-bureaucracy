import { focusFacts, focusLineage, diffFocusFacts } from "./transition_model.js";
import { YEAR_END_FRACTION } from "./snapshot.js";
import { toRaw } from "vue";
import { collectiveLifecycleTimepoints } from "../../../shared/collective_lifecycle.js";
import { EVENT_TYPE_LABELS } from "./relation.js";

/**
 * 局部时间轴（如 CBDB 任官分布条）年份视窗范围计算、缩放平移、自适应刻度与无重叠泳道分配工具。
 */
// 小型年份轴的可见范围：默认取数据自身的最早到最晚年份，两端各留约 4%，跨度至少 8 年；
// 缩放与平移都不越出这个默认范围（与左栏机构时间线当初的规则一致，不强行拉到 960–1279）。
const PAD_RATIO = 0.04;
const MIN_EXTENT = 8;
const MIN_SPAN = 3;

/**
 * 根据有效年份集合计算带两侧边距与最小跨度保底的默认年份总范围。
 * @param {number[]} years 年份数值数组
 * @returns {[number, number]|null} `[lo, hi]` 范围或空输入下的 `null`
 */
export function yearExtent(years) {
  const valid = years.filter((year) => Number.isFinite(year));
  if (!valid.length) return null;
  let lo = Math.min(...valid), hi = Math.max(...valid) + 1;
  const pad = Math.max((hi - lo) * PAD_RATIO, (MIN_EXTENT - (hi - lo)) / 2, 0);
  return [lo - pad, hi + pad];
}

/**
 * 将候选视窗 `[start, end]` 限制在总跨度 `extent` 与最小跨度约束内。
 * @param {number} start 候选起点年份
 * @param {number} end 候选终点年份
 * @param {[number, number]} extent 允许的总范围边界
 * @returns {[number, number]} 裁剪后的合法视窗
 */
function clampWindow(start, end, extent) {
  const span = Math.min(Math.max(end - start, Math.min(MIN_SPAN, extent[1] - extent[0])), extent[1] - extent[0]);
  const from = Math.min(Math.max(start, extent[0]), extent[1] - span);
  return [from, from + span];
}

// factor < 1 放大；anchor 为光标所在年份，缩放前后它在轴上的位置不变。
/**
 * 以锚点年份为不动点按比例缩放当前视窗。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @param {number} factor 缩放倍率
 * @param {number} anchor 锚点年份
 * @returns {[number, number]} 缩放后的视窗
 */
export function zoomWindow(view, extent, factor, anchor) {
  const ratio = (anchor - view[0]) / (view[1] - view[0]);
  const span = (view[1] - view[0]) * factor;
  return clampWindow(anchor - span * ratio, anchor - span * ratio + span, extent);
}

/**
 * 将当前年份视窗平移指定年数并限制在总边界内。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @param {number} years 平移年数
 * @returns {[number, number]} 平移后的视窗
 */
export function panWindow(view, extent, years) {
  return clampWindow(view[0] + years, view[1] + years, extent);
}

/**
 * 判断当前视窗是否已展示完整总跨度（无需启用拖拽平移）。
 * @param {[number, number]} view 当前视窗
 * @param {[number, number]} extent 总边界范围
 * @returns {boolean} 是否处于全跨度状态
 */
export function isFullWindow(view, extent) {
  return view[0] <= extent[0] + 1e-6 && view[1] >= extent[1] - 1e-6;
}

// 刻度：取 1、2、5 的十进倍数中使刻度不多于 maxTicks 个的最小步长。
/**
 * 为当前视窗挑选规整十进制步长生成不超过上限数量的刻度年份。
 * @param {[number, number]} view 当前视窗
 * @param {number} [maxTicks=4] 最大刻度数量
 * @returns {number[]} 刻度年份列表
 */
export function yearTicks(view, maxTicks = 4) {
  const span = view[1] - view[0];
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200].find((value) => span / value <= maxTicks) || 200;
  const ticks = [];
  for (let year = Math.ceil(view[0] / step) * step; year <= view[1]; year += step) ticks.push(year);
  return ticks;
}

// 任职区间逐条排到不重叠的行里（贪心，先到先占最上面一行）；超过 maxLanes 的叠在最后一行。
/**
 * 按贪心首空轨策略为一组起止年份区间分配不超过最大行数的泳道编号。
 * @param {Array<{ start: number, end: number }>} spans 待排布区间列表
 * @param {number} [maxLanes=8] 泳道数量上限
 * @returns {Array<object>} 附加 `lane` 属性后的区间列表
 */
export function assignLanes(spans, maxLanes = 8) {
  const ends = [];
  return spans.map(({ start, end }) => {
    let lane = ends.findIndex((last) => last < start);
    if (lane < 0) lane = ends.length < maxLanes ? ends.length : maxLanes - 1;
    ends[lane] = Math.max(ends[lane] ?? -Infinity, end);
    return lane;
  });
}

/** Resolves comparison intervals and facts, without changing the displayed time. */
export function createTemporalFocus({getData, getSnapshot, getNavigationStep, getStages,
  getObservedId, getMoment, getYear, getMode, yearSnapshot, yearMin}) {
  function stageContaining(stages, moment) {
    let found = null;
    for (const stage of stages) if (stage.moment <= moment) found = stage;
    return found;
  }

  function hasFocusChanges(changes) {
    return Boolean(changes) && Object.values(changes).some((list) => list.length);
  }

  function observedFactsAt(snapshot, entityId) {
    return focusFacts(snapshot, entityId, focusLineage(getData(), entityId));
  }

  function essentialStepChanges(changes) {
    return changes;
  }

  function stageInterval(stages, stage, year) {
    const index = stages.indexOf(stage);
    const from = index > 0 ? stages[index - 1].moment : year - 1 + YEAR_END_FRACTION;
    return { fromMoment: from, toMoment: getSnapshot()?.moment ?? stage.moment };
  }

  function currentStageChangeInfo() {
    const step = getNavigationStep();
    const stages = getStages();
    if (step?.entityId === getObservedId() && step.moment === getMoment()) {
      const stage = stages.find((item) => item.moment === step.moment);
      return {
        changes: step.changes, prefix: `${step.year}年${step.label} · 较上一时刻`,
        ...(stage ? stageInterval(stages, stage, step.year) : {}),
      };
    }
    const stage = stageContaining(stages, getMoment() ?? Infinity);
    return stage?.changes
      ? {
        changes: essentialStepChanges(stage.changes), prefix: stage.isYearStart ? "较上年末" : "较上一段",
        ...stageInterval(stages, stage, getYear()),
      }
      : null;
  }

  function currentStepChangeInfo() {
    const entityId = getObservedId();
    const year = getYear();
    if (entityId == null || year == null || getMode() !== "hierarchy") return null;
    const stageInfo = currentStageChangeInfo();
    if (stageInfo) return stageInfo;
    if (year <= yearMin) return null;
    return {
      changes: essentialStepChanges(
        diffFocusFacts(observedFactsAt(yearSnapshot(year - 1), entityId), observedFactsAt(yearSnapshot(year), entityId)),
      ),
      prefix: "较上一年",
      fromMoment: year - 1 + YEAR_END_FRACTION,
      toMoment: year + YEAR_END_FRACTION,
    };
  }
  return { stageContaining, hasFocusChanges, observedFactsAt, essentialStepChanges,
    stageInterval, currentStageChangeInfo, currentStepChangeInfo };
}

/**
 * 同一年份内多条时间线事件的先后排序工具：综合 `prev_id` 显式链序、月日粒度覆盖与 `sort_order`。
 */
// 时间线同一年内的先后：先看库中时间链（prev_id / succ_id）的先后，再看解析出的 sort_order。
// “开宝八年后不久”只解析到年份（sort_order 小于“开宝八年十一月十日”），但链上它在“始置”之后。
// 时间链只用来定同年内的先后，不改变跨年的排序（有的链与年份并不一致）；且只在一条的时间比另一条粗、
// 日期本身分不出先后时才用（只到年对上具体月日，或只到月对上同月某日）。两条都精确到不同月日时以日期为准。
// sort_order 编码：年 × 100000 + 月 × 200 + 日（月日缺省为 0）。
/**
 * 判断粗粒度编码序号（如仅记年或仅记月）是否包含另一个同年月更细粒度序号。
 * @param {number|null} coarse 粗粒度排序码
 * @param {number|null} fine 细粒度排序码
 * @returns {boolean} 是否构成包含覆盖关系
 */
function coarseCovers(coarse, fine) {
  if (coarse == null || fine == null) return false;
  const year = (value) => Math.floor(value / 100000);
  const rest = (value) => value % 100000;
  if (year(coarse) !== year(fine)) return false;
  if (rest(coarse) === 0) return true;
  const month = (value) => Math.floor(rest(value) / 200);
  const day = (value) => rest(value) % 200;
  return day(coarse) === 0 && month(coarse) === month(fine);
}
/**
 * 遍历同一实体的 `prev_id` 链表生成各时间点的链内先后位置索引。
 * @param {Array<object>} [points=[]] 时间点列表
 * @returns {Map<number, { chain: number, index: number }>} 时间点 ID 到链序号位置的映射
 */
export function timelineChainPositions(points = []) {
  const byId = new Map(points.map((point) => [point.id, point]));
  const positions = new Map();
  for (const head of points.filter((point) => point.prev_id == null || !byId.has(point.prev_id))) {
    let current = head;
    let index = 0;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (!positions.has(current.id)) positions.set(current.id, { head: head.id, index });
      index += 1;
      current = byId.get(current.succ_id);
    }
  }
  return positions;
}

/**
 * 对两条时间线事件按年份、同链拓扑顺序、细粒度月日及主键做稳定排序比较。
 * @param {object} a 事件 A
 * @param {object} b 事件 B
 * @param {Map<number, object>} positions `timelineChainPositions` 生成的链位置映射
 * @returns {number} 比较差值
 */
export function compareTimelineEvents(a, b, positions) {
  const yearDiff = (a.year ?? Infinity) - (b.year ?? Infinity);
  if (yearDiff) return yearDiff;
  const pa = positions.get(a.item?.id ?? a.id);
  const pb = positions.get(b.item?.id ?? b.id);
  const sa = a.item?.sort_order, sb = b.item?.sort_order;
  const datesUndecided = sa === sb || coarseCovers(sa, sb) || coarseCovers(sb, sa);
  if (datesUndecided && pa && pb && pa.head === pb.head && pa.index !== pb.index) return pa.index - pb.index;
  return (a.item?.sort_order ?? 0) - (b.item?.sort_order ?? 0);
}

/** 仅对当前主体已筛选的记载分组。相同引文下的静态名单只折叠显示，不生成历史事件。 */
export function groupTimelineRecords(events, citations = {}) {
  const groups = new Map();
  for (const event of events) {
    const { item, id } = event;
    const owner = item.inheritedFrom?.collectiveId ?? item.entity_id ?? null;
    let key = ['point', id];
    if (item.event_id != null && item.event_id !== '') {
      key = ['event', owner, item.event_id];
    } else if (item.lifecycle_effect === 'attest' && item.event_type === 'record') {
      const rows = citations[`T${id}`] || [];
      if (rows.length && rows.every(row => row.dict_entry_id != null && row.quotation?.trim() && !row.conflict_flag)) {
        const evidence = rows.map(row => JSON.stringify([row.dict_entry_id, row.citation, row.quotation])).sort();
        key = ['source', owner, item.raw_time, item.time_type, item.year_start, item.year_end, item.sort_order, evidence];
      }
    }
    const signature = JSON.stringify(key);
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push(event);
  }
  return [...groups.values()];
}

/** Cache derived records by dataset identity, preserving draft identifiers. */
export function createEntityTimelineCache(getData) {
let stripInheritedCache = { data: null, map: new Map() };
let stripRelationCache = { data: null, index: new Map() };
function stripInheritedLifecycle() {
  const data = toRaw(getData());
  if (stripInheritedCache.data !== data) stripInheritedCache = { data, map: collectiveLifecycleTimepoints(data) };
  return stripInheritedCache.map;
}
function stripRelationIndex() {
  const data = toRaw(getData());
  if (stripRelationCache.data === data) return stripRelationCache.index;
  const index = new Map();
  const push = (timepointId, entry) => {
    if (timepointId == null) return;
    if (!index.has(timepointId)) index.set(timepointId, []);
    const list = index.get(timepointId);
    if (!list.some((item) => item.otherId === entry.otherId && item.outgoing === entry.outgoing)) list.push(entry);
  };
  // 草稿里删掉的关系、改动前的旧版本仍留在数据中供对照，时间线只列现行关系
  const retired = (row) => row?._revision_status === "deleted" || row?._revision_status === "before";
  for (const relation of data?.changeRelations || []) {
    if (retired(relation)) continue;
    const fineType = relation.change_type && relation.change_type !== "待核" && relation.change_type !== "非变化" ? relation.change_type : "";
    const label = String(fineType || relation.display_relation_type || relation.relation_type || "关联").replace(/（[^）]*）|\([^)]*\)/g, "");
    push(relation.source_timepoint_id, { otherId: relation.target, outgoing: true, label, relation });
    push(relation.target_timepoint_id, { otherId: relation.source, outgoing: false, label, relation });
  }
  stripRelationCache = { data, index };
  return index;
}
return { inherited: stripInheritedLifecycle, relations: stripRelationIndex, dispose() { stripInheritedCache = {data:null,map:new Map()}; stripRelationCache = {data:null,index:new Map()}; } };
}

/**
 * 将输入值转为有限数值，无效输入返回 `null`。
 * @param {any} value 原始输入
 * @returns {number|null} 有限数值或 `null`
 */
/**
 * 宋代帝王在位纪年、年号区间标准化及“帝号·年号某年”标题格式化纯函数库。
 */
function finiteNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * 只接受服务端提供的年号记录，不从 SVG 文字或时间点原文猜测年号。
 * 服务端数据来自 vis/backend/normalize_times.py 的 ERA_YEARS。
 */
export function normalizeTimelineEras(eras) {
  if (!Array.isArray(eras)) return [];
  return eras
    .map((era) => ({
      name: String(era?.name ?? "").trim(),
      start: finiteNumber(era?.start),
      end: finiteNumber(era?.end),
      phase: String(era?.phase ?? "").trim(),
    }))
    .filter((era) => era.name && era.start != null && era.end != null && era.start <= era.end)
    .sort((left, right) => left.start - right.start || left.end - right.end || left.name.localeCompare(right.name, "zh-CN"));
}

/**
 * 清洗并规范化帝王庙号、名讳与在位起止年份列表。
 * @param {Array<object>} reigns 原始帝王在位配置数组
 * @returns {Array<object>} 规范化后的在位区间数组
 */
export function normalizeTimelineEmperorReigns(reigns) {
  if (!Array.isArray(reigns)) return [];
  return reigns
    .map((reign) => ({
      name: String(reign?.name ?? "").trim(),
      personalName: String(reign?.personalName ?? reign?.personal_name ?? "").trim(),
      start: finiteNumber(reign?.start),
      end: finiteNumber(reign?.end),
      phase: String(reign?.phase ?? "").trim(),
    }))
    .filter((reign) => (
      reign.name && reign.start != null && reign.end != null && reign.start <= reign.end
    ))
    .sort((left, right) => (
      left.start - right.start || left.end - right.end || left.name.localeCompare(right.name, "zh-CN")
    ));
}

/**
 * 查询指定公元年份所属的宋代年号记录（同年改元时取最后生效年号）。
 * @param {number} year 公元年份
 * @param {Array<object>} eras 年号配置数组
 * @returns {object|null} 匹配的年号对象或 `null`
 */
export function timelineEraForYear(year, eras) {
  const numericYear = finiteNumber(year);
  if (numericYear == null) return null;
  const matches = normalizeTimelineEras(eras)
    .filter((era) => numericYear >= era.start && numericYear <= era.end);
  return matches.at(-1) || null;
}

/**
 * 查询指定公元年份在位的宋代帝王记录。
 * @param {number} year 公元年份
 * @param {Array<object>} reigns 帝王在位配置数组
 * @returns {object|null} 匹配的帝王记录或 `null`
 */
export function timelineEmperorForYear(year, reigns) {
  const numericYear = finiteNumber(year);
  if (numericYear == null) return null;
  const matches = normalizeTimelineEmperorReigns(reigns)
    .filter((reign) => numericYear >= reign.start && numericYear <= reign.end);
  return matches.at(-1) || null;
}

/**
 * 格式化指定年份对应的帝王庙号名称（未知时返回 `'帝王未明'`）。
 * @param {number} year 公元年份
 * @param {Array<object>} reigns 帝王在位配置数组
 * @returns {string} 帝王庙号文本
 */
export function formatTimelineEmperor(year, reigns) {
  return timelineEmperorForYear(year, reigns)?.name || "帝王未明";
}

/**
 * 将正整数年号序数格式化为“元年 / 二年 / 十年”传统汉数字纪年写法。
 * @param {number} yearNumber 年号内第几年（>=1）
 * @returns {string} 传统汉数字年数文本
 */
export function formatChineseRegnalYear(yearNumber) {
  const numericYear = finiteNumber(yearNumber);
  if (numericYear == null || numericYear < 1 || !Number.isInteger(numericYear)) return "";
  if (numericYear === 1) return "元年";

  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (numericYear < 10) return `${digits[numericYear]}年`;
  if (numericYear < 20) return `十${numericYear % 10 ? digits[numericYear % 10] : ""}年`;
  if (numericYear < 100) {
    const tens = Math.floor(numericYear / 10);
    const ones = numericYear % 10;
    return `${digits[tens]}十${ones ? digits[ones] : ""}年`;
  }
  return `${numericYear}年`;
}

/**
 * 计算并格式化指定公元年份的宋代年号纪年（如 `'元丰三年'`）。
 * @param {number} year 公元年份
 * @param {Array<object>} eras 年号配置数组
 * @returns {string} 年号纪年字符串
 */
export function formatTimelineRegnalYear(year, eras) {
  const numericYear = finiteNumber(year);
  const era = timelineEraForYear(numericYear, eras);
  if (numericYear == null || !era) return "年号未明";
  const ordinal = Math.round(numericYear) - era.start + 1;
  const regnalYear = formatChineseRegnalYear(ordinal);
  return regnalYear ? `${era.name}${regnalYear}` : "年号未明";
}

/**
 * 组合公元年份、帝王庙号与年号纪年生成完整顶栏年份标题。
 * @param {number} year 公元年份
 * @param {Array<object>} eras 年号数组
 * @param {Array<object>} reigns 帝王在位数组
 * @returns {string} 完整年份标题文本
 */
export function formatTimelineHeader(year, eras, reigns) {
  const numericYear = finiteNumber(year);
  if (numericYear == null) return "年代未明";
  const emperor = formatTimelineEmperor(numericYear, reigns);
  const regnalYear = formatTimelineRegnalYear(numericYear, eras);
  return `${emperor} ${regnalYear}（${Math.round(numericYear)}年）`;
}

/**
 * 根据当前时间轴是单年精确选择还是区间选择生成对应标题。
 * @param {{ selectionActive: boolean, range: [number, number], rangeLabel?: string, eras: Array<object>, reigns: Array<object> }} options 时间轴选择状态与纪年表
 * @returns {string} 顶栏时间选择标题
 */
export function formatTimelineSelectionHeader({
  selectionActive,
  range,
  rangeLabel,
  eras,
  reigns,
}) {
  const [start, end] = Array.isArray(range) ? range : [];
  if (selectionActive && start === end) {
    return formatTimelineHeader(start, eras, reigns);
  }
  return String(rangeLabel ?? "");
}

/**
 * 按固定步长生成 `[yearMin, yearMax]` 闭区间内的整数刻度年份数组。
 * @param {number} yearMin 最小年份
 * @param {number} yearMax 最大年份
 * @param {number} [step=10] 刻度步长
 * @returns {number[]} 刻度年份列表
 */
export function buildTimelineYearTicks(yearMin, yearMax, step = 10) {
  const min = Math.ceil(Number(yearMin));
  const max = Math.floor(Number(yearMax));
  const interval = Math.max(1, Math.floor(Number(step) || 10));
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return [];
  const ticks = new Set([min, max]);
  for (let year = Math.ceil(min / interval) * interval; year <= max; year += interval) {
    ticks.add(year);
  }
  return [...ticks].sort((left, right) => left - right);
}

/**
 * 为年号文字分配各自的真实时间段。
 *
 * 年号的起止竖线和时间段始终保留；默认按映射后的格宽显示完整名称。
 * 局部拉宽后短年号也能显示，压窄后放不下的名称隐藏，不挤入相邻时间格。
 */
export function layoutTimelineEraLabels(eras, xOf, options = {}) {
  const minYears = Math.max(0, Number(options.minYears) || 0);
  const fontSize = Number(options.fontSize) > 0 ? Number(options.fontSize) : 10;
  const padding = Number.isFinite(Number(options.padding))
    ? Math.max(0, Number(options.padding))
    : 0;
  const records = normalizeTimelineEras(eras);
  const laidOut = records.map((era) => {
    const startX = Number(xOf(era.start));
    const endX = Number(xOf(era.end + 1));
    const validGeometry = Number.isFinite(startX) && Number.isFinite(endX);
    const safeStartX = validGeometry ? startX : 0;
    const safeEndX = validGeometry ? Math.max(startX, endX) : 0;
    const slotWidth = Math.max(0, safeEndX - safeStartX);
    // 阈值按起止年份的跨度计算：963—968 的跨度是 5 年。
    const spanYears = Math.max(0, era.end - era.start);
    return {
      ...era,
      startX: safeStartX,
      endX: safeEndX,
      slotWidth,
      spanYears,
      labelVisible: validGeometry && spanYears >= minYears,
      labelHiddenReason: validGeometry && spanYears >= minYears ? null : "short-range",
    };
  });

  for (let index = 0; index < laidOut.length; index += 1) {
    const item = laidOut[index];
    const nextStartX = laidOut[index + 1]?.startX ?? item.endX;
    const labelEndX = Math.min(item.endX, nextStartX);
    const labelSlotWidth = Math.max(0, labelEndX - item.startX - padding * 2);
    const maxCharacters = Math.floor(labelSlotWidth / fontSize);
    const codePoints = Array.from(item.name);
    const labelText = codePoints.length <= maxCharacters ? item.name : "";
    item.labelSlotStartX = item.startX + padding;
    item.labelSlotEndX = Math.max(item.labelSlotStartX, labelEndX - padding);
    item.labelSlotWidth = labelSlotWidth;
    item.labelText = labelText;
    item.labelWidth = labelText.length * fontSize;
    // 文字中心必须落在自己的时间格内，避免字形左伸到起始竖线之前，
    // 或右伸进相邻年号的时间格。这里使用估算文字宽度夹紧中心点；
    // 文字本身已经按同一格宽度截断，因此不会改变真实年份坐标。
    const labelCenterX = item.startX + Math.max(0, labelEndX - item.startX) / 2;
    const labelMinX = item.startX + item.labelWidth / 2;
    const labelMaxX = labelEndX - item.labelWidth / 2;
    item.labelX = labelMaxX >= labelMinX
      ? Math.max(labelMinX, Math.min(labelMaxX, labelCenterX))
      : labelCenterX;
    if (item.labelVisible && !labelText) {
      item.labelVisible = false;
      item.labelHiddenReason = "no-room";
    }
  }
  return laidOut;
}

/**
 * 在位区间的分隔线始终使用真实即位年份；名称只在自己的区间内显示。
 * 短区间使用省略号或留空，避免把名称推入相邻君主的区间。
 */
export function layoutTimelineEmperorLabels(reigns, xOf, options = {}) {
  const fontSize = Number(options.fontSize) > 0 ? Number(options.fontSize) : 14.26;
  const padding = Number.isFinite(Number(options.padding))
    ? Math.max(0, Number(options.padding))
    : 0;
  const records = normalizeTimelineEmperorReigns(reigns);

  return records.map((reign, index) => {
    const nextStart = records[index + 1]?.start;
    const boundaryYear = Number.isFinite(nextStart) && nextStart > reign.start
      ? nextStart
      : reign.end + 1;
    const startX = Number(xOf(reign.start));
    const endX = Number(xOf(boundaryYear));
    const validGeometry = Number.isFinite(startX) && Number.isFinite(endX) && endX >= startX;
    const safeStartX = validGeometry ? startX : 0;
    const safeEndX = validGeometry ? endX : 0;
    const labelSlotWidth = Math.max(0, safeEndX - safeStartX - padding * 2);
    const maxCharacters = Math.floor(labelSlotWidth / fontSize);
    const codePoints = Array.from(reign.name);
    let labelText = reign.name;
    if (maxCharacters <= 0) {
      labelText = "";
    } else if (codePoints.length > maxCharacters) {
      labelText = maxCharacters === 1
        ? "…"
        : `${codePoints.slice(0, maxCharacters - 1).join("")}…`;
    }
    return {
      ...reign,
      boundaryYear,
      startX: safeStartX,
      endX: safeEndX,
      slotWidth: Math.max(0, safeEndX - safeStartX),
      labelSlotWidth,
      labelText,
      labelVisible: validGeometry && Boolean(labelText),
      labelX: safeStartX + Math.max(0, safeEndX - safeStartX) / 2,
    };
  });
}

/** Canonical events drive all four lanes. No source-text or lifecycle guessing. */
export const CONTRACT_EVENT_LABELS = {establish:'设置',restore:'复置',abolish:'结束',rename:'改名',reorganize:'改制',merge:'合入',incorporate:'并入',split:'分出',affiliation_start:'隶属开始',affiliation_end:'隶属结束',affiliation_change:'隶属变化',staffing_change:'员额变化',duty_change:'职责变化',duty_shared:'共同掌管',grade_change:'品级变化',nature_change:'性质变化',attribute_change:'属性变化',duty_transfer:'职责转移',observed:'见存',unclassified:'待归类'};
export const CONTRACT_LANES = [{id:'evolution',title:'机构演变'},{id:'affiliation',title:'隶属关系'},{id:'staff',title:'官吏编制'},{id:'duty',title:'职责变化'}];
/**
 * 将可能为 JSON 字符串或数组的字段安全解析为数组。
 * @param {string|Array|null|undefined} v 原始字段值
 * @returns {Array} 解析后的数组
 */
const array = v => typeof v === 'string' ? JSON.parse(v) : v || [];
/**
 * 解析 `TimelineEvents` 事件记录的时间类型、起止公元年份与依据说明。
 * @param {object} event 事件表记录
 * @returns {object} 标准化事件日期描述
 */
export function eventDate(event) {
  const value=String(event.event_time ?? '');
  if(event.time_type==='exact' && /^-?\d{1,4}$/.test(value))return {start:Number(value),end:Number(value),raw:event.raw_time || value,timeType:'exact',basis:'事件时间字段'};
  const match=value.match(/^(-?\d{1,4})—(-?\d{1,4})$/);
  if(event.time_type==='range' && match && Number(match[1])<Number(match[2]))return {start:Number(match[1]),end:Number(match[2]),raw:event.raw_time || value,timeType:'range',basis:'事件发生时间范围'};
  return {start:null,end:null,raw:event.raw_time || '时间未定',timeType:'unknown',basis:'事件时间未定或字段不匹配'};
}
/** 人工修订（草稿）覆盖过的字段名；没有修订时返回空数组。 */
export function timelineEditedFields(event) {
  let overrides = event?.field_overrides;
  if (typeof overrides === "string") {
    try { overrides = JSON.parse(overrides); } catch { overrides = {}; }
  }
  return overrides && typeof overrides === "object" && !Array.isArray(overrides) ? Object.keys(overrides) : [];
}

/** 事件背后的来源时间点：只有一个时可以直接把机构状态写回它。 */
export function backingTimepointId(sourceRecordIds) {
  const ids = (sourceRecordIds || [])
    .filter((item) => item?.table === "Timepoints" && item.id != null)
    .map((item) => item.id);
  return { id: ids.length === 1 ? ids[0] : null, count: ids.length };
}

/**
 * 存续起止只由机构状态字段决定，事件类型只说明发生了什么：
 * activate（启用）= 开始，deactivate（罢废）= 结束，preserve/ignore 不产生边界。
 * 因此「始置但机构状态=普通记载」不再是开始，「一般记载但机构状态=罢废」也是结束。
 */
export function statusRole(effect) {
  return effect==='activate'?'start':effect==='deactivate'?'end':null;
}
/** 关系事件自身的起止属于关系语义（隶属开始/结束），不写成机构状态。 */
export function relationBoundaryRole(event) {
  if(!event?.relation_type)return null;
  return event.event_type==='affiliation_start'?'start':event.event_type==='affiliation_end'?'end':null;
}
/**
 * 判定事件在存续区间配对中充当起点（`start`）、终点（`end`）还是普通观察记录。
 * @param {object} event 事件记录
 * @returns {string|null} 区间边界角色标识
 */
export function boundaryRole(event) {
  if(event?.relation_type)return relationBoundaryRole(event);
  return statusRole(event?.lifecycle_effect);
}
/** 记录级存续角色：记录携带的机构状态优先，关系记录退回关系自身的起止语义。 */
export function recordBoundaryRole(record) {
  if(!record)return null;
  const status=record.raw?.lifecycle_effect;
  if(status!=null)return statusRole(status) ?? relationBoundaryRole(record.contract);
  return boundaryRole(record.contract);
}
/**
 * 生成用于配对同一关系线或同一实体生命周期起止事件的归属作用域键。
 * @param {object|null} event 事件记录
 * @returns {string} 作用域唯一键
 */
export function eventScope(event) {
  // 由机构状态字段直接生成的标记没有合同事件，scope 取它所属的实体线。
  if(!event) return 'unknown';
  return event.relation_type ? `${event.lane}:${event.relation_type}:${event.source_entity_id}:${event.target_entity_id}` : `${event.lane}:entity:${event.entity_id}`;
}
/**
 * 按作用域扫描有序事件记录并将起止边界配对为可视化存续区间段。
 * @param {Array<object>} records 有序时间线记录列表
 * @returns {Array<object>} 配对生成的存续区间数组
 */
export function pairEventIntervals(records) {
  const scopes=new Map(), intervals=[];
  for(const r of records) {
    if(!recordBoundaryRole(r))continue;
    // 改名继承来的记录算在当前对象的这条线上，起止才对得起来（scopeKey 由模型给出）。
    const key=r.scopeKey || eventScope(r.contract);
    if(!scopes.has(key))scopes.set(key,[]);
    scopes.get(key).push(r);
  }
  for(const rows of scopes.values()) {
    // 未定位的起止不参与配对，不能因此删除同一对象其他明确的存续段。
    const uncertain=rows.filter(r=>(r.contract?.time_type ?? r.date.timeType)!=='exact'||r.date.start==null);
    for(const r of uncertain)r.intervalReason='起止时间未明确，本条暂不参与存续配对';
    const unique=[];
    for(const r of rows.filter(r=>!uncertain.includes(r))){
      // 同一来源时间点的「事件」与「机构状态」记录是同一个起止，合并成一条。
      const same=unique.find(other=>other.date.start===r.date.start && recordBoundaryRole(other)===recordBoundaryRole(r) && other.evidenceKeys.some(key=>key.startsWith('T') && r.evidenceKeys.includes(key)));
      if(same){same.evidenceKeys=[...new Set([...same.evidenceKeys,...r.evidenceKeys])];continue;}
      unique.push({...r,evidenceKeys:[...r.evidenceKeys]});
    }
    const ordered=[...unique].sort((a,b)=>a.date.start-b.date.start
      // 同日一结束一开始（改名交接、复置）按先结束后开始处理，段与段首尾相接。
      || (recordBoundaryRole(a)==='end'?0:1)-(recordBoundaryRole(b)==='end'?0:1)
      || a.id-b.id);
    let opening=null;
    for(let i=0;i<ordered.length;i++) {
      const r=ordered[i], role=recordBoundaryRole(r);
      // 同日同类边界（重复记载、多条子司事件）取最后一条为准；同日「结束→开始」
      // 由排序保证先结束后开始，等于交接点，两段首尾相接。
      if(role==='start') {
        if(opening) opening.intervalReason='后续再次开始，先前存续终点不足；不跨越该边界';
        opening=r;
      } else {
        if(opening && r.date.start>opening.date.start && !uncertain.some(boundary=>boundary.date.start!=null && boundary.date.start<=r.date.start && (boundary.date.end??boundary.date.start)>=opening.date.start))intervals.push({key:`${opening.key}:${r.key}`,start:opening.date.start,end:r.date.start,recordKey:opening.key,endRecordKey:r.key,start_event_id:opening.id,end_event_id:r.id,startKind:'start',endKind:'end',evidenceKeys:[...new Set([...opening.evidenceKeys,...r.evidenceKeys])],basis:'同一对象或关系的独立开始、结束事件配对',review:opening.review==='confirmed'&&r.review==='confirmed'?'confirmed':'pending'});
        opening=null;
      }
    }
  }
  return intervals;
}
/** 待归类清单按时间从小到大排列；年代未定的记录排在最后，同年再按键稳定排序。 */
export function sortRecordsByTime(records) {
  const start=row=>row?.date?.start,end=row=>row?.date?.end;
  return [...(records || [])].sort((a,b)=>{
    const aStart=start(a),bStart=start(b);
    if(aStart==null||bStart==null){ if(aStart==null&&bStart!=null)return 1; if(bStart==null&&aStart!=null)return -1; }
    else if(aStart!==bStart)return aStart-bStart;
    const aEnd=end(a),bEnd=end(b);
    if(aEnd==null||bEnd==null){ if(aEnd==null&&bEnd!=null)return 1; if(bEnd==null&&aEnd!=null)return -1; }
    else if(aEnd!==bEnd)return aEnd-bEnd;
    return String(a?.key ?? '').localeCompare(String(b?.key ?? ''),'zh-CN',{numeric:true});
  });
}
/** 时间点自身的机构状态 → 存续起止标记（不依赖合同是否派生出 E: 状态记录）。 */
function statusMarkerRecord(point, focus, inherited) {
  const start=point.year_start??point.year_end??null;
  const end=point.year_end??start;
  return {
    key:`T${point.id}`, id:point.id, kind:'timepoint', contract:null, statusRecord:true, entityId:focus.id,
    sourceId:point.id, evidenceKeys:[`T${point.id}`],
    raw:{...point,relation_type:null}, lane:'evolution', auxiliary:false, editedFields:[], edited:false,
    scopeKey:`evolution:entity:${focus.id}`,
    reason:'机构状态字段直接生成的存续起止标记（不依赖合同派生记录），点击可校订该时间点',
    date:{start,end,raw:point.time||'',timeType:point.time_type||'unknown',basis:`机构状态字段（时间点 T${point.id}）`},
    review:'pending', rowKey:`entity:${point.entity_id}`, rowLabel:focus.title, hideLabel:true,
    label:EVENT_TYPE_LABELS[point.event_type]||'状态', description:point.event||'',
    quota:null, quotaText:'员额未载', personnel:null, personnelText:'', disputed:false,
    ...(inherited?{inheritedFrom:inherited,ownerEntityId:inherited.id}:{}),
  };
}

/**
 * 改名型「前后演变」是同一条制度线的换名（如三司→总计司），后继实体继承前驱的记录。
 * 只沿改名边前进：分拆、合并型的演变是一个对象变成多个，不算延续，交给关系视图和跳转。
 * 改名可以先后多条（A→B→C），也可能绕回复归（A→B→A），按年代顺序走并防环。
 */
export function renameSuccessionChain(events, focusId) {
  const edges=new Map();
  for(const event of events || []) {
    if(event?.active===0 || event?.relation_type!=='前后演变' || event.event_type!=='rename')continue;
    if(event.source_entity_id==null || event.target_entity_id==null)continue;
    const from=String(event.source_entity_id);
    if(!edges.has(from))edges.set(from,[]);
    edges.get(from).push({id:Number(event.target_entity_id),key:`V${event.id}`,year:eventDate(event).start,description:event.description||''});
  }
  const chain=[],visited=new Set([String(focusId)]);
  let current=String(focusId);
  while(true) {
    const next=(edges.get(current)||[])
      .filter(step=>!visited.has(String(step.id)))
      .sort((a,b)=>(a.year??Number.POSITIVE_INFINITY)-(b.year??Number.POSITIVE_INFINITY)||a.key.localeCompare(b.key))[0];
    if(!next)break;
    visited.add(String(next.id));
    chain.push(next);
    current=String(next.id);
  }
  return chain;
}

/**
 * 构建实体、有效时间点与事件关系的快速查找索引。
 * @param {object} data 核心数据集
 * @returns {object} 时间线基础索引
 */
export function timelineIndex(data) {
  const entities = new Map((data.entities || []).map((e) => [String(e.id), e]));
  const points = new Map();
  for (const bucket of [data.preSongTimepoints, data.timepoints]) {
    for (const [entityId, rows] of Object.entries(bucket || {})) {
      for (const p of rows.filter((row) => !['before', 'deleted'].includes(row?._revision_status))) {
        points.set(String(p.id), { ...p, entity_id: Number(entityId) });
      }
    }
  }
  const eventsByEntity = new Map();
  for (const event of data.timelineEvents || []) {
    for (const id of new Set([event.entity_id, event.source_entity_id, event.target_entity_id].filter((v) => v != null))) {
      if (!eventsByEntity.has(String(id))) eventsByEntity.set(String(id), []);
      eventsByEntity.get(String(id)).push(event);
    }
  }
  const relations = data.timelineRelations || [];
  return { entities, points, relations, relationsById: new Map(relations.map((r) => [String(r.id), r])), eventsByEntity };
}

/**
 * 基于 `TimelineEvents` 表为目标实体构建多轨道事件与关系区间时间线模型。
 * @param {object} data 核心数据集
 * @param {number|string} focusId 焦点实体 ID
 * @param {object} [index] 时间线实体与关系索引
 * @returns {object} 结构化事件时间线模型
 */
export function buildEventTimeline(data, focusId, index = timelineIndex(data)) {
  const focus=index.entities.get(String(focusId));
  if(!focus)return {focus:null,records:[],pending:[],auxiliary:[],lanes:CONTRACT_LANES.map(l=>({...l,rows:[],records:[]})),totals:{source:0,mapped:0,pending:0,auxiliary:0,inherited:0}};
  const records=[],seen=new Set();
  const allEvents=data.timelineEvents || [];
  const relations=index.relationsById || new Map(index.relations.map(r=>[String(r.id),r]));
  const collect=(event,memberId,inherited)=>{
    if(!event || event.active===0)return;
    if(![event.entity_id,event.source_entity_id,event.target_entity_id].includes(memberId))return;
    const key=`V${event.id}`;
    if(seen.has(key))return;
    seen.add(key);
    const sources=array(event.source_record_ids), relationRef=sources.find(s=>s.table==='Relationships'),pointRef=sources.find(s=>s.table==='Timepoints');
    const editedFields=timelineEditedFields(event);
    const isRelation=!!event.relation_type;
    const source=index.entities.get(String(event.source_entity_id)),target=index.entities.get(String(event.target_entity_id));
    const counterpart=isRelation?(source?.id===memberId?target:source):index.entities.get(String(event.entity_id));
    const sourceRaw=relationRef?relations.get(String(relationRef.id)):index.points.get(String(pointRef?.id));
    const date=eventDate(event), evidenceKeys=sources.map(s=>`${s.table==='Timepoints'?'T':'R'}${s.id}`);
    const auxiliary=event.relation_type==='统称与实例'||(date.end!=null&&date.end<960);
    const entity=index.entities.get(String(event.entity_id));
    const rowKey=isRelation?`relation:${event.relation_type}:${event.source_entity_id}:${event.target_entity_id}`:`entity:${event.entity_id}`;
    // 机构状态独立于事件类型：优先取状态派生记录本身，其次取来源时间点的 lifecycle_effect。
    const statusEvent=/^E:T\d+:(activate|deactivate)$/.test(String(event.source_key||''));
    const pointStatus=['activate','preserve','deactivate','ignore','attest'].includes(sourceRaw?.lifecycle_effect)?sourceRaw.lifecycle_effect:null;
    // 机构状态以来源时间点的当前值为准：草稿里改了状态时，早先派生的状态记录
    //（event_type=abolish/establish）不能再用旧值把端点压回去。
    const status=isRelation
      ? (relationBoundaryRole(event)==='start'?'activate':relationBoundaryRole(event)==='end'?'deactivate':'preserve')
      : pointStatus ?? (statusEvent
        ? (event.event_type==='abolish'?'deactivate':'activate')
        : 'preserve');
    records.push({key:`V${event.id}`,id:event.id,kind:isRelation?'relation':'timepoint',contract:event,statusRecord:statusEvent,entityId:focus.id,
      counterpartId:counterpart?.id,source,target,sourcePoint:index.points.get(String(sourceRaw?.subject_id)),targetPoint:index.points.get(String(sourceRaw?.object_id)),
      sourceId:relationRef?.id || pointRef?.id,evidenceKeys,raw:{...sourceRaw,event_type:event.event_type,lifecycle_effect:status,relation_type:event.relation_type},
      lane:auxiliary?null:event.lane,auxiliary,editedFields,edited:editedFields.length>0,reason:Object.keys(typeof event.field_overrides==='string'?JSON.parse(event.field_overrides || '{}'):event.field_overrides || {}).length ? `使用人工修订后的事件字段；当前类型：${CONTRACT_EVENT_LABELS[event.event_type] || '待归类'}` : event.mapping_reason || '使用已保存事件字段',date,review:event.review_status,rowKey,rowLabel:counterpart?.title || entity?.title || '对象未载',
      label:CONTRACT_EVENT_LABELS[event.event_type] || '待归类',description:event.description || '',
      quota:event.staff_quota,quotaText:event.staff_quota==null?'员额未载':`${event.staff_quota}人`,
      personnel:event.staff_type==='unknown'?null:event.staff_type,personnelText:{assignment:'差遣官',functional:'职事官',rank:'阶官',clerk:'吏',unknown:'性质未明'}[event.staff_type] || '',
      disputed:evidenceKeys.some(key=>(data.citations?.[key]||[]).some(c=>!!c.conflict_flag)),
      // 继承来的演变记录属于当前对象这条线，起止要跨改名点配对；其余泳道仍按真实对象归属。
      ...(inherited&&!isRelation&&event.lane==='evolution'?{scopeKey:`evolution:entity:${focus.id}`}:{}),
      ...(inherited?{inheritedFrom:inherited,ownerEntityId:inherited.id}:{}),
    });
  };
  for(const event of index.eventsByEntity?.get(String(focusId)) || allEvents)collect(event,focus.id,null);
  const chain=renameSuccessionChain(allEvents,focusId);
  for(const step of chain) {
    const owner=index.entities.get(String(step.id));
    if(!owner)continue;
    for(const event of index.eventsByEntity?.get(String(step.id)) || allEvents) {
      // 换名本身那几条记录不重复继承：它就是把这条件线接过来的那一步，前驱线上已由演变关系事件显示。
      if(event.event_type==='rename' && (step.year==null || eventDate(event).start==null || eventDate(event).start<=step.year))continue;
      collect(event,owner.id,{id:owner.id,title:owner.title,key:step.key,year:step.year,description:step.description});
    }
  }
  // 机构状态=启用/罢废的时间点必须在演变主线上有端点（实心圆点/实心竖线）。
  // 合同已派生状态记录的跳过；其余用时间点自身的状态补标记，改完状态立刻能看到。
  const statusOwners=[{id:focus.id,inherited:null},...chain.map(step=>({id:step.id,inherited:{
    id:step.id,title:index.entities.get(String(step.id))?.title||`#${step.id}`,key:step.key,year:step.year,description:step.description}}))];
  for(const owner of statusOwners){
    for(const point of index.points.values()){
      if(Number(point.entity_id)!==Number(owner.id))continue;
      if(point.lifecycle_effect!=='activate'&&point.lifecycle_effect!=='deactivate')continue;
      const key=`T${point.id}`;
      if(records.some(row=>row.evidenceKeys.includes(key)&&(row.statusRecord||/^E:T\d+:/.test(String(row.contract?.source_key||'')))))continue;
      if(records.some(row=>row.key===key))continue;
      // 状态标记负责绘图，编辑仍进入该时间点对应的新版事件表单。
      const editContract=allEvents.find(event=>event.active!==0&&event.source_key===key&&!event.relation_type);
      const marker=statusMarkerRecord(point,focus,owner.inherited);
      // 状态与事件分开编码，但必须使用同一份当前事件时间（包含人工修订）。
      // 不能用旧原文解析值覆盖新版 exact/range/unknown 判断。
      const date=editContract?eventDate(editContract):marker.date;
      records.push({...marker,date,editContract:editContract||null});
    }
  }
  const pending=sortRecordsByTime(records.filter(r=>!r.lane&&!r.auxiliary)),auxiliary=records.filter(r=>r.auxiliary);
  const lanes=CONTRACT_LANES.map(l=>{
    const assigned=records.filter(r=>r.lane===l.id),rows=new Map();
    for(const r of assigned){const key=l.id==='evolution'?`entity:${focus.id}`:r.rowKey;if(!rows.has(key))rows.set(key,{key,label:l.id==='evolution'?focus.title:r.rowLabel,entityId:r.counterpartId||focus.id,records:[]});rows.get(key).records.push(r);}
    return {...l,records:assigned,rows:[...rows.values()].map(row=>({...row,intervals:pairEventIntervals(row.records)}))};
  });
  return {focus,records,pending,auxiliary,lanes,totals:{source:records.length,mapped:records.filter(r=>r.lane).length,pending:pending.length,auxiliary:auxiliary.length,inherited:records.filter(r=>r.inheritedFrom).length}};
}

export const CONTRACT_VALUE_LABELS={
 event_type:CONTRACT_EVENT_LABELS,
 lane:Object.fromEntries(CONTRACT_LANES.map(l=>[l.id,l.title])),
 time_type:{exact:'明确年份',range:'时间段',unknown:'未定'},
 staff_type:{assignment:'差遣官',functional:'职事官',rank:'阶官',clerk:'吏',unknown:'性质未明'},
 review_status:{pending:'待核',confirmed:'已核'},
};
/**
 * 将事件契约字段的内部枚举值格式化为中文界面标签。
 * @param {string} field 字段名
 * @param {any} value 原始字段值
 * @returns {string} 可读中文值
 */
export function timelineFieldValue(field,value){
 if(value==null||value==='')return '未载';
 if(typeof value==='object')return value.title ? `${value.title}（${value.id}）`:JSON.stringify(value);
 return CONTRACT_VALUE_LABELS[field]?.[value] || String(value);
}
/**
 * 将核验说明文本中的英文契约枚举词替换为中文官制术语。
 * @param {string} text 原始核验文本
 * @returns {string} 本地化后的中文说明
 */
export function timelineReviewText(text){
 return String(text||'').replace(/\b(assignment|functional|rank|clerk|unknown|observed|affiliation_start|affiliation_end)\b/g,word=>({unknown:'未知',...CONTRACT_EVENT_LABELS,...CONTRACT_VALUE_LABELS.staff_type})[word]||word);
}

// Normalize common keyboard separators at the form boundary; storage uses one canonical form.
/**
 * 规范化用户输入的事件纪年字符串（兼容宋前负数年与多种连字符范围写法）。
 * @param {string|number|null} value 用户输入的年份文本
 * @param {string} type 时间类型（`exact` / `range` / `unknown` 等）
 * @returns {string|null} 规范化后的事件时间字符串
 */
export function normalizeEventTimeInput(value,type){
 if(type==='unknown')return null;
 const text=String(value??'').trim();
 if(type!=='range')return text;
 // 宋前年份可为负数（库内 time_type='range' 允许 -?\d{1,4}），起止两端都要接受前导负号，
 // 否则用普通连字符输入的宋前时间段会被后端以“时间段须为起年—止年”拒绝。
 const match=text.match(/^(-?\d{1,4})\s*(?:[-—–~～至到])\s*(-?\d{1,4})$/);
 return match?`${match[1]}—${match[2]}`:text;
}

/**
 * 底部时间轴宋代重大政治与官制改革事件规范化、多行防碰撞标签排布与悬停依据提示工具。
 */
export const STATIC_MAJOR_EVENT_TITLES = Object.freeze([
  "陈桥兵变",
  "雍熙北伐",
  "渲渊之盟",
  "澶渊之盟",
  "庆历新政",
  "熙宁变法",
  "平夏城之战",
  "横山之战",
  "靖康之难",
  "绍兴和议",
  "隆兴和议",
  "绍熙内禅",
  "开禧北伐",
  "端平更化",
  "压山海战",
  "崖山海战",
]);

export const MAJOR_EVENTS = Object.freeze([
  {
    id: "chenqiao-mutiny",
    title: "陈桥兵变",
    kind: "point",
    year: 960,
    originalTime: "后周显德七年（宋建隆元年）",
    certainty: "exact",
    source: {
      title: "《宋史》卷一《太祖本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷001",
    },
  },
  {
    id: "yongxi-northern-expedition",
    title: "雍熙北伐",
    kind: "point",
    year: 986,
    originalTime: "雍熙三年",
    certainty: "exact",
    source: {
      title: "《宋史》卷五《太宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷005",
    },
  },
  {
    id: "chanyuan-treaty",
    title: "澶渊之盟",
    kind: "point",
    year: 1004,
    originalTime: "景德元年十二月",
    certainty: "exact",
    source: {
      title: "《宋史》卷七《真宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷007",
    },
  },
  {
    id: "qingli-reforms",
    title: "庆历新政",
    kind: "range",
    startYear: 1043,
    endYear: 1045,
    originalTime: "庆历三年至庆历五年",
    certainty: "bounded",
    source: {
      title: "《宋史》卷三百一十四《范仲淹传》",
      url: "https://zh.wikisource.org/wiki/宋史/卷314",
    },
  },
  {
    id: "xining-reforms",
    title: "熙宁变法",
    kind: "range",
    startYear: 1069,
    endYear: 1085,
    originalTime: "熙宁二年至元丰八年",
    certainty: "bounded",
    source: {
      title: "《宋史》卷三百二十七《王安石传》",
      url: "https://zh.wikisource.org/wiki/宋史/卷327",
    },
  },
  {
    id: "yuanfeng-bureaucratic-reform",
    title: "元丰改制",
    kind: "point",
    year: 1082,
    originalTime: "元丰五年",
    certainty: "exact",
    note: "标示新官制正式施行的年份；元丰三年开始详定，不另画与熙宁变法重叠的区间。",
    source: {
      title: "《宋史》卷十六《神宗本纪》及《职官志》",
      url: "https://zh.wikisource.org/wiki/宋史/卷016",
    },
  },
  {
    id: "pingxia-battle",
    title: "平夏城之战",
    kind: "point",
    year: 1096,
    originalTime: "绍圣三年",
    certainty: "exact",
    source: {
      title: "《宋史》卷三百四十九《姚雄传》",
      url: "https://zh.wikisource.org/wiki/宋史/卷349",
    },
  },
  {
    id: "jingkang-crisis",
    title: "靖康之难",
    kind: "range",
    startYear: 1125,
    endYear: 1127,
    originalTime: "宣和七年至靖康二年",
    certainty: "bounded",
    source: {
      title: "《宋史》卷二十三至卷二十四《钦宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷024",
    },
  },
  {
    id: "shaoxing-treaty",
    title: "绍兴和议",
    kind: "point",
    year: 1141,
    originalTime: "绍兴十一年",
    certainty: "exact",
    note: "和议于绍兴十一年议定；次年完成后续正式程序。",
    source: {
      title: "《宋史》卷二十九《高宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷029",
    },
  },
  {
    id: "longxing-treaty",
    title: "隆兴和议",
    kind: "point",
    year: 1164,
    originalTime: "隆兴二年十二月",
    certainty: "exact",
    source: {
      title: "《宋史》卷三十三《孝宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷033",
    },
  },
  {
    id: "shaoxi-abdication",
    title: "绍熙内禅",
    kind: "point",
    year: 1194,
    originalTime: "绍熙五年",
    certainty: "exact",
    source: {
      title: "《宋史》卷三十六《光宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷036",
    },
  },
  {
    id: "kaixi-northern-expedition",
    title: "开禧北伐",
    kind: "range",
    startYear: 1206,
    endYear: 1208,
    originalTime: "开禧二年至嘉定元年",
    certainty: "bounded",
    source: {
      title: "《宋史》卷三十八《宁宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷038",
    },
  },
  {
    id: "duanping-reforms",
    title: "端平更化",
    kind: "point",
    year: 1234,
    originalTime: "端平元年",
    certainty: "start-only",
    note: "只标示端平改元后的更化起点，不把尚未核定的结束年份画成区间。",
    source: {
      title: "《宋史》卷四十一《理宗本纪》",
      url: "https://zh.wikisource.org/wiki/宋史/卷041",
    },
  },
  {
    id: "yamen-battle",
    title: "崖山海战",
    kind: "point",
    year: 1279,
    originalTime: "祥兴二年二月",
    certainty: "exact",
    source: {
      title: "《宋史》卷四十七《二王附》",
      url: "https://zh.wikisource.org/wiki/宋史/卷047",
    },
  },
]);

/**
 * 将输入值校验转换为整数年份，非整数返回 `null`。
 * @param {any} value 原始值
 * @returns {number|null} 整数年份或 `null`
 */
function integerYear(value) {
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : null;
}

/**
 * 过滤并规范化落在当前时间轴年份范围内的点事件与区间事件列表。
 * @param {Array<object>} events 原始重大事件配置数组
 * @param {{ yearMin?: number, yearMax?: number }} [bounds={}] 年份裁剪范围
 * @returns {Array<object>} 规范化后的重大事件数组
 */
export function normalizeMajorEvents(events, { yearMin = -Infinity, yearMax = Infinity } = {}) {
  if (!Array.isArray(events)) return [];
  const min = Number(yearMin);
  const max = Number(yearMax);
  return events
    .map((event) => {
      const kind = event?.kind === "range" ? "range" : "point";
      const startYear = integerYear(kind === "range" ? event?.startYear : event?.year);
      const endYear = integerYear(kind === "range" ? event?.endYear : event?.year);
      if (!event?.id || !event?.title || startYear == null || endYear == null || startYear > endYear) {
        return null;
      }
      return {
        ...event,
        kind,
        startYear,
        endYear,
        anchorYear: kind === "range" ? (startYear + endYear + 1) / 2 : startYear,
      };
    })
    .filter((event) => event && event.endYear >= min && event.startYear <= max)
    .sort((left, right) => left.startYear - right.startYear || left.endYear - right.endYear);
}

// 事件名居中写在年份处；靠近时间轴两端的整体内移，不越出轴两端（overhang 为允许探出端点的宽度）
/**
 * 按贪心泳道分配为时间轴重大事件文本标签分配无重叠行号与安全水平锚点。
 * @param {Array<object>} events 规范化后的重大事件数组
 * @param {(year: number) => number} yearToX 年份到 X 坐标比例尺
 * @param {{ fontSize?: number, collisionGap?: number, overhang?: number }} [options={}] 字号与防碰间隙参数
 * @returns {Array<object>} 含 `x`、`width` 与 `row` 的事件标签布局数组
 */
export function layoutMajorEventLabels(events, yearToX, {
  fontSize = 10.86,
  collisionGap = 4,
  overhang = 4,
} = {}) {
  if (!Array.isArray(events) || typeof yearToX !== "function") return [];
  const ends = typeof yearToX.range === "function" ? yearToX.range().map(Number).filter(Number.isFinite) : [];
  const minX = ends.length ? Math.min(...ends) - overhang : -Infinity;
  const maxX = ends.length ? Math.max(...ends) + overhang : Infinity;
  const layouts = events.map((event, index) => {
    const width = Math.max(fontSize, Array.from(event.title || "").length * fontSize);
    const at = Number(yearToX(event.anchorYear));
    const x = Math.min(Math.max(at, minX + width / 2), Math.max(minX + width / 2, maxX - width / 2));
    return {
      event,
      index,
      x,
      width,
      left: x - width / 2,
      right: x + width / 2,
      row: 0,
    };
  });
  const rowRightEdges = [];
  for (const layout of [...layouts].sort((left, right) => left.x - right.x)) {
    let row = rowRightEdges.findIndex(
      (rightEdge) => layout.left >= rightEdge + collisionGap,
    );
    if (row < 0) row = rowRightEdges.length;
    layout.row = row;
    rowRightEdges[row] = layout.right;
  }
  return layouts.sort((left, right) => left.index - right.index);
}

/**
 * 拼装重大历史事件的原始纪年、史实简注与文献出处悬停提示文本。
 * @param {object|null} event 重大事件对象
 * @returns {string} 多行提示文本
 */
export function majorEventTooltip(event) {
  if (!event) return "";
  const lines = [
    `${event.title}：${event.originalTime || `${event.startYear}年`}`,
    event.note,
    event.source?.title ? `依据：${event.source.title}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}
