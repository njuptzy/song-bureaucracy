<template>
  <section v-if="groups.length" class="relations-panel" :aria-label="t('vue.entityRelationsPanel.relationships')">
    <header class="relations-heading">
      <h2>{{ t('vue.entityRelationsPanel.relationships') }}</h2>
      <svg class="relations-title-rule" width="190" height="57" viewBox="0 0 190 57" aria-hidden="true"><line x1="1.65" x2="174.4" y1="48.81" y2="48.81" /></svg>
      <button class="relations-fold" type="button" :aria-expanded="!folded" :title="folded ? t('vue.entityRelationsPanel.expandRelationships') : t('vue.entityRelationsPanel.collapseRelationships')" @click="folded = !folded">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path :d="folded ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
      </button>
      <button class="relations-add" type="button" :disabled="busy || state?.edit_locked" @click="adding = !adding; folded = false; editingId = null">{{ adding ? t('vue.entityRelationsPanel.cancelAdding') : t('vue.entityRelationsPanel.addRelationship') }}</button>
    </header>
    <div v-show="!folded" class="relations-body">
      <div class="relations-filters">
      <label class="relations-filter" :title="t('vue.entityRelationsPanel.viewRelationshipsFromAllDates')">{{ t('vue.entityRelationsPanel.type') }}
        <select v-model="selectedType" :aria-label="t('vue.entityRelationsPanel.filterByRelationshipType')">
          <option value="">{{ t('vue.entityRelationsPanel.allRelationships') }}</option>
          <option v-for="type in relationTypes" :key="type" :value="type">{{ label(type) }}</option>
        </select>
      </label>
      <label v-if="selectedIds.length > 1" class="relations-filter">{{ t('vue.dictionaryParallelReader.scope') }}
        <select v-model="selectedScope" :aria-label="t('vue.entityRelationsPanel.filterRelationshipScopeForSelectedInstitutions')">
          <option value="">{{ t('vue.entityRelationsPanel.allLinkedRelationships') }}</option>
          <option value="internal">{{ t('vue.entityRelationsPanel.amongSelectedInstitutions') }}</option>
          <option value="external">{{ t('vue.entityRelationsPanel.linkedToOtherEntities') }}</option>
          <option v-if="hasUnknownEndpoints" value="unknown">{{ t('vue.entityRelationsPanel.endpointUnclear') }}</option>
        </select>
      </label>
      </div>
      <p v-if="pickedRelationIds" class="relations-picked">{{ !relationPicked ? t('vue.entityRelationsPanel.allRelationshipsShown') : pickedEmpty ? t('vue.entityRelationsPanel.noRelationshipsFor', { value1: pickedLabel }) : relationFilter.kind === 'event' ? t('vue.entityRelationsPanel.relationshipsForOnly', { value1: pickedLabel }) : t('vue.entityRelationsPanel.only', { value1: pickedLabel }) }}
        <button type="button" @click="showAllRelations = !showAllRelations">{{ relationPicked ? t('vue.entityRelationsPanel.showAll') : t('vue.entityRelationsPanel.showOnlySelected') }}</button></p>
      <RelationRecordEditor :candidate-entity-ids="candidateEntityIds" v-if="adding" create :initial-entity-ids="selectedIds" :relation="{}" :data="data" :busy="busy" @save="saveRelation" @cancel="adding = false" />
      <p v-if="error" class="editor-error" role="alert">{{ error }}</p>
      <details class="relation-workspace">
        <summary>{{ t('vue.entityRelationsPanel.draftsAndRecovery') }}<span v-if="state?.draft?.group_count"> {{ t('vue.entityRelationsPanel.groupsToCommit', { value1: state.draft.group_count }) }}</span></summary>
        <p class="relations-muted">{{ t('vue.entityRelationsPanel.savingADraftLeavesTheOfficialDatabaseUntouched') }}</p>
        <div class="edit-actions">
          <button :disabled="busy || !state?.draft?.can_undo" @click="emit('workspace', 'undo')">{{ t('vue.entityRelationsPanel.undoDraftChange') }}</button>
          <button :disabled="busy || !state?.draft?.can_redo" @click="emit('workspace', 'redo')">{{ t('vue.entityRelationsPanel.redo') }}</button>
        </div>
        <div v-for="item in state?.draft?.groups || []" :key="item.group_id" class="draft-entry" :class="{ inactive: item.position > state.draft.cursor }">
          <p>{{ item.label }}<span v-if="item.position > state.draft.cursor">{{ t('vue.entityRelationsPanel.undone') }}</span></p>
          <p class="relations-muted">{{ item.reason }}</p>
          <details><summary>{{ t('vue.entityRelationsPanel.viewOperations') }}</summary><div v-for="(op, index) in item.operations" :key="index" class="relations-muted">
            <p>{{ operationTitle(op) }}</p>
            <p v-for="change in operationChanges(op)" :key="change.key">{{ t('vue.entityRelationsPanel.fieldChange', { field: label(change.label), before: change.before, after: change.after }) }}</p>
          </div></details>
          <button :disabled="busy" @click="emit('remove', item.group_id)">{{ t('vue.entityRelationsPanel.removeThisGroup') }}</button>
        </div>
        <template v-if="state?.draft?.group_count">
          <p class="relations-muted">{{ t('vue.entityRelationsPanel.theCommitIncludesAllActiveDraftsIncludingChanges') }}</p>
          <button :disabled="busy || state?.edit_locked" @click="submitDraft">{{ t('vue.entityRelationsPanel.commitAllDrafts') }}</button>
        </template>
        <details @toggle="$event.target.open && emit('history')">
          <summary>{{ t('vue.entityRelationsPanel.versionRecovery') }}</summary>
          <p class="relations-muted">{{ t('vue.entityRelationsPanel.restoringTheEntireDatabaseVersionCreatesAReversal') }}</p>
          <p v-if="!commits.length" class="relations-muted">{{ t('vue.entityRelationsPanel.noVersionHistoryYet') }}</p>
          <div v-for="item in commits" :key="item.hash" class="draft-entry">
            <p>{{ item.summary }}<span v-if="item.hash === state?.head">{{ t('vue.entityRelationsPanel.current') }}</span></p>
            <p class="relations-muted">{{ item.created_at }}</p>
            <button v-if="item.hash !== state?.head" :disabled="busy || !!state?.draft?.group_count" @click="emit('restore', item.hash)">{{ t('vue.entityRelationsPanel.restoreThisVersion') }}</button>
          </div>
        </details>
      </details>
      <article v-for="group in filteredGroups" :key="group.id" class="relations-entity">
        <h3>{{ group.title }} <span v-if="group.status === 'loaded'" class="relations-count">{{ t('vue.entityRelationsPanel.records', { value1: group.rows.length, value2: group.total }) }}</span></h3>
        <p v-if="group.status === 'error'" class="relations-muted">{{ t('vue.entityRelationsPanel.couldNotLoadRelationshipsSelectTheEntryAgain') }}</p>
        <p v-else-if="group.status !== 'loaded'" class="relations-muted">{{ t('vue.entityRelationsPanel.loadingRelationships') }}</p>
        <template v-else>
          <p v-if="!group.rows.length" class="relations-empty">{{ selectedType || selectedScope ? t('vue.entityRelationsPanel.noRelationshipsMatchTheseFilters') : group.duplicateCount ? t('vue.entityRelationsPanel.sharedRelationshipsAreListedUnderOtherSelectedInstitutions') : t('vue.entityRelationsPanel.noRelationshipRecords') }}</p>
          <article v-for="relation in group.rows" :key="relation.id" class="relation-entry">
            <p v-if="selectedIds.length > 1" class="relation-scope">{{ relation.focusScope === 'internal' ? t('vue.entityRelationsPanel.amongSelectedInstitutions') : relation.focusScope === 'external' ? t('vue.entityRelationsPanel.linkedToOtherEntities') : t('vue.entityRelationsPanel.endpointUnclear') }}</p>
            <p class="relation-endpoints">
              <span v-if="!selectedType" class="relation-type">{{ label(relation.type) }}</span>
              <span v-if="relation.changeType && relation.changeType !== '待核' && relation.changeType !== '非变化'" class="relation-change-badge">{{ label(relation.changeType) }}</span>
              <span v-if="relation.changeReviewStatus === '待核'" class="relation-status-pending">{{ t('vue.entityRelationsPanel.needsReview') }}</span>
              <span v-else-if="relation.changeReviewStatus === '非变化'" class="relation-status-muted">{{ t('vue.entityRelationsPanel.noChange') }}</span>
              {{ relation.sourceTitle }} → {{ relation.targetTitle }}
            </p>
            <p class="relation-time" :title="t('vue.entityRelationsPanel.theArrowConnectsTheSourceAndTargetDates')">{{ relation.sourceTimeLabel === relation.targetTimeLabel ? relation.sourceTimeLabel : `${relation.sourceTimeLabel} → ${relation.targetTimeLabel}` }}<template v-if="relation.staffRole"> · {{ label(relation.staffRole) }}</template><template v-if="relation.staffType && relation.staffType !== relation.staffRole"> · {{ label(relation.staffType) }}</template><template v-if="relation.staffQuota != null && relation.staffQuota !== ''"> {{ t('vue.entityRelationsPanel.quota', { value1: relation.staffQuota }) }}</template><template v-else-if="relation.quotaText"> · {{ relation.quotaText }}</template></p>
            <p class="relation-db-meta"><code>R{{ relation.id }}</code><template v-if="relation.op"><template v-if="relation.axis"> · <code>axis={{ relation.axis }}</code></template> · <code>op={{ relation.op }}</code><template v-if="relation.edgeKind"> · <code>edge_kind={{ relation.edgeKind }}</code></template><template v-if="relation.subtypeCode != null"> · <code>#{{ relation.subtypeCode }}</code></template></template><template v-else-if="relation.edgeAction"> · <code>edge_action={{ relation.edgeAction }}</code></template><template v-if="relation.controlMode"> · <code>control_mode={{ relation.controlMode }}</code></template><template v-if="relation.quotaScope"> · <code>quota_scope={{ relation.quotaScope }}</code></template></p>
            <button v-if="relationEditable(rawRelation(relation.id)?.relation_type)" class="relation-edit" :disabled="busy || state?.edit_locked" @click="toggleEditRelation(relation)">{{ editingId === relation.id ? t('vue.entityRelationsPanel.collapseEditor') : t('vue.entityRelationsPanel.edit') }}</button>
            <RelationRecordEditor :candidate-entity-ids="candidateEntityIds" v-if="editingId === relation.id && rawRelation(relation.id)" :key="relation.id"
              :relation="rawRelation(relation.id)" :data="data" :busy="busy"
              @save="saveRelation" @cancel="pendingAutoEditId = null; editingId = null" />
            <details class="relation-evidence">
              <summary>{{ t('vue.entityRelationsPanel.quotationAndSource') }}</summary>
              <p class="relation-quotation">{{ relation.quotation || t('vue.entityRelationsPanel.noQuotationRecorded') }}</p>
              <p v-for="source in sourcesOf(relation)" :key="source" class="relation-source">{{ t('vue.entityRelationsPanel.source', { value1: source }) }}</p>
              <p v-if="!sourcesOf(relation).length" class="relation-source">{{ t('vue.entityRelationsPanel.noSourceRecorded') }}</p>
              <p v-for="note in notesOf(relation)" :key="note" class="relation-source">{{ t('vue.entityRelationsPanel.note', { value1: note }) }}</p>
              <p v-if="relation.citations.some(item => item.conflict_flag)" class="relation-source">{{ t('vue.entityRelationsPanel.thisCitationIsFlaggedAsConflictingCheckThe') }}</p>
            </details>
          </article>
        </template>
      </article>
    </div>
  </section>
