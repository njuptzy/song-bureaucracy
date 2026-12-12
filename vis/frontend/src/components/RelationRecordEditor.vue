<template>
  <form class="relation-editor" @submit.prevent="save">
    <div v-if="!create" class="editor-actions"><button type="button" :class="{ active: action === 'update' }" :disabled="busy" @click="action = 'update'">{{ t('vue.relationRecordEditor.editRelationship') }}</button><button type="button" :class="{ active: action === 'delete' }" :disabled="busy" @click="action = 'delete'">{{ t('vue.relationRecordEditor.deleteRelationship') }}</button></div>
    <label v-if="create">{{ t('vue.relationRecordEditor.relationshipType') }}<select v-model="form.relation_type" :disabled="busy" @change="resetEndpoints"><option value="上下级机构">{{ t('vue.relationRecordEditor.institutionalHierarchy') }}</option><option value="编制隶属">{{ t('vue.relationRecordEditor.staffingAffiliation') }}</option><option value="前后演变">{{ t('vue.relationRecordEditor.institutionalSuccession') }}</option><option value="兼管">{{ t('vue.relationRecordEditor.jointOversight') }}</option></select></label>
    <button v-if="create && kind !== '编制隶属'" type="button" :disabled="busy || !owners.subject_id || !owners.object_id" @click="swapEndpoints">{{ t('vue.relationRecordEditor.swapDirection') }}</button>
    <p v-if="!create" class="editor-type">
      {{ label(relation.relation_type) }} · #{{ relation.id }}
      <span v-if="dbFieldSummary" class="editor-db-fields">{{ dbFieldSummary }}</span>
    </p>
    <template v-if="action === 'update'">
      <div v-if="kind === '前后演变' || kind === '兼管'" class="change-type-field">
        <span>{{ t('vue.relationRecordEditor.changeSubtype') }}</span>
        <div class="change-chips">
          <span v-for="tok in selectedChangeTokens" :key="tok" class="change-chip" :class="{ warn: tok === '待核', muted: tok === '非变化' }">
            {{ label(tok) }}<button type="button" :disabled="busy" :title="t('vue.relationRecordEditor.remove', { value1: label(tok) })" @click="removeChangeToken(tok)">×</button>
          </span>
          <span v-if="!selectedChangeTokens.length" class="editor-note">{{ t('vue.relationRecordEditor.noSubtypeAssigned') }}<template v-if="!create && relation.relation_subtype">{{ t('vue.relationRecordEditor.previous', { value1: label(relation.relation_subtype) }) }}</template></span>
        </div>
        <select :value="''" :disabled="busy" :aria-label="t('vue.relationRecordEditor.addOrChangeSubtype')" @change="pickChangeToken($event)">
          <option value="">{{ t('vue.relationRecordEditor.addOrChangeSubtype2') }}</option>
          <optgroup v-for="group in CHANGE_GROUPS" :key="group.id" :label="label(group.label)">
            <option v-for="subtype in group.subtypes" :key="subtype" :value="subtype">{{ subtypeOptionLabel(subtype) }}</option>
          </optgroup>
          <optgroup :label="t('vue.relationRecordEditor.statusAndReset')">
            <option value="非变化">{{ t('vue.relationRecordEditor.noChangeExcludedFromEvolution') }}</option>
            <option value="待核">{{ t('vue.relationRecordEditor.needsReviewTentative') }}</option>
            <option value="__clear__">{{ t('vue.relationRecordEditor.clearSubtype') }}</option>
          </optgroup>
        </select>
        <p class="editor-note">{{ t('vue.relationRecordEditor.assignedCategory', { value1: label(derivedChangeGroup) || t('vue.entityRelationsPanel.noValue') }) }}</p>
        <p v-if="changeConflict" class="editor-error">{{ label(changeConflict.message) }}</p>
        <label>{{ t('vue.relationRecordEditor.reviewStatus') }}
          <select v-model="form.change_review_status" :disabled="busy">
            <option v-for="opt in CHANGE_REVIEW_STATUS_OPTIONS" :key="opt.value" :value="opt.value">{{ label(opt.label) }}</option>
          </select>
        </label>
      </div>
      <div v-for="endpoint in endpoints" :key="endpoint.key" class="endpoint-field"><span>{{ label(endpoint.label) }}</span>
        <details class="entity-picker" @keydown.esc.prevent="$event.currentTarget.open = false">
          <summary :aria-label="t('vue.relationRecordEditor.selectEntity', { value1: endpoint.key === 'subject_id' ? t('vue.relationRecordEditor.sourceEndpoint') : t('vue.relationRecordEditor.targetEndpoint') })">{{ selectedEntityTitle(endpoint.key) || t('vue.relationRecordEditor.selectEntity2') }}<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></summary>
          <input v-model="entityQueries[endpoint.key]" type="search" :disabled="busy" :aria-label="t('vue.relationRecordEditor.searchForEntity', { value1: endpoint.key === 'subject_id' ? t('vue.relationRecordEditor.sourceEndpoint') : t('vue.relationRecordEditor.targetEndpoint') })" :placeholder="t('vue.relationRecordEditor.searchByNameOrId')" />
          <div class="entity-options">
            <button v-for="entity in filteredEntitiesFor(endpoint.key)" :key="entity.id" type="button" :disabled="busy" :class="{active:String(entity.id) === owners[endpoint.key]}" @click="selectEntity(endpoint.key, entity.id, $event)">{{ entity.title }}</button>
            <p v-if="!filteredEntitiesFor(endpoint.key).length" class="editor-note">{{ t('vue.relationRecordEditor.noMatchingEntity') }}</p>
          </div>
        </details>
        <select v-model="form[endpoint.key]" :disabled="busy"><option value="">{{ t('vue.relationRecordEditor.selectTimepoint') }}</option><option v-if="create" value="__new__">{{ t('vue.relationRecordEditor.newTimepoint') }}</option><option v-for="point in pointsFor(endpoint.key)" :key="point.id" :value="point.id">{{ point.label }}</option></select>
        <template v-if="create && form[endpoint.key] === '__new__'">
          <input v-model="newPoints[endpoint.key].time" :disabled="busy" :aria-label="t('vue.relationRecordEditor.dateForNewTimepoint')" :placeholder="t('vue.relationRecordEditor.dateEGThirdYearOfYuanfengOr')" required />
          <div class="point-types">
            <label>{{ t('vue.relationRecordEditor.eventType') }}<select v-model="newPoints[endpoint.key].event_type" :disabled="busy"><option v-for="item in EVENT_TYPE_OPTIONS" :key="item.value" :value="item.value">{{ label(item.label) }}</option></select></label>
            <label>{{ t('vue.relationRecordEditor.institutionStatus') }}<select v-model="newPoints[endpoint.key].lifecycle_effect" :disabled="busy"><option v-for="item in LIFECYCLE_EFFECT_OPTIONS" :key="item.value" :value="item.value">{{ label(item.label) }}</option></select></label>
          </div>
        </template>
      </div>
      <details v-if="kind === '编制隶属'" :open="!create" class="optional-fields"><summary>{{ t('vue.relationRecordEditor.staffingDetailsOptional') }}</summary><label>{{ t('vue.relationRecordEditor.quota') }}<input v-model="form.staff_quota" :disabled="busy" :placeholder="t('vue.relationRecordEditor.leaveBlankIfUnrecordedAndKeepTheOriginal')" /></label><label>{{ t('vue.relationRecordEditor.personnelType') }}<input v-model="form.staff_type" :disabled="busy" :placeholder="t('vue.relationRecordEditor.originalCategoriesSuchAsOfficialsOrClerks')" /></label></details>
    </template>
    <p v-else class="editor-note">{{ t('vue.relationRecordEditor.committingRemovesThisRelationshipAndItsCitationsEarlier') }}</p>
    <label v-if="!create">{{ t('vue.hierarchyRelationEditor.reasonForRevisionOptional') }}<textarea v-model="reason" :disabled="busy" rows="2" :placeholder="t('vue.relationRecordEditor.optional')" /></label>
    <label v-if="!create">{{ t('vue.entityActions.originalSourceTextOptional') }}<select v-model="proofMode" :disabled="busy"><option value="none">{{ t('vue.relationRecordEditor.noEvidenceAttached') }}</option><option v-if="citations.length" value="existing">{{ t('vue.relationRecordEditor.useThisRelationshipsExistingQuotation') }}</option><option value="new">{{ t('vue.relationRecordEditor.addSourceEvidence') }}</option></select></label>
    <template v-if="proofMode === 'existing'"><label>{{ t('vue.relationRecordEditor.selectQuotation') }}<select v-model="citationId" :disabled="busy"><option v-for="citation in citations" :key="citation.id" :value="citation.id">{{ citation.citation || t('vue.relationRecordEditor.sourceUnrecorded') }} · {{ citation.quotation || t('vue.relationRecordEditor.quotationUnrecorded') }}</option></select></label><p class="editor-quotation">{{ selectedCitation?.quotation }}</p></template>
    <component :is="create ? 'details' : 'div'" v-else-if="create || proofMode === 'new'" class="optional-fields"><summary v-if="create">{{ t('vue.relationRecordEditor.additionalEvidenceOptional') }}</summary><label>{{ t('vue.hierarchyRelationEditor.source') }}<input v-model="newCitation" :disabled="busy" :placeholder="t('vue.relationRecordEditor.bookTitleVolumeAndPage')" /></label><label>{{ t('vue.relationRecordEditor.verbatimQuotation') }}<textarea v-model="newQuotation" :disabled="busy" rows="3" /></label></component>
    <p v-if="error" class="editor-error" role="alert">{{ error }}</p>
    <div class="editor-actions"><button type="submit" :disabled="busy">{{ busy ? t('vue.relationRecordEditor.saving') : t('vue.relationRecordEditor.addToDraft') }}</button><button type="button" :disabled="busy" @click="$emit('cancel')">{{ t('vue.entityActions.cancel') }}</button></div>
  </form>
