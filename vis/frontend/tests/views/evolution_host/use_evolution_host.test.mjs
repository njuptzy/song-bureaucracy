import { bindHierarchyHistory } from "../../../src/utils/hierarchy_history.js";
import { STATIC_MAJOR_EVENT_TITLES } from "../../../src/domain/timeline.js";
import test from "node:test";
import assert from "node:assert/strict";
import { nextTick } from "vue";
import { createEvolutionChannel, createEvolutionSelectionScheduler, createEvolutionPrewarmScheduler, isEvolutionDetailHistoryReplacement , createEvolutionNavigation, resolveEvolutionEventFocus, evolutionEventEntityIds, timepointOwner, relationIdsAtTimepoint, createEvolutionTimeline } from "../../../src/views/evolution_host/use_evolution_host.js";
import { hostFixture } from "../../fixtures/host_fixture.mjs";

// ── protocol ──
await (async () => {
  function timers() {
    const callbacks = [], cancelled = [];
    return { callbacks, cancelled, setTimer(fn) { callbacks.push(fn); return callbacks.length; }, clearTimer(id) { cancelled.push(id); } };
  }

  test('only current same-origin iframe can dispatch messages; disposal unregisters once', () => {
    const sent = [], received = [], events = [];
    let frame = { postMessage: (...args) => sent.push(args) };
    const channel = createEvolutionChannel({ getWindow: () => frame, origin: 'http://localhost:8150', onMessage: data => received.push(data),
      eventTarget: { addEventListener: (...args) => events.push(['add', ...args]), removeEventListener: (...args) => events.push(['remove', ...args]) } });
    channel.start(); channel.start();
    const message = { type: 'evolution:selected', id: 24 };
    assert.equal(channel.receive({ source: frame, origin: 'https://other', data: message }), false);
    assert.equal(channel.receive({ source: {}, origin: 'http://localhost:8150', data: message }), false);
    assert.equal(channel.receive({ source: frame, origin: 'http://localhost:8150', data: message }), true);
    assert.deepEqual(received, [message]);
    const old = frame; frame = { postMessage: (...args) => sent.push(args) };
    assert.equal(channel.receive({ source: old, origin: 'http://localhost:8150', data: message }), false);
    channel.post({ type: 'evolution:select', id: 24, preserveFocus: true });
    assert.equal(sent[0][1], 'http://localhost:8150');
    channel.dispose(); channel.dispose();
    assert.deepEqual(events.map(x => x[0]), ['add', 'remove']);
    assert.equal(channel.post({ type: 'evolution:select', id: 25 }), false);
  });

  test('late selection never overrides newer action, another case, or unmounted host', () => {
    const clock = timers(), applied = []; let root = 1, active = true, selected = 1;
    const scheduler = createEvolutionSelectionScheduler({ getRootId: () => root, isActive: () => active, getSelectedId: () => selected, apply: (...args) => applied.push(args), ...clock });
    scheduler.schedule(2); scheduler.schedule(3);
    clock.callbacks[0](); assert.deepEqual(applied, []);
    clock.callbacks[1](); assert.deepEqual(applied, [[3, 1]]);
    scheduler.schedule(4); root = 2; clock.callbacks[2](); assert.equal(applied.length, 1);
    scheduler.schedule(5); scheduler.schedule(null); clock.callbacks[3](); assert.equal(applied.length, 1);
    scheduler.schedule(6); scheduler.dispose(); clock.callbacks[4](); assert.equal(applied.length, 1);
  });

  test('prewarm ignores superseded selection and pauses on entering evolution', () => {
    const clock = timers(), applied = []; let active = false;
    const scheduler = createEvolutionPrewarmScheduler({ isActive: () => active, resolveDescriptor: id => ({ key: `entity-${id}` }), getCurrentKey: () => 'entity-1', apply: d => applied.push(d), ...clock });
    scheduler.schedule(2); scheduler.schedule(3); clock.callbacks[0](); clock.callbacks[1]();
    assert.deepEqual(applied, [{ key: 'entity-3' }]);
    scheduler.schedule(4); active = true; clock.callbacks[2](); assert.equal(applied.length, 1);
    active = false; scheduler.schedule(1); clock.callbacks[3](); assert.equal(applied.length, 1);
    scheduler.schedule(5); scheduler.dispose(); clock.callbacks[4](); assert.equal(applied.length, 1);
  });

  test('case arrival refreshes axis without duplicate full SVG rebuild and connected entry renders once', async () => {
    const fixture = hostFixture();
    fixture.host.connect();
    fixture.send({ type: 'evolution:case', rootId: 60, start: 980, end: 1082, relationEntityIds: [60, 68] });
    assert.equal(fixture.warps, 1);
    assert.equal(fixture.renders, 0);
    assert.ok(fixture.messages.some(item => item.type === 'evolution:axis'));
    fixture.host.state.on = false;
    await nextTick();
    const rendersBefore = fixture.renders;
    const navigation = createEvolutionNavigation({
      host: fixture.host,
      data: { entities: () => new Map([[96, { id: 96, type: '机构', title: '机构96' }]]) },
      selection: { entity: fixture.selectedId, mode: fixture.viewMode, compositionFocus: { value: null }, locked: { value: false }, notice: { value: '' } },
      actions: { setEntry() {}, render: () => fixture.host.applyCase({ rootId: -1 }) || null },
    });
    navigation.enterInstitutionEvolutionView(96);
    await nextTick();
    assert.equal(fixture.renders - rendersBefore, 1);
    fixture.host.dispose();
  });

  test('changing the draft or formal version drops case changes until the new frame responds', async () => {
    const fixture = hostFixture();
    fixture.host.connect();
    const sendChanges = id => fixture.send({ type: 'evolution:changes', rootId: 60, items: [{ id }] });
    sendChanges('formal');
    assert.equal(fixture.host.state.changesByRoot[60].items[0].id, 'formal');
    fixture.version.draft = 'edited';
    await nextTick();
    assert.equal(fixture.host.state.changesByRoot[60], undefined);
    sendChanges('draft');
    assert.equal(fixture.host.state.changesByRoot[60].items[0].id, 'draft');
    fixture.version.data = 'v2';
    await nextTick();
    assert.equal(fixture.host.state.changesByRoot[60], undefined);
    fixture.host.dispose();
  });
})();

