import test from 'node:test';
import assert from 'node:assert/strict';
import {preflight,verifySelected} from '../../scripts/audit_institution_adaptation.mjs';
const fixture=()=>({entities:[1,2,3,4,5].map(id=>({id,title:`机构${id}`,type:'机构'})),timepoints:{1:[{id:11,entity_id:1,time:'宋前期',time_type:'bounded',year_start:960,year_end:960}]},hierarchyEdges:[{id:1,parent:1,child:2},{id:2,parent:2,child:3},{id:3,parent:3,child:4},{id:4,parent:4,child:1},{id:5,parent:5,child:2}].map(e=>({...e,periods:[{start:960,end:1082}]})),staffEdges:[],evolutionEdges:[],collectiveEntityIds:[],collectiveInstanceEdges:[]});
test('完整层级循环安全、宋前期锚点保留、历史多父不判错误',()=>{const r=preflight(fixture());const root=r.institutions.find(x=>x.id===1);assert.equal(root.maxDepth,3);assert.equal(root.dated,1);assert.equal(root.range[0],960);assert.equal(root.evidenceStatus,'not_checked_in_preflight');assert.equal(r.institutions.find(x=>x.id===2).multipleParentsMeaning,'historical_candidates_not_simultaneous');assert.deepEqual(r.diagnostics,[]);});
test('断裂端点和自环明确报告，不冒充缺失引用',()=>{const c=fixture();c.hierarchyEdges.push({id:99,parent:99,child:99,states:[{subject_timepoint_id:999}]});const r=preflight(c);assert.deepEqual(r.diagnostics.map(x=>x.kind),['missing_entity','self_edge','missing_timepoint']);assert.equal(r.institutions.some(x=>'missingCitation' in x),false);});
test('逐机构失败保留，不中断其余检查',()=>{const r=verifySelected({},[1,2],null,(_,id)=>{if(id===1)throw Error('失败');return{id,status:'generated'};});assert.equal(r[0].status,'failed');assert.equal(r[1].status,'generated');});

test('预检与生成使用同一宋代范围，纯宋前机构不冒充接入成功',()=>{
 const core=fixture();core.entities.push({id:9,title:'宋前机构',type:'机构'});
 core.timepoints[9]=[{id:91,entity_id:9,time:'唐',time_type:'pre_song',year_start:700,year_end:700}];
 const r=preflight(core);assert.equal(r.institutions.find(e=>e.id===9).status,'outside_song_scope');
 assert.equal(r.institutions.find(e=>e.id===1).status,'preflight');
});
