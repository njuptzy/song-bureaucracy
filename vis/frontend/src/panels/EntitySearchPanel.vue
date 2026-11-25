<template>
  <div v-show="bounds" class="entity-search-panel" :style="panelStyle"
    @wheel.stop @pointerdown.stop @mousedown.stop @click.stop @dblclick.stop @keydown.stop>
    <div class="entity-search-box">
      <input ref="inputRef" class="entity-search-input" type="search"
        :placeholder="t('vue.entitySearchPanel.searchInstitutionsOrOffices')" :aria-label="t('vue.entitySearchPanel.searchInstitutionsOrOffices')"
        role="combobox" aria-autocomplete="list" aria-controls="entity-search-options"
        :aria-expanded="open" :aria-activedescendant="activeOptionId" :value="query"
        @input="onInput" @focus="onFocus" @blur="onBlur" @keydown="onKeydown"
        @compositionstart="composing = true" @compositionend="onCompositionEnd" />
      <button class="entity-search-clear" type="button" :aria-label="t('vue.entitySearchPanel.clearSearch')" :hidden="!query"
        @mousedown.prevent @click="clear">
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 2L8 8M8 2L2 8" fill="none" stroke="currentColor" stroke-width="1" />
        </svg>
      </button>
    </div>
    <div v-show="open" class="entity-search-results" :style="popupStyle">
      <div id="entity-search-options" ref="listRef" class="entity-search-list" role="listbox"
        @mousedown.prevent>
        <div v-for="(entity, index) in results" :id="`entity-search-option-${index}`"
          :key="entity.id" class="entity-search-option" role="option"
          :aria-selected="index === activeIndex" :class="{ 'is-active': index === activeIndex }"
          @mouseenter="activeIndex = index" @click="choose(entity)">
          <span class="entity-search-title">{{ entity.title }}</span>
          <span class="entity-search-tag">{{ entity.type === '机构' ? t('vue.entitySearchPanel.institution', { value1: label(entity.category || '中央机构') }) : t('vue.entitySearchPanel.office') }}</span>
        </div>
        <div v-if="!results.length && query.trim()" class="entity-search-empty">{{ t('vue.entitySearchPanel.noMatchingInstitutionsOrOffices') }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { t, label } from '../text/dict.js';
/**
 * 左栏机构与官职搜索框及下拉候选列表组件。
 * 在共享设计舞台坐标系下渲染组合框搜索控件，处理中文输入法合成态（IME）、键盘上下导航、
 * 候选列表局部滚动隔离以及选中实体的回调派发。
 */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

// Bounds are design coordinates. DesignStage supplies the only screen scaling.
const props = defineProps({
  bounds: { type: Object, default: null },
  search: { type: Function, required: true },
  fontFamily: { type: String, default: 'FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif' },
});
const emit = defineEmits(['select', 'open-change']);
const inputRef = ref(null);
const listRef = ref(null);
const query = ref('');
const results = shallowRef([]);
const activeIndex = ref(-1);
const open = ref(false);
let composing = false;
let blurTimer = null;
const rowHeight = 24;
const listMax = 240;

const panelStyle = computed(() => ({
  left: `${props.bounds?.x ?? 0}px`,
  top: `${props.bounds?.y ?? 0}px`,
  width: `${props.bounds?.width ?? 0}px`,
  height: `${props.bounds?.height ?? 24}px`,
  fontFamily: props.fontFamily,
}));
const popupStyle = computed(() => ({
  top: `${(props.bounds?.height ?? 24) - 1}px`,
  height: `${Math.min(listMax, Math.max(1, results.value.length) * rowHeight + 2)}px`,
}));
const activeOptionId = computed(() => open.value && results.value[activeIndex.value]
  ? `entity-search-option-${activeIndex.value}` : undefined);

/**
 * 更新下拉候选列表的展开状态，并在状态变化时通知父组件以协调遮挡层显隐。
 * @param {boolean} value - 是否展开下拉列表
 * @returns {void}
 */
function setOpen(value) {
  if (open.value === value) return;
  open.value = value;
  emit('open-change', value);
}

/**
 * 根据当前输入关键词执行实体检索，刷新匹配列表与默认高亮项。
 * 在中文输入法合成期间跳过检索以避免中间拼音干扰。
 * @returns {void}
 */
function update() {
  if (composing) return;
  results.value = props.search(query.value);
  activeIndex.value = results.value.length ? 0 : -1;
  setOpen(Boolean(props.bounds && query.value.trim()) && document.activeElement === inputRef.value);
}

/**
 * 处理搜索框文本输入事件并触发检索更新。
 * @param {InputEvent} event - 输入框原生 `input` 事件
 * @returns {void}
 */
function onInput(event) {
  query.value = event.target.value;
  update();
}

/**
 * 处理搜索框获得焦点事件，清除失焦关闭定时器并重新评估下拉列表展开状态。
 * @returns {void}
 */
function onFocus() {
  clearTimeout(blurTimer);
  blurTimer = null;
  update();
}

/**
 * 处理中文输入法合成结束事件，写入最终合成文本并执行检索。
 * @param {CompositionEvent} event - 输入法 `compositionend` 事件
 * @returns {void}
 */
function onCompositionEnd(event) {
  composing = false;
  query.value = event.target.value;
  update();
}

/**
 * 处理搜索框失焦事件，延迟收起下拉候选列表以允许点击列表项完成选择。
 * @returns {void}
 */
function onBlur() {
  clearTimeout(blurTimer);
  blurTimer = setTimeout(() => {
    blurTimer = null;
    if (document.activeElement !== inputRef.value) setOpen(false);
  }, 150);
}

/**
 * 选定某个机构或官职候选项，回填名称、关闭列表并向父组件派发 `select` 事件。
 * @param {Object} entity - 选中的实体对象（含 `id`、`title`、`type` 等）
 * @returns {void}
 */
function choose(entity) {
  query.value = entity.title;
  setOpen(false);
  emit('select', entity);
}

/**
 * 清空搜索关键词、保持输入框焦点并重置检索结果。
 * @returns {void}
 */
function clear() {
  query.value = '';
  inputRef.value?.focus();
  update();
}

/**
 * 处理搜索框键盘导航事件（上下方向键切换候选项并局部滚动、回车确认选择、Esc 清空失焦）。
 * @param {KeyboardEvent} event - 键盘按下事件
 * @returns {Promise<void>}
 */
async function onKeydown(event) {
  if (composing || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!open.value || !results.value.length) return;
    activeIndex.value = (activeIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + results.value.length) % results.value.length;
    await nextTick();
    const list = listRef.value;
    const row = list?.children[activeIndex.value];
    if (!row) return;
    // Scroll this list only: never move the outer design stage when using keys.
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (open.value && results.value[activeIndex.value]) choose(results.value[activeIndex.value]);
  } else if (event.key === 'Escape') {
    query.value = '';
    update();
    inputRef.value?.blur();
  }
}