</template>

<script setup>
import { t, label } from '../text/dict.js';
/**
 * 右栏实体关系校订与浏览面板：分类展示上下级机构、编制隶属与前后演变关系，集成内联增删改编辑器与修订工作区操作。
 */
import { computed, ref, watch, toRaw } from 'vue';
import RelationRecordEditor from './RelationRecordEditor.vue';
import { relationEditable, relationEndpointOptions } from "../domain/relation.js";
import { createEntityRelationIndex } from "../domain/entity_detail.js";
import { uniqueFocusRelationGroups } from "../layout/panel_layout.js";
const props = defineProps({ candidateEntityIds: { type: Array, default: () => [] }, state: { type: Object, default: null }, busy: Boolean, error: { type: String, default: "" }, commits: { type: Array, default: () => [] }, data: { type: Object, default: () => ({}) }, entityIds: { type: Array, default: () => [] }, relationFilter: { type: Object, default: null } });
const emit = defineEmits(['save', 'workspace', 'remove', 'commit', 'history', 'restore', 'inspect-relation']);
const editingId = ref(null);
const pendingAutoEditId = ref(null);
const adding = ref(false);
const saving = ref(false);
function toggleEditRelation(relation) {
  adding.value = false;
  pendingAutoEditId.value = null;
  const opening = editingId.value !== relation.id;
  editingId.value = opening ? relation.id : null;
  if (opening) {
    emit('inspect-relation', { id: relation.id, source: relation.sourceId, target: relation.targetId });
  }
}
// Data/detail hydration replaces the snapshot. Focus changes reuse its index,
// without traversing thousands of reactive timepoints for each selected entity.
const relationIndex = computed(() => createEntityRelationIndex(toRaw(props.data)));
/**
 * 按关系 ID 读取未折叠的原始关系记录对象。
 * @param {number|string} id 关系 ID
 * @returns {object|undefined} 原始关系记录
 */
