import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare,filterRecords,inScope,countScopes,exportMarkdown} from './model.mjs';

const records=prepare([
  {id:'T1',kind:'event',title:'三司',description:'三司仍总三部',eventType:'staffing_change',entityType:'机构',status:'change',label:'编制变化',rawTime:'太平兴国八年',timeKind:'exact',year:983},
  {id:'T2',kind:'event',title:'三司使',description:'复置三司使',eventType:'record',entityType:'官职',status:'unclassified',changeHint:true,label:'一般记载',rawTime:'淳化四年',timeKind:'exact',year:993},
  {id:'R1',kind:'relation',title:'三司 → 三司使',description:'编制关系',eventType:'observed',relationType:'编制隶属',entityType:'机构与官职',status:'relation',label:'编制隶属',rawTime:'宋初 → 未知',timeKind:'uncertain',year:null},
  {id:'T3',kind:'event',title:'其他',description:'范围记载',eventType:'record',entityType:'机构',status:'unclassified',label:'一般记载',rawTime:'熙宁间',timeKind:'range',year:1068,endYear:1077},
]);
const base={query:'',entity:'all',status:'all',eventType:'all'};
test('only changes appear even for stale all-record filters; candidates require explicit opt-in',()=>{
  assert.deepEqual(filterRecords(records,base).map(r=>r.id),['T1']);
  assert.deepEqual(filterRecords(records,{...base,query:'三司 仍总'}).map(r=>r.id),['T1']);
  assert.deepEqual(filterRecords(records,{...base,entity:'官职'}),[]);
  assert.deepEqual(filterRecords(records,{...base,status:'with-hints'}).map(r=>r.id),['T1','T2']);
  assert.deepEqual(filterRecords(records,{...base,status:'with-hints',entity:'官职'}).map(r=>r.id),['T2']);
  assert.deepEqual(filterRecords(records,{...base,eventType:'编制隶属'}),[]);
  assert.deepEqual(filterRecords(records,{...base,status:'change'}).map(r=>r.id),['T1']);
});
test('explicit relation changes use change type; counts and exports exclude static material',()=>{
  const input=prepare([...records,{...records[2],id:'R2',status:'change',eventType:'affiliation_change',label:'改隶',description:'改隶三司'}]);
  const result=filterRecords(input,{...base,status:'change'});
  assert.deepEqual(result.map(r=>r.id),['T1','R2']);
  assert.deepEqual(filterRecords(input,{...base,eventType:'affiliation_change'}).map(r=>r.id),['R2']);
  assert.equal(countScopes(result).get('all'),2);
  const md=exportMarkdown(result,{generatedAt:'test',sourceDatabase:'test'});
  assert.ok(md.includes('R2'));assert.ok(!md.includes('R1'));assert.ok(!md.includes('T2'));assert.ok(!md.includes('T3'));
  assert.deepEqual(filterRecords(prepare([{...records[0],eventType:'unknown'}]),base),[]);
});
test('ranges and uncertain relations never masquerade as annual occurrences',()=>{
  assert.deepEqual(inScope(records,'983').map(r=>r.id),['T1']);
  assert.equal(inScope(records,'1068').length,0);
  assert.deepEqual(inScope(records,'uncertain').map(r=>r.id),['R1']);
  const counts=countScopes(records);
  assert.equal(counts.get('all'),4);assert.equal(counts.get('range'),1);assert.equal(counts.get('983'),1);
  assert.equal(inScope([{timeKind:'outside',year:220,endYear:222}], '220').length,0);
});
test('text export covers all selected records and preserves original dates and uncertainty',()=>{
  const md=exportMarkdown(records,{generatedAt:'2026-10-20',sourceDatabase:'test.db'});
  for(const row of records){assert.ok(md.includes(row.id));assert.ok(md.includes(row.description));assert.ok(md.includes(row.rawTime));}
  assert.ok(md.includes('## 时间范围'));assert.ok(md.includes('## 纪年待核'));
});
