<template>
  <span class="page-buttons"><button v-for="page in pages" :key="page" :title="`查看第${page}页原图`" :aria-label="`查看${entryTitle}第${page}页原图`" @click="open(page)"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="8" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-6 5 8"/></svg><span>原页 {{page}}</span></button></span>
  <Teleport to="body"><dialog ref="dialog" class="scan-dialog" @click="closeOutside" @close="selected=null"><header><span>{{entryTitle}} · 第{{selected}}页</span><button autofocus aria-label="关闭原图" @click="dialog.close()">×</button></header><nav v-if="pages.length>1"><button v-for="page in pages" :key="page" :class="{active:page===selected}" @click="open(page)">第{{page}}页</button></nav><div class="scan-body"><p v-if="loading">正在加载原书页图…</p><p v-if="failed">页图加载失败，请关闭后重试。</p><img v-if="selected" :key="selected" :src="`/api/dictionary-page/${selected}.png`" :alt="`${entryTitle}，辞典第${selected}页`" @load="loading=false" @error="failed=true;loading=false" /></div></dialog></Teleport>
</template>
<script setup>
import {ref} from 'vue';
defineProps({pages:{type:Array,default:()=>[]},entryTitle:String});
const dialog=ref(null),selected=ref(null),loading=ref(false),failed=ref(false);
function open(page){selected.value=page;loading.value=true;failed.value=false;if(!dialog.value.open)dialog.value.showModal();}
function closeOutside(event){if(event.target===dialog.value){const r=dialog.value.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.value.close();}}
</script>
<style scoped>
.page-buttons{display:inline-flex;gap:4px;vertical-align:middle;margin-left:5px}.page-buttons button{display:inline-flex;align-items:center;gap:3px;padding:3px 6px;font-size:12px;line-height:20px;white-space:nowrap}.page-buttons svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.4}button{font:inherit;color:#563905;background:transparent;border:1px solid #918069;cursor:pointer}button:hover,button.active{background:#d9d1bb}button:focus-visible{outline:2px solid #563905;outline-offset:2px}.scan-dialog{box-sizing:border-box;width:min(960px,92vw);height:92vh;padding:12px 16px;background:#f4eedc;color:#563905;border:1.15px solid #563905}.scan-dialog::backdrop{background:#241b1590}.scan-dialog header{display:flex;justify-content:space-between;align-items:center;font-size:18px}.scan-dialog header button{font-size:24px;line-height:1}.scan-dialog nav{display:flex;gap:6px;margin:8px 0}.scan-body{height:calc(100% - 75px);overflow:auto;margin-top:10px}.scan-body img{display:block;width:100%;height:auto}
</style>
