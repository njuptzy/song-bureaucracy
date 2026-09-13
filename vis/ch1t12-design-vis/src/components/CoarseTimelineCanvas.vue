<template>
  <div ref="host" class="coarse-timeline" @keydown.esc="closeOverlays">
    <div class="timeline-stage" :style="stageStyle">
      <header class="timeline-header">
        <div class="project-title"><span class="project-logo"><img v-for="(name,i) in ['logo3','logo2','logo1','logo4']" :key="name" :src="asset(name)" :class="`part-${i}`" alt="" /></span><span>中国古代职官体系 <small>— 宋朝</small></span></div>
        <nav class="view-controls" aria-label="视图切换"><button class="active">演变视图</button><button @click="navigate('hierarchy')">返回层级</button><button @click="navigate('composition')">编制视图</button><button :disabled="!globalUndoAvailable" @click="$emit('global-undo')">↶ 撤回</button><button :class="{ active: editMode }" @click="$emit('toggle-edit')">{{ editMode ? '退出修改' : '进入修改' }}</button><button @click="$emit('toggle-drawer','workspace')">修改工作区</button><button @click="$emit('toggle-drawer','history')">提交历史</button></nav>
      </header>
      <div class="focus-control">
        <button class="focus-button" :aria-expanded="searchOpen" @click="searchOpen=!searchOpen">{{ model.focus?.title || '选择机构' }}演变 <span>⌄</span></button>
        <span class="review-status" :title="`原始记录 ${model.totals.source} 条；已分泳道 ${model.totals.mapped} 条；待归类 ${model.totals.pending} 条；分组及宋前记录 ${model.totals.auxiliary} 条`">粗分类 · 待核</span>
        <section v-if="searchOpen" class="entity-picker"><input v-model="search" autofocus aria-label="检索机构或官职" placeholder="输入机构或官职名称" /><div class="entity-options"><button v-for="entity in matchingEntities" :key="entity.id" @click="chooseEntity(entity.id)">{{ entity.title }}<small>{{ entity.type }} · {{ entity.id }}</small></button><p v-if="!matchingEntities.length">没有匹配对象</p></div></section>
      </div>
      <div class="top-axis"><svg viewBox="0 0 980 34"><g v-for="year in ticks" :key="year" :transform="`translate(${x(year)},0)`"><text y="17" :text-anchor="year===960?'start':year===1279?'end':'middle'">{{ year }}</text><line y1="24" y2="34" /></g><line y1="33" y2="33" x2="980" /></svg></div>
      <div class="undated-heading">时间未定</div>
      <div class="lanes">
        <section v-for="(lane,laneIndex) in renderedLanes" :key="lane.id" class="lane" :data-lane="lane.id">
          <header class="lane-header"><h2><small>0{{ laneIndex+1 }}</small>{{ lane.title }}</h2><div class="legend"><span v-for="item in legends[lane.id]" :key="item[1]"><span v-if="item[0]==='quota'" class="quota-legend"><i></i><i></i></span><TimelineGlyph v-else :name="item[0]" :size="20" />{{ item[1] }}</span></div>
            <div v-if="laneIndex" class="lane-tools"><button :class="{ active: filters[lane.id] }" :aria-expanded="filterMenu===lane.id" @click="filterMenu=filterMenu===lane.id?'':lane.id">筛选{{ filters[lane.id] ? ' · 1' : '' }}</button><button :class="{ active: sorts[lane.id]==='name' }" @click="sorts[lane.id]=sorts[lane.id]==='name'?'time':'name'">{{ sorts[lane.id]==='name'?'名称排序':'时间排序' }}</button><div v-if="filterMenu===lane.id" class="filter-popover"><label><input type="checkbox" v-model="filters[lane.id]" />仅时间未定</label><button @click="filterMenu=''">完成</button></div></div>
          </header>
          <svg class="lane-guides" viewBox="0 0 980 172" preserveAspectRatio="none"><line v-for="year in gridTicks" :key="year" class="year-guide" :x1="x(year)" :x2="x(year)" y2="172" /></svg>
          <div class="lane-scroll" :ref="el => laneScrolls[lane.id]=el">
            <div v-if="!lane.rows.length" class="lane-empty">{{ filters[lane.id] ? '没有时间未定的记录' : '暂无可按明确类型归入本层的记录' }}</div>
            <div v-for="row in lane.rows" :key="row.key" class="lane-row" :style="{height: `${row.height}px`}" :class="{ 'row-selected': row.records.some(r=>r.key===selectedKey) }">
              <div class="row-name"><button @click="showRow(row)" :title="row.label">{{ row.label }}</button></div>
              <div class="dated-plot" :style="{height:`${row.height}px`}">
                <svg class="row-lines" :viewBox="`0 0 980 ${row.height}`"><line class="row-guide" :x2="980" :y1="row.baseline" :y2="row.baseline" />
                  <g v-for="mark in row.marks" :key="mark.record.key"><line v-if="mark.record.date.start !== mark.record.date.end" class="date-span" :x1="x(mark.record.date.start)" :x2="x(mark.record.date.end)" :y1="mark.y" :y2="mark.y" /><line v-if="mark.level" class="label-leader" :x1="mark.x" :x2="mark.x" :y1="row.baseline+10" :y2="mark.y-10" /></g>
                </svg>
                <template v-for="mark in row.marks" :key="mark.record.key">
                  <button class="record-mark" :class="{ selected: mark.record.key===selectedKey, 'quota-mark': mark.record.quota!=null }" :style="{ left:`${mark.x}px`, top:`${mark.y}px` }" :aria-label="recordTitle(mark.record)" :title="recordTitle(mark.record)" @click="selectRecord(mark.record)">
                    <template v-if="lane.id==='staff' && mark.record.quota!=null"><span class="quota-bar" :style="{height:`${quotaHeight(mark.record.quota)}px`}"></span><span class="quota-circle"></span></template>
                    <TimelineGlyph v-else :name="recordGlyph(mark.record)" :size="22" />
                    <span v-if="mark.record.disputed" class="dispute-marker"><TimelineGlyph name="doubt" :size="8" /></span>
                    <span v-if="lane.id==='staff' && mark.record.personnel" class="person-marker" :style="{bottom:`${mark.record.quota!=null?quotaHeight(mark.record.quota)+7:17}px`}"><TimelineGlyph :name="mark.record.personnel" :size="26" /></span>
                  </button>
                  <button class="record-label" :class="{ selected: mark.record.key===selectedKey }" :style="{left:`${mark.labelX}px`,top:`${mark.y+15}px`,width:`${mark.width}px`}" :title="recordTitle(mark.record)" @click="selectRecord(mark.record)">{{ mark.label }}</button>
                </template>
              </div>
              <div class="undated-cell" :style="{paddingTop:`${Math.max(6,row.baseline-18)}px`}"><span class="undated-guide" :style="{top:`${row.baseline}px`}"></span><button v-for="record in row.undated" :key="record.key" class="undated-record" :style="{width:`${undatedWidth(record,lane.id)}px`}" :class="{selected:record.key===selectedKey}" :title="recordTitle(record)" @click="selectRecord(record)"><TimelineGlyph :name="record.personnel || recordGlyph(record)" :size="22" /><span>{{ record.label }}<small v-if="lane.id==='staff'">{{ record.quotaText || record.personnelText }}</small><small v-else>{{ record.date.raw }}</small></span></button></div>
            </div>
          </div>
        </section>
        <div class="year-link" :style="{left:`${135+x(currentYear)}px`}"><span>{{ currentYear }}</span></div>
      </div>
      <section class="history-axis" aria-label="历史时间轴"><div class="history-label">历史时间轴<small>{{ regnalYear }}</small></div><div class="history-track"><svg viewBox="0 0 980 87" @pointerdown="setYearFromPointer"><line x2="980" y1="26" y2="26"/><g v-for="year in ticks" :key="year" :transform="`translate(${x(year)},0)`"><line y1="20" y2="32"/><text y="15" :text-anchor="year===960?'start':year===1279?'end':'middle'">{{ year }}</text></g><g v-for="reign in reigns" :key="reign.name"><line :x1="x(reign.start)" :x2="x(reign.end)" y1="54" y2="54"/><text :x="reign.labelX" :y="reign.labelY" text-anchor="middle">{{ reign.name }}</text></g><line class="active-year" :x1="x(currentYear)" :x2="x(currentYear)" y1="0" y2="84"/></svg></div><div class="history-controls"><div><button aria-label="前一年" @click="changeYear(-1)">‹</button><input type="number" min="960" max="1279" v-model.number="currentYear" aria-label="当前年份" @change="commitYear" /><span>年</span><button aria-label="后一年" @click="changeYear(1)">›</button></div><input type="range" min="960" max="1279" v-model.number="currentYear" aria-label="联动年份" @change="commitYear" /></div></section>
      <aside class="evidence-sidebar" :class="{ 'correction-open': editMode || drawer }">
        <fieldset class="original-panel"><legend>原文与校订</legend><nav class="evidence-tabs"><button :class="{ active: !pendingOpen }" @click="pendingOpen=false">原文</button><button :class="{ active: pendingOpen }" @click="pendingOpen=!pendingOpen">待归类 <b>{{ model.totals.pending }}</b></button><button class="audit-button" @click="exportAudit">导出分类表</button></nav>
          <div v-if="pendingOpen" class="pending-list"><p class="panel-note">仅保留类型不足或无法映射的记录，不使用事件文字猜测。</p><button v-for="record in model.pending" :key="record.key" @click="selectRecord(record)"><span>{{ record.key }} · {{ record.date.raw }}</span><strong>{{ record.description || '未填写事件' }}</strong><small>{{ record.reason }}</small></button><p v-if="!model.pending.length" class="panel-note">当前对象没有待归类记录。</p></div>
          <div v-else class="original-scroll" ref="originalScroll"><template v-if="selected"><header class="record-context"><span>{{ selected.key }} · {{ selected.date.raw }}</span><b>待核</b><h3>{{ selected.description }}</h3><p>{{ selected.reason }}</p><p>{{ selected.date.basis }}</p></header><section class="quotations"><h4>本条依据</h4><p v-if="!citations.length && !selected.raw.quotation">当前记录尚无已加载的逐字引文。</p><blockquote v-if="selected.raw.quotation && !citations.length">{{ selected.raw.quotation }}</blockquote><article v-for="citation in citations" :key="citation.id"><blockquote>{{ citation.quotation || '未载引文' }}</blockquote><small>{{ citation.citation }}</small></article></section></template>
            <section v-for="entry in relationSourceEntries" :key="entry.id" class="relation-original"><h3 class="source-title">{{ entry.title }}</h3><p class="source-meta">关系来源词条 · 第 {{ entry.page }} 页</p><div class="source-text">{{ entry.originalText }}</div></section>
            <h3 class="source-title">{{ sourceTitle }}{{ relationSourceEntries.length ? '（当前对象）' : '' }}</h3><p class="source-meta" v-if="source.page">《宋代官制辞典》 · 第 {{ source.page }} 页</p><div class="source-text">{{ originalText || '正在读取辞典原文…' }}</div>
          </div>
        </fieldset>
        <div v-if="editMode || drawer" class="correction-slot" aria-hidden="true"></div>
        <fieldset class="ai-panel"><legend>AI 辅助</legend><div class="ai-tools"><button :disabled="!canReview || reviewBusy" @click="reviewEvidence">{{ reviewBusy?'核验中…':'引文核验' }}</button><button :disabled="!selected" @click="copyRecord">复制待核信息</button><button :disabled="!selected" @click="pendingOpen=false; originalScroll?.scrollTo({top:0})">查看依据</button></div><div class="ai-result" role="status"><template v-if="reviewResult"><p v-for="(section,i) in reviewSections" :key="i"><b>{{ section.label }}</b>{{ section.value }}</p></template><p v-else>{{ aiMessage || '选择一条时间点记录后，可核对其引文。当前粗分类尚未经错误识别与专家审核。' }}</p></div><span class="audit-totals">{{ model.totals.source }} 条原记录 · {{ model.totals.mapped }} 条已分泳道 · {{ model.totals.pending }} 条待归类<span v-if="model.totals.auxiliary"> · {{ model.totals.auxiliary }} 条分组及宋前记录</span></span></fieldset>
      </aside>
    </div>
  </div>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, ref, reactive, watch } from 'vue';
