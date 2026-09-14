<template>
  <div class="evolution-axis-band" :style="{height:`${row.baseline+14}px`,marginBottom:`-${row.baseline+14}px`}" aria-label="固定存续主线">
    <button class="axis-name" :style="{top:`${row.baseline}px`}" @click="$emit('show-row',row)"><InstitutionIdentityGlyph v-if="institution"/><span>{{ row.label }}</span></button>
    <div class="axis-plot">
      <svg :viewBox="`0 0 ${width} ${row.baseline+14}`">
        <line class="row-guide" :x2="width" :y1="row.baseline" :y2="row.baseline" />
        <line v-for="s in row.segments" :key="s.key" class="duration-segment" :x1="x(Math.max(window[0],s.start))" :x2="x(Math.min(window[1],s.end))" :y1="row.baseline" :y2="row.baseline" @click="$emit('select',row.records.find(r=>r.key===s.recordKey))"><title>{{ s.start }}—{{ s.end }}年 · {{ s.basis }}</title></line>
        <circle v-for="m in row.marks.filter(m=>m.calloutX!=null && m.showAnchor)" :key="m.record.key" class="callout-anchor" :cx="m.x" :cy="row.baseline" r="1.5" />
      </svg>
      <template v-for="m in row.marks.filter(m=>m.showAnchor && m.calloutX==null)" :key="m.record.key">
        <span v-if="m.record.key===selectedKey" class="axis-selection" :style="{left:`${Math.min(m.x-12,m.pinnedEnd&&!m.hideLabel?m.labelX:m.x-12)-3}px`,top:`${row.baseline-15}px`,width:`${Math.max(m.x+12,m.pinnedEnd&&!m.hideLabel?m.labelX+m.width:m.x+12)-Math.min(m.x-12,m.pinnedEnd&&!m.hideLabel?m.labelX:m.x-12)+6}px`}" aria-hidden="true"></span>
        <button class="record-mark" :class="{selected:m.record.key===selectedKey}" :style="{left:`${m.x}px`,top:`${row.baseline}px`}" :title="m.label" @click="$emit('select',m.record)"><TimelineGlyph :name="recordGlyph(m.record)" :size="23.808" /></button>
        <button v-if="m.pinnedEnd && !m.hideLabel" class="record-label event-label" :class="{selected:m.record.key===selectedKey}" :style="{left:`${m.labelX}px`,top:`${row.baseline-6}px`,width:`${m.width}px`}" @click="$emit('select',m.record)">{{ m.label }}</button>
      </template>
      <button v-for="e in row.endpoints" :key="e.key" class="record-mark" :style="{left:`${x(e.end)}px`,top:`${row.baseline}px`}" @click="$emit('select',row.records.find(r=>r.key===e.recordKey))"><TimelineGlyph :name="e.glyph" :size="23.808" /></button>
    </div>
  </div>
</template>
<script setup>
import TimelineGlyph from './TimelineGlyph.vue';
import InstitutionIdentityGlyph from './InstitutionIdentityGlyph.vue';
import {recordGlyph} from '../utils/coarse_timeline.js';
defineProps({institution:Boolean,row:Object,width:Number,window:Array,x:Function,selectedKey:String});
defineEmits(['select','show-row']);
</script>

<style scoped>
.axis-name{display:flex;align-items:center;justify-content:center;gap:5px;}
</style>
