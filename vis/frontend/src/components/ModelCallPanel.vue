<template>
  <section class="model-call-panel" aria-labelledby="model-call-panel-title">
    <header class="model-heading">
      <h2 id="model-call-panel-title"><svg class="model-title-art" width="190" height="57" viewBox="0 0 190 57" role="img" :aria-label="t('vue.modelCallPanel.modelCalls')">
        <text x="0" y="34.41">{{ t('vue.modelCallPanel.modelCalls') }}</text>
        <line x1="1.65" x2="174.4" y1="48.81" y2="48.81" />
      </svg></h2>
      <button class="model-fold" type="button" :aria-expanded="!folded" aria-controls="model-call-body" :title="folded ? t('vue.modelCallPanel.expandModelCalls') : t('vue.modelCallPanel.collapseModelCalls')" @click="folded = !folded">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path :d="folded ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
      </button>
    </header>
    <div v-show="!folded" id="model-call-body" class="model-body">
      <template v-if="context?.entityId">
        <h3>{{ context.title || t('vue.modelCallPanel.institution', { value1: context.entityId }) }}<span>{{ t('vue.modelCallPanel.periodization') }}</span></h3>
        <p v-if="context.ready === false" class="model-muted">{{ t('vue.modelCallPanel.loadingInstitutionHistory') }}</p>
        <p v-if="context.configured" class="model-muted">{{ t('vue.modelCallPanel.reviewedPeriods') }}</p>
        <div class="model-status" :class="`status-${displayStatus}`" role="status" aria-live="polite">
          <span class="status-dot" aria-hidden="true"></span>
          <span>{{ state.loading && !payload ? t('vue.modelCallPanel.loadingCallStatus') : label(modelCallStatusText(displayStatus)) }}</span>
          <span v-if="elapsedText" class="model-muted">{{ elapsedText }}</span>
          <span v-if="payload?.cached" class="model-muted">{{ t('vue.modelCallPanel.cached') }}</span>
        </div>
        <p v-if="progressText && displayStatus === 'pending'" class="model-muted">{{ progressText }}</p>
        <p v-if="state.error || state.actionError || callError" class="model-error" role="alert">{{ label(state.error || state.actionError || callError) }}</p>
        <div class="model-actions">
          <button type="button" :disabled="!canRetry" @click="monitor.retry()">{{ retryLabel }}</button>
          <button type="button" :disabled="state.loading" @click="monitor.refresh()">{{ t('vue.modelCallPanel.refresh') }}</button>
          <button type="button" :aria-expanded="open === 'prompt'" :disabled="!messages.length" @click="open = open === 'prompt' ? null : 'prompt'">{{ t('vue.modelCallPanel.promptButton') }}</button>
          <button type="button" :aria-expanded="open === 'answer'" :disabled="!selectedCall && !showCachedResult" @click="open = open === 'answer' ? null : 'answer'">{{ t('vue.modelCallPanel.answer') }}</button>
        </div>
        <label v-if="calls.length > 1" class="model-history">{{ t('vue.modelCallPanel.callHistory') }}
          <select v-model="selectedId" :aria-label="t('vue.modelCallPanel.selectAModelCall')">
            <option v-for="call in calls" :key="call.id" :value="String(call.id)">{{ callTime(call.startedAt) }} · {{ label(modelCallStatusText(call.status)) }}{{ call.historical ? t('vue.modelCallPanel.earlierData') : '' }}</option>
          </select>
        </label>
        <p v-else-if="selectedCall?.startedAt" class="model-muted">{{ callTime(selectedCall.startedAt) }}<template v-if="selectedCall.historical"> {{ t('vue.modelCallPanel.earlierDataVersion') }}</template></p>
        <p v-if="!calls.length && payload?.hasResult" class="model-muted">{{ t('vue.modelCallPanel.aCachedResultExistsTheOriginalPromptAnd') }}<template v-if="payload.cachedResult">{{ t('vue.modelCallPanel.viewTheCachedPeriods') }}</template></p>
        <div v-if="open === 'prompt'" class="model-inspector" tabindex="0" :aria-label="t('vue.modelCallPanel.modelPrompt')">
          <p class="inspect-note">{{ label(promptView.label) }}</p>
          <section v-for="(message, index) in messages" :key="index" class="model-message">
            <h4>{{ roleText(message.role) }}</h4><pre>{{ message.content }}</pre>
          </section>
        </div>
        <div v-else-if="open === 'answer'" class="model-inspector" tabindex="0" :aria-label="t('vue.modelCallPanel.rawModelResponse')">
          <p class="inspect-note">{{ showCachedResult ? t('vue.modelCallPanel.cachedPeriodsProcessedResult') : t('vue.modelCallPanel.rawModelOutput') }}</p>
          <pre v-if="showCachedResult">{{ cachedResultText }}</pre>
          <pre v-else-if="responseText">{{ responseText }}</pre>
          <p v-else class="model-muted">{{ selectedCall?.status === 'pending' ? t('vue.modelCallPanel.theModelHasYetToReturnAnAnswer') : t('vue.modelCallPanel.thisCallReturnedNoAnswer') }}</p>
          <p v-if="selectedCall?.error" class="model-error">{{ label(modelCallError(selectedCall.error)) }}</p>
        </div>
      </template>
    </div>
  </section>
