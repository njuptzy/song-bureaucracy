<template>
  <section v-if="failure" class="application-error" role="alert">
    <h1>{{ t('vue.applicationBoundary.viewTemporarilyUnavailable') }}</h1>
    <p>{{ failure }}</p>
    <button type="button" @click="retry">{{ t('vue.applicationBoundary.reopenView') }}</button>
  </section>
  <slot v-else :key="generation" />
</template>

<script setup>
import { t } from '../text/dict.js';
/**
 * 应用级错误边界组件：捕获子组件渲染或运行期异常并提供一键重载恢复入口。
 */
import { onErrorCaptured, ref } from 'vue';
const failure = ref('');
const generation = ref(0);
onErrorCaptured(error => {
  failure.value = error instanceof Error ? error.message : String(error);
  // Preserve the underlying error in diagnostics; only isolate the failed UI tree.
  console.error('[application-view]', error);
  return false;
});
/**
 * 递增渲染代数并清空错误状态以重新挂载子视图。
 */
function retry() {
  generation.value += 1;
  failure.value = '';
}
</script>

<style scoped>
.application-error { position: absolute; inset: 20% 25% auto; padding: 24px; background: #fbfaf7; color: #563905; border: 1px solid #918069; }
h1 { font-size: 20px; font-weight: 400; }
p { overflow-wrap: anywhere; }
button { font: inherit; color: inherit; background: transparent; border: 1px solid #918069; padding: 6px 14px; cursor: pointer; }
button:hover, button:focus-visible { background: #eee9df; }
</style>
