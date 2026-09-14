<template>
  <section class="historical-timeline" :style="{width:`${historyWidth}px`}" aria-label="历史时间轴">
    <svg class="history-bands" :viewBox="`0 0 ${historyWidth} 156`" @pointerdown="pickYear" @pointermove="dragYear" @pointerup="endDrag" @pointercancel="endDrag">
      <g v-for="(label,i) in ['重大事件','朝代','年份']" :key="label">
        <image :href="asset('history-bullet')" x="1.48" :y="[13.8,53.24,90.06][i]" width="8.89" height="8.89"/>
        <text x="14.32" :y="[24.18,63.62,100.44][i]" class="band-label">{{ label }}</text>
      </g>
      <g v-for="y in [0,34.55,76.69,114.27]" :key="y"><line x1="0" x2="96.54" :y1="y" :y2="y"/><line x1="111.11" :x2="historyWidth" :y1="y" :y2="y"/></g>
      <g v-for="item in events" :key="item.event.id"><title>{{ majorEventTooltip(item.event) }}</title>
        <rect v-if="item.event.kind==='range'" :x="hx(Math.max(range[0],item.event.startYear))" y="0.1" :width="Math.max(0,hx(Math.min(range[1]+1,item.event.endYear+1))-hx(Math.max(range[0],item.event.startYear)))" height="2.95" fill="#563905"/>
        <line v-else :x1="item.x" :x2="item.x" y1="-0.14" y2="6.7"/>
        <text :x="item.labelX" :y="18.29+item.row*13" text-anchor="middle" class="event-label">{{ item.event.title }}</text>
      </g>
      <g v-for="reign in reigns" :key="reign.name"><title>{{ reign.name }} · {{ reign.start }}—{{ reign.end }}</title><rect :x="reign.startX" y="41.76" :width="reign.slotWidth" height="18.31" fill="transparent"/><line :x1="reign.startX" :x2="reign.startX" y1="41.76" y2="60.07"/><text :x="reign.labelX" y="54.98" text-anchor="middle" class="emperor-label">{{ reign.labelVisible ? reign.labelText : '' }}</text></g>
      <g v-for="era in eras" :key="`${era.name}-${era.start}`"><title>{{ era.name }} · {{ era.start }}—{{ era.end }}</title><rect :x="era.startX" y="63.82" :width="era.slotWidth" height="11.41" fill="transparent"/><line :x1="era.startX" :x2="era.startX" y1="63.82" y2="75.23"/><text :x="era.labelX" y="72.51" text-anchor="middle" class="era-label">{{ era.labelVisible ? era.labelText : '' }}</text></g>
      <g v-for="year in fineTicks" :key="year"><line :x1="hx(year)" :x2="hx(year)" :y1="year%10===0?105.83:108.27" y2="114.27"/></g>
      <g v-for="year in ticks" :key="year"><text :x="hx(year)" y="98.34" :text-anchor="year===range[0]?'start':year===range[1]?'end':'middle'" class="year-label">{{ year }}年</text></g>
      <g v-if="selectionVisible" class="year-pointer" :transform="`translate(${hx(year)},0)`">
        <line class="selected-year" y1="0" y2="114.27"/>
        <image :href="asset('history-pointer')" x="-5" y="118.08" width="10" height="6"/>
        <text :x="pointerTextX" y="130" class="selected-label">{{ year }}年</text><text :x="pointerTextX" y="141" class="selected-label">{{ emperor }}</text><text :x="pointerTextX" y="152" class="selected-label">{{ regnal }}</text>
      </g>
    </svg>
    <button class="cancel-year" :disabled="!selectionActive" @click="$emit('clear')">× 取消选择</button>
  </section>

  <svg class="history-encoding" :style="{left:`${G.dividerX+8}px`,width:`${G.laneWidth-G.labelWidth-G.plotWidth-8}px`}" viewBox="1590 885 222.55 139" aria-label="编码信息：省、部、司、案及以下；差遣官、职事官、阶官；数据来源与作者信息">
    <image :href="'/api/design/hierarchy.svg'" x="0" y="0" width="1920" height="1080" />
  </svg>
