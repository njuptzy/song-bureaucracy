<template>
  <aside class="source-sidebar" :class="{ folded: collapsed }" aria-label="古籍原文侧栏" @keydown.esc.stop="collapse">
    <button v-show="collapsed" ref="tab" class="sidebar-tab" type="button" aria-label="展开古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="expand">
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m10 3-5 5 5 5" /></svg>
    </button>
    <button v-show="!collapsed" ref="foldButton" class="sidebar-collapse" type="button" aria-label="收起古籍原文侧栏" :aria-expanded="!collapsed" aria-controls="source-sidebar-content" @click="collapse"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg></button>
    <div v-show="!collapsed" id="source-sidebar-content" class="sidebar-content">
      <header class="sidebar-heading">
        <h2 id="source-reader-title">古籍原文</h2>
      </header>
      <SourceEvidencePanel v-if="request" :request="request" docked @close="collapse" />
      <div v-else class="sidebar-empty"><h3>查看引用的古籍原文</h3><p>点击辞典正文中带下划线的《宋史》《宋会要》引用，在这里阅读对应片段。</p><p class="sidebar-hint">收起侧栏后，当前原文仍会保留。</p></div>
    </div>
  </aside>
</template>
<script setup>
import { nextTick, ref, watch } from 'vue';
import SourceEvidencePanel from './SourceEvidencePanel.vue';
const props = defineProps({ request: { type: Object, default: null } });
const emit = defineEmits(['collapse-change']);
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
.source-sidebar { position: relative; width: 100%; height: 100%; min-width: 0; background: var(--paper) url('../assets/latest-timeline/paper.png') center/cover; color: var(--ink-2); border: 1px solid #563905; border-top: 0; box-sizing: border-box; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.source-sidebar.folded { border: 0; background: transparent; }
.sidebar-content { padding-right: 20px; height: 100%; display: flex; flex-direction: column; min-height: 0; }
.sidebar-content > :deep(.source-reader) { flex: 1; height: auto; }
.sidebar-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 0 8px; padding: 17px 0 6px; border-bottom: 1px solid #918069; }
h2 { margin: 0; font: 18px/1.4 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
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