// ── evolution_selection_timer ──
await (async () => {
  function harness() {
    const tasks = new Map(), cancelled = new Set(), selections = [];
    let count = 0, selectionWatcher;
    const context = {
      evolutionCase: { value: { rootId: 60 } }, institutionEvolutionActive: { value: true },
      selectedId: { value: 60 }, EVOLUTION_ANIMATION_MS: 750,
      evolutionViewStates: { value: {} }, replaceEvolutionDetailState: false,
      setTimeout: fn => { tasks.set(++count, fn); return count; },
      clearTimeout: id => cancelled.add(id), postEvolutionSelection: () => {},
      watch: (_ref, fn) => { selectionWatcher = fn; },
      selectLinkedEntity: id => { selections.push(id); context.selectedId.value = id; selectionWatcher(); },
    };
    const scheduler = createEvolutionSelectionScheduler({
      getRootId: () => context.evolutionCase.value.rootId,
      isActive: () => context.institutionEvolutionActive.value,
      getSelectedId: () => context.selectedId.value,
      setTimer: context.setTimeout,
      clearTimer: context.clearTimeout,
      apply: (id, rootId) => {
        context.replaceEvolutionDetailState = isEvolutionDetailHistoryReplacement(context.evolutionViewStates.value[rootId], id);
        context.selectLinkedEntity(id);
      },
    });
    context.scheduleEvolutionSelection = scheduler.schedule;
    selectionWatcher = () => { scheduler.cancel(); context.postEvolutionSelection(); };
    return { context, tasks, cancelled, selections, choose: id => { context.selectedId.value = id; selectionWatcher(); } };
  }

  test('new parent selection cancels delayed iframe selection, including already queued callback', () => {
    const { context, tasks, cancelled, selections, choose } = harness();
    context.scheduleEvolutionSelection(68);
    choose(96);
    assert.equal(cancelled.has(1), true);
    tasks.get(1)(); // Simulate a callback already queued before clearTimeout.
    assert.equal(context.selectedId.value, 96);
    assert.deepEqual(selections, []);
  });

  test('only the latest click commits and its own watcher does not reschedule', () => {
    const { context, tasks, selections } = harness();
    context.scheduleEvolutionSelection(68);
    context.scheduleEvolutionSelection(96);
    tasks.get(1)(); tasks.get(2)();
    assert.deepEqual(selections, [96]);
    assert.equal(tasks.size, 2);
  });

  test('cancel, changed root and inactive view reject stale selections', () => {
    for (const change of [c => c.scheduleEvolutionSelection(null), c => { c.evolutionCase.value.rootId = 798; }, c => { c.institutionEvolutionActive.value = false; }]) {
      const { context, tasks, selections } = harness();
      context.scheduleEvolutionSelection(68);
      change(context);
      tasks.get(1)();
      assert.deepEqual(selections, []);
    }
  });

  test('delayed detail sync replaces the focus action history only for a matching collection', () => {
    const { context, tasks } = harness();
    context.evolutionViewStates.value[60] = { focusIds: [68, 96], focusedId: 96 };
    context.scheduleEvolutionSelection(96); tasks.get(1)();
    assert.equal(context.replaceEvolutionDetailState, true);
    context.evolutionViewStates.value[60].focusedId = 96;
    context.scheduleEvolutionSelection(68); tasks.get(2)();
    assert.equal(context.replaceEvolutionDetailState, false);
  });
})();

