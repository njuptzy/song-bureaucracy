<template>
  <section v-if="entity" class="entity-actions" :aria-label="t('vue.entityActions.entityActions')" @keydown.esc.stop="close">
    <header><strong>{{ entity.title }}</strong><details ref="menu"><summary :aria-label="t('vue.entityActions.moreActionsFor', { value1: entity.title })" :title="t('vue.entityActions.moreActions')"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><circle cx="3" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="13" cy="8" r="1"/></svg></summary><button type="button" :disabled="busy || locked" @click="prepare">{{ t('vue.entityActions.deleteEntity') }}</button></details></header>
    <div v-if="opened" class="delete-review" aria-live="polite">
      <h3>{{ t('vue.entityActions.deleteEntity2', { value1: entity.title }) }}</h3>
      <p v-if="loading">{{ t('vue.entityActions.checkingWhichRecordsAreAffected') }}</p>
      <template v-else-if="preview">
        <dl><template v-for="item in counts" :key="item.key"><dt>{{ label(item.label) }}</dt><dd>{{ item.count }}</dd></template></dl>
        <label>{{ t('vue.entityActions.reasonForDeletionOptional') }}<textarea v-model="reason" rows="2" :placeholder="t('vue.entityActions.explainWhyThisEntityShouldBeDeleted')" /></label>
        <label>{{ t('vue.entityActions.sourceReferenceOptional') }}<input v-model="citation" :placeholder="t('vue.entityActions.bookTitleEntryOrSourceMaterial')" /></label>
        <label>{{ t('vue.entityActions.originalSourceTextOptional') }}<textarea v-model="quotation" rows="3" :placeholder="t('vue.entityActions.keepTheSourceTextThatSupportsThisRevision')" /></label>
        <footer><button type="button" :disabled="busy" @click="close">{{ t('vue.entityActions.cancel') }}</button><button type="button" class="confirm" :disabled="busy || locked" @click="confirm">{{ busy ? t('vue.entityActions.processing') : t('vue.entityActions.addDeletionToDraft') }}</button></footer>
      </template>
      <p v-if="localError || error" class="error" role="alert">{{ localError || error }}</p>
    </div>
  </section>
</template>
<script setup>
import { t, label } from '../text/dict.js';
/**
 * 实体级修订操作组件：提供删除实体的级联影响预览（关联关系、时间点、引用计数）与理由确认提交。
 */
import { computed, ref, watch } from 'vue';
import { revisionRequest } from "../state/services.js";
const props = defineProps({ entity: { type: Object, default: null }, busy: Boolean, locked: Boolean, error: { type: String, default: '' } });
const emit = defineEmits(['delete']);
const menu = ref(null), opened = ref(false), loading = ref(false), preview = ref(null), localError = ref('');
const reason = ref(''), citation = ref(''), quotation = ref('');
let requestVersion = 0;
const names = {
  Timepoints: '时间点',
  Relationships: '关系',
  AtomicOperations: '演变算子',
  Events: '历史事件',
  EntityAliases: '实体别称',
  DutyAssignments: '职事归属',
  DutyEvolutions: '职事演变',
  Citations: '引用',
  DataConflicts: '史料冲突',
  NormalizedTimes: '标准化时间',
};
const counts = computed(() => Object.entries(names).map(([key,label]) => ({key,label,count:preview.value?.counts?.[key] || 0})).filter(x=>x.count || ['Timepoints','Relationships','Citations'].includes(x.key)));
/**
 * 关闭实体删除确认面板并取消未完成的级联预览请求。
 */
function close() { requestVersion++; opened.value=false; loading.value=false; preview.value=null; if(menu.value)menu.value.open=false; }
watch(() => props.entity?.id, () => { close(); reason.value=''; citation.value=''; quotation.value=''; localError.value=''; });
/**
 * 向修订服务请求删除当前实体的级联影响预览数据。
 */
async function prepare() {
  if(menu.value)menu.value.open=false;
  opened.value=true; loading.value=true; localError.value=''; preview.value=null;
  const version=++requestVersion, id=props.entity.id;
  try {
    const result=await revisionRequest(`/api/revisions/entities/${encodeURIComponent(id)}/delete-preview`);
    if(version!==requestVersion)return;
    preview.value=result; quotation.value=result.entity?.quotation || props.entity.quotation || '';
  } catch(e) { if(version===requestVersion)localError.value=e.message; }
  finally { if(version===requestVersion)loading.value=false; }
}
/**
 * 校验预览一致性后向父组件派发删除实体的修订草稿操作。
 */
function confirm() {
  if(props.busy || props.locked || !preview.value || String(preview.value.entity.id)!==String(props.entity.id))return;
  emit('delete',{label:`删除实体：${props.entity.title}`,reason:reason.value.trim(),operations:[{action:'delete',target_table:'Entities',target_id:props.entity.id}],evidence:[{mode:'new',citation:citation.value.trim(),quotation:quotation.value.trim(),note:reason.value.trim()}]});
}
</script>
<style scoped>
.entity-actions { flex:none; margin:8px 10px; color:#563905; font:14px/1.6 FZQINGKBYSS-M--GB1-0,"Songti SC",serif; border-bottom:1px solid rgb(145 128 105 / 35%); padding-bottom:8px; }
header { display:flex; align-items:center; gap:8px; justify-content:space-between; } strong { font-size:17px; font-weight:400; overflow-wrap:anywhere; }
details { position:relative; flex:none; } summary { cursor:pointer; list-style:none; display:flex; align-items:center; justify-content:center; width:24px; height:24px; padding:0; color:#918069; border-radius:0; } summary::-webkit-details-marker { display:none; }
details > button { position:absolute; z-index:5; right:0; top:100%; white-space:nowrap; background:#f4efe5; border:1px solid #cdbda8; padding:3px 9px; border-radius:0; font-size:13px; box-shadow:none; }
button,input,textarea { font:inherit; color:inherit; } button { cursor:pointer; border:1px solid #cdbda8; background:transparent; padding:3px 8px; border-radius:3px; } button:hover,summary:hover { background:#eae4d8; color:#351704; } button:disabled { opacity:.45; cursor:default; }
button:focus-visible,summary:focus-visible { outline:1px solid #896137; outline-offset:2px; }
h3 { margin:10px 0 4px; font-size:15px; font-weight:400; } p { margin:5px 0; font-size:13px; } dl { display:grid; grid-template-columns:1fr auto; gap:1px 10px; margin:8px 0; } dd { margin:0; font-variant-numeric:tabular-nums; }
label { display:block; margin-top:6px; font-size:12px; } input,textarea { display:block; width:100%; box-sizing:border-box; border:1px solid #cdbda8; background:rgb(255 255 255 / 20%); padding:4px 6px; border-radius:3px; resize:vertical; }
.hint { color:#918069; font-size:12px; } footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:6px; margin-top:8px; } .confirm,.error { color:#9a493b; }
</style>
