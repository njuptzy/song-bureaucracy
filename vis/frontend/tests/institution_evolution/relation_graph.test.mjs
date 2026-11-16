import assert from "node:assert/strict";
import test from "node:test";
import { createDisplayParentResolver, buildExternalEndpointGroups, projectInstitutionScope, lifespanEvidence, lifespanTitle, hasLocatedRecord, splitReassignedSegments, adaptRelationData, resolveRelationMoment, expandCollectiveLinks, inferLifecycleKinds, institutionRelationCandidates, timelineRelationCandidates } from "../../src/institution_evolution/relation_graph.js";

// ── display_parent ──
await (async () => {
  const span = (start, end, parents = []) => ({ start, end, parents });

  const org = (id, intervals) => ({ id, intervals });

  const ownerIds = orgs => {
    const parentOf = createDisplayParentResolver(orgs);
    return Object.fromEntries(orgs.map(entry => [entry.id, parentOf(entry)?.id ?? null]));
  };

  test('simultaneous ancestor and descendant parents choose the more specific display owner', () => {
    const root = org(1, [span(0, 100)]), parent = org(2, [span(0, 100, [1])]);
    const child = org(3, [span(0, 90, [1, 2])]);
    const data = [root, parent, child], original = structuredClone(data);
    assert.deepEqual(ownerIds(data), { 1: null, 2: 1, 3: 2 });
    assert.deepEqual(data, original, 'raw parents are not removed or rewritten');
  });

  test('input order and duplicate simultaneous evidence cannot change owner selection', () => {
    const a = org(1, [span(0, 100)]), b = org(2, [span(0, 100)]);
    const c = org(3, [span(0, 100, [2, 1]), span(0, 100, [2])]);
    assert.equal(ownerIds([a, b, c])[3], 1);
    c.intervals.reverse(); c.intervals.forEach(s => s.parents.reverse());
    assert.equal(ownerIds([c, b, a])[3], 1);
  });

  test('ancestor paths from different periods are never concatenated', () => {
    const a = org(1, [span(0, 100)]);
    const b = org(2, [span(0, 50, [1]), span(50, 100)]);
    const c = org(3, [span(0, 50), span(50, 100, [2])]);
    const d = org(4, [span(50, 100, [1, 3])]);
    // At 50+, c -> b no longer reaches a. a and c are incomparable.
    assert.equal(ownerIds([a, b, c, d])[4], 1);
  });

  test('a former ancestor does not supersede a candidate after its relationship expires', () => {
    const a = org(1, [span(0, 100)]), b = org(2, [span(0, 40, [1]), span(40, 100)]);
    const c = org(3, [span(40, 100, [1, 2])]);
    assert.equal(ownerIds([a, b, c])[3], 1);
  });

  test('true incomparable parents use effective duration and retain stable ties', () => {
    const a = org(1, [span(0, 100)]), b = org(2, [span(0, 100)]);
    const c = org(3, [span(0, 20, [1]), span(20, 100, [2])]);
    assert.equal(ownerIds([a, b, c])[3], 2);
  });

  test('inactive, missing and self parents do not become display owners', () => {
    const a = org(1, [span(0, 10)]), b = org(2, [span(10, 30, [1, 2, 99])]);
    assert.equal(ownerIds([a, b])[2], null);
  });

  test('simultaneous cycles use an external evidenced parent when available', () => {
    const r = org(1, [span(0, 100)]);
    const a = org(2, [span(0, 100, [1, 3])]), b = org(3, [span(0, 100, [1, 2])]);
    assert.deepEqual(ownerIds([b, a, r]), { 1: null, 2: 1, 3: 2 });
  });

  test('cross-period owner cycles terminate deterministically without modifying evidence', () => {
    const a = org(2, [span(0, 50, [3]), span(50, 100)]);
    const b = org(3, [span(0, 50), span(50, 100, [2])]);
    assert.deepEqual(ownerIds([a, b]), { 2: null, 3: 2 });
    assert.deepEqual(ownerIds([b, a]), { 2: null, 3: 2 });
  });

  test('empty and invalid spans have no artificial parent', () => {
    const a = org(1, [span(0, 100)]), b = org(2, [span(10, 10, [1]), span(20, 10, [1]), span(0, Infinity, [1])]);
    assert.equal(ownerIds([a, b])[2], null);
  });
})();

