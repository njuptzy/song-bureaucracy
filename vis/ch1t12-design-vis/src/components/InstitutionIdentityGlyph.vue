<template><svg class="institution-identity" :viewBox="`${bounds.x-2} ${bounds.y-2} ${bounds.width+4} ${bounds.height+4}`" width="9" height="22" aria-hidden="true"><polygon :points="template.points" fill="none" stroke="currentColor" stroke-width=".8" vector-effect="non-scaling-stroke" /></svg></template>
<script setup>
import {evolutionLaneIdentityTemplate} from '../renderers/evolution_renderer.js';
const template=evolutionLaneIdentityTemplate('机构');
const bounds=template.bounds;
</script>
<style scoped>.institution-identity{flex:none;display:inline-block;color:#563905;vertical-align:middle;}</style>
