import assert from 'node:assert/strict';
import test from 'node:test';
import { hierarchyChangeHoverPayload } from '../../src/domain/hierarchy_hover.js';
function setup(overrides = {}) {
  const context = {
    singleSelectedYear: () => 1000, titleOf: id => `机构${id}`,
    stepReveal: { value: null }, currentSnapshot: { value: {} },
    nodeChangeTimeline: new Map(), hierarchyEdgesForView: () => [],
    stepRevealMarks: () => new Map(), observedEntityId: () => null,
    ...overrides,
  };
  context.hierarchyChangeHoverPayload = node => hierarchyChangeHoverPayload(node, {
    year: context.singleSelectedYear(), titleOf: context.titleOf,
    step: context.stepReveal.value, snapshot: context.currentSnapshot.value,
    timeline: context.nodeChangeTimeline, edges: context.hierarchyEdgesForView(),
    marks: context.stepRevealMarks(), observedId: context.observedEntityId(),
  });
  return context;
}
test('不依赖聚合或虚拟节点，年度悬停包含改隶去向及编制对象', () => {
  const ctx = setup({ nodeChangeTimeline: new Map([[1, [{ year: 1000,
    kinds: ['reparent', 'staffAdded'], parentsFrom: [2], parentsTo: [3], staffAdded: [4] }]]]) });
  const result = ctx.hierarchyChangeHoverPayload({ id: 1, title: '甲' });
  assert.deepEqual(Array.from(result.lines), ['改隶：机构2 → 机构3', '编制新增：机构4']);
});
test('改名不误写新设，截面消失不误写撤废', () => {
  const ctx = setup({ currentSnapshot: { value: { renamedFrom: new Map([[1, 2]]) } },
    nodeChangeTimeline: new Map([[1, [{ year: 1000, kinds: ['appear'] }]], [3, [{ year: 1000, kinds: ['disappear'] }]]]) });
  assert.equal(ctx.hierarchyChangeHoverPayload({ id: 1, title: '新名' }).lines[0], '改名：机构2 → 新名');
  assert.equal(ctx.hierarchyChangeHoverPayload({ id: 3 }).lines[0], '本年截面不再出现');
});
test('上级没有直接变化时仍显示下属分支变化，无变化机构不弹卡', () => {
  const ctx = setup({ hierarchyEdgesForView: () => [{ parent: 1, child: 2 }],
    nodeChangeTimeline: new Map([[2, [{ year: 1000, kinds: ['appear'] }]]]) });
  assert.match(ctx.hierarchyChangeHoverPayload({ id: 1 }).lines[0], /下属分支/);
  assert.equal(ctx.hierarchyChangeHoverPayload({ id: 9 }), null);
});
test('步进提示取本步变化，不混入同年其他变化', () => {
  const ctx = setup({ stepReveal: { value: { prefix: '五月 · 较上一段', changes: {
    reparented: [{ id: 1, from: [2], to: [3] }] } } },
    stepRevealMarks: () => new Map([[1, '改隶']]), observedEntityId: () => 99 });
  const result = ctx.hierarchyChangeHoverPayload({ id: 1 });
  assert.equal(result.when, '五月 · 较上一段');
  assert.deepEqual(Array.from(result.lines), ['改隶：机构2 → 机构3']);
});