</template>
<script setup>
import { t, label, locale } from '../text/dict.js';
/**
 * 模型辅助核验与沿革分期调用记录面板：展示提示词上下文、响应耗时、模型意见缓存及手动重跑入口。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { createModelCallMonitor, modelCallError, modelCallPrompt, modelCallStatusText } from "../state/services.js";
const props = defineProps({ context: { type: Object, default: null } });
const emit = defineEmits(['result']);
const state = ref({ payload: null, error: '', actionError: '', loading: false, retrying: false });
const folded = ref(false), open = ref(null), selectedId = ref('');
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 1000);
const monitor = createModelCallMonitor({ onState: value => { state.value = value; }, onResult: value => emit('result', value) });
watch(() => [props.context?.entityId, props.context?.configured, props.context?.ready, props.context?.version], () => {
  selectedId.value = ''; open.value = null; monitor.setContext(props.context);
}, { immediate: true });
onBeforeUnmount(() => { clearInterval(clock); monitor.stop(); });
const payload = computed(() => state.value.payload);
const calls = computed(() => payload.value?.calls || []);
watch(calls, (items, previous) => {
  const wasLatest = !selectedId.value || selectedId.value === String(previous?.[0]?.id);
  if (wasLatest || !items.some(call => String(call.id) === selectedId.value)) selectedId.value = items[0] ? String(items[0].id) : '';
});
const selectedCall = computed(() => calls.value.find(call => String(call.id) === selectedId.value) || null);
const latest = computed(() => calls.value.find(call => !call.historical) || calls.value[0]);
const displayStatus = computed(() => state.value.retrying || payload.value?.status === 'pending' ? 'pending'
  : state.value.actionError ? 'error' : payload.value?.status || (state.value.error ? 'error' : 'missing'));
const callError = computed(() => displayStatus.value === 'error' && latest.value?.error ? modelCallError(latest.value.error) : '');
const canRetry = computed(() => props.context?.entityId && props.context.ready !== false && !props.context.configured && !state.value.loading && !state.value.retrying && displayStatus.value !== 'pending');
const retryLabel = computed(() => state.value.retrying || displayStatus.value === 'pending' ? t('vue.modelCallPanel.analyzing') : displayStatus.value === 'error' ? t('vue.modelCallPanel.retry') : payload.value?.hasResult || calls.value.length ? t('vue.modelCallPanel.retry') : t('vue.modelCallPanel.analyze'));
const progressText = computed(() => {
  const progress = payload.value?.progress;
  if (!progress) return '';
  if (typeof progress === 'string') return label(progress);
  return label(progress.label || progress.message) || ({ waiting: t('vue.modelCallPanel.waiting'), model: t('vue.modelCallPanel.modelAnalyzing'), preparing: t('vue.modelCallPanel.preparingEvidence'), validating: t('vue.modelCallPanel.validatingResponse') })[progress.stage] || t('vue.modelCallPanel.processing');
});
/**
 * 将秒级或毫秒级时间戳及 ISO 日期字符串统一换算为毫秒时间戳。
 * @param {number|string} value 原始时间值
 * @returns {number} 毫秒级时间戳
 */