const rawRelation = id => relationIndex.value.rawRelations.get(String(id));
/**
 * 标记保存状态并向上层转发关系新增、修改或删除草稿载荷。
 * @param {object} payload 关系修订草稿载荷
 */
function saveRelation(payload) { saving.value = true; emit('save', payload); }
watch(() => props.busy, (busy, previous) => {
  if (previous && !busy && saving.value) {
    if (!props.error) { pendingAutoEditId.value = null; editingId.value = null; adding.value = false; }
    saving.value = false;
  }
});
/**
 * 经用户确认后拼接草稿操作摘要并触发正式库提交。
 */
function submitDraft() {
  if (window.confirm(t('vue.entityRelationsPanel.confirmDraftCommit', { count: props.state?.draft?.group_count || 0 }))) emit('commit', '关系校订：' + (props.state?.draft?.groups || []).filter(item => item.position <= props.state.draft.cursor).map(item => item.reason || item.label).join('；'));
}
const endpointLabels = computed(() => new Map(relationEndpointOptions(props.data).map(point => [String(point.id), point.label])));
const fieldLabels = {
  subject_id: '来源', subject_tp_id: '来源', object_id: '目标', object_tp_id: '目标',
  relation_type: '关系类型', relation_subtype: '演变子类型', edge_action: '边动作', control_mode: '统属方式',
  change_type: '变化细类', change_group: '变化大类', change_review_status: '核查状态',
  subtype_label: '变化细类', subtype_code: '细类编号', op: '原子动词',
  staff_quota: '员额', quota_text: '员额原文', quota_min: '员额下限', quota_max: '员额上限', quota_scope: '员额口径',
  staff_type: '人员类型', staff_role: '人员角色', quotation: '引文', citation: '出处', note: '说明',
  time: '纪年', raw_time: '纪年', event: '事件', summary: '事件', event_type: '事件类型',
  duty_state: '职事状态', title: '名称', lifecycle_effect: '存废影响',
  inst_category: '机构层级类别', office_role: '官职性质', personnel_track: '人事序列', grade: '品级',
};
/**
 * 生成单条数据库级草稿操作的可读中文标题（区分联动/手动、增删改及目标表名）。
 * @param {object} op 单条数据库变更操作对象
 * @returns {string} 操作标题文本
 */
