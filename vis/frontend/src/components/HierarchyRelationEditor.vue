<template>
  <aside class="hierarchy-relation-editor" aria-label="层级关系校订">
    <header>
      <button class="editor-toggle" type="button" title="调整上下级关系" aria-label="调整上下级关系" :aria-pressed="enabled" :disabled="busy" @click="$emit('toggle')">调整层级</button>
    </header>
    <div v-if="enabled" v-show="!collapsed && !dragging" class="editor-body">
      <div class="panel-heading"><strong>调整上下级关系</strong><button type="button" @click="collapsed = true">收起</button></div>
      <nav class="editor-sections" aria-label="关系校订工具">
        <button v-for="section in sections" :key="section.id" type="button" :aria-pressed="activeSection === section.id" @click="showSection(section.id)">{{ section.label }}<span v-if="section.id === 'draft' && state?.draft?.group_count"> {{ state.draft.group_count }}</span></button>
      </nav>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <section v-show="activeSection === 'edit'" aria-label="编辑关系">
      <label v-if="candidates.length">选择要纠正的原关系
        <select :disabled="busy" :value="proposal?.relationId || ''" @change="$emit('choose-relation', Number($event.target.value))">
          <option value="" disabled>请选择原关系</option>
          <option v-for="item in candidates" :key="item.relationId" :value="item.relationId">{{ titleOf(item.oldParentId) }} → 当前机构（关系 {{ item.relationId }}）</option>
        </select>
      </label>
      <form v-if="proposal" @submit.prevent="preview">
        <p class="proposal"><strong>{{ proposal.childTitle }}</strong><br>{{ proposal.oldParentTitle }} → {{ proposal.parentTitle }}</p>
        <p v-if="proposal.originalTime || proposal.newParentTime">原上级纪年：{{ proposal.originalTime || '未注明' }}<br>新上级引用纪年：{{ proposal.newParentTime || '未注明' }}</p>
        <p>虚线节点及连线为待确认预览。保留原关系纪年；保存草稿记录修改，提交后才写入数据库。</p>
        <label>修改理由（选填）<textarea v-model="reason" rows="2" :disabled="busy" /></label>
        <details><summary>补充原文证据（可选）</summary>
          <p>留空沿用原关系的证据。</p>
          <label>引文<textarea v-model="quotation" rows="3" :disabled="busy" /></label>
          <label>出处<input v-model="citation" :disabled="busy"></label>
        </details>
        <div class="commands"><button type="submit" :disabled="busy">保存草稿并预览</button><button type="button" :disabled="busy" @click="$emit('cancel')">取消本次选择</button></div>
      </form>
      </section>
      <section v-show="activeSection === 'draft'" aria-label="全部草稿">
        <div class="commands">
          <button type="button" :disabled="busy || !state?.draft?.can_undo" @click="$emit('workspace-action', 'undo')">撤销</button>
          <button type="button" :disabled="busy || !state?.draft?.can_redo" @click="$emit('workspace-action', 'redo')">重做</button>
          <button type="button" :disabled="busy || !state?.draft?.total_group_count" @click="$emit('workspace-action', 'discard')">放弃全部草稿</button>
        </div>
        <p v-if="!groups.length">暂无草稿。</p>
        <ol>
          <li v-for="group in groups" :key="group.group_id" :class="{ inactive: group.position > state.draft.cursor }">
            <strong>{{ group.label }}</strong><span v-if="group.position > state.draft.cursor">（已撤销）</span>
            <p>{{ group.reason }}</p>
            <details><summary>{{ group.operations?.length || 0 }} 项操作与证据</summary>
              <div v-for="(operation, index) in group.operations" :key="index" class="operation">
                <span>{{ operation.automatic ? '自动联动' : '人工修改' }}</span>
                <strong>{{ operationLabel(operation) }}</strong>
                <dl><template v-for="change in operationChanges(operation)" :key="change.field"><dt>{{ change.label }}</dt><dd>{{ valueText(change.before) }} → {{ valueText(change.after) }}</dd></template></dl>
              </div>
              <blockquote v-for="(evidence, index) in group.evidence || []" :key="index">{{ evidence.quotation }}<cite>{{ evidence.citation }}</cite></blockquote>
            </details>
            <button type="button" :disabled="busy" @click="$emit('remove-group', group.group_id)">移除此组</button>
          </li>
        </ol>
        <template v-if="state?.draft?.group_count">
          <p>提交将包含工作区全部有效草稿，包括其他视图的修改。</p>
          <label>提交说明<input v-model="commitSummary" :disabled="busy" placeholder="可留空，由草稿生成说明"></label>
          <button type="button" :disabled="busy" @click="$emit('commit', revisionCommitSummary(commitSummary, state?.draft))">提交全部草稿</button>
        </template>
      </section>
      <section v-show="activeSection === 'history'" aria-label="版本历史与恢复">
        <p>恢复到所选版本，保留历史记录。</p>
        <label>选择版本<select v-model="restoreHash" :disabled="busy"><option value="">请选择版本</option><option v-for="commit in commits" :key="commit.hash" :value="commit.hash">{{ commit.hash === state?.head ? '当前 · ' : '' }}{{ commit.summary }} · {{ commit.hash.slice(0, 8) }}</option></select></label>
        <button type="button" :disabled="busy || !restoreHash || restoreHash === state?.head" @click="$emit('restore', restoreHash)">恢复所选版本</button>
      </section>
    </div>
    <button v-if="enabled && collapsed && !dragging" class="reopen-panel" type="button" @click="collapsed = false">展开校订面板</button>
  </aside>
</template>

<script setup>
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
const titleOf = id => props.entityOptions.find(entity => entity.id === id)?.title || `机构 ${id}`;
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
const fields = {subject_id: '上级时间点', object_id: '下级时间点', relation_type: '关系类型', quotation: '引文', citation: '出处', note: '说明', time: '纪年', event: '事件', event_type: '事件类型', lifecycle_effect: '存废影响', title: '名称', type: '类型', staff_quota: '员额', staff_type: '人员类型', entity_id: '实体', year_start: '起始年', year_end: '结束年', attr_grade: '品级', attr_category: '类别', attr_officer_type: '官吏类别'};
/**
 * 将底层表操作动作与目标表名格式化为中文标签。
 * @param {object} operation 底层表变更对象
 * @returns {string} 中文操作标签
 */
function operationLabel(operation) {
  return `${({insert: '新增', update: '修改', delete: '删除'})[operation.action] || operation.action}${({Entities: '实体', Relationships: '关系', Timepoints: '时间点', Citations: '引用', NormalizedTimes: '纪年'})[operation.target_table] || operation.target_table} #${operation.target_id}`;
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
function valueText(value) { return value == null || value === '' ? '未填写' : typeof value === 'object' ? JSON.stringify(value) : String(value); }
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
.reopen-panel { position: absolute; right: 0; top: var(--editor-panel-top, 85px); background: #f5f3ec url('../assets/latest-timeline/paper.png') center/cover; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 2px solid #a23a26; outline-offset: 2px; }
.editor-body { position: absolute; top: var(--editor-panel-top, 85px); right: 0; box-sizing: border-box; width: 100%; pointer-events: auto; padding: 14px; border: 1px solid #563905; background: #f5f3ec url('../assets/latest-timeline/paper.png') center/cover; max-height: min(540px, var(--editor-panel-max-height, 65vh)); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #918069 transparent; overflow-wrap: anywhere; }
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
