import test from 'node:test';
import assert from 'node:assert/strict';
import { bundleRelations, canShareSuccessionRow, layoutParentOf, parentIdsAt, createDepartmentResolver } from './relation_geometry.js';
import fs from 'node:fs';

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

test('跨期直属与部属、跨部归属都不能把整条历史嵌入某一部', () => {
  const span = (start, end, parents) => ({start, end, parents});
  const orgs = [
    {id: 1, title: '根', intervals: [span(0, 100, [])]},
    {id: 2, title: '甲部', intervals: [span(0, 100, [1])]},
    {id: 3, title: '乙部', intervals: [span(0, 100, [1])]},
    {id: 4, title: '中间机构', intervals: [span(0, 40, [2]), span(40, 100, [3])]},
    {id: 5, title: '直属转部属', intervals: [span(0, 40, [1]), span(40, 100, [2])]},
    {id: 6, title: '跨部下级', intervals: [span(0, 100, [4])]},
    {id: 7, title: '后设下级', intervals: [span(50, 100, [4, 999])]},
    {id: 8, title: '同部换父', intervals: [span(50, 60, [3]), span(60, 100, [4])]},
    {id: 9, title: '循环', intervals: [span(0, 100, [9])]},
  ];
  const resolve = createDepartmentResolver(new Map(orgs.map((o) => [o.id, o])), ['甲部', '乙部'], ['根']);
  assert.equal(resolve(orgs[4]), null);
  assert.equal(resolve(orgs[5]), null);
  assert.equal(resolve(orgs[6]), '乙部');
  assert.equal(resolve(orgs[7]), '乙部');
  assert.equal(resolve(orgs[8]), null);
});

test('实际三司数据：只纠正在京斗秤务的全时期部门归类，不改其他123个对象的分组判定', () => {
  const data = JSON.parse(fs.readFileSync(new URL('./data.json', import.meta.url), 'utf8'));
  const byId = new Map(data.orgs.map((o) => [o.id, o]));
  const primary = ['盐铁', '度支', '户部'], roots = ['三司', '总计司'];
  const resolve = createDepartmentResolver(byId, primary, roots);
  const old = (org) => {
    const seen = new Set();
    for (let parent = layoutParentOf(org, byId); parent && !seen.has(parent.id); parent = layoutParentOf(parent, byId)) {
      seen.add(parent.id);
      if (roots.includes(parent.title)) return null;
      if (primary.includes(parent.title)) return parent.title;
    }
    return null;
  };
  const children = data.orgs.filter((o) => !primary.includes(o.title) && !roots.includes(o.title));
  assert.deepEqual(children.filter((o) => resolve(o) !== old(o)).map((o) => o.title), ['在京斗秤务']);
  assert.equal(resolve(data.orgs.find((o) => o.title === '在京斗秤务')), null);
});
