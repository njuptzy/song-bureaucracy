<template>
  <div class="revision-ui" :class="{ 'is-editing': editMode, 'latest-layout': hideToolbar }" :style="panelStyle">
    <nav v-if="!hideToolbar" class="revision-toolbar" aria-label="修订工具">
      <button
        class="toolbar-command edit-command"
        :class="{ active: editMode }"
        type="button"
        :disabled="state?.edit_locked"
        :title="state?.lock_reason || (editMode ? '退出修改模式' : '进入修改模式')"
        @click="$emit('toggle-edit')"
      >
        <span class="command-mark">校</span>{{ editMode ? "退出修改" : "进入修改" }}
      </button>
      <button
        class="toolbar-command"
        :class="{ active: drawer === 'workspace' }"
        type="button"
        title="查看草稿修改工作区"
        @click="$emit('toggle-drawer', 'workspace')"
      >
        修改工作区<span v-if="draftCount" class="draft-count">{{ draftCount }}</span>
      </button>
      <button
        class="toolbar-command"
        :class="{ active: drawer === 'history' }"
        type="button"
        title="查看线性提交历史"
        @click="$emit('toggle-drawer', 'history')"
      >提交历史</button>
    </nav>

    <div v-if="state?.edit_locked" class="revision-lock" role="alert">
      {{ state.lock_reason }}
    </div>

    <div v-if="editMode && connectionMode" class="connection-guide">
      <span class="connection-step" :class="{ done: connectSource }">1 来源</span>
      <span class="guide-line"></span>
      <span class="connection-step" :class="{ done: connectTarget }">2 目标</span>
      <button type="button" class="text-command" @click="$emit('cancel-connect')">取消连接</button>
    </div>

    <section v-if="hideToolbar && isTimelineSelection && !drawer && editMode && !connectionMode" class="selection-editor event-revision" aria-label="演变校订区域">
      <HierarchyPanelFrame class="correction-border" :notch-end="102"/>
      <header class="compact-heading"><h2>演变校订</h2><button class="correction-close" aria-label="关闭演变校订" title="关闭演变校订" @click="$emit('toggle-edit')"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></header>
      <div class="revision-form-scroll">
        <details class="revision-event-description"><summary>事件说明</summary><p>{{ selection?.item?.description || selection?.item?.editableTarget?.values?.description || selectionTitle }}</p></details>
        <TimelineEventFields ref="eventFieldsRef" :model="eventForm" :entities="data?.entities || []" :lifecycle="lifecycleSource" :lifecycle-target="lifecycleTarget" advanced @update:lifecycle-target="lifecycleTarget=$event" @locate="$emit('locate-timepoint',$event)" />
        <section class="revision-evidence-fields">
          <div class="evidence-mode"><label v-if="existingEvidence.length"><input type="radio" v-model="evidenceMode" value="existing" />已有依据</label><label><input type="radio" v-model="evidenceMode" value="new" />补充依据</label></div>
          <fieldset v-if="evidenceMode==='existing'" class="evidence-choices"><legend>选择修订依据（可多选）</legend><label v-for="item in existingEvidence" :key="item.id"><input type="checkbox" v-model="existingCitationIds" :value="item.id" :aria-label="item.citation"/><span>{{ item.citation }}<small>{{ item.quotation }}</small></span></label></fieldset>
          <template v-else><input v-model="evidence.citation" aria-label="证据出处" placeholder="出处" /><textarea v-model="evidence.quotation" aria-label="逐字引文" rows="2" placeholder="逐字引文"/><input v-model="evidence.note" aria-label="证据说明" placeholder="证据说明（选填）" /></template>
          <label>修改理由（选填）<textarea v-model="reason" aria-label="修改理由" rows="2" placeholder="可留空；留空时历史按操作类型回退"/></label>
        </section>
      </div>
      <footer class="compact-footer"><span role="status" :class="{'has-error':localError}">{{ localError || '输入已暂存，切换记录不会丢失；保存草稿后可预览' }}</span><button :disabled="busy" @click="resetSelection(selection)">重置</button><button class="save-compact" :disabled="busy || state?.edit_locked" @click="submitSelection">{{busy?'保存中…':'保存草稿'}}</button></footer>
    </section>

    <section v-if="hideToolbar && !isTimelineSelection && !advancedEditor && !drawer && editMode && !connectionMode" class="selection-editor compact-correction" :class="{'event-correction':isTimelineSelection}" aria-label="演变校订区域">
      <HierarchyPanelFrame class="correction-border" :notch-end="102"/>
      <header class="compact-heading"><h2>演变校订</h2><button class="correction-close" aria-label="关闭演变校订" title="关闭演变校订" @click="$emit('toggle-edit')"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></header>
      <div class="compact-context"><span>{{ selection ? `所选：${selectionTitle}` : '请在泳道或待归类列表中选择记录' }}</span><button v-if="selection" @click="advancedEditor=true">更多字段</button></div>
      <template v-if="selection && isEditableSelection">
        <TimelineEventFields v-if="isTimelineSelection" :model="eventForm" /><div v-else-if="isTimepointSelection" class="compact-fields"><label><span>时间</span><input aria-label="校订时间" v-model="timeForm.time" @input="normalizeTime" /></label><label><span>类型</span><select aria-label="校订事件类型" v-model="timeForm.event_type"><option v-for="item in eventTypeOptions" :key="item.value" :value="item.value">{{ item.label }}</option></select></label></div>
        <div v-else class="compact-fields"><label><span>来源</span><select aria-label="校订来源时间点" v-model="relationForm.subject_id"><option v-for="point in compatibleSourceTimepoints" :key="point.id" :value="point.id">{{ point.label }}</option></select></label><label><span>目标</span><select aria-label="校订目标时间点" v-model="relationForm.object_id"><option v-for="point in compatibleTargetTimepoints" :key="point.id" :value="point.id">{{ point.label }}</option></select></label></div>
        <div class="compact-evidence"><template v-if="compactCitation"><div>原文依据　“{{ compactCitation.quotation || '未载引文' }}”</div><div>{{ compactCitation.citation }}</div></template><span v-else>本条尚无可关联引文，请在“更多字段”补充依据。</span></div>
        <input class="compact-reason" aria-label="修改说明" v-model="reason" placeholder="修改说明：填写调整内容及依据…" />
        <footer class="compact-footer"><span :class="{'has-error':localError}">{{ localError || '暂存至修改工作区' }}</span><button @click="resetSelection(selection)">重置</button><button class="save-compact" :disabled="busy" @click="submitSelection">保存草稿</button></footer>
      </template>
    </section>

    <section v-if="(!hideToolbar || advancedEditor) && !(hideToolbar && isTimelineSelection) && !drawer && editMode && !connectionMode" class="selection-editor" aria-label="演变校订区域">
      <fieldset class="editor-frame">
        <legend class="editor-heading editor-frame-title">
          <strong>演变校订</strong><button v-if="hideToolbar" class="text-command" @click="advancedEditor=false">收起</button>
        </legend>
        <div class="editor-frame-scroll">
          <template v-if="selection && isEditableSelection">
            <header class="editor-context-heading">
              <div>
                <span class="editor-kicker">{{ editorKicker }}</span>
                <strong>{{ selectionTitle }}</strong>
              </div>
              <button type="button" class="icon-command" title="清空当前选择" @click="$emit('clear-selection')">×</button>
            </header>

            <TimelineEventFields v-if="isTimelineSelection" :model="eventForm" :entities="data?.entities || []" :lifecycle="lifecycleSource" :lifecycle-target="lifecycleTarget" advanced @update:lifecycle-target="lifecycleTarget=$event" @locate="$emit('locate-timepoint',$event)" /><template v-else-if="isTimepointSelection">
              <div class="editor-tabs" role="tablist">
                <button v-for="item in timepointActions" :key="item.value" type="button"
                  :class="{ active: action === item.value }" @click="action = item.value">{{ item.label }}</button>
              </div>
              <div v-if="action !== 'delete'" class="form-grid">
                <label class="field field-wide">
                  <span>原文纪年</span>
                  <input v-model="timeForm.time" type="text" @input="normalizeTime" />
                </label>
                <div class="normalized-time field-wide">
                  <span>{{ normalizedLabel }}</span>
                  <small>{{ normalizedTime?.parse_note || '输入纪年后即时解析' }}</small>
                </div>
                <label class="field field-wide">
                  <span>事件</span>
                  <textarea v-model="timeForm.event" rows="3"></textarea>
                </label>
                <label class="field">
                  <span>事件类型</span>
                  <select v-model="timeForm.event_type">
                    <option v-for="item in eventTypeOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
                  </select>
                </label>
                <label class="field">
                  <span>机构状态</span>
                  <select v-model="timeForm.lifecycle_effect">
                    <option v-for="item in lifecycleEffectOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
                  </select>
                </label>
                <label v-if="action === 'insert'" class="field">
                  <span>插入位置</span>
                  <select v-model="insertPosition">
                    <option value="after">当前点之后</option>
                    <option value="before">当前点之前</option>
                  </select>
                </label>
                <label class="field"><span>属性分类</span><input v-model="timeForm.attr_category" type="text" /></label>
                <label class="field"><span>官员类型</span><input v-model="timeForm.attr_officer_type" type="text" /></label>
                <label class="field"><span>品级</span><input v-model="timeForm.attr_grade" type="text" /></label>
              </div>
              <p v-else class="impact-copy">
                删除会把关联关系、引用、标准化时间和链指针调整作为一个不可拆分的操作组加入草稿。
              </p>
            </template>

            <template v-else>
              <div class="editor-tabs" role="tablist">
                <button type="button" :class="{ active: action === 'update' }" @click="action = 'update'">调整关系</button>
                <button type="button" :class="{ active: action === 'delete' }" @click="action = 'delete'">删除</button>
              </div>
              <div v-if="action === 'update'" class="relation-endpoints">
                <label v-if="isEvolutionRelationForm" class="field field-wide"><span>变化类型</span><select v-model="relationForm.relation_subtype">
                  <option value="">未分类（选填）</option>
                  <option v-for="item in RELATION_SUBTYPES" :key="item.value" :value="item.value">{{ item.label }}</option>
                </select></label>
                <label class="field field-wide"><span>{{ isStaffRelationSelection ? '所属机构时间点' : '来源时间点' }}</span><select v-model="relationForm.subject_id">
                  <option v-for="point in compatibleSourceTimepoints" :key="point.id" :value="point.id">{{ point.label }}</option>
                </select></label>
                <button v-if="!isStaffRelationSelection" type="button" class="swap-command" title="交换来源和目标方向" @click="swapRelation">⇄ 交换方向</button>
                <label class="field field-wide"><span>{{ isStaffRelationSelection ? '官职时间点' : '目标时间点' }}</span><select v-model="relationForm.object_id">
                  <option v-for="point in compatibleTargetTimepoints" :key="point.id" :value="point.id">{{ point.label }}</option>
                </select></label>
                <template v-if="isStaffRelationSelection">
                  <label class="field"><span>员额</span><input v-model="relationForm.staff_quota" type="text" placeholder="未载则留空" /></label>
                  <label class="field"><span>人员类型</span><input v-model="relationForm.staff_type" type="text" placeholder="未定则留空" /></label>
                </template>
              </div>
              <p v-else class="impact-copy">删除关系不会删除端点时间点；关系引用会作为自动联动一并移除。</p>
            </template>

            <div class="evidence-section">
              <label class="field field-wide"><span>修改理由（选填）</span><textarea v-model="reason" rows="2" placeholder="可留空"></textarea></label>
              <div v-if="existingEvidence.length && action !== 'insert'" class="evidence-mode">
                <label><input v-model="evidenceMode" type="radio" value="existing" /> 关联已有证据</label>
                <label><input v-model="evidenceMode" type="radio" value="new" /> 新增证据</label>
              </div>
              <label v-if="evidenceMode === 'existing'" class="field field-wide"><span>已有证据</span><select v-model="existingCitationId">
                <option v-for="item in existingEvidence" :key="item.id" :value="item.id">{{ item.citation || item.quotation }}</option>
              </select></label>
              <template v-else>
                <label class="field field-wide"><span>出处</span><input v-model="evidence.citation" type="text" placeholder="书名、卷次或条目来源" /></label>
                <label class="field field-wide"><span>逐字引文</span><textarea v-model="evidence.quotation" rows="3"></textarea></label>
                <label class="field field-wide"><span>证据说明</span><input v-model="evidence.note" type="text" /></label>
              </template>
            </div>
            <footer class="editor-footer">
              <span class="form-error">{{ localError }}</span>
              <button class="primary-command" type="button" :disabled="busy" @click="submitSelection">加入草稿</button>
            </footer>
          </template>
          <div v-else-if="selection" class="drawer-empty">
            该改隶事件由上下级关系变化派生，请在对应关系记录中校订。
          </div>
          <div v-else class="drawer-empty">选择泳道中的节点或“待归类”中的记录，查看并校订其类型、时间与依据。</div>
        </div>
      </fieldset>
    </section>

    <section v-if="!drawer && editMode && connectionMode" class="selection-editor connection-editor" aria-label="新建关系区域">
      <fieldset class="editor-frame">
        <legend class="editor-heading editor-frame-title"><strong>新建{{ connectRelationType }}</strong></legend>
        <div class="editor-frame-scroll">
          <template v-if="connectSource && connectTarget">
            <header class="editor-context-heading"><strong>{{ connectLabel }}</strong></header>
            <label class="field field-wide"><span>关系类型</span>
              <select v-model="connectRelationType">
                <option v-for="type in INSERTABLE_RELATION_TYPES" :key="type" :value="type">{{ type }}</option>
              </select>
            </label>
            <label v-if="connectRelationType === '前后演变'" class="field field-wide"><span>变化类型</span>
              <select v-model="connectRelationSubtype">
                <option value="">未分类（选填）</option>
                <option v-for="item in RELATION_SUBTYPES" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
            <template v-if="connectRelationType === '编制隶属'">
              <label class="field"><span>员额</span><input v-model="connectStaffQuota" type="number" min="0" placeholder="未载可留空" /></label>
              <label class="field"><span>人员类型</span><input v-model="connectStaffType" type="text" placeholder="如 官、吏" /></label>
            </template>
            <label class="field field-wide"><span>关系说明</span><input v-model="connectQuotation" type="text" /></label>
            <label class="field field-wide"><span>修改理由（选填）</span><textarea v-model="connectReason" rows="2" placeholder="可留空"></textarea></label>
            <label class="field field-wide"><span>出处</span><input v-model="connectEvidence.citation" type="text" /></label>
            <label class="field field-wide"><span>逐字引文</span><textarea v-model="connectEvidence.quotation" rows="2"></textarea></label>
            <footer class="editor-footer">
              <span class="form-error">{{ localError }}</span>
              <button type="button" class="primary-command" @click="submitConnection">加入关系</button>
            </footer>
          </template>
        </div>
      </fieldset>
    </section>

    <aside v-if="drawer" class="revision-drawer" :aria-label="drawer === 'workspace' ? '修改工作区' : '提交历史'">
      <header class="drawer-heading">
        <div><span>{{ drawer === 'workspace' ? '当前判断' : '版本轨迹' }}</span><strong>{{ drawer === 'workspace' ? '修改工作区' : '提交历史' }}</strong></div>
        <button type="button" class="icon-command" title="关闭侧栏" @click="$emit('toggle-drawer', drawer)">×</button>
      </header>
      <template v-if="drawer === 'workspace'">
        <div class="workspace-controls">
          <button type="button" class="icon-command" title="撤销上一步" :disabled="!state?.draft?.can_undo" @click="$emit('workspace-action', 'undo')">↶</button>
          <button type="button" class="icon-command" title="重做下一步" :disabled="!state?.draft?.can_redo" @click="$emit('workspace-action', 'redo')">↷</button>
          <button type="button" class="text-command" :disabled="!state?.draft?.total_group_count" @click="$emit('workspace-action', 'discard')">全部放弃</button>
          <button type="button" class="text-command connect-command" @click="$emit('toggle-connect')">连接时间点</button>
        </div>
        <div v-if="!groups.length" class="drawer-empty">选中演变图中的时间点或关系，开始记录校订判断。</div>
        <ol v-else class="draft-list">
          <li v-for="group in groups" :key="group.group_id" :class="{ inactive: group.position > state.draft.cursor }">
            <div class="draft-line"><strong>{{ group.label }}</strong><button type="button" class="icon-command" title="移除此操作组" @click="$emit('remove-group', group.group_id)">×</button></div>
            <p>{{ group.reason }}</p>
            <div class="operation-summary">
              <span>{{ manualCount(group) }} 项人工修改</span><span>{{ automaticCount(group) }} 项自动联动</span>
            </div>
            <details class="group-differences">
              <summary>查看差异与证据</summary>
              <div v-for="operation in group.operations" :key="`${operation.operation_order}:${operation.target_id}`" class="operation-detail" :class="{ automatic: operation.automatic }">
                <div class="operation-title">
                  <span>{{ operation.automatic ? "自动联动" : "人工修改" }}</span>
                  <strong>{{ operationLabel(operation) }}</strong>
                </div>
                <dl v-if="fieldChanges(operation).length" class="field-differences">
                  <template v-for="change in fieldChanges(operation)" :key="change.field">
                    <dt>{{ fieldLabel(change.field) }}</dt>
                    <dd><del>{{ valueText(change.before,change.field) }}</del><span>→</span><ins>{{ valueText(change.after,change.field) }}</ins></dd>
                  </template>
                </dl>
              </div>
              <div v-if="group.evidence?.length" class="group-evidence">
                <span>证据</span>
                <blockquote v-for="(item, index) in group.evidence" :key="index">
                  <cite>{{ item.citation }}</cite>{{ item.quotation }}
                </blockquote>
              </div>
            </details>
          </li>
        </ol>
        <div v-if="groups.length" class="commit-section">
          <details class="commit-note"><summary>提交说明{{ commitSummary ? '（已填写）' : '（默认汇总草稿理由或操作类型）' }}</summary><label class="field field-wide"><textarea aria-label="提交说明" v-model="commitSummary" rows="2" :placeholder="revisionCommitSummary('',state?.draft) || '概括这一组完整历史判断'"></textarea></label></details>
          <button type="button" class="primary-command" :disabled="busy || !activeGroupCount" @click="$emit('commit', revisionCommitSummary(commitSummary,state?.draft))">提交全部草稿</button>
        </div>
      </template>
      <template v-else>
        <p class="history-explanation">包含系统基线、维护修复与人工提交；保存草稿不会产生提交。</p><div v-if="!commits.length" class="drawer-empty">尚无提交历史。</div>
        <ol v-else class="history-list">
          <li v-for="commit in commits" :key="commit.hash" :class="{ head: commit.hash === state?.head }">
            <div class="history-origin"><span :data-origin="commit.origin">{{ commit.origin_label || '来源未记录' }}</span><span v-if="commit.hash === state?.head">当前版本</span></div><div class="history-line"><strong>{{ commit.summary }}</strong><code>{{ commit.hash.slice(0, 8) }}</code></div>
            <p>{{ commit.origin_source || '操作来源未记录' }}</p><p>{{ formatDate(commit.created_at) }} · {{ commit.operation_count }} 项操作</p>
            <div class="history-actions">
              <button v-if="!commit.is_baseline && commit.hash !== state?.head" type="button" class="text-command" @click="$emit('restore', commit.hash)">恢复至此版本</button>
              <button v-else-if="commit.is_baseline && commit.hash !== state?.head" type="button" class="text-command" @click="$emit('restore', commit.hash)">恢复至初始基线</button>
              <button v-if="!commit.is_baseline && commit.hash === state?.head" type="button" class="text-command danger-command" :disabled="busy" @click="$emit('delete-commit', commit)">删除此提交</button>
            </div>
          </li>
        </ol>
      </template>
    </aside>

    <div v-if="error" class="revision-toast" role="alert">{{ error }}</div>
  </div>