</template>
<script setup>
import { t, label } from '../text/dict.js';
/**
 * 关系记录内联编辑表单组件：支持新建、修改或删除机构上下级、编制归属及前后演变关系，并维护两端时间点与引文出处。
 */
import { computed, reactive, ref, watch } from 'vue';
import {
  CHANGE_REVIEW_STATUS_OPTIONS,
  EVENT_TYPE_OPTIONS,
  LIFECYCLE_EFFECT_OPTIONS,
  buildRelationCreate,
  buildRelationEdit,
  endpointDefaultsForChangeType,
  relationCreateSelection,
  relationEndpointOptions,
} from "../domain/relation.js";
import {
  CHANGE_GROUPS,
  deriveChangeGroup,
  detectChangeTypeConflict,
  splitChangeTypes,
} from "../../../shared/change_taxonomy.js";
const props = defineProps({ relation: { type: Object, required: true }, data: { type: Object, required: true }, busy: Boolean, create: Boolean, initialEntityId: { type: [Number, String], default: null }, initialEntityIds: { type: Array, default: () => [] }, candidateEntityIds: { type: Array, default: () => [] } });
const emit = defineEmits(['save', 'cancel']);
const action = ref('update'), reason = ref(''), error = ref('');
const V2_SUBTYPE_META = {
  '设置': 'A1 · Add · #1',
  '始置': 'A1 · Add · #1',
  '复置': 'A1 · Add · #1',
  '罢废': 'A1 · Remove · #2',
  '废止': 'A1 · Remove · #2',
  '改置': 'A2 · Transform · E_T · #3',
  '机构改置': 'A2 · Transform · E_T · #3',
  '分出独立机构': 'A2 · Transform · E_T · #4',
  '整体拆分为新机构': 'A2 · Transform · E_T · #5',
  '职位分拆': 'A2 · Transform · E_T · #6',
  '并入既有机构': 'A2 · Transform · E_T · #7',
  '合成新机构': 'A2 · Transform · E_T · #8',
  '职位合并': 'A2 · Transform · E_T · #9',
  '划为下属': 'B1 · Attach · E_H · #10',
  '转为独立': 'B1 · Detach · E_H · #11',
  '改隶': 'B1 · Attach/Detach · E_H · #12',
  '兼管': 'B1 · Attach · E_H · #13',
  '机构兼管': 'B1 · Attach · E_H · #13',
  '多头统属': 'B1 · Attach · E_H · #13',
  '多头统属／兼管': 'B1 · Attach · E_H · #13',
  '机构职事增减': 'C1 · Assign/Revoke · E_D · #14',
  '职事移交': 'C1 · Revoke/Assign · E_D · #15',
  '机构职事移交': 'C1 · Revoke/Assign · E_D · #15',
  '机构职事移交与共掌': 'C1 · Revoke/Assign · E_D · #15',
  '官职职事增减': 'C1 · Assign/Revoke · E_D · #16',
  '官职职事移交': 'C1 · Revoke/Assign · E_D · #17',
  '官职职事移交与共掌': 'C1 · Revoke/Assign · E_D · #17',
  '增置职位': 'C1 · Assign · E_S · #18',
  '职位增设': 'C1 · Assign · E_S · #18',
  '省罢职位': 'C1 · Revoke · E_S · #19',
  '职位裁撤': 'C1 · Revoke · E_S · #19',
  '官职兼领与复专': 'C1 · Assign/Revoke · E_S · #20',
  '官职归属变更': 'C1 · Revoke/Assign · E_S · #21',
  '机构改名': 'D1 · UpdateAttr(name) · E_T · #22',
  '改名': 'D1 · UpdateAttr(name) · E_T · #22',
  '官职改称': 'D1 · UpdateAttr(name) · E_T · #23',
  '官职改名': 'D1 · UpdateAttr(name) · E_T · #23',
  '员额增减': 'D1 · UpdateAttr(quota) · E_S · #24',
  '官职品级与性质类别变更': 'D1 · UpdateAttr(grade/type) · #25',
};
function subtypeOptionLabel(subtype) {
  const meta = V2_SUBTYPE_META[subtype];
  return meta ? `${label(subtype)} [${meta}]` : label(subtype);
}
const dbFieldSummary = computed(() => {
  const r = props.relation || {};
  const parts = [];
  if (r.edge_action) parts.push(`edge_action=${r.edge_action}`);
  if (r.control_mode) parts.push(`control_mode=${r.control_mode}`);
  if (r.axis) parts.push(`axis=${r.axis}`);
  if (r.op) parts.push(`op=${r.op}`);
  if (r.edge_kind) parts.push(`edge_kind=${r.edge_kind}`);
  if (r.subtype_code != null) parts.push(`subtype_code=${r.subtype_code}`);
  if (r.quota_scope) parts.push(`quota_scope=${r.quota_scope}`);
  return parts.join(' · ');
});
const form = reactive({ subject_id: '', object_id: '', staff_quota: '', staff_type: '', relation_type: '上下级机构', change_type: '', change_review_status: '' });
const selectedChangeTokens = computed(() => splitChangeTypes(form.change_type));
const derivedChangeGroup = computed(() => deriveChangeGroup(selectedChangeTokens.value, { fallbackGroup: props.relation?.change_group || '' }));
const changeConflict = computed(() => detectChangeTypeConflict(selectedChangeTokens.value));
// 新建端点时间点：纪年之外，事件类型与机构状态按变化细类带出默认值，可再改
/**
 * 按变化细类默认语义生成空白端点时间点表单对象。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @returns {object} 新建时间点初始表单值
 */
