import test from "node:test";
import assert from "node:assert/strict";
import { ref } from "vue";
import { useApplicationData, VIEW_REGISTRY, registeredView, createViewComponents } from "../../src/app/use_application_data.js";

// ── use_application_data ──
await (async () => {
  const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

  const response = value => ({ok:true,json:async()=>value});

  const core = {entities:[{id:1,title:'甲',type:'官职'}],timepoints:{1:[{id:11,time:'元丰',time_type:'exact'}]},citations:{}};

  function controller() {
    const revisionError = ref('');
    return { revisionError, ...useApplicationData({revisionState:ref(null),revisionPreview:ref(null),revisionError,
      canvasState:ref({viewMode:'hierarchy'}),route:{view:null,entityId:null},activeDetailEntityId:ref(null)}) };
  }

  test('lazy details deduplicate, preserve quotations and never reuse a cached core response', async t => {
    const pending=deferred(), requests=[];
    t.mock.method(globalThis,'fetch',async (url,options)=>{
      requests.push({url,options});
      if(url==='/api/version')return response({version:'v1'});
      if(url.startsWith('/data/'))return response(core);
      return pending.promise;
    });
    const app=controller(); await app.refreshData(true);
    const first=app.loadEntityDetails(1), second=app.loadEntityDetails(1);
    assert.equal(requests.filter(r=>r.url.startsWith('/api/details')).length,1);
    pending.resolve(response({entityId:1,timepointQuotations:{11:'逐字原文'},citations:{T11:[{id:2,quotation:'逐字原文'}]}}));
    await Promise.all([first,second]);
    assert.equal(app.data.value.timepoints[1][0].quotation,'逐字原文');
    await app.loadEntityDetails(1);
    assert.equal(requests.filter(r=>r.url.startsWith('/api/details')).length,1);
    assert.ok(requests.every(r=>r.options.cache==='no-store'));
  });

  test('old-version detail completion cannot erase or overwrite a new-version request', async t => {
    const old=deferred(), fresh=deferred(); let version='v1', details=0;
    t.mock.method(globalThis,'fetch',async url=>{
      if(url==='/api/version')return response({version});
      if(url.startsWith('/data/'))return response(core);
      details++; return url.includes('v=v1')?old.promise:fresh.promise;
    });
    const app=controller(); await app.refreshData(true);
    const first=app.loadEntityDetails(1);
    version='v2'; await app.refreshData(true);
    const second=app.loadEntityDetails(1);
    old.resolve(response({entityId:1,timepointQuotations:{11:'旧'}})); await first;
    const deduplicated=app.loadEntityDetails(1);
    assert.equal(details,2);
    fresh.resolve(response({entityId:1,timepointQuotations:{11:'新'}}));
    await Promise.all([second,deduplicated]);
    assert.equal(app.data.value.timepoints[1][0].quotation,'新');
  });

  test('disposing a loading application cannot publish data', async t => {
    const pending=deferred();
    t.mock.method(globalThis,'fetch',async url=>url==='/api/version'?response({version:'v1'}):pending.promise);
    const app=controller(); const loading=app.refreshData(true);
    await Promise.resolve(); await Promise.resolve();
    app.dispose(); pending.resolve(response(core)); await loading;
    assert.equal(app.data.value,null);
  });

  test('retired official evolution route falls back to hierarchy while keeping selected entity and leaving institution evolution intact', async t => {
    const mixedCore = {
      entities: [{ id: 1, title: '甲', type: '官职' }, { id: 2, title: '乙', type: '机构' }],
      timepoints: { 1: [{ id: 11, time: '元丰', time_type: 'exact' }], 2: [{ id: 22, time: '元丰', time_type: 'exact' }] },
      citations: {},
    };
    t.mock.method(globalThis, 'fetch', async url => url === '/api/version' ? response({ version: 'v1' }) : response(mixedCore));
    const officialState = ref({ viewMode: 'evolution', institutionEvolutionView: true, selectedId: 9 });
    const officialApp = useApplicationData({
      revisionState: ref(null), revisionPreview: ref(null), revisionError: ref(''),
      canvasState: officialState, route: { view: 'evolution', entityId: 1 }, activeDetailEntityId: ref(null),
    });
    await officialApp.refreshData(true);
    assert.equal(officialState.value.viewMode, 'hierarchy');
    assert.equal(officialState.value.institutionEvolutionView, false);
    assert.equal(officialState.value.selectedId, 1);

    const institutionInitial = { viewMode: 'hierarchy', institutionEvolutionView: true, selectedId: 2 };
    const institutionState = ref(institutionInitial);
    const institutionApp = useApplicationData({
      revisionState: ref(null), revisionPreview: ref(null), revisionError: ref(''),
      canvasState: institutionState, route: { view: 'institution-evolution', entityId: 2 }, activeDetailEntityId: ref(null),
    });
    await institutionApp.refreshData(true);
    assert.deepEqual(institutionState.value, institutionInitial);
  });
})();

// ── view_registry ──
await (async () => {
  test('related canvas modes share one component instance; retired officer route falls back to hierarchy', () => {
    const components = createViewComponents(load => ({ load }));
    assert.equal(components.hierarchy, components.composition);
    assert.equal(components.hierarchy, components['institution-evolution']);
    assert.equal(components.hierarchy, components.sansi);
    assert.equal(components.evolution, undefined);
    assert.equal(registeredView('evolution'), VIEW_REGISTRY.hierarchy);
    assert.equal(registeredView('unknown'), VIEW_REGISTRY.hierarchy);
  });

  test('a new view is registered without modifying route dispatch', () => {
    const sample = { family: 'design', load: () => Promise.resolve({ name: 'Sample' }) };
    const registry = { ...VIEW_REGISTRY, sample };
    assert.equal(registeredView('sample', registry), sample);
    const components = createViewComponents(load => ({ load }), registry);
    assert.equal(components.sample.load, sample.load);
  });
})();