</template>

<script setup>
import {backingTimepointId,timelineFieldValue,normalizeEventTimeInput} from '../utils/event_timeline.js';
import TimelineEventFields from "./TimelineEventFields.vue";
import HierarchyPanelFrame from "./HierarchyPanelFrame.vue";
import { computed, reactive, ref, watch, nextTick } from "vue";
import {rememberRevisionForm,recalledRevisionForm,forgetRevisionForm} from '../utils/revision_form_cache.js';
import {revisionCommitSummary} from '../utils/revision_patch.js';
import { revisionPost } from "../utils/revision_api";
import { RELATION_SUBTYPES, EVENT_TYPE_OPTIONS as eventTypeOptions, LIFECYCLE_EFFECT_OPTIONS as lifecycleEffectOptions } from "../utils/relation_edit.js";

const props = defineProps({
  editMode: { type: Boolean, default: false },
  drawer: { type: String, default: "" },
  state: { type: Object, default: null },
  commits: { type: Array, default: () => [] },
  selection: { type: Object, default: null },
  data: { type: Object, default: null },
  busy: { type: Boolean, default: false },
  error: { type: String, default: "" },
  connectionMode: { type: Boolean, default: false },
  connectSource: { type: Object, default: null },
  connectTarget: { type: Object, default: null },
  panelStyle: { type: Object, default: () => ({}) },
  hideToolbar: { type: Boolean, default: false },
  focusField: {type:Object,default:null},
});
const emit = defineEmits([
  "toggle-edit", "toggle-drawer", "clear-selection", "add-operation", "workspace-action", "locate-timepoint",
  "remove-group", "commit", "restore", "delete-commit", "toggle-connect", "cancel-connect", "add-connection",
]);

