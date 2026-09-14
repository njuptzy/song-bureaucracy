<template>
  <div class="pane-resize" :class="[axis,{dragging}]" role="separator" tabindex="0" :aria-label="label" :aria-orientation="axis==='x'?'vertical':'horizontal'" :aria-valuenow="Math.round(value)" :aria-valuemin="min" :aria-valuemax="max" :title="`${label}：拖动调整，方向键微调，双击恢复`" @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="cancel" @lostpointercapture="cancel" @keydown="key" @dblclick="$emit('reset')">
    <span class="resize-rail"></span><svg class="resize-grip" viewBox="0 0 24 8" aria-hidden="true"><path d="M5 2H19M5 6H19"/></svg>
    <span class="resize-hint">{{ label }} · {{ Math.round(value) }}<small>双击恢复</small></span>
  </div>
</template>
<script setup>
import {ref,onBeforeUnmount} from 'vue';
const props=defineProps({axis:{default:'y'},scale:{default:1},label:String,value:Number,min:Number,max:Number});
const emit=defineEmits(['begin','resize','finish','cancel','reset']);
const dragging=ref(false);let start=0,frame=0,delta=0,target=null,pointer=null;
function flush(){if(frame)cancelAnimationFrame(frame);frame=0;emit('resize',delta);}
function begin(e){if(e.button!==0)return;e.preventDefault();target=e.currentTarget;target.focus({preventScroll:true});pointer=e.pointerId;start=props.axis==='x'?e.clientX:e.clientY;delta=0;dragging.value=true;target.setPointerCapture(pointer);emit('begin');}
function move(e){if(!dragging.value||e.pointerId!==pointer)return;delta=((props.axis==='x'?e.clientX:e.clientY)-start)/props.scale;if(!frame)frame=requestAnimationFrame(flush);}
function release(){dragging.value=false;if(target?.hasPointerCapture(pointer))target.releasePointerCapture(pointer);target=null;pointer=null;}
function finish(e){if(!dragging.value||e.pointerId!==pointer)return;delta=((props.axis==='x'?e.clientX:e.clientY)-start)/props.scale;flush();release();emit('finish');}
function cancel(){if(!dragging.value)return;if(frame)cancelAnimationFrame(frame);frame=0;release();emit('cancel');}
function key(e){if(e.key==='Escape'){e.stopPropagation();cancel();return;}if(e.key==='Enter'){e.preventDefault();emit('reset');return;}const keys=props.axis==='x'?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'];if(!keys.includes(e.key))return;e.preventDefault();emit('begin');emit('resize',(e.key===keys[0]?-1:1)*(e.shiftKey?24:8));emit('finish');}
onBeforeUnmount(cancel);
</script>
<style scoped>
.pane-resize{position:absolute;z-index:15;touch-action:none;user-select:none;outline:none;display:flex;align-items:center;justify-content:center;}
.pane-resize.y{height:14px;cursor:row-resize;}.pane-resize.x{width:14px;cursor:col-resize;}
.resize-rail{position:absolute;background:#756156;opacity:0;transition:opacity .12s;pointer-events:none;}
.y .resize-rail{height:1px;left:0;right:0;}.x .resize-rail{width:1px;top:0;bottom:0;}
.resize-grip{width:30px;height:8px;padding:0 5px;background:#f5f3ec;opacity:.6;border:1px solid #91806966;border-radius:2px;pointer-events:none;transition:opacity .12s,background .12s;}
.resize-grip path{stroke:#756156;stroke-width:1;fill:none;}.x .resize-grip{transform:rotate(90deg);flex-shrink:0;}
.pane-resize:hover .resize-grip,.pane-resize:focus-visible .resize-grip,.dragging .resize-grip{opacity:1;background:#e8dfcd;border-color:#563905;}
.pane-resize:hover .resize-rail,.pane-resize:focus-visible .resize-rail,.dragging .resize-rail{opacity:1;}
.resize-hint{display:none;position:absolute;bottom:18px;white-space:nowrap;padding:5px 9px;background:#f5f3ec;border:1px solid #918069;border-radius:2px;color:#563905;font:12px 'TimelineFZ',serif;box-shadow:0 3px 8px #35170418;pointer-events:none;}
.x .resize-hint{bottom:auto;left:20px;}.resize-hint small{margin-left:9px;font-size:10px;color:#756156;}
.dragging .resize-hint,.pane-resize:focus-visible .resize-hint{display:block;}
@media(prefers-reduced-motion:reduce){.resize-rail,.resize-grip{transition:none;}}
</style>
