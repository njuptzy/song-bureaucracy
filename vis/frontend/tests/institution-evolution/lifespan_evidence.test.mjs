import test from 'node:test';
import assert from 'node:assert/strict';
import { lifespanEvidence, lifespanTitle, hasLocatedRecord } from '../../src/institution-evolution/lifespan_evidence.js';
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