const blankPoint = key => ({ time: '', event: '', ...endpointDefaultsForChangeType(form.change_type, key) });
const newPoints = reactive({ subject_id: blankPoint('subject_id'), object_id: blankPoint('object_id') });
/**
 * 当变化细类变更时同步刷新主体端与客体端新建时间点的默认事件/存废属性。
 */
function applyChangeTypeDefaults() { for (const key of ['subject_id', 'object_id']) Object.assign(newPoints[key], endpointDefaultsForChangeType(form.change_type, key)); }
function pickChangeToken(event) {
  const picked = event.target.value;
  event.target.value = '';
  if (!picked) return;
  if (picked === '__clear__') {
    form.change_type = '';
    form.change_review_status = '';
  } else if (picked === '非变化' || picked === '待核') {
    form.change_type = picked;
    form.change_review_status = picked;
  } else {
    const base = selectedChangeTokens.value.filter(item => !['非变化', '类外', '待核', '未细分'].includes(item));
    if (!base.includes(picked)) base.push(picked);
    form.change_type = base.join('、');
    form.change_review_status = '已归类';
  }
  applyChangeTypeDefaults();
}
function removeChangeToken(token) {
  const next = selectedChangeTokens.value.filter(item => item !== token);
  form.change_type = next.join('、');
  if (!next.length) form.change_review_status = '';
  else if (next.every(item => item === '非变化' || item === '类外')) form.change_review_status = '非变化';
  else if (next.some(item => item === '待核' || item === '未细分')) form.change_review_status = '待核';
  else form.change_review_status = '已归类';
  applyChangeTypeDefaults();
}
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
const originalSourceType = computed(() => points.value.find(point => String(point.id) === String(props.relation.subject_tp_id ?? props.relation.subject_id))?.entityType);
const citations = computed(() => props.data.citations?.[`R${props.relation.id}`] || []);
const selectedCitation = computed(() => citations.value.find(item => String(item.id) === String(citationId.value)));
/**
 * 根据当前关系大类（上下级/编制/演变）筛选指定端点可选的合法实体列表。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @returns {Array<object>} 合法候选实体列表
 */
