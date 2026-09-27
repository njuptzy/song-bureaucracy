// 任意两截面比较：输入年份后可选的月份与对应时刻。
// 选某月表示“该月末”的状态（该月内所有有日期的记载都已生效）；
// 年初只含仅知年份的记载；十二月末即年末（与普通切换年份同一截面）。

import { YEAR_END_FRACTION, intraYearFraction } from "./snapshot.js";

export const MONTH_NAMES = ["正月", "二月", "三月", "四月", "五月", "六月",
  "七月", "八月", "九月", "十月", "十一月", "十二月"];

// 月末时刻：下月第一个时刻之前（闰月也算在本月内）。
export function monthEndMoment(year, month) {
  if (month >= 12) return year + YEAR_END_FRACTION;
  return year + intraYearFraction(month + 1) - 1e-6;
}

// 时刻所在月份，0 表示年初（仅知年份的记载）。
export function momentMonth(moment) {
  const fraction = moment - Math.floor(moment);
  if (fraction <= 0) return 0;
  return Math.min(12, Math.floor(Math.floor(fraction * 26) / 2));
}

/**
 * @param stages 观察机构该年的年内分段（intraYearStages 的结果，可为空）
 * @returns {Array<{key, label, short, moment:number|null, changeLabels:string[]}>}
 *   moment 为 null 表示年末（按普通年份截面显示）。
 */
export function compareMonthOptions(year, stages = []) {
  const changeLabels = new Map();
  for (const stage of stages) {
    const month = stage.isYearStart ? 0 : momentMonth(stage.moment);
    if (stage.isYearStart && !Object.values(stage.changes || {}).some((list) => list.length)) continue;
    if (!changeLabels.has(month)) changeLabels.set(month, []);
    changeLabels.get(month).push(stage.label);
  }
  return [
    { key: "start", label: "年初", short: "年初", moment: year, changeLabels: changeLabels.get(0) || [] },
    ...MONTH_NAMES.map((name, index) => {
      const month = index + 1;
      return {
        key: `m${month}`,
        label: month === 12 ? "年末" : name,
        short: month === 12 ? "年末" : name.replace(/月$/, ""),
        moment: month === 12 ? null : monthEndMoment(year, month),
        changeLabels: changeLabels.get(month) || [],
      };
    }),
  ];
}

// 画面上当前时刻的文字：年末 / 年初 / 某月末 / 分段原文。
export function momentText(year, moment, stageLabel = "") {
  if (moment == null || moment - year >= YEAR_END_FRACTION) return `${year}年年末`;
  if (moment === year) return `${year}年年初`;
  const month = momentMonth(moment + 1e-6);
  if (month >= 1 && month <= 11 && Math.abs(moment - monthEndMoment(year, month)) < 1e-9) {
    return `${year}年${MONTH_NAMES[month - 1]}末`;
  }
  return `${year}年${stageLabel || "年内"}`;
}
