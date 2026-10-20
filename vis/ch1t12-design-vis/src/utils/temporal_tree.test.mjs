import assert from 'node:assert/strict';
import { test } from 'node:test';
import loadHighs from 'highs';
import { buildTemporalTree, countCrossings, minimizeCrossings, solveWiggles, stackStep, totalWiggle, anchorOffset } from './temporal_tree.js';

const leaf = (id, group) => ({ id, group, children: [] });
const tree = { id: 'root', children: [leaf('a', 'g'), leaf('b', 'g'), leaf('c', 'g'), { id: 'p', group: 'h', children: [leaf('x'), leaf('y')] }] };
const life = { a: [0, 3], b: [0, 3], c: [0, 3], p: [0, 3], x: [0, 2], y: [1, 3], root: [0, 3] };
const isActive = (node, s) => s >= life[node.id][0] && s < life[node.id][1];
const headOf = (node, { active, hasChildren }) => (!active ? 0 : hasChildren ? 6 : 10);

const anchors = (tt) => tt.steps.map((_, s) => {
  const top = stackStep(tt, s);
  return new Map([...top].map(([id, y]) => [id, y + anchorOffset(tt.steps[s].nodes.get(id))]));
});

test('thickness sums children, gaps and slack', () => {
  const tt = buildTemporalTree({ root: tree, steps: 3, isActive, headOf, gap: 1, groupGap: 4, slack: 0.5 });
  const p0 = tt.steps[0].nodes.get('p');
  assert.equal(p0.alpha, 6 + 10 + 2 + 0.5 * 10);
  const p1 = tt.steps[1].nodes.get('p');
  assert.equal(p1.alpha, 6 + 20 + 3 + 0.5 * 20);
  assert.deepEqual(tt.steps[2].nodes.get('p').children, ['y']);
  assert.ok(tt.edges[0].some((edge) => edge.u === 'x' && edge.v === 'x'));
});

test('median heuristic removes crossings caused by a link, keeping group order', () => {
  // a 在第 1 时段之后并入 c：a 排在 c 旁边才不交叉
  const links = [{ source: 'a', target: 'c', step: 1 }];
  const lifeA = { ...life, a: [0, 2] };
  const tt = buildTemporalTree({ root: tree, steps: 3, isActive: (node, s) => s >= lifeA[node.id][0] && s < lifeA[node.id][1], headOf, links });
  // 人为制造交叉：第 1 时段 b 夹在 a 与 c 之间，同时 b 与 c 在第 2 时段次序颠倒
  tt.steps[2].nodes.get('root').children = ['c', 'b', 'p'];
  const before = countCrossings(tt, anchors(tt));
  const result = minimizeCrossings(tt);
  assert.ok(before > 0);
  assert.equal(result.crossings, 0);
  // 分组 h 的 p 始终在最后
  for (const step of tt.steps) assert.equal(step.nodes.get('root').children.at(-1), 'p');
});

test('locked groups keep their canonical order', () => {
  const tt = buildTemporalTree({ root: tree, steps: 3, isActive, headOf });
  tt.steps[1].nodes.get('root').children = ['c', 'b', 'a', 'p'];
  minimizeCrossings(tt, { canReorder: (_, group) => group !== 'g' });
  assert.deepEqual(tt.steps[1].nodes.get('root').children, ['c', 'b', 'a', 'p']);
});

test('wiggle program keeps nesting and straightens bands', async () => {
  const highs = await loadHighs();
  const tt = buildTemporalTree({ root: tree, steps: 3, isActive, headOf, gap: 1, slack: 0.3 });
  minimizeCrossings(tt);
  const tight = tt.steps.map((_, s) => stackStep(tt, s));
  const { tops, status } = solveWiggles(tt, highs);
  assert.equal(status, 'Optimal');
  assert.ok(totalWiggle(tt, tops) <= totalWiggle(tt, tight) + 1e-6);
  tt.steps.forEach((step, s) => {
    for (const rec of step.nodes.values()) {
      for (const child of rec.children) {
        const c = step.nodes.get(child);
        assert.ok(tops[s].get(child) >= tops[s].get(rec.id) + rec.head + 1 - 1e-6, `${child} below head of ${rec.id}`);
        assert.ok(tops[s].get(child) + c.alpha <= tops[s].get(rec.id) + rec.alpha - 1 + 1e-6, `${child} inside ${rec.id}`);
      }
    }
  });
  // a、b、c 三段始终在任，应完全拉直
  for (const id of ['a', 'b', 'c']) assert.ok(Math.abs(tops[0].get(id) - tops[2].get(id)) < 1e-6, id);
});

test('flexible thickness keeps nesting and lets parents reserve space instead of shifting siblings', async () => {
  const highs = await loadHighs();
  const tt = buildTemporalTree({ root: tree, steps: 3, isActive, headOf, gap: 1, border: 2, slack: 0 });
  minimizeCrossings(tt);
  const { tops, status } = solveWiggles(tt, highs, { flexible: true, spaceCost: 0.01 });
  assert.equal(status, 'Optimal');
  tt.steps.forEach((step, s) => {
    for (const rec of step.nodes.values()) {
      for (const child of rec.children) {
        const c = step.nodes.get(child);
        assert.ok(tops[s].get(child) >= tops[s].get(rec.id) + 2 - 1e-6);
        assert.ok(tops[s].get(child) + c.alpha <= tops[s].get(rec.id) + rec.alpha - 2 + 1e-6);
      }
    }
  });
  // p 的下级 x、y 先后出现：留空代价很低时 p 预先留位，a、b、c 与 p 的上下沿都不动
  for (const id of ['a', 'b', 'c', 'p']) {
    assert.ok(Math.abs(tops[0].get(id) - tops[2].get(id)) < 1e-6, id);
  }
});