const toMillis = value => typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
const elapsedText = computed(() => {
  const call = latest.value;
  if (!call) return '';
  const start = toMillis(call.startedAt);
  const elapsed = call.status === 'pending' && Number.isFinite(start) ? now.value - start : call.elapsedMs;
  return Number.isFinite(elapsed) ? t('vue.modelCallPanel.elapsed', { seconds: (Math.max(0, elapsed) / 1000).toFixed(1) }) : '';
});
const promptView = computed(() => modelCallPrompt(selectedCall.value, payload.value?.preparedMessages || []));
const messages = computed(() => promptView.value.messages);
const responseText = computed(() => typeof selectedCall.value?.responseText === 'string' ? selectedCall.value.responseText : selectedCall.value?.responseText == null ? '' : JSON.stringify(selectedCall.value.responseText, null, 2));
const showCachedResult = computed(() => !calls.value.length && payload.value?.cachedResult != null);
const cachedResultText = computed(() => showCachedResult.value ? JSON.stringify(payload.value.cachedResult, null, 2) : '');
/**
 * 将模型调用时间戳格式化为中文 `MM-DD HH:mm:ss` 字符串。
 * @param {number|string} value 原始时间值
 * @returns {string} 格式化后的时间字符串
 */
const callTime = value => {
  const stamp = toMillis(value);
  return Number.isFinite(stamp) ? new Date(stamp).toLocaleString(locale.value, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : t('vue.modelCallPanel.unknownTime');
};
/**
 * 将对话消息角色（`system` / `user` / `assistant`）映射为中文展示名称。
 * @param {string} role 消息角色标识
 * @returns {string} 中文角色名
 */
const roleLabels = { system: 'vue.modelCallPanel.systemRole', user: 'vue.modelCallPanel.userRole', assistant: 'vue.modelCallPanel.assistantRole' };
const roleText = role => roleLabels[role] ? t(roleLabels[role]) : role;
</script>
<style scoped>
.model-call-panel { flex: 0 1 auto; min-height: 57px; max-height: min(43%, 430px); display: flex; flex-direction: column; color: #563905; font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, "Songti SC", serif; }
.model-heading { flex: none; position: relative; margin: 0 7.27px; }
h2 { margin: 0; line-height: 0; }
.model-title-art { display: block; overflow: visible; }
.model-title-art text { fill: #563905; font: 400 20.049px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.model-title-art line { stroke: #351704; stroke-width: .82; }
.model-fold { position: absolute; top: 20px; left: 84px; width: 20px; height: 20px; padding: 0; display: grid; place-items: center; }
.model-body { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 12px 10px; scrollbar-width: thin; scrollbar-color: #b7aa91 transparent; }
h3 { font: 17px/1.5 FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, "Songti SC", serif; margin: 0 0 5px; overflow-wrap: anywhere; }
h3 span { color: #918069; font-size: 12px; margin-left: 8px; white-space: nowrap; }
p { margin: 4px 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.model-status { display: flex; flex-wrap: wrap; gap: 5px 8px; align-items: center; font-size: 13px; line-height: 1.6; }
.status-dot { width: 5px; height: 5px; border-radius: 50%; background: #918069; flex: none; }
.status-ready .status-dot { background: #59704b; }
.status-error .status-dot { background: #a0432e; }
.status-pending .status-dot { background: #896137; }
.model-muted { color: #918069; }
.model-error { color: #a0432e; }
button, select { color: #563905; font: inherit; background: transparent; border: 1px solid #b7aa91; border-radius: 0; }
button { cursor: pointer; padding: 3px 9px; font-size: 12px; line-height: 1.5; }
button:not(.model-fold):hover:not(:disabled), button:not(.model-fold)[aria-expanded="true"] { background: #eae4d8; }
button:disabled { opacity: .48; cursor: default; }
button:focus-visible, select:focus-visible, .model-inspector:focus-visible { outline: 1px solid #896137; outline-offset: 2px; }
.model-fold { border: 0; color: #918069; background: transparent; }
.model-fold:hover { color: #351704; }
.model-actions { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; margin: 8px 0; }
.model-actions button { min-width: 0; padding: 3px 2px; white-space: nowrap; }
.model-history { display: flex; flex-direction: column; gap: 4px; margin: 8px 0; color: #918069; font-size: 12px; }
select { width: 100%; min-width: 0; padding: 3px 4px; font-size: 12px; }
.model-inspector { margin-top: 6px; padding: 7px 8px; border-top: 1px solid #b7aa91; background: rgb(234 228 216 / 30%); max-height: 190px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.inspect-note { color: #918069; font-size: 11px; margin: 0 0 7px; }
h4 { font-size: 12px; font-weight: 400; margin: 7px 0 4px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font: 12px/1.65 "Songti SC", "STSong", serif; margin: 0; color: #563905; }
</style>
