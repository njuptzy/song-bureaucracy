<template>
  <article class="citation-evidence">
    <header>原文引文：<button v-if="targetId" :disabled="state?.status==='loading'||(!!state?.verdict&&!state?.partial)" @click="review">{{ evidenceReviewButtonLabel(state) }}</button></header>
    <blockquote><template v-for="(part,i) in quotationParts" :key="i"><mark v-if="part.highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></blockquote>
    <p v-if="state?.status==='error'" class="review-error" role="alert">{{ state.message || '引文核验暂时无法完成，请重试。' }}<span> 本次未形成核验结论，可点击上方“重试”。</span></p>
    <section v-if="targetId || state" class="review-box" aria-label="引文核验项目">
      <div class="review-grid">
        <button v-for="item in checks" :key="item.key" class="check-cell" :class="[item.meta?.marker,{selected:expanded===item.key}]" :aria-expanded="expanded===item.key" :aria-label="`${item.label}：${item.status}，查看详情`" @click="expanded=expanded===item.key?'':item.key">
          <span class="check-symbol" aria-hidden="true">{{ item.meta?.symbol || '·' }}</span><span>{{ item.label }}</span><small>{{ item.status }}</small>
        </button>
      </div>
      <div v-if="activeCheck" class="check-detail">
        <header><b>{{ activeCheck.label }}</b><button aria-label="关闭核验详情" @click="expanded=''">×</button></header>
        <p v-if="timelineEvent">当前值：{{ fieldValue(activeCheck.key) }} <button @click="$emit('edit-field',activeCheck.key)">修改此字段</button></p>
        <p v-if="activeCheck.failure">{{ activeCheck.failure }}</p>
        <p v-else>{{ activeCheck.result?.verdict==='supported' ? (activeCheck.result.evidence_scope==='context' ? '结合上下文支持' : '直接引文支持') : activeCheck.meta?.label || activeCheck.status }}</p>
        <blockquote v-for="(quote,i) in activeCheck.result?.concise_quotations || []" :key="i">{{ quote }}</blockquote>
        <p v-if="activeCheck.result?.reason">{{ timelineReviewText(activeCheck.result.reason) }}</p>
        <p v-if="activeCheck.result?.suggestion && activeCheck.result.suggestion!=='无需修改'">修改建议：{{ timelineReviewText(activeCheck.result.suggestion) }}</p>
      </div>
    </section>
    <p>出处：{{ citation.citation || '当前记录没有单列出处。' }}</p>
    <p v-if="citation.note">校勘说明：{{ citation.note }}</p>
  </article>