const timepointActions = [
  { value: "update", label: "编辑" },
  { value: "insert", label: "新增相邻" },
  { value: "delete", label: "删除" },
];
const action = ref("update");
const insertPosition = ref("after");
const reason = ref("");
const evidenceMode = ref("new");
const existingCitationId = ref(null);
const existingCitationIds=ref([]);
const eventFieldsRef=ref(null);
const normalizedTime = ref(null);
const localError = ref("");
const commitSummary = ref("");
const connectReason = ref("");
// 连接两个时间点时可新增的关系类型（与 revision_store.INSERTABLE_RELATION_TYPES 一致）。
const INSERTABLE_RELATION_TYPES = ["前后演变", "编制隶属"];
const connectRelationType = ref("前后演变");
const connectRelationSubtype = ref("");
const connectStaffQuota = ref("");
const connectStaffType = ref("");
const connectQuotation = ref("");
const connectEvidence = reactive({ citation: "", quotation: "" });
const eventForm=reactive({lane:null,event_type:'unclassified',time_type:'unknown',event_time:null,entity_id:null,source_entity_id:null,target_entity_id:null,relation_type:null,staff_type:null,staff_quota:null,review_status:'pending',lifecycle_effect:null});
const timeForm = reactive({
  time: "",
  event: "",
  event_type: "record",
  lifecycle_effect: "preserve",
  attr_category: "",
  attr_officer_type: "",
  attr_grade: "",
});
const relationForm = reactive({
  subject_id: null,
  object_id: null,
  staff_quota: "",
  staff_type: "",
  relation_type: "",
  relation_subtype: "",
});
// 前后演变（含旧的“演变·…”写法）编辑时须写明变化类型
const isEvolutionRelationForm = computed(() => relationForm.relation_type === "前后演变" || String(relationForm.relation_type || "").startsWith("演变·"));
const evidence = reactive({ citation: "", quotation: "", note: "" });
let normalizeTimer = null;

