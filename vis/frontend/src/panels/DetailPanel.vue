<template>
  <div v-show="bounds" class="detail-panel-body" :style="panelStyle" :aria-label="t('vue.detailPanel.detailText')"
    tabindex="0" @wheel.stop @pointerdown.stop @click.stop>
    <div v-if="factSection" class="detail-fact-dock" :class="{ 'is-collapsed': factCollapsed }" :style="factDockStyle" :data-detail-section="factSection.key">
      <div class="detail-fact-card" :class="`tone-${factSection.factCard.tone || 'staff'}`">
        <div class="dfc-head">
          <span class="dfc-badge">{{ factSection.factCard.badge }}</span>
          <span v-if="factSection.factCard.time" class="dfc-time">{{ factSection.factCard.time }}</span>
          <span v-if="factSection.factCard.isBounded" class="dfc-bounded-tag">模糊</span>
          <span v-if="factCollapsed && factSection.factCard.title" class="dfc-collapsed-title">{{ factSection.factCard.title }}</span>
          <button type="button" class="dfc-toggle" :title="factCollapsed ? '展开当前图元溯源卡' : '收起为单行，腾出更多原文空间'" :aria-expanded="!factCollapsed" @click.stop="factCollapsed = !factCollapsed">{{ factCollapsed ? '展开 ▾' : '收起 ▴' }}</button>
          <button v-if="factSection.factCard.onClear" type="button" class="dfc-close" title="取消选中当前图元" aria-label="取消选中当前图元" @click.stop="factSection.factCard.onClear()">×</button>
        </div>
        <template v-if="!factCollapsed">
        <div v-if="factSection.factCard.entities.length" class="dfc-entities">
          <template v-for="(ent, eIdx) in factSection.factCard.entities" :key="ent.id">
            <span v-if="eIdx > 0" class="dfc-arrow">→</span>
            <button v-if="ent.run" type="button" class="dfc-ent-chip is-link" :title="`切看「${ent.title}」词条`" @click.stop="ent.run()">{{ ent.title }}<span class="dfc-ext">↗</span></button>
            <span v-else class="dfc-ent-chip">{{ ent.title }}</span>
          </template>
          <span v-if="factSection.factCard.quotaText" class="dfc-time">{{ factSection.factCard.quotaText }}</span>
        </div>
        <div v-else-if="factSection.factCard.title" class="dfc-title-line">{{ factSection.factCard.title }}</div>
        <div v-if="factSection.factCard.eraTime || factSection.factCard.metaTags?.length" class="dfc-meta-row">
          <span v-if="factSection.factCard.eraTime" class="dfc-era">{{ factSection.factCard.eraTime }}</span>
          <span v-for="(tag, tIdx) in factSection.factCard.metaTags || []" :key="tIdx" class="dfc-meta-pill">{{ tag }}</span>
        </div>
        <div v-if="factSection.factCard.officeDutyNames?.length" class="dfc-duty-row">
          <span class="dfc-duty-k">专掌职事</span>
          <span class="dfc-duty-v">{{ factSection.factCard.officeDutyNames.join('；') }}</span>
        </div>
        <p v-if="factSection.factCard.summary" class="dfc-summary">{{ factSection.factCard.summary }}</p>
        <div v-if="factSection.factCard.quotes.length" class="dfc-quotes">
          <div v-for="(q, qIdx) in factSection.factCard.quotes" :key="qIdx" class="dfc-quote-item" :class="{ 'is-active': q.isActive }">
            <p v-if="q.quotation" class="dfc-quote-text">“{{ q.quotation }}”</p>
            <div class="dfc-quote-bar">
              <button v-if="q.shortSource && q.onSelect" type="button" class="dfc-quote-src-btn" :title="`${q.fullSource || q.shortSource}（点击切看该词条全文并定位）`" @click.stop="q.onSelect()">{{ q.shortSource }} ↗</button>
              <span v-else-if="q.shortSource" class="dfc-quote-src" :title="q.fullSource">{{ q.shortSource }}</span>
            </div>
          </div>
        </div>
        <div class="dfc-foot">
          <span class="dfc-count">
            <template v-if="factSection.factCard.recordIds?.length">{{ factSection.factCard.recordIds.join(' · ') }} · </template>{{ factSection.factCard.totalCitations ? `${factSection.factCard.totalCitations} 引文` : '未单列引文' }}
          </span>
          <div class="dfc-foot-actions">
            <button v-if="factSection.factCard.onOpenScan" type="button" class="dfc-scribe-btn" title="查看原书辞典扫描页" @click.stop="factSection.factCard.onOpenScan()">原页</button>
            <button v-if="factSection.factCard.onAskScribe" type="button" class="dfc-scribe-btn" title="交右侧 ScribeAgent 核查该图元" @click.stop="factSection.factCard.onAskScribe()">史官核查</button>
          </div>
        </div>
        </template>
      </div>
    </div>
    <div v-if="factSection && !factCollapsed" class="dfc-resizer" role="separator" aria-orientation="horizontal" title="上下拖动调节溯源卡高度（双击恢复默认全展开）" @pointerdown.stop.prevent="startFactResize" @dblclick.stop="factDockHeight = null">
      <span class="dfc-resizer-grip" />
    </div>
    <div ref="viewport" class="detail-prose-scroll" @scroll="onScroll">
      <!-- 引文定位的临时提示：浮在原文上方，不占版面，几秒后自动消失 -->
      <div class="detail-notice-anchor"><p v-if="notice" class="detail-quote-notice" role="status">{{ label(notice) }}</p></div>
      <div ref="content" class="detail-panel-content">
        <section v-for="section in proseSections" :key="section.key"
          class="detail-section" :data-detail-section="section.key">
          <header v-if="section.label || section.actions.length" class="detail-section-heading">
            <button v-if="section.labelAction" type="button" class="detail-section-label detail-label-link"
              :disabled="section.labelAction.disabled" @click="activate(section.labelAction, $event)">{{ label(section.label) }}</button>
            <h3 v-else-if="section.label" class="detail-section-label">{{ label(section.label) }}</h3>
            <div v-if="section.actions.length" class="detail-section-actions">
              <button v-for="(action, index) in section.actions" :key="action.key ?? index" type="button"
                class="detail-evidence-action" :disabled="action.disabled"
                :aria-label="label(action.ariaLabel || action.label)" :title="label(action.title)"
                @click="activate(action, $event)">{{ label(action.label) }}</button>
            </div>
          </header>
          <div class="detail-section-value" :class="toneClass(section)"
            :data-detail-section-content="section.key"><template v-for="(part, index) in section.parts" :key="index"><a v-if="part.reference" href="#" class="source-citation-link"
                :aria-label="t('vue.detailPanel.viewOriginalSourcesFor', { value1: part.reference.label })"
                @click.prevent="openReference(part.reference, section, $event)"
                @keydown.space.prevent="openReference(part.reference, section, $event)"><mark v-if="part.highlighted || part.located" :class="markClass(section, part)" :title="markTitle(section, part)" :data-quote="part.located ? part.quote : null">{{ part.text }}</mark><template v-else>{{ part.text }}</template></a><mark v-else-if="part.highlighted || part.located" :class="markClass(section, part)" :title="markTitle(section, part)" :data-quote="part.located ? part.quote : null">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup>
