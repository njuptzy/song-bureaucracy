<template>
  <aside ref="sidebar" class="source-sidebar" :class="{ folded: collapsed }" aria-label="古籍原文侧栏" @keydown.esc.stop="collapse">
    <div v-show="!collapsed" class="sidebar-resizer" role="separator" tabindex="0" aria-label="调整古籍原文侧栏宽度" aria-orientation="vertical" :aria-valuemin="SOURCE_SIDEBAR_MIN_WIDTH" :aria-valuemax="SOURCE_SIDEBAR_MAX_WIDTH" :aria-valuenow="Math.round(width)" title="左右拖动调整宽度，双击恢复默认" @pointerdown="startResize" @dblclick="resetWidth" @keydown="resizeKey" />
    <button v-show="collapsed" ref="tab" class="sidebar-tab" type="button" aria-label="展开古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="expand">
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m10 3-5 5 5 5" /></svg>
    </button>
    <button v-show="!collapsed" ref="foldButton" class="sidebar-collapse" type="button" aria-label="收起古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="collapse"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg></button>
    <div v-show="!collapsed" id="source-sidebar-content" class="sidebar-content">
      <ModelCallPanel :context="modelContext" @result="emit('model-result', $event)" />
      <section v-if="focusEntities.length && (focusEntities.length > 1 || String(actionEntity?.id) !== String(focusEntities[0].id))" class="focus-entities" aria-label="已聚焦机构详情切换">
        <h3>已聚焦 · {{ focusEntities.length }}</h3>
        <div class="focus-entity-list">
          <button v-for="entity in focusEntities" :key="entity.id" type="button"
            :class="{ active: entity.id === focusedId }" :aria-pressed="entity.id === focusedId"
            @click="emit('focus-entity', entity.id)">{{ entity.title }}</button>
        </div>
      </section>
      <EntityActions :entity="actionEntity" :busy="revisionBusy" :locked="revisionState?.edit_locked" :error="revisionError" @delete="emit('entity-delete', $event)" />
      <!-- CBDB 任官暂时停用：恢复时把 CBDB_ENABLED 改为 true -->
      <CbdbOfficePanel v-if="CBDB_ENABLED" :entity-ids="cbdbEntityIds" @pick-posting="cbdbPick = $event" />
      <EntityProfilePanel :data="relationData" :entity-ids="cbdbEntityIds" />
      <EntityRelationsPanel :candidate-entity-ids="relationEntityIds" :data="relationData" :entity-ids="cbdbEntityIds" :relation-filter="relationFilter"
        :state="revisionState" :busy="revisionBusy" :error="revisionError" :commits="revisionCommits"
        @save="emit('relation-save', $event)" @workspace="emit('relation-workspace', $event)"
        @remove="emit('relation-remove', $event)" @commit="emit('relation-commit', $event)"
        @history="emit('relation-history')" @restore="emit('relation-restore', $event)" />
      <header class="sidebar-heading">
        <h2 id="source-reader-title"><svg class="sidebar-title-art" width="190" height="57" viewBox="0 0 190 57" role="img" aria-label="古籍原文">
          <text x="0" y="34.41">古籍原文</text>
          <line x1="1.65" x2="174.4" y1="48.81" y2="48.81" />
        </svg></h2>
      </header>
      <CbdbPostingRecord v-if="CBDB_ENABLED && cbdbPick" :pick="cbdbPick" :can-return="Boolean(request)" @close="cbdbPick = null" />
      <SourceEvidencePanel v-else-if="request" :request="request" docked @close="collapse" />
    </div>
  </aside>
</template>
<script setup>
/**
 * 右侧可折叠、可拖宽古籍原文与辅助核验综合侧栏：整合原文阅读器、实体制度信息、关系校订、CBDB 任官及模型核验面板。
 */