// ── event_evidence ──
await (async () => {
  const dataset = {
    timepoints: {
      1: [{ id: 10, year_start: 1082, raw_time: '元丰五年三月' }, { id: 11, year_start: 1082, raw_time: '元丰五年四月' }, { id: 12, year_start: 1083, raw_time: '元丰六年' }],
      2: [{ id: 20, year_start: 1082, raw_time: '元丰五年三月' }],
      3: [{ id: 30, year_start: 1090, raw_time: '元祐五年' }, { id: 'tmp:new', year_start: null }],
    },
    timelineRelations: [{ id: 100, subject_id: 10, object_id: 20 }, { id: 101, subject_id: 12, object_id: 30 }],
  };

  test('explicit institution record is not expanded to all records in the same year', () => {
    const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [11], relationIds: [] });
    assert.deepEqual(focus.ids, [11]);
    assert.deepEqual(focus.primary, ['11']);
  });

  test('staff event selects same-date institution evidence and retains staff as primary', () => {
    const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [20] });
    assert.deepEqual(focus.ids, [10]);
    assert.deepEqual(focus.others, [{ id: 20, owner: 2 }]);
    assert.deepEqual(focus.primary, ['20']);
    assert.deepEqual(evolutionEventEntityIds(dataset, focus), [1, 2]);
  });

  test('relation evidence retains nearby staff facts and excludes distant-year related facts', () => {
    const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, relationIds: [100, 101] });
    assert.deepEqual(focus.ids, [10]);
    assert.deepEqual(focus.others, [{ id: 20, owner: 2 }]);
    assert.deepEqual(focus.primary, ['20']);
  });

  test('missing evidence remains missing; ownership lookup supports draft string IDs', () => {
    assert.equal(resolveEvolutionEventFocus(dataset, { entityId: 99, year: 1082 }), null);
    assert.equal(timepointOwner(dataset, 'tmp:new'), '3');
    assert.deepEqual(relationIdsAtTimepoint(dataset, 20), [100]);
  });

  test('canvas staffing icon isolates evidenceRelationIds from anchor timepoint and case-change avoids unrelated relation endpoints', () => {
    const staffIcon = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [], relationIds: [100] });
    assert.deepEqual(staffIcon.ids, [10]);
    assert.deepEqual(staffIcon.evidenceTimepointIds, []);
    assert.deepEqual(staffIcon.evidenceRelationIds, [100]);

    const orgEvent = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [10], relationIds: [] });
    assert.deepEqual(orgEvent.evidenceTimepointIds, [10]);
    assert.deepEqual(orgEvent.evidenceRelationIds, []);
    assert.deepEqual(evolutionEventEntityIds(dataset, orgEvent), [1]);
  });
})();

