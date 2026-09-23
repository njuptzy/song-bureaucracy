<template>
  <svg class="hierarchy-panel-frame" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" fill="none" stroke="#563905" stroke-width="1.15" stroke-linejoin="miter">
    <line x1="0" y1="0" x2="0" y2="100%" />
    <line x1="0" y1="100%" x2="100%" y2="100%" />
    <line x1="100%" y1="100%" x2="100%" y2="0" />
    <line x1="0" y1="0" :x2="notch ? 10.57 : '100%'" y2="0" />
    <line v-if="notch" :x1="notchEnd" y1="0" x2="100%" y2="0" />
  </svg>
</template>
<script setup>
defineProps({notch:{type:Boolean,default:true},notchEnd:{type:Number,default:126}});
</script>
<style scoped>
.hierarchy-panel-frame{position:absolute;width:100%;height:100%;overflow:visible;pointer-events:none;}
</style>
