<template>
  <aside ref="sidebar" class="source-sidebar" :class="{ folded: collapsed }" aria-label="古籍原文侧栏" @keydown.esc.stop="collapse">
    <div v-show="!collapsed" class="sidebar-resizer" role="separator" tabindex="0" aria-label="调整古籍原文侧栏宽度" aria-orientation="vertical" :aria-valuemin="SOURCE_SIDEBAR_MIN_WIDTH" :aria-valuemax="SOURCE_SIDEBAR_MAX_WIDTH" :aria-valuenow="Math.round(width)" title="左右拖动调整宽度，双击恢复默认" @pointerdown="startResize" @dblclick="resetWidth" @keydown="resizeKey" />
    <button v-show="collapsed" ref="tab" class="sidebar-tab" type="button" aria-label="展开古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="expand">
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m10 3-5 5 5 5" /></svg>
    </button>
    <button v-show="!collapsed" ref="foldButton" class="sidebar-collapse" type="button" aria-label="收起古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="collapse"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg></button>
    <div v-show="!collapsed" id="source-sidebar-content" class="sidebar-content">
      <header class="sidebar-heading">
        <h2 id="source-reader-title"><svg class="sidebar-title-art" width="190" height="57" viewBox="0 0 190 57" role="img" aria-label="古籍原文">
          <text x="0" y="34.41">古籍原文</text>
          <line x1="1.65" x2="174.4" y1="48.81" y2="48.81" />
        </svg></h2>
      </header>
      <SourceEvidencePanel v-if="request" :request="request" docked @close="collapse" />
      <div v-else class="sidebar-empty"><h3>查看引用的古籍原文</h3><p>点击辞典正文中带下划线的《宋史》《宋会要》引用，在这里阅读对应片段。</p><p class="sidebar-hint">收起侧栏后，当前原文仍会保留。</p></div>
    </div>
  </aside>
</template>
<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import SourceEvidencePanel from './SourceEvidencePanel.vue';
import { clampSourceSidebarWidth, SOURCE_SIDEBAR_DEFAULT_WIDTH, SOURCE_SIDEBAR_MIN_WIDTH, SOURCE_SIDEBAR_MAX_WIDTH } from '../utils/source_sidebar_layout.js';
const props = defineProps({ width: { type: Number, default: SOURCE_SIDEBAR_DEFAULT_WIDTH }, request: { type: Object, default: null } });
const emit = defineEmits(['collapse-change', 'width-change']);
const sidebar = ref(null);
let stopResize = () => {};
function resetWidth() { emit('width-change', SOURCE_SIDEBAR_DEFAULT_WIDTH); }
function resizeKey(event) {
  if (event.key === 'Home') { event.preventDefault(); resetWidth(); }
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault(); emit('width-change', clampSourceSidebarWidth(props.width + (event.key === 'ArrowLeft' ? 16 : -16)));
}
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
const STORAGE_KEY = 'song-source-sidebar-collapsed-v1';
function initialCollapsed() { try { return localStorage.getItem(STORAGE_KEY) !== 'false'; } catch { return true; } }
const collapsed = ref(initialCollapsed());
const tab = ref(null), foldButton = ref(null);
watch(collapsed, value => {
  emit('collapse-change', value);
  try { localStorage.setItem(STORAGE_KEY, String(value)); } catch { /* Session state still works. */ }
}, { immediate: true });
async function expand() { collapsed.value = false; await nextTick(); foldButton.value?.focus(); }
async function collapse() { collapsed.value = true; await nextTick(); tab.value?.focus(); }
watch(() => props.request, request => { if (request) expand(); });
</script>
<style scoped>
.source-sidebar { position: relative; width: 100%; height: 100%; min-width: 0; background: var(--paper) url('../assets/latest-timeline/paper.png') center/cover; color: var(--ink-2); border: 1px solid #563905; border-left-color: rgb(86 57 5 / 30%); border-right-color: rgb(86 57 5 / 30%); box-sizing: border-box; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.sidebar-resizer { position: absolute; z-index: 2; left: 0; top: 0; width: 7px; height: 100%; cursor: col-resize; touch-action: none; }
.sidebar-resizer:focus-visible { outline: 1px solid #896137; outline-offset: -1px; }
.source-sidebar.folded { border: 0; background: transparent; }
.sidebar-content { padding-right: 20px; height: 100%; display: flex; flex-direction: column; min-height: 0; }
.sidebar-content > :deep(.source-reader) { flex: 1; height: auto; }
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
</style>
