import test from "node:test";
import assert from "node:assert/strict";
import { ref } from "vue";
import { createCanvasDataObserver } from "../../src/state/canvas_state.js";
import { useApplicationData, VIEW_REGISTRY, registeredView, createViewComponents } from "../../src/app/use_application_data.js";
import { useRevisionWorkspace } from "../../src/app/use_revision_workspace.js";
import { relationBasisPayload } from "../../src/domain/relation.js";

// ── use_application_data ──
await (async () => {
  const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

  const response = value => ({ok:true,json:async()=>value});

  const core = {entities:[{id:1,title:'甲',type:'官职'}],timepoints:{1:[{id:11,time:'元丰',time_type:'exact'}]},citations:{}};

  function controller() {
    const canvasState = ref({viewMode:'hierarchy'});
    const workspace = useRevisionWorkspace({
      canvasState, canvasRef:ref(null), getData:()=>app.data.value,
      getApplyPreview:()=>app.applyPreview, getRefreshRevision:()=>app.refreshRevision,
    });
    const app = useApplicationData({...workspace, canvasState, route:{view:null,entityId:null},activeDetailEntityId:ref(null)});
    return {...workspace, ...app};
  }

  const preview = (title, ids = title ? [title] : []) => ({
    state: {draft: {group_count: ids.length, cursor: ids.length, groups: ids.map(group_id => ({group_id}))}},
    patch: {entities: {upsert: title ? [{id:1,title}] : []}},
  });

  test('first paint waits for a single preview with state, then undo drops the patch', async t => {
    const pending = deferred(), requests = [];
    t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/api/version') return response({version:'v1'});
      if (url.startsWith('/data/')) return response(core);
      requests.push(url);
      if (url.endsWith('/undo')) return response(preview().state);
      return requests.length === 1 ? pending.promise : response(preview());
    });
    const app = controller();
    const loading = app.refreshData(true, {beforeFirstPaint: app.refreshRevision()});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.data.value, null);
    pending.resolve(response(preview('首屏草稿')));
    await loading;
    assert.equal(app.data.value.entities[0].title, '首屏草稿');
    assert.equal(app.draftVersion.value, '1:首屏草稿');
    await app.workspaceAction('undo');
    assert.equal(app.data.value, app.baseData.value);
    assert.equal(app.draftVersion.value, '');
    assert.deepEqual(requests, ['/api/revisions/draft/preview', '/api/revisions/draft/undo', '/api/revisions/draft/preview']);
  });

  test('late reads cannot replace a manual or agent draft, even after undo', async t => {
    const old = deferred(), undo = deferred(), started = deferred();
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async url => {
      if (url.endsWith('/operations')) return response({preview:preview('人工')});
      if (url.endsWith('/undo')) return response(preview().state);
      if (++reads === 1) return old.promise;
      started.resolve();
      return undo.promise;
    });
    const app = controller();
    app.baseData.value = core;
    const pending = app.refreshRevision();
    await app.addOperation({});
    old.resolve(response(preview()));
    await pending;
    assert.equal(app.data.value.entities[0].title, '人工');
    const action = app.workspaceAction('undo');
    await started.promise;
    await app.applyPreview(preview('史官', ['人工', '史官']));
    undo.resolve(response(preview()));
    await action;
    assert.equal(app.draftVersion.value, '2:人工,史官');
    assert.equal(app.data.value.entities[0].title, '史官');
  });

  test('an incomplete operation response preserves the selection and last usable preview', async t => {
    const replies = [{}, {preview:{state:preview('缺补丁').state}}];
    t.mock.method(globalThis, 'fetch', async () => response(replies.shift()));
    const app = controller();
    app.baseData.value = core;
    app.applyPreview(preview('已有'));
    app.selectedFact.value = {id:1};
    for (const error of [/preview state/, /preview patch/]) {
      await app.addOperation({});
      assert.match(app.revisionError.value, error);
      assert.equal(app.selectedFact.value.id, 1);
      assert.equal(app.revisionDrawer.value, '');
      assert.equal(app.draftVersion.value, '1:已有');
      assert.equal(app.data.value.entities[0].title, '已有');
    }
  });

  test('a late write or a longer divergent branch requires one authoritative read, never a local rollback', async t => {
    const manual = deferred(), reads = [];
    const latest = preview('合并', ['人工', '史官']);
    t.mock.method(globalThis, 'fetch', async url => {
      if (url.endsWith('/operations')) return manual.promise;
      reads.push(url);
      return response(latest);
    });
    const app = controller();
    app.baseData.value = core;
    const pending = app.addOperation({});
    await app.applyPreview(latest);
    manual.resolve(response({preview:preview('人工')}));
    await pending;
    assert.equal(app.draftVersion.value, '2:人工,史官');
    assert.equal(app.data.value.entities[0].title, '合并');
    assert.deepEqual(reads, ['/api/revisions/draft/preview']);
    await app.applyPreview(preview('旧分支', ['人工', '其他', '旧分支']));
    assert.equal(reads.length, 2);
    assert.equal(app.data.value.entities[0].title, '合并');
  });

  test('a failed refresh preserves the last complete preview; stale errors and disposed reads are ignored', async t => {
    const old = deferred(), late = deferred();
    const failure = {ok:false, status:503, json:async () => ({error:'读取失败'})};
    const replies = [old.promise, response(preview('最新')), failure, response({}), late.promise];
    t.mock.method(globalThis, 'fetch', async url => url.endsWith('/undo') ? response(preview().state) : replies.shift());
    const app = controller();
    app.baseData.value = core;
    const stale = app.refreshRevision();
    await app.refreshRevision();
    old.resolve(failure);
    await stale;
    await app.workspaceAction('undo');
    assert.equal(app.revisionError.value, '读取失败');
    assert.equal(app.revisionBusy.value, false);
    await assert.rejects(app.refreshRevision(), /preview state/);
    const pending = app.refreshRevision();
    app.dispose();
    late.resolve(response(preview()));
    await pending;
    assert.equal(app.draftVersion.value, '1:最新');
    assert.equal(app.data.value.entities[0].title, '最新');
  });

  test('detail completion reapplies the draft without cancelling a pending refresh', async t => {
    const pending = deferred();
    t.mock.method(globalThis, 'fetch', async url => url.startsWith('/api/details/')
      ? response({entityId:1, citations:{T11:[{id:2, quotation:'原文'}]}}) : pending.promise);
    const app = controller();
    app.baseData.value = core;
    app.applyPreview(preview('旧稿'));
    const previous = app.data.value;
    const calls = [];
    const observer = createCanvasDataObserver({
      model:{rebuild:()=>calls.push("index"),invalidate:()=>calls.push("invalidate")},
      getMount:()=>({querySelector:()=>({})}),getDetailContext:()=>({selectedId:1,focusIds:[],eventEntityIds:[]}),
      updateDetails:()=>calls.push("detail"),scheduleChanges:()=>calls.push("worker"),
      refreshTemplate:()=>calls.push("render"),resetReveal:()=>{},
    });
    const refresh = app.refreshRevision();
    await app.loadEntityDetails(1);
    const enriched = app.data.value;
    observer.onData(enriched, previous);
    assert.deepEqual(calls, ["detail"]);
    assert.equal(enriched.entities, previous.entities);
    assert.equal(enriched.citations.T11[0].quotation, '原文');
    calls.length = 0;
    t.mock.method(globalThis, 'fetch', async () => response({entityId:2}));
    await app.loadEntityDetails(2);
    observer.onData(app.data.value, previous);
    assert.deepEqual(calls, ["detail"], "同一轮最后补全的是另一个实体，仍要刷新选中的正文");
    assert.equal(app.data.value.entities[0].title, '旧稿');
    pending.resolve(response(preview('新稿')));
    await refresh;
    observer.onData(app.data.value, enriched);
    assert.deepEqual(calls, ["detail","index","worker","invalidate","render"]);
    assert.equal(app.data.value.entities[0].title, '新稿');
    assert.equal(app.data.value.citations.T11[0].quotation, '原文');
  });

  for (const cached of [true, false]) {
    test(`仅换关系引文，${cached ? '已缓存' : '在途'}的正式详情不混入草稿；同组数换源、撤销、重做与丢弃`, async t => {
      const sources = page => [{entries:[{id:page, title:'乙', page, originalText:`甲辖乙，见${page}。`}]}];
      // 正式详情的事件兜底与草稿直引 ID 不同，按单条引文 upsert 会残留旧证据。
      const cite = page => ({id:page === 120 ? 31 : 33, quotation:`甲辖乙，见${page}。`, dict_entry_id:page});
      const draft = page => ({
        state: preview('甲', [`组${page}`]).state,
        patch: {citations:{upsert:[{...cite(page), target_table:'Relationships', target_id:91}]}},
        relationshipSources: {91:sources(page)},
        relationshipCitations: {91:[cite(page)]},
      });
      const relation = deferred(), entity = deferred();
      let current = draft(124);
      const app = controller();
      app.baseData.value = core;
      t.mock.method(globalThis, 'fetch', async url => {
        if (url.startsWith('/api/details/relation/91?')) return relation.promise;
        if (url.startsWith('/api/details/entity/1?')) return entity.promise;
        if (url.endsWith('/preview')) return response(current);
        if (url.endsWith('/undo') || url.endsWith('/discard')) current = preview();
        else if (url.endsWith('/redo')) current = draft(126);
        else throw new Error(url);
        return response(current.state);
      });
      const check = page => {
        const data = app.data.value;
        const { sections } = relationBasisPayload({
          source:{title:'甲'}, target:{title:'乙'}, relationIds:[91], relationLabel:'上下级机构',
        }, {data, entityMap:new Map(), timepointRowById:new Map(), entityDictionary:()=>({}), year:983});
        assert.equal(sections.find(s => s.label === '依据原文：').value,
          `甲辖乙，见${page}。\n——《宋代官制辞典》第${page}页“乙”条`);
        assert.deepEqual(data.citations.R91, [cite(page)]);
      };
      const pending = Promise.all([app.loadRelationDetails(91), app.loadEntityDetails(1)]);
      const finish = async () => {
        relation.resolve(response({relationId:91, relationshipSources:{91:sources(120)}}));
        entity.resolve(response({entityId:1, citations:{R91:[cite(120)]}}));
        await pending;
      };
      if (cached) await finish();
      await app.applyPreview(current);
      check(124);
      current = draft(126);
      await app.applyPreview(current);
      if (!cached) await finish();
      check(126);
      await app.workspaceAction('undo');
      check(120);
      await app.workspaceAction('redo');
      check(126);
      const originalWindow = globalThis.window;
      globalThis.window = {confirm:()=>true};
      try { await app.workspaceAction('discard'); } finally {
        if (originalWindow === undefined) delete globalThis.window;
        else globalThis.window = originalWindow;
      }
      check(120);
      assert.equal(app.revisionError.value, '');
    });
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
    pending.resolve(response({entityId:1,citations:{T11:[{id:2,quotation:'逐字原文'}]}}));
    await Promise.all([first,second]);
    assert.equal(app.data.value.citations.T11[0].quotation,'逐字原文');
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
    old.resolve(response({entityId:1,citations:{T11:[{id:2,quotation:'旧'}]}})); await first;
    const deduplicated=app.loadEntityDetails(1);
    assert.equal(details,2);
    fresh.resolve(response({entityId:1,citations:{T11:[{id:2,quotation:'新'}]}}));
    await Promise.all([second,deduplicated]);
    assert.equal(app.data.value.citations.T11[0].quotation,'新');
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