function entitiesFor(key) {
  const relationKind = kind.value;
  const type = relationKind === '上下级机构' ? '机构'
    : relationKind === '兼管' ? (key === 'object_id' ? '机构' : null)
    : relationKind === '编制隶属' ? (key === 'subject_id' ? '机构' : '官职')
    : relationKind === '前后演变' ? (props.create ? (key === 'object_id' ? (props.data.entities || []).find(e => String(e.id) === owners.subject_id)?.type : null) : originalSourceType.value)
    : null;
  return scopedEntities.value.filter(entity => (!type ? ['机构', '官职'].includes(entity.type) : entity.type === type) && (props.create || entityIdsWithPoints.value.has(String(entity.id))));
}
/**
 * 读取指定端点当前已选实体的名称。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @returns {string} 已选实体名称
 */
function selectedEntityTitle(key) { return (props.data.entities || []).find(entity => String(entity.id) === owners[key])?.title || ''; }
/**
 * 按用户输入关键字过滤指定端点的可选实体列表。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @returns {Array<object>} 过滤后的候选实体列表
 */
function filteredEntitiesFor(key) {
  const query=entityQueries[key].trim().toLocaleLowerCase();
  return entitiesFor(key).filter(entity => !query || `${entity.title} ${entity.id}`.toLocaleLowerCase().includes(query));
}
/**
 * 在端点实体下拉框中选中目标实体并自动收起下拉菜单。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @param {number|string} id 选中的实体 ID
 * @param {Event} event 点击事件
 */
