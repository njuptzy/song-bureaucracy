import { reactive, ref } from 'vue';
import { useEvolutionHost } from "../../src/views/evolution_host/use_evolution_host.js";

/** Deterministic host ports. No iframe, network, model, or database writes. */
export function hostFixture(initial = {}) {
  const messages=[],events=[],details=[],relations=[],models=[];
  const selectedId=ref(60),viewMode=ref('hierarchy'),version=reactive({data:'v1',draft:'',result:null});
  const frameWindow={postMessage:message=>messages.push(message)};
  const listeners=new Map();
  const browser={innerWidth:1200,innerHeight:900,
    location:{origin:'http://localhost:8150',search:'?view=institution-evolution&entity=60',href:'http://localhost:8150/?view=institution-evolution&entity=60'},
    history:{state:null,replaceState(_state,_title,url){browser.location.href=String(url);}},
    addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  let renders=0,warps=0,host;
  host=useEvolutionHost({initialState:initial,yearMin:960,browser,
    versions:{data:()=>version.data,draft:()=>version.draft,modelResult:()=>version.result},
    selection:{selectedId,viewMode,selectLinked:id=>{selectedId.value=id;host.postSelection();}},
    data:{getEntity:id=>Number.isSafeInteger(id)&&id>0?{id,type:'机构',title:`机构${id}`}:null,getSnapshot:()=>({entityIds:new Set([60,68,96])})},
    frame:{getStage:()=>({ready:true,designRectToClient:b=>b,designToClient:p=>p}),getBounds:()=>({x:100,y:100,width:900,height:700})},
    timeline:{yearX:year=>year-960,refreshWarp:()=>warps++},
    details:{onEvent:value=>events.push(value),onExternalRelation:value=>events.push(value),refresh:value=>details.push(value)},
    render:()=>renders++,onModelContext:value=>models.push(value),onRelationIds:value=>relations.push(value),
  });
  host.bindFrame({contentWindow:frameWindow});
  const send=message=>host.receiveEvent({source:frameWindow,origin:browser.location.origin,data:message});
  return {host,selectedId,viewMode,version,messages,events,details,relations,models,browser,listeners,send,
    get renders(){return renders;},get warps(){return warps;}};
}