function operationTitle(op) {
  const action = label(({ update: '修改', delete: '删除', insert: '新增' })[op.action] || op.action);
  const table = label(({
    Relationships: '关系',
    Citations: '引用',
    Timepoints: '时间点',
    Entities: '实体',
    EntityAliases: '别称',
    Events: '事件',
    AtomicOperations: '演变算子',
    DutyAssignments: '职事归属',
    DutyEvolutions: '职事演变',
    DataConflicts: '史料冲突',
    NormalizedTimes: '纪年',
  })[op.target_table] || '记录');
  const prefix = op.automatic ? t('vue.entityRelationsPanel.automaticOperation') : '';
  return prefix + t('vue.hierarchyRelationEditor.operationRecord', { action, table, id: op.target_id });
}
/**
 * 对比操作前后字段快照，生成可读的字段级差异明细列表。
 * @param {object} op 单条数据库变更操作对象
 * @returns {Array<{ field: string, before: string, after: string }>} 字段变更数组
 */
function operationChanges(op) {
  const before = op.before || {}, after = op.after || {};
  const format = (key, value) => value == null || value === '' ? t('vue.entityRelationsPanel.noValue') : ['subject_id', 'object_id', 'subject_tp_id', 'object_tp_id'].includes(key) ? endpointLabels.value.get(String(value)) || t('vue.entityRelationsPanel.timepointWithId', { id: value }) : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => fieldLabels[key] && JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)).map(key => ({ key, label: fieldLabels[key], before: format(key, before[key]), after: format(key, after[key]) }));
}
const folded = ref(false);
const selectedIds = computed(() => [...new Set(props.entityIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]);
const groups = computed(() => {
  const index = relationIndex.value;
  const groupFor = (id, rows) => ({
    id, title: index.entities.get(String(id))?.title || t('vue.entityProfilePanel.unnamedEntity'),
    status: props.data?.entityDetailStatus ? (props.data.entityDetailStatus[id] || 'loading') : 'loaded',
    rows,
  });
  if (relationPicked.value) {
    const picked = new Map();
    for (const relationId of pickedRelationIds.value) {
      const row = index.rowsById.get(relationId);
      if (!row) continue;
      const owner = selectedIds.value.find(id => id === row.sourceId || id === row.targetId)
        ?? row.sourceId ?? row.targetId;
      if (owner == null) continue;
      if (!picked.has(owner)) picked.set(owner, []);
      picked.get(owner).push(row);
    }
    const result = [...picked].map(([id, rows]) => ({ ...groupFor(id, rows), status: 'loaded' }));
    return selectedIds.value.length > 1 ? uniqueFocusRelationGroups(result, selectedIds.value) : result;
  }
  const result = selectedIds.value.map(id => groupFor(id, index.rowsByEntity.get(String(id)) || []));
  return selectedIds.value.length > 1 ? uniqueFocusRelationGroups(result, selectedIds.value) : result;
});
const selectedType = ref('');
const selectedScope = ref('');
const hasUnknownEndpoints = computed(() => groups.value.some(group => group.rows.some(row => row.focusScope === 'unknown')));
const relationTypes = computed(() => [...new Set(groups.value.flatMap(group => group.rows.map(row => row.type)))]);
// 左栏时间线点选关系或记载时只列对应关系（记载没有关系时如实说明，不退回全部）
const showAllRelations = ref(false);
const pickedRelationIds = computed(() => props.relationFilter ? new Set(props.relationFilter.ids.map(String)) : null);
const relationPicked = computed(() => Boolean(pickedRelationIds.value) && !showAllRelations.value);
const pickedLabel = computed(() => props.relationFilter?.kind === 'event' ? t('vue.entityRelationsPanel.selectedRecord') : t('vue.entityRelationsPanel.selectedRelationship'));
const pickedEmpty = computed(() => relationPicked.value && !filteredGroups.value.length);
// 每次在左栏重新点选（含再次点同一条）都回到只看所选
watch(() => props.relationFilter, (filter) => {
  showAllRelations.value = false;
  selectedType.value = '';
  selectedScope.value = '';
  if (filter?.autoEditId != null && Number.isSafeInteger(Number(filter.autoEditId))) {
    folded.value = false;
    adding.value = false;
    pendingAutoEditId.value = Number(filter.autoEditId);
    editingId.value = pendingAutoEditId.value;
  } else {
    pendingAutoEditId.value = null;
  }
}, { immediate: true });
const filteredGroups = computed(() => groups.value.map(group => ({ ...group, total: group.rows.length,
  rows: group.rows.filter(row => (!relationPicked.value || pickedRelationIds.value.has(String(row.id)))
    && (!selectedType.value || row.type === selectedType.value)
    && (!selectedScope.value || row.focusScope === selectedScope.value)),
})).filter(group => !relationPicked.value || group.rows.length));
watch(() => props.entityIds.map(Number).join(','), () => {
  selectedType.value = '';
  selectedScope.value = '';
  editingId.value = pendingAutoEditId.value != null ? pendingAutoEditId.value : null;
  if (!selectedIds.value.length) adding.value = false;
});
watch(relationIndex, () => {
  if (pendingAutoEditId.value != null && rawRelation(pendingAutoEditId.value)) {
    folded.value = false;
    editingId.value = pendingAutoEditId.value;
  }
});
watch(relationTypes, types => { if (selectedType.value && !types.includes(selectedType.value)) selectedType.value = ''; });
/**
 * 提取一条关系记录关联的全部去重文献出处列表。
 * @param {{ citations: Array<{ citation?: string }> }} relation 关系视图条目
 * @returns {string[]} 文献出处数组
 */
const sourcesOf = relation => [...new Set(relation.citations.map(item => item.citation).filter(Boolean))];
/**
 * 提取一条关系记录关联的全部去重校勘/批注说明列表。
 * @param {{ citations: Array<{ note?: string }> }} relation 关系视图条目
 * @returns {string[]} 批注说明数组
 */
const notesOf = relation => [...new Set(relation.citations.map(item => item.note).filter(Boolean))];
</script>

<style scoped>
.relations-panel { flex: none; display: flex; flex-direction: column; min-height: 0; }
.relations-heading { position: relative; flex: none; margin: 0 7.27px; display: flex; align-items: flex-start; gap: 10px; height: 57px; }
h2 { margin: 13px 0 0; color: #563905; font: 400 20.049px/26px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.relations-title-rule { position: absolute; left: 0; top: 0; pointer-events: none; }
.relations-title-rule line { stroke: #351704; stroke-width: 0.82; }
.relations-fold { flex: none; margin-top: 22px; width: 18px; height: 18px; padding: 0; display: flex; align-items: center; justify-content: center; color: #918069; background: transparent; border: 0; cursor: pointer; }
.relations-add { margin: 18px 0 0 auto; position: relative; font-size: 12px; white-space: nowrap; }
.relations-fold:hover { color: #351704; }
.relations-fold:focus-visible { outline: 1px solid #896137; outline-offset: 1px; }
.relations-body { overflow: auto; max-height: 320px; min-height: 0; padding: 0 12px 10px; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; color: var(--ink, #402b1d); scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; overflow-wrap: anywhere; }
.relations-entity { padding: 4px 0 6px; }
.relations-entity + .relations-entity { border-top: 1px solid var(--line, #e3d9ca); }
h3 { margin: 0 0 3px; font: 400 16px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
p { margin: 0; }
.relations-muted, .relation-time, .relation-source { color: var(--taupe, #786657); font-size: 12px; line-height: 1.5; }
.relation-db-meta { margin: 2px 0 0; font-size: 11px; line-height: 1.45; color: #6c5944; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; word-break: break-word; }
.relation-db-meta code { background: rgb(86 57 5 / 7%); padding: 0 3px; font-family: inherit; }
.relations-empty { font-size: 12px; line-height: 1.5; }
.relation-entry { padding: 4px 0; border-top: 1px dotted rgba(145, 128, 105, .35); }
.relation-type { color: var(--taupe, #786657); font-size: 12px; line-height: 1.5; }
.relation-endpoints { font-size: 14px; line-height: 1.5; }
.relation-evidence summary { cursor: pointer; font-size: 13px; color: var(--taupe, #786657); padding: 0; }
.relation-evidence summary:hover { color: #351704; }
.relation-quotation { white-space: pre-wrap; font-size: 13px; line-height: 1.6; }
.relation-source { white-space: pre-wrap; }
.relations-count { font-size: 12px; color: #918069; margin-left: 5px; white-space: nowrap; }
.relations-picked { margin: 0 0 6px; font-size: 12px; color: #918069; }
.relations-picked button { border: 0; padding: 0; margin-left: 6px; background: none; font: inherit; color: #918069; border-bottom: 1px dotted #918069; cursor: pointer; }
.relations-picked button:hover { color: #563905; border-bottom-style: solid; }
.relation-type { margin-right: 5px; }
.relation-change-badge { display: inline-block; margin-right: 5px; padding: 0 4px; border-radius: 2px; background: #e6dcd4; color: #563905; font-size: 11px; line-height: 17px; vertical-align: 1px; }
.relation-status-pending { margin-right: 5px; font-size: 11px; color: #9a493b; }
.relation-status-muted { margin-right: 5px; font-size: 11px; color: #918069; }
.relations-filters { display: flex; flex-wrap: nowrap; gap: 10px; padding-bottom: 5px; }
.relations-filter { display: flex; flex: 1 1 0; min-width: 0; white-space: nowrap; align-items: center; gap: 5px; padding: 0; font-size: 13px; color: #786657; }
.relations-filter select { flex: 1 1 0; width: 0; min-width: 0; max-width: 100%; padding: 2px 20px 2px 5px; border: 1px solid #91806966; border-radius: 2px; background: transparent; color: #563905; font: inherit; }
.relations-filter select:focus-visible { outline: 1px solid #896137; outline-offset: 1px; }
.relation-scope { font-size: 11px; line-height: 1.5; color: #786657; }
.relation-workspace { margin: 4px 0 8px; font-size: 13px; line-height: 1.6; }
.relation-workspace summary { cursor: pointer; color: #786657; }
button { font: inherit; color: #786657; background: transparent; border: 1px solid #91806966; border-radius: 2px; padding: 2px 6px; cursor: pointer; }
button:hover:not(:disabled) { color: #351704; background: #eae4d8; }
button:disabled { opacity: .45; cursor: default; }
.relation-edit { float: right; font-size: 12px; }
.edit-actions { display: flex; gap: 6px; margin: 5px 0; }
.draft-entry { border-bottom: 1px dotted #91806966; padding: 5px 0; }
.draft-entry.inactive { opacity: .55; }
.editor-error { color: #943e30; font-size: 13px; white-space: pre-wrap; }
</style>
