<template>
  <EntitySearchPanel :bounds="surface.searchBounds" :search="search" :font-family="fontFamily"
    @select="$emit('select', $event)" @open-change="$emit('search-open', $event)" />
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
 * 负责在共享设计舞台（DesignStage）坐标系上统一挂载实体搜索面板、实体时间线 HTML 容器、
 * 详情正文面板、SVG-HTML 锚点同步层以及古籍原文侧边栏插槽，并向画布上层转发交互事件。
 */
import EntitySearchPanel from './EntitySearchPanel.vue';
import DetailPanel from './DetailPanel.vue';
import SvgHtmlAnchors from '../stage/SvgHtmlAnchors.vue';

defineProps({
  surface: { type: Object, required: true },
  search: { type: Function, required: true },
  fontFamily: String,
  bindTimeline: { type: Function, required: true },
  bindDetails: { type: Function, required: true },
});
defineEmits(['select', 'search-open', 'detail-scroll', 'source-reference']);
</script>
<style scoped>
.source-sidebar-viewport { position: absolute; pointer-events: auto; }
.entity-timeline-html { position: absolute; inset: 0; pointer-events: none; }
</style>
