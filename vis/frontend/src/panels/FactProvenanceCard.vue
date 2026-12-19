<template>
  <div class="detail-fact-dock" :class="{ 'is-collapsed': collapsed }" :style="dockStyle" :data-detail-section="sectionKey">
    <div class="detail-fact-card" :class="`tone-${card.tone || 'staff'}`">
      <div class="dfc-head">
        <span class="dfc-badge">{{ card.badge }}</span>
        <span v-if="card.time" class="dfc-time">{{ card.time }}</span>
        <span v-if="card.isBounded" class="dfc-bounded-tag">{{ label('模糊') }}</span>
        <span v-if="collapsed && card.title" class="dfc-collapsed-title">{{ card.title }}</span>
        <button
          type="button"
          class="dfc-toggle"
          :title="collapsed ? label('展开当前图元溯源卡') : label('收起为单行，腾出更多原文空间')"
          :aria-expanded="!collapsed"
          @click.stop="collapsed = !collapsed"
        >{{ collapsed ? label('展开 ▾') : label('收起 ▴') }}</button>
        <button
          v-if="card.onClear"
          type="button"
          class="dfc-close"
          :title="label('取消选中当前图元')"
          :aria-label="label('取消选中当前图元')"
          @click.stop="card.onClear()"
        >×</button>
      </div>
      <template v-if="!collapsed">
        <div v-if="card.entities?.length" class="dfc-entities">
          <template v-for="(ent, eIdx) in card.entities" :key="ent.id">
            <span v-if="eIdx > 0" class="dfc-arrow">→</span>
            <button v-if="ent.run" type="button" class="dfc-ent-chip is-link" :title="`切看「${ent.title}」词条`" @click.stop="ent.run()">{{ ent.title }}<span class="dfc-ext">↗</span></button>
            <span v-else class="dfc-ent-chip">{{ ent.title }}</span>
          </template>
          <span v-if="card.quotaText" class="dfc-time">{{ card.quotaText }}</span>
        </div>
        <div v-else-if="card.title" class="dfc-title-line">{{ card.title }}</div>
        <div v-if="card.eraTime || card.metaTags?.length" class="dfc-meta-row">
          <span v-if="card.eraTime" class="dfc-era">{{ card.eraTime }}</span>
          <span v-for="(tag, tIdx) in card.metaTags || []" :key="tIdx" class="dfc-meta-pill">{{ tag }}</span>
        </div>
        <div v-if="card.officeDutyNames?.length" class="dfc-duty-row">
          <span class="dfc-duty-k">{{ label('专掌职事') }}</span>
          <span class="dfc-duty-v">{{ card.officeDutyNames.join('；') }}</span>
        </div>
        <p v-if="card.summary" class="dfc-summary">{{ card.summary }}</p>
        <div v-if="card.quotes?.length" class="dfc-quotes">
          <div v-for="(q, qIdx) in card.quotes" :key="q.origIdx ?? qIdx" class="dfc-quote-item" :class="{ 'is-active': q.isActive }">
            <p v-if="q.quotation" class="dfc-quote-text">“{{ q.quotation }}”</p>
            <div class="dfc-quote-bar">
              <span v-if="q.scope === 'event'" class="dfc-scope-tag">{{ label('事件级出处') }}</span>
              <button v-if="q.shortSource && q.onSelect" type="button" class="dfc-quote-src-btn" :title="`${q.fullSource || q.shortSource}（点击切看该词条全文并定位）`" @click.stop="q.onSelect()">{{ q.shortSource }} ↗</button>
              <span v-else-if="q.shortSource" class="dfc-quote-src" :title="q.fullSource">{{ q.shortSource }}</span>
            </div>
          </div>
        </div>
        <div class="dfc-foot">
          <span class="dfc-count">
            <template v-if="card.recordIds?.length">{{ card.recordIds.join(' · ') }} · </template>{{ card.totalCitations ? `${card.totalCitations} 引文` : label('未单列引文') }}
          </span>
          <div class="dfc-foot-actions">
            <button v-if="card.onOpenScan" type="button" class="dfc-scribe-btn" :title="label('查看原书辞典扫描页')" @click.stop="card.onOpenScan()">{{ label('原页') }}</button>
            <button v-if="card.onAskScribe" type="button" class="dfc-scribe-btn" :title="label('交右侧 ScribeAgent 核查该图元')" @click.stop="card.onAskScribe()">{{ label('史官核查') }}</button>
          </div>
        </div>
      </template>
    </div>
  </div>
  <div v-if="!collapsed" class="dfc-resizer" role="separator" aria-orientation="horizontal" :title="label('上下拖动调节溯源卡高度（双击恢复默认全展开）')" @pointerdown.stop.prevent="startResize" @dblclick.stop="resetHeight">
    <span class="dfc-resizer-grip" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { label } from '../text/dict.js';

