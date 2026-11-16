<template>
  <div v-show="bounds" ref="viewport" class="detail-panel-body" :style="panelStyle" aria-label="详情正文"
    tabindex="0" @scroll="onScroll" @wheel.stop @pointerdown.stop @click.stop>
    <div ref="content" class="detail-panel-content">
      <section v-for="section in renderedSections" :key="section.key"
        class="detail-section" :data-detail-section="section.key">
        <header v-if="section.label || section.actions.length" class="detail-section-heading">
          <button v-if="section.labelAction" type="button" class="detail-section-label detail-label-link"
            :disabled="section.labelAction.disabled" @click="activate(section.labelAction, $event)">{{ section.label }}</button>
          <h3 v-else-if="section.label" class="detail-section-label">{{ section.label }}</h3>
          <div v-if="section.actions.length" class="detail-section-actions">
            <button v-for="(action, index) in section.actions" :key="action.key ?? index" type="button"
              class="detail-evidence-action" :disabled="action.disabled"
              :aria-label="action.ariaLabel || action.label" :title="action.title"
              @click="activate(action, $event)">{{ action.label }}</button>
          </div>
        </header>
        <div class="detail-section-value" :class="toneClass(section)"
          :data-detail-section-content="section.key"><template v-for="(part, index) in section.parts" :key="index"><a v-if="part.reference" href="#" class="source-citation-link"
              :aria-label="`查看${part.reference.label}古籍原文`"
              @click.prevent="openReference(part.reference, section, $event)"
              @keydown.space.prevent="openReference(part.reference, section, $event)"><mark v-if="part.highlighted" :class="highlightClass(section)" :title="highlightTitle(section)">{{ part.text }}</mark><template v-else>{{ part.text }}</template></a><mark v-else-if="part.highlighted" :class="highlightClass(section)" :title="highlightTitle(section)">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></div>
      </section>
    </div>
  </div>
</template>

<script setup>
/**
 * 左栏详情正文面板组件。
 * 在共享设计舞台坐标系下渲染当前实体、关系或演变事件的分节正文，处理关键词与逐字证据高亮、
 * 古籍出处跳转链接、审核色调标记以及滚动偏移同步（面板外框与标题由外层 SVG 负责）。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { highlightSegments } from '../text/highlight.js';
import { linkedEvidenceSegments } from '../utils/source_links.js';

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
  parts: linkedEvidenceSegments(highlightSegments(section.value, section.highlightTerms)),
})));

/**
 * 根据分节审核色调标识返回对应的样式类名。
 * @param {Object} section - 详情分节配置对象
 * @returns {string} 审核色调 CSS 类名，无匹配时返回空字符串
 */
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
const highlightTitle = section => section.highlightTitle || (section.highlightStyle === 'name'
  ? '本实体名称或作为依据的原文句子' : '该片段是当前关系的逐字原文证据');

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
  return true;
}
watch(() => [props.scrollKey, props.scrollOffset], () => scrollTo(props.scrollOffset), { flush: 'post' });
onMounted(() => scrollTo(props.scrollOffset));
defineExpose({ scrollToSection, scrollTo, getScrollOffset: () => viewport.value?.scrollTop ?? 0 });
</script>

<style scoped>
.detail-panel-body {
  position: absolute;
  box-sizing: border-box;
  overflow: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  pointer-events: auto;
  color: #351704;
  scrollbar-width: thin;
  scrollbar-color: #918069 transparent;
  outline: none;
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
.source-citation-link { color: #795325; text-decoration: underline; cursor: pointer; }
.source-citation-link:hover { color: #351704; }
.source-citation-link:focus-visible { outline: 2px solid #795325; outline-offset: 2px; }
</style>
