<template>
  <article class="citation-evidence">
    <header>原文引文：<button v-if="timepointId" :disabled="state?.status==='loading'||!!state?.verdict" @click="review">{{ evidenceReviewButtonLabel(state) }}</button></header>
    <blockquote><template v-for="(part,i) in quotationParts" :key="i"><mark v-if="part.highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></blockquote>
    <section v-if="timepointId || state" class="review-box" aria-label="引文核验项目">
      <div class="review-grid">
        <button v-for="item in checks" :key="item.key" class="check-cell" :class="[item.meta?.marker,{selected:expanded===item.key}]" :aria-expanded="expanded===item.key" :aria-label="`${item.label}：${item.status}，查看详情`" @click="expanded=expanded===item.key?'':item.key">
          <span class="check-symbol" aria-hidden="true">{{ item.meta?.symbol || '·' }}</span><span>{{ item.label }}</span><small>{{ item.status }}</small>
        </button>
      </div>
      <div v-if="activeCheck" class="check-detail">
        <header><b>{{ activeCheck.label }}</b><button aria-label="关闭核验详情" @click="expanded=''">×</button></header>
        <p>{{ activeCheck.meta?.label || activeCheck.status }}</p>
        <blockquote v-for="(quote,i) in activeCheck.result?.concise_quotations || []" :key="i">{{ quote }}</blockquote>
        <p v-if="activeCheck.result?.reason">{{ activeCheck.result.reason }}</p>
        <p v-if="activeCheck.result?.suggestion && activeCheck.result.suggestion!=='无需修改'">修改建议：{{ activeCheck.result.suggestion }}</p>
      </div>
    </section>
    <p>出处：{{ citation.citation || '当前记录没有单列出处。' }}</p>
    <p v-if="citation.note">校勘说明：{{ citation.note }}</p>
  </article>
</template>
<script setup>
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {evidenceReviewKey,evidenceReviewButtonLabel,EVIDENCE_VERDICT_META,evidenceReviewQuotationHighlights,requestCachedEvidenceReview,requestEvidenceReview} from '../utils/evidence_review.js';
import {evidenceLineSegments} from '../utils/evidence_highlight.js';
const props=defineProps({citation:{type:Object,required:true},timepointId:Number,eventText:String});
const expanded=ref('');
const state=ref(null);
const checks=computed(()=>[['event','事件'],['event_type','事件类型'],['time_type','时间类型'],['lifecycle_effect','存废影响']].map(([key,label])=>{
 const result=key==='event'?state.value:state.value?.checks?.[key];
 const meta=EVIDENCE_VERDICT_META[result?.verdict];
 const status=meta?({supported:'通过',not_supported:'证据不足',contradicted:'冲突',irrelevant:'无关'}[result.verdict]):state.value?.status==='loading'?'核验中':state.value?.status==='error'?'核验失败':'未核验';
 return {key,label,result,meta,status};
}));
const activeCheck=computed(()=>checks.value.find(item=>item.key===expanded.value));let controller=null;
const key=computed(()=>evidenceReviewKey(props.timepointId,props.citation.id,`${props.eventText || ''}\u0000${props.citation.citation || ''}\u0000${props.citation.quotation || ''}`));
const quotationParts=computed(()=>evidenceLineSegments(props.citation.quotation,evidenceReviewQuotationHighlights(state.value,props.citation.quotation)));
function matches(result){return Number(result?.timepoint_id)===props.timepointId && Number(result?.citation_row_id)===Number(props.citation.id);}
watch(key,async()=>{
 controller?.abort();controller=new AbortController();const signal=controller.signal,captured=key.value;state.value=null;expanded.value='';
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
.review-box{margin:8px 0;border:1px solid #91806988;border-radius:3px;overflow:hidden;}
.review-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
.check-cell{display:flex;align-items:center;gap:6px;min-height:34px;text-align:left;border:0;border-radius:0;padding:5px 8px;line-height:1.4;}
.check-cell:nth-child(odd){border-right:1px solid #91806955;}.check-cell:nth-child(-n+2){border-bottom:1px solid #91806955;}
.check-cell:hover,.check-cell.selected{background:#91806918;}.check-cell:focus-visible{outline:1px solid #563905;outline-offset:-2px;}
.check-symbol{font:18px Georgia,serif;width:16px;text-align:center;flex:none;}.check-cell small{margin-left:auto;font-size:10px;color:#756156;white-space:nowrap;}
.check-detail{border-top:1px solid #91806955;padding:8px 10px;background:#91806909;}.check-detail header button{border:0;padding:0 4px;}.check-detail p{font-size:12px;}
</style>
