import { onMounted, onUnmounted, nextTick } from 'vue';

/** Own browser listeners and async mount cancellation; features own their cleanup. */
export function useCanvasLifecycle({ fonts, attached, render, initialize, afterPaint, listeners=[], disposers=[] }) {
  let disposed=false;
  onMounted(async () => {
    initialize();
    for (const [target,event,listener] of listeners) target.addEventListener(event,listener);
    const loading=fonts();
    let mountedWithFallback=false;
    void loading.settled.then(result=>{
      if (!disposed && mountedWithFallback && result.changed && attached()) render();
    });
    const status=await loading.firstPaint;
    if(disposed)return;
    mountedWithFallback=status.timedOut;
    const rendered=await render();
    if(disposed || rendered?.status==='disposed' || !attached())return;
    await nextTick();
    if(!disposed && attached())afterPaint();
  });
  onUnmounted(()=>{
    disposed=true;
    for (const [target,event,listener] of listeners) target.removeEventListener(event,listener);
    for (const dispose of disposers) dispose();
  });
}
