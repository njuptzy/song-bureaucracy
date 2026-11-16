import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePhaseResponse, applyPhaseResponse, loadPhaseSummary, phaseProgressLabel} from '../../src/institution-evolution/phase_summary_client.js';
const ready = () => ({status:'ready',rootEntityId:1,phases:[{from:960,to:1082,name:'前期设置',summary:'依据记载',evidenceIds:['T1']},{from:1082,to:1120,name:'改制以后',summary:'依据关系',evidenceIds:['R2']}]});
const config = () => ({range:[960,1120],phases:[{from:960,to:1120,name:'甲寺'}],periods:{旧色:{inst:'#563905'}},periodOf:{甲寺:'旧色'}});
test('phase updates retain shared references and existing colors',()=>{
 const c=config(), array=c.phases, mapping=c.periodOf;
 assert.equal(applyPhaseResponse(c,ready(),1),true);
 assert.equal(c.phases,array);assert.equal(c.periodOf,mapping);
 assert.equal(c.periodOf['改制以后'],'旧色');assert.equal(c.phases[0].modelSuggested,true);
});
test('configured phases are never replaced',()=>{
 const c=config();c.hasConfiguredPhases=true;
 assert.equal(applyPhaseResponse(c,ready(),1),false);assert.equal(c.phases[0].name,'甲寺');
});
test('reject empty, wrong root, discontinuity, and mismatched range without mutation',()=>{
 for(const mutate of [r=>r.phases=[],r=>r.rootEntityId=2,r=>r.phases[1].from=1083,r=>r.phases[0].from=961,r=>r.phases[0].evidenceIds=[]]){
  const r=ready();mutate(r);const c=config();assert.throws(()=>applyPhaseResponse(c,r,1));assert.equal(c.phases[0].name,'甲寺');
 }
});
test('cached result avoids POST; explicitly requested missing result generates once',async()=>{
 let calls=[];const fetcher=async(_url,o)=>{calls.push(o.method);return{ok:true,json:async()=>o.method==='GET'?{status:'missing'}:ready()}};
 assert.equal((await loadPhaseSummary(1,{fetcher,allowGeneration:true})).status,'ready');assert.deepEqual(calls,['GET','POST']);
 calls=[];await loadPhaseSummary(1,{fetcher:async(_u,o)=>{calls.push(o.method);return{ok:true,json:async()=>ready()}}});assert.deepEqual(calls,['GET']);
});

test('default load reads cached result or current status without generating or polling',async()=>{
 for(const result of [ready(),{status:'missing'},{status:'pending',progress:{stage:'waiting'}},{status:'error',error:'缺少密钥'}]){
  const calls=[],progress=[];
  const actual=await loadPhaseSummary(1,{pollMs:1,onProgress:p=>progress.push(p),fetcher:async(_u,o)=>{calls.push(o.method);return{ok:true,json:async()=>result}}});
  assert.equal(actual,result);
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(calls,['GET'],`status=${result.status} must remain read-only`);
  assert.deepEqual(progress,[],`status=${result.status} must not start generation progress`);
 }
});
test('service errors remain retryable by caller and do not post after GET error',async()=>{
 const calls=[];await assert.rejects(loadPhaseSummary(1,{fetcher:async(_u,o)=>{calls.push(o.method);return{ok:false,json:async()=>({error:'缺少密钥'})}}}),/缺少密钥/);
 assert.deepEqual(calls,['GET']);
});

test('insufficient evidence preserves fallback without repeated generation',async()=>{
 const c=config(), response={status:'ready',rootEntityId:1,phases:[],limitations:['无法确认分界']};
 assert.equal(applyPhaseResponse(c,response,1),false);assert.equal(c.phases[0].name,'甲寺');
 const calls=[];const actual=await loadPhaseSummary(1,{fetcher:async(_u,o)=>{calls.push(o.method);return{ok:true,json:async()=>response}}});
 assert.equal(actual,response);assert.deepEqual(calls,['GET']);
});
test('pending generation waits via deduplicated POST',async()=>{
 const calls=[];await loadPhaseSummary(1,{allowGeneration:true,fetcher:async(_u,o)=>{calls.push(o.method);return{ok:true,json:async()=>o.method==='GET'?{status:'pending'}:ready()}}});
 assert.deepEqual(calls,['GET','POST']);
});

test('poll reports progress without duplicate POST and stops after completion', async()=>{
 let gets=0,posts=0,resolvePost;const progress=[];
 const response=value=>({ok:true,json:async()=>value});
 const fetcher=async(_u,o)=>{
  if(o.method==='POST'){posts++;return new Promise(resolve=>{resolvePost=()=>resolve(response(ready()))});}
  gets++;return response(gets===1?{status:'missing'}:{status:'pending',progress:{stage:'batch',completed:1,total:3}});
 };
 const task=loadPhaseSummary(1,{allowGeneration:true,fetcher,pollMs:2,timeoutMs:1000,onProgress:p=>progress.push(p)});
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(posts,1);assert.ok(progress.some(p=>p.completed===1));resolvePost();await task;
 const before=gets;await new Promise(resolve=>setTimeout(resolve,12));assert.equal(gets,before);
});

