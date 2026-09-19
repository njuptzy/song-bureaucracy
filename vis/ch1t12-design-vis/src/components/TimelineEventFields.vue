<template>
  <div ref="root" class="timeline-event-fields">
    <label data-field="lane"><span>泳道</span><select v-model="model.lane"><option :value="null">待归类</option><option v-for="lane in CONTRACT_LANES" :key="lane.id" :value="lane.id">{{ lane.title }}</option></select></label>
    <label data-field="event_type"><span>事件类型</span><select v-model="model.event_type"><option v-for="(label,key) in CONTRACT_EVENT_LABELS" :key="key" :value="key">{{ label }}</option></select></label>
    <label data-field="time_type"><span>时间类型</span><select v-model="model.time_type" @change="model.event_time=model.time_type==='unknown'?null:model.event_time"><option value="exact">明确年份</option><option value="range">时间段</option><option value="unknown">未定</option></select></label>
    <label data-field="event_time"><span>事件时间</span><input v-model="model.event_time" :disabled="model.time_type==='unknown'" :placeholder="model.time_type==='range'?'1000—1005':'1003'" /></label>
    <template v-if="advanced && model.lane==='staff'"><label data-field="staff_type"><span>人员类型</span><select v-model="model.staff_type"><option :value="null">不适用</option><option value="unknown">性质未明</option><option value="assignment">差遣官</option><option value="functional">职事官</option><option value="rank">阶官</option><option value="clerk">吏</option></select></label><label data-field="staff_quota"><span>员额</span><input type="number" min="0" step="1" v-model.number="model.staff_quota" placeholder="未载" /></label></template>
    <label v-if="advanced && lifecycle" data-field="lifecycle_effect"><span>机构状态</span><select v-model="model.lifecycle_effect" :disabled="!lifecycle.supported"><option value="activate">activate（存续开始）</option><option value="preserve">preserve（延续，不产生起止）</option><option value="deactivate">deactivate（存续结束）</option><option value="ignore">ignore（拟议未行，不计入）</option></select><select v-if="(lifecycle.points || []).length > 1" class="lifecycle-target" :value="lifecycleTarget ?? ''" @change="$emit('update:lifecycleTarget',Number($event.target.value))"><option v-for="point in lifecycle.points" :key="point.id" :value="point.id">写入 {{ point.label }}</option></select><small v-if="lifecycle.note" class="lifecycle-note">{{ lifecycle.note }}<button v-for="point in lifecycle.points || []" :key="point.id" type="button" class="locate-timepoint" @click="$emit('locate',point.id)">前往 {{ point.label }}</button></small></label>
    <label v-if="advanced" data-field="review_status"><span>核验状态</span><select v-model="model.review_status"><option value="pending">待核</option><option value="confirmed">已核</option></select></label>
    <template v-if="advanced"><label data-field="entity_id"><span>主体实体</span><RevisionEntityPicker :entities="entities" v-model="model.entity_id" label="主体实体" /></label><label data-field="relation_type"><span>关系类型</span><select v-model="model.relation_type" @change="!model.relation_type && (model.source_entity_id=null,model.target_entity_id=null)"><option :value="null">非关系事件</option><option>上下级机构</option><option>编制隶属</option><option>前后演变</option><option>统称与实例</option></select></label><template v-if="model.relation_type"><label data-field="source_entity_id"><span>来源实体</span><RevisionEntityPicker :entities="entities" v-model="model.source_entity_id" label="来源实体" /></label><label data-field="target_entity_id"><span>目标实体</span><RevisionEntityPicker :entities="entities" v-model="model.target_entity_id" label="目标实体" /></label></template></template>
  </div>
</template>
<script setup>
import {ref,nextTick} from 'vue';
import RevisionEntityPicker from "./RevisionEntityPicker.vue";
import { CONTRACT_LANES, CONTRACT_EVENT_LABELS } from '../utils/event_timeline.js';
defineProps({model:{type:Object,required:true},advanced:Boolean,entities:{type:Array,default:()=>[]},lifecycle:{type:Object,default:null},lifecycleTarget:{type:Number,default:null}});
defineEmits(['locate','update:lifecycleTarget']);
const root=ref(null);
async function focusField(field){await nextTick();const label=root.value?.querySelector(`[data-field="${field}"]`);label?.scrollIntoView({block:'nearest'});label?.querySelector('select,input')?.focus({preventScroll:true});}
defineExpose({focusField});
</script>
<style scoped>
.timeline-event-fields{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;height:auto;min-height:72px;max-height:none;overflow:visible;flex:none;}
.timeline-event-fields label{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;}
.lifecycle-note{font-size:10px;line-height:1.4;color:#756156;}
.timeline-event-fields input,.timeline-event-fields select{width:100%;min-width:0;box-sizing:border-box;background:transparent;border:1px solid #94816c;color:#493b2e;border-radius:0;padding:5px;font:inherit;}
</style>
