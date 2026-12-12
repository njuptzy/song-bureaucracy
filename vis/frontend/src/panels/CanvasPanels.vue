<template>
  <EntitySearchPanel :bounds="surface.searchBounds" :search="search" :font-family="fontFamily"
    :dynamic-query-enabled="Boolean(dynamicQuery?.enabled)"
    :dynamic-query-active="Boolean(dynamicQuery?.active)"
    @select="$emit('select', $event)" @open-change="$emit('search-open', $event)"
    @query-submit="$emit('query-submit', $event)" @preset-select="$emit('preset-select', $event)" />
  <DynamicQueryBar v-if="dynamicQuery"
    :bounds="dynamicQuery.bounds"
    :spec="dynamicQuery.spec"
    :evaluation="dynamicQuery.evaluation"
    :plan-meta="dynamicQuery.planMeta"
    :loading="dynamicQuery.loading"
    :error="dynamicQuery.error"
    :display-mode="dynamicQuery.displayMode"
    :current-year="dynamicQuery.currentYear"
    :queue-index="dynamicQuery.queueIndex"
    :font-family="fontFamily"
    @update:spec="$emit('update-query-spec', $event)"
    @update:display-mode="$emit('update-query-display-mode', $event)"
    @jump-year="$emit('jump-query-year', $event)"
    @clear="$emit('clear-query')"
    @step-queue="$emit('step-queue', $event)"
    @collapse-change="$emit('query-bar-collapse', $event)"
    @height-change="$emit('query-bar-height', $event)" />
  <div :ref="bindTimeline" class="entity-timeline-html"></div>
  <DetailPanel :ref="bindDetails" :bounds="surface.detailBounds" :sections="surface.sections"
    :font-family="fontFamily" :scroll-offset="surface.scrollOffset" :scroll-key="surface.scrollKey"
    @scroll="$emit('detail-scroll', $event)" @source-reference="$emit('source-reference', $event)" />
  <SvgHtmlAnchors :svg-root="surface.svgRoot" />
  <div class="source-sidebar-viewport" :style="surface.sourceStyle"><slot name="source-sidebar" /></div>
</template>
<script setup>
/**
 * 画布浮层面板宿主组件。
 * 负责在共享设计舞台（DesignStage）坐标系上统一挂载实体搜索面板、按需动态查询条、实体时间线 HTML 容器、
 * 详情正文面板、SVG-HTML 锚点同步层以及古籍原文侧边栏插槽，并向画布上层转发交互事件。
 */
import EntitySearchPanel from './EntitySearchPanel.vue';
import DynamicQueryBar from './DynamicQueryBar.vue';
import DetailPanel from './DetailPanel.vue';
import SvgHtmlAnchors from '../stage/SvgHtmlAnchors.vue';

defineProps({
  surface: { type: Object, required: true },
  search: { type: Function, required: true },
  fontFamily: String,
  bindTimeline: { type: Function, required: true },
  bindDetails: { type: Function, required: true },
  dynamicQuery: { type: Object, default: null },
});
defineEmits([
  'select', 'search-open', 'detail-scroll', 'source-reference',
  'query-submit', 'preset-select', 'update-query-spec', 'update-query-display-mode', 'jump-query-year', 'clear-query',
  'step-queue', 'query-bar-collapse', 'query-bar-height',
]);
</script>
<style scoped>
.source-sidebar-viewport { position: absolute; pointer-events: auto; }
.entity-timeline-html { position: absolute; inset: 0; pointer-events: none; }
/* 左栏时间线“变化类型”筛选弹层：沿用年内月份、截面比较弹层（panels/month_compare.css）的纸纹底、细框与方角小格 */
.entity-timeline-html :deep(.timeline-kind-filter-panel) {
  position: absolute; z-index: 3; top: 20px; right: 0; width: 212px; padding: 6px 8px 8px; box-sizing: border-box;
  border: .8px solid #563905; background: #f5f3ec url('../assets/timeline/paper.png') center/cover; color: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; font-size: 11px; font-weight: 400; line-height: 1.5; white-space: normal;
}
.entity-timeline-html :deep(.timeline-kind-filter-panel header) { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.entity-timeline-html :deep(.timeline-kind-filter-panel button) { font: inherit; color: inherit; border: .8px solid #56390573; border-radius: 0; background: transparent; cursor: pointer; }
.entity-timeline-html :deep(.timeline-kind-filter-panel .kind-filter-all) { margin-inline-start: auto; height: 18px; padding: 0 5px; }
.entity-timeline-html :deep(.timeline-kind-filter-panel .kind-filter-close) { border: none; padding: 0 2px; }
.entity-timeline-html :deep(.timeline-kind-filter-panel .kind-filter-all + .kind-filter-close) { margin-inline-start: 0; }
.entity-timeline-html :deep(.timeline-kind-filter-panel .kind-filter-close:first-of-type) { margin-inline-start: auto; }
.entity-timeline-html :deep(.kind-filter-options) { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 6px; }
.entity-timeline-html :deep(.kind-filter-options button) { height: 18px; padding: 0 5px; white-space: nowrap; }
.entity-timeline-html :deep(.kind-filter-options button:hover) { background: #a5a68d33; }
.entity-timeline-html :deep(.kind-filter-options button[aria-pressed="true"]) { background: #563905; color: #f5f3ec; }
.entity-timeline-html :deep(.kind-filter-count) { margin-left: 3px; opacity: .7; }
.entity-timeline-html :deep(.timeline-kind-filter-panel button:focus-visible) { outline: 1px solid #a23a26; outline-offset: 0; }
</style>
