<template>
  <span ref="trigger" class="page-buttons" v-show="!hideTrigger"><button v-for="page in pages" :key="page" :title="t('vue.dictionaryPageButtons.viewScanOfPage', { value1: page })" :aria-label="t('vue.dictionaryPageButtons.viewPage', { value1: entryTitle, value2: page })" @click="open(page)"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="page-shadow" d="M6 3h14v16H6z"/><path class="page-sheet" d="M3.5 5.5h15v15h-15z"/><path d="M6.5 17.5 10 13.5l2.5 2.5 2-3 1 4.5z"/><circle cx="8" cy="10" r="1.25"/></svg></button></span>
  <Teleport to="body">
    <dialog ref="dialog" class="scan-dialog" :aria-label="t('vue.dictionaryPageButtons.dictionaryScans')" :style="placement" @keydown.esc.stop.prevent="close" @close="onClose">
      <div class="scan-frame">
        <header class="scan-toolbar"><span class="scan-source"><b>{{entryTitle}}</b><span class="scan-page">{{ t('vue.dictionaryPageButtons.page', { value1: selected }) }}</span></span>
          <nav v-if="pages.length>1" :aria-label="t('vue.dictionaryPageButtons.switchPagesWithinTheEntry')"><button v-for="page in pages" :key="page" :class="{active:page===selected}" :aria-pressed="page===selected" @click="open(page)">{{ t('vue.dictionaryPageButtons.page2', { value1: page }) }}</button></nav>
          <button class="scan-close" autofocus :aria-label="t('vue.dictionaryPageButtons.closeScan')" @click="close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button>
        </header>
        <div class="scan-body"><p v-if="loading" class="scan-message">{{ t('vue.dictionaryPageButtons.loadingTheScannedPage') }}</p><p v-if="failed" class="scan-message">{{ t('vue.dictionaryPageButtons.thePageCouldNotLoadCloseAndTry') }}</p><img v-if="selected" :key="selected" :src="`/api/dictionary-page/${selected}.png`" :alt="t('vue.dictionaryPageButtons.dictionaryPage', { value1: entryTitle, value2: selected })" @load="loading=false" @error="failed=true;loading=false" /></div>
      </div>
    </dialog>
  </Teleport>
</template>
<script setup>
import { t } from '../text/dict.js';
/**
 * 《中国历代职官辞典》扫描原图页码按钮与浮窗查看器组件：支持多页切换、加载态提示及跟随锚点自适应定位。
 */
import {ref,onBeforeUnmount} from 'vue';
// hideTrigger：由外部（如层级视图 SVG 详情栏）自绘入口，通过 open(页码) 打开原图；
// placementBox：返回 {left, top, right, bottom}（像素）指定原图摆放区域，缺省时按时间轴视图定位。
const props=defineProps({pages:{type:Array,default:()=>[]},entryTitle:String,hideTrigger:Boolean,placementBox:Function});
const dialog=ref(null),trigger=ref(null),selected=ref(null),loading=ref(false),failed=ref(false),placement=ref({});
let frame=0;
/**
 * 根据外部传入的参考锚点矩形计算原图弹窗的最佳停靠位置与宽高。
 */
function position(){
 const box=props.placementBox?.();
 if(box){
  const height=Math.max(0,Math.min(960,box.bottom-box.top));
  const width=Math.min(720,Math.max(120,box.right-box.left),Math.max(280,(height-44)*.683+26));
  placement.value={left:`${Math.max(8,box.left)}px`,top:`${box.top}px`,width:`${width}px`,height:`${Math.min(height,(width-26)/.683+44)}px`};
  if(dialog.value?.open)frame=requestAnimationFrame(position);
  return;
 }
 const canvas=trigger.value?.closest('.coarse-timeline');
 const side=canvas?.querySelector('.evidence-sidebar')?.getBoundingClientRect();
 const lanes=canvas?.querySelector('.lanes')?.getBoundingClientRect();
 const left=Math.max(8,lanes?.left ?? 16),top=Math.max(8,side?.top ?? 60);
 const right=side?.left ?? window.innerWidth*.7;
 // Keep the independent portrait size within the shared content bottom.
 const stage=canvas?.getBoundingClientRect();
 const bottom=Math.min(side?.bottom ?? Infinity,stage?.bottom ?? Infinity,window.innerHeight-24);
 const height=Math.max(0,Math.min(960,bottom-top));
 const width=Math.min(720,Math.max(120,right-left-12),Math.max(280,(height-44)*.683+26));
 const readerLeft=Math.max(left,right-width-12);
 // Match the parent canvas cover scale and origin, rather than stretching a new texture.
 const paperScale=stage?Math.max(stage.width/1920,stage.height/1080):1;
 const paperWidth=1920*paperScale,paperHeight=1080*paperScale;
 placement.value={left:`${readerLeft}px`,top:`${top}px`,width:`${width}px`,height:`${Math.min(height,(width-26)/.683+44)}px`,
  backgroundSize:`${paperWidth}px ${paperHeight}px`,
  backgroundPosition:`${(stage?.left ?? 0)+((stage?.width ?? paperWidth)-paperWidth)/2-readerLeft}px ${(stage?.top ?? 0)+((stage?.height ?? paperHeight)-paperHeight)/2-top}px`};
 if(dialog.value?.open)frame=requestAnimationFrame(position);
}
/**
 * 清理弹窗关闭后的选中页码状态与动画帧。
 */
