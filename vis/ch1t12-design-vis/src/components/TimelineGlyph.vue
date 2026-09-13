<template><span class="timeline-glyph" :class="{ person }" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true"><img :src="asset" alt="" /><span v-if="letter" :style="{ fontSize: `${size * .28125}px` }">{{ letter }}</span></span></template>
<script setup>
import { computed } from 'vue';
const props = defineProps({ name: { type: String, default: 'record' }, size: { type: Number, default: 24 } });
const assets = import.meta.glob('../assets/latest-timeline/*.svg', { eager: true, query: '?url', import: 'default' });
const asset = computed(() => assets[`../assets/latest-timeline/${props.name}.svg`] || assets['../assets/latest-timeline/record.svg']);
const person = computed(() => ['assignment','functional','rank','clerk'].includes(props.name));
const letter = computed(() => ({ assignment:'差',functional:'职',rank:'阶' })[props.name]);
</script>
<style scoped>
.timeline-glyph { display:inline-flex;position:relative;flex:none;align-items:center;justify-content:center;vertical-align:middle; }
.timeline-glyph img { width:100%;height:100%;object-fit:contain; }
.timeline-glyph.person img { width:87.5%;height:83.34%; }
.timeline-glyph > span { position:absolute;top:62.5%;left:35.94%;line-height:1.11;color:#f4eedc; }
</style>
