/**
 * 跨时间点截面对比工具：格式化含年内分月阶段的时间刻点描述与对比状态。
 */
// 任意两截面比较：输入年份后只列出该年真实存在的截面。
// 观察机构该年有年内分段时，按分段列出（年初与各次变化的原文日期），
// 最后一段即年末；没有分段时该年只有一个截面（年初即年末），记为“全年”。

import { YEAR_END_FRACTION } from "./snapshot.js";

/**
 * @param stages 观察机构该年的年内分段（intraYearStages 的结果，可为空）
 * @returns {Array<{key, label, moment:number|null}>} moment 为 null 表示年末。
 */
export function compareStageOptions(year, stages = []) {
  // 无年内变化：只记年份的事件都在年初生效，年初与年末是同一截面。
  if (!stages.length) return [{ key: "year", label: "全年", title: "该年观察机构无年内变化，年初至年末相同", moment: null }];
  return stages.map((stage, index) => {
    const isLast = index === stages.length - 1;
    return {
      key: `s${index}`,
      label: isLast && !stage.isYearStart ? `${stage.label}（至年末）` : stage.label,
      // 最后一段与年末截面相同，统一记为年末，与年内分段按钮一致。
      moment: isLast ? null : stage.moment,
    };
  });
}

// 画面上当前时刻的文字：年末 / 年初 / 分段原文。
/**
 * 将年份与浮点时刻格式化为“某年年初 / 年内阶段 / 年末”可读文本。
 * @param {number} year 公元年份
 * @param {number|null} moment 浮点时刻值
 * @param {string} [stageLabel=''] 年内阶段标签
 * @returns {string} 格式化后的时刻文本
 */
export function momentText(year, moment, stageLabel = "") {
  if (moment == null || moment - year >= YEAR_END_FRACTION) return `${year}年年末`;
  if (moment === year) return `${year}年年初`;
  return `${year}年${stageLabel || "年内"}`;
}