const advancedEditor=ref(false);
const compactCitation=computed(()=>existingEvidence.value.find(c=>c.id===existingCitationId.value)||existingEvidence.value[0]);
const draftCount = computed(() => props.state?.draft?.group_count || 0);
const groups = computed(() => props.state?.draft?.groups || []);
const activeGroupCount = computed(() => props.state?.draft?.group_count || 0);
const editableTarget = computed(() => props.selection?.item?.editableTarget || null);
const isEditableSelection = computed(() => (
  props.selection?.kind !== "composite-event" || Boolean(editableTarget.value)
));
const targetTable = computed(() => editableTarget.value?.table
  || (props.selection?.kind === "timepoint" ? "Timepoints" : "Relationships"));
const isTimelineSelection=computed(()=>targetTable.value === "TimelineEvents");
const timepointById=computed(()=>{
 const map=new Map();
 // 客户端时间点按实体分桶存放，行里没有 entity_id，这里从桶键补上，
 // 否则“写入 T1090”这种选择器只能显示编号，看不出是哪个机构。
 for(const [entityId,rows] of Object.entries(props.data?.timepoints||{}))for(const row of rows||[])if(row?.id!=null)map.set(row.id,{...row,entity_id:row.entity_id??Number(entityId)});
 return map;
});
// 事件字段里的“存废影响”写在来源时间点上：只有一个来源时才能直接写回。
const lifecycleSource=computed(()=>{
 if(!isTimelineSelection.value)return null;
 const refs=(editableTarget.value?.values?.source_record_ids||[]).filter(item=>item?.table==='Timepoints'&&item.id!=null);
 const {id,count}=backingTimepointId(refs);
 const entityTitles=new Map((props.data?.entities||[]).map(entity=>[String(entity.id),entity.title]));
 // 每条来源时间点带上编号与所属对象，界面上给“前往”按钮直接跳过去改。
 const points=refs.map(item=>{
  const row=timepointById.value.get(item.id);
  const title=entityTitles.get(String(row?.entity_id));
  return {id:item.id,entityId:row?.entity_id==null?null:Number(row.entity_id),label:`T${item.id}${title?`·${title}`:''}${row?.time?`·${row.time}`:''}（当前 ${row?.lifecycle_effect||'preserve'}）`,effect:row?.lifecycle_effect||'preserve'};
 });
 if(!id)return {id:null,supported:points.length>0,row:null,points,multi:points.length>1,note:count
   ?`本事件由 ${count} 个时间点派生（${points.map(point=>`T${point.id}`).join('、')}）：机构状态写在时间点上，选好“写入到”哪一个时间点再改`
   :'本事件没有可写回的时间点（它不由时间点派生），机构状态请到所属时间点上修改'};
 return {id,supported:true,row:timepointById.value.get(id)||null,points,multi:false,note:''};
});
// 多来源事件：机构状态必须写到当前页面对象对应的时间点。
// source_record_ids 的顺序只是派生记录顺序，不能据此判断用户正在修改哪一端。
const lifecycleTarget=ref(null);
const selectionEntityId=computed(()=>{
 const candidates=[props.selection?.entityId,props.selection?.item?.entityId,props.selection?.item?.entity_id];
 const value=candidates.find(item=>item!=null&&item!=='');
 return value==null?null:Number(value);
});
watch([lifecycleSource,selectionEntityId],([source,entityId])=>{
 if(!source?.multi){lifecycleTarget.value=null;return;}
 const current=source.points?.find(point=>entityId!=null&&Number(point.entityId)===entityId);
 lifecycleTarget.value=current?.id??source.points?.[0]?.id??null;
},{immediate:true});
// 切换“写入到”的时间点后，把下拉同步成那个时间点的当前状态，
// 否则显示的是事件自己的状态，改完还会被判定成“字段尚未修改”。
watch([lifecycleSource,lifecycleTarget],([source,target])=>{
 if(!source?.supported)return;
 const id=source.multi?target:source.id;
 const row=id!=null?timepointById.value.get(id):null;
 if(row)eventForm.lifecycle_effect=row.lifecycle_effect||'preserve';
},{immediate:true});
const isTimepointSelection = computed(() => targetTable.value === "Timepoints");
const isStaffRelationSelection = computed(() => editableTarget.value?.editorType === "staff_relation");
const originalSelectionId = computed(() => (
  editableTarget.value?.id
  ?? props.selection?.item?._revision_original_id
  ?? props.selection?.item?.revisionOriginalId
  ?? props.selection?.id
));
const selectionTitle = computed(() => {
  if (isTimepointSelection.value) {
    const entity = (props.data?.entities || []).find((item) => item.id === props.selection.entityId);
    const values = editableTarget.value?.values || props.selection?.item || {};
    return `${entity?.title || props.selection?.item?.subject?.title || "时间点"} · ${values.rawTime || values.raw_time || values.time || props.selection?.item?.eventTime || "年代未明"}`;
  }
  return props.selection?.item?.displayTitle || props.selection?.item?.label
    || (isStaffRelationSelection.value ? "编制隶属" : "前后演变");
});
const editorKicker = computed(() => {
  const editorType = editableTarget.value?.editorType;
  return {
    timeline_event: "事件字段校订",
    institution_timepoint: "机构时间点校订",
    staff_timepoint: "官职与职级校订",
    duty_timepoint: "职责时间点校订",
    affiliation_relation: "隶属关系校订",
    institution_relation: "机构演变关系校订",
    staff_relation: "编制隶属校订",
  }[editorType] || (isTimepointSelection.value ? "时间点校订" : "演变关系校订");
});
const evidenceKey = computed(() => `${isTimelineSelection.value ? "V" : isTimepointSelection.value ? "T" : "R"}${originalSelectionId.value}`);
const existingEvidence = computed(() => [...new Map([evidenceKey.value,...(isTimelineSelection.value?props.selection?.item?.evidenceKeys || []:[])].flatMap(key=>props.data?.citations?.[key] || []).filter(item=>item.id!=null && (!isTimelineSelection.value || (editableTarget.value?.values?.event_evidence_ids || []).includes(item.id) || props.data?.citations?.[evidenceKey.value]?.some(c=>c.id===item.id))).map(item=>[item.id,item])).values()]);
const allEditableTimepoints = computed(() => {
  const points = [];
  const entityMap = new Map((props.data?.entities || []).map((entity) => [entity.id, entity]));
  for (const [entityId, rows] of Object.entries(props.data?.timepoints || {})) {
    const entity = entityMap.get(Number(entityId)) || entityMap.get(entityId);
    for (const row of rows || []) {
      if (String(row.id).includes(":")) continue;
      points.push({
        id: row.id,
        entityType: entity?.type || "",
        label: `${entity?.title || entityId} · ${row.time || row.raw_time || "年代未明"}`,
      });
    }
  }
  return points;
});
const relationEndpointType = (role) => {
  if (isStaffRelationSelection.value) return role === "source" ? "机构" : "官职";
  const endpoints = role === "source"
    ? props.selection?.item?.sourceEndpoints
    : props.selection?.item?.targetEndpoints;
  return endpoints?.[0]?.type || "";
};
const compatibleSourceTimepoints = computed(() => {
  const type = relationEndpointType("source");
  return allEditableTimepoints.value.filter((point) => !type || point.entityType === type);
});
const compatibleTargetTimepoints = computed(() => {
  const type = relationEndpointType("target");
  return allEditableTimepoints.value.filter((point) => !type || point.entityType === type);
});
const normalizedLabel = computed(() => {
  const item = normalizedTime.value;
  if (!item) return "等待解析";
  if (item.year_start == null) return `${item.time_type} · 未解析出具体年份`;
  const span = item.year_end && item.year_end !== item.year_start ? `${item.year_start}—${item.year_end}` : `${item.year_start}`;
  return `${span} 年 · ${item.time_type}`;
});
function connectEntityType(point) {
  return (props.data?.entities || []).find((item) => item.id === point?.entityId)?.type || "";
}

