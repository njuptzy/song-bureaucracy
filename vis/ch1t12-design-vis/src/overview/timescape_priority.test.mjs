import assert from 'node:assert/strict';
import test from 'node:test';
import { calibrateTimescapePriorities } from './timescape_priority.js';

const item = (key, type, priorityRaw, entityId = key) => ({key, type, priorityRaw, entityId});
const run = objects => {
  calibrateTimescapePriorities(objects, new Set(objects.filter(o => !o.undated).map(o => o.key)));
  return Object.fromEntries(objects.map(o => [o.key, o.priority]));
};

test('different evidence scales produce comparable leading institutions and offices', () => {
  const scores = run([item('i1','institution',0),item('i2','institution',.02),item('i3','institution',.2),
    item('s1','office',.34),item('s2','office',.67),item('s3','office',.84)]);
  assert.equal(scores.i3, scores.s3);
  assert.equal(scores.i3, 1);
  assert.equal(scores.i1, scores.s1);
  assert.ok(scores.i2 > scores.i1);
});

test('repeating an office in identical staffing pairs does not change other priorities', () => {
  const objects = [item('a','office',.3),item('b','clerk',.4),item('c','office',.8)];
  const before = run(structuredClone(objects));
  const after = run([...structuredClone(objects), ...Array.from({length:12},(_,i)=>item(`b${i}`,'clerk',.4,'b'))]);
  for (const key of ['a','b','c']) assert.ok(Math.abs(before[key]-after[key]) < 1e-12);
});

test('undated outliers do not distort visible scales; ties are not broken by input order', () => {
  const objects = [item('a','institution',0),item('b','institution',0),item('c','institution',1),
    {...item('future','institution',100),undated:true}];
  const scores = run(structuredClone(objects));
  assert.deepEqual(run(structuredClone(objects).reverse()), scores);
  assert.equal(scores.a, scores.b);
  assert.equal(scores.a, 0);
  assert.equal(scores.c, 1);
  assert.equal(scores.future, .5);
  assert.deepEqual(run([item('x','institution',0),item('y','institution',0)]), {x:.5,y:.5});
});
