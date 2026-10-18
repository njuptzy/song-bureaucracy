import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutComposition, orderedHorizontalStrip } from './composition_layout.js';

const node = (id, quota, children = []) => ({
  id, title: `机构${id}`, staff: quota === undefined ? [] : [{ staff_quota: quota }],
  staffText: `编制${quota}`, staffItems: [], children,
});
const options = { strictQuota: true, origin: { x: 7, y: 11 }, maxWidth: 600, maxHeight: 400 };
const model = () => ({ focus: { id: 1, title: '焦点机构' }, selfColumn: node(1, 10),
  sections: [node(2, 20, [node(3, 5, [node(4, 15)])]), node(5, 50)] });
const area = (rect) => rect.width * rect.height;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test('严格面积：焦点、直属、各层下属的每一员额占同样面积', () => {
  const layout = layoutComposition(model(), options);
  assert.equal(layout.totalKnown, 100);
  for (const item of layout.items) near(area(item.labelRect), item.ownQuota * 2400);
  near(area(layout.blocks[0].rect), 40 * 2400);
  near(area(layout.blocks[0].items[0].rect), 20 * 2400);
  near(layout.items.reduce((sum, item) => sum + area(item.labelRect), 0), 600 * 400);
});

test('长文字、小人数均不改变几何，不受原稿最小尺寸影响', () => {
  const original = model();
  original.sections.push(node(6, 1));
  const short = layoutComposition(original, options);
  const verbose = structuredClone(original);
  const change = (source) => {
    source.title = '长机构名称'.repeat(100);
    source.staffText = '详细编制文字'.repeat(1000);
    source.children?.forEach(change);
  };
  change(verbose.selfColumn);
  verbose.sections.forEach(change);
  const long = layoutComposition(verbose, options);
  assert.deepEqual(long.items.map((item) => item.labelRect), short.items.map((item) => item.labelRect));
  near(area(long.items.at(-1).labelRect), 240000 / 101);
});

test('未载、区间、约数不虚构面积，混合机构保留缺失信息', () => {
  const source = model();
  source.selfColumn = node(1, undefined);
  source.sections = [node(2, '2-5'), node(3, '约十人'), node(4, undefined), node(5, '10人')];
  source.sections[3].staff.push({ staff_quota: '未详' });
  const layout = layoutComposition(source, options);
  assert.equal(layout.totalKnown, 10);
  assert.equal(layout.focusLabel.labelRect.width, 0);
  assert.deepEqual(layout.blocks.map((block) => block.id), [5]);
  near(area(layout.blocks[0].label.labelRect), 240000);
  assert.equal(layout.blocks[0].label.quotaPartial, true);
  assert.equal(layout.excluded.length, 5);
});

test('直属员额为零的父机构继续包含下属，全部未知返回空态', () => {
  const source = { focus: { id: 1 }, selfColumn: node(1, 0), sections: [node(2, 0, [node(3, 7)])] };
  const layout = layoutComposition(source, options);
  assert.equal(layout.blocks[0].label.labelRect.width, 0);
  near(area(layout.blocks[0].items[0].rect), 240000);
  source.sections = [node(2, undefined)];
  const empty = layoutComposition(source, options);
  assert.equal(empty.emptyQuota, true);
  assert.equal(empty.totalKnown, 0);
  assert.deepEqual(empty.blocks, []);
});

test('顺序及分行继续使用原有有序横条算法', () => {
  const source = { focus: { id: 1 }, selfColumn: node(1, 0), sections: [1, 8, 3, 20, 2].map((q, i) => node(i + 2, q)) };
  const layout = layoutComposition(source, options);
  const expected = orderedHorizontalStrip(source.sections, layout.parentRect, {
    weightOf: (source) => source.staff[0].staff_quota,
  });
  assert.deepEqual(layout.blocks.map((block) => block.id), source.sections.map((source) => source.id));
  assert.deepEqual(layout.blocks.map((block) => block.rect), expected);
});


test('阿拉伯数字及汉字数词带单位都作为确数，零员额不标为未知', () => {
  const source = { focus: { id: 1 }, selfColumn: node(1, '零人'),
    sections: ['3人', '二员', '十二', '0名'].map((q, i) => node(i + 2, q)) };
  const layout = layoutComposition(source, options);
  assert.equal(layout.totalKnown, 17);
  assert.deepEqual(layout.excluded, []);
  for (const item of layout.items) near(area(item.labelRect), item.ownQuota * 240000 / 17);
});


test('非整数及超出安全整数的员额不计面积，缺失项保留官职名', () => {
  const owner = node(1, '1.5');
  owner.staff.push({ staff_quota: '9007199254740992' });
  owner.staffItems = [{ title: '主事' }, { title: '令史' }];
  const layout = layoutComposition({ focus: { id: 1 }, selfColumn: owner, sections: [] }, options);
  assert.equal(layout.totalKnown, 0);
  assert.equal(layout.emptyQuota, true);
  assert.deepEqual(layout.excluded.map((item) => item.officialTitle), ['主事', '令史']);
});


test('横排保留原有层级固定字号', () => {
  const layout = layoutComposition(model(), options);
  assert.equal(layout.focusLabel.fontSize, 32);
  assert.equal(layout.blocks[0].label.fontSize, 18);
  assert.equal(layout.blocks[0].items[0].fontSize, 14);
  assert.equal(layout.blocks[0].items[0].children[0].fontSize, 12);
});
