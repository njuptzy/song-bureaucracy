import test from "node:test";
import assert from "node:assert/strict";
import { createNodeChangesClient, createFocusChangesClient, createIdlePrewarmer } from "../../src/workers/worker_clients.js";
import vm from "node:vm";
import { readFileSync } from "node:fs";

// ── clients ──
await (async () => {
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
})();

// ── focus_worker_scheduling ──
await (async () => {
  test('新请求中止旧扫描，已完成结果仅对应最新请求', async () => {
    const messages = [], timers = [], scanned = [];
    let clock = 0;
    const state = vm.createContext({
      self: { postMessage: value => messages.push(value) },
      performance: { now: () => (clock += 9) },
      setTimeout: callback => timers.push(callback),
      focusChangeSteps: function* (_, focusId) {
        for (let i = 0; i < 3; i++) { scanned.push(focusId); yield; }
        return { focusId };
      },
    });
    const source = readFileSync(new URL('../../src/workers/focus_changes.worker.js', import.meta.url), 'utf8')
      .replace(/^import .*;$/m, '');
    vm.runInContext(source, state);
    await state.self.onmessage({ data: { type: 'init', payload: {} } });
    const old = state.self.onmessage({ data: { token: 1, focusId: 10 } });
    const latest = state.self.onmessage({ data: { token: 2, focusId: 20 } });
    while (timers.length) { timers.shift()(); await Promise.resolve(); }
    await Promise.all([old, latest]);
    assert.equal(scanned.filter(id => id === 10).length, 1);
    assert.equal(messages.some(item => item.token === 1 && item.cancelled), true);
    assert.equal(messages.some(item => item.token === 1 && item.summary), false);
    assert.equal(messages.find(item => item.token === 2 && item.summary).summary.focusId, 20);
  });
})();
