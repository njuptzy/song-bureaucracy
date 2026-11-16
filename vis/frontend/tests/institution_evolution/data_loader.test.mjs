import test from "node:test";
import assert from "node:assert/strict";
import { loadInstitutionEvolution, validatePhaseResponse, applyPhaseResponse, loadPhaseSummary, phaseProgressLabel, loadTimelineBootstrap } from "../../src/institution_evolution/data_loader.js";

// ── evolution_data_client ──
await (async () => {
  const response = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });

  const changed = () => response(409, { code: 'source_changed', retryable: true, error: '生成期间数据已更新' });

  test('读取成功只调用 GET，返回原始数据，并清理请求信号', async () => {
    const payload = { data: { orgs: [] }, entries: {} };
    let call;
    assert.equal(await loadInstitutionEvolution(42, { fetcher: async (...args) => {
      call = args; return response(200, payload);
    } }), payload);
    assert.equal(call[0], '/api/institution-evolution/42');
    assert.equal(call[1].method, 'GET');
    assert.equal(call[1].cache, 'no-store');
    assert.equal(call[1].signal.aborted, true);
  });

  test('source_changed 409 只重试一次，所有尝试共享同一取消信号', async () => {
    const calls = [];
    const payload = { data: { updated: true } };
    const result = await loadInstitutionEvolution(42, { fetcher: async (_, options) => {
      calls.push(options); return calls.length === 1 ? changed() : response(200, payload);
    } });
    assert.equal(result, payload);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal, calls[1].signal);
    assert.ok(calls.every(call => call.method === 'GET'));
    let count = 0;
    await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { count += 1; return changed(); } }), /数据已更新/);
    assert.equal(count, 2);
  });

  test('普通失败和不可重试冲突不重新请求', async () => {
    for (const [status, payload] of [
      [400, { error: '不是机构' }], [404, { error: '机构不存在' }],
      [500, { error: '生成失败', retryable: true }],
      [409, { error: '冲突', code: 'other_conflict', retryable: true }],
      [409, { error: '冲突', code: 'source_changed', retryable: false }],
    ]) {
      let count = 0;
      await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { count += 1; return response(status, payload); } }), { message: payload.error });
      assert.equal(count, 1);
    }
  });

  test('连接永不返回也会超时，不要求 fetch 实现响应 abort', async () => {
    let requestSignal;
    await assert.rejects(loadInstitutionEvolution(42, { timeoutMs: 10, fetcher: (_, options) => {
      requestSignal = options.signal; return new Promise(() => {});
    } }), /读取机构沿革超时/);
    assert.equal(requestSignal.aborted, true);
  });

  test('响应体读取与 source_changed 重试也受同一个总截止约束', async () => {
    let count = 0;
    await assert.rejects(loadInstitutionEvolution(42, { timeoutMs: 10, fetcher: async () => {
      count += 1;
      return count === 1 ? changed() : { ok: true, status: 200, json: () => new Promise(() => {}) };
    } }), /读取机构沿革超时/);
    assert.equal(count, 2);
  });

  test('切换页面取消进行中的请求，取消后迟到响应不能启动重试', async () => {
    const controller = new AbortController();
    let finish, count = 0;
    const pending = loadInstitutionEvolution(42, { signal: controller.signal, fetcher: () => {
      count += 1; return new Promise(resolve => { finish = resolve; });
    } });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    finish(changed());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, 1);
  });

  test('已取消的入口不会发出请求', async () => {
    const controller = new AbortController(); controller.abort();
    let count = 0;
    await assert.rejects(loadInstitutionEvolution(42, { signal: controller.signal, fetcher: () => { count += 1; } }), { name: 'AbortError' });
    assert.equal(count, 0);
  });

  test('网络失败和损坏响应提供可读错误，不无限重试', async () => {
    await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { throw new TypeError('Failed to fetch'); } }), /连接失败/);
    await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad JSON'); } }) }), /返回格式无效/);
  });

  test('config 入口在 pagehide 中止加载并移除监听', async () => {
    const old = { fetch: globalThis.fetch, location: globalThis.location,
      addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener };
    let pagehide, removed = false;
    let started;
    const start = new Promise(resolve => { started = resolve; });
    globalThis.location = { search: '?entity=42' };
    globalThis.addEventListener = (type, listener) => { if (type === 'pagehide') pagehide = listener; };
    globalThis.removeEventListener = (type, listener) => { if (type === 'pagehide' && pagehide === listener) removed = true; };
    globalThis.fetch = () => { started(); return new Promise(() => {}); };
    try {
      const pending = import('../../src/institution_evolution/config.js?cancel-institution-entry');
      await start;
      pagehide();
      await assert.rejects(pending, { name: 'AbortError' });
      assert.equal(removed, true);
    } finally {
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
      }
    }
  });
})();

