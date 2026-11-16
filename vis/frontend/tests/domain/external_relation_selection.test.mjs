import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvolutionNavigation } from '../../src/views/evolution/navigation.js';
function harness() {
 const events=[],updates=[];
 const c=({ props:{data:{timelineRelations:[{id:142,relation_type:'前后演变'}]}},
 institutionEvolutionActive:{value:true}, entityMap:new Map([[96,{}],[97,{}]]), hierarchySelectedLink:{value:{old:true}},
 stripSelectedRelation:{value:null}, detailPanelScrollOffset:100, selectedRange:{value:[960,960]},selectedId:{value:60},
 cancelEvolutionSelectionTimer:()=>updates.push('cancel'), emit:(...args)=>events.push(args),
 svgMountRef:{value:{querySelector:()=>({})}}, updateDetails:(_svg,options)=>updates.push(options),
 });
 const navigation=createEvolutionNavigation({
   host:{active:c.institutionEvolutionActive,cancelSelection:c.cancelEvolutionSelectionTimer},
   data:{get:()=>c.props.data,entities:()=>c.entityMap},
   selection:{link:c.hierarchySelectedLink,relation:c.stripSelectedRelation},
   actions:{select:value=>c.emit('selection-change',value),resetScroll:()=>{c.detailPanelScrollOffset=0;},
     svg:()=>({}),updateDetails:c.updateDetails},
 });
 c.run=event=>navigation.onEvolutionExternalRelation(event.data);
 return {c,events,updates};
}
test('external evidence click selects relation without moving year, focus or hierarchy',()=>{
 const {c,events,updates}=harness();c.run({data:{type:'evolution:external-relation',id:142,source:96,target:97}});
 assert.equal(c.stripSelectedRelation.value.id,142);assert.equal(c.stripSelectedRelation.value.source,96);
 assert.equal(c.hierarchySelectedLink.value,null);assert.equal(c.selectedId.value,60);
 assert.deepEqual(c.selectedRange.value,[960,960]);assert.equal(events[0][1].kind,'relation');
 assert.deepEqual([...events[0][1].relatedEntityIds],[97]);assert.equal(updates[0],'cancel');
 assert.equal(updates[1].refreshTimeline,false);
});
test('unknown relation, endpoint or inactive view cannot open unrelated evidence',()=>{
 for(const changes of [{id:999},{target:999}]){
 const {c,events}=harness();c.run({data:{type:'evolution:external-relation',id:142,source:96,target:97,...changes}});
 assert.equal(events.length,0);assert.equal(c.stripSelectedRelation.value,null);
 }
 const {c,events}=harness();c.institutionEvolutionActive.value=false;c.run({data:{type:'evolution:external-relation',id:142,source:96,target:97}});assert.equal(events.length,0);
});
