import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptRelationData, resolveRelationMoment } from '../../src/institution-evolution/relation_adapter.js';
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