</template>
<script setup>
import {computed} from 'vue';
import {HISTORY_GEOMETRY as H} from '../utils/history_geometry.js';
import {TIMELINE_GEOMETRY as BASE_GEOMETRY,yearPosition} from '../utils/timeline_viewport.js';
import {historyYearLabels} from '../utils/history_labels.js';
import {MAJOR_EVENTS,normalizeMajorEvents,layoutMajorEventLabels,majorEventTooltip} from '../utils/major_events.js';
import {buildTimelineYearTicks,layoutTimelineEmperorLabels,layoutTimelineEraLabels,formatTimelineEmperor,formatTimelineRegnalYear} from '../utils/timeline_data.js';

const props=defineProps({meta:Object,year:Number,selectionActive:Boolean,range:Array,geometry:{type:Object,default:()=>BASE_GEOMETRY}});
const G=props.geometry;
const historyWidth=computed(()=>G.labelWidth+G.plotWidth);
const range=computed(()=>props.range || [props.meta?.yearMin??960,props.meta?.yearMax??1279]);
const emit=defineEmits(['year','clear']);
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
function asset(name){return assets[`../assets/latest-timeline/${name}.svg`];}
const hx=year=>G.plotLeft-H.left+yearPosition(year,range.value,G.domainWidth);
const clampX=year=>hx(Math.max(range.value[0],Math.min(range.value[1],year)));
const selectionVisible=computed(()=>props.selectionActive&&props.year>=range.value[0]&&props.year<=range.value[1]);
const pointerTextX=computed(()=>props.year>range.value[1]-15?-70:5);
const ticks=computed(()=>historyYearLabels(range.value,G.domainWidth));
const fineTicks=computed(()=>buildTimelineYearTicks(...range.value,(range.value[1]-range.value[0])>150?2:1));
const events=computed(()=>layoutMajorEventLabels(normalizeMajorEvents(MAJOR_EVENTS,{yearMin:range.value[0],yearMax:range.value[1]}),clampX,{fontSize:10.86,collisionGap:4}).map(e=>({...e,labelX:Math.max(111.11+e.width/2,Math.min(historyWidth.value-2-e.width/2,e.x))})));
const reigns=computed(()=>layoutTimelineEmperorLabels(props.meta?.emperorReigns,clampX,{fontSize:14.26,padding:0}).filter(r=>r.slotWidth>0));
const eras=computed(()=>layoutTimelineEraLabels(props.meta?.eras,clampX,{fontSize:10,padding:0,minYears:4}).filter(r=>r.slotWidth>0));
const emperor=computed(()=>formatTimelineEmperor(props.year,props.meta?.emperorReigns));
const regnal=computed(()=>formatTimelineRegnalYear(props.year,props.meta?.eras));
let dragging=false;
function updateYear(e){const r=e.currentTarget.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*historyWidth.value;emit('year',Math.round(Math.max(range.value[0],Math.min(range.value[1],range.value[0]+(px-(G.plotLeft-H.left))/G.domainWidth*(range.value[1]-range.value[0])))));}
function pickYear(e){const r=e.currentTarget.getBoundingClientRect();if((e.clientX-r.left)/r.width*historyWidth.value<G.plotLeft-H.left)return;dragging=true;e.currentTarget.setPointerCapture(e.pointerId);updateYear(e);}
function dragYear(e){if(dragging)updateYear(e);}
function endDrag(){dragging=false;}
</script>
<style scoped>
.historical-timeline{position:absolute;left:80.85px;top:909.73px;width:1505.93px;height:156px;color:#563905;}
.history-bands{width:100%;height:156px;overflow:visible;touch-action:none;cursor:crosshair;}
.history-bands text{fill:#563905;stroke:none;font-family:'TimelineFZ',serif;font-weight:400;}
.history-bands line,.history-bands path{stroke:#918069;stroke-width:.6;fill:none;}
.history-bands .band-label{font-size:14.26px;}.event-label{font-size:10.86px;}.emperor-label{font-size:14.26px;}.era-label{font-size:10px;}.year-label{font-size:10.03px;}.selected-label{font-size:11px;}
.history-bands .selected-year{stroke:#756156;stroke-width:.6;stroke-dasharray:2 2;}
.cancel-year{position:absolute;top:121px;left:9.6px;width:68px;height:20px;border:.6px solid #918069!important;padding:0;font-size:10px!important;}
.history-encoding{position:absolute;left:1590px;top:885px;width:222.55px;height:139px;overflow:hidden;}
</style>