function onClose(){selected.value=null;cancelAnimationFrame(frame);}
/**
 * 主动关闭辞典扫描页对话框并清理状态。
 */
function close(){dialog.value?.close();onClose();}
/**
 * 关闭页面上其它已打开的扫描图弹窗，并打开指定页码的原图预览。
 * @param {number|string} page 辞典页码
 */
function open(page){
 for(const other of document.querySelectorAll('.scan-dialog[open]'))if(other!==dialog.value)other.close();
 selected.value=page;loading.value=true;failed.value=false;
 if(!dialog.value.open){dialog.value.show();position();}
}
onBeforeUnmount(()=>cancelAnimationFrame(frame));
defineExpose({open,close});
</script>
<style scoped>
.page-buttons{display:inline-flex;gap:3px;vertical-align:middle;margin-left:6px}.page-buttons button{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:28px;height:28px;padding:3px;border:1px solid transparent;border-radius:3px;color:#756044;background:transparent;transition:background .15s,border-color .15s,color .15s}.page-buttons button:hover{color:#563905;background:#91806918;border-color:#91806970}.page-buttons button:active{background:#91806930}.page-buttons svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round}.page-buttons .page-shadow{stroke:#a69880;fill:#9180690d}.page-buttons .page-sheet{fill:#f4eedc}button{font:inherit;color:#563905;background:transparent;border:1px solid #918069;cursor:pointer}button:hover,button.active{background:#d9d1bb}button:focus-visible{outline:2px solid #563905;outline-offset:2px}.scan-dialog{box-sizing:border-box;position:fixed;z-index:100;max-height:none;max-width:none;margin:0;padding:0;border:1px solid #756156;border-radius:0;background:#f5f3ec url('../assets/timeline/paper.png') no-repeat;background-origin:border-box;color:#563905;font-family:'TimelineFZ',serif;box-shadow:none;overflow:hidden}.scan-frame{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-width:0;min-height:0;margin:0;padding:0;border:0}.scan-frame legend{max-width:75%;padding:0 12px;margin-left:8px;font-size:26px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.scan-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;flex:none;padding:3px 10px;border-bottom:1px solid #91806960;margin:0;background:transparent}.scan-source b{font-size:16px;font-weight:400;color:#563905}.scan-source{font-size:15px;color:#756156;display:flex;align-items:center;gap:18px}.scan-page{font-size:14px;color:#563905}.scan-toolbar nav{display:flex;flex-wrap:wrap;gap:5px;margin-left:auto}.scan-toolbar nav button{padding:1px 8px;border-color:#91806970;font-size:12px;line-height:20px}.scan-toolbar nav button.active{background:#91806922;border-color:#756156}.scan-close{display:flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;margin-left:auto;padding:4px;border:1px solid transparent}.scan-toolbar nav+.scan-close{margin-left:0}.scan-close:hover{border-color:#91806980;background:#91806918}.scan-close svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round}.scan-body{position:relative;flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#91806988 transparent;background:transparent;border:0;padding:12px}.scan-body img{display:block;width:100%;height:auto}.scan-message{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;margin:0;background:#f5f3ec;font-size:16px;color:#756156}@media(max-width:600px){.scan-dialog{padding:0}.scan-frame{padding:0}.scan-frame legend{font-size:22px}.scan-source b{font-size:16px;font-weight:400;color:#563905}.scan-source{gap:8px;font-size:13px}.scan-toolbar{gap:6px}.scan-toolbar nav{order:3;flex-basis:100%;margin-left:0}.scan-toolbar nav+.scan-close{margin-left:auto}}
</style>