// ── external_endpoints ──
await (async () => {
  const org = (id, title, scopeRole) => ({ id, title, scopeRole, intervals: [] });

  const link = (id, source, target) => ({ id, source, target, kind: 'unclassified', moment: null });

  const fixture = () => ({
    orgs: [org(60, '中书门下', 'root'), org(96, '舍人院', 'descendant')],
    externalOrgs: [org(97, '中书后省', 'related'), org(845, '中书省', 'related')],
    allLinks: [link(142, 96, 97)],
    relationEvidence: { R142: { quotation: '元丰新官制，废舍人院，改为中书后省。' } },
  });

  test('舍人院 keeps an external successor entry without manufacturing a strip, date or type', () => {
    const data = fixture(), before = JSON.stringify(data);
    const groups = buildExternalEndpointGroups(data), entry = groups.get(96)[0];
    assert.equal(entry.externalId, 97);
    assert.equal(entry.externalTitle, '中书后省');
    assert.equal(entry.direction, 'outgoing');
    assert.equal(entry.relation, data.allLinks[0]);
    assert.equal(entry.evidence, data.relationEvidence.R142);
    assert.equal(entry.relation.kind, 'unclassified');
    assert.equal(entry.relation.moment, null);
    assert.equal('moment' in entry, false);
    assert.equal(groups.has(97), false);
    assert.equal(JSON.stringify(data), before);
  });

  test('incoming records belong to their visible target without reversing source and target', () => {
    const data = fixture(); data.allLinks = [link(8, 845, 96)];
    const entry = buildExternalEndpointGroups(data).get(96)[0];
    assert.equal(entry.direction, 'incoming');
    assert.equal(entry.source, 845); assert.equal(entry.target, 96);
    assert.equal(entry.externalTitle, '中书省');
  });

  test('all links survive renderer filtering; internal and wholly external links do not create entries', () => {
    const data = fixture(); data.links = [];
    data.allLinks.push(link(1, 60, 96), link(2, 97, 845), link(3, 96, 999));
    assert.deepEqual([...buildExternalEndpointGroups(data).keys()], [96]);
    assert.equal(buildExternalEndpointGroups(data).get(96).length, 1);
  });

  test('duplicates are removed per branch; multiple endpoints and different evidence records remain', () => {
    const data = fixture();
    data.allLinks.push({ ...data.allLinks[0] }, link(142, 96, 845), link(143, 96, 97));
    assert.deepEqual(buildExternalEndpointGroups(data).get(96).map(e => [e.id, e.externalId]),
      [[142, 97], [142, 845], [143, 97]]);
  });

  test('omitted external strips retain evidence entries; invalid IDs are not invented', () => {
    const data = fixture(); data.externalOrgs[0].displayOmission = { status: 'outside_range' };
    data.allLinks.push({ source: 96, target: 97 }, link(5, null, 97), link(6, 96, null), link(0, 96, 97));
    assert.equal(buildExternalEndpointGroups(data).get(96).length, 1);
  });

  test('scope projection works for arbitrary institutions and retains original hierarchy membership', () => {
    const original = { orgs: [org(100, '甲', 'root'), org(200, '乙', 'descendant'), org(300, '丙', 'related')],
      links: [link(456, '200', '300')], staff: [] };
    const projected = projectInstitutionScope(original);
    const groups = buildExternalEndpointGroups(projected);
    assert.equal(groups.get(200)[0].externalTitle, '丙');
    assert.deepEqual(projected.orgs.map(o => o.id), [100, 200]);
    assert.equal(groups.get(200)[0].evidence, original.links[0]);
    assert.deepEqual(buildExternalEndpointGroups({}), new Map());
  });
})();

