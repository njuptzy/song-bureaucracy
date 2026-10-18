import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCompositionQuotas } from './composition_quota.js';

const owner = (id, amounts = [], children = []) => ({
  id, title: `机构${id}`, staff: amounts.map((staff_quota, i) => ({ official: id * 100 + i, staff_quota })),
  staffItems: amounts.map((_, i) => ({ title: `官职${i}`, text: `原文${i}` })),
  staffText: '原始编制文字', children,
});
const modelOf = (self, sections = []) => ({ focus: { id: 1, title: '机构1' }, selfColumn: self, sections });

test('mixed missing amounts never add placeholder people and preserve original records', () => {
  const input = modelOf(owner(1, [10, null, '二至三人', '约5人', '0', '二十人']));
  const before = structuredClone(input);
  const result = prepareCompositionQuotas(input);
  assert.equal(result.totalKnown, 30);
  assert.equal(result.model.selfColumn.quotaSummary.missingCount, 3);
  assert.equal(result.model.selfColumn.quotaSummary.nonExactCount, 2);
  assert.equal(result.model.selfColumn.quotaSummary.knownCount, 3);
  assert.equal(result.unquantified.length, 1);
  assert.equal(result.unquantified[0].records.length, 6);
  assert.deepEqual(input, before);
  result.model.selfColumn.staff[0].staff_quota = 99;
  assert.equal(input.selfColumn.staff[0].staff_quota, 10);
});

test('pruned unknown branches stay in a nonquantitative list with their ancestry', () => {
  const unknown = owner(3, [], [owner(4, ['未知'])]);
  const result = prepareCompositionQuotas(modelOf(null, [unknown, owner(5, [7])]));
  assert.deepEqual(result.model.sections.map((item) => item.id), [5]);
  assert.deepEqual(result.unquantified.map((item) => item.id), [1, 3, 4]);
  assert.deepEqual(result.unquantified[2].path, ['机构1', '机构3', '机构4']);
  assert.equal(result.totalKnown, 7);
  assert.equal(result.model.selfColumn.quotaSummary.noStaff, true);
});

test('unknown parent retains known descendants and sections columns alias filtered children', () => {
  const parent = owner(2, [null], [owner(3, [8]), owner(4, [null])]);
  parent.columns = parent.children;
  const result = prepareCompositionQuotas(modelOf(owner(1, [2]), [parent]));
  assert.equal(result.totalKnown, 10);
  assert.equal(result.model.sections[0].totalKnown, 8);
  assert.deepEqual(result.model.sections[0].children.map((item) => item.id), [3]);
  assert.equal(result.model.sections[0].columns, result.model.sections[0].children);
  assert.deepEqual(result.unquantified.map((item) => item.id), [2, 4]);
});

test('exact Chinese counts and explicit zero accepted; ranges decimals prose rejected', () => {
  const result = prepareCompositionQuotas(modelOf(owner(1,
    ['零人', 0, '三十五人', '一百零二員', '一万零三人', '二〇人', '十', '12人', '1-2', '3.5', '各2人', '二三十人', '二三人', -2])));
  assert.equal(result.totalKnown, 10182);
  assert.equal(result.model.selfColumn.quotaSummary.missingCount, 6);
  assert.equal(result.model.selfColumn.quotaSummary.noStaff, false);
});

test('all absent and null inputs have no invented quantitative area', () => {
  const result = prepareCompositionQuotas(modelOf(null, [owner(2)]));
  assert.equal(result.totalKnown, 0);
  assert.deepEqual(result.model.sections, []);
  assert.equal(result.unquantified.length, 2);
  assert.deepEqual(prepareCompositionQuotas(null), { model: null, totalKnown: 0, unquantified: [] });
});


test('reactive Proxy inputs are copied without cloning errors or upstream mutation', () => {
  const input = modelOf(owner(1, [3]), [owner(2, [null])]);
  input.selfColumn.staff[0] = new Proxy(input.selfColumn.staff[0], {});
  input.sections[0] = new Proxy(input.sections[0], {});
  const result = prepareCompositionQuotas(new Proxy(input, {}));
  assert.equal(result.totalKnown, 3);
  assert.equal(result.unquantified[0].id, 2);
  result.model.selfColumn.staff[0].staff_quota = 90;
  result.unquantified[0].records[0].edge.staff_quota = 50;
  assert.equal(input.selfColumn.staff[0].staff_quota, 3);
  assert.equal(input.sections[0].staff[0].staff_quota, null);
});

test('explicit zero owners stay inspectable without being misclassified as missing', () => {
  const result = prepareCompositionQuotas(modelOf(owner(1, [2]), [owner(2, ['零人', 0])]));
  assert.equal(result.totalKnown, 2);
  assert.deepEqual(result.model.sections, []);
  assert.equal(result.unquantified.length, 1);
  const entry = result.unquantified[0];
  assert.equal(entry.id, 2);
  assert.equal(entry.summary.exactZero, true);
  assert.equal(entry.summary.missingCount, 0);
  assert.equal(entry.summary.noStaff, false);
  assert.deepEqual(entry.reasons, ['明确记载0人']);
  assert.equal(entry.records.length, 2);
});