// ── evolution_warp_refresh ──
await (async () => {
  class SvgNode {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = new Map(); this.textContent = ''; this.style = { setProperty() {}, removeProperty() {} }; this.classList = { add: name => this.setAttribute('class', name) }; }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    appendChild(node) { node.remove(); this.children.push(node); node.parentElement = this; return node; }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; }
    replaceChildren(...nodes) { this.children.forEach(node => node.parentElement = null); this.children = []; nodes.forEach(node => this.appendChild(node)); }
    cloneNode(deep = false) { const node = new SvgNode(this.tagName); node.attributes = new Map(this.attributes); node.textContent = this.textContent; if (deep) this.children.forEach(child => node.appendChild(child.cloneNode(true))); return node; }
    matches(selector) {
      const cls = /^\.([\w-]+)$/.exec(selector);
      if (cls) return (this.getAttribute('class') || '').split(/\s+/).includes(cls[1]);
      const attr = /^(\w+)\[(\w+)="([^"]+)"\]$/.exec(selector);
      return attr ? this.tagName === attr[1] && this.getAttribute(attr[2]) === attr[3] : this.tagName === selector;
    }
    querySelectorAll(selector) {
      const selectors = selector.split(',').map(s => s.trim());
      if (selectors.length > 1) return [...new Set(selectors.flatMap(s => this.querySelectorAll(s)))];
      const space = selector.indexOf(' ');
      if (space >= 0) return this.querySelectorAll(selector.slice(0, space)).flatMap(n => n.querySelectorAll(selector.slice(space + 1)));
      return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  function node(parent, tag, attrs = {}, text = '') { const n = new SvgNode(tag); Object.entries(attrs).forEach(([k,v]) => n.setAttribute(k,v)); n.textContent = text; return parent.appendChild(n); }

  test('focus axis refresh preserves diagram and detail DOM; regenerates ticks, eras, events and one range control', () => {
    const oldDocument = globalThis.document;
    globalThis.document = { createElementNS: (_ns, tag) => new SvgNode(tag) };
    try {
      const svg = new SvgNode('svg');
      const diagram = node(svg, 'g', { class: 'dynamic-tree-viewport' });
      const details = node(svg, 'g', { class: 'detail-panel-group' });
      node(svg, 'path', { d: 'M837.34,1027.81' });
      node(svg, 'text', { transform: 'translate(0 1035.22)' }, '1109年');
      node(svg, 'line', { y1: 1018, y2: 1023.75, x1: 0, x2: 0 });
      node(svg, 'text', { transform: 'translate(0 931.02)' }, STATIC_MAJOR_EVENT_TITLES[0]);
      node(svg, 'line', { y1: 909.59, y2: 916.43, class: 'cls-26' });
      node(svg, 'rect', { y: 909.83, height: 2.95 });
      let width = 12, fullRenders = 0, marks = 0;
      const bind = () => {
        bindHierarchyHistory(svg, { meta: { eras: [{ name: '乾兴', start: 1022, end: 1022 }, { name: '天圣', start: 1023, end: 1027 }] }, yearScale: y => (y - 1022) * width, YEAR_MIN: 1022, YEAR_MAX: 1027, preserveDesignAxis: true });
        node(svg, 'g', { class: 'timeline-range-control' });
      };
      bind();
      const timeline = createEvolutionTimeline({
        getSvg: () => svg, getWarp: () => { marks++; return {years:[1022,1023,1027],fr:[0,100,120]}; },
        scale: year => (year - 1022) * width, bottom:905, applyFrame() {}, bindAxis:bind,
        render: () => { fullRenders++; },
      });
      for (const nextWidth of [40, 12, 40]) {
        width = nextWidth;
        timeline.refresh();
        assert.equal(svg.querySelector('.dynamic-tree-viewport'), diagram);
        assert.equal(svg.querySelector('.detail-panel-group'), details);
        assert.equal(svg.querySelectorAll('.evolution-warp-bands').length, 1);
        const band = svg.querySelector('.evolution-warp-bands').children[0];
        assert.equal(Number(band.getAttribute('width')), width);
        for (const cls of ['timeline-year-ticks', 'timeline-major-events', 'timeline-data-labels', 'timeline-range-control']) assert.equal(svg.querySelectorAll('.'+cls).length, 1, cls);
        assert.ok(svg.querySelector('.timeline-year-ticks').children.length > 0, 'tick donor survives repeated refresh');
        const labels = svg.querySelectorAll('text').filter(n => n.getAttribute('y') === '982.24').map(n => n.textContent);
        assert.equal(labels.includes('乾兴'), width === 40, 'era visibility follows changed width');
      }
      assert.equal(fullRenders, 0);
      assert.equal(marks, 3);
    } finally { if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument; }
  });

  test('warp update uses full render only while the template is not mounted', () => {
    let renders = 0;
    const timeline = createEvolutionTimeline({getSvg:()=>null,render:()=>{renders++;}});
    timeline.refresh();
    assert.equal(renders, 1);
    const fixture = hostFixture();
    fixture.host.state.ready = true;
    fixture.send({ type: 'evolution:warp', warp: { start: 1000, end: 1100 } });
    assert.equal(fixture.warps, 1);
    assert.equal(fixture.renders, 0);
    assert.equal(fixture.host.state.warp.start, 1000);
    fixture.host.dispose();
  });
})();

