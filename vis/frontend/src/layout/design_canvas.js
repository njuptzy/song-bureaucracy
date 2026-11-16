/**
 * 1920×1080 标准设计画板常量与视口等比居中适配纯函数。
 */
// One artboard and xMidYMid meet mapping for hierarchy, evolution and overlays.
export const DESIGN_CANVAS=Object.freeze({width:1920,height:1080});
export const DESIGN_VIEW_BOX=`0 0 ${DESIGN_CANVAS.width} ${DESIGN_CANVAS.height}`;
/**
 * 计算给定容器宽高下保持 1920×1080 比例的缩放因子与居中留白偏移。
 * @param {number} width 容器像素宽度
 * @param {number} height 容器像素高度
 * @returns {{ scale: number, offsetX: number, offsetY: number }} 缩放比与偏移量
 */
export function fitDesignCanvas(width,height){
 const scale=Math.max(0,Math.min(width/DESIGN_CANVAS.width,height/DESIGN_CANVAS.height));
 return {scale,offsetX:(width-DESIGN_CANVAS.width*scale)/2,offsetY:(height-DESIGN_CANVAS.height*scale)/2};
}
