import test from 'node:test';
import assert from 'node:assert/strict';
import { createHierarchyReparentDrag } from '../../../src/views/hierarchy/reparent_drag.js';
import { createHoverCard } from '../../../src/views/hierarchy/hover_card.js';

function model() {
  const entities=[1,2,3].map(id=>({id,title:`机构${id}`,type:'机构'}));
  const points=entities.map(entity=>({id:entity.id*10,entity_id:entity.id,time_type:'exact',year_start:1000,year_end:1000,lifecycle_effect:'activate'}));
  const hierarchyEdges=[{id:101,parent:1,child:2,states:[{id:101,subject_timepoint_id:10,object_timepoint_id:20}]}];
  return {enabled:true,viewMode:'hierarchy',selectedId:2,
    data:{entities,hierarchyEdges,timepoints:Object.fromEntries(points.map(p=>[p.entity_id,[p]]))},
    snapshot:{year:1000,moment:1000.25,entityIds:new Set([1,2,3]),hierarchyEdges,currentTimepointByEntity:new Map(points.map(p=>[p.entity_id,p]))}};
}
function browser() {
  let timer=0;const jobs=new Map(),listeners=new Map();
  return {innerWidth:500,innerHeight:300,jobs,listeners,
    setTimeout(fn){jobs.set(++timer,fn);return timer;},clearTimeout(id){jobs.delete(id);},
    addEventListener(type,fn){listeners.set(type,fn);},removeEventListener(type){listeners.delete(type);},
    cancelAnimationFrame(){},getComputedStyle(){return {};}};
}
function anchor(rect={left:400,right:450,top:280}) {
  const attrs=new Map();return {attrs,isConnected:true,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k),getBoundingClientRect:()=>rect};
}

test('proposal controller delegates to existing historical validation and never mutates data',()=>{
  const current=model(),events=[];
  const controller=createHierarchyReparentDrag({getModel:()=>current,onProposal:e=>events.push(e)});
  const before=JSON.stringify(current.data);
  assert.equal(controller.propose(3).parentId,3);
  assert.equal(events[0].proposal.objectTimepointId,20);
  assert.equal(JSON.stringify(current.data),before);
  current.snapshot.entityIds.delete(3);
  assert.equal(controller.propose(3),undefined,'drop validation reads the latest snapshot');
  assert.ok(events[1].error);
  controller.dispose();assert.equal(controller.propose(1),undefined);assert.equal(events.length,2);
});

test('pointer lifecycle cancellation removes global listeners and restores source opacity',()=>{
  const current=model(),env=browser(),labels=[];
  const svg={};const node={dataset:{entityId:'2'},ownerSVGElement:svg,parentElement:svg,style:{opacity:'0.8'},classList:{contains:()=>false},getAttribute:()=>null};
  const event={button:0,pointerId:1,clientX:30,clientY:40,preventDefault(){},stopPropagation(){},target:{closest:selector=>selector.startsWith('.dynamic-tree')?node:null}};
  const controller=createHierarchyReparentDrag({getModel:()=>current,getEntity:id=>current.data.entities.find(e=>e.id===id),
    getStage:()=>({clientToDesign:p=>p}),getMount:()=>({contains:()=>true}),browser:env,
    onLabel:text=>labels.push(text)});
  controller.start(event);
  assert.equal(env.listeners.size,5);
  controller.cancel();
  assert.equal(env.listeners.size,0);assert.equal(node.style.opacity,'0.8');assert.equal(labels.at(-1),'');
});

test('tooltip stays within viewport and uses ARIA only while visible',async()=>{
  const env=browser(),a=anchor();let shown;
  const controller=createHoverCard({browser:env,onChange:v=>shown=v,getCardElement:()=>({getBoundingClientRect:()=>({width:120,height:60})})});
  await controller.show(a,{title:'甲'});
  assert.equal(shown.style.left,'268px');assert.equal(shown.style.top,'228px');
  assert.equal(a.attrs.get('aria-describedby'),'hierarchy-change-hover');
  controller.scheduleHide();controller.keep();assert.equal(env.jobs.size,0);
  controller.hide();assert.equal(shown,null);assert.equal(a.attrs.size,0);
});

test('tooltip async layout cannot restore stale content on the same anchor or after disposal',async()=>{
  const env=browser(),a=anchor(),waiters=[];let shown;
  const controller=createHoverCard({browser:env,onChange:v=>shown=v,
    getCardElement:()=>({getBoundingClientRect:()=>({width:120,height:60})}),
    afterRender:()=>new Promise(resolve=>waiters.push(resolve))});
  const first=controller.show(a,{title:'旧'}),second=controller.show(a,{title:'新'});
  waiters[0]();await first;assert.equal(shown.title,'新');assert.equal(shown.style.visibility,'hidden');
  controller.dispose();waiters[1]();await second;assert.equal(shown,null);
});

test('tooltip owns global listener disposal but preserves internal scrolling and non-Escape keys',async()=>{
  const env=browser(),a=anchor();let shown;const inner={};
  const controller=createHoverCard({browser:env,onChange:v=>shown=v,
    getCardElement:()=>({contains:t=>t===inner,getBoundingClientRect:()=>({width:120,height:60})})});
  controller.listen();controller.listen();assert.equal(env.listeners.size,3);
  await controller.show(a,{title:'甲'});
  controller.dismiss({type:'scroll',target:inner});assert.ok(shown);
  controller.dismiss({type:'keydown',key:'a'});assert.ok(shown);
  controller.dismiss({type:'keydown',key:'Escape'});assert.equal(shown,null);
  controller.dispose();assert.equal(env.listeners.size,0);
});