</template>
<script setup>
import {timelineFieldValue,timelineReviewText} from '../utils/event_timeline.js';
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {evidenceReviewKey,evidenceReviewButtonLabel,EVIDENCE_VERDICT_META,evidenceReviewQuotationHighlights,requestCachedEvidenceReview,requestEvidenceReview} from '../utils/evidence_review.js';
import {evidenceLineSegments} from '../utils/evidence_highlight.js';
const props=defineProps({citation:{type:Object,required:true},timepointId:Number,timelineEvent:Object,eventText:String});
defineEmits(['edit-field']);
const targetId=computed(()=>props.timelineEvent?.id);
const expanded=ref('');
const state=ref(null);
const fieldLabels={entity_id:'事件主体',lane:'泳道',event_type:'事件类型',time_type:'时间类型',event_time:'时间值',source_entity_id:'来源实体',target_entity_id:'目标实体',relation_type:'关系类型',staff_type:'人员类型',staff_quota:'员额'};
const fieldNames=computed(()=>{
 if(!props.timelineEvent)return [];
 const e=props.timelineEvent,fields=['entity_id','lane','event_type','time_type','event_time'];
 if(e.relation_type || e.source_entity_id || e.target_entity_id)fields.push('relation_type','source_entity_id','target_entity_id');
 if(e.lane==='staff'||e.staff_type!=null||e.staff_quota!=null)fields.push('staff_type','staff_quota');
 return fields;
});
const checks=computed(()=>fieldNames.value.map(key=>{
 const label=fieldLabels[key] || key;
 const result=state.value?.checks?.[key];
 const meta=EVIDENCE_VERDICT_META[result?.verdict];
 const failure=state.value?.field_errors?.[key]||'';
 const status=meta?({supported:'通过',not_supported:'证据不足',contradicted:'冲突',irrelevant:'无关'}[result.verdict]):failure?'核验失败':state.value?.status==='loading'?'核验中':state.value?.status==='error'?'核验失败':'未核验';
 return {key,label,result,meta,status,failure};
}));
const activeCheck=computed(()=>checks.value.find(item=>item.key===expanded.value));let controller=null;
const key=computed(()=>evidenceReviewKey(targetId.value,props.citation.id,`${JSON.stringify(props.timelineEvent || {})}\u0000${props.eventText || ''}\u0000${props.citation.citation || ''}\u0000${props.citation.quotation || ''}`));
const quotationParts=computed(()=>evidenceLineSegments(props.citation.quotation,evidenceReviewQuotationHighlights(state.value,props.citation.quotation)));
function fieldValue(key){
 const value=state.value?.reviewed_fields?.[key] ?? props.timelineEvent?.[key];
 return timelineFieldValue(key,value);
}
function matches(result){
 if(Number(result?.timeline_event_id)!==targetId.value || Number(result?.citation_row_id)!==Number(props.citation.id))return false;
 if(props.timelineEvent){
  if(result.review_version!=='song-timeline-evidence-v5')return false;
  for(const [key,value] of Object.entries(result.reviewed_fields || {})){
   const actual=value && typeof value==='object'?value.id:value;
   if(String(actual ?? '')!==String(props.timelineEvent[key] ?? ''))return false;
  }
 }
 return true;
}
watch(key,async()=>{
 controller?.abort();controller=new AbortController();const signal=controller.signal,captured=key.value;state.value=null;expanded.value='';
 if(!targetId.value)return;
 try{const result=await requestCachedEvidenceReview(targetId.value,props.citation.id,signal,true,props.timelineEvent||null);if(!signal.aborted&&captured===key.value&&matches(result))state.value={...result,status:'complete'};}catch{/* 缓存读取失败不自动调用模型。 */}
},{immediate:true});
async function review(){
 if(!targetId.value||state.value?.status==='loading'||state.value?.verdict)return;
 controller?.abort();controller=new AbortController();const signal=controller.signal,captured=key.value;state.value={status:'loading'};
 try{const result=await requestEvidenceReview(targetId.value,props.citation.id,signal,true,props.timelineEvent||null);if(!signal.aborted&&captured===key.value)state.value=matches(result)?{...result,status:'complete'}:{status:'error',code:'stale_fields',message:'字段已更新，本次结果不适用于当前记录。'};}
 catch(error){if(error.name!=='AbortError'&&captured===key.value)state.value={status:'error',code:error.code,message:error.message || '引文核验暂时无法完成。'};}
}
onBeforeUnmount(()=>controller?.abort());
</script>
<style scoped>
.citation-evidence{margin:12px 0;font-size:13px;line-height:1.8;}
header{display:flex;align-items:center;justify-content:space-between;gap:8px;}
button{font:inherit;color:#563905;background:transparent;border:1px solid #918069;padding:1px 8px;cursor:pointer;}button:disabled{cursor:default;opacity:.7;}
blockquote{margin:6px 0;padding:6px 10px;border-left:2px solid #918069;}p{margin:4px 0;white-space:pre-wrap;}b{font-weight:400;}mark{background:#d9d7a9;color:inherit;}.green{color:#466347;}.amber{color:#886023;}.red,.critical{color:#943e34;}
.review-box{margin:8px 0;border:1.15px solid #563905;border-radius:0;overflow:hidden;}
.review-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
.check-cell{display:flex;align-items:center;gap:6px;min-height:34px;text-align:left;border:0;border-radius:0;padding:5px 8px;line-height:1.4;}
.check-cell:nth-child(odd){border-right:1px solid #91806955;}.check-cell{border-bottom:1px solid #91806955;}
.check-cell:hover,.check-cell.selected{background:#91806918;}.check-cell:focus-visible{outline:1px solid #563905;outline-offset:-2px;}
.check-symbol{font:18px Georgia,serif;width:16px;text-align:center;flex:none;}.check-cell small{margin-left:auto;font-size:10px;color:#756156;white-space:nowrap;}
.check-detail{border-top:1px solid #91806955;padding:8px 10px;background:#91806909;}.check-detail header button{border:0;padding:0 4px;}.check-detail p{font-size:12px;}
.review-error{color:#943e34;line-height:1.6}.review-error span{display:block;color:#756156}
</style>
