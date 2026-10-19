import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { buildModel } from './model.mjs';

const file = process.env.SONG_SPLITSTREAMS_DATA || new URL('./source.json', import.meta.url);
const integration = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
const interval = (start, end, parents = []) => ({ start, end, parents, startLabel: `${start} 年`, endLabel: `${end} 年` });
const fixture = { orgs: [
  { id: 406, title: '三司', intervals: [interval(960, 993.8), interval(994.9, 1082.4)], events: [
    { id: 789, moment: 983.2, event: '分置三使', type: 'staffing_change', effect: 'preserve' },
    { id: 790, moment: 993.4, event: '复置三司使', type: 'staffing_change', effect: 'preserve' },
    { id: 792, moment: 1003, event: '三部重合为三司', type: 'merge', effect: 'activate', quotes: [{ quotation: '至咸平六年重合为一司' }] },
  ] },
  { id: 410, title: '总计司', intervals: [interval(993.8, 994.9)], events: [] },
  { id: 407, title: '盐铁', intervals: [interval(960, 993.8, [406]), interval(994.9, 1082.4, [406])], events: [] },
  { id: 543, title: '盐铁勾院', intervals: [interval(960, 972, [407]), interval(994.9, 1003, [407])], events: [] },
  { id: 530, title: '常平案', intervals: [interval(1014, 1082, [407])], events: [] },
], links: [{ id: 628, source: 406, target: 410, moment: 993.8, kind: 'rename' }], staff: [] };

test('三司的长官调整不产生撤设，改名保持同一身份', () => {
  const model = buildModel(fixture);
  for (const year of [983, 993, 1003]) {
    const column = model.columns.filter(column => column.moment <= year + 0.5).at(-1);
    assert.ok(column.nodes.some(node => node.id === 406));
  }
  assert.equal(model.columns.find(column => column.moment === 993.8).nodes.find(node => node.id === 406).title, '总计司');
  assert.equal(model.columns.find(column => column.moment === 994.9).nodes.find(node => node.id === 406).title, '三司');
  assert.equal(model.links[0].continuity, true);
  assert.equal(model.columns.at(-1).nodes.some(node => node.id === 406), false);
  assert.equal(model.columns.some(column => column.moment === 983.2 || column.moment === 993.4), false);
});

test('只使用当时父节点，勾院不是三司的伪直属', () => {
  const model = buildModel(fixture);
  assert.equal(model.columns[0].nodes.find(node => node.id === 543).parentId, 407);
  assert.equal(model.columns[0].nodes.find(node => node.id === 543).depth, 2);
  assert.equal(buildModel(fixture, { scope: 'all' }).columns.find(column => column.moment === 1014).nodes.find(node => node.id === 530).parentId, 407);
  assert.equal(model.nodes.some(node => node.id === 530), false);
});

test('原文和源事件分类保留，输入不被改写', () => {
  const before = JSON.stringify(fixture);
  const model = buildModel(fixture);
  assert.equal(JSON.stringify(fixture), before);
  const event = model.nodes.find(node => node.id === 406).events.find(event => event.id === 792);
  assert.equal(event.type, 'merge');
  assert.equal(event.effect, 'activate');
  assert.equal(event.displayType, 'staffing_change');
  assert.equal(event.quotes[0].quotation, '至咸平六年重合为一司');
});

test('图外上级和多父节点不得静默转换为三司直属', () => {
  const data = structuredClone(fixture);
  data.orgs.push({ id: 999, title: '外部机构', intervals: [interval(960, 1082, [800, 407])], events: [] });
  const node = buildModel(data, { scope: 'all' }).columns[0].nodes.find(node => node.id === 999);
  assert.equal(node.parentId, 407);
  assert.deepEqual(node.secondaryParents, [800]);
  data.orgs.at(-1).intervals[0].parents = [800];
  const external = buildModel(data, { scope: 'all' }).columns[0].nodes.find(node => node.id === 999);
  assert.equal(external.parentId, null);
  assert.equal(external.parentStatus, 'external');
});

test('最新 92 机构快照的校订语义', { skip: !integration }, () => {
  assert.equal(integration.orgs.length, 92);
  const model = buildModel(integration, { scope: 'all' });
  for (const id of [789, 790, 792]) {
    const event = model.nodes.find(node => node.id === 406).events.find(event => event.id === id);
    const column = model.columns.filter(column => column.moment <= event.moment).at(-1);
    assert.ok(column.nodes.some(node => node.id === 406));
  }
  assert.ok(model.columns.find(column => column.moment === 1014).nodes.some(node => node.id === 530 && node.parentId === 408));
  assert.ok(model.columns.find(column => column.isBeforeEnd).nodes.some(node => node.id === 406));
  assert.ok(!model.columns.find(column => column.isAfterEnd).nodes.some(node => node.id === 406));
  assert.equal(model.links.length, 70);
  const core = buildModel(integration);
  const first = core.columns[0];
  for (const [child, parent] of [[543, 407], [545, 408], [547, 409]]) assert.equal(first.nodes.find(node => node.id === child).parentId, parent);
  assert.equal(model.columns.filter(column => column.moment >= model.end).length, 1);
});

test('循环祖先的闭包和深度计算可终止，不生成循环嵌套', () => {
  const data = structuredClone(fixture);
  data.orgs.find(node => node.id === 407).intervals[0].parents = [543];
  const model = buildModel(data);
  assert.ok(model.warnings.some(message => message.includes('循环')));
  const nodes = new Map(model.columns[0].nodes.map(node => [node.id, node]));
  for (const node of nodes.values()) {
    const visited = new Set();
    let current = node;
    while (current) {
      assert.ok(!visited.has(current.id));
      visited.add(current.id);
      current = nodes.get(current.parentId);
    }
  }
});