import { t, label } from '../text/dict.js';
/**
 * 左栏详情正文面板组件。
 * 在共享设计舞台坐标系下渲染当前实体、关系或演变事件的分节正文，处理关键词与逐字证据高亮、
 * 古籍出处跳转链接、审核色调标记以及滚动偏移同步（面板外框与标题由外层 SVG 负责）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { highlightSegments } from "../text/labels.js";
import { linkedEvidenceSegments } from '../utils/source_links.js';
import { layeredSegments } from "../domain/quote_locate.js";

// Bounds are already in the shared design stage's coordinates. The surrounding
// SVG owns the title, frame and header actions; this component owns only text.
const props = defineProps({
  bounds: { type: Object, default: null },
  sections: { type: Array, default: () => [] },
  fontFamily: { type: String, default: 'FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif' },
  scrollOffset: { type: Number, default: 0 },
  scrollKey: { type: [String, Number], default: '' },
});
const emit = defineEmits(['scroll', 'source-reference']);
const viewport = ref(null);
const content = ref(null);

/**
 * 将数值安全转换为像素单位字符串，非有限值回退为 `'0px'`。
 * @param {unknown} value - 待转换的坐标或尺寸数值
 * @returns {string} 像素字符串（如 `'120px'`）
 */
const pixel = value => `${Number.isFinite(Number(value)) ? Number(value) : 0}px`;
const panelStyle = computed(() => ({
  left: pixel(props.bounds?.x ?? props.bounds?.left),
  top: pixel(props.bounds?.y ?? props.bounds?.top),
  width: pixel(props.bounds?.width),
  height: pixel(props.bounds?.height),
  fontFamily: props.fontFamily,
}));
const renderedSections = computed(() => props.sections.filter(Boolean).map((section, index) => ({
  ...section,
  key: section.key ?? `section-${index}`,
  value: String(section.value ?? ''),
  actions: [section.evidenceAction, ...(section.actions || [])].filter(Boolean),
  // quoteRanges：所选时间线记载的逐字引文在本段原文中的位置，与名称高亮叠加
  parts: linkedEvidenceSegments(section.quoteRanges?.length
    ? layeredSegments(section.value, section.highlightTerms, section.quoteRanges)
    : highlightSegments(section.value, section.highlightTerms)),
})));

