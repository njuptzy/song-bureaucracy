<template>
  <aside class="hierarchy-relation-editor" :aria-label="t('vue.hierarchyRelationEditor.hierarchyRevision')">
    <header>
      <button class="editor-toggle" type="button" :title="t('vue.hierarchyRelationEditor.adjustReportingRelationships')" :aria-label="t('vue.hierarchyRelationEditor.adjustReportingRelationships')" :aria-pressed="enabled" :disabled="busy" @click="$emit('toggle')">{{ t('vue.hierarchyRelationEditor.adjustHierarchy') }}</button>
    </header>
    <div v-if="enabled" v-show="!collapsed && !dragging" class="editor-body">
      <div class="panel-heading"><strong>{{ t('vue.hierarchyRelationEditor.adjustReportingRelationships') }}</strong><button type="button" @click="collapsed = true">{{ t('vue.hierarchyRelationEditor.collapse') }}</button></div>
      <nav class="editor-sections" :aria-label="t('vue.hierarchyRelationEditor.relationshipEditor')">
        <button v-for="section in sections" :key="section.id" type="button" :aria-pressed="activeSection === section.id" @click="showSection(section.id)">{{ label(section.label) }}<span v-if="section.id === 'draft' && state?.draft?.group_count"> {{ state.draft.group_count }}</span></button>
      </nav>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <section v-show="activeSection === 'edit'" :aria-label="t('vue.hierarchyRelationEditor.editRelationship')">
      <label v-if="candidates.length">{{ t('vue.hierarchyRelationEditor.selectTheExistingRelationshipToCorrect') }}
        <select :disabled="busy" :value="proposal?.relationId || ''" @change="$emit('choose-relation', Number($event.target.value))">
          <option value="" disabled>{{ t('vue.hierarchyRelationEditor.selectAnExistingRelationship') }}</option>
          <option v-for="item in candidates" :key="item.relationId" :value="item.relationId">{{ t('vue.hierarchyRelationEditor.currentInstitutionRelationship', { value1: titleOf(item.oldParentId), value2: item.relationId }) }}</option>
        </select>
      </label>
      <form v-if="proposal" @submit.prevent="preview">
        <p class="proposal"><strong>{{ proposal.childTitle }}</strong><br>{{ proposal.oldParentTitle }} → {{ proposal.parentTitle }}</p>
        <p v-if="proposal.originalTime || proposal.newParentTime">{{ t('vue.hierarchyRelationEditor.dateForFormerParent', { value1: proposal.originalTime || t('vue.hierarchyRelationEditor.unrecorded') }) }}<br>{{ t('vue.hierarchyRelationEditor.referenceDateForNewParent', { value1: proposal.newParentTime || t('vue.hierarchyRelationEditor.unrecorded') }) }}</p>
        <p>{{ t('vue.hierarchyRelationEditor.dashedNodesAndLinksAreAPreviewThe') }}</p>
        <label>{{ t('vue.hierarchyRelationEditor.reasonForRevisionOptional') }}<textarea v-model="reason" rows="2" :disabled="busy" /></label>
        <details><summary>{{ t('vue.hierarchyRelationEditor.addSourceEvidenceOptional') }}</summary>
          <p>{{ t('vue.hierarchyRelationEditor.leaveBlankToRetainTheCurrentRelationshipsEvidence') }}</p>
          <label>{{ t('vue.hierarchyRelationEditor.quotation') }}<textarea v-model="quotation" rows="3" :disabled="busy" /></label>
          <label>{{ t('vue.hierarchyRelationEditor.source') }}<input v-model="citation" :disabled="busy"></label>
        </details>
        <div class="commands"><button type="submit" :disabled="busy">{{ t('vue.hierarchyRelationEditor.saveDraftAndPreview') }}</button><button type="button" :disabled="busy" @click="$emit('cancel')">{{ t('vue.hierarchyRelationEditor.cancelThisSelection') }}</button></div>
      </form>
      </section>
      <section v-show="activeSection === 'draft'" :aria-label="t('vue.hierarchyRelationEditor.allDrafts')">
        <div class="commands">
          <button type="button" :disabled="busy || !state?.draft?.can_undo" @click="$emit('workspace-action', 'undo')">{{ t('vue.hierarchyRelationEditor.undo') }}</button>
          <button type="button" :disabled="busy || !state?.draft?.can_redo" @click="$emit('workspace-action', 'redo')">{{ t('vue.entityRelationsPanel.redo') }}</button>
          <button type="button" :disabled="busy || !state?.draft?.total_group_count" @click="$emit('workspace-action', 'discard')">{{ t('vue.hierarchyRelationEditor.discardAllDrafts') }}</button>
        </div>
        <p v-if="!groups.length">{{ t('vue.hierarchyRelationEditor.noDraftsYet') }}</p>
        <ol>
          <li v-for="group in groups" :key="group.group_id" :class="{ inactive: group.position > state.draft.cursor }">
            <strong>{{ group.label }}</strong><span v-if="group.position > state.draft.cursor">{{ t('vue.entityRelationsPanel.undone') }}</span>
            <p>{{ group.reason }}</p>
            <details><summary>{{ t('vue.hierarchyRelationEditor.operationsAndTheirEvidence', { value1: group.operations?.length || 0 }) }}</summary>
              <div v-for="(operation, index) in group.operations" :key="index" class="operation">
                <span>{{ operation.automatic ? t('vue.hierarchyRelationEditor.automaticAdjustment') : t('vue.hierarchyRelationEditor.manualEdit') }}</span>
                <strong>{{ operationLabel(operation) }}</strong>
                <dl><template v-for="change in operationChanges(operation)" :key="change.field"><dt>{{ label(change.label) }}</dt><dd>{{ valueText(change.before) }} → {{ valueText(change.after) }}</dd></template></dl>
              </div>
              <blockquote v-for="(evidence, index) in group.evidence || []" :key="index">{{ evidence.quotation }}<cite>{{ evidence.citation }}</cite></blockquote>
            </details>
            <button type="button" :disabled="busy" @click="$emit('remove-group', group.group_id)">{{ t('vue.entityRelationsPanel.removeThisGroup') }}</button>
          </li>
        </ol>
        <template v-if="state?.draft?.group_count">
          <p>{{ t('vue.hierarchyRelationEditor.theCommitIncludesEveryActiveDraftInThe') }}</p>
          <label>{{ t('vue.hierarchyRelationEditor.commitSummary') }}<input v-model="commitSummary" :disabled="busy" :placeholder="t('vue.hierarchyRelationEditor.leaveBlankToGenerateASummaryFromThe')"></label>
          <button type="button" :disabled="busy" @click="$emit('commit', revisionCommitSummary(commitSummary, state?.draft))">{{ t('vue.entityRelationsPanel.commitAllDrafts') }}</button>
        </template>
      </section>
      <section v-show="activeSection === 'history'" :aria-label="t('vue.hierarchyRelationEditor.versionHistoryAndRecovery')">
        <p>{{ t('vue.hierarchyRelationEditor.restoreTheSelectedVersionAndKeepTheVersion') }}</p>
        <label>{{ t('vue.hierarchyRelationEditor.selectVersion') }}<select v-model="restoreHash" :disabled="busy"><option value="">{{ t('vue.hierarchyRelationEditor.chooseAVersion') }}</option><option v-for="commit in commits" :key="commit.hash" :value="commit.hash">{{ commit.hash === state?.head ? t('vue.hierarchyRelationEditor.current') : '' }}{{ commit.summary }} · {{ commit.hash.slice(0, 8) }}</option></select></label>
        <button type="button" :disabled="busy || !restoreHash || restoreHash === state?.head" @click="$emit('restore', restoreHash)">{{ t('vue.hierarchyRelationEditor.restoreSelectedVersion') }}</button>
      </section>
    </div>
    <button v-if="enabled && collapsed && !dragging" class="reopen-panel" type="button" @click="collapsed = false">{{ t('vue.hierarchyRelationEditor.expandRevisionPanel') }}</button>
  </aside>
