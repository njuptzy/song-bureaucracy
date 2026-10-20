<template>
  <section class="historical-timeline" :style="{width:`${historyWidth}px`}" aria-label="历史时间轴">
    <div ref="mount" class="history-bands" @pointerdown="pickYear" @pointermove="dragYear" @pointerup="endDrag" @pointercancel="endDrag" />
    <button v-if="selectionVisible" class="cancel-year" @click="$emit('clear')">× 取消选择</button>
  </section>
</template>
<script setup>
import {computed,ref,watch,onMounted} from 'vue';
import originalHistory from '../assets/latest-timeline/hierarchy-history.svg?raw';
import {bindHierarchyHistory} from '../utils/hierarchy_history.js';
import {HISTORY_GEOMETRY as H} from '../utils/history_geometry.js';
import {TIMELINE_GEOMETRY as BASE_GEOMETRY,yearPosition} from '../utils/timeline_viewport.js';
import {formatTimelineEmperor,formatTimelineRegnalYear} from '../utils/timeline_data.js';
const props=defineProps({meta:Object,year:Number,selectionActive:Boolean,selectedRange:Array,range:Array,geometry:{type:Object,default:()=>BASE_GEOMETRY}});
const emit=defineEmits(['year','clear']);
const G=props.geometry;
const mount=ref(null);
const historyWidth=computed(()=>G.labelWidth+G.plotWidth-8.45);
const historyDomainWidth=computed(()=>G.domainWidth);
const range=computed(()=>props.range || [props.meta?.yearMin??960,props.meta?.yearMax??1279]);
const selectionVisible=computed(()=>props.selectionActive&&(props.selectedRange?props.selectedRange[1]>=range.value[0]&&props.selectedRange[0]<=range.value[1]:props.year>=range.value[0]&&props.year<=range.value[1]));
const hx=year=>G.plotLeft+yearPosition(year,range.value,historyDomainWidth.value);
const ns='http://www.w3.org/2000/svg';
let selectionTemplates=null;
// Keep the original frame, but lay out data labels in the available width.
function adaptOriginal(svg){
 const sourceX=year=>H.startX+(year-range.value[0])/(range.value[1]+1-range.value[0])*(H.endX-H.startX);
 const ratio=historyDomainWidth.value/(sourceX(range.value[1])-H.startX);
 // The separator starts after the fixed 14.57px break following the title rule.
 // It belongs to the frame, not the rescaled date domain.
 const sx=x=>x<=191.96?x:x===1586.78?H.left+historyWidth.value:G.plotLeft+(x-H.startX)*ratio;
 // 与层级画板同步：去掉左侧“重大事件 / 朝代 / 年份”行名（原稿 x<190 的标题栏块），框线从 191.96 起。
 for(const e of svg.querySelectorAll('line,rect,text')){
  const t=e.getAttribute('transform')?.match(/translate\(([-.\d]+)/);
  const ox=e.tagName==='line'?Math.max(+e.getAttribute('x1'),+e.getAttribute('x2')):t?+t[1]:+(e.getAttribute('x')??999);
  if(ox<190)e.style.display='none';
 }
 for(const e of svg.querySelectorAll('line,rect,text')){
  for(const attr of ['x1','x2'])if(e.hasAttribute(attr))e.setAttribute(attr,sx(+e.getAttribute(attr)));
  if(e.tagName==='rect'&&e.hasAttribute('x')){const x=+e.getAttribute('x'),w=+e.getAttribute('width');e.setAttribute('x',sx(x));if(x>=191.96)e.setAttribute('width',sx(x+w)-sx(x));}
  if(e.tagName==='text'){
   const t=e.getAttribute('transform');
   if(t){e.setAttribute('transform',t.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/,(_,x,y)=>`translate(${sx(+x)} ${y})`));}
   else if(e.hasAttribute('x')){const x=+e.getAttribute('x'),y=+e.getAttribute('y');if(x>=191.96){e.setAttribute('x','0');e.setAttribute('y','0');e.setAttribute('transform',`translate(${sx(x)} ${y})`);}}
  }
 }
}
function render(){
 if(!mount.value)return;
 const svg=new DOMParser().parseFromString(originalHistory,'image/svg+xml').documentElement;
 svg.setAttribute('viewBox',`${H.left} ${H.top} ${historyWidth.value} 156`);
 svg.setAttribute('width','100%');svg.setAttribute('height','156');svg.style.overflow='visible';
 adaptOriginal(svg);
 selectionTemplates=bindHierarchyHistory(svg,{meta:props.meta,yearScale:hx,YEAR_MIN:range.value[0],YEAR_MAX:range.value[1]});
 mount.value.replaceChildren(document.importNode(svg,true));
 renderSelection();
}
function renderSelection(){
 const svg=mount.value?.querySelector('svg');if(!svg||!selectionTemplates)return;
 svg.querySelector('.history-selection')?.remove();
 if(!selectionVisible.value)return;
 const {originalTriangle,originalYear}=selectionTemplates,x=hx(props.year);
 if(props.selectedRange){
  const [start,end]=props.selectedRange,lo=hx(start),hi=hx(end);
  const group=document.createElementNS(ns,'g');group.setAttribute('class','history-selection');group.setAttribute('pointer-events','none');
  const band=document.createElementNS(ns,'rect');
  for(const [key,value] of Object.entries({x:lo,y:909.73,width:hi-lo,height:114.27,fill:'#918069','fill-opacity':'.12'}))band.setAttribute(key,value);
  group.append(band);
  for(const edge of [lo,hi]){const line=document.createElementNS(ns,'line');for(const [key,value] of Object.entries({x1:edge,x2:edge,y1:909.73,y2:1024,stroke:'#351704','stroke-width':.81,'stroke-dasharray':'2.1 2.1'}))line.setAttribute(key,value);group.append(line);}
  const label=originalYear.cloneNode(true);label.style.removeProperty('display');label.setAttribute('transform',`translate(${Math.max(G.plotLeft+55,Math.min(G.plotLeft+historyDomainWidth.value-55,(lo+hi)/2))} 1038)`);label.setAttribute('text-anchor','middle');label.textContent=`${start}—${end}年`;group.append(label);svg.append(group);return;
 }

 const group=document.createElementNS(ns,'g');group.setAttribute('class','history-selection');group.setAttribute('pointer-events','none');
 const line=document.createElementNS(ns,'line');
 for(const [k,v] of Object.entries({x1:x,x2:x,y1:909.73,y2:1024,stroke:'#351704','stroke-width':.81,'stroke-dasharray':'2.1 2.1'}))line.setAttribute(k,v);
 const triangle=originalTriangle.cloneNode(true);triangle.style.removeProperty('display');triangle.setAttribute('transform',`translate(${x-837.69} 0)`);group.append(line,triangle);
 const labelX=x>G.plotLeft+historyDomainWidth.value-70?x-70:x+7;
 const labels=[`${props.year}年`,formatTimelineEmperor(props.year,props.meta?.emperorReigns),formatTimelineRegnalYear(props.year,props.meta?.eras)];
 labels.forEach((text,i)=>{const label=originalYear.cloneNode(true);label.style.removeProperty('display');label.setAttribute('transform',`translate(${labelX} ${1035.22+i*11})`);if(i){label.style.fontSize=i===1?'9.5px':'9px';label.style.fillOpacity=i===1?'.92':'.82';}label.replaceChildren(document.createTextNode(text));group.appendChild(label);});
 svg.appendChild(group);
}
onMounted(render);
watch(()=>[historyWidth.value,historyDomainWidth.value,range.value[0],range.value[1],props.meta],render,{flush:'post'});
watch(()=>[props.year,props.selectionActive,props.selectedRange],renderSelection,{flush:'post'});
let dragging=false;
function updateYear(e){const r=mount.value.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*historyWidth.value;emit('year',Math.round(Math.max(range.value[0],Math.min(range.value[1],range.value[0]+(px-(G.plotLeft-H.left))/historyDomainWidth.value*(range.value[1]-range.value[0])))));}
function pickYear(e){const r=mount.value.getBoundingClientRect();if((e.clientX-r.left)/r.width*historyWidth.value<G.plotLeft-H.left)return;dragging=true;e.currentTarget.setPointerCapture(e.pointerId);updateYear(e);}
function dragYear(e){if(dragging)updateYear(e);}
function endDrag(){dragging=false;}
</script>
<style scoped>
.historical-timeline{position:absolute;left:80.85px;top:909.73px;height:156px;color:#563905;}
.history-bands{width:100%;height:156px;overflow:visible;touch-action:none;cursor:crosshair;}
/* 取消选择属于时间轴：放在时间轴框左上方（画布坐标 191.96, 884），与层级画板一致。 */
.cancel-year{position:absolute;top:-25.73px;left:111.11px;width:82px;height:23px;border:.8px solid #563905b8!important;padding:0;font-size:10.03px!important;}
</style>
