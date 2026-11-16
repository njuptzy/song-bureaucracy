import test from "node:test";
import assert from "node:assert/strict";
import { resolveEvolutionEventFocus, evolutionEventEntityIds, timepointOwner, relationIdsAtTimepoint, createEvolutionTimeline, createEvolutionNavigation } from "../../../src/views/evolution_host/navigation.js";
import { hostFixture } from "../../fixtures/host_fixture.mjs";
import { bindHierarchyHistory } from "../../../src/utils/hierarchy_history.js";
import { STATIC_MAJOR_EVENT_TITLES } from "../../../src/domain/timeline.js";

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