function selectEntity(key, id, event) {
  owners[key]=String(id); chooseOwner(key); entityQueries[key]='';
  const picker=event.currentTarget.closest('details'); if(picker)picker.open=false;
}
/**
 * 获取指定端点已选实体名下的全部既有时间点选项。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 * @returns {Array<object>} 既有时间点列表
 */
function pointsFor(key) { return pointsByOwner.value.get(owners[key]) || []; }
/**
 * 在切换端点归属实体后重置该端点时间点选择及演变联动状态。
 * @param {'subject_id'|'object_id'} key 关系端点键名
 */
function chooseOwner(key) { newPoints[key]=blankPoint(key); form[key] = props.create ? '' : pointsFor(key)[0]?.id ?? ''; if (props.create && key === 'subject_id' && kind.value === '前后演变' && !entitiesFor('object_id').some(entity => String(entity.id) === owners.object_id)) { owners.object_id=''; form.object_id=''; } }
/**
 * 一键互换关系的主体端与客体端实体、已选时间点及新建时间点草稿。
 */
function swapEndpoints() {
  entityQueries.subject_id=''; entityQueries.object_id='';
  [owners.subject_id, owners.object_id] = [owners.object_id, owners.subject_id];
  [form.subject_id, form.object_id] = [form.object_id, form.subject_id];
  [newPoints.subject_id, newPoints.object_id] = [newPoints.object_id, newPoints.subject_id];
  applyChangeTypeDefaults();
}
/**
 * 清空两端实体与时间点选择，恢复基于当前画布选中实体的初始默认填充。
 */
function resetEndpoints() {
  for (const key of ['subject_id','object_id']) { entityQueries[key]=''; owners[key]=''; form[key]=''; newPoints[key]=blankPoint(key); }
  if (props.create) {
    form.change_type = kind.value === '兼管' ? '多头统属／兼管' : '';
    form.change_review_status = kind.value === '兼管' ? '已归类' : '';
  }
  const selection=relationCreateSelection(props.data, selectionIds.value, kind.value);
  owners.subject_id=selection.subjectEntityId == null ? '' : String(selection.subjectEntityId);
  owners.object_id=selection.objectEntityId == null ? '' : String(selection.objectEntityId);
}
watch(() => [props.relation.id, props.create, selectionIds.value.join(',')], () => {
  action.value = 'update'; reason.value = ''; error.value = '';
  form.subject_id = props.relation.subject_tp_id ?? props.relation.subject_id ?? '';
  form.object_id = props.relation.object_tp_id ?? props.relation.object_id ?? '';
  form.staff_quota = props.relation.quota_text ?? props.relation.staff_quota ?? '';
  form.staff_type = props.relation.staff_role ?? props.relation.staff_type ?? '';
  form.change_type = props.relation.change_type ?? '';
  form.change_review_status = props.relation.change_review_status ?? '';
  for (const key of ['subject_id', 'object_id']) owners[key] = String(points.value.find(point => String(point.id) === String(form[key]))?.entityId ?? '');
  citationId.value = citations.value[0]?.id ?? '';
  proofMode.value = 'none'; newCitation.value = ''; newQuotation.value = '';
  if (props.create) {
    form.relation_type=relationCreateSelection(props.data, selectionIds.value).relation_type;
    proofMode.value='new'; resetEndpoints();
  }
}, { immediate: true });
/**
 * 根据两端已选实体与变化细类生成可读的关系方向说明文案。
 * @returns {string} 关系语义预览文本
 */