</template>

<script setup>
import { t, label } from '../text/dict.js';
/**
 * 层级视图上下级关系拖拽校订侧边浮层：管理拖拽改隶提案填写、草稿预览、撤回重做与历史版本恢复。
 */
import {computed, ref, watch} from 'vue';
import {revisionCommitSummary} from '../domain/revision_patch.js';
const props = defineProps({
  enabled: Boolean, dragging: Boolean, proposal: {type: Object, default: null}, error: {type: String, default: ''}, busy: Boolean,
  entityOptions: {type: Array, default: () => []}, candidates: {type: Array, default: () => []},
  state: {type: Object, default: null}, commits: {type: Array, default: () => []},
});
const emit = defineEmits(['toggle', 'choose-relation', 'choose-parent', 'preview', 'cancel', 'commit', 'restore', 'workspace-action', 'remove-group', 'history']);
const collapsed = ref(false), reason = ref(''), quotation = ref(''), citation = ref('');
const commitSummary = ref(''), restoreHash = ref('');
const groups = computed(() => props.state?.draft?.groups || []);
const activeSection = ref('edit');
const sections = [{id: 'edit', label: '编辑关系'}, {id: 'draft', label: '草稿'}, {id: 'history', label: '历史恢复'}];
/**
 * 切换编辑器内部标签页（当前校订 / 工作区草稿 / 提交历史），切至历史页时触发拉取。
 * @param {string} id 标签页标识
 */
