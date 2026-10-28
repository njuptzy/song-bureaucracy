<template>
  <section v-if="entityIds.length" class="cbdb-panel" aria-labelledby="cbdb-panel-title">
    <header class="cbdb-heading">
      <h2 id="cbdb-panel-title"><svg class="cbdb-title-art" width="190" height="57" viewBox="0 0 190 57" role="img" aria-label="任官记录">
        <text x="0" y="34.41">任官记录</text>
        <text class="cbdb-title-note" x="84" y="34.41">CBDB</text>
        <line x1="1.65" x2="174.4" y1="48.81" y2="48.81" />
      </svg></h2>
      <button class="cbdb-fold" type="button" :aria-expanded="!folded" aria-controls="cbdb-panel-body" :title="folded ? '展开任官记录' : '收起任官记录'" @click="folded = !folded">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path :d="folded ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
      </button>
    </header>
    <div v-show="!folded" id="cbdb-panel-body" class="cbdb-body">
      <article v-for="id in entityIds" :key="id" class="cbdb-entity">
        <template v-if="records[id]?.status === 'loaded'">
          <template v-for="record in [records[id].data]" :key="record.entityId">
            <h3>{{ record.title }}</h3>
            <p v-if="!record.enabled" class="cbdb-muted">当前服务未接入 CBDB。</p>
            <p v-else-if="!record.match" class="cbdb-muted">CBDB 宋代官名中没有同名者。</p>
            <template v-else>
              <p class="cbdb-stats" :title="record.source">
                <template v-if="record.firstYear">{{ record.firstYear }}–{{ record.lastYear }}年 · </template>{{ record.total ? `任官 ${record.people} 人` : '无任官记录' }}<template v-if="record.match.kind !== 'exact'"> · CBDB 作“{{ record.match.names.join('、') }}”</template>
              </p>
              <div v-if="record.dated && record.firstYear" class="cbdb-axis-box" title="滚轮缩放 · 拖动平移 · 双击复原"
                   @wheel.prevent="onWheel($event, record)" @pointerdown="onPointerDown($event, record)" @dblclick="resetView(record)">
                <div class="cbdb-track" :style="{ height: `${trackHeight(record)}px` }">
                  <span v-for="mark in marks(record)" :key="mark.key" class="cbdb-mark"
                        :class="{ active: hoveredKey === mark.key || pickedKey === mark.key }"
                        :style="{ left: `${mark.left}%`, width: `max(3px, ${mark.width}%)`, top: `${mark.lane * LANE_HEIGHT + 1}px` }"
                        @pointerenter="showTip($event, record, mark)" @pointermove="moveTip($event)" @pointerleave="hideTip(mark)"
                        @click.stop="pickMark(record, mark)" />
                </div>
                <div class="cbdb-ticks">
                  <span v-for="tick in ticks(record)" :key="tick.year" :style="{ left: `${tick.left}%` }">{{ tick.year }}</span>
                </div>
              </div>
              <details v-if="record.dated" class="cbdb-list" :open="openLists[record.entityId]" @toggle="openLists[record.entityId] = $event.target.open">
                <summary>任官记录（{{ record.dated }}）</summary>
                <ol>
                  <li v-for="(item, n) in record.postings" :key="n" :data-row="`${record.entityId}:${n}`"
                      :class="{ outside: item.outsideSong, active: hoveredKey === `${record.entityId}:${n}`, picked: pickedKey === `${record.entityId}:${n}` }"
                      @pointerenter="hoveredKey = `${record.entityId}:${n}`" @pointerleave="hoveredKey = null"
                      @click="pickRow(record, item, n)">
                    <span class="cbdb-years">{{ yearText(item) }}</span>
                    <span class="cbdb-person">{{ item.person }}</span>
                    <span v-if="item.office !== record.match.names[0]" class="cbdb-office">{{ item.office }}</span>
                    <span v-if="item.source" class="cbdb-source">{{ item.source }}<template v-if="item.pages"> {{ item.pages }}</template></span>
                  </li>
                </ol>
                <p v-if="record.truncated" class="cbdb-muted">仅列前 {{ record.postings.length }} 条。</p>
              </details>
            </template>
          </template>
        </template>
        <p v-else-if="records[id]?.status === 'error'" class="cbdb-muted">任官记录读取失败。</p>
        <p v-else class="cbdb-muted">正在读取任官记录…</p>
      </article>
    </div>
    <div v-if="tip" class="cbdb-tip" :style="{ left: `${tip.x}px`, top: `${tip.y}px` }">
      <b>{{ tip.years }}</b> {{ tip.person }}<span v-if="tip.office"> · {{ tip.office }}</span>
    </div>
  </section>
