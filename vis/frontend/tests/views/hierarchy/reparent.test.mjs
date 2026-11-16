import test from "node:test";
import assert from "node:assert/strict";
import { createHierarchyReparentDrag, createReparentPreview, previewHierarchyEdges } from "../../../src/views/hierarchy/reparent.js";
import { createHoverCard } from "../../../src/views/hierarchy/viewport.js";
import fs from "node:fs";
import vm from "node:vm";
import { clientToDesign, designMatrixToClient } from "../../../src/stage/geometry.js";
import { svgMatrixInDesign } from "../../../src/stage/svg_geometry.js";

// ── interactions ──
await (async () => {
  function model() {
    const entities=[1,2,3].map(id=>({id,title:`机构${id}`,type:'机构'}));
    const points=entities.map(entity=>({id:entity.id*10,entity_id:entity.id,time_type:'exact',year_start:1000,year_end:1000,lifecycle_effect:'activate'}));
    const hierarchyEdges=[{id:101,parent:1,child:2,states:[{id:101,subject_timepoint_id:10,object_timepoint_id:20}]}];
    return {enabled:true,viewMode:'hierarchy',selectedId:2,
      data:{entities,hierarchyEdges,timepoints:Object.fromEntries(points.map(p=>[p.entity_id,[p]]))},
      snapshot:{year:1000,moment:1000.25,entityIds:new Set([1,2,3]),hierarchyEdges,currentTimepointByEntity:new Map(points.map(p=>[p.entity_id,p]))}};
  }

  function browser() {
    let timer=0;const jobs=new Map(),listeners=new Map();
    return {innerWidth:500,innerHeight:300,jobs,listeners,
      setTimeout(fn){jobs.set(++timer,fn);return timer;},clearTimeout(id){jobs.delete(id);},
      addEventListener(type,fn){listeners.set(type,fn);},removeEventListener(type){listeners.delete(type);},
      cancelAnimationFrame(){},getComputedStyle(){return {};}};
  }

  function anchor(rect={left:400,right:450,top:280}) {
    const attrs=new Map();return {attrs,isConnected:true,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k),getBoundingClientRect:()=>rect};
  }

  test('proposal controller delegates to existing historical validation and never mutates data',()=>{
    const current=model(),events=[];
    const controller=createHierarchyReparentDrag({getModel:()=>current,onProposal:e=>events.push(e)});
    const before=JSON.stringify(current.data);
    assert.equal(controller.propose(3).parentId,3);
    assert.equal(events[0].proposal.objectTimepointId,20);
    assert.equal(JSON.stringify(current.data),before);
    current.snapshot.entityIds.delete(3);
    assert.equal(controller.propose(3),undefined,'drop validation reads the latest snapshot');
    assert.ok(events[1].error);
    controller.dispose();assert.equal(controller.propose(1),undefined);assert.equal(events.length,2);
  });

  test('pointer lifecycle cancellation removes global listeners and restores source opacity',()=>{
    const current=model(),env=browser(),labels=[];
    const svg={};const node={dataset:{entityId:'2'},ownerSVGElement:svg,parentElement:svg,style:{opacity:'0.8'},classList:{contains:()=>false},getAttribute:()=>null};
    const event={button:0,pointerId:1,clientX:30,clientY:40,preventDefault(){},stopPropagation(){},target:{closest:selector=>selector.startsWith('.dynamic-tree')?node:null}};
    const controller=createHierarchyReparentDrag({getModel:()=>current,getEntity:id=>current.data.entities.find(e=>e.id===id),
      getStage:()=>({clientToDesign:p=>p}),getMount:()=>({contains:()=>true}),browser:env,
      onLabel:text=>labels.push(text)});
    controller.start(event);
    assert.equal(env.listeners.size,5);
    controller.cancel();
    assert.equal(env.listeners.size,0);assert.equal(node.style.opacity,'0.8');assert.equal(labels.at(-1),'');
  });

  test('tooltip stays within viewport and uses ARIA only while visible',async()=>{
    const env=browser(),a=anchor();let shown;
    const controller=createHoverCard({browser:env,onChange:v=>shown=v,getCardElement:()=>({getBoundingClientRect:()=>({width:120,height:60})})});
    await controller.show(a,{title:'甲'});
    assert.equal(shown.style.left,'268px');assert.equal(shown.style.top,'228px');
    assert.equal(a.attrs.get('aria-describedby'),'hierarchy-change-hover');
    controller.scheduleHide();controller.keep();assert.equal(env.jobs.size,0);
    controller.hide();assert.equal(shown,null);assert.equal(a.attrs.size,0);
  });

  test('tooltip async layout cannot restore stale content on the same anchor or after disposal',async()=>{
    const env=browser(),a=anchor(),waiters=[];let shown;
    const controller=createHoverCard({browser:env,onChange:v=>shown=v,
      getCardElement:()=>({getBoundingClientRect:()=>({width:120,height:60})}),
      afterRender:()=>new Promise(resolve=>waiters.push(resolve))});
    const first=controller.show(a,{title:'旧'}),second=controller.show(a,{title:'新'});
    waiters[0]();await first;assert.equal(shown.title,'新');assert.equal(shown.style.visibility,'hidden');
    controller.dispose();waiters[1]();await second;assert.equal(shown,null);
  });

  test('tooltip owns global listener disposal but preserves internal scrolling and non-Escape keys',async()=>{
    const env=browser(),a=anchor();let shown;const inner={};
    const controller=createHoverCard({browser:env,onChange:v=>shown=v,
      getCardElement:()=>({contains:t=>t===inner,getBoundingClientRect:()=>({width:120,height:60})})});
    controller.listen();controller.listen();assert.equal(env.listeners.size,3);
    await controller.show(a,{title:'甲'});
    controller.dismiss({type:'scroll',target:inner});assert.ok(shown);
    controller.dismiss({type:'keydown',key:'a'});assert.ok(shown);
    controller.dismiss({type:'keydown',key:'Escape'});assert.equal(shown,null);
    controller.dispose();assert.equal(env.listeners.size,0);
  });
})();