function showSection(id) { activeSection.value = id; if (id === 'history') emit('history'); }
watch(() => props.proposal, proposal => { if (proposal) activeSection.value = 'edit'; });
watch(() => props.candidates, candidates => { if (candidates.length) activeSection.value = 'edit'; });
watch(() => props.state?.draft?.group_count, (count, previous) => {
  if (count > (previous || 0)) activeSection.value = 'draft';
});
/**
 * 根据机构 ID 查找可读机构名称。
 * @param {number} id 机构实体 ID
 * @returns {string} 机构名称或兜底编号文案
 */
const titleOf = id => props.entityOptions.find(entity => entity.id === id)?.title || t('vue.hierarchyRelationEditor.institutionWithId', { id });
watch(() => props.proposal?.childId, () => { reason.value = ''; quotation.value = ''; citation.value = ''; });
watch([() => props.dragging, () => props.proposal], ([dragging, proposal]) => {
  if (!dragging && proposal) collapsed.value = false;
});
/**
 * 提交当前填写的改隶理由、引文与文献出处以生成草稿预览。
 */
function preview() {
  if (!props.busy && props.proposal) emit('preview', {reason: reason.value.trim(), quotation: quotation.value.trim(), citation: citation.value.trim()});
}
const fields = {
  subject_id: '上级时间点', subject_tp_id: '上级时间点', object_id: '下级时间点', object_tp_id: '下级时间点',
  relation_type: '关系类型', relation_subtype: '演变子类型', edge_action: '边动作', control_mode: '统属方式',
  change_type: '变化细类', change_group: '变化大类', change_review_status: '核查状态',
  axis: '演变轴', op: '原子动词', edge_kind: '边类别', subtype_code: '细类编号', subtype_label: '变化细类',
  quotation: '引文', citation: '出处', note: '说明', dict_entry_id: '辞典词条编号',
  time: '纪年', raw_time: '纪年', event: '事件', summary: '事件', event_type: '事件类型',
  lifecycle_effect: '存废影响', duty_state: '职事状态', title: '名称', type: '类型',
  inst_category: '机构层级类别', canonical_entity_id: '归并主实体', identity_note: '身份说明',
  staff_quota: '员额', quota_text: '员额原文', quota_min: '员额下限', quota_max: '员额上限', quota_scope: '员额口径',
  staff_type: '人员类型', staff_role: '人员角色', entity_id: '实体', event_id: '事件编号', relation_id: '关系编号',
  year_start: '起始年', year_end: '结束年',
  attr_grade: '品级', grade: '品级', attr_category: '类别', attr_officer_type: '官吏类别',
  office_role: '官职性质', personnel_track: '人事序列', appointment_note: '除授说明',
};
/**
 * 将底层表操作动作与目标表名格式化为中文标签。
 * @param {object} operation 底层表变更对象
 * @returns {string} 中文操作标签
 */
function operationLabel(operation) {
  const action = label(({insert: '新增', update: '修改', delete: '删除'})[operation.action] || operation.action);
  const table = label(({
    Entities: '实体',
    EntityAliases: '别称',
    Events: '事件',
    Relationships: '关系',
    Timepoints: '时间点',
    AtomicOperations: '演变算子',
    DutyAssignments: '职事归属',
    DutyEvolutions: '职事演变',
    Duties: '职事',
    Citations: '引用',
    DataConflicts: '史料冲突',
    NormalizedTimes: '纪年',
  })[operation.target_table] || operation.target_table);
  return t('vue.hierarchyRelationEditor.operationRecord', { action, table, id: operation.target_id });
}
/**
 * 提取底层表操作中发生实际变化的业务字段及其前后值文本。
 * @param {object} operation 底层表变更对象
 * @returns {Array<{ field: string, before: string, after: string }>} 字段差异列表
 */
