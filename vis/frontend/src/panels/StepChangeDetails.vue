<template>
    <aside v-if="open && lines.length"
      class="step-change-details" :aria-label="t('vue.stepChangeDetails.allChangesInThisStep')" @keydown.esc="emit('close')">
      <header><strong>{{ t('vue.stepChangeDetails.allChanges', { value1: prefix ? ` · ${prefix}` : "" }) }}</strong><button type="button" @click="emit('close')">{{ t('vue.hierarchyRelationEditor.collapse') }}</button></header>
      <p>{{ t('vue.stepChangeDetails.theGraphShowsNodesInTheCurrentCategory') }}</p>
      <ul><li v-for="(line, index) in lines" :key="index">{{ line }}</li></ul>
    </aside>
</template>
<script setup>
import { t } from '../text/dict.js';
/**
 * 单步完整变化明细抽屉面板组件。
 * 在时间步进或截面比较时展开展示当前步的全部机构与编制变化条目（含跨类别与已撤编制变化），支持按键或按钮收起。
 */
defineProps({ open: Boolean, lines: { type: Array, default: () => [] }, prefix: { type: String, default: '' } });
const emit = defineEmits(['close']);
</script>
<style scoped>
.step-change-details {
  position: absolute;
  z-index: 12;
  inset-block-start: 14%;
  inset-inline-end: 2%;
  width: min(30rem, 88%);
  max-height: 65%;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px;
  box-sizing: border-box;
  border: 1px solid #8c6d3f;
  background: #fbf8f1;
  color: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif;
  font-size: 16px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.step-change-details header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.step-change-details button { font: inherit; color: inherit; background: transparent; border: 1px solid currentColor; cursor: pointer; padding: 4px 12px; }
.step-change-details button:focus-visible { outline: 2px solid #a23a26; outline-offset: 3px; }
.step-change-details ul { padding-inline-start: 24px; }
.step-change-details li + li { margin-block-start: 8px; }
</style>