function relationDescription() {
  const title = key => (props.data.entities || []).find(entity => String(entity.id) === owners[key])?.title || '';
  const subtype = form.change_type || kind.value;
  return `${subtype}：${title('subject_id')} → ${title('object_id')}`;
}
/**
 * 校验表单完整性与实体合法性，构建新增/修改/删除关系的草稿操作载荷并派发保存事件。
 */
function save() {
  error.value = '';
  try {
    if (action.value !== 'delete' && ['subject_id','object_id'].some(key => !candidateIds.value.has(owners[key]))) throw new Error(t('vue.relationRecordEditor.selectVisibleEntity'));
    if (props.create) { emit('save', buildRelationCreate({data: props.data, form, newTimepoints: Object.fromEntries(['subject_id','object_id'].filter(key => form[key] === '__new__').map(key => [key, {entity_id: owners[key], time: newPoints[key].time, event: relationDescription(), event_type: newPoints[key].event_type, lifecycle_effect: newPoints[key].lifecycle_effect}])), reason: `手动添加${kind.value}关系`, evidence: {mode:'new',citation:newCitation.value,quotation:newQuotation.value}})); return; }
    emit('save', buildRelationEdit({ relation: props.relation, data: props.data, action: action.value, form, reason: reason.value,
    evidence: proofMode.value === 'existing' ? { mode: 'existing', citation_id: citationId.value } : proofMode.value === 'new' ? { mode: 'new', citation: newCitation.value, quotation: newQuotation.value } : null })); }
  catch (failure) { error.value = failure.message; }
}
</script>
<style scoped>
.relation-editor { margin: 5px 0 8px; padding: 6px 0; border: 0; border-top: 1px dotted #91806966; color: #563905; font: 13px/1.6 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
label, .endpoint-field { display: flex; flex-direction: column; gap: 3px; margin: 6px 0; min-width: 0; }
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
.editor-db-fields { display: block; margin-top: 2px; font-size: 11px; color: #6c5944; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; word-break: break-word; }
.editor-quotation { white-space: pre-wrap; overflow-wrap: anywhere; }
.entity-picker { min-width:0; border:1px solid #91806966; border-radius:2px; }
.entity-picker summary { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:3px 5px; list-style:none; cursor:pointer; }
.entity-picker summary::-webkit-details-marker { display:none; }
.entity-picker summary:hover { background:#eae4d8; }
.entity-picker summary:focus-visible { outline:1px solid #896137; outline-offset:1px; }
.entity-picker[open] summary { border-bottom:1px solid #91806944; }
.entity-picker input { width:calc(100% - 10px); margin:5px; }
.entity-options { max-height:132px; overflow:auto; scrollbar-width:thin; scrollbar-color:#cdbda8 transparent; padding:0 4px 4px; }
.entity-options button { display:block; width:100%; text-align:left; padding:3px 5px; border:0; }
.entity-options button:hover, .entity-options button.active { background:#eae4d8; }
.entity-picker svg { flex:none; color:#918069; }
.editor-error { color: #9d3d2c; }
.change-type-field { display: flex; flex-direction: column; gap: 4px; margin: 6px 0; min-width: 0; }
.change-chips { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-height: 20px; }
.change-chip { display: inline-flex; align-items: center; gap: 3px; background: #563905; color: #f5f3ec; font-size: 11px; line-height: 17px; padding: 0 5px; border-radius: 2px; }
.change-chip.warn { background: #9a493b; }
.change-chip.muted { background: #918069; }
.change-chip button { border: 0; padding: 0 1px; color: inherit; font-size: 11px; line-height: 1; }
.point-types { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.point-types label { margin: 0; }
</style>