// ── institution_scope ──
await (async () => {
  test('external successor is retained as evidence, never promoted to a subordinate', () => {
    const d={orgs:[{id:1,scopeRole:'root'},{id:2,scopeRole:'descendant'},{id:3,scopeRole:'related'}],staff:[{org:2},{org:3}],links:[{source:1,target:3}],relationEvidence:{R1:{quotation:'职事并入'}}};
    const before=JSON.stringify(d), p=projectInstitutionScope(d);
    assert.deepEqual(p.orgs.map(o=>o.id),[1,2]);assert.equal(p.externalOrgs[0].id,3);
    assert.equal(p.allOrgs,d.orgs);assert.equal(p.links,d.links);assert.equal(p.relationEvidence,d.relationEvidence);
    assert.deepEqual(p.staff,[{org:2}]);assert.equal(JSON.stringify(d),before);
    assert.deepEqual(projectInstitutionScope(p),p);
  });

  test('legacy membership and deeply nested descendants remain unchanged',()=>{
    const d={orgs:[{id:1},{id:2,scopeRole:'descendant',hierarchyDepth:9}],staff:[]};
    assert.deepEqual(projectInstitutionScope(d).orgs,d.orgs);
  });

  test('dated records outside the requested window survive without fabricated strips',()=>{
    const omitted={id:2,intervals:[],displayOmission:{status:'outside_range'}};
    const d={orgs:[{id:1,scopeRole:'root'},omitted],staff:[{org:1,displayOmission:{status:'outside_range'},intervals:[]}]};
    const p=projectInstitutionScope(d);assert.equal(p.orgs.length,1);assert.equal(p.staff.length,0);
    assert.equal(p.omittedOrgs[0],omitted);assert.equal(p.allStaff.length,1);
  });

  test('parallel external parent changes do not split a continuous in-scope strip',()=>{
    const original=[{start:960,end:994,parents:[406,608],exit:null},{start:994,end:997,parents:[410,608],exit:null},{start:997,end:1014,parents:[406,608],exit:null},{start:1014,end:1070,parents:[539,608],exit:{kind:'移出'}}];
    const d={orgs:[{id:608,scopeRole:'root',intervals:[]},{id:3273,scopeRole:'descendant',intervals:original}],staff:[]};
    const p=projectInstitutionScope(d),o=p.orgs[1];
    assert.deepEqual(o.intervals.map(i=>[i.start,i.end]),[[960,1070]]);
    assert.deepEqual(o.intervals[0].parents,[608]);assert.equal(o.intervals[0].sourceSegments.length,4);
    assert.equal(o.intervals[0].exit.kind,'移出');assert.equal(o.affiliationSegments,original);assert.equal(original[0].end,994);
    assert.deepEqual(projectInstitutionScope(p),p);
  });

  test('in-scope reparenting, gaps, lifecycle boundaries, and display-only periods remain separate',()=>{
    const base={id:2,scopeRole:'descendant',intervals:[{start:960,end:994,parents:[1]},{start:994,end:997,parents:[1]}]};
    for(const change of [o=>o.intervals[1].parents=[3],o=>o.intervals[1].start=995,o=>o.events=[{moment:994,type:'restore'}],o=>o.intervals[0].displayOnly=true,o=>o.intervals[0].exit={kind:'撤'}]){
      const o=structuredClone(base);change(o);
      const d={orgs:[{id:1},{id:3},o],staff:[]};assert.equal(projectInstitutionScope(d).orgs[2].intervals.length,2);
    }
  });

  const span = (start, end, parents = []) => ({start, end, parents});

  const org = (id, scopeRole, intervals) => ({id, title:'机构'+id, scopeRole, intervals});

  const evolution = (source, target, at, kind = 'merge') => ({id:source*100+target,source,target,kind,
    moment:at,sourceMoment:at,targetMoment:at,temporalStatus:'exact',
    classification:{kind,status:'structured'},quotation:'原文记载合并承接'});

  function successionFixture() {
    return {roots:[610],orgs:[org(610,'root',[span(992+11/13,994)]),org(609,'related',[span(994,1080)]),org(3433,'related',[])],
      staff:[{org:609,title:'后继编制'}],links:[evolution(610,609,994),evolution(610,3433,1079)]};
  }

  test('root continuation includes a documented successor but never extends an unknown or late endpoint',()=>{
    const d=successionFixture(),before=JSON.stringify(d),p=projectInstitutionScope(d);
    assert.deepEqual(p.orgs.map(o=>o.id),[610,609]);
    assert.deepEqual(p.rootHistoryIds,[610,609]);
    assert.equal(p.orgs[1].scopeRole,'related');
    assert.deepEqual(p.externalOrgs.map(o=>o.id),[3433]);
    assert.deepEqual(p.staff,d.staff);assert.equal(p.allLinks,d.links);
    assert.equal(JSON.stringify(d),before);
    assert.deepEqual(projectInstitutionScope(p),p);
  });

  test('successor traversal is transitive, order-independent, and uses allLinks after renderer filtering',()=>{
    const d={roots:[1],orgs:[org(1,'root',[span(960,970)]),org(2,'related',[span(970,980)]),org(3,'related',[span(980,990)])],
      links:[],allLinks:[evolution(2,3,980,'rename'),evolution(1,2,970,'reorganize')]};
    const p=projectInstitutionScope(d);
    assert.deepEqual(p.rootHistoryIds,[1,2,3]);assert.equal(p.externalOrgs.length,0);
    assert.equal(p.allLinks,d.allLinks);
  });

  test('affiliation, duty transfer, unsupported classification and conflicting endpoint dates cannot add successors',()=>{
    for(const mutate of [
      d=>d.links[0]=evolution(610,609,994,'affiliation_change'),
      d=>d.links[0]=evolution(610,609,994,'duty_transfer'),
      d=>d.links[0].classification.status='unclassified',
      d=>d.links[0].targetMoment=995,
      d=>d.orgs[1].intervals[0].start=995,
      d=>d.orgs[1].intervals[0].displayOnly=true,
      d=>d.orgs[0].intervals[0].displayOnly=true,
      d=>d.orgs[0].intervals.push(span(994,1000)),
    ]){
      const d=successionFixture();mutate(d);
      assert.deepEqual(projectInstitutionScope(d).rootHistoryIds,[610]);
    }
  });

  test('real descendants remain while successor membership does not create external parent edges',()=>{
    const d=successionFixture();
    d.orgs.push(org(4,'descendant',[span(992,994,[610,609])]));
    const p=projectInstitutionScope(d);
    assert.deepEqual(p.orgs.map(o=>o.id),[610,609,4]);
    assert.deepEqual(p.orgs.find(o=>o.id===4).intervals[0].parents,[610]);
    assert.deepEqual(p.rootHistoryIds,[610,609]);
  });

  test('split permits multiple real successor branches without naming or ID special cases',()=>{
    const d={meta:{case:{rootIds:[8]}},orgs:[org(8,'root',[span(960,970)]),org(9,'related',[span(970,980)]),org(10,'related',[span(970,990)])],
      links:[evolution(8,9,970,'split'),evolution(8,10,970,'split')]};
    assert.deepEqual(projectInstitutionScope(d).rootHistoryIds,[8,9,10]);
  });

  test('上级只是改名时下级前后相接的各段合成一段，改隶到别的机构仍断开', () => {
    const span = (start, end, parent) => ({ start, end, parents: [parent] });
    const d = { meta: { case: { rootIds: [1], rootIdentityIds: [1, 2] } }, links: [], orgs: [
      { id: 1, scopeRole: 'root', intervals: [span(960, 993, 0), span(995, 1082, 0)], events: [] },
      { id: 2, scopeRole: 'root', intervals: [span(993, 995, 0)], events: [] },
      { id: 3, scopeRole: 'descendant', title: '甲', events: [], intervals: [span(960, 993, 1), span(993, 995, 2), span(995, 1082, 1)] },
      { id: 4, scopeRole: 'descendant', title: '乙', events: [], intervals: [span(960, 1000, 1), span(1000, 1082, 5)] },
      { id: 5, scopeRole: 'descendant', title: '丙', events: [], intervals: [span(960, 1082, 1)] },
    ] };
    const orgs = new Map(projectInstitutionScope(d).orgs.map(org => [org.id, org]));
    assert.deepEqual(orgs.get(3).intervals.map(i => [i.start, i.end]), [[960, 1082]]);
    assert.deepEqual(orgs.get(4).intervals.map(i => [i.start, i.end]), [[960, 1000], [1000, 1082]]);
  });
})();

