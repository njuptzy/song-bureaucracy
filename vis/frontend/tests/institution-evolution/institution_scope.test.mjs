import test from 'node:test';
import assert from 'node:assert/strict';
import { projectInstitutionScope } from '../../src/institution-evolution/institution_scope.js';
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
