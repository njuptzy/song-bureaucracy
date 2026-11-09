<template>
  <template v-for="(part, index) in parts" :key="index"><button v-if="openSourceReference && part.reference" type="button" class="source-citation-link" :class="{ highlighted: part.highlighted }" :aria-label="`查看${part.reference.label}古籍原文`" @click.stop="openSourceReference({ ...part.reference, text: text || fallback, trigger: $event.currentTarget })">{{ part.text }}</button><mark v-else-if="part.highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template>
</template>
<script setup>
import { computed, inject } from "vue";
import { evidenceLineSegments } from "../utils/evidence_highlight.js";

import { linkedEvidenceSegments } from '../utils/source_links';
const openSourceReference = inject('open-source-reference', null);

/** 把引文（以及核验得到的片段）在词条原文里高亮出来；没有原文时显示 fallback 文案。 */
const props = defineProps({
  text: { type: String, default: "" },
  terms: { type: Array, default: () => [] },
  fallback: { type: String, default: "" },
});
const parts = computed(() => linkedEvidenceSegments(evidenceLineSegments(props.text || props.fallback || "", props.terms)));
</script>

<style scoped>
.source-citation-link { display: inline; margin: 0; padding: 0; border: 0; background: transparent; color: #795325; font: inherit; line-height: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.source-citation-link.highlighted { background: #d9d7a9; }
.source-citation-link:hover { color: #351704; }
.source-citation-link:focus-visible { outline: 2px solid #795325; outline-offset: 2px; }

mark {
  background: #d9d7a9;
  color: inherit;
}
</style>
