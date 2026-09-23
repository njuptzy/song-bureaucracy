import test from 'node:test';
import assert from 'node:assert/strict';
import {rememberRevisionForm,recalledRevisionForm,forgetRevisionForm} from './revision_form_cache.js';
import {timelineFieldValue} from './event_timeline.js';
test('unsaved forms survive record switches and reload, but not a changed database baseline',()=>{
 const map=new Map();const storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
 rememberRevisionForm(storage,'15956','old',{reason:'未保存',existingCitationIds:[10,11],eventForm:{staff_quota:2}});
 rememberRevisionForm(storage,'15954','another',{reason:'其他记录'});
 assert.equal(recalledRevisionForm(storage,'15956','old').reason,'未保存');
 assert.deepEqual(recalledRevisionForm(storage,'15956','old').existingCitationIds,[10,11]);
 assert.equal(recalledRevisionForm(storage,'15956','new'),null);
 forgetRevisionForm(storage,'15956');assert.equal(recalledRevisionForm(storage,'15956','old'),null);
 assert.equal(recalledRevisionForm(storage,'15954','another').reason,'其他记录');
});
test('review and diff values use the same Chinese labels',()=>{
 assert.equal(timelineFieldValue('staff_type','assignment'),'差遣官');
 assert.equal(timelineFieldValue('staff_type','unknown'),'性质未明');
 assert.equal(timelineFieldValue('event_type','observed'),'见存');
 assert.equal(timelineFieldValue('staff_quota',0),'0');
});
