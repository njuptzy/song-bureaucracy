import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeChangesClient } from '../../src/workers/node_changes_client.js';
import { createFocusChangesClient } from '../../src/workers/focus_changes_client.js';
import { createIdlePrewarmer } from '../../src/workers/idle_prewarm.js';

class WorkerDouble {
  messages=[];
  postMessage(message){this.messages.push(message);}
  terminate(){this.terminated=true;}
  reply(value){this.onmessage({data:{token:this.messages.at(-1).token,...value}});}
}
function nodeFixture(options={}) {
  const workers=[],ready=[],progress=[],writes=[];
  const client=createNodeChangesClient({yearMin:960,yearMax:1279,readCache:()=>null,
    writeCache:(...args)=>writes.push(args),onReady:value=>ready.push(value),onProgress:value=>progress.push(value),
    createWorker:()=>{const worker=new WorkerDouble();workers.push(worker);return worker;},...options});
  return {client,workers,ready,progress,writes};
}

test('annual worker replacement rejects queued results from the terminated worker',()=>{
  const fixture=nodeFixture(); const {client,workers,ready,writes}=fixture;
  client.start({entities:[]}); client.start({entities:[{id:1}]});
  workers[0].reply({done:true,changes:[[1,[{year:1000}]]]});
  assert.equal(ready.length,0);assert.equal(writes.length,0);
  workers[1].reply({done:true,changes:[[1,[{year:1001}]]]});
  assert.equal(ready[0].get(1)[0].year,1001);
  assert.equal(workers[0].terminated,true);assert.equal(workers[1].terminated,true);
});

test('annual cache signature includes algorithm, year domain and content; hit skips worker',()=>{
  const signatures=[];const fixture=nodeFixture({readCache:key=>{signatures.push(key);return [[1,[]]];}});
  fixture.client.start({entities:[]});fixture.client.start({entities:[{id:1}]});
  assert.equal(fixture.workers.length,0);
  assert.equal(fixture.ready.length,2);
  assert.match(signatures[0],/^v[^:]+:960-1279:/);
  assert.notEqual(signatures[0],signatures[1]);
  assert.deepEqual(fixture.progress,[null,null]);
});

test('debounced annual restart and disposal cancel stale timers and late replies',()=>{
  const jobs=new Map();let id=0;
  const fixture=nodeFixture({setTimer:fn=>{jobs.set(++id,fn);return id;},clearTimer:id=>jobs.delete(id)});
  fixture.client.schedule({entities:[]});fixture.client.schedule({entities:[{id:1}]});
  assert.equal(jobs.size,1);[...jobs.values()][0]();
  fixture.client.dispose();fixture.workers[0].reply({done:true,changes:[]});
  assert.equal(fixture.ready.length,0);assert.equal(fixture.writes.length,0);
  fixture.client.start({entities:[]});assert.equal(fixture.workers.length,1);
});

test('worker errors terminate the active annual job and clear progress',()=>{
  const errors=[];const fixture=nodeFixture({onError:e=>errors.push(e)});
  fixture.client.start({entities:[]});fixture.workers[0].onerror({message:'broken'});
  assert.equal(fixture.workers[0].terminated,true);
  assert.equal(fixture.progress.at(-1),null);assert.deepEqual(errors,['broken']);
});

test('disposed focus clients ignore queued replies and do not recreate workers',()=>{
  const worker=new WorkerDouble();let completed=0;
  const client=createFocusChangesClient({yearMin:960,yearMax:1279,createWorker:()=>worker,onResult:()=>completed++});
  client.query({entities:[]},1,1000);client.dispose();worker.reply({summary:{total:1}});
  assert.equal(completed,0);assert.equal(client.query({entities:[]},1,1000),null);
  assert.equal(worker.terminated,true);
});

test('idle prewarm yields between tasks, and navigation/data replacement/disposal invalidate work',()=>{
  const jobs=new Map(),ran=[];let counter=0,identity={};
  const prewarm=createIdlePrewarmer({getIdentity:()=>identity,
    scheduleIdle:fn=>{jobs.set(++counter,fn);return counter;},cancelIdle:id=>jobs.delete(id)});
  const run=()=>{const [id,fn]=jobs.entries().next().value;jobs.delete(id);fn();};
  prewarm.schedule([()=>ran.push('a'),()=>ran.push('b')]);run();
  assert.deepEqual(ran,['a']);assert.equal(jobs.size,1);
  identity={};run();assert.deepEqual(ran,['a']);
  prewarm.schedule([()=>ran.push('old')]);prewarm.schedule([()=>ran.push('new')]);run();
  assert.deepEqual(ran,['a','new']);
  prewarm.schedule([()=>ran.push('disposed')]);prewarm.dispose();assert.equal(jobs.size,0);
});