// ── hierarchy_reparent_interaction ──
await (async () => {
  const component = fs.readFileSync(new URL("../../../src/components/BureaucracyCanvas.vue", import.meta.url), 'utf8');

  function harness({ invalid = false } = {}) {
    class Matrix {
      constructor(values = [1, 0, 0, 1, 0, 0]) { [this.a, this.b, this.c, this.d, this.e, this.f] = values; }
      inverse() { return new Matrix([1 / this.a, 0, 0, 1 / this.d, -this.e / this.a, -this.f / this.d]); }
      multiply(other) { return new Matrix([this.a * other.a, 0, 0, this.d * other.d, this.a * other.e + this.e, this.d * other.f + this.f]); }
    }
    class Point {
      constructor(x, y) { this.x = x; this.y = y; }
      matrixTransform(m) { return new Point(m.a * this.x + m.c * this.y + m.e, m.b * this.x + m.d * this.y + m.f); }
    }
    const node = id => {
      const classes = new Set();
      return {
        dataset: { entityId: String(id) }, style: {}, attributes: {}, children: [],
        classList: { contains: value => classes.has(value), add: (...values) => values.forEach(value => classes.add(value)), remove: (...values) => values.forEach(value => classes.delete(value)) },
        closest(selector) { return selector.startsWith('.dynamic-tree-node') ? this : null; },
        getAttribute(key) { return this.attributes[key] ?? null; },
        setAttribute(key, value) { this.attributes[key] = value; }, removeAttribute() {},
        querySelectorAll() { return []; }, cloneNode() { return node(id); },
        appendChild(child) { child.parentElement = this; this.children.push(child); }, remove() { this.removed = true; },
        getScreenCTM() {
          const translation = this.attributes.transform?.match(/^translate\(([-\d.]+) ([-\d.]+)\)/);
          return new Matrix([2, 0, 0, 2, 100 + 2 * Number(translation?.[1] || 0), 60 + 2 * Number(translation?.[2] || 0)]);
        },
        getBoundingClientRect() { return id === 1 ? { x: 120, y: 100, width: 40, height: 20, bottom: 120 } : { x: 300, y: 160, width: 80, height: 30, bottom: 190 }; },
      };
    };
    const source = node(1), target = node(2), svg = node(0);
    source.ownerSVGElement = svg;
    source.parentElement = svg;
    const mapping = { scale: 2, left: 100, top: 60 };
    source.style.opacity = '0.8';
    const listeners = new Map(), frames = new Map(), emitted = [], previews = [];
    const capturedLayout = new Map([['1', { matrix: source.getScreenCTM() }], ['2', { matrix: target.getScreenCTM() }]]);
    let frameId = 0, now = 0, hit = target;
    const sandbox = {
      designStageRef: { value: {
        clientToDesign: point => clientToDesign(point, mapping),
        designMatrixToClient: matrix => designMatrixToClient(matrix, mapping),
      } },
      svgMatrixInDesign,
      getComputedStyle: node => ({ transform: node.getAttribute('transform') || 'none', transformOrigin: '0 0' }),
      props: { hierarchyReparentEnabled: true, data: {} }, viewMode: { value: 'hierarchy' }, selectedId: { value: 1 },
      entityMap: new Map([[1, { type: '机构' }]]), currentSnapshot: { value: {} }, toRaw: value => value,
      svgMountRef: { value: { contains: value => value === target || value === source } },
      pendingNodeClick: null, cancelReparentDrag: null, suppressReparentClickUntil: 0, reparentPreviewPending: false,
      reparentDragLabel: { value: '' }, reparentDragStyle: { value: {} },
      emit: (...args) => emitted.push(args),
      captureReparentLayout: root => { assert.equal(root, svg); return capturedLayout; },
      applyReparentLayout: (proposal, before) => {
        assert.equal(svg.children[0].removed, true, 'the temporary avatar must be removed before real layout rendering');
        assert.equal(source.style.opacity, '0.8');
        previews.push({ proposal, before });
      },
      buildHierarchyReparentProposal: () => { if (invalid) throw new Error('非法上级'); return { childId: 1, parentId: 2, parentTitle: '新上级' }; },
      DOMPoint: Point, DOMMatrix: Matrix, performance: { now: () => now },
      requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame: id => frames.delete(id),
      window: {
        innerWidth: 1000, innerHeight: 800, matchMedia: () => ({ matches: false }), clearTimeout() {},
        addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
      },
      document: { createElementNS: () => node(0), elementsFromPoint: () => hit ? [hit] : [] },
    };
    const drag = createHierarchyReparentDrag({
      getModel:()=>({enabled:sandbox.props.hierarchyReparentEnabled,viewMode:sandbox.viewMode.value,
        selectedId:sandbox.selectedId.value,data:sandbox.props.data,snapshot:sandbox.currentSnapshot.value}),
      getEntity:id=>sandbox.entityMap.get(id),getStage:()=>sandbox.designStageRef.value,getMount:()=>sandbox.svgMountRef.value,
      onProposal:payload=>sandbox.emit('hierarchy-reparent',payload),onDragState:value=>sandbox.emit('hierarchy-drag-state',value),
      onLabel:(value,style)=>{sandbox.reparentDragLabel.value=value;if(style)sandbox.reparentDragStyle.value=style;},
      onApply:sandbox.applyReparentLayout,buildProposal:sandbox.buildHierarchyReparentProposal,captureLayout:sandbox.captureReparentLayout,
      browser:{...sandbox.window,performance:sandbox.performance,requestAnimationFrame:sandbox.requestAnimationFrame,
        cancelAnimationFrame:sandbox.cancelAnimationFrame,getComputedStyle:sandbox.getComputedStyle},doc:sandbox.document,
    });
    sandbox.startHierarchyReparent=drag.start;
    sandbox.cancelReparentDrag=drag.cancel;
    const event = (x = 130, y = 110, pointerId = 1) => ({ target: source, button: 0, pointerId, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
    const dispatch = (type, value) => listeners.get(type)?.(value);
    const flush = time => { now = time; const scheduled = [...frames.values()]; frames.clear(); scheduled.forEach(fn => fn(now)); };
    sandbox.startHierarchyReparent(event());
    return { sandbox, source, target, svg, frames, listeners, emitted, previews, capturedLayout, event, dispatch, flush, setHit: value => { hit = value; } };
  }

  test('release flushes the latest hit test and transfers the dragged position to the real tree preview', () => {
    const h = harness();
    h.setHit(null);
    h.dispatch('pointermove', h.event(200, 150)); h.flush(16);
    h.setHit(h.target);
    h.dispatch('pointerup', h.event(320, 180));
    assert.equal(h.emitted.find(([name]) => name === 'hierarchy-reparent')[1].proposal.parentId, 2);
    h.flush(300);
    const avatar = h.svg.children[0];
    assert.equal(avatar.attributes.transform, 'translate(95 35) matrix(1 0 0 1 0 0)');
    assert.equal(avatar.removed, true);
    assert.equal(h.source.style.opacity, '0.8');
    assert.equal(h.previews.length, 1);
    assert.equal(h.previews[0].proposal.parentId, 2);
    assert.equal(h.previews[0].before, h.capturedLayout);
    assert.equal(h.previews[0].before.get('1').matrix.e, 290);
    assert.equal(h.previews[0].before.get('1').matrix.f, 130);
    assert.equal(h.previews[0].before.get('2').matrix.e, 100);
    assert.equal(h.listeners.size, 0);
    assert.equal(h.frames.size, 0);
    assert.equal(h.emitted.at(-1)[1], false);
    h.sandbox.cancelReparentDrag();
    assert.equal(h.listeners.size, 0, 'cancellation stays safe after the gesture is cleaned up');
  });

  test('invalid target emits its reason and animates back to the original position', () => {
    const h = harness({ invalid: true });
    h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
    assert.equal(h.target.classList.contains('hierarchy-drop-invalid'), true);
    h.dispatch('pointerup', h.event(320, 180)); h.flush(300);
    assert.equal(h.emitted.find(([name]) => name === 'hierarchy-reparent')[1].error, '非法上级');
    assert.equal(h.svg.children[0].attributes.transform, 'translate(0 0) matrix(1 0 0 1 0 0)');
    assert.equal(h.target.classList.contains('hierarchy-drop-invalid'), false);
    assert.equal(h.frames.size, 0);
    assert.equal(h.previews.length, 0);
    assert.equal(h.svg.children[0].removed, true);
  });

  test('external cancellation clears pending frames, listeners, avatar and feedback', () => {
    const h = harness();
    h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
    h.dispatch('pointermove', h.event(330, 185));
    h.sandbox.cancelReparentDrag();
    assert.equal(h.frames.size, 0); assert.equal(h.listeners.size, 0);
    assert.equal(h.svg.children[0].removed, true);
    assert.equal(h.source.style.opacity, '0.8');
    assert.equal(h.target.classList.contains('hierarchy-drop-target'), false);
    assert.equal(h.sandbox.reparentDragLabel.value, '');
    h.sandbox.cancelReparentDrag();
    assert.equal(h.listeners.size, 0, 'cancellation stays safe after the gesture is cleaned up');
  });

  test('Escape returns the avatar without proposing a change', () => {
    const h = harness();
    h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
    h.dispatch('keydown', { key: 'Escape', stopPropagation() {} }); h.flush(300);
    assert.equal(h.emitted.some(([name]) => name === 'hierarchy-reparent'), false);
    assert.equal(h.svg.children[0].removed, true);
    assert.equal(h.frames.size, 0); assert.equal(h.listeners.size, 0);
  });

  test('cancelling another pointer does not interrupt the active drag', () => {
    const h = harness();
    h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
    h.dispatch('pointercancel', { ...h.event(320, 180, 2), type: 'pointercancel' });
    assert.equal(h.listeners.has('pointermove'), true);
    assert.equal(h.frames.size, 0);
    h.dispatch('pointercancel', { ...h.event(320, 180), type: 'pointercancel' }); h.flush(300);
    assert.equal(h.listeners.size, 0);
    assert.equal(h.svg.children[0].removed, true);
  });

  function previewHarness() {
    const edges = [{ id: 10, parent: 3, child: 1 }, { id: 11, parent: 1, child: 4 }];
    const visible = new Set([1, 3]);
    const calls = { renders: 0, cancelled: 0, restored: [], animations: [], marked: [], emitted: [] };
    const svg = { querySelectorAll: selector => [{ classList: { add: value => calls.marked.push({ selector, value }) } }] };
    const sandbox = {
      props: { data: { hierarchyEdges: edges } }, currentSnapshot: { value: { hierarchyEdges: edges } },
      computed: getter => ({ get value() { return getter(); } }),
      emit: (...args) => calls.emitted.push(args),
      reparentLayoutProposal: { value: null }, reparentLayoutBase: null, cancelReparentLayoutMotion: null,
      svgMountRef: { value: { querySelector: () => svg } }, viewMode: { value: 'hierarchy' },
      spaceAwareExpansion: { value: false }, stepVisibleEntityIds: visible,
      expandedHierarchyPath: [3], expandedInstitutionGroupIds: ['old-group'], expandedSubordinateGroupIds: [],
      hierarchyPanX: 25, hierarchyPanY: 40, hierarchyPanTransitionOverride: null, reduceMotionQuery: { matches: false },
      entityMap: new Map([[2, { id: 2 }], [5, { id: 5 }]]),
      captureReparentLayout: () => new Map(),
      captureHierarchyExpansion: () => ({
        expandedHierarchyPath: [...sandbox.expandedHierarchyPath],
        expandedInstitutionGroupIds: [...sandbox.expandedInstitutionGroupIds],
        expandedSubordinateGroupIds: [...sandbox.expandedSubordinateGroupIds],
      }),
      focusHierarchyContext: entity => {
        sandbox.expandedHierarchyPath = [entity.id];
        sandbox.expandedInstitutionGroupIds = [`group-${entity.id}`];
      },
      hierarchySubtreeIds: () => [4],
      restoreExpansionKeepingPan: saved => {
        calls.restored.push(saved);
        Object.assign(sandbox, saved);
      },
      refreshTemplate: () => { calls.renders++; },
      animateReparentLayout: (root, before, options) => {
        assert.equal(root, svg);
        calls.animations.push({ before, options });
        return () => { calls.cancelled++; };
      },
    };
    sandbox.stepController = { state: {} };
    Object.defineProperty(sandbox.stepController.state, "visibleIds", {get:()=>sandbox.stepVisibleEntityIds,set:value=>{sandbox.stepVisibleEntityIds=value;}});
    sandbox.hierarchyExpansion = {};
    for (const key of ['expandedHierarchyPath', 'expandedInstitutionGroupIds', 'expandedSubordinateGroupIds']) {
      Object.defineProperty(sandbox.hierarchyExpansion, key, {get:()=>sandbox[key],set:value=>{sandbox[key]=value;}});
    }
    const preview = createReparentPreview({
      proposalRef:sandbox.reparentLayoutProposal,expansion:sandbox.hierarchyExpansion,
      reveal:sandbox.stepController.state,
      pan:{get x(){return sandbox.hierarchyPanX;},get y(){return sandbox.hierarchyPanY;},
        set transitionOverride(value){sandbox.hierarchyPanTransitionOverride=value;}},
      getSvg:()=>svg,getMode:()=>sandbox.viewMode.value,getSnapshot:()=>sandbox.currentSnapshot.value,
      getEntity:id=>sandbox.entityMap.get(id),reducedMotion:()=>false,
      captureHierarchyExpansion:sandbox.captureHierarchyExpansion,focusHierarchyContext:sandbox.focusHierarchyContext,
      hierarchySubtreeIds:sandbox.hierarchySubtreeIds,restoreExpansionKeepingPan:sandbox.restoreExpansionKeepingPan,
      refreshTemplate:sandbox.refreshTemplate,onDragState:active=>sandbox.emit('hierarchy-drag-state',active),
      captureLayout:sandbox.captureReparentLayout,animateLayout:sandbox.animateReparentLayout,
    });
    Object.assign(sandbox,preview);
    sandbox.previewEdges=()=>previewHierarchyEdges(sandbox.currentSnapshot.value.hierarchyEdges,sandbox.reparentLayoutProposal.value);
    return { sandbox, calls, edges, visible };
  }

  test('tree preview rewires only the selected edge, preserves descendants, and restores the baseline after repeated proposals', () => {
    const h = previewHarness();
    const before = new Map([['1', { matrix: { e: 290, f: 130 } }]]);
    h.sandbox.applyReparentLayout({ relationId: 10, parentId: 2, childId: 1 }, before);
    const preview = h.sandbox.previewEdges();
    assert.equal(preview[0].parent, 2);
    assert.equal(h.edges[0].parent, 3, 'preview must not mutate source data');
    assert.equal(preview[1], h.edges[1], 'the moved node retains its own subtree edge');
    assert.equal(h.calls.animations[0].before, before);
    assert.deepEqual([...h.calls.animations[0].options.movingIds], [1, 4]);
    h.calls.animations[0].options.onFinish();
    assert.deepEqual(h.calls.emitted.at(-1), ['hierarchy-drag-state', false]);
    assert.deepEqual([...h.sandbox.stepVisibleEntityIds].sort(), [1, 2, 3, 4]);
    // 已展开分支始终保留，预览不再改动“利用空间展开”开关。
    assert.equal(h.sandbox.spaceAwareExpansion.value, false);
    h.sandbox.applyReparentLayout({ relationId: 10, parentId: 5, childId: 1 });
    assert.equal(h.calls.cancelled, 1);
    assert.equal(h.sandbox.previewEdges()[0].parent, 5);
    h.sandbox.clearReparentLayout();
    assert.equal(h.calls.cancelled, 2);
    assert.equal(h.sandbox.previewEdges(), h.edges);
    assert.equal(h.sandbox.stepVisibleEntityIds, h.visible);
    assert.deepEqual([...h.sandbox.expandedHierarchyPath], [3]);
    assert.equal(h.sandbox.spaceAwareExpansion.value, false);
    assert.equal(h.sandbox.hierarchyPanX, 25);
    assert.equal(h.sandbox.hierarchyPanY, 40);
    assert.equal(h.sandbox.reparentLayoutBase, null);
    assert.equal(h.sandbox.cancelReparentLayoutMotion, null);
    assert.equal(h.calls.renders, 3);
    h.sandbox.clearReparentLayout();
    assert.equal(h.calls.renders, 3, 'clearing an already cleared preview is a no-op');
  });

  test('saving a preview as a draft retains its expanded layout when the temporary preview clears', () => {
    const h = previewHarness();
    h.sandbox.applyReparentLayout({ relationId: 10, parentId: 2, childId: 1 });
    const draftEdges = h.sandbox.previewEdges();
    h.sandbox.currentSnapshot.value = { hierarchyEdges: draftEdges };
    const expandedVisible = h.sandbox.stepVisibleEntityIds;
    h.sandbox.clearReparentLayout();
    assert.equal(h.sandbox.previewEdges(), draftEdges);
    assert.equal(h.sandbox.previewEdges()[0].parent, 2);
    assert.equal(h.calls.restored.length, 0);
    assert.equal(h.sandbox.stepVisibleEntityIds, expandedVisible);
    assert.equal(h.sandbox.spaceAwareExpansion.value, false);
    assert.equal(h.calls.cancelled, 1);
  });
})();
