<template>
  <section class="review-box" aria-label="整条记录的核验汇总">
    <div class="review-summary-head"><b>引文核验汇总<template v-if="timelineEvent?.source_key"> · {{ timelineEvent.source_key }}</template><template v-else-if="timelineEvent?.id"> · #{{ timelineEvent.id }}</template></b><button v-if="pending>0" type="button" class="review-all" :disabled="busy" @click="$emit('review-all')">{{ busy ? '核验中…' : `核验全部引文（${pending} 条）` }}</button><span>{{ reviewed }} / {{ total }} 条引文已核验</span></div>
    <div class="review-grid">
      <button v-for="item in checks" :key="item.key" class="check-cell" :class="[item.marker,{selected:expanded===item.key}]" :aria-expanded="expanded===item.key" :aria-label="`${item.label}：${item.status}，查看详情`" @click="expanded=expanded===item.key?'':item.key">
        <span class="check-symbol" aria-hidden="true">{{ item.symbol }}</span><span>{{ item.label }}</span><small>{{ item.status }}</small>
      </button>
    </div>
    <div v-if="lifecycle" class="lifecycle-row">
      <span>机构状态：<b>{{ lifecycle.value || '未设' }}</b><small v-if="!lifecycle.id">本事件由 {{ lifecycle.count }} 个时间点派生，机构状态写在时间点上、不在事件上（存续起止只由机构状态决定）</small><small v-else>写在来源时间点 T{{ lifecycle.id }} 上，不参与引文核验</small></span>
      <button v-for="point in lifecycle.points || []" :key="point.id" type="button" @click="$emit('locate',point.id)">前往 {{ point.label }}</button>
      <button v-if="lifecycle.id" type="button" @click="$emit('edit-field','lifecycle_effect')">修改此字段</button>
    </div>
    <div v-if="activeCheck" class="check-detail">
      <header><b>{{ activeCheck.label }}</b><button aria-label="关闭核验详情" @click="expanded=''">×</button></header>
      <p v-if="timelineEvent">当前值：{{ fieldValue(activeCheck.key) }}<span v-if="editedFields.includes(activeCheck.key)" class="field-edited">人工修订</span> <button @click="$emit('edit-field',activeCheck.key)">修改此字段</button></p>
      <p v-if="activeCheck.failure && !activeCheck.contributions.length">{{ activeCheck.failure }}</p>
      <template v-for="(item,index) in activeCheck.contributions" :key="`${item.citationId}:${index}`">
        <p class="check-source">{{ verdictLabel(item.verdict) }} · {{ item.citation || `引文 ${item.citationId}` }}</p>
        <blockquote v-for="(quote,i) in item.quotations" :key="i">{{ quote }}</blockquote>
        <p v-if="item.reason">{{ timelineReviewText(item.reason) }}</p>
        <p v-if="item.suggestion && item.suggestion!=='无需修改'">修改建议：{{ timelineReviewText(item.suggestion) }}</p>
      </template>
    </div>
  </section>
</template>
<script setup>
import { computed, ref, watch } from 'vue';
import { timelineFieldValue, timelineReviewText, timelineEditedFields } from '../utils/event_timeline.js';
import { mergeCitationChecks } from '../utils/evidence_merge.js';

const VERDICT_TEXT = { supported: '支持', not_supported: '证据不足', contradicted: '冲突', irrelevant: '无关' };
const props = defineProps({
  fieldNames: { type: Array, default: () => [] },
  entries: { type: Array, default: () => [] },
  timelineEvent: { type: Object, default: null },
  pending: { type: Number, default: 0 },
  busy: { type: Boolean, default: false },
  lifecycle: { type: Object, default: null },
});
defineEmits(['edit-field', 'review-all', 'locate']);
const expanded = ref('');
const editedFields = computed(() => timelineEditedFields(props.timelineEvent));
const merged = computed(() => mergeCitationChecks(props.fieldNames, props.entries));
const checks = computed(() => props.fieldNames.map((key) => merged.value.fields[key]).filter(Boolean));
const activeCheck = computed(() => checks.value.find((item) => item.key === expanded.value));
const reviewed = computed(() => merged.value.reviewed);
const total = computed(() => merged.value.total);
watch(() => props.timelineEvent, () => { expanded.value = ''; });
function verdictLabel(verdict) {
  return VERDICT_TEXT[verdict] || verdict;
}
function fieldValue(key) {
  return timelineFieldValue(key, props.timelineEvent?.[key]);
}
</script>
<style scoped src="../styles/evidence-matrix.css"></style>
