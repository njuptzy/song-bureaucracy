<template>
  <div class="evolution-axis-band" :style="{height:`${row.baseline+14}px`,marginBottom:`-${row.baseline+14}px`}" aria-label="固定存续主线">
    <button class="axis-name" :style="{top:`${row.baseline}px`}" @click="$emit('show-row',row)"><InstitutionIdentityGlyph v-if="institution"/><span>{{ row.label }}</span></button>
    <div class="axis-plot">
      <svg :viewBox="`0 0 ${width} ${row.baseline+14}`">
        <line class="row-guide" :x2="width" :y1="row.baseline" :y2="row.baseline" />
        <line v-for="s in row.segments" :key="s.key" class="duration-segment" :class="{selected:s.recordKey===selectedKey || s.endRecordKey===selectedKey}" :x1="x(Math.max(window[0],s.start))" :x2="x(Math.min(window[1],s.end))" :y1="row.baseline" :y2="row.baseline" @click="$emit('select',row.records.find(r=>r.key===s.recordKey))"><title>{{ s.start }}—{{ s.end }}年 · {{ s.basis }}</title></line>
        <circle v-for="m in row.marks.filter(m=>m.calloutX!=null && m.showAnchor)" :key="m.record.key" class="callout-anchor" :cx="m.x" :cy="row.baseline" r="1.5" />
      </svg>
      <template v-for="m in row.marks.filter(m=>m.showAnchor && m.calloutX==null && !m.hideGlyph)" :key="m.record.key">
        <button class="record-mark" :class="{selected:m.record.key===selectedKey}" :style="{left:`${m.x}px`,top:`${row.baseline}px`,zIndex:m.record.key===selectedKey?3:2}" :title="m.label" @click="pickPinned(m,$event)"><TimelineGlyph :name="m.glyphOverride || recordGlyph(m.record)" :size="23.808" /></button>
        <button v-if="m.bandGlyphX!=null" class="record-mark" :class="{selected:m.record.key===selectedKey}" :style="{left:`${m.bandGlyphX}px`,top:`${(m.pinnedLabelY??row.baseline-20)+6}px`}" :title="m.label" @click="$emit('select',m.record)"><TimelineGlyph :name="recordGlyph(m.record)" :size="16" /></button>
        <button v-if="m.bandLabel && !m.hideLabel" class="record-mark" :class="{selected:m.record.key===selectedKey}" :style="{left:`${m.rowGlyphX ?? m.labelX-22}px`,top:`${m.labelY+6}px`}" :title="m.label" @click="$emit('select',m.record)"><TimelineGlyph :name="recordGlyph(m.record)" :size="16" /></button>
        <button v-if="m.bandLabel && !m.hideLabel" class="record-label event-label" :class="{selected:m.record.key===selectedKey, inherited:!!m.record.inheritedFrom}" :style="{left:`${m.labelX}px`,top:`${m.labelY}px`,width:`${m.width}px`}" @click="$emit('select',m.record)">{{ m.label }}</button>
        <button v-if="m.pinnedEnd && !m.hideLabel" class="record-label event-label" :class="{selected:m.record.key===selectedKey, inherited:!!m.record.inheritedFrom}" :style="{left:`${m.pinnedLabelX ?? m.labelX}px`,top:`${m.pinnedLabelY ?? row.baseline+2}px`,width:`${m.width}px`}" @click="$emit('select',m.record)">{{ m.label }}</button>
      </template>
      <button v-for="e in row.endpoints" :key="e.key" class="record-mark" :class="{selected:e.recordKey===selectedKey}" :style="{left:`${x(e.end)}px`,top:`${row.baseline}px`}" @click="$emit('select',row.records.find(r=>r.key===e.recordKey))"><TimelineGlyph :name="e.glyph" :size="23.808" /></button>
    </div>
  </div>
</template>
<script setup>
import TimelineGlyph from './TimelineGlyph.vue';
import InstitutionIdentityGlyph from './InstitutionIdentityGlyph.vue';
import {recordGlyph} from '../utils/coarse_timeline.js';
import {pickPinnedMark} from '../utils/timeline_annotations.js';
const props=defineProps({institution:Boolean,row:Object,width:Number,window:Array,x:Function,selectedKey:String});
const emit=defineEmits(['select','show-row']);
/**
 * 两个状态图标在年份上挨得太近时，点击区域会互相盖住。同一个位置反复点击时
 * 在这一组重叠记录之间轮流选中，并让被选中的那个显示在最上层，保证每个都点得到。
 */
function pickPinned(mark,event){
  const el=event?.currentTarget;
  let plotX=mark.x;
  if(el?.getBoundingClientRect){
    const rect=el.getBoundingClientRect();
    const scale=rect.width/(el.offsetWidth||rect.width||1);
    const localX=(event.clientX-rect.left)/(scale||1);
    plotX=mark.x+(localX-(el.offsetWidth||rect.width)/2);
  }
  emit('select',pickPinnedMark(props.row?.marks||[],mark.record.key,plotX)||mark.record);
}
</script>

<style scoped>
.axis-name{display:flex;align-items:center;justify-content:center;gap:5px;}
</style>
