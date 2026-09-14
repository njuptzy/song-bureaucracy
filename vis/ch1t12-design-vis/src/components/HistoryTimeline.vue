<template>
  <section class="historical-timeline" aria-label="历史时间轴">
    <svg class="history-bands" :viewBox="`0 0 ${historyWidth} 156`" @pointerdown="pickYear" @pointermove="dragYear" @pointerup="endDrag" @pointercancel="endDrag">
      <g v-for="(label,i) in ['重大事件','朝代','年份']" :key="label">
        <image :href="asset('history-bullet')" x="1.08" :y="[13,46,95][i]" width="6.48" height="6.48"/>
        <text x="10.45" :y="[21,55,104][i]" class="band-label">{{ label }}</text>
      </g>
      <g v-for="y in [0.1,34,80,119.383]" :key="y"><line x1="0" x2="70.445" :y1="y" :y2="y"/><line x1="81.08" :x2="historyWidth" :y1="y" :y2="y"/></g>
      <g v-for="item in events" :key="item.event.id"><title>{{ majorEventTooltip(item.event) }}</title>
        <path v-if="item.event.kind==='range'" :d="`M${hx(Math.max(range[0],item.event.startYear))},${item.row?29:14} v-4 H${hx(Math.min(range[1],item.event.endYear))} v4`"/>
        <line v-else :x1="item.x" :x2="item.x" :y1="item.row?19:2" :y2="item.row?29:12"/>
        <text :x="item.labelX" :y="item.row?29:12" text-anchor="middle" class="event-label">{{ item.event.title }}</text>
      </g>
      <g v-for="reign in reigns" :key="reign.name"><title>{{ reign.name }} · {{ reign.start }}—{{ reign.end }}</title><rect :x="reign.startX" y="36" :width="reign.slotWidth" height="23" fill="transparent"/><line :x1="reign.startX" :x2="reign.startX" y1="37" y2="57"/><text :x="reign.labelX" y="53" text-anchor="middle" class="emperor-label">{{ reign.labelText===reign.name ? reign.name : '' }}</text></g>
      <g v-for="era in eras" :key="`${era.name}-${era.start}`"><title>{{ era.name }} · {{ era.start }}—{{ era.end }}</title><rect :x="era.startX" y="59" :width="era.slotWidth" height="20" fill="transparent"/><line :x1="era.startX" :x2="era.startX" y1="60" y2="76"/><text :x="era.labelX" y="73" text-anchor="middle" class="era-label">{{ era.labelText===era.name ? era.name : '' }}</text></g>
      <g v-for="year in fineTicks" :key="year"><line :x1="hx(year)" :x2="hx(year)" :y1="year%10===0?111:115" y2="119.383"/></g>
      <g v-for="year in ticks" :key="year"><text :x="hx(year)" y="101" :text-anchor="year===range[0]?'start':year===range[1]?'end':'middle'" class="year-label">{{ year }}年</text></g>
      <g v-if="selectionVisible" class="year-pointer" :transform="`translate(${hx(year)},0)`">
        <line class="selected-year" y1="0" y2="122"/>
        <image :href="asset('history-pointer')" x="-5" y="121.3" width="10" height="6"/>
        <text :x="pointerTextX" y="130" class="selected-label">{{ year }}年</text><text :x="pointerTextX" y="141" class="selected-label">{{ emperor }}</text><text :x="pointerTextX" y="152" class="selected-label">{{ regnal }}</text>
      </g>
    </svg>
    <button class="cancel-year" :disabled="!selectionActive" @click="$emit('clear')">× 取消选择</button>
  </section>
  <section class="timeline-controls" aria-label="时间控制工具">
    <form class="range-controls" @submit.prevent="submitWindow"><span>范围</span><input aria-label="范围起年" type="number" min="960" max="1269" v-model.number="draftStart" @change="submitWindow"/><span>—</span><input aria-label="范围止年" type="number" min="970" max="1279" v-model.number="draftEnd" @change="submitWindow"/><button type="button" @click="$emit('window',[960,1279])">全宋</button></form>
    <div class="pan-controls"><button v-for="control in controls" :key="control.id" :aria-label="control.label" :title="control.label" @click="$emit(control.action,control.value)"><img :src="asset(control.id)" alt=""/></button><button @click="$emit('fit')">适配内容</button></div>
    <div class="layer-controls"><button v-for="(label,key) in layerLabels" :key="key" :aria-pressed="visibility[key]" :class="{on:visibility[key]}" @click="$emit('toggle',key)">{{ label }}</button></div>
  </section>