// 两端选定后按实体类型给出默认关系：机构 → 官职默认编制隶属，其余默认前后演变。
watch(() => [props.connectSource?.id, props.connectTarget?.id], () => {
  if (!props.connectSource || !props.connectTarget) return;
  connectRelationType.value = connectEntityType(props.connectSource) === "机构"
    && connectEntityType(props.connectTarget) === "官职"
    ? "编制隶属"
    : "前后演变";
  connectStaffQuota.value = "";
  connectStaffType.value = "";
  connectRelationSubtype.value = "";
});

const connectLabel = computed(() => {
  const title = (point) => {
    const entity = (props.data?.entities || []).find((item) => item.id === point?.entityId);
    return `${entity?.title || "?"} ${point?.item?.rawTime || point?.item?.time || ""}`;
  };
  return `${title(props.connectSource)} → ${title(props.connectTarget)}`;
});

let restoringForm=false,activeFormId=null,activeFormBaseline='';
const inMemoryForms=new Map();
function formStorage(){try{return window.sessionStorage;}catch{return null;}}
function formSnapshot(){return {eventForm:{...eventForm},reason:reason.value,evidenceMode:evidenceMode.value,existingCitationIds:[...existingCitationIds.value],evidence:{...evidence}};}
function rememberForm(){
 if(restoringForm||!activeFormId)return;
 const form=formSnapshot();inMemoryForms.set(activeFormId,{baseline:activeFormBaseline,form});
 rememberRevisionForm(formStorage(),activeFormId,activeFormBaseline,form);
}
function resetSelection(selection,restore=false) {
 restoringForm=true;
 activeFormId=null;
 existingCitationIds.value=[];
  advancedEditor.value=false;
  existingCitationId.value=null;
  Object.assign(evidence,{citation:"",quotation:"",note:""});
  action.value = "update";
  reason.value = "";
  localError.value = "";
  evidenceMode.value = "new";
  const item = selection?.item || {};
  const values = item.editableTarget?.values || item;
  if(item.editableTarget?.table==='TimelineEvents') {
    for(const key of Object.keys(eventForm))eventForm[key]=values[key] ?? null;
    eventForm.lifecycle_effect = lifecycleSource.value?.row?.lifecycle_effect || 'preserve';
  } else if ((item.editableTarget?.table || (selection?.kind === "timepoint" ? "Timepoints" : "Relationships")) === "Timepoints") {
    Object.assign(timeForm, {
      time: values.rawTime || values.raw_time || values.time || item.eventTime || "",
      event: values.event || item.displayTitle || "",
      event_type: values.event_type || values.eventType || item.subtype || "record",
      lifecycle_effect: values.lifecycle_effect || values.effect || "preserve",
      attr_category: values.attr_category || "",
      attr_officer_type: values.attr_officer_type || "",
      attr_grade: values.attr_grade || "",
    });
    normalizeTime();
  } else {
    relationForm.subject_id = values.subject_id ?? item.sourceTimepointId ?? item.source_timepoint_id;
    relationForm.object_id = values.object_id ?? item.targetTimepointId ?? item.target_timepoint_id;
    relationForm.staff_quota = values.staff_quota ?? "";
    relationForm.staff_type = values.staff_type ?? "";
    relationForm.relation_type = values.relation_type ?? item.relation_type ?? item.relationType ?? "";
    relationForm.relation_subtype = values.relation_subtype ?? item.relation_subtype ?? item.relationSubtype ?? "";
  }
  if (existingEvidence.value.length) {
    evidenceMode.value = "existing";
    existingCitationId.value = existingEvidence.value[0].id;
    existingCitationIds.value=[existingEvidence.value[0].id];
  }
  if(item.editableTarget?.table==='TimelineEvents'){
    activeFormId=String(item.editableTarget.id);activeFormBaseline=JSON.stringify(values);
    const memory=inMemoryForms.get(activeFormId);
    const saved=restore?(memory?.baseline===activeFormBaseline?memory.form:recalledRevisionForm(formStorage(),activeFormId,activeFormBaseline)):null;
    if(saved){Object.assign(eventForm,saved.eventForm);reason.value=saved.reason;evidenceMode.value=saved.evidenceMode;existingCitationIds.value=saved.existingCitationIds;Object.assign(evidence,saved.evidence);}
    else {inMemoryForms.delete(activeFormId);forgetRevisionForm(formStorage(),activeFormId);}
  }
  restoringForm=false;
}
watch(() => props.selection, (selection)=>{rememberForm();resetSelection(selection,true);}, { immediate:true,deep:false });
watch([eventForm,reason,evidenceMode,existingCitationIds,evidence],rememberForm,{deep:true,flush:'sync'});
watch(()=>props.focusField,async request=>{if(!request)return;await nextTick();eventFieldsRef.value?.focusField(request.field);},{flush:'post'});
watch(existingEvidence, items=>{if(items.length && !existingCitationId.value && !evidence.quotation){existingCitationId.value=items[0].id;if(!existingCitationIds.value.length)existingCitationIds.value=[items[0].id];evidenceMode.value="existing";}});

watch(action, (value) => {
  if (value === "insert") evidenceMode.value = "new";
});

function normalizeTime() {
  window.clearTimeout(normalizeTimer);
  normalizeTimer = window.setTimeout(async () => {
    try {
      normalizedTime.value = await revisionPost("/api/revisions/normalize-time", { time: timeForm.time });
    } catch {
      normalizedTime.value = null;
    }
  }, 180);
}

function evidencePayload() {
  if (evidenceMode.value === "existing") {
    return (isTimelineSelection.value?existingCitationIds.value:[existingCitationId.value]).map(id=>({mode:"existing",citation_id:id}));
  }
  return [{ mode: "new", ...evidence }];
}

