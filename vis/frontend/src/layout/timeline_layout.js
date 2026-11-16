import { buildTimelineYearTicks } from "../domain/timeline.js";
import { scaleLinear } from "d3";
import { sourceMainRight, sourceSidebarBounds } from "./panel_layout.js";

/**
 * 设计画板底部历史时间轴基准横向起止坐标常量与线性年份投影函数。
 */
// Original hierarchy artboard coordinates; both page timelines share them.
export const HISTORY_GEOMETRY=Object.freeze({left:80.85,top:909.73,right:1586.78,bottom:1024,startX:221.63,endX:1546.36});
/**
 * 将公元年份线性映射至设计画板时间轴基准 X 坐标。
 * @param {number} year 公元年份
 * @param {number} [start=960] 时间轴起始年
 * @param {number} [end=1279] 时间轴结束年
 * @returns {number} 设计画板 X 坐标
 */
export function historyYearX(year,start=960,end=1279){
 const g=HISTORY_GEOMETRY;
 return g.startX+Math.max(0,Math.min(1,(year-start)/(end+1-start)))*(g.endX-g.startX);
}

// Original right-side breathing room after the 1279 tick; preserve it at any panel width.
export const HISTORY_DOMAIN_RIGHT_INSET=HISTORY_GEOMETRY.right-historyYearX(1279);
export const HISTORY_LEGEND_GAP=8.45;

/**
 * 底部历史时间轴年份数字刻度、选中年避让与帝号/年号槽位宽度适配纯函数工具。
 */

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

/** Shared year-to-design mapping for hierarchy and the embedded institutional timeline. */
export function createTimelineGeometry({yearMin,scaleEnd}) {
  const axisInset=24;
  const evolutionInset=10;
  const state={frameRight:1813.32,frameLeft:503.48-24,min:503.48,max:1813.32-axisInset,yearWidth:0};
  const scale=scaleLinear().domain([yearMin,scaleEnd]).range([state.min,state.max]).clamp(true);
  state.yearWidth=scale(yearMin+1)-scale(yearMin);
  function designX(x) {
    return state.min+(x-HISTORY_GEOMETRY.startX)*(state.max-state.min)/(HISTORY_GEOMETRY.endX-HISTORY_GEOMETRY.startX);
  }
  function apply({institutionEvolutionActive,sourcePanelOpen,sourcePanelWidth,mainAreaLeft,range,warp}) {
    state.frameRight=institutionEvolutionActive
      ? sourceSidebarBounds(!sourcePanelOpen,false,sourcePanelWidth).x-4
      : sourceMainRight(sourcePanelOpen,sourcePanelWidth);
    state.max=state.frameRight-(institutionEvolutionActive?evolutionInset:axisInset);
    state.frameLeft=mainAreaLeft+3.48;
    state.min=state.frameLeft+(institutionEvolutionActive?evolutionInset:axisInset);
    const activeWarp=institutionEvolutionActive?warp:null;
    scale.domain(activeWarp?activeWarp.years:institutionEvolutionActive?range:[yearMin,scaleEnd]);
    scale.range(activeWarp?activeWarp.fr.map(f=>state.min+f*(state.max-state.min)):[state.min,state.max]);
    state.yearWidth=scale(yearMin+1)-scale(yearMin);
  }
  return {state,scale,designX,apply};
}

/**
 * 宋代全时段（960–1279）时间线视窗归一化、平移、锚点缩放与记录自适应聚焦计算工具。
 */
// Shared coordinates, measured from song-project 23:2 (1920 × 1080).
export const TIMELINE_GEOMETRY = Object.freeze({
  laneLeft:80.85, laneTop:168, laneWidth:1192.7, laneHeight:727.73,
  labelWidth:140.78, plotWidth:797.279, domainWidth:744.269,
  plotLeft:221.63, dividerX:1018.909, historyTop:909.73, historyBottom:1024,
});
export const FULL_SONG = Object.freeze([960,1279]);
/**
 * 将任意输入年份区间裁剪并规整至 `[960, 1279]` 合法跨度窗口内。
 * @param {number[]} range 原始起止年份二元组
 * @returns {[number, number]} 合法起止年份窗口
 */
export function normalizeWindow(range) {
  if (!Array.isArray(range) || range.length<2 || !range.every(Number.isFinite)) return [...FULL_SONG];
  let start=Math.round(Math.min(...range)),end=Math.round(Math.max(...range));
  const span=Math.min(319,Math.max(10,end-start));
  start=Math.max(960,Math.min(1279-span,start));
  return [start,start+span];
}
/**
 * 计算指定年份在当前时间视窗像素宽度内的横向坐标。
 * @param {number} year 公元年份
 * @param {[number, number]} range 当前年份视窗
 * @param {number} [width] 轨道总像素宽度
 * @returns {number} 像素 X 坐标
 */
export function yearPosition(year,range,width=TIMELINE_GEOMETRY.domainWidth) {
  return (year-range[0])/(range[1]-range[0])*width;
}
/**
 * 按当前视窗跨度的 20% 步长向左或向右平移年份窗口。
 * @param {[number, number]} range 当前年份视窗
 * @param {number} direction 平移方向（`-1` 左移，`1` 右移）
 * @returns {[number, number]} 平移后的年份视窗
 */
export function panWindow(range,direction) {
  const step=Math.max(1,Math.round((range[1]-range[0])*.2));
  return normalizeWindow(range.map(year=>year+direction*step));
}
/**
 * 围绕指定锚点年份按比例因子缩放时间视窗跨度。
 * @param {[number, number]} range 当前年份视窗
 * @param {number} factor 跨度缩放系数（`<1` 放大，`>1` 缩小）
 * @param {number} [anchor] 保持相对位置不变的锚点年份
 * @returns {[number, number]} 缩放后的年份视窗
 */
export function zoomWindow(range,factor,anchor=(range[0]+range[1])/2) {
  const span=range[1]-range[0],nextSpan=Math.min(319,Math.max(10,Math.round(span*factor)));
  const center=Math.max(range[0],Math.min(range[1],anchor));
  const start=Math.round(center-nextSpan*(center-range[0])/span);
  return normalizeWindow([start,start+nextSpan]);
}
/**
 * 计算恰好包络给定日期集合（含两侧留白）的宋代年份视窗。
 * @param {Array<{ start?: number, end?: number }>} dates 日期范围列表
 * @returns {[number, number]} 自适应聚焦后的年份视窗
 */
export function fitWindow(dates) {
  const known=dates.filter(d=>d?.start!=null && d.end>=960 && d.start<=1279);
  if(!known.length)return [...FULL_SONG];
  const min=Math.max(960,Math.min(...known.map(d=>d.start))),max=Math.min(1279,Math.max(...known.map(d=>d.end)));
  const pad=Math.max(5,Math.ceil((max-min)*.05));
  return normalizeWindow([Math.max(960,min-pad),Math.min(1279,max+pad)]);
}
/**
 * 判断给定日期范围是否与当前可见年份视窗相交。
 * @param {{ start?: number, end?: number }|null} date 日期对象
 * @param {[number, number]} range 可见年份视窗
 * @returns {boolean} 是否可见
 */
export function dateInWindow(date,range) {
  return date?.start!=null && date.end>=range[0] && date.start<=range[1];
}
