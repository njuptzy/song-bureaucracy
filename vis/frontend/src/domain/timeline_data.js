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