</template>
<script setup>
import {computed,ref,watch} from 'vue';
import {MAJOR_EVENTS,normalizeMajorEvents,layoutMajorEventLabels,majorEventTooltip} from '../utils/major_events.js';
import {buildTimelineYearTicks,layoutTimelineEmperorLabels,layoutTimelineEraLabels,formatTimelineEmperor,formatTimelineRegnalYear} from '../utils/timeline_data.js';
import {yearPosition,normalizeWindow,TIMELINE_GEOMETRY as BASE_GEOMETRY} from '../utils/timeline_viewport.js';
const props=defineProps({meta:Object,range:Array,year:Number,selectionActive:Boolean,visibility:Object,geometry:{type:Object,default:()=>BASE_GEOMETRY}});
const G=props.geometry;
const historyWidth=computed(()=>G.plotWidth+111.333);
const emit=defineEmits(['year','clear','window','pan','zoom','fit','toggle']);
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
function asset(name){return assets[`../assets/latest-timeline/${name}.svg`];}
const hx=year=>G.plotLeft-20+yearPosition(year,props.range,G.domainWidth);
const clampX=year=>hx(Math.max(props.range[0],Math.min(props.range[1],year)));
const selectionVisible=computed(()=>props.selectionActive&&props.year>=props.range[0]&&props.year<=props.range[1]);
const pointerTextX=computed(()=>props.year>props.range[1]-15?-70:5);
const ticks=computed(()=>buildTimelineYearTicks(...props.range,(props.range[1]-props.range[0])>150?20:5));
const fineTicks=computed(()=>buildTimelineYearTicks(...props.range,(props.range[1]-props.range[0])>150?2:1));
const events=computed(()=>layoutMajorEventLabels(normalizeMajorEvents(MAJOR_EVENTS,{yearMin:props.range[0],yearMax:props.range[1]}),clampX,{fontSize:10,collisionGap:5}).map(e=>({...e,labelX:Math.max(83+e.width/2,Math.min(historyWidth.value-2-e.width/2,e.x))})));
const reigns=computed(()=>layoutTimelineEmperorLabels(props.meta?.emperorReigns,clampX,{fontSize:13,padding:1}).filter(r=>r.slotWidth>0));
const eras=computed(()=>layoutTimelineEraLabels(props.meta?.eras,clampX,{fontSize:10,padding:.6,minYears:1}).filter(r=>r.slotWidth>0));
const emperor=computed(()=>formatTimelineEmperor(props.year,props.meta?.emperorReigns));
const regnal=computed(()=>formatTimelineRegnalYear(props.year,props.meta?.eras));
const draftStart=ref(props.range[0]),draftEnd=ref(props.range[1]);
watch(()=>props.range,range=>{draftStart.value=range[0];draftEnd.value=range[1];});
function submitWindow(){if(Number.isFinite(draftStart.value)&&Number.isFinite(draftEnd.value)){const value=normalizeWindow([draftStart.value,draftEnd.value]);draftStart.value=value[0];draftEnd.value=value[1];emit('window',value);}}
const controls=[{id:'time-prev',label:'向前平移',action:'pan',value:-1},{id:'time-next',label:'向后平移',action:'pan',value:1},{id:'time-plus',label:'放大时间轴',action:'zoom',value:.5},{id:'time-minus',label:'缩小时间轴',action:'zoom',value:2}];
const layerLabels={evolution:'沿革',affiliation:'隶属',staff:'官职',duty:'职责',undated:'未定年'};
let dragging=false;
function updateYear(e){const r=e.currentTarget.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*historyWidth.value;emit('year',Math.round(Math.max(props.range[0],Math.min(props.range[1],props.range[0]+(px-(G.plotLeft-20))/G.domainWidth*(props.range[1]-props.range[0])))));}
function pickYear(e){if(e.clientX<e.currentTarget.getBoundingClientRect().left+81/historyWidth.value*e.currentTarget.getBoundingClientRect().width)return;dragging=true;e.currentTarget.setPointerCapture(e.pointerId);updateYear(e);}
function dragYear(e){if(dragging)updateYear(e);}
function endDrag(){dragging=false;}
</script>
<style scoped>
.historical-timeline{position:absolute;left:20px;top:918px;width:calc(var(--plot-width,987.543px) + 111.333px);height:156px;color:#563905;}
.history-bands{width:100%;height:156px;overflow:visible;touch-action:none;cursor:crosshair;}
.history-bands text{fill:#563905;stroke:none;font-family:'TimelineFZ',serif;font-weight:400;}
.history-bands line,.history-bands path{stroke:#918069;stroke-width:.6;fill:none;}
.history-bands .band-label{font-size:12px;}.event-label{font-size:10px;}.emperor-label{font-size:13px;}.era-label{font-size:10px;}.year-label{font-size:10px;}.selected-label{font-size:11px;}
.history-bands .selected-year{stroke:#756156;stroke-width:.6;stroke-dasharray:2 2;}
.cancel-year{position:absolute;top:121px;left:9.6px;width:68px;height:20px;border:.6px solid #918069!important;padding:0;font-size:10px!important;}
.timeline-controls{position:absolute;left:calc(133.457px + var(--plot-width,987.543px));top:919px;width:calc(var(--undated-width,254.641px) + 14px);box-sizing:border-box;height:119.383px;padding:0 8px;font-size:11px;}
.timeline-controls button,.timeline-controls input{background:transparent;border:.7px solid #563905a6!important;padding:0;text-align:center;height:28px;color:inherit;font:inherit;}
.timeline-controls button:hover{background:#91806929!important;}.timeline-controls button:active{background:#91806950!important;}
.range-controls{height:34px;display:grid;grid-template-columns:24px 52px 10px 52px 80px;gap:9px;align-items:center;}
.range-controls input{width:52px;font-size:12px;-moz-appearance:textfield;}.range-controls input::-webkit-inner-spin-button{display:none;}
.pan-controls{height:46px;display:flex;align-items:center;gap:6px;}.pan-controls button{width:36px;height:28px;display:grid;place-items:center;}.pan-controls img{width:20px;height:20px;}.pan-controls button:last-child{width:86px;}
.layer-controls{height:39.383px;display:flex;gap:4px;align-items:center;}.layer-controls button{width:44px;opacity:.5;}.layer-controls button:last-child{width:62px;}.layer-controls button.on{opacity:1;border-color:#563905e6!important;}
.range-controls{grid-template-columns:24px minmax(28px,1fr) 10px minmax(28px,1fr) 50px;gap:4px;}
.range-controls input{width:100%;min-width:0;}
.pan-controls{display:grid;grid-template-columns:repeat(4,minmax(20px,1fr)) minmax(45px,1.8fr);gap:4px;}
.pan-controls button,.pan-controls button:last-child{width:100%;}
.layer-controls{display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) 1.4fr;gap:3px;}
.layer-controls button,.layer-controls button:last-child{width:100%;}
</style>
