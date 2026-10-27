<template>
  <form class="relation-editor" @submit.prevent="save">
    <div v-if="!create" class="editor-actions"><button type="button" :class="{ active: action === 'update' }" :disabled="busy" @click="action = 'update'">修改关系</button><button type="button" :class="{ active: action === 'delete' }" :disabled="busy" @click="action = 'delete'">删除关系</button></div>
    <label v-if="create">关系类型<select v-model="form.relation_type" :disabled="busy" @change="resetEndpoints"><option>上下级机构</option><option>编制隶属</option><option>前后演变</option></select></label>
    <button v-if="create && kind !== '编制隶属'" type="button" :disabled="busy || !owners.subject_id || !owners.object_id" @click="swapEndpoints">交换方向</button>
    <p v-if="!create" class="editor-type">{{ relation.relation_type }} · #{{ relation.id }}</p>
    <template v-if="action === 'update'">
      <label v-for="endpoint in endpoints" :key="endpoint.key">{{ endpoint.label }}
        <input v-model="entityQueries[endpoint.key]" type="search" :disabled="busy" :aria-label="`搜索${endpoint.key === 'subject_id' ? '来源' : '目标'}实体`" placeholder="搜索当前图中的实体" />
        <select v-model="owners[endpoint.key]" :disabled="busy" @change="chooseOwner(endpoint.key)"><option value="">选择实体</option><option v-if="owners[endpoint.key] && !filteredEntitiesFor(endpoint.key).some(entity => String(entity.id) === owners[endpoint.key])" :value="owners[endpoint.key]" hidden>{{ selectedEntityTitle(endpoint.key) }}</option><option v-if="!filteredEntitiesFor(endpoint.key).length" disabled>无匹配实体</option><option v-for="entity in filteredEntitiesFor(endpoint.key)" :key="entity.id" :value="String(entity.id)">{{ entity.title }}</option></select>
        <select v-model="form[endpoint.key]" :disabled="busy"><option value="">选择时间点</option><option v-if="create" value="__new__">＋ 新建时间点</option><option v-for="point in pointsFor(endpoint.key)" :key="point.id" :value="point.id">{{ point.label }}</option></select>
        <template v-if="create && form[endpoint.key] === '__new__'">
          <input v-model="newPoints[endpoint.key].time" :disabled="busy" aria-label="新时间点纪年" placeholder="纪年，如元丰三年、宋初" required />
        </template>
      </label>
      <details v-if="kind === '编制隶属'" :open="!create" class="optional-fields"><summary>编制补充（选填）</summary><label>员额<input v-model="form.staff_quota" :disabled="busy" placeholder="未载留空，保留原文数量" /></label><label>人员类型<input v-model="form.staff_type" :disabled="busy" placeholder="官、吏等原有分类" /></label></details>
    </template>
    <p v-else class="editor-note">提交后移除此关系及其引用；修订历史保留修改前记录，可在历史中恢复。实体和时间点不会删除。</p>
    <label v-if="!create">修改理由<textarea v-model="reason" :disabled="busy" rows="2" :placeholder="create ? '说明添加依据' : '说明为何调整或删除这条关系'" required /></label>
    <label v-if="!create">原文依据<select v-model="proofMode" :disabled="busy"><option v-if="citations.length" value="existing">使用本条关系已有引文</option><option value="new">补充史料依据</option></select></label>
    <template v-if="proofMode === 'existing'"><label>选择引文<select v-model="citationId" :disabled="busy"><option v-for="citation in citations" :key="citation.id" :value="citation.id">{{ citation.citation || '出处未载' }} · {{ citation.quotation || '引文未载' }}</option></select></label><p class="editor-quotation">{{ selectedCitation?.quotation }}</p></template>
    <component :is="create ? 'details' : 'div'" v-else class="optional-fields"><summary v-if="create">补充依据（选填）</summary><label>出处<input v-model="newCitation" :disabled="busy" placeholder="书名、卷次与页码" /></label><label>逐字引文<textarea v-model="newQuotation" :disabled="busy" rows="3" /></label></component>
    <p v-if="error" class="editor-error" role="alert">{{ error }}</p>
    <div class="editor-actions"><button type="submit" :disabled="busy">{{ busy ? '正在保存…' : '加入草稿' }}</button><button type="button" :disabled="busy" @click="$emit('cancel')">取消</button></div>
  </form>
