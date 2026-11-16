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