const HEIGHT_STORAGE_KEY = 'song-bureaucracy:fact-dock-height:v1';

const props = defineProps({
  sectionKey: { type: String, required: true },
  card: { type: Object, required: true },
  hostHeight: { type: Number, default: 400 },
});

function readSavedHeight() {
  try {
    const raw = globalThis.sessionStorage?.getItem(HEIGHT_STORAGE_KEY);
    const n = raw != null ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= 64 ? n : null;
  } catch {
    return null;
  }
}

function writeSavedHeight(val) {
  try {
    if (val == null) globalThis.sessionStorage?.removeItem(HEIGHT_STORAGE_KEY);
    else globalThis.sessionStorage?.setItem(HEIGHT_STORAGE_KEY, String(Math.round(val)));
  } catch {
    /* ignore storage errors */
  }
}

const collapsed = ref(false);
const dockHeight = ref(readSavedHeight());
const dockStyle = computed(() => {
  if (collapsed.value || dockHeight.value == null) return {};
  return { height: `${dockHeight.value}px`, maxHeight: '78%' };
});

function resetHeight() {
  dockHeight.value = null;
  writeSavedHeight(null);
}

let stopResize = () => {};
function startResize(event) {
  const dock = event.currentTarget?.previousElementSibling;
  const host = event.currentTarget?.parentElement;
  if (!dock || !host) return;
  const startY = event.clientY;
  const startH = dock.getBoundingClientRect().height;
  const hostH = host.getBoundingClientRect().height || 400;
  const logicalHostH = Number(props.hostHeight) || hostH;
  const scale = hostH / logicalHostH;
  const move = (e) => {
    const delta = (e.clientY - startY) / (scale || 1);
    const maxH = Math.max(88, logicalHostH * 0.78);
    dockHeight.value = Math.round(Math.max(64, Math.min(maxH, startH / (scale || 1) + delta)));
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    stopResize = () => {};
    writeSavedHeight(dockHeight.value);
  };
  stopResize();
  stopResize = up;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

watch(() => props.sectionKey, (nextKey, prevKey) => {
  if (nextKey && nextKey !== prevKey) collapsed.value = false;
});
onBeforeUnmount(() => stopResize());
</script>

<style scoped>
.detail-fact-dock {
  flex: 0 0 auto;
  max-height: 75%;
  overflow-y: auto;
  padding: 4px 10px 4px 0;
  scrollbar-width: thin;
  scrollbar-color: #918069 transparent;
}
.detail-fact-dock.is-collapsed {
  max-height: none;
  overflow: visible;
  padding-bottom: 6px;
  border-bottom: 1px solid rgb(145 128 105 / 24%);
}
.dfc-resizer {
  flex: 0 0 auto;
  height: 9px;
  margin-right: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: row-resize;
  border-bottom: 1px solid rgb(145 128 105 / 26%);
}
.dfc-resizer:hover { border-bottom-color: #7c5c38; }
.dfc-resizer-grip {
  width: 28px;
  height: 2px;
  border-radius: 1px;
  background: rgb(145 128 105 / 48%);
}
.dfc-resizer:hover .dfc-resizer-grip { background: #563905; }
.dfc-collapsed-title {
  font-size: 11px;
  color: #351704;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dfc-toggle {
  margin-left: auto;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: #7a6855;
  font: inherit;
  font-size: 10.5px;
  line-height: 16px;
  cursor: pointer;
  white-space: nowrap;
}
.dfc-toggle:hover { color: #351704; }
.detail-fact-card {
  --fact-accent: #873c66;
  --fact-badge-bg: #f3e6ee;
  --fact-badge-ink: #642248;
  background: #f8f4ec;
  border: 1px solid rgb(145 128 105 / 32%);
  border-left: 2.5px solid var(--fact-accent);
  border-radius: 4px;
  padding: 7px 9px 7px 10px;
}
.detail-fact-card.tone-duty {
  --fact-accent: #15687a;
  --fact-badge-bg: #e5f1f4;
  --fact-badge-ink: #0f4e5c;
}
.detail-fact-card.tone-rename {
  --fact-accent: #9a6528;
  --fact-badge-bg: #f6ecdb;
  --fact-badge-ink: #6e4212;
}
.detail-fact-card.tone-flow {
  --fact-accent: #6b471e;
  --fact-badge-bg: #efe6d8;
  --fact-badge-ink: #4a2e10;
}
.dfc-head { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
.dfc-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--fact-badge-bg);
  color: var(--fact-badge-ink);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
}
.dfc-time {
  font-size: 11px;
  line-height: 16px;
  color: #7a6855;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dfc-bounded-tag {
  padding: 0 4px;
  border-radius: 2px;
  border: 1px dashed #b47a32;
  color: #8a5614;
  font-size: 10px;
  line-height: 14px;
}
.dfc-scope-tag {
  margin-right: 4px;
  padding: 0 4px;
  border-radius: 2px;
  background: rgb(145 128 105 / 14%);
  color: #7a5f3c;
  font-size: 9.5px;
  line-height: 14px;
}
.dfc-close {
  margin-left: 2px;
  padding: 0 3px;
  border: 0;
  background: transparent;
  color: #8c7a66;
  font: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
.dfc-close:hover { color: #351704; }
.dfc-entities { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 5px; font-size: 12px; line-height: 18px; }
.dfc-arrow { color: #9c8a75; font-size: 11px; }
.dfc-ent-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 5px;
  border-radius: 3px;
  background: #efe9dc;
  color: #3b230b;
  font: inherit;
  font-size: 12px;
  line-height: 19px;
  border: 1px solid rgb(145 128 105 / 26%);
}
.dfc-ent-chip.is-link { cursor: pointer; background: #fcfaf5; border-color: rgb(145 128 105 / 45%); }
.dfc-ent-chip.is-link:hover { background: #f0e6d4; border-color: #7c5c38; }
.dfc-ext { font-size: 10px; color: #8c7458; }
.dfc-title-line { margin-bottom: 4px; font-size: 12.5px; font-weight: 600; color: #351704; }
.dfc-summary { margin: 0 0 5px; font-size: 11.5px; line-height: 17px; color: #5b4734; }
.dfc-meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 5px; }
.dfc-era { font-size: 11px; line-height: 16px; color: #6b5338; font-weight: 500; }
.dfc-meta-pill { padding: 0 5px; border-radius: 3px; background: rgb(145 128 105 / 12%); color: #5d4a35; font-size: 10.5px; line-height: 16px; }
.dfc-duty-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  margin-bottom: 5px;
  padding: 3px 6px;
  border-radius: 3px;
  background: #edf5f7;
  border-left: 2px solid #15687a;
  font-size: 11px;
  line-height: 16px;
}
.dfc-duty-k { flex: none; color: #0f4e5c; font-weight: 600; }
.dfc-duty-v { color: #1c3f47; }
.dfc-quotes { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.dfc-quote-item {
  padding: 4px 7px;
  background: #fcfaf5;
  border-left: 2px solid rgb(145 128 105 / 38%);
  border-radius: 0 3px 3px 0;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.dfc-quote-item.is-active { background: #fffdf8; border-left-color: var(--fact-accent); }
.dfc-quote-text { margin: 0; font-size: 11.5px; line-height: 17px; color: #351704; }
.dfc-quote-bar { display: flex; align-items: center; justify-content: flex-end; gap: 4px; margin-top: 2px; }
.dfc-quote-src { font-size: 10.5px; line-height: 14px; color: #85725c; }
.dfc-quote-src-btn {
  padding: 0 4px;
  border: 0;
  border-bottom: 1px dotted #918069;
  background: transparent;
  color: #6b5132;
  font: inherit;
  font-size: 10.5px;
  line-height: 15px;
  cursor: pointer;
}
.dfc-quote-src-btn:hover { color: #351704; border-bottom-style: solid; }
.dfc-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding-top: 5px; border-top: 1px solid rgb(145 128 105 / 20%); }
.dfc-foot-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
.dfc-count { font-size: 10.5px; color: #8c7a66; }
.dfc-scribe-btn {
  padding: 1px 7px;
  border-radius: 3px;
  border: 1px solid rgb(145 128 105 / 48%);
  background: #fcfaf5;
  color: #563905;
  font: inherit;
  font-size: 11px;
  line-height: 17px;
  cursor: pointer;
}
.dfc-scribe-btn:hover { background: #efe7d8; border-color: #7c5c38; color: #351704; }
</style>
