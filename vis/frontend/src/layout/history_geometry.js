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
