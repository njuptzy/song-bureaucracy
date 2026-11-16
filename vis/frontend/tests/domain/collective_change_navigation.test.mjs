import assert from 'node:assert/strict';
import test from 'node:test';
import {buildMomentSnapshot, intraYearFraction} from '../../src/domain/snapshot.js';
import {intraYearStages, focusFacts, diffFocusFacts} from '../../src/domain/intra_year_stages.js';
import { focusChangeSteps } from '../../src/domain/focus_change_navigation.js';

function focusChangeSummary(data, focusId, moment, options) {
  const steps = focusChangeSteps(data, focusId, moment, options);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}


const march = 983 + intraYearFraction(3, false);
const march7 = 983 + intraYearFraction(3, false, 7);
function fixture() {
  return {
    entities: [1,2,3,9].map(id => ({id, title: `机构${id}`, type:'机构'})),
    timepoints: Object.fromEntries([1,2,3,9].map(id => [id, [{id:id*10, entity_id:id,
      time_type:'exact',year_start:960,year_end:960,event:'设置',lifecycle_effect:'activate'}]])),
    hierarchyEdges: [{parent:1,child:2,periods:[{start:960,end:1127}]}],
    staffEdges: [], evolutionEdges: [],
    collectiveInstanceEdges: [{id:100,collective:9,instance:2,periods:[{start:983,end:993}],
      states:[{id:100,effective_year:march,effective_moment:march}]}],
  };
}

test('统称记录独立生效不触发年内阶段、变化计数或前后跳转，原始分组关系保留', () => {
  const data=fixture();
  const before=buildMomentSnapshot(data,983);
  const after=buildMomentSnapshot(data,march);
  assert.deepEqual(after.relationEvents,[]);
  assert.deepEqual(after.hierarchyEdges,before.hierarchyEdges);
  assert.deepEqual(diffFocusFacts(focusFacts(before,1),focusFacts(after,1)).relationChanges,[]);
  assert.deepEqual(intraYearStages(data,983,1),[]);
  const summary=focusChangeSummary(data,1,983,{yearMin:983,yearMax:984});
  assert.ok(!summary.future);
  assert.ok(!focusChangeSummary(data,1,march,{yearMin:983,yearMax:984}).past);
  assert.equal(data.collectiveInstanceEdges.length,1);
});

test('跳过统称记录后仍定位三月七日的真实机构出现与关系事件', () => {
  const data=fixture();
  data.timepoints[3]=[{id:30,entity_id:3,time_type:'exact',year_start:983,year_end:983,
    month:3,day:7,month_text:'三月',day_text:'七日',event:'设置',lifecycle_effect:'activate'}];
  data.hierarchyEdges.push({parent:1,child:3,states:[{id:101,effective_year:march7,effective_moment:march7,
    object_timepoint_id:30}],periods:[{start:983,end:1127}]});
  data.evolutionEdges.push({id:102,source:2,target:3,states:[{id:102,effective_year:march7,effective_moment:march7,
    object_timepoint_id:30}],periods:[{start:983,end:983}]});
  const summary=focusChangeSummary(data,1,983,{yearMin:983,yearMax:984});
  assert.equal(summary.future.moment,march7);
  assert.ok(summary.future.changes.relationChanges.some(e=>e.relationType==='前后演变'));
  assert.ok(!intraYearStages(data,983,1).some(s=>s.moment===march));
});
