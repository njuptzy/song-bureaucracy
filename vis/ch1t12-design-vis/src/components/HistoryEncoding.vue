<template>
<svg xmlns="http://www.w3.org/2000/svg" :viewBox="`0 0 ${width} 139.33`" role="img" aria-label="编码信息">
  <g fill="#756156" stroke="#756156" stroke-width=".7" :transform="`translate(${width-75} 4)`">
    <path d="M0 7 12 1V13Z" fill-opacity=".3"/><path d="M24 1 36 7 24 13Z" fill-opacity=".6"/>
    <rect x="43" y="0" width="14" height="14" fill-opacity=".3"/><path d="M46 7h8M50 3v8" fill="none"/>
    <rect x="61" y="0" width="14" height="14" fill-opacity=".3"/><path d="M64 7h8" fill="none"/>
  </g>
  <path :d="`M11.27 32.51H0V139.33H${width}V32.51H${titleRight}`" fill="none" stroke="#563905" stroke-width="1"/>
  <text ref="titleNode" x="18.14" y="36.91" font-size="13.55">编码信息</text>
  <g v-for="(item,i) in legendItems" :key="item.name" :transform="`translate(${12+(i%2)*(width-24)/2} ${45+Math.floor(i/2)*20})`">
    <image v-if="item.name!=='quota'" :href="glyphAsset(item.name)" width="18" height="18"/>
    <text v-if="item.letter" x="8.9" y="14.4" text-anchor="middle" fill="#f4eedc" font-size="5">{{item.letter}}</text>
    <g v-if="item.name==='quota'" fill="#563905"><rect x="3" y="6" width="4" height="8"/><rect x="11" y="1" width="4" height="13"/><circle cx="5" cy="15" r="2" fill="#f4eedc" stroke="#563905"/><circle cx="13" cy="15" r="2" fill="#f4eedc" stroke="#563905"/></g>
    <text x="24" y="12.5" font-size="10">{{item.label}}</text>
  </g>
  <line x1="12" :x2="width-12" y1="109" y2="109" stroke="#563905" stroke-width=".49"/>
  <g font-size="8.6">
    <text x="5.58" y="120.07">数据来源:</text>
    <text x="48.74" y="120.64">《宋代官制辞典》</text>
    <text x="119.6" y="120.64">《宋史》</text>
    <text x="5.58" y="132.87">作者信息：</text>
  </g>
  <g font-size="7">
    <text x="51.21" y="132.49">北京大学历史系</text>
    <text x="105.71" y="132.49">北京大学可视化与可视分析实验室</text>
  </g>
</svg>
</template>
<script setup>
import {ref,onMounted,onBeforeUnmount} from 'vue';
const titleNode=ref(null),titleRight=ref(90);
let disposed=false;
function fitTitleGap(){
 if(disposed || !titleNode.value)return;
 const box=titleNode.value.getBBox();
 titleRight.value=Math.max(77.24,box.x+box.width+8);
}
onMounted(()=>{fitTitleGap();document.fonts?.ready.then(fitTitleGap);document.fonts?.addEventListener('loadingdone',fitTitleGap);});
onBeforeUnmount(()=>{disposed=true;document.fonts?.removeEventListener('loadingdone',fitTitleGap);});
defineProps({width:{type:Number,default:218.49}});
const legendItems=[{name:'institution',label:'机构'},{name:'clerk',label:'吏'},{name:'assignment',label:'差遣官',letter:'差'},{name:'functional',label:'职事官',letter:'职'},{name:'rank',label:'阶官',letter:'阶'},{name:'quota',label:'员额'}];
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
const glyphAsset=name=>assets[`../assets/latest-timeline/${name}.svg`];
</script>
<style scoped>text{font-family:TimelineFZ,serif;fill:#563905;}text[fill]{fill:#f4eedc;}</style>
