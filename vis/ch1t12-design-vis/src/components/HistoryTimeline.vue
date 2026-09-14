<template>
  <section class="historical-timeline" :style="{width:`${historyWidth}px`}" aria-label="历史时间轴">
    <div ref="mount" class="history-bands" @pointerdown="pickYear" @pointermove="dragYear" @pointerup="endDrag" @pointercancel="endDrag" />
    <button v-if="selectionVisible" class="cancel-year" @click="$emit('clear')">× 取消选择</button>
  </section>
  <HistoryEncoding class="history-encoding" :style="{left:`${G.dividerX}px`,width:`${G.laneWidth-G.labelWidth-G.plotWidth}px`}" />
</template>
<script setup>
import {computed,ref,watch,onMounted} from 'vue';
import HistoryEncoding from './HistoryEncoding.vue';
import originalHistory from '../assets/latest-timeline/hierarchy-history.svg?raw';
import {bindHierarchyHistory} from '../utils/hierarchy_history.js';
import {historyYearLabels} from '../utils/history_labels.js';
import {HISTORY_GEOMETRY as H} from '../utils/history_geometry.js';
import {TIMELINE_GEOMETRY as BASE_GEOMETRY,yearPosition} from '../utils/timeline_viewport.js';
import {buildTimelineYearTicks,formatTimelineEmperor,formatTimelineRegnalYear} from '../utils/timeline_data.js';
const props=defineProps({meta:Object,year:Number,selectionActive:Boolean,range:Array,geometry:{type:Object,default:()=>BASE_GEOMETRY}});
const emit=defineEmits(['year','clear']);
const G=props.geometry;
const mount=ref(null);
const historyWidth=computed(()=>G.labelWidth+G.plotWidth);
const range=computed(()=>props.range || [props.meta?.yearMin??960,props.meta?.yearMax??1279]);
const selectionVisible=computed(()=>props.selectionActive&&props.year>=range.value[0]&&props.year<=range.value[1]);
const hx=year=>G.plotLeft+yearPosition(year,range.value,G.domainWidth);
const ns='http://www.w3.org/2000/svg';
let selectionTemplates=null;
// Adapt coordinates only. Text, symbols, strokes and row heights remain original SVG.
function adaptOriginal(svg){
 const sx=x=>x<191.96?x: x===1586.78?H.left+historyWidth.value:G.plotLeft+(x-H.startX)/(H.endX-H.startX)*G.domainWidth;
 for(const e of svg.querySelectorAll('line,rect,text')){
  for(const attr of ['x1','x2'])if(e.hasAttribute(attr))e.setAttribute(attr,sx(+e.getAttribute(attr)));
  if(e.tagName==='rect'&&e.hasAttribute('x')){const x=+e.getAttribute('x'),w=+e.getAttribute('width');e.setAttribute('x',sx(x));if(x>=191.96)e.setAttribute('width',sx(x+w)-sx(x));}
  const t=e.getAttribute('transform');if(t)e.setAttribute('transform',t.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)/,(_,x,y)=>`translate(${sx(+x)} ${y}`));
 }
 const tick=svg.querySelector('line[y1="1018"]')?.cloneNode(true);
 for(const e of svg.querySelectorAll('line'))if(+e.getAttribute('y1')>=1015&&+e.getAttribute('y1')<1024&&+e.getAttribute('y2')===1023.75)e.remove();
 if(tick)for(const year of buildTimelineYearTicks(...range.value,10)){
  const e=tick.cloneNode(true);e.setAttribute('x1',hx(year));e.setAttribute('x2',hx(year));e.setAttribute('data-year-tick',year);svg.appendChild(e);
 }
}
function render(){
 if(!mount.value)return;
 const svg=new DOMParser().parseFromString(originalHistory,'image/svg+xml').documentElement;
 svg.setAttribute('viewBox',`${H.left} ${H.top} ${historyWidth.value} 156`);
 svg.setAttribute('width','100%');svg.setAttribute('height','156');svg.style.overflow='visible';
 adaptOriginal(svg);
 selectionTemplates=bindHierarchyHistory(svg,{meta:props.meta,yearScale:hx,YEAR_MIN:range.value[0],YEAR_MAX:range.value[1],yearLabels:historyYearLabels(range.value,G.domainWidth)});
 mount.value.replaceChildren(document.importNode(svg,true));
 renderSelection();
}
function renderSelection(){
 const svg=mount.value?.querySelector('svg');if(!svg||!selectionTemplates)return;
 svg.querySelector('.history-selection')?.remove();
 if(!selectionVisible.value)return;
 const {originalTriangle,originalYear}=selectionTemplates,x=hx(props.year);
 const group=document.createElementNS(ns,'g');group.setAttribute('class','history-selection');group.setAttribute('pointer-events','none');
 const line=document.createElementNS(ns,'line');
 for(const [k,v] of Object.entries({x1:x,x2:x,y1:909.73,y2:1024,stroke:'#351704','stroke-width':.81,'stroke-dasharray':'2.1 2.1'}))line.setAttribute(k,v);
 const triangle=originalTriangle.cloneNode(true);triangle.style.removeProperty('display');triangle.setAttribute('transform',`translate(${x-837.69} 0)`);group.append(line,triangle);
 const labelX=x>G.plotLeft+G.domainWidth-70?x-70:x+7;
 const labels=[`${props.year}年`,formatTimelineEmperor(props.year,props.meta?.emperorReigns),formatTimelineRegnalYear(props.year,props.meta?.eras)];
 labels.forEach((text,i)=>{const label=originalYear.cloneNode(true);label.style.removeProperty('display');label.setAttribute('transform',`translate(${labelX} ${1035.22+i*11})`);if(i)label.style.fontSize=i===1?'9.5px':'9px';label.replaceChildren(document.createTextNode(text));group.appendChild(label);});
 svg.appendChild(group);
}
onMounted(render);
watch(()=>[historyWidth.value,G.domainWidth,range.value[0],range.value[1],props.meta],render,{flush:'post'});
watch(()=>[props.year,props.selectionActive],renderSelection,{flush:'post'});
let dragging=false;
function updateYear(e){const r=mount.value.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*historyWidth.value;emit('year',Math.round(Math.max(range.value[0],Math.min(range.value[1],range.value[0]+(px-(G.plotLeft-H.left))/G.domainWidth*(range.value[1]-range.value[0])))));}
function pickYear(e){const r=mount.value.getBoundingClientRect();if((e.clientX-r.left)/r.width*historyWidth.value<G.plotLeft-H.left)return;dragging=true;e.currentTarget.setPointerCapture(e.pointerId);updateYear(e);}
function dragYear(e){if(dragging)updateYear(e);}
function endDrag(){dragging=false;}
</script>
<style scoped>
.historical-timeline{position:absolute;left:80.85px;top:909.73px;height:156px;color:#563905;}
.history-bands{width:100%;height:156px;overflow:visible;touch-action:none;cursor:crosshair;}
.cancel-year{position:absolute;top:117.27px;left:13.15px;width:82px;height:23px;border:.8px solid #563905b8!important;padding:0;font-size:10.03px!important;}
.history-encoding{position:absolute;top:885px;height:139px;overflow:hidden;}
</style>