import { readSourceSidebarCollapsed, writeSourceSidebarCollapsed } from "../state/persistence.js";
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import EntityActions from './EntityActions.vue';
import SourceEvidencePanel from './SourceEvidencePanel.vue';
import CbdbOfficePanel from './CbdbOfficePanel.vue';
import EntityRelationsPanel from './EntityRelationsPanel.vue';
import EntityProfilePanel from './EntityProfilePanel.vue';
import CbdbPostingRecord from './CbdbPostingRecord.vue';
import ModelCallPanel from './ModelCallPanel.vue';
import { clampSourceSidebarWidth, SOURCE_SIDEBAR_DEFAULT_WIDTH, SOURCE_SIDEBAR_MIN_WIDTH, SOURCE_SIDEBAR_MAX_WIDTH } from "../layout/panel_layout.js";
// cbdbEntityIds：当前详情里的实体（选中关系时为两端），右栏顶部列出它们在 CBDB 中的任官记录
const props = defineProps({ relationEntityIds: { type: Array, default: () => [] }, revisionState: { type: Object, default: null }, revisionBusy: Boolean, revisionError: { type: String, default: "" }, revisionCommits: { type: Array, default: () => [] }, focusEntities: { type: Array, default: () => [] }, focusedId: { type: Number, default: null }, relationData: { type: Object, default: () => ({}) }, width: { type: Number, default: SOURCE_SIDEBAR_DEFAULT_WIDTH }, request: { type: Object, default: null }, cbdbEntityIds: { type: Array, default: () => [] }, relationFilter: { type: Object, default: null }, modelContext: { type: Object, default: null } });
const emit = defineEmits(['collapse-change', 'width-change', 'model-result', 'focus-entity', 'relation-save', 'relation-workspace', 'relation-remove', 'relation-commit', 'relation-history', 'relation-restore', 'entity-delete']);
// Only offer destructive actions for one explicitly displayed entity, never both relationship endpoints.
const actionEntity = computed(() => {
  const focused = props.focusEntities.find(item => String(item.id) === String(props.focusedId));
  const id = focused?.id ?? (props.cbdbEntityIds.length === 1 ? props.cbdbEntityIds[0] : null);
  return (props.relationData?.entities || []).find(item => String(item.id) === String(id)) || null;
});
const sidebar = ref(null);
/**
 * 结束右侧栏拖拽调宽会话并清理全局事件监听（由拖拽启动时动态赋值）。
 */
let stopResize = () => {};
/**
 * 将右侧栏宽度重置为设计默认值。
 */
function resetWidth() { emit('width-change', SOURCE_SIDEBAR_DEFAULT_WIDTH); }
/**
 * 处理分隔条键盘快捷键（左右方向键微调宽度、`Home` 恢复默认宽度）。
 * @param {KeyboardEvent} event 键盘按下事件
 */
function resizeKey(event) {
  if (event.key === 'Home') { event.preventDefault(); resetWidth(); }
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault(); emit('width-change', clampSourceSidebarWidth(props.width + (event.key === 'ArrowLeft' ? 16 : -16)));
}
/**
 * 启动右侧栏分隔条指针拖拽调宽交互，按画布实际缩放比换算设计像素宽度。
 * @param {PointerEvent} event 指针按下事件
 */
function startResize(event) {
  if (event.button !== 0) return;
  event.preventDefault(); stopResize();
  const startX = event.clientX, startWidth = props.width;
  const scale = sidebar.value.getBoundingClientRect().width / startWidth;
  if (!(scale > 0)) return;
  let frame = 0, nextWidth = startWidth;
  const move = e => {
    nextWidth = clampSourceSidebarWidth(startWidth + (startX - e.clientX) / scale);
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; emit('width-change', nextWidth); });
  };
  const end = () => { if (frame) cancelAnimationFrame(frame); emit('width-change', nextWidth); stopResize(); };
  const cursor = document.body.style.cursor, selection = document.body.style.userSelect;
  document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end); window.addEventListener('blur', end);
  stopResize = () => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); window.removeEventListener('blur', end);
    document.body.style.cursor = cursor; document.body.style.userSelect = selection; stopResize = () => {};
  };
}
onBeforeUnmount(() => stopResize());
const collapsed = ref(readSourceSidebarCollapsed());
const tab = ref(null), foldButton = ref(null);
watch(collapsed, value => {
  emit('collapse-change', value);
  writeSourceSidebarCollapsed(value);
}, { immediate: true });
/**
 * 展开右侧古籍原文侧栏并将键盘焦点移至收起按钮。
 */