</template>
<script setup>
import { nextTick, reactive, ref, watch } from 'vue';
import { assignLanes, isFullWindow, panWindow, yearExtent, yearTicks, zoomWindow } from '../utils/year_window.js';
const props = defineProps({ entityIds: { type: Array, default: () => [] } });
// pick-posting：点选一条任官记录，右栏“古籍原文”区改为显示它在 CBDB 中的原始记录
const emit = defineEmits(['pick-posting']);
const LANE_HEIGHT = 5, MAX_LANES = 8;
const records = reactive({});
const folded = ref(false);
try { folded.value = localStorage.getItem('song-cbdb-panel-folded-v1') === 'true'; } catch { /* 默认展开 */ }
watch(folded, (value) => { try { localStorage.setItem('song-cbdb-panel-folded-v1', String(value)); } catch { /* 会话内有效 */ } });
function load(id) {
  if (records[id]) return;
  records[id] = { status: 'loading' };
  fetch(`/api/cbdb/entity/${encodeURIComponent(id)}`, { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((data) => { records[id] = { status: 'loaded', data }; })
    .catch(() => { records[id] = { status: 'error' }; });
}
watch(() => props.entityIds, (ids) => ids.forEach(load), { immediate: true });
function yearText(item) {
  if (item.first && item.last && item.last !== item.first) return `${item.first}–${item.last}`;
  return String(item.first || item.last);
}
// 横轴范围按该官名任官记录的实际首末年，不拉到宋亡；缩放、平移只在这个范围内（见 year_window.js）。
const views = reactive({});
const openLists = reactive({});
const hoveredKey = ref(null), pickedKey = ref(null), tip = ref(null);
const extentOf = (record) => yearExtent([record.firstYear, record.lastYear]);
const viewOf = (record) => views[record.entityId] || extentOf(record);
const markCache = new WeakMap();
function laidOut(record) {
  if (!markCache.has(record)) {
    const items = record.postings.map((item, n) => ({ item, n, start: item.first || item.last, end: (item.last || item.first) + 1 }))
      .filter(({ item }) => !item.outsideSong);
    const lanes = assignLanes(items, MAX_LANES);
    markCache.set(record, items.map((entry, i) => ({ ...entry, key: `${record.entityId}:${entry.n}`, lane: lanes[i] })));
  }
  return markCache.get(record);
}
function trackHeight(record) {
  return (Math.max(0, ...laidOut(record).map((mark) => mark.lane)) + 1) * LANE_HEIGHT + 2;
}
function marks(record) {
  const [lo, hi] = viewOf(record), span = hi - lo;
  return laidOut(record).filter((mark) => mark.end > lo && mark.start < hi)
    .map((mark) => ({ ...mark, left: ((mark.start - lo) / span) * 100, width: ((mark.end - mark.start) / span) * 100 }));
}
function ticks(record) {
  const [lo, hi] = viewOf(record);
  return yearTicks([lo, hi]).map((year) => ({ year, left: ((year - lo) / (hi - lo)) * 100 })).filter((tick) => tick.left > 5 && tick.left < 95);
}
function yearAt(event, record) {
  const box = event.currentTarget.getBoundingClientRect(), [lo, hi] = viewOf(record);
  return lo + ((event.clientX - box.left) / box.width) * (hi - lo);
}
function onWheel(event, record) {
  const extent = extentOf(record), view = viewOf(record);
  const width = event.currentTarget.getBoundingClientRect().width;
  views[record.entityId] = Math.abs(event.deltaX) > Math.abs(event.deltaY)
    ? panWindow(view, extent, (event.deltaX / width) * (view[1] - view[0]))
    : zoomWindow(view, extent, Math.exp(event.deltaY * 0.002), yearAt(event, record));
  tip.value = null;
}
let drag = null;
function onPointerDown(event, record) {
  if (event.button !== 0) return;
  const view = viewOf(record);
  if (isFullWindow(view, extentOf(record))) return;
  drag = { record, x: event.clientX, view, width: event.currentTarget.getBoundingClientRect().width };
  window.addEventListener('pointermove', onDrag);
  window.addEventListener('pointerup', endDrag, { once: true });
}
function onDrag(event) {
  const years = ((drag.x - event.clientX) / drag.width) * (drag.view[1] - drag.view[0]);
  views[drag.record.entityId] = panWindow(drag.view, extentOf(drag.record), years);
  tip.value = null;
}
function endDrag() {
  window.removeEventListener('pointermove', onDrag);
  drag = null;
}
function resetView(record) {
  delete views[record.entityId];
}
function showTip(event, record, mark) {
  hoveredKey.value = mark.key;
  const { item } = mark;
  tip.value = { x: event.clientX, y: event.clientY, years: yearText(item), person: item.person, office: item.office !== record.match.names[0] ? item.office : '' };
}
function moveTip(event) {
  if (tip.value) tip.value = { ...tip.value, x: event.clientX, y: event.clientY };
}
function hideTip(mark) {
  if (hoveredKey.value === mark.key) hoveredKey.value = null;
  tip.value = null;
}
function pickRow(record, item, n) {
  pickedKey.value = `${record.entityId}:${n}`;
  emit('pick-posting', { postingId: item.postingId, officeId: item.officeId, person: item.person, office: item.office });
}
// 点选任职段：同点选清单一行，并展开清单滚到这一行。
function pickMark(record, mark) {
  pickRow(record, mark.item, mark.n);
  openLists[record.entityId] = true;
  nextTick(() => document.querySelector(`.cbdb-list li[data-row="${mark.key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}
</script>
<style scoped>
.cbdb-panel { flex: none; display: flex; flex-direction: column; max-height: 45%; min-height: 0; }
.cbdb-heading { position: relative; flex: none; margin: 0 7.27px; }
h2 { margin: 0; line-height: 0; }
.cbdb-title-art { display: block; overflow: visible; }
.cbdb-title-art text { fill: #563905; font: 400 20.049px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.cbdb-title-art .cbdb-title-note { fill: #918069; font: 400 11px "Helvetica Neue", Arial, sans-serif; letter-spacing: .04em; }
.cbdb-title-art line { stroke: #351704; stroke-width: 0.82; }
.cbdb-fold { position: absolute; left: 112px; top: 22px; width: 18px; height: 18px; padding: 0; display: flex; align-items: center; justify-content: center; color: #918069; background: transparent; border: 0; cursor: pointer; }
.cbdb-fold:hover { color: #351704; }
.cbdb-fold:focus-visible { outline: 1px solid #896137; outline-offset: 1px; }
.cbdb-body { overflow: auto; min-height: 0; padding: 0 12px 10px; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; color: var(--ink, #402b1d); scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; }
.cbdb-entity { padding: 6px 0 10px; }
.cbdb-entity + .cbdb-entity { border-top: 1px solid var(--line, #e3d9ca); }
h3 { margin: 0 0 6px; font: 400 18px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
p { margin: 0; }
.cbdb-stats, .cbdb-muted { color: var(--taupe, #786657); }
.cbdb-stats { font-size: 13px; line-height: 1.7; }
.cbdb-muted { font-size: 13px; line-height: 1.8; }
.cbdb-axis-box { position: relative; margin: 6px 0 4px; cursor: grab; user-select: none; touch-action: none; }
.cbdb-axis-box:active { cursor: grabbing; }
.cbdb-track { position: relative; overflow: hidden; border-bottom: 1px solid #b6a58d; }
.cbdb-mark { position: absolute; height: 4px; border-radius: 1px; background: #806342; opacity: .55; cursor: pointer; transition: opacity .12s; }
.cbdb-mark.active { opacity: 1; background: #563905; outline: 1px solid #f3eadf; z-index: 1; }
.cbdb-ticks { position: relative; height: 14px; overflow: hidden; font: 10px/14px "Helvetica Neue", Arial, sans-serif; color: #b6a58d; font-variant-numeric: tabular-nums; }
.cbdb-ticks span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
.cbdb-tip { position: fixed; z-index: 30; transform: translate(-50%, calc(-100% - 10px)); pointer-events: none; padding: 3px 7px; white-space: nowrap; font-size: 12.5px; line-height: 1.5; color: #f6efe5; background: #402b1d; border-radius: 2px; }
.cbdb-tip b { font: 600 11.5px "Helvetica Neue", Arial, sans-serif; font-variant-numeric: tabular-nums; }
.cbdb-list summary { cursor: pointer; font-size: 13px; color: var(--taupe, #786657); padding: 2px 0 4px; }
.cbdb-list summary:hover { color: #351704; }
.cbdb-list ol { list-style: none; margin: 0; padding: 0; }
.cbdb-list li { cursor: pointer; display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; padding: 3px 0; font-size: 14px; line-height: 1.6; border-top: 1px dotted rgba(145, 128, 105, .35); }
.cbdb-list li.outside { color: var(--taupe, #786657); }
.cbdb-list li.active { background: #91806912; }
.cbdb-list li.picked { background: #9180692a; }
.cbdb-years { flex: none; min-width: 5.6em; font: 12px/1.6 "Helvetica Neue", Arial, sans-serif; font-variant-numeric: tabular-nums; color: #624828; }
.cbdb-person { flex: none; }
.cbdb-office, .cbdb-source { font-size: 12px; color: var(--taupe, #786657); }
</style>