import TimelineGlyph from './TimelineGlyph.vue';
import { buildCoarseTimeline, timelineIndex, recordGlyph, selectionForRecord } from '../utils/coarse_timeline.js';
import { buildYearSnapshot } from '../utils/snapshot.js';
import { formatTimelineHeader } from '../utils/timeline_data.js';
import { requestEvidenceReview, evidenceReviewSections } from '../utils/evidence_review.js';
const props=defineProps({data:{type:Object,required:true},initialState:{type:Object,default:null},editMode:Boolean,drawer:{type:String,default:''},globalUndoAvailable:Boolean});
const emit=defineEmits(['state-change','selection-change','detail-entity-change','global-undo','toggle-edit','toggle-drawer']);
const initialSelection=props.initialState?.selectedEvolutionItem;
const host=ref(null),scale=ref(1),selectedKey=ref(initialSelection?`${initialSelection.kind==='timepoint'?'T':'R'}${initialSelection.id}`:''),search=ref(''),searchOpen=ref(false),pendingOpen=ref(false),filterMenu=ref(''),originalScroll=ref(null);
const focusId=ref(props.initialState?.selectedId ?? props.data.entities.find(e=>e.type==='机构')?.id);
const currentYear=ref(props.initialState?.selectedRange?.[0] || 1000);
const filters=reactive({}),sorts=reactive({}),laneScrolls={};
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
function asset(name){return assets[`../assets/latest-timeline/${name}.svg`];}
const index=computed(()=>timelineIndex(props.data));
const model=computed(()=>buildCoarseTimeline(props.data,focusId.value,index.value));
const selected=computed(()=>model.value.records.find(r=>r.key===selectedKey.value));
const matchingEntities=computed(()=>props.data.entities.filter(e=>!search.value || e.title.includes(search.value.trim())).slice(0,150));
const stageStyle=computed(()=>({transform:`translate(-50%, -50%) scale(${scale.value})`}));
const ticks=[960,1000,1050,1100,1150,1200,1250,1279];
const gridTicks=[1000,1050,1100,1150,1200,1250];
function x(year){return Math.max(10,Math.min(970,(year-960)/319*960+10));}
const regnalYear=computed(()=>formatTimelineHeader(currentYear.value,props.data.meta?.eras,props.data.meta?.emperorReigns));
const reigns=computed(()=>{
  const items=(props.data.meta?.emperorReigns || []).filter(r=>r.end>=960 && r.start<=1279).map((r,i)=>({...r,labelX:x((r.start+r.end)/2),labelY:Math.abs(x(r.end)-x(r.start))<35 ? (i%2?82:66) : 74}));
  for(const y of [66,74,82]){let next=980;for(const r of items.filter(r=>r.labelY===y).reverse()){r.labelX=Math.min(r.labelX,next-25);next=r.labelX;}}return items;
});
const baseLegends={
  evolution:[['start','设置'],['end','结束'],['change','变化'],['record','节点'],['merge','合入'],['split','分出'],['range','时段'],['doubt','争议']],
  affiliation:[['record','隶属'],['range','时段'],['doubt','争议']],
  staff:[['quota','员额'],['assignment','差遣官'],['functional','职事官'],['rank','阶官'],['clerk','吏'],['record','节点'],['range','时段']],
  duty:[['transfer','转移'],['duty','变化'],['range','时段']],
};
const maxQuota=computed(()=>Math.max(1,...model.value.records.map(r=>r.quota || 0)));
function quotaHeight(n){return n/maxQuota.value*48;}
const legends=computed(()=>Object.fromEntries(model.value.lanes.map(lane=>{const items=[...baseLegends[lane.id]],seen=new Set(items.map(x=>x[0]));for(const r of lane.records){const glyph=recordGlyph(r);if(!seen.has(glyph)){seen.add(glyph);items.push([glyph,({start:'设置',end:'结束',change:'变化',merge:'合入',split:'分出',transfer:'转移',record:'节点'})[glyph] || '节点']);}}return [lane.id,items];})));
function visibleDate(r){return r.date.start!=null && r.date.end>=960 && r.date.start<=1279;}
function labelFor(r,lane){
  const date=r.date.start===r.date.end?String(r.date.start):`${r.date.start}—${r.date.end}`;
  if(lane==='staff' && r.kind==='relation')return `${date} · ${r.quotaText}`;
  return `${date} · ${r.label}${r.kind==='relation' && lane==='evolution' ? ` ${r.target?.title || ''}` : ''}`;
}
function undatedWidth(record,lane){
  const sub=lane==='staff' ? record.quotaText || record.personnelText || '' : record.date.raw;
  const textWidth=(text,size)=>[...String(text)].reduce((n,c)=>n+(c.charCodeAt(0)>255?size:size*.55),0);
  return 36+Math.min(173,Math.max(textWidth(record.label,13),textWidth(sub,11)));
}
function layoutRow(row,lane){
  const undated=row.records.filter(r=>r.date.start==null);
  const dated=filters[lane]?[]:row.records.filter(visibleDate).sort((a,b)=>a.date.start-b.date.start || a.id-b.id);
  const levels=[];
  const marks=dated.map(record=>{
    const px=x(record.date.start),label=labelFor(record,lane),width=Math.min(270,Math.max(66,[...label].reduce((sum,c)=>sum+(c.charCodeAt(0)>255?13:7.2),8))),labelX=Math.min(980-width,Math.max(0,px-width/2));
    let level=levels.findIndex(end=>labelX>end+6);if(level<0)level=levels.length;levels[level]=labelX+width;
    return {record,x:px,label,labelX,width,level};
  });
  let undatedLines=0,used=0;
  for(const record of undated){const width=undatedWidth(record,lane);if(!undatedLines || used+width+5>238){undatedLines++;used=width;}else used+=width+5;}
  const barRow=lane==='staff' && dated.some(r=>r.quota!=null || r.personnel);
  const baseline=barRow?86:26;
  const spacing=barRow?100:42;
  marks.forEach(mark=>{mark.y=baseline+mark.level*spacing;});
  const height=Math.max(barRow?125:68,baseline+48+Math.max(0,levels.length-1)*spacing,undated.length?baseline-18+undatedLines*41+10:0);
  return {...row,marks,undated,baseline,height};
}
const renderedLanes=computed(()=>model.value.lanes.map(lane=>{
  let rows=lane.rows.filter(row=>!filters[lane.id] || row.records.some(r=>r.date.start==null));
  if(sorts[lane.id]==='name')rows=[...rows].sort((a,b)=>a.label.localeCompare(b.label,'zh-CN'));
  else rows=[...rows].sort((a,b)=>Math.min(...a.records.map(r=>r.date.start??Infinity))-Math.min(...b.records.map(r=>r.date.start??Infinity)));
  return {...lane,rows:rows.map(row=>layoutRow(row,lane.id))};
}));
const citations=computed(()=>selected.value?props.data.citations?.[selected.value.key] || []:[]);
const relationSourceEntries=computed(()=>selected.value?.kind==='relation' ? [...new Map((props.data.relationshipSources?.[selected.value.id] || []).flatMap(r=>r.entries || []).map(e=>[e.id,e])).values()] : []);
const sourceTitle=computed(()=>model.value.focus?.title || '');
const source=computed(()=>props.data.dictionary?.[sourceTitle.value] || {});
const originalText=computed(()=>[source.value.text || source.value.summary,...['origin','duty','composition','children','aliases'].map(k=>source.value[k])].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('\n\n'));
function emitState(mode='evolution',overrides={}){emit('state-change',{...props.initialState,viewMode:mode,selectedId:focusId.value,evolutionEntityIds:[focusId.value],selectedRange:[currentYear.value,currentYear.value],selectedEvolutionItem:selected.value?{kind:selected.value.kind,id:selected.value.id}:null,...overrides});}
function chooseEntity(id){focusId.value=id;selectedKey.value='';searchOpen.value=false;pendingOpen.value=false;for(const el of Object.values(laneScrolls))el?.scrollTo({top:0});emit('selection-change',null);emit('detail-entity-change',id);emitState();}
function navigate(mode){const focus=model.value.focus;const keepYear=buildYearSnapshot(props.data,currentYear.value).entityIds.has(focusId.value);emitState(mode,{timelineSelectionActive:keepYear,selectedCategory:focus?.category || props.initialState?.selectedCategory || '中央机构',compositionFocusId:mode==='composition' && focus?.type==='机构'?focus.id:null});}
function recordTitle(r){return `${r.key} · ${r.date.raw}\n${r.description}\n${r.reason}\n${r.date.basis}`;}
function selectRecord(record){selectedKey.value=record.key;if(record.date.start>=960 && record.date.start<=1279)currentYear.value=record.date.start;pendingOpen.value=false;emit('selection-change',selectionForRecord(record));emitState();originalScroll.value?.scrollTo({top:0});}
function showRow(row){if(row.records[0])selectRecord(row.records[0]);}
function commitYear(){currentYear.value=Math.round(Math.max(960,Math.min(1279,Number(currentYear.value)||960)));emitState();}
function changeYear(delta){currentYear.value+=delta;commitYear();}
function setYearFromPointer(event){const svg=event.currentTarget,rect=svg.getBoundingClientRect();currentYear.value=Math.round(960+((event.clientX-rect.left)/rect.width*980-10)/960*319);commitYear();}
function restoreCanvasState(state){focusId.value=state.selectedId;currentYear.value=state.selectedRange?.[0]||960;selectedKey.value=state.selectedEvolutionItem?`${state.selectedEvolutionItem.kind==='timepoint'?'T':'R'}${state.selectedEvolutionItem.id}`:'';emit('state-change',state);emit('detail-entity-change',focusId.value);}
defineExpose({restoreCanvasState});
function closeOverlays(){searchOpen.value=false;filterMenu.value='';pendingOpen.value=false;}
function exportAudit(){const content={schema:'song-timeline-coarse/v1',entity:model.value.focus,counts:model.value.totals,records:model.value.records.map(r=>({source_table:r.kind==='timepoint'?'Timepoints':'Relationships',source_id:r.id,lane:r.lane,auxiliary:!!r.auxiliary,review_status:r.review,reason:r.reason,date:r.date,raw:r.raw,citations:props.data.citations?.[r.key] || []}))};const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`${model.value.focus.title}-泳道粗分类.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const aiMessage=ref(''),reviewBusy=ref(false),reviewResult=ref(null);let reviewController=null;
const canReview=computed(()=>selected.value?.kind==='timepoint' && citations.value.some(c=>c.id && c.quotation));
const reviewSections=computed(()=>evidenceReviewSections(reviewResult.value));
async function reviewEvidence(){if(!canReview.value||reviewBusy.value)return;const record=selected.value,citation=citations.value.find(c=>c.id && c.quotation);reviewController?.abort();const controller=new AbortController();reviewController=controller;reviewBusy.value=true;reviewResult.value=null;try{const result=await requestEvidenceReview(record.id,citation.id,controller.signal);if(selectedKey.value===record.key)reviewResult.value=result;}catch(e){if(e.name!=='AbortError')aiMessage.value=e.message;}finally{if(reviewController===controller)reviewBusy.value=false;}}
async function copyRecord(){if(!selected.value)return;try{await navigator.clipboard.writeText(JSON.stringify({key:selected.value.key,lane:selected.value.lane,reason:selected.value.reason,raw:selected.value.raw,citations:citations.value},null,2));aiMessage.value='已复制本条记录、粗分类依据和引用。';}catch{aiMessage.value='剪贴板不可用，可使用上方“导出分类表”。';}}
watch(selectedKey,()=>{reviewController?.abort();reviewBusy.value=false;reviewResult.value=null;aiMessage.value='';});
let observer;
onMounted(()=>{observer=new ResizeObserver(()=>{scale.value=Math.min(host.value.clientWidth/1920,host.value.clientHeight/1080);});observer.observe(host.value);emit('detail-entity-change',focusId.value);emit('selection-change',selected.value?selectionForRecord(selected.value):null);emitState();});
onBeforeUnmount(()=>{observer?.disconnect();reviewController?.abort();});
</script>
<style scoped src="../styles/coarse-timeline.css"></style>