// ── lifespan_evidence ──
await (async () => {
  test('a bounded early-period record does not attest founding or abolition', () => {
   const lifespan=lifespanEvidence([{id:1,time:'宋初',year_start:960,time_type:'bounded',event:'沿置',lifecycle_effect:'preserve'}]);
   assert.equal(lifespan.startKnown,false); assert.equal(lifespan.uncertain,true);
   assert.equal(lifespanTitle({title:'某院',lifespan}),'某院（宋初有记载；起止未载）');
  });

  test('an exact ordinary record is not a founding either', () => {
   assert.equal(lifespanEvidence([{id:2,time:'某年',time_type:'exact',lifecycle_effect:'preserve'}]).uncertain,true);
  });

  test('explicit activation and deactivation retain their evidence', () => {
   const e=lifespanEvidence([{id:3,time:'某年',lifecycle_effect:'activate'}, {id:4,time:'次年',lifecycle_effect:'deactivate'}]);
   assert.equal(e.uncertain,false);assert.deepEqual(e.startEvidenceIds,[3]);assert.deepEqual(e.endEvidenceIds,[4]);
  });

  test('inferred activation cannot be promoted to a known founding', () => {
   assert.equal(lifespanEvidence([{id:5,event:'据CBDB推定',lifecycle_effect:'activate'}]).startKnown,false);
  });

  test('dated ordinary records remain visible despite unknown lifespan and legacy flags', () => {
   assert.equal(hasLocatedRecord({undated:true,unattestedStart:true,lifespan:{uncertain:true},
     events:[{moment:1010,time:'某年',type:'record',timeBasis:{status:'exact'}}]}),true);
  });

  test('bounded records remain locatable even without precise month and day', () => {
   assert.equal(hasLocatedRecord({events:[{moment:960,time:'宋初（未载具体年月）',timeBasis:{status:'anchored'}}]}),true);
  });

  test('unknown records do not borrow dates from intervals or parent endpoints', () => {
   assert.equal(hasLocatedRecord({events:[{moment:null,time:'未知'}],intervals:[{start:960,end:1080}],
   affiliationRecords:[{sourceMoment:960,targetMoment:null}]}),false);
   assert.equal(hasLocatedRecord({events:[{moment:960,timeBasis:{status:'undated'}}]}),false);
   assert.equal(hasLocatedRecord({events:[{moment:960,sourceTime:{time_type:'unresolved'}}]}),false);
  });

  test('child endpoint dates are valid compatibility evidence, unlike parent-only dates', () => {
   assert.equal(hasLocatedRecord({events:[],affiliationRecords:[{sourceMoment:null,targetMoment:1000,
   targetTime:{time_type:'exact'}}]}),true);
  });
})();

