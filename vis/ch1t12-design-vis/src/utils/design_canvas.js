// One artboard and xMidYMid meet mapping for hierarchy, evolution and overlays.
export const DESIGN_CANVAS=Object.freeze({width:1920,height:1080});
export const DESIGN_VIEW_BOX=`0 0 ${DESIGN_CANVAS.width} ${DESIGN_CANVAS.height}`;
export function fitDesignCanvas(width,height){
 const scale=Math.max(0,Math.min(width/DESIGN_CANVAS.width,height/DESIGN_CANVAS.height));
 return {scale,offsetX:(width-DESIGN_CANVAS.width*scale)/2,offsetY:(height-DESIGN_CANVAS.height*scale)/2};
}
