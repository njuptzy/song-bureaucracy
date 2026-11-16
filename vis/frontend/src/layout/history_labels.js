/**
 * 底部历史时间轴年份数字刻度、选中年避让与帝号/年号槽位宽度适配纯函数工具。
 */
import {buildTimelineYearTicks} from '../domain/timeline_data.js';

// Choose readable labels independently of the underlying year tick coordinates.
/**
 * 根据时间跨度与像素宽度自适应选择步长生成不拥挤的整数年份标签序列。
 * @param {[number, number]} range 起止年份二元组
 * @param {number} width 时间轴像素宽度
 * @param {number} [fontSize=10.03] 标签字号
 * @param {number} [gap=8] 标签间最小像素间隙
 * @returns {number[]} 选出的刻度年份数组
 */
export function historyYearLabels(range, width, fontSize=10.03, gap=8) {
  const [start,end]=range;
  if(!(end>start) || !(width>0))return [];
  const textWidth=y=>(String(y).length*.65+1)*fontSize;
  const minStep=(Math.max(textWidth(start),textWidth(end))+gap)*(end-start)/width;
  const step=[1,2,5,10,20,25,50,100,200,500].find(s=>s>=minStep) || 500;
  const x=y=>(y-start)/(end-start)*width;
  const endLeft=width-textWidth(end);
  const result=[start];
  let right=textWidth(start);
  for(const year of buildTimelineYearTicks(start,end,step)) {
    if(year===start || year===end)continue;
    const half=textWidth(year)/2;
    if(x(year)-half>=right+gap && x(year)+half+gap<=endLeft){
      result.push(year);right=x(year)+half;
    }
  }
  if(endLeft>=right+gap)result.push(end);
  return result;
}

// Selected label has priority; only labels move/hide, never their date ticks.
/**
 * 排布时间轴刻度年份文本位置并自动隐藏与当前选中年份手柄发生碰撞的常规刻度。
 * @param {object} options 候选年份、坐标映射函数、测量函数与当前选中年
 * @returns {Array<object>} 消碰后的可见年份标签布局列表
 */
export function layoutAxisYearLabels({years, x, width, measure, scale=1, selectedYear=null, gap=4}) {
  const selectedWidth=selectedYear===null?0:measure(`${selectedYear}年`,10);
  const selectedLeft=selectedYear===null?null:Math.max(0,Math.min(width-selectedWidth,x(selectedYear)+5));
  const selected=selectedLeft===null?null:{left:selectedLeft,right:selectedLeft+selectedWidth};
  const visible=[];
  let previousRight=-Infinity;
  for(const year of years){
    const half=measure(`${year}年`,10.03)*scale/2;
    const left=x(year)-half,right=x(year)+half;
    if(selected&&(year===selectedYear || (left<selected.right+gap && right>selected.left-gap)))continue;
    if(left<previousRight+gap)continue;
    visible.push(year);previousRight=right;
  }
  return {visible,selectedOffset:selected===null?0:selected.left-x(selectedYear)};
}

// Both axes consume this plan, keeping the same dates at the same density.
/**
 * 同时生成时间轴主标签年份列表与细粒度刻度线计划。
 * @param {[number, number]} range 起止年份范围
 * @param {number} width 可用像素宽度
 * @returns {{ labels: number[], ticks: Array<object>, majorStep: number }} 自适应刻度方案
 */
export function adaptiveHistoryTicks(range, width) {
  const [start, end] = range, span = end - start;
  if (!Number.isFinite(span) || !Number.isFinite(width) || !(span > 0 && width > 0)) {
    return {labels: [], ticks: [], majorStep: 1};
  }
  // Four Arabic digits plus 年 at the original 10.03-unit font, with a small gap.
  // Coordinates and font sizes use the same SVG units, so viewBox scaling preserves spacing.
  const labelWidth = year => (String(year).length * .65 + 1) * 10.03;
  const minSpacing = Math.max(38, labelWidth(start) + 4, labelWidth(end) + 4);
  const majorStep = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
    .find(n => n * width / span >= minSpacing) || 1000;
  const minorStep = majorStep <= 5 ? 1 : majorStep <= 20 ? 5 : majorStep / 5;
  const candidates = buildTimelineYearTicks(start, end, majorStep);
  const labels = candidates.filter((year, index) => index === 0 || (
    (year - start) * width / span >= minSpacing
    && (year === end || (end - year) * width / span >= minSpacing)
  ));
  return {labels, ticks: buildTimelineYearTicks(start, end, minorStep), majorStep};
}

// Keep complete names within their own date interval, without ellipsis clutter.
/**
 * 判断帝号或年号文本在给定字号与内边距下能否完整放入色带槽位宽度。
 * @param {string} name 帝号或年号名称
 * @param {number} slotWidth 槽位像素宽度
 * @param {number} fontSize 字号像素值
 * @param {number} [padding=4] 左右总安全内边距
 * @returns {boolean} 是否放得下
 */
export function historyNameFits(name, slotWidth, fontSize, padding=4) {
 return Number.isFinite(slotWidth) && slotWidth >= Array.from(name || '').length*fontSize+padding;
}