// ── reassignment_split ──
await (async () => {
  const span = (start, end, parents = []) => ({ start, end, parents });

  const org = (id, title, intervals, events = []) => ({ id, title, intervals, events });

  const root = org(1, '根', [span(0, 100)]);

  const frame = org(2, '上级', [span(10, 90, [1])]);

  test('离开图内上级的框、改隶根机构：改隶前拆成显示分身，写明去向', () => {
    const child = org(3, '下级', [span(20, 40, [2]), span(40, 80, [1])], [{ moment: 20 }, { moment: 40 }]);
    const { orgs } = splitReassignedSegments({ orgs: [root, frame, child] }, [1]);
    const pieces = orgs.filter(entry => entry.title === '下级');
    assert.equal(pieces.length, 2);
    const [stub, rest] = pieces;
    assert.equal(stub.displayOf, 3);
    assert.deepEqual(stub.intervals.map(s => [s.start, s.end]), [[20, 40]]);
    assert.deepEqual(stub.intervals[0].exit.to, [{ id: 1, title: '根' }]);
    assert.deepEqual(stub.events.map(e => e.moment), [20]);
    assert.equal(rest.id, 3);
    assert.deepEqual(rest.intervals.map(s => [s.start, s.end]), [[40, 80]]);
    // 本机构的记载保持完整
    assert.deepEqual(rest.events.map(e => e.moment), [20, 40]);
  });

  test('只是加挂新上级、原框照旧的不拆；去向只写新挂的上级', () => {
    const added = org(4, '加挂', [span(20, 40, [1]), span(40, 80, [1, 2])]);
    assert.equal(splitReassignedSegments({ orgs: [root, frame, added] }, [1]).orgs.filter(e => e.title === '加挂').length, 1);
    const other = org(5, '另一上级', [span(10, 90, [1])]);
    const moved = org(6, '转隶', [span(20, 40, [1, 2]), span(40, 80, [1, 5])]);
    const stub = splitReassignedSegments({ orgs: [root, frame, other, moved] }, [1]).orgs.find(e => e.displayOf === 6);
    assert.deepEqual(stub.intervals.at(-1).exit.to, [{ id: 5, title: '另一上级' }]);
  });

  test('中间断开（撤后复置）与根机构本身都不拆', () => {
    const revived = org(7, '复置', [span(20, 30, [2]), span(50, 80, [1])]);
    const result = splitReassignedSegments({ orgs: [root, frame, revived] }, [1]).orgs;
    assert.equal(result.filter(e => e.title === '复置').length, 1);
    assert.equal(result.filter(e => e.title === '根').length, 1);
  });
})();