</template>
<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { buildRelationCreate, buildRelationEdit, relationEndpointOptions, relationCreateSelection } from '../utils/relation_edit.js';
const props = defineProps({ relation: { type: Object, required: true }, data: { type: Object, required: true }, busy: Boolean, create: Boolean, initialEntityId: { type: [Number, String], default: null }, initialEntityIds: { type: Array, default: () => [] }, candidateEntityIds: { type: Array, default: () => [] } });
const emit = defineEmits(['save', 'cancel']);
const action = ref('update'), reason = ref(''), error = ref('');
const form = reactive({ subject_id: '', object_id: '', staff_quota: '', staff_type: '', relation_type: '上下级机构' });
const newPoints = reactive({ subject_id: {time:'',event:''}, object_id: {time:'',event:''} });
const entityQueries = reactive({subject_id:'',object_id:''});
const candidateIds = computed(() => new Set(props.candidateEntityIds.map(String)));
const scopedEntities = computed(() => (props.data.entities || []).filter(entity => candidateIds.value.has(String(entity.id))));
const owners = reactive({ subject_id: '', object_id: '' });
const proofMode = ref('existing'), citationId = ref(''), newCitation = ref(''), newQuotation = ref('');
const endpoints = [{ key: 'subject_id', label: '来源实体与时间点' }, { key: 'object_id', label: '目标实体与时间点' }];
const selectionIds = computed(() => props.initialEntityIds.length ? props.initialEntityIds : [props.initialEntityId]);
const kind = computed(() => props.create ? form.relation_type : props.relation.relation_type);
const points = computed(() => relationEndpointOptions(props.data).filter(point => !props.create || !['deleted', 'before'].includes(point._revision_status)));
const pointsByOwner = computed(() => {
  const owners = new Map();
  for (const point of points.value) {
    const key = String(point.entityId);
    if (!owners.has(key)) owners.set(key, []);
    owners.get(key).push(point);
  }
  return owners;
});
const entityIdsWithPoints = computed(() => new Set(pointsByOwner.value.keys()));
const originalSourceType = computed(() => points.value.find(point => String(point.id) === String(props.relation.subject_id))?.entityType);
const citations = computed(() => props.data.citations?.[`R${props.relation.id}`] || []);
const selectedCitation = computed(() => citations.value.find(item => String(item.id) === String(citationId.value)));
function entitiesFor(key) {
  const relationKind = kind.value;
  const type = relationKind === '上下级机构' ? '机构' : relationKind === '编制隶属' ? (key === 'subject_id' ? '机构' : '官职') : relationKind === '前后演变' ? (props.create ? (key === 'object_id' ? (props.data.entities || []).find(e => String(e.id) === owners.subject_id)?.type : null) : originalSourceType.value) : null;
  return scopedEntities.value.filter(entity => (!type || entity.type === type) && (props.create || entityIdsWithPoints.value.has(String(entity.id))));
}
function selectedEntityTitle(key) { return (props.data.entities || []).find(entity => String(entity.id) === owners[key])?.title || ''; }
function filteredEntitiesFor(key) {
  const query=entityQueries[key].trim().toLocaleLowerCase();
  return entitiesFor(key).filter(entity => !query || `${entity.title} ${entity.id}`.toLocaleLowerCase().includes(query));
}
function pointsFor(key) { return pointsByOwner.value.get(owners[key]) || []; }
function chooseOwner(key) { newPoints[key]={time:'',event:''}; form[key] = props.create ? '' : pointsFor(key)[0]?.id ?? ''; if (props.create && key === 'subject_id' && kind.value === '前后演变' && !entitiesFor('object_id').some(entity => String(entity.id) === owners.object_id)) { owners.object_id=''; form.object_id=''; } }
function swapEndpoints() {
  entityQueries.subject_id=''; entityQueries.object_id='';
  [owners.subject_id, owners.object_id] = [owners.object_id, owners.subject_id];
  [form.subject_id, form.object_id] = [form.object_id, form.subject_id];
  [newPoints.subject_id, newPoints.object_id] = [newPoints.object_id, newPoints.subject_id];
}
function resetEndpoints() {
  for (const key of ['subject_id','object_id']) { entityQueries[key]=''; owners[key]=''; form[key]=''; newPoints[key]={time:'',event:''}; }
  const selection=relationCreateSelection(props.data, selectionIds.value, kind.value);
  owners.subject_id=selection.subjectEntityId == null ? '' : String(selection.subjectEntityId);
  owners.object_id=selection.objectEntityId == null ? '' : String(selection.objectEntityId);
}
watch(() => [props.relation.id, props.create, selectionIds.value.join(',')], () => {
  action.value = 'update'; reason.value = ''; error.value = '';
  for (const key of ['subject_id', 'object_id', 'staff_quota', 'staff_type']) form[key] = props.relation[key] ?? '';
  for (const key of ['subject_id', 'object_id']) owners[key] = String(points.value.find(point => String(point.id) === String(form[key]))?.entityId ?? '');
  citationId.value = citations.value[0]?.id ?? '';
  proofMode.value = citations.value.length ? 'existing' : 'new'; newCitation.value = ''; newQuotation.value = '';
  if (props.create) {
    form.relation_type=relationCreateSelection(props.data, selectionIds.value).relation_type;
    proofMode.value='new'; resetEndpoints();
  }
}, { immediate: true });
function relationDescription() {
  const title = key => (props.data.entities || []).find(entity => String(entity.id) === owners[key])?.title || '';
  return `${kind.value}记载：${title('subject_id')} → ${title('object_id')}`;
}
function save() {
  error.value = '';
  try {
    if (action.value !== 'delete' && ['subject_id','object_id'].some(key => !candidateIds.value.has(owners[key]))) throw new Error('请选择当前图中的实体');
    if (props.create) { emit('save', buildRelationCreate({data: props.data, form, newTimepoints: Object.fromEntries(['subject_id','object_id'].filter(key => form[key] === '__new__').map(key => [key, {entity_id: owners[key], time: newPoints[key].time, event: relationDescription()}])), reason: `手动添加${kind.value}关系`, evidence: {mode:'new',citation:newCitation.value,quotation:newQuotation.value}})); return; }
    emit('save', buildRelationEdit({ relation: props.relation, data: props.data, action: action.value, form, reason: reason.value,
    evidence: proofMode.value === 'existing' ? { mode: 'existing', citation_id: citationId.value } : { mode: 'new', citation: newCitation.value, quotation: newQuotation.value } })); }
  catch (failure) { error.value = failure.message; }
}
</script>
<style scoped>
.relation-editor { margin: 7px 0; padding: 9px 8px; border: 1px solid #91806966; color: #563905; font: 13px/1.6 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
label { display: flex; flex-direction: column; gap: 3px; margin: 6px 0; min-width: 0; }
input, select, textarea { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid #91806966; border-radius: 2px; background: transparent; color: inherit; font: inherit; padding: 3px 5px; }
textarea { resize: vertical; }
p { margin: 5px 0; }
.editor-actions { display: flex; gap: 10px; flex-wrap: wrap; }
button { border: 0; border-bottom: 1px solid transparent; background: transparent; padding: 2px 0; color: #786657; font: inherit; cursor: pointer; }
button:hover, button.active { color: #351704; border-bottom-color: #918069; }
button:disabled { cursor: default; opacity: .5; }
button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 1px solid #896137; outline-offset: 1px; }
.optional-fields { margin: 6px 0; }
.optional-fields summary { cursor: pointer; color: #786657; }
.editor-type, .editor-note { color: #786657; font-size: 12px; }
.editor-quotation { white-space: pre-wrap; overflow-wrap: anywhere; }
.editor-error { color: #9d3d2c; }
</style>