// ── external_relation_selection ──
await (async () => {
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
})();

// ── layered_breadcrumb_navigation ──
await (async () => {
  test('drilling to a subordinate pushes breadcrumb trail and returning restores root macro or expanded cluster', async () => {
    const fixture = hostFixture();
    fixture.host.connect();
    fixture.send({ type: 'evolution:case', rootId: 60, start: 960, end: 1083, relationEntityIds: [60, 68] });
    assert.deepEqual(fixture.host.state.breadcrumbTrail, []);

    // 从枢纽机构（60）的第 2 层展开簇钻入下级机构（68）第 3 层详图
    fixture.send({
      type: 'evolution:navigate-root',
      action: 'drill',
      entityId: 68,
      fromClusterKey: 'ext:608',
      fromClusterLabel: '太府寺系（×5）',
      fromDirectCount: 53,
    });
    assert.equal(fixture.host.currentCase.value.rootId, 68);
    assert.equal(fixture.host.state.breadcrumbTrail.length, 1);
    assert.equal(fixture.host.state.breadcrumbTrail[0].entityId, 60);
    assert.equal(fixture.host.state.breadcrumbTrail[0].expandedClusterKey, 'ext:608');

    // 新 iframe 就绪后宿主立即回传面包屑栈
    fixture.host.state.ready = false;
    fixture.send({ type: 'evolution:case', rootId: 68, start: 960, end: 1211, relationEntityIds: [68] });
    const crumbMsg = fixture.messages.filter(m => m.type === 'evolution:breadcrumb').at(-1);
    assert.ok(crumbMsg);
    assert.equal(crumbMsg.trail.length, 1);
    assert.equal(crumbMsg.trail[0].entityId, 60);

    // 点面包屑里的簇节点返回机构 60，同时请求恢复展开 ext:608
    fixture.send({
      type: 'evolution:navigate-root',
      action: 'return',
      entityId: 60,
      crumbIndex: 0,
      expandedClusterKey: 'ext:608',
    });
    assert.equal(fixture.host.currentCase.value.rootId, 60);
    assert.deepEqual(fixture.host.state.breadcrumbTrail, []);
    assert.equal(fixture.host.state.viewStates[60].expandedClusterKey, 'ext:608');

    fixture.host.state.ready = false;
    fixture.send({ type: 'evolution:case', rootId: 60, start: 960, end: 1083, relationEntityIds: [60, 68] });
    const returnCrumb = fixture.messages.filter(m => m.type === 'evolution:breadcrumb').at(-1);
    assert.deepEqual(returnCrumb.trail, []);
    assert.equal(returnCrumb.initialExpandedClusterKey, 'ext:608');
    fixture.host.dispose();
  });
})();