/**
 * 根据分节审核色调标识返回对应的样式类名。
 * @param {Object} section - 详情分节配置对象
 * @returns {string} 审核色调 CSS 类名，无匹配时返回空字符串
 */
const factSection = computed(() => renderedSections.value.find(s => Boolean(s.factCard)) || null);
const proseSections = computed(() => renderedSections.value.filter(s => !s.factCard));
const factCollapsed = ref(false);
const factDockHeight = ref(null);
const factDockStyle = computed(() => {
  if (factCollapsed.value || factDockHeight.value == null) return {};
  return { height: `${factDockHeight.value}px`, maxHeight: '78%' };
});
let stopFactResize = () => {};
function startFactResize(event) {
  const dock = event.currentTarget?.previousElementSibling;
  const host = event.currentTarget?.parentElement;
  if (!dock || !host) return;
  const startY = event.clientY;
  const startH = dock.getBoundingClientRect().height;
  const hostH = host.getBoundingClientRect().height || 400;
  const scale = hostH / (Number(props.bounds?.height) || hostH);
  const move = (e) => {
    const delta = (e.clientY - startY) / (scale || 1);
    const maxH = Math.max(88, (Number(props.bounds?.height) || 400) * 0.78);
    factDockHeight.value = Math.round(Math.max(64, Math.min(maxH, startH / (scale || 1) + delta)));
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    stopFactResize = () => {};
  };
  stopFactResize();
  stopFactResize = up;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
watch(() => factSection.value?.key, (nextKey, prevKey) => {
  if (nextKey && nextKey !== prevKey) {
    factCollapsed.value = false;
    factDockHeight.value = null;
  }
});
onBeforeUnmount(() => stopFactResize());
const toneClass = section => ['green', 'amber', 'critical', 'red'].includes(section.reviewTone)
  ? `review-tone-${section.reviewTone}` : '';

/**
 * 根据分节高亮类型返回对应的高亮样式类名（实体名称高亮或关系原文证据高亮）。
 * @param {Object} section - 详情分节配置对象
 * @returns {string} 高亮 CSS 类名
 */
const highlightClass = section => section.highlightStyle === 'name' ? 'detail-name-highlight' : 'detail-evidence-highlight';

/**
 * 获取高亮文本片段的悬停提示文案。
 * @param {Object} section - 详情分节配置对象
 * @returns {string} 悬停提示文本
 */
const highlightTitle = section => label(section.highlightTitle) || (section.highlightStyle === 'name'
  ? t('vue.detailPanel.entityNameOrVerbatimEvidence') : t('vue.detailPanel.relationshipVerbatimEvidence'));

/**
 * 合并名称/证据高亮与“所选记载引文定位”两层标记的样式类。
 * @param {Object} section - 详情分节配置对象
 * @param {Object} part - 文本片段
 * @returns {string[]} 样式类名
 */
const markClass = (section, part) => [part.highlighted ? highlightClass(section) : '', part.located ? 'detail-quote-located' : ''].filter(Boolean);

/**
 * 高亮片段的悬停提示：引文定位优先。
 * @param {Object} section - 详情分节配置对象
 * @param {Object} part - 文本片段
 * @returns {string} 提示文本
 */
const markTitle = (section, part) => part.located ? t('vue.detailPanel.selectedRecordQuotation') : highlightTitle(section);

/**
 * 触发详情分节标题或操作按钮的回调动作。
 * @param {Object} action - 包含 `disabled` 与 `run` 回调的操作描述对象
 * @param {Event} event - 触发该操作的 DOM 事件
 * @returns {void}
 */
function activate(action, event) {
  if (!action.disabled) action.run?.(event);
}

/**
 * 触发古籍引用链接点击/按键事件，向上层派发打开古籍原文对照请求。
 * @param {Object} reference - 解析出的古籍出处引用元数据
 * @param {Object} section - 所属详情分节对象
 * @param {Event} event - 触发跳转的鼠标或键盘事件
 * @returns {void}
 */
function openReference(reference, section, event) {
  emit('source-reference', { ...reference, text: section.value, trigger: event.currentTarget });
}

/**
 * 监听视口滚动并向宿主同步当前垂直滚动位置。
 * @returns {void}
 */
function onScroll() {
  emit('scroll', viewport.value?.scrollTop ?? 0);
}

/**
 * 将详情视口滚动至指定的垂直像素偏移位置。
 * @param {number} [offset=0] - 目标垂直滚动偏移量（像素）
 * @returns {void}
 */
function scrollTo(offset = 0) {
  if (viewport.value) viewport.value.scrollTop = Number.isFinite(offset) ? Math.max(0, offset) : 0;
}

/**
 * 等待 DOM 更新后将详情视口滚动至指定键名的分节顶部。
 * @param {string|number} key - 目标详情分节的唯一标识 `key`
 * @returns {Promise<boolean>} 找到目标分节并成功定位时返回 `true`，否则返回 `false`
 */
async function scrollToSection(key) {
  await nextTick();
  const target = [...(content.value?.children || [])]
    .find(node => node.dataset.detailSection === String(key));
  if (!target || !viewport.value) return false;
  scrollTo(target.offsetTop);
  emit('scroll', viewport.value.scrollTop);
  return true;
}
/**
 * 等待 DOM 更新后滚动到第 index 条记载引文的首个高亮处，并使其居于视口上部。
 * 同步回写滚动位置给宿主，避免随后触发的异步重绘把视口拉回顶部。
 * @param {number} index - 引文序号（与分节 quoteRanges 的 quote 一致）
 * @returns {Promise<boolean>} 找到并定位时返回 `true`
 */
async function scrollToQuote(index) {
  await nextTick();
  const target = content.value?.querySelector(`mark[data-quote="${Number(index)}"]`);
  if (!target || !viewport.value) return false;
  // offsetTop 以 .detail-panel-content（position: relative）为基准，不受舞台整体缩放影响
  let top = 0;
  let reachedContent = false;
  for (let node = target; node; node = node.offsetParent) {
    if (node === content.value) {
      reachedContent = true;
      break;
    }
    top += node.offsetTop;
  }
  if (!reachedContent) {
    const section = target.closest('.detail-section');
    if (section) top = section.offsetTop;
  }
  scrollTo(top - Math.min(48, viewport.value.clientHeight / 4));
  emit('scroll', viewport.value.scrollTop);
  return true;
}
watch(() => [props.scrollKey, props.scrollOffset], () => scrollTo(props.scrollOffset), { flush: 'post' });
onMounted(() => scrollTo(props.scrollOffset));
const notice = ref('');
let noticeTimer = 0;
/**
 * 在原文上方浮出一条临时提示（如“未在原文中定位到该引文”），不改动原文内容。
 * @param {string} text - 提示文字
 */
function showNotice(text) {
  clearTimeout(noticeTimer);
  notice.value = String(text || '');
  if (notice.value) noticeTimer = setTimeout(() => { notice.value = ''; }, 4000);
}
onBeforeUnmount(() => clearTimeout(noticeTimer));
defineExpose({ scrollToSection, scrollToQuote, showNotice, scrollTo, getScrollOffset: () => viewport.value?.scrollTop ?? 0 });
</script>

<style scoped>
.detail-panel-body {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  pointer-events: auto;
  color: #351704;
  outline: none;
}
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
.dfc-resizer:hover {
  border-bottom-color: #7c5c38;
}
.dfc-resizer-grip {
  width: 28px;
  height: 2px;
  border-radius: 1px;
  background: rgb(145 128 105 / 48%);
}
.dfc-resizer:hover .dfc-resizer-grip {
  background: #563905;
}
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
.detail-prose-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #918069 transparent;
}
.detail-panel-body:focus-visible { outline: 1px dotted #918069; outline-offset: -1px; }
.detail-panel-content { position: relative; padding: 6px 10px 4px 0; }
.detail-section { margin: 0 0 13px; }
.detail-section:last-child { margin-bottom: 0; }
.detail-section-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 8px; margin: 0 0 7px; }
.detail-section-label { margin: 0; color: #351704; font: inherit; font-size: 16px; font-weight: 400; line-height: 20px; white-space: pre-wrap; overflow-wrap: anywhere; }
.detail-section-actions { display: flex; flex-wrap: wrap; gap: 6px 12px; margin-left: auto; }
.detail-evidence-action, .detail-label-link { padding: 0; border: 0; border-bottom: 1px dotted #918069; border-radius: 0; background: transparent; color: #563905; font: inherit; cursor: pointer; }
.detail-evidence-action { font-size: 12px; line-height: 20px; }
.detail-evidence-action:hover, .detail-label-link:hover { color: #351704; border-bottom-style: solid; }
.detail-evidence-action:disabled, .detail-label-link:disabled { cursor: default; opacity: .48; }
.detail-evidence-action:focus-visible, .detail-label-link:focus-visible { outline: 1px dashed #351704; outline-offset: 3px; }
.detail-section-value { font-size: 12px; line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
.review-tone-green { color: #357346; }
.review-tone-amber { color: #8a611f; }
.review-tone-critical { color: #6f1d1b; }
.review-tone-red { color: #9a3f35; }
mark { padding: 0; background: transparent; font: inherit; }
.detail-name-highlight { color: #563905; background: rgb(243 211 107 / 55%); border-radius: 1.5px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.detail-evidence-highlight { color: #a0432e; text-decoration: underline; text-decoration-color: #c9a46b; text-decoration-thickness: 2px; }
.detail-notice-anchor { position: sticky; top: 0; height: 0; z-index: 1; }
.detail-quote-notice { position: absolute; left: 0; right: 10px; top: 4px; margin: 0; padding: 4px 8px; font-size: 12px; line-height: 18px; color: #8a611f; background: rgb(250 246 238 / 96%); border: 1px solid rgb(145 128 105 / 45%); box-shadow: 0 2px 6px rgb(53 23 4 / 12%); pointer-events: none; }
.detail-quote-located { color: #351704; background: rgb(214 168 80 / 42%); box-shadow: inset 0 -2px #a0432e; border-radius: 1.5px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.source-citation-link { color: #795325; text-decoration: underline; cursor: pointer; }
.source-citation-link:hover { color: #351704; }
.source-citation-link:focus-visible { outline: 2px solid #795325; outline-offset: 2px; }

/* ── 当前选中沿革图元宋韵溯源卡（置顶于词条全文上方）── */
.detail-section-fact { margin: 0 0 11px; }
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
.dfc-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
}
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
.dfc-entities {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: 5px;
  font-size: 12px;
  line-height: 18px;
}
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
.dfc-ent-chip.is-link {
  cursor: pointer;
  background: #fcfaf5;
  border-color: rgb(145 128 105 / 45%);
}
.dfc-ent-chip.is-link:hover {
  background: #f0e6d4;
  border-color: #7c5c38;
}
.dfc-ext { font-size: 10px; color: #8c7458; }
.dfc-title-line {
  margin-bottom: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: #351704;
}
.dfc-summary {
  margin: 0 0 5px;
  font-size: 11.5px;
  line-height: 17px;
  color: #5b4734;
}
.dfc-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: 5px;
}
.dfc-era {
  font-size: 11px;
  line-height: 16px;
  color: #6b5338;
  font-weight: 500;
}
.dfc-meta-pill {
  padding: 0 5px;
  border-radius: 3px;
  background: rgb(145 128 105 / 12%);
  color: #5d4a35;
  font-size: 10.5px;
  line-height: 16px;
}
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
.dfc-duty-k {
  flex: none;
  color: #0f4e5c;
  font-weight: 600;
}
.dfc-duty-v {
  color: #1c3f47;
}
.dfc-quotes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 6px;
}
.dfc-quote-item {
  padding: 4px 7px;
  background: #fcfaf5;
  border-left: 2px solid rgb(145 128 105 / 38%);
  border-radius: 0 3px 3px 0;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.dfc-quote-item.is-active {
  background: #fffdf8;
  border-left-color: var(--fact-accent);
}
.dfc-quote-text {
  margin: 0;
  font-size: 11.5px;
  line-height: 17px;
  color: #351704;
}
.dfc-quote-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}
.dfc-quote-src {
  font-size: 10.5px;
  line-height: 14px;
  color: #85725c;
}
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
.dfc-quote-src-btn:hover {
  color: #351704;
  border-bottom-style: solid;
}
.dfc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px solid rgb(145 128 105 / 20%);
}
.dfc-foot-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.dfc-count {
  font-size: 10.5px;
  color: #8c7a66;
}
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
.dfc-scribe-btn:hover {
  background: #efe7d8;
  border-color: #7c5c38;
  color: #351704;
}
</style>