function operationChanges(operation) {
  const before = operation.before || {}, after = operation.after || {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(field => !['id', 'target_id', 'target_table', 'timepoint_id'].includes(field) && JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map(field => ({field, label: fields[field] || field, before: before[field], after: after[field]}));
}
/**
 * 将任意字段值安全格式化为可读字符串（空值显示为“未填写”）。
 * @param {any} value 原始字段值
 * @returns {string} 格式化文本
 */
function valueText(value) { return value == null || value === '' ? t('vue.hierarchyRelationEditor.notEntered') : typeof value === 'object' ? JSON.stringify(value) : String(value); }
</script>

<style scoped>
.hierarchy-relation-editor { position: absolute; z-index: 30; width: min(320px, calc(100% - 24px)); pointer-events: none; color: #563905; font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; font-size: 14px; font-weight: 400; line-height: 1.65; }
header { display: flex; justify-content: flex-end; align-items: center; }
button, input, textarea, select { font: inherit; color: inherit; border: .8px solid #563905; border-radius: 0; background: transparent; }
button { cursor: pointer; padding: 4px 9px; min-height: 28px; pointer-events: auto; } button:disabled { opacity: .5; cursor: default; }
.editor-toggle { box-sizing: border-box; width: var(--editor-control-width, 122px); height: var(--editor-control-height, 36px); min-height: 0; font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; font-size: var(--editor-control-font, 16px); padding: 0; background: transparent; }
.editor-toggle[aria-pressed='true'] { background: #a5a68d4d; }
button:not(:disabled):hover { background: #a5a68d33; }
.panel-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding-bottom: 12px; }
.panel-heading strong { font-size: 18px; font-weight: 400; }
.panel-heading button { padding: 2px 10px; font-size: 13px; }
.reopen-panel { position: absolute; right: 0; top: var(--editor-panel-top, 85px); background: #f5f3ec url('../assets/timeline/paper.png') center/cover; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 2px solid #a23a26; outline-offset: 2px; }
.editor-body { position: absolute; top: var(--editor-panel-top, 85px); right: 0; box-sizing: border-box; width: 100%; pointer-events: auto; padding: 14px; border: 1px solid #563905; background: #f5f3ec url('../assets/timeline/paper.png') center/cover; max-height: min(540px, var(--editor-panel-max-height, 65vh)); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #918069 transparent; overflow-wrap: anywhere; }
.editor-sections { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin: 0 0 14px; }
.editor-sections button { padding: 4px 2px; min-height: 32px; font-size: 14px; }
.editor-sections button[aria-pressed='true'] { background: #a5a68d4d; }
.editor-body strong { font-weight: 400; }
p { margin: 7px 0; } label { display: grid; gap: 4px; margin: 8px 0; }
input, textarea, select { box-sizing: border-box; width: 100%; min-width: 0; padding: 6px 8px; border-color: #56390573; } textarea { resize: vertical; } input::placeholder, textarea::placeholder { color: #756156; opacity: 1; } select option { background: #f5f3ec; }
details { margin-top: 12px; padding-top: 2px; } summary { cursor: pointer; font-size: 14px; }
.commands { display: flex; flex-wrap: wrap; gap: 6px; margin: 9px 0; }
.commands button[type='submit'] { background: #a5a68d4d; }
.error { color: #a23a26; } .proposal { padding: 10px 0; border-block: .8px solid #56390573; } .proposal strong { font-size: 18px; }
ol { padding-left: 20px; } li { margin: 10px 0; } .inactive { opacity: .55; }
.operation strong { display: block; } dl { margin: 5px 0; } dt { font-size: 12px; opacity: .8; } dd { margin: 0 0 6px; overflow-wrap: anywhere; }
blockquote { margin: 8px 0; padding-left: 8px; border-left: 1px solid #9e8962; } cite { display: block; font-style: normal; }
</style>