watch(() => props.bounds, (bounds) => {
  if (!bounds) {
    setOpen(false);
    inputRef.value?.blur();
  }
});
onBeforeUnmount(() => {
  clearTimeout(blurTimer);
  if (open.value) emit('open-change', false);
});
</script>

<style scoped>
.entity-search-panel {
  position: absolute;
  z-index: 30;
  color: #563905;
  pointer-events: none;
}
.entity-search-box {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 24px;
  align-items: center;
  width: 100%;
  height: 100%;
  max-width: 100%;
  pointer-events: auto;
}
.entity-search-input {
  grid-area: 1 / 1 / 2 / 3;
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  padding: 2px 28px 2px 8px;
  border: .8px solid #563905;
  border-radius: 0;
  background: transparent;
  color: #563905;
  font: inherit;
  font-size: 12px;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
}
.entity-search-input::-webkit-search-cancel-button,
.entity-search-input::-webkit-search-decoration { -webkit-appearance: none; }
.entity-search-input::placeholder { color: #756156; opacity: 1; }
.entity-search-clear {
  grid-area: 1 / 2 / 2 / 3;
  justify-self: center;
  width: 22px;
  height: 22px;
  min-width: 0;
  display: grid;
  place-items: center;
  margin: 0;
  padding: 0;
  -webkit-appearance: none;
  appearance: none;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: #563905;
  cursor: pointer;
}
.entity-search-clear[hidden] { display: none; }
.entity-search-clear:hover { background: #a5a68d33; }
.entity-search-clear:focus-visible { outline: .8px solid #563905; outline-offset: -2px; }
.entity-search-results {
  position: absolute;
  left: 0;
  width: 100%;
  pointer-events: auto;
}
.entity-search-list {
  position: relative;
  width: 100%;
  max-width: 100%;
  height: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  border: .8px solid #563905;
  background: #f5f3ec url('../assets/timeline/paper.png') center/cover;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #918069 transparent;
}
.entity-search-option {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: baseline;
  padding: 3px 8px;
  cursor: pointer;
  font-size: 12px;
  line-height: 18px;
}
.entity-search-option.is-active { background: #a5a68d4d; }
.entity-search-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entity-search-tag { flex: none; font-size: 11px; color: #918069; }
.entity-search-empty { padding: 4px 8px; font-size: 12px; color: #756156; }
</style>
