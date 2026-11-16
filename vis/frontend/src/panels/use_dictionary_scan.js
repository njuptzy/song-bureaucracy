import { ref, nextTick } from 'vue';

/** Scan viewer state and viewport placement are independent of the SVG renderer. */
export function useDictionaryScan(getHost) {
  const viewer=ref(null),entry=ref({pages:[],title:''});
  function open(source) {
    const pages=(source?.imagePages||[]).filter(page=>Number.isFinite(Number(page)));
    if(!pages.length)return;
    entry.value={pages,title:source.title||''};
    nextTick(()=>viewer.value?.open(pages[0]));
  }
  function placement() {
    const rect=getHost()?.getBoundingClientRect();
    if(!rect)return null;
    const left=rect.left+rect.width*0.25;
    return {left,right:Math.min(rect.right-16,left+720),top:rect.top+rect.height*0.16,bottom:rect.top+rect.height*0.8};
  }
  return {viewer,entry,open,placement};
}
