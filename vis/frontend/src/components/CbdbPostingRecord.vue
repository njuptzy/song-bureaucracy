<template>
  <section class="cbdb-record" :aria-label="t('vue.cbdbPostingRecord.originalCbdbAppointmentRecord')">
    <div class="record-heading">
      <h3>{{ pick.person }} · {{ pick.office }}</h3>
      <button v-if="canReturn" type="button" class="record-back" @click="emit('close')">{{ t('vue.cbdbPostingRecord.backToTheDictionaryEntry') }}</button>
    </div>
    <p v-if="state === 'loading'" class="record-muted">{{ t('vue.cbdbPostingRecord.loadingTheOriginalRecord') }}</p>
    <p v-else-if="state === 'error'" class="record-muted">{{ t('vue.cbdbPostingRecord.couldNotLoadTheOriginalRecord') }}</p>
    <template v-else-if="data">
      <p v-if="data.remark" class="record-remark">{{ data.remark }}</p>
      <table>
        <caption>{{ data.table }}</caption>
        <tbody>
          <tr v-for="field in data.fields" :key="field.column">
            <th scope="row"><code>{{ field.column }}</code><span>{{ field.label }}</span></th>
            <td><span class="record-value">{{ field.value }}</span><span v-if="field.meaning" class="record-meaning">{{ field.meaning }}</span></td>
          </tr>
          <tr v-for="place in data.places" :key="`addr-${place.value}`">
            <th scope="row"><code>c_addr_id</code><span>{{ t('vue.cbdbPostingRecord.postingLocationsPostedToAddrData') }}</span></th>
            <td><span class="record-value">{{ place.value }}</span><span v-if="place.meaning" class="record-meaning">{{ place.meaning }}</span></td>
          </tr>
        </tbody>
      </table>
      <p class="record-source">——{{ data.source }}</p>
    </template>
  </section>
</template>
<script setup>
import { t } from '../text/dict.js';
/**
 * CBDB 单条任官原始记录详情卡片：按 `postingId` 与 `officeId` 拉取并展示人物传记、职官、纪年与亲属关联原始字段。
 */
import { ref, watch } from 'vue';
// pick：{ postingId, officeId, person, office }，来自右栏任官记录的点选
const props = defineProps({ pick: { type: Object, required: true }, canReturn: { type: Boolean, default: false } });
const emit = defineEmits(['close']);
const state = ref('loading'), data = ref(null);
watch(() => [props.pick.postingId, props.pick.officeId], ([postingId, officeId]) => {
  state.value = 'loading';
  data.value = null;
  fetch(`/api/cbdb/posting/${postingId}/${officeId}`, { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((payload) => {
      if (props.pick.postingId !== postingId || props.pick.officeId !== officeId) return;
      data.value = payload;
      state.value = 'loaded';
    })
    .catch(() => { state.value = 'error'; });
}, { immediate: true });
</script>
<style scoped>
.cbdb-record { flex: 1; min-height: 0; overflow: auto; padding: 8px 12px 16px; color: var(--ink, #402b1d); font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; }
.record-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
h3 { margin: 0 0 8px; font: 400 18px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.record-back { flex: none; padding: 0; border: 0; background: transparent; color: #918069; font: inherit; font-size: 12px; cursor: pointer; }
.record-back:hover { color: #351704; }
.record-muted { margin: 0; font-size: 13px; line-height: 1.8; color: var(--taupe, #786657); }
table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 1.6; }
caption { text-align: left; padding: 0 0 4px; font: 11px/1.6 "Helvetica Neue", Arial, sans-serif; letter-spacing: .04em; color: #918069; }
tr { border-top: 1px dotted rgba(145, 128, 105, .35); }
th { width: 34%; padding: 3px 8px 3px 0; text-align: left; font-weight: 400; vertical-align: baseline; color: var(--taupe, #786657); }
th code { display: block; font: 11px/1.5 Menlo, "SF Mono", monospace; color: #918069; }
th span { font-size: 12.5px; }
td { padding: 3px 0; vertical-align: baseline; overflow-wrap: anywhere; }
.record-value { font-variant-numeric: tabular-nums; }
.record-meaning { margin-left: 8px; color: #624828; }
.record-remark { margin: 0 0 8px; padding: 4px 8px; font-size: 13px; line-height: 1.7; color: #624828; background: rgba(145, 128, 105, .10); }
.record-source { margin: 10px 0 0; font-size: 12px; line-height: 1.7; color: var(--taupe, #786657); }
</style>
