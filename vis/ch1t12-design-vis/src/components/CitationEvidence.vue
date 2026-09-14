<template>
  <article class="citation-evidence">
    <header>原文引文：<button v-if="timepointId" :disabled="state?.status==='loading'||!!state?.verdict" @click="review">{{ evidenceReviewButtonLabel(state) }}</button></header>
    <blockquote><template v-for="(part,i) in quotationParts" :key="i"><mark v-if="part.highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></blockquote>
    <p v-for="(section,i) in evidenceReviewSections(state)" :key="i" :class="section.reviewTone"><b>{{ section.label }}</b>{{ section.value }}</p>
    <p>出处：{{ citation.citation || '当前记录没有单列出处。' }}</p>
    <p v-if="citation.note">校勘说明：{{ citation.note }}</p>
  </article>
</template>
<script setup>
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {evidenceReviewKey,evidenceReviewButtonLabel,evidenceReviewSections,evidenceReviewQuotationHighlights,requestCachedEvidenceReview,requestEvidenceReview} from '../utils/evidence_review.js';
import {evidenceLineSegments} from '../utils/evidence_highlight.js';
const props=defineProps({citation:{type:Object,required:true},timepointId:Number,eventText:String});
const state=ref(null);let controller=null;
const key=computed(()=>evidenceReviewKey(props.timepointId,props.citation.id,`${props.eventText || ''}\u0000${props.citation.citation || ''}\u0000${props.citation.quotation || ''}`));
const quotationParts=computed(()=>evidenceLineSegments(props.citation.quotation,evidenceReviewQuotationHighlights(state.value,props.citation.quotation)));
function matches(result){return Number(result?.timepoint_id)===props.timepointId && Number(result?.citation_row_id)===Number(props.citation.id);}
watch(key,async()=>{
 controller?.abort();controller=new AbortController();const signal=controller.signal,captured=key.value;state.value=null;
 if(!props.timepointId)return;
 try{const result=await requestCachedEvidenceReview(props.timepointId,props.citation.id,signal);if(!signal.aborted&&captured===key.value&&matches(result))state.value={...result,status:'complete'};}catch{/* 缓存读取失败不自动调用模型。 */}
},{immediate:true});
async function review(){
 if(!props.timepointId||state.value?.status==='loading'||state.value?.verdict)return;
 controller?.abort();controller=new AbortController();const signal=controller.signal,captured=key.value;state.value={status:'loading'};
 try{const result=await requestEvidenceReview(props.timepointId,props.citation.id,signal);if(!signal.aborted&&captured===key.value&&matches(result))state.value={...result,status:'complete'};}
 catch(error){if(error.name!=='AbortError'&&captured===key.value)state.value={status:'error',code:error.code};}
}
onBeforeUnmount(()=>controller?.abort());
</script>
<style scoped>
.citation-evidence{margin:12px 0;font-size:13px;line-height:1.8;}
header{display:flex;align-items:center;justify-content:space-between;gap:8px;}
button{font:inherit;color:#563905;background:transparent;border:1px solid #918069;padding:1px 8px;cursor:pointer;}button:disabled{cursor:default;opacity:.7;}
blockquote{margin:6px 0;padding:6px 10px;border-left:2px solid #918069;}p{margin:4px 0;white-space:pre-wrap;}b{font-weight:400;}mark{background:#d9d7a9;color:inherit;}.green{color:#466347;}.amber{color:#886023;}.red,.critical{color:#943e34;}
</style>