// ── phase_summary_client ──
await (async () => {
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
})();

// ── timeline_bootstrap ──
await (async () => {
  const config = { data: { orgs: '/orgs.json', entries: '/entries.json' } };

  const response = payload => ({ ok: true, status: 200, json: async () => payload, text: async () => payload });

  function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }

  test('standalone data, original entries and both axis resources start concurrently', async () => {
    const pending = new Map();
    const result = loadTimelineBootstrap({ config, fetcher: (url, options) => {
      const request = deferred(); pending.set(url, { ...request, options }); return request.promise;
    } });
    assert.equal(pending.size, 4, 'all reads start before any response resolves');
    assert.equal(pending.get('/orgs.json').options.cache, 'no-store');
    assert.equal(pending.get('/entries.json').options.cache, 'no-store');
    const orgs = [{ id: 1 }], entries = { institution: [{ text: 'original' }] }, meta = { reigns: [] };
    pending.get('/entries.json').resolve(response(entries));
    pending.get('./shared-timeline/timeline-meta.json').resolve(response(meta));
    pending.get('./shared-timeline/hierarchy-history.svg').resolve(response('<svg/>'));
    pending.get('/orgs.json').resolve(response({ orgs }));
    assert.deepEqual(await result, { data: { orgs, entries }, history: { svg: '<svg/>', meta } });
  });

  test('embedded inline institution bundle needs no extra fetches and is not mutated', async () => {
    const inlineData = { orgs: [{ id: 1 }], entries: { old: [] } }, inlineEntries = {};
    let calls = 0;
    const result = await loadTimelineBootstrap({ config: { ...config, inlineData, inlineEntries }, embedded: true,
      fetcher: () => { calls++; throw new Error('unexpected request'); } });
    assert.equal(calls, 0);
    assert.deepEqual(result.history, { svg: null, meta: null });
    assert.equal(result.data.orgs, inlineData.orgs);
    assert.equal(result.data.entries, inlineEntries);
    assert.deepEqual(inlineData.entries, { old: [] });
  });

  test('embedded static cases still load both data files but skip both axis files', async () => {
    const calls = [];
    await loadTimelineBootstrap({ config, embedded: true, fetcher: async url => {
      calls.push(url); return response(url === '/orgs.json' ? { orgs: [] } : {});
    } });
    assert.deepEqual(calls, ['/orgs.json', '/entries.json']);
  });

  test('optional entries and history failures degrade independently', async () => {
    const result = await loadTimelineBootstrap({ config, fetcher: async url => {
      if (url === '/orgs.json') return response({ orgs: [{ id: 1 }] });
      if (url.endsWith('.svg')) return { ok: false, status: 404 };
      if (url.endsWith('timeline-meta.json')) return response({ reigns: [1] });
      throw new Error('entries unavailable');
    } });
    assert.deepEqual(result, { data: { orgs: [{ id: 1 }], entries: {} }, history: { svg: null, meta: { reigns: [1] } } });
  });

  test('required institution HTTP or JSON failure rejects rather than rendering empty data', async () => {
    await assert.rejects(loadTimelineBootstrap({ config, embedded: true, fetcher: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
    await assert.rejects(loadTimelineBootstrap({ config, embedded: true, fetcher: async url => url === '/orgs.json'
      ? { ok: true, json: async () => { throw new Error('invalid JSON'); } } : response({}) }), /invalid JSON/);
  });
})();