async function expand() { collapsed.value = false; await nextTick(); foldButton.value?.focus(); }
/**
 * 收起右侧古籍原文侧栏并将键盘焦点移回侧边展开标签。
 */
async function collapse() { collapsed.value = true; await nextTick(); tab.value?.focus(); }
watch(() => props.request, request => { if (request) expand(); });
// 点选的任官记录占用古籍原文区，换了词条或实体就让回给词典原文
const CBDB_ENABLED = false;
const cbdbPick = ref(null);
watch(() => [props.request, props.cbdbEntityIds], () => { cbdbPick.value = null; });
</script>
<style scoped>
.source-sidebar { position: relative; width: 100%; height: 100%; min-width: 0; background: var(--paper) url('../assets/timeline/paper.png') center/cover; color: var(--ink-2); border: 1px solid #563905; border-left-color: rgb(86 57 5 / 30%); border-right-color: rgb(86 57 5 / 30%); box-sizing: border-box; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.sidebar-resizer { position: absolute; z-index: 2; left: 0; top: 0; width: 7px; height: 100%; cursor: col-resize; touch-action: none; }
.sidebar-resizer:focus-visible { outline: 1px solid #896137; outline-offset: -1px; }
.source-sidebar.folded { border: 0; background: transparent; }
.sidebar-content { padding-right: 20px; height: 100%; display: flex; flex-direction: column; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; }
.sidebar-content > :deep(.source-reader) { flex: 1; height: auto; min-height: 160px; }
/* Match the native left section headings (24.45 × 0.82 and 172.75-unit rule). */
.sidebar-heading { flex: none; margin: 0 7.27px; }
h2 { margin: 0; line-height: 0; }
.sidebar-title-art { display: block; overflow: visible; }
.sidebar-title-art text { fill: #563905; font: 400 20.049px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.sidebar-title-art line { stroke: #351704; stroke-width: 0.82; }
button { cursor: pointer; color: #918069; font: inherit; background: transparent; border: 0; }
.sidebar-collapse { position: absolute; right: 0; top: 50%; transform: translateY(-50%); display: flex; align-items: center; justify-content: center; width: 20px; height: 64px; padding: 0; }
button:hover { color: #351704; background: #eae4d8; }
button:focus-visible { outline: 1px solid #896137; outline-offset: -1px; }
.sidebar-tab { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; width: 100%; height: 100%; padding: 4px 1px; font-size: 14px; }
.sidebar-empty { padding: 18px 12px; overflow: auto; }
h3 { font: 17px/1.6 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; margin: 0 0 12px; }
p { font-size: 15px; line-height: 1.8; margin: 0 0 16px; }
.sidebar-hint { color: var(--taupe); font-size: 12px; }
.focus-entities { flex: none; padding: 10px 12px 8px; border-bottom: 1px solid rgb(145 128 105 / 35%); }
.focus-entities h3 { margin: 0 0 3px; font-size: 16px; }
.focus-hint { margin: 0 0 5px; color: #786657; font-size: 12px; line-height: 1.5; }
.focus-entity-list { display: flex; flex-wrap: wrap; gap: 4px 8px; }
.focus-entity-list button { padding: 2px 4px; font-size: 14px; line-height: 1.5; text-align: left; border-bottom: 1px solid transparent; }
.focus-entity-list button.active { color: #563905; border-bottom-color: #918069; }
</style>
