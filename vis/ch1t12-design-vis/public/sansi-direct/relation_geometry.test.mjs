import test from 'node:test';
import assert from 'node:assert/strict';
import { bundleRelations, canShareSuccessionRow, layoutParentOf, parentIdsAt } from './relation_geometry.js';

const link = (kind, attrs = {}) => ({ kind, semanticKind: kind, moment: 1000, x: 30, source: 1, target: 3, ...attrs });
test('确认的同刻合并保留每一个来源，分拆保留每一个去向', () => {
  const merges = bundleRelations([link('merge'), link('merge', {source: 2})]);
  assert.equal(merges.length, 1); assert.equal(merges[0].links.length, 2);
  const splits = bundleRelations([link('split'), link('split', {target: 4})]);
  assert.equal(splits.length, 1); assert.equal(splits[0].kind, 'split');
});
test('不同日期同像素、职责转移及未分类多入边均不伪装成一次合并', () => {
  assert.equal(bundleRelations([link('merge'), link('merge', {source: 2, moment: 1000.001})]).length, 2);
  for (const kind of ['unclassified', 'duty_transfer']) {
    assert.equal(bundleRelations([link(kind), link(kind, {source: 2})]).length, 2);
  }
});
test('两端不同日期不强行汇入同刻的合并线', () => {
  assert.equal(bundleRelations([link('merge', {sourceMoment: 999, targetMoment: 1000}),
    link('merge', {source: 2, sourceMoment: 998, targetMoment: 1000})]).length, 2);
});
test('长期排版父过滤图外上级，历史隶属按时刻查询', () => {
  const org = {id: 3, intervals: [{start: 960, end: 1000, parents: [99, 1]}, {start: 1000, end: 1082, parents: [2]}]};
  const byId = new Map([[1, {id: 1}], [2, {id: 2}]]);
  assert.equal(layoutParentOf(org, byId).id, 2);
  assert.deepEqual(parentIdsAt(org, 999), [99, 1]);
  assert.deepEqual(parentIdsAt(org, 1000), [2]);
});
test('相接区间本身不证明承接；明确关系也必须比较事发时的父集合', () => {
  const a = {intervals: [{start: 960, end: 1000, parents: [5]}]};
  const b = {intervals: [{start: 1000, end: 1002, parents: [5]}, {start: 1002, end: 1082, parents: [6]}]};
  assert.equal(canShareSuccessionRow(link('rename'), a, b), true);
  assert.equal(canShareSuccessionRow(link('unclassified'), a, b), false);
  assert.equal(canShareSuccessionRow(link('duty_transfer'), a, b), false);
  assert.equal(canShareSuccessionRow(link('rename', {moment: 999.9}), a, b), false);
  for (const temporalStatus of ['anchored', 'inferred', 'asynchronous', 'undated']) {
    assert.equal(canShareSuccessionRow(link('rename', {temporalStatus}), a, b), false);
  }
  assert.equal(canShareSuccessionRow(link('rename'), {intervals: [{...a.intervals[0], displayOnly: true}]}, b), false);
});