function submitSelection() {
  localError.value = "";
  const id = originalSelectionId.value;
  let operation;
  const extraOperations=[];
  if (isTimelineSelection.value) {
    const values={...eventForm,staff_quota:eventForm.staff_quota===''?null:eventForm.staff_quota,event_time:normalizeEventTimeInput(eventForm.event_time,eventForm.time_type)};
    // 存废影响不是合同事件字段（TimelineEvents 白名单里没有），只能写回来源时间点。
    delete values.lifecycle_effect;
    const original=editableTarget.value?.values || {};
    const after=Object.fromEntries(Object.entries(values).filter(([key,value])=>value!==original[key] && !(key==='event_time' && value!=null && original[key]!=null && String(value)===String(original[key]))));
    // 存废影响写在来源时间点上（合同事件本身没有这个字段）。
    const lifecycle=lifecycleSource.value;
    const lifecycleTargetId=lifecycle?.multi?lifecycleTarget.value:lifecycle?.id;
    const lifecycleRow=lifecycleTargetId!=null?timepointById.value.get(lifecycleTargetId)||null:null;
    if(lifecycle?.supported && lifecycleTargetId!=null && eventForm.lifecycle_effect && eventForm.lifecycle_effect!==(lifecycleRow?.lifecycle_effect||null)){
      // 依据必须属于被改的那条事实：写到某个时间点时优先用该时间点自己的引用，
      // 否则后端会以“已有证据不属于当前事实”拒绝（它没有引用时才回落到你填的新增证据）。
      const own=(props.data?.citations?.[`T${lifecycleTargetId}`]||[]).filter(item=>item?.id!=null).slice(0,1)
        .map(item=>({mode:'existing',citation_id:item.id}));
      extraOperations.push({action:'update',target_table:'Timepoints',target_id:lifecycleTargetId,
        after:{lifecycle_effect:eventForm.lifecycle_effect},...(own.length?{evidence:own}:{})});
    }
    if(!Object.keys(after).length && !extraOperations.length){
      const source=lifecycleSource.value;
      const id=source?.multi?lifecycleTarget.value:source?.id;
      const row=id!=null?timepointById.value.get(id):null;
      const target=source?.points?.find(point=>point.id===id);
      localError.value=row?`字段尚未修改：「${target?.label||`T${id}`}」当前的机构状态就是 ${row.lifecycle_effect||'preserve'}，改成别的值再点“加入草稿”`:'字段尚未修改';
      return;
    }
    operation=Object.keys(after).length?{action:'update',target_table:'TimelineEvents',target_id:id,after}:null;
  } else if (isTimepointSelection.value) {
    if (action.value === "insert") {
      const selected = props.selection.item || {};
      const prevId = selected.prevId ?? selected.prev_id ?? null;
      const succId = selected.succId ?? selected.succ_id ?? null;
      operation = {
        action: "insert", target_table: "Timepoints",
        after: {
          entity_id: editableTarget.value?.values?.entity_id ?? props.selection.entityId,
          ...timeForm,
          prev_id: insertPosition.value === "after" ? id : prevId,
          succ_id: insertPosition.value === "after" ? succId : id,
        },
      };
    } else {
      operation = {
        action: action.value, target_table: "Timepoints", target_id: id,
        ...(action.value === "update" ? { after: { ...timeForm } } : {}),
      };
    }
  } else {
    operation = {
      action: action.value, target_table: "Relationships", target_id: id,
      ...(action.value === "update" ? {
        after: isStaffRelationSelection.value
          ? { subject_id: relationForm.subject_id, object_id: relationForm.object_id, staff_quota: relationForm.staff_quota, staff_type: relationForm.staff_type }
          : { subject_id: relationForm.subject_id, object_id: relationForm.object_id,
            ...(isEvolutionRelationForm.value ? { relation_subtype: relationForm.relation_subtype } : {}) },
      } : {}),
    };
  }
  const operations=[];
  if(operation){operation.evidence=evidencePayload();operations.push(operation);}
  for(const extra of extraOperations){if(!extra.evidence?.length)extra.evidence=evidencePayload();operations.push(extra);}
  if(!operations.length){localError.value='字段尚未修改';return;}
  // 每条操作检查自己的依据：改机构状态时会自动带上该时间点自己的引用，
  // 这时就不该再逼用户去填“出处+引文”（否则点“加入草稿”会被客户端拦下、什么都不提交）。
  // 依据选填：出处、引文都空着或没选已有证据的，就不附证据
  for(const op of operations)op.evidence=(op.evidence||[]).filter(item=>item.mode==='new'?String(item.citation||'').trim()||String(item.quotation||'').trim():item.citation_id!=null&&item.citation_id!=='');
  emit("add-operation", {
    label: `${action.value === "insert" ? "新增" : action.value === "delete" ? "删除" : "修改"}${isTimelineSelection.value ? "事件字段" : isTimepointSelection.value ? "时间点" : isStaffRelationSelection.value ? "编制关系" : "演变关系"}`,
    reason: reason.value,
    operations,
  });
}

function swapRelation() {
  [relationForm.subject_id, relationForm.object_id] = [relationForm.object_id, relationForm.subject_id];
}

function submitConnection() {
  const relationType = connectRelationType.value;
  const isStaff = relationType === "编制隶属";
  if (isStaff && (connectEntityType(props.connectSource) !== "机构" || connectEntityType(props.connectTarget) !== "官职")) {
    localError.value = "编制隶属须由机构（来源）指向官职（目标）";
    return;
  }
  const quota = String(connectStaffQuota.value ?? "").trim();
  emit("add-connection", {
    label: `新增${relationType}关系`,
    reason: connectReason.value,
    operations: [{
      action: "insert",
      target_table: "Relationships",
      after: {
        subject_id: originalPointId(props.connectSource),
        object_id: originalPointId(props.connectTarget),
        relation_type: relationType,
        ...(relationType === "前后演变" && connectRelationSubtype.value ? { relation_subtype: connectRelationSubtype.value } : {}),
        quotation: connectQuotation.value || connectEvidence.quotation,
        ...(isStaff ? {
          staff_quota: quota === "" ? null : Number(quota),
          staff_type: String(connectStaffType.value || "").trim() || null,
        } : {}),
      },
      evidence: [{ mode: "new", ...connectEvidence }],
    }],
  });
}

function originalPointId(point) {
  return point?.item?._revision_original_id ?? point?.item?.revisionOriginalId ?? point?.id;
}

function manualCount(group) {
  return (group.operations || []).filter((item) => !item.automatic).length;
}

function automaticCount(group) {
  return (group.operations || []).filter((item) => item.automatic).length;
}

const fieldNames = {
  lane:"泳道",time_type:"时间类型",event_time:"事件时间",review_status:"核验状态",field_overrides:"校订覆盖",entity_id:"主体实体",source_entity_id:"来源实体",target_entity_id:"目标实体",relation_type:"关系类型",
  time: "纪年", event: "事件", event_type: "事件类型", lifecycle_effect: "机构状态",
  attr_category: "属性分类",
  attr_officer_type: "官员类型", attr_grade: "品级", quotation: "逐字引文",
  staff_quota: "员额", staff_type: "人员类型",
  subject_id: "来源端点", object_id: "目标端点", prev_id: "前序指针",
  succ_id: "后继指针", raw_time: "标准化原文", year_start: "起始年", year_end: "结束年",
};

function operationLabel(operation) {
  const actionName = { insert: "新增", update: "修改", delete: "删除" }[operation.action] || operation.action;
  const tableName = { TimelineEvents: "事件", Timepoints: "时间点", Relationships: "演变关系", Citations: "引用", NormalizedTimes: "标准化时间" }[operation.target_table] || operation.target_table;
  return `${actionName}${tableName} #${operation.target_id}`;
}

function fieldLabel(field) {
  return fieldNames[field] || field;
}

function fieldChanges(operation) {
  const before = operation.before || {};
  const after = operation.after || {};
  const ignored = new Set(["id", "timepoint_id", "target_id", "target_table", "field_overrides"]);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => !ignored.has(field) && JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map((field) => ({ field, before: before[field], after: after[field] }));
}

function valueText(value,field) {
 if(['entity_id','source_entity_id','target_entity_id'].includes(field) && value!=null){const entity=props.data?.entities?.find(e=>String(e.id)===String(value));if(entity)return `${entity.title}（${value}）`;}
 return timelineFieldValue(field,value);
}

function formatDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
</script>

