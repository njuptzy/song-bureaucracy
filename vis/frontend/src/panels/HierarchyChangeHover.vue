<template>
    <Teleport to="body">
      <aside v-if="card" :ref="element => emit('element', element)" id="hierarchy-change-hover"
        class="hierarchy-change-hover" role="tooltip" :style="card.style"
        @mouseenter="emit('keep')" @mouseleave="emit('leave')">
        <header :class="{ 'title-only': !card.when && !card.lines.length }"><span v-if="card.when">{{ card.when }}</span><strong>{{ card.title }}</strong></header>
        <ul v-if="card.lines.length"><li v-for="(line, index) in card.lines" :key="index">{{ line }}</li></ul>
      </aside>
    </Teleport>
</template>
<script setup>
/**
 * 层级视图变化悬停提示卡组件。
 * 通过 `Teleport` 挂载至 `body`，以全站统一的纸纹墨线浮卡样式展示节点/连线在当前时间步的变化摘要，
 * 并向宿主同步卡片 DOM 引用与鼠标移入保持、移出关闭信号。
 */
defineProps({ card: { type: Object, default: null } });
const emit = defineEmits(['element', 'keep', 'leave']);
</script>
<style scoped>
.hierarchy-change-hover {
  position: fixed;
  z-index: 90;
  box-sizing: border-box;
  width: max-content;
  min-width: min(190px, calc(100vw - 24px));
  max-width: min(340px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow: auto;
  padding: 12px 15px 13px;
  /* 全站统一悬停卡：纸纹与整页对齐（fixed），细墨线框，无投影 */
  border: 1px solid rgba(145, 128, 105, 0.6);
  background: #f5f3ec url('../assets/latest-timeline/paper.png') center/cover fixed;
  box-shadow: none;
  color: #563905;
  font: 13px/1.7 FZQingKeBenYueSongS, "Songti SC", SimSun, serif;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
}
.hierarchy-change-hover header { display: grid; gap: 3px; padding-bottom: 7px; border-bottom: 1px solid #b8a98c80; }
.hierarchy-change-hover header.title-only { padding-bottom: 0; border-bottom: 0; }
.hierarchy-change-hover header span { color: #918069; font-size: 11px; }
.hierarchy-change-hover header strong { color: #351704; font-size: 15px; font-weight: 400; }
.hierarchy-change-hover ul { list-style: none; margin: 8px 0 0; padding: 0; }
.hierarchy-change-hover li + li { margin-top: 5px; }
</style>
