<template>
  <template v-for="(part, index) in parts" :key="index"><mark v-if="part.highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template>
</template>
<script setup>
import { computed } from "vue";
import { evidenceLineSegments } from "../utils/evidence_highlight.js";

/** 把引文（以及核验得到的片段）在词条原文里高亮出来；没有原文时显示 fallback 文案。 */
const props = defineProps({
  text: { type: String, default: "" },
  terms: { type: Array, default: () => [] },
  fallback: { type: String, default: "" },
});
const parts = computed(() => evidenceLineSegments(props.text || props.fallback || "", props.terms));
</script>

<style scoped>
mark {
  background: #d9d7a9;
  color: inherit;
}
</style>
