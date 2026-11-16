import { shallowReactive, toRef, toRaw } from 'vue';
import { createFocusChangesClient } from '../workers/focus_changes_client.js';
import { createNodeChangesClient } from '../workers/node_changes_client.js';

/** Canvas-local analysis state; worker clients own request versions and cancellation. */
export function createCanvasChangeAnalysis({ yearMin, yearMax, onFocusReady, onProgress, onReady, onError, onReset = () => {} }) {
  const state=shallowReactive({timeline:null,initialState:null,progress:null,focusStatus:''});
  const focusClient=createFocusChangesClient({yearMin,yearMax,
    onStatus:status=>{state.focusStatus=status;},onResult:onFocusReady});
  const nodeClient=createNodeChangesClient({yearMin,yearMax,
    onReset:()=>{state.timeline=null;state.initialState=null;onReset();},
    onProgress:progress=>{state.progress=progress;onProgress(progress);},
    onReady:timeline=>{state.timeline=timeline;onReady(timeline);},onError});
  return {state,focusClient,nodeClient,
    progress:toRef(state,'progress'),focusStatus:toRef(state,'focusStatus'),
    query:(entityId,moment,data)=>focusClient.query(toRaw(data),entityId,moment),
    start:data=>nodeClient.start(toRaw(data)),
    schedule:data=>nodeClient.schedule(toRaw(data)),
    dispose(){nodeClient.dispose();focusClient.dispose();},
  };
}
