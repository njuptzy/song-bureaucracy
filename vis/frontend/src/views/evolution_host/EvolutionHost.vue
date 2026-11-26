<template>
    <iframe v-if="frameCase" :key="frameKey" :ref="bindFrame" class="evolution-frame" :style="frameStyle"
      :src="frameSrc" :title="t('app.evolutionTitle', { title: frameCase.title })" @load="$emit('ready')"></iframe>
    <div v-if="jump" class="evolution-footer-actions" :style="jump.style">
      <button v-if="undated.available && undated.rootId === currentCase.rootId" type="button" class="evolution-footer-button"
        :aria-expanded="undated.shown" @click="$emit('toggle-undated')">{{ t(undated.shown ? 'app.undatedHide' : 'app.undatedShow') }}</button>
      <button type="button" class="evolution-footer-button evolution-hierarchy-jump"
        :title="t('app.jumpHierarchyTip', jump)" @click="$emit('leave')">{{ t('app.jumpHierarchy', jump) }}</button>
    </div>
</template>
<script setup>
/**
 * 机构沿革图（`institution-evolution`）嵌入式 `<iframe>` 宿主组件：承载沿革图子页面并提供返回原视图、无纪年记载抽屉开关与跨机构跳转悬浮控件。
 */
import { t } from '../../text/dict.js';
defineProps({frameCase:Object,frameKey:String,frameSrc:String,frameStyle:Object,jump:Object,undated:Object,currentCase:Object,bindFrame:Function});
defineEmits(['ready','toggle-undated','leave']);
</script>
<style scoped>
.evolution-frame { position: fixed; z-index: 5; border: 0; background: transparent; }
.evolution-footer-actions {
  position: fixed; z-index: 6; display: flex; align-items: center; justify-content: space-between;
  gap: 16px; pointer-events: none;
}
.evolution-footer-button {
  box-sizing: border-box; height: 14px; min-height: 0; padding: 0 8px; border: 1px solid #c4b9a5;
  border-radius: 7px; background: transparent; color: #756156;
  font: 10px/12px "Songti SC", SimSun, serif; cursor: pointer; pointer-events: auto;
}
.evolution-hierarchy-jump { margin-left: auto; }
.evolution-footer-button:hover { background: rgba(145, 128, 105, 0.1); border-color: #918069; color: #563905; }
.evolution-footer-button:focus-visible { outline: 2px solid #918069; outline-offset: 2px; }
</style>