// ── relation_adapter ──
await (async () => {
  const org = (id, start, end, extra = {}) => ({ id, intervals: [{ start, end, ...extra }] });

  const link = (extra = {}) => ({ id: 1, source: 1, target: 2, kind: 'rename', moment: 1082,
    sourceMoment: 1082, targetMoment: 1100.4, classification: { status: 'evidence_supported' }, ...extra });

  const evidence = (extra = {}) => ({ sourcePoint: { id: 10, event_type: 'record', time_type: 'bounded' },
    targetPoint: { id: 11, event_type: 'rename', time_type: 'exact', time: '元符三年五月' }, ...extra });

  const data = (l = link(), e = evidence(), orgs = [org(1, 1082, 1100.4), org(2, 1100.4, 1129)]) => ({
    orgs, links: [l], relationEvidence: { R1: e },
  });

  test('actual rename endpoint supersedes generic anchor; boundary is valid and raw records survive', () => {
    const d = data(); const before = JSON.stringify(d); const r = adaptRelationData(d);
    assert.equal(r.renderLinks[0].moment, 1100.4); assert.equal(r.renderLinks[0].displayResolution.pointId, 11);
    assert.equal(r.links, d.links); assert.equal(r.relationEvidence, d.relationEvidence);
    assert.equal(JSON.stringify(d), before); assert.deepEqual(adaptRelationData(r), r);
  });

  test('exact matching endpoint dates do not authorize snapping into a later interval', () => {
    const d = data(link({kind: 'merge', sourceMoment: 1079, targetMoment: 1079}), evidence({
      sourcePoint: {event_type: 'merge', time_type: 'exact'}, targetPoint: {event_type: 'record', time_type: 'exact'},
    }));
    const r = adaptRelationData(d); assert.equal(r.renderLinks.length, 0);
    assert.equal(r.relationDisplayDiagnostics[0].moment, 1079);
    assert.equal(r.relationDisplayDiagnostics[0].status, 'outside_display_intervals');
  });

  test('conflicting change dates and uncertain dates are not rendered', () => {
    assert.equal(resolveRelationMoment(link(), evidence({ sourcePoint: { event_type: 'rename', time_type: 'exact' }})).status, 'conflicting_dates');
    for (const status of ['bounded','range','undated','unresolved']) {
      assert.equal(adaptRelationData(data(link(), evidence({targetPoint: {event_type: 'rename',time_type: status}}))).renderLinks.length, 0);
    }
  });

  test('display-only and missing endpoint intervals cannot anchor relations', () => {
    for (const orgs of [[org(1,1082,1101,{displayOnly:true}),org(2,1100,1129)], [org(1,1082,1101)]]) {
      const r=adaptRelationData(data(link(),evidence(),orgs)); assert.equal(r.renderLinks.length,0);
    }
  });

  test('multiple branches and same-entity links retain identities', () => {
    const d=data();d.orgs.push(org(3,1100.4,1129));d.links.push(link({id:2,target:3}),link({id:3,source:2,target:2}));
    d.relationEvidence.R2=evidence();d.relationEvidence.R3=evidence();
    assert.deepEqual(adaptRelationData(d).renderLinks.map(x=>x.id),[1,2,3]);
  });

  test('legacy date needs a matching cited endpoint event', () => {
    const d={orgs:[org(1,1082,1100.4),org(2,1100.4,1129)],links:[{id:1,source:1,target:2,kind:'rename',moment:1100.4}]};
    assert.equal(adaptRelationData(d).renderLinks.length,0);
    d.orgs[1].events=[{id:11,moment:1100.4,type:'rename',quotes:[{quotation:'改名'}]}];
    assert.equal(adaptRelationData(d).renderLinks.length,1);
  });

  test('relationship evidence binding distinguishes successive renames (R5537)', () => {
    const l = link({ sourceMoment: 1185.092548076923, targetMoment: 1190.7716346153845,
      classification: { status: 'evidence_supported', evidenceIds: ['R5537', 'T6492'] } });
    const e = evidence({ sourcePoint: {id:6489,event_type:'rename',time_type:'exact',year_start:1185,month:1,day:13},
      targetPoint: {id:6492,event_type:'rename',time_type:'exact',year_start:1190,month:10,day:2,time:'绍熙元年十月二日'} });
    assert.equal(resolveRelationMoment(l,e).moment,l.targetMoment);
    assert.equal(resolveRelationMoment(l,e).pointId,6492);
    // If both dates actually support the same relationship, the contradiction survives.
    l.classification.evidenceIds.push('T6489');
    assert.equal(resolveRelationMoment(l,e).status,'conflicting_dates');
  });

  test('year-only and exact month/day evidence are compatible; choose actual finer record (R4789)', () => {
    const l=link({kind:'incorporate',sourceMoment:1129.3233173076924,targetMoment:1129,
      classification:{status:'evidence_supported',evidenceIds:['R4789','T5603','T5604']}});
    const e=evidence({sourcePoint:{id:5603,event_type:'incorporate',time_type:'exact',year_start:1129,month:4,day:13},
      targetPoint:{id:5604,event_type:'incorporate',time_type:'exact',year_start:1129,month:null,day:null}});
    assert.equal(resolveRelationMoment(l,e).moment,l.sourceMoment);
    // Same year does not excuse genuinely different known months or leap-month status.
    e.targetPoint.month=5;l.targetMoment=1129.4;
    assert.equal(resolveRelationMoment(l,e).status,'conflicting_dates');
    e.targetPoint.month=4;e.targetPoint.is_leap_month=1;
    assert.equal(resolveRelationMoment(l,e).status,'conflicting_dates');
  });

  test('structured relationship types are accepted but do not bypass date or interval checks', () => {
    const l=link({classification:{status:'structured',kind:'rename'}});
    assert.equal(adaptRelationData(data(l)).renderLinks.length,1);
    assert.equal(adaptRelationData(data(l,evidence({targetPoint:{event_type:'rename',time_type:'bounded'}}))).renderLinks.length,0);
    assert.equal(adaptRelationData(data(l,evidence(),[org(1,960,1000),org(2,1100.4,1129)])).renderLinks.length,0);
  });

  test('bound uncertain event cannot fall back to a different exact event', () => {
    const l=link({classification:{status:'evidence_supported',evidenceIds:['R1','T10']}});
    assert.equal(resolveRelationMoment(l,evidence()).status,'unresolved_date');
  });

  test('missing bound endpoint cannot silently use another endpoint date', () => {
    const l=link({classification:{status:'evidence_supported',evidenceIds:['R1','T999']}});
    assert.equal(resolveRelationMoment(l,evidence()).status,'unresolved_date');
  });
})();

