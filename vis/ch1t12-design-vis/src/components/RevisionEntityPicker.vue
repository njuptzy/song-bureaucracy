<template><div class="entity-choice"><input :value="query" @input="query=$event.target.value" :placeholder="selected ? `${selected.title} · ${selected.type}` : '搜索实体名称'" :aria-label="`${label}搜索`"/><select :aria-label="label" :value="modelValue" @change="$emit('update:modelValue',Number($event.target.value))"><option :value="null" disabled>选择实体</option><option v-for="entity in options" :key="entity.id" :value="entity.id">{{entity.title}} · {{entity.type}}（{{entity.id}}）</option></select></div></template>
<script setup>
import {computed,ref} from 'vue';
const props=defineProps({entities:Array,modelValue:Number,label:String});defineEmits(['update:modelValue']);const query=ref('');
const selected=computed(()=>props.entities?.find(e=>e.id===props.modelValue));
const options=computed(()=>{const rows=(props.entities||[]).filter(e=>!query.value||e.title.includes(query.value)||String(e.id)===query.value).slice(0,80);return selected.value&&!rows.some(e=>e.id===props.modelValue)?[selected.value,...rows]:rows;});
</script>
<style scoped>.entity-choice{display:grid;gap:3px;min-width:0}input,select{box-sizing:border-box;width:100%;min-width:0;background:transparent;border:1px solid #91806988;color:#351704;padding:5px;font:inherit;border-radius:0}</style>