<style scoped>
.revision-ui { position: absolute; inset: 0; pointer-events: none; z-index: 20; color: var(--ink); }
button, input, textarea, select { font: inherit; letter-spacing: 0; }
button { color: inherit; }
.revision-toolbar { position: absolute; top: 18px; right: 24px; display: flex; height: 34px; border: 1px solid rgba(86,57,5,.62); background: transparent; box-shadow: none; pointer-events: auto; }
.toolbar-command { position: relative; border: 0; border-right: 1px solid rgba(86,57,5,.28); padding: 0 12px; background: transparent; cursor: pointer; white-space: nowrap; }
.toolbar-command:last-child { border-right: 0; }
.toolbar-command:hover { color: var(--taupe); }
.toolbar-command.active::after { position: absolute; right: 8px; bottom: 2px; left: 8px; height: 2px; background: var(--ink-2); content: ""; }
.toolbar-command:focus-visible { outline: 1px dashed rgba(86,57,5,.78); outline-offset: -4px; }
.toolbar-command:disabled { opacity: .45; cursor: not-allowed; }
.command-mark { display: inline-grid; place-items: center; width: 18px; height: 18px; margin-right: 6px; border: 1px solid currentColor; font-size: 11px; }
.draft-count { display: inline-grid; min-width: 16px; height: 16px; margin-left: 7px; place-items: center; border: 1px solid currentColor; border-radius: 0; background: transparent; color: inherit; font-size: 9px; }
.revision-lock, .connection-guide { position: absolute; top: 60px; right: 24px; pointer-events: auto; }
.revision-lock { max-width: 440px; padding: 8px 12px; border-left: 3px solid #a0432e; background: rgba(245,243,236,.97); color: #7b2f20; }
.connection-guide { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid rgba(86,57,5,.45); background: rgba(245,243,236,.96); }
.connection-step { opacity: .48; }
.connection-step.done { opacity: 1; color: #4a765c; }
.guide-line { width: 25px; border-top: 1px dashed var(--ink-2); }
.selection-editor, .connection-editor, .revision-drawer {
  position: absolute;
  left: var(--revision-panel-left, 4.2708%);
  top: var(--revision-panel-top, 13.4259%);
  right: auto;
  bottom: auto;
  width: var(--revision-panel-width, 20.4688%);
  height: var(--revision-panel-height, 31.2963%);
  max-height: none;
  overflow: hidden;
  border: 0;
  background: transparent;
  box-shadow: none;
  pointer-events: auto;
  scrollbar-color: rgba(86,57,5,.48) transparent;
  scrollbar-width: thin;
}
.selection-editor { padding: 0; }
.connection-editor { padding: 0; overflow: hidden; }
.editor-frame {
  display: flex;
  min-width: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0 10px 8px;
  flex-direction: column;
  border: 1px solid rgba(86,57,5,.78);
  border-radius: 0;
  background: transparent;
}
.editor-frame > .editor-heading {
  box-sizing: border-box;
  width: min(92%, max-content);
  max-width: calc(100% - 22px);
  margin-left: 9px;
  padding: 0 8px;
  border: 0;
}
.editor-frame > .editor-frame-title { width: max-content; }
.editor-frame-scroll {
  flex: 1 1 auto;
  min-height: 0;
  padding: 0 2px 2px;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-color: rgba(86,57,5,.48) transparent;
  scrollbar-width: thin;
}
.editor-heading, .drawer-heading { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; padding-bottom: 10px; border-bottom: 1px solid rgba(86,57,5,.32); }
.editor-context-heading { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; padding: 2px 0 9px; border-bottom: 1px solid rgba(86,57,5,.32); }
.editor-context-heading > div { display: grid; gap: 3px; min-width: 0; }
.editor-context-heading strong { overflow-wrap: anywhere; font-size: 15px; font-weight: 500; }
.editor-heading div, .drawer-heading div { display: grid; gap: 3px; min-width: 0; }
.editor-heading strong, .drawer-heading strong { overflow-wrap: anywhere; font-size: 15px; font-weight: 500; }
.editor-kicker, .drawer-heading span { color: var(--taupe); font-size: 10px; }
.icon-command { width: 26px; height: 26px; border: 0; background: transparent; cursor: pointer; font-size: 18px; }
.icon-command:hover { background: rgba(145,128,105,.16); }
.icon-command:disabled { opacity: .28; cursor: not-allowed; }
.editor-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin: 10px 0; border-bottom: 1px solid rgba(86,57,5,.26); }
.editor-tabs button { border: 0; border-bottom: 2px solid transparent; padding: 6px; background: transparent; cursor: pointer; }
.editor-tabs button.active { border-bottom-color: var(--ink-2); }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.field { display: grid; gap: 4px; min-width: 0; }
.field-wide { grid-column: 1 / -1; }
.field > span { color: var(--taupe); font-size: 10px; }
.field input, .field textarea, .field select { width: 100%; min-width: 0; border: 1px solid rgba(86,57,5,.42); border-radius: 0; padding: 6px 7px; background: transparent; color: var(--ink); resize: vertical; }
.field input:focus, .field textarea:focus, .field select:focus { outline: 1px solid var(--ink-2); outline-offset: 1px; }
.normalized-time { display: grid; gap: 2px; padding: 6px 8px; border-left: 1px solid var(--olive); background: transparent; font-size: 11px; }
.normalized-time small { color: var(--taupe); line-height: 1.35; }
.evidence-section { display: grid; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed rgba(86,57,5,.35); }
.evidence-mode { display: flex; gap: 14px; font-size: 11px; }
.evidence-mode label { display: flex; align-items: center; gap: 4px; }
.impact-copy { margin: 12px 0; color: var(--taupe); font-size: 12px; line-height: 1.6; }
.relation-endpoints { display: grid; gap: 7px; }
.swap-command { justify-self: center; border: 0; padding: 4px 8px; background: transparent; cursor: pointer; color: var(--taupe); }
.editor-footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 11px; }
.form-error { color: #a0432e; font-size: 10px; }
.primary-command { border: 1px solid var(--ink-2); padding: 7px 12px; background: var(--ink-2); color: var(--paper); cursor: pointer; white-space: nowrap; }
.primary-command:disabled { opacity: .4; cursor: not-allowed; }
.text-command { border: 0; border-bottom: 1px solid currentColor; padding: 2px 0; background: transparent; cursor: pointer; font-size: 11px; }
.revision-drawer { display: flex; flex-direction: column; padding: 13px 10px 8px; overflow: hidden; }
.drawer-heading { flex: 0 0 auto; }
.workspace-controls { display: flex; gap: 6px; align-items: center; padding: 10px 0; border-bottom: 1px solid rgba(86,57,5,.22); }
.connect-command { margin-left: auto; }
.drawer-empty { margin: auto; max-width: 230px; color: var(--taupe); text-align: center; line-height: 1.7; }
.draft-list, .history-list { flex: 1 1 auto; min-height: 0; overflow: auto; margin: 0; padding: 0; list-style: none; }
.draft-list li, .history-list li { padding: 12px 2px; border-bottom: 1px solid rgba(86,57,5,.2); }
.draft-list li.inactive { opacity: .35; }
.draft-line, .history-line { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.draft-line strong, .history-line strong { font-size: 13px; font-weight: 500; }
.draft-list p, .history-list p { margin: 5px 0; color: var(--taupe); font-size: 11px; line-height: 1.5; }
.operation-summary { display: flex; gap: 12px; color: var(--taupe); font-size: 10px; }
.group-differences { margin-top: 8px; border-top: 1px dashed rgba(86,57,5,.25); padding-top: 7px; }
.group-differences summary { width: max-content; color: var(--taupe); font-size: 10px; cursor: pointer; }
.operation-detail { margin-top: 8px; padding-left: 8px; border-left: 2px solid #946628; }
.operation-detail.automatic { border-left-color: var(--olive); }
.operation-title { display: flex; gap: 7px; align-items: baseline; }
.operation-title span { color: var(--taupe); font-size: 9px; }
.operation-title strong { font-size: 10px; font-weight: 500; }
.field-differences { display: grid; grid-template-columns: 58px minmax(0,1fr); gap: 3px 7px; margin: 6px 0 0; font-size: 9px; }
.field-differences dt { color: var(--taupe); }
.field-differences dd { display: grid; grid-template-columns: minmax(0,1fr) auto minmax(0,1fr); gap: 4px; margin: 0; min-width: 0; }
.field-differences del, .field-differences ins { overflow-wrap: anywhere; text-decoration: none; }
.field-differences del { opacity: .52; }
.field-differences ins { color: #4a765c; }
.group-evidence { display: grid; gap: 5px; margin-top: 9px; padding-top: 7px; border-top: 1px solid rgba(86,57,5,.18); font-size: 9px; }
.group-evidence > span { color: var(--taupe); }
.group-evidence blockquote { display: grid; gap: 2px; margin: 0; padding-left: 8px; border-left: 1px solid var(--olive); line-height: 1.45; }
.group-evidence cite { color: var(--taupe); font-style: normal; }
.commit-section { flex: 0 0 auto; display: grid; gap: 9px; padding-top: 12px; border-top: 1px solid rgba(86,57,5,.35); }
.history-line code { color: var(--taupe); font-size: 10px; }
.history-actions { display: flex; align-items: center; gap: 12px; }
.danger-command { color: #8a3c2a; }
.danger-command:disabled { opacity: .35; cursor: not-allowed; }
.history-list li.head { border-left: 2px solid #4a765c; padding-left: 9px; }
.revision-toast { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: 520px; padding: 9px 14px; border: 1px solid #a0432e; background: rgba(245,243,236,.98); color: #7b2f20; pointer-events: auto; }
@media (max-width: 1100px) {
  .revision-toolbar { right: 12px; }
}
.latest-layout { font-family: 'TimelineFZ', serif; --font-design: 'TimelineFZ', serif; }
.latest-layout .selection-editor, .latest-layout .connection-editor, .latest-layout .revision-drawer { transform: scale(var(--revision-panel-scale, 1)); transform-origin: top left; }
.latest-layout .editor-frame-title { font-size: 20px; font-weight: 400; }
.latest-layout .editor-frame-title strong { font-weight: 400; }

.latest-layout .compact-correction{padding:16px 20px;display:flex;flex-direction:column;gap:12px;color:#351704;font-size:13px;}
.correction-border{position:absolute;left:0;top:31px;width:507px;height:269px;pointer-events:none;}
.compact-heading{height:30px;flex:none;display:flex;align-items:center;justify-content:space-between;}.compact-heading h2{font:400 18px 'TimelineFZ',serif;margin:0;}.compact-heading button{width:64px;height:28px;background:transparent;border:.7px solid #56390573;font:400 12px 'TimelineFZ',serif;cursor:pointer;color:#351704;}
.compact-context{height:22px;flex:none;display:flex;align-items:center;gap:8px;color:#756156;}.compact-context>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;}.compact-context button{border:0;border-bottom:1px solid #918069;color:#756156;cursor:pointer;background:transparent;font:400 10px 'TimelineFZ',serif;padding:0;}
.compact-fields{display:grid;grid-template-columns:270px 185px;gap:12px;height:34px;flex:none;}.compact-fields label{display:flex;align-items:center;gap:8px;border:1px solid #56390573;padding:0 10px;min-width:0;}.compact-fields label>span{flex:none;}.compact-fields input,.compact-fields select{border:0;background:transparent;min-width:0;width:100%;font:400 13px 'TimelineFZ',serif;color:#351704;outline:none;}
.compact-evidence{height:48px;flex:none;overflow:auto;font-size:12px;line-height:24px;scrollbar-width:thin;}
.compact-reason{height:38px;flex:none;min-width:0;width:467px;box-sizing:border-box;padding:0 10px;border:1px solid #56390573;background:transparent;font:400 12px 'TimelineFZ',serif;color:#351704;}
.compact-footer{height:34px;flex:none;display:flex;gap:10px;align-items:center;}.compact-footer>span{width:251px;min-width:0;font-size:12px;color:#756156;}.compact-footer>span.has-error{color:#a0432e;font-size:10px;}.compact-footer button{width:98px;height:34px;flex:none;background:transparent;border:1px solid #56390573;font:400 13px 'TimelineFZ',serif;color:#351704;cursor:pointer;}.compact-footer .save-compact{background:#563905;color:#fffbf2;}.compact-correction button:hover{background:#91806930;}.compact-footer .save-compact:hover{background:#6f5125;}
.latest-layout .drawer-empty{font-size:13px;font-weight:400;}.latest-layout .editor-frame-title strong{font-size:18px;}
.latest-layout .event-correction{gap:6px;}
.event-correction :deep(.timeline-event-fields){min-height:64px;max-height:none;overflow:visible;flex:none;}
.event-correction :deep(.timeline-event-fields label){flex-direction:row;align-items:center;gap:6px;}
.event-correction :deep(.timeline-event-fields label>span){flex:none;}
.event-correction .compact-evidence{height:32px;line-height:16px;}
.event-correction .compact-reason{height:30px;}
.event-correction .compact-footer,.event-correction .compact-footer button{height:30px;}
.latest-layout .correction-border{width:100%;height:calc(100% - 31px);}
.latest-layout .compact-reason{width:100%;}
.latest-layout .compact-fields{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);}
.latest-layout .compact-footer>span{width:auto;flex:1;}
.latest-layout .compact-footer button{width:90px;}
.latest-layout .compact-correction{box-sizing:border-box;overflow:auto;}

.latest-layout .editor-frame{border:1.15px solid #563905;border-radius:0;background:transparent;}
.latest-layout .event-revision{box-sizing:border-box;padding:16px 20px 12px;display:flex;flex-direction:column;gap:8px;color:#351704;font-size:13px}
.revision-form-scroll{flex:1;min-height:0;overflow:auto;padding-right:5px;scrollbar-width:thin}.revision-event-description{margin:2px 0 10px;line-height:1.6}.revision-evidence-fields{display:grid;gap:7px;margin-top:12px;padding-top:8px;border-top:1px solid #91806966}.revision-evidence-fields input:not([type=radio]):not([type=checkbox]),.revision-evidence-fields textarea,.revision-evidence-fields select{box-sizing:border-box;width:100%;min-width:0;background:transparent;border:1px solid #91806988;color:#351704;font:inherit;padding:5px}.revision-evidence-fields blockquote{margin:0;padding:4px 8px;border-left:2px solid #918069;color:#756156;line-height:1.6}.event-revision .compact-footer{padding-top:8px;border-top:1px solid #91806966;height:auto}.event-revision .compact-footer>span{font-size:11px;line-height:1.4}
.latest-layout .compact-heading{height:48px;align-items:flex-start}.latest-layout .compact-heading h2{line-height:30px}.latest-layout .compact-heading .correction-close{position:absolute;right:14px;top:38px;display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:24px;height:24px;padding:3px;border:1px solid transparent;background:transparent}.correction-close svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round}.latest-layout .compact-heading .correction-close:hover{border-color:#91806980;background:#91806918}.correction-close:focus-visible{outline:1px solid #563905;outline-offset:2px}
.history-explanation{margin:8px 0;font-size:12px;line-height:1.6;color:#756156}.history-origin{display:flex;gap:8px;align-items:center;margin-bottom:6px;font-size:11px;color:#756156}.history-origin>span:first-child{border:1px solid #91806988;padding:2px 6px}.history-origin [data-origin=manual]{color:#466347;border-color:#46634780}
.evidence-choices{border:0;margin:0;padding:0;display:grid;gap:8px}.evidence-choices legend{padding:0 0 6px}.evidence-choices label{display:flex;align-items:flex-start;gap:7px;cursor:pointer}.evidence-choices input{accent-color:#563905}.evidence-choices small{display:block;line-height:1.5;color:#756156;margin-top:3px}.revision-event-description summary{cursor:pointer;color:#756156}.revision-event-description p{margin:4px 0;font-size:12px}
.latest-layout .revision-drawer .workspace-controls{padding:5px 0;flex-shrink:0}.latest-layout .revision-drawer .drawer-heading{padding-bottom:5px}.latest-layout .revision-drawer .commit-section{flex-shrink:0;padding-top:5px}.commit-note{margin-bottom:5px}.commit-note summary{cursor:pointer;font-size:12px}.latest-layout .draft-list{min-height:95px}.latest-layout .revision-drawer{overflow:auto}.latest-layout .field-differences,.latest-layout .group-evidence{font-size:12px}.latest-layout .group-differences summary{font-size:12px}
</style>