test('total timeout aborts pending fetch and stops polling', async()=>{
 let calls=0,requestSignal;
 const task=loadPhaseSummary(1,{timeoutMs:10,pollMs:2,fetcher:async(_u,o)=>{calls++;requestSignal=o.signal;return new Promise(()=>{})}});
 await assert.rejects(task,/阶段分析超时/);assert.equal(requestSignal.aborted,true);
 await new Promise(resolve=>setTimeout(resolve,8));assert.equal(calls,1);
});

test('late poll response cannot update finished result, external abort cleans up',async()=>{
 let gets=0,finishPost,finishPoll;const updates=[];
 const reply=value=>({ok:true,json:async()=>value});
 const task=loadPhaseSummary(1,{allowGeneration:true,pollMs:2,timeoutMs:1000,onProgress:p=>updates.push(p),fetcher:async(_u,o)=>{
  if(o.method==='POST')return new Promise(resolve=>{finishPost=()=>resolve(reply(ready()))});
  if(++gets===1)return reply({status:'missing'});
  return new Promise(resolve=>{finishPoll=()=>resolve(reply({status:'pending',progress:{stage:'synthesis'}}))});
 }});
 await new Promise(resolve=>setTimeout(resolve,15));finishPost();await task;const n=updates.length;finishPoll();
 await new Promise(resolve=>setTimeout(resolve,8));assert.equal(updates.length,n);assert.equal(gets,2);
 const controller=new AbortController();let internal;
 const aborted=loadPhaseSummary(1,{signal:controller.signal,fetcher:async(_u,o)=>{internal=o.signal;return new Promise(()=>{})}});
 controller.abort();await assert.rejects(aborted,{name:'AbortError'});assert.equal(internal.aborted,true);
});

 test('progress labels follow server stages',()=>{
 assert.equal(phaseProgressLabel({stage:'synthesizing'}),'综合阶段…');
 assert.equal(phaseProgressLabel({stage:'batch',completed:2,total:5}),'核对证据 2/5');
 assert.equal(phaseProgressLabel({stage:'validating'}),'校验阶段…');
 assert.equal(phaseProgressLabel({stage:'analyzing'}),'生成阶段建议…');
 assert.equal(phaseProgressLabel({stage:'preparing'}),'整理事件摘要…');
 });

test('phase titles accept the backend 30-code-point limit without truncation', () => {
 for (const length of [7, 30]) {
  const response = ready(); response.phases[0].name = '制'.repeat(length);
  assert.equal(validatePhaseResponse(response, {entityId:1, range:[960,1120]})[0].name, response.phases[0].name);
 }
 const response = ready(); response.phases[0].name = '制'.repeat(31);
 assert.throws(() => validatePhaseResponse(response, {entityId:1, range:[960,1120]}), /名称/);
});

test('a valid insufficient result removes old model phases and restores the original fallback', () => {
 const c=config(), phases=c.phases, mapping=c.periodOf;
 const fallback=structuredClone({phases:c.phases,periodOf:c.periodOf});
 applyPhaseResponse(c,ready(),1);
 assert.ok(c.phases.every(phase=>phase.modelSuggested));
 const empty={status:'ready',rootEntityId:1,phases:[],limitations:['新核查无法确认阶段边界']};
 assert.equal(applyPhaseResponse(c,empty,1),false);
 assert.equal(c.phases,phases);assert.equal(c.periodOf,mapping);
 assert.deepEqual(c.phases,fallback.phases);assert.deepEqual(c.periodOf,fallback.periodOf);
 // Repeated insufficient results are idempotent, then a later proposal works.
 applyPhaseResponse(c,empty,1);
 const next=ready();next.phases[0].name='重新核对';
 assert.equal(applyPhaseResponse(c,next,1),true);
 assert.equal(c.phases[0].name,'重新核对');
 assert.equal(c.periodOf['前期设置'],undefined);
 assert.equal(c.periodOf['重新核对'],'旧色');
 applyPhaseResponse(c,empty,1);
 assert.deepEqual(c.phases,fallback.phases);assert.deepEqual(c.periodOf,fallback.periodOf);
});

test('invalid empty results do not erase valid phases and configured phases remain protected', () => {
 const c=config();applyPhaseResponse(c,ready(),1);
 const before=structuredClone({phases:c.phases,periodOf:c.periodOf});
 assert.throws(()=>applyPhaseResponse(c,{status:'ready',rootEntityId:1,phases:[]},1));
 assert.deepEqual(c.phases,before.phases);assert.deepEqual(c.periodOf,before.periodOf);
 c.hasConfiguredPhases=true;
 assert.equal(applyPhaseResponse(c,{status:'ready',rootEntityId:1,phases:[],limitations:['不足']},1),false);
 assert.deepEqual(c.phases,before.phases);assert.deepEqual(c.periodOf,before.periodOf);
});