// ── relation_inference ──
await (async () => {
  const org = (id, title, events = []) => ({ id, title, intervals: [], events });

  const ev = (moment, effect, type = 'record') => ({ moment, effect, type });

  test('连到统称的关系按统称与实例的对应展开到图中各实例', () => {
    const data = { orgs: [org(1, '甲院'), org(2, '乙院'), org(3, '左院')],
      links: [{ id: 9, source: 99, sourceTitle: '诸院', target: 3, targetTitle: '左院', moment: 10, kind: 'reorganize' }] };
    const { links } = expandCollectiveLinks(data, { 诸院: ['甲院', '乙院', '不在图中'] });
    assert.deepEqual(links.map((link) => [link.source, link.target, link.evidenceKey]), [[1, 3, 'R9'], [2, 3, 'R9']]);
  });

  test('只记作“记载”的演变按两端存废判定：几处并入一处为合并，一处分成几处为分出，几处改成几处为改置', () => {
    const orgs = [org(1, 'A', [ev(10, 'deactivate')]), org(2, 'B', [ev(10, 'deactivate')]), org(3, 'C', [ev(10, 'activate'), ev(20, 'deactivate')]),
      org(4, 'D', [ev(20, 'activate')]), org(5, 'E', [ev(20, 'activate')])];
    const links = [
      { id: 1, source: 1, target: 3, moment: 10, kind: 'record' }, { id: 2, source: 2, target: 3, moment: 10, kind: 'record' },
      { id: 3, source: 3, target: 4, moment: 20, kind: 'record' }, { id: 4, source: 3, target: 5, moment: 20, kind: 'record' },
    ];
    const kinds = inferLifecycleKinds({ orgs, links }).links.map((link) => [link.id, link.kind, link.inferredKind]);
    assert.deepEqual(kinds, [[1, 'merge', true], [2, 'merge', true], [3, 'split', true], [4, 'split', true]]);
    const many = inferLifecycleKinds({ orgs: [org(1, 'A', [ev(5, 'deactivate')]), org(2, 'B', [ev(5, 'deactivate')]),
      org(3, 'C', [ev(5, 'activate')]), org(4, 'D', [ev(5, 'activate')])],
      links: [1, 2].flatMap((s) => [3, 4].map((t) => ({ id: `${s}${t}`, source: s, target: t, moment: 5, kind: 'record' }))) });
    assert.ok(many.links.every((link) => link.kind === 'reorganize'));
  });

  test('两端没有同刻存废的不判定；写明类型的不改；据他书推定的时间标为推定', () => {
    const orgs = [org(1, 'A', [ev(10, 'preserve')]), org(2, 'B', [ev(10, 'activate')])];
    const result = inferLifecycleKinds({ orgs, links: [
      { id: 1, source: 1, target: 2, moment: 10, kind: 'record' },
      { id: 2, source: 1, target: 2, moment: 10, kind: 'split', event: '复分（复分时间辞典未载，据 CBDB 任官记录定在前后）' },
    ] }).links;
    assert.equal(result[0].kind, 'record');
    assert.equal(result[0].inferredKind, undefined);
    assert.equal(result[1].kind, 'split');
    assert.equal(result[1].inferredTime, true);
  });
})();

// ── relation_candidates ──
await (async () => {
  test('institution candidate scope includes all model descendants and staff, not external caches', () => {
   const data={orgs:[{id:1},{id:2,collapsed:true},{id:'split:2',displayOf:2}],staff:[{org:2,official:3}],allOrgs:[{id:99}],allStaff:[{official:100}],externalOrgs:[{id:101}]};
   assert.deepEqual(institutionRelationCandidates(data),[1,2,3]);
  });

  test('coarse scope comes from model rows and event endpoints including undated records', () => {
   const model={focus:{id:1},lanes:[{rows:[{entityId:2},{entityId:3}]}],records:[{entityId:1,source:{id:1},target:{id:4}},{contract:{entity_id:5,source_entity_id:5,target_entity_id:6}},{inheritedFrom:{id:7}}]};
   assert.deepEqual(timelineRelationCandidates(model),[1,2,3,4,5,6,7]);
  });

  test('new graph scope replaces previous scope and empty graphs have no candidates', () => {
   assert.deepEqual(institutionRelationCandidates({orgs:[{id:8}],staff:[]}),[8]);
   assert.deepEqual(institutionRelationCandidates(null),[]);
   assert.deepEqual(timelineRelationCandidates({focus:null,lanes:[],records:[]}),[]);
  });
})();
