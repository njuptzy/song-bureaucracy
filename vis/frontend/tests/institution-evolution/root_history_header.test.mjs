import assert from 'node:assert/strict';
import test from 'node:test';
import { rootNamePhases, rootEventMarkers } from '../../src/institution-evolution/root_history_header.js';

const renameA = 1112 + 9 / 13, renameB = 1120 + 11 / 13 + 9 / 416;
function fixture(selected = 892) {
  return { meta: { case: { start: 960, end: 1121, rootIds: [selected], rootIdentityIds: [selected, 892, 893, 894] },
    scope: { rootIdentityEvidence: [{ source: 892, target: 893, moment: renameA }, { source: 893, target: 894, moment: renameB }] } },
  orgs: [{ id: 892, title: '都堂' }, { id: 893, title: '公相厅' }, { id: 894, title: '都厅' }] };
}
const notes = [
  { moment: renameA, text: '改名公相厅', event: { time: '政和二年九月', type: 'rename' } },
  { moment: renameA, text: '由都堂改名', event: { time: '政和二年九月', type: 'rename' } },
  { moment: renameB, text: '改名都厅', event: { time: '宣和二年十一月九日', type: 'rename' } },
];
const markers = (phases, configured = false, entries = notes) => rootEventMarkers({ phases, notes: entries,
  configured, start: 960, end: 1121, endMoment: 1121, endText: '展示范围止' });

test('都堂根名称依精确改名证据分段，日期与后继入口顺序无关', () => {
  const expected = [
    { from: 960, to: renameA, name: '都堂', sub: '名称沿革' },
    { from: renameA, to: renameB, name: '公相厅', sub: '名称沿革' },
    { from: renameB, to: 1121, name: '都厅', sub: '名称沿革' },
  ];
  for (const id of [892, 893, 894]) assert.deepEqual(rootNamePhases(fixture(id)), expected);
  const reversed = fixture(); reversed.meta.scope.rootIdentityEvidence.reverse();
  assert.deepEqual(rootNamePhases(reversed), expected);
});

test('不从普通演变、未定年或矛盾的改名顺序推断阶段', () => {
  const data = fixture(); delete data.meta.scope.rootIdentityEvidence;
  assert.deepEqual(rootNamePhases(data), []);
  data.meta.scope.rootIdentityEvidence = [{ source: 892, target: 893, moment: null }];
  assert.deepEqual(rootNamePhases(data), []);
  data.meta.scope.rootIdentityEvidence = [{ source: 892, target: 893, moment: 1100 }, { source: 892, target: 894, moment: 1110 }];
  assert.deepEqual(rootNamePhases(data), []);
});

test('显示范围从改名后开始时使用当时名称，并保留显式复名', () => {
  const data = fixture(); data.meta.case.start = 1115;
  assert.equal(rootNamePhases(data)[0].name, '公相厅');
  data.meta.case.end = 1130;
  data.meta.scope.rootIdentityEvidence.push({ source: 894, target: 892, moment: 1127 });
  assert.equal(rootNamePhases(data).at(-1).name, '都堂');
});

test('根事件在真实年月位置，不收进起点；同一时刻双端证据合用标记', () => {
  const result = markers(rootNamePhases(fixture()));
  assert.equal(result.length, 2);
  assert.ok(result.every(item => item.notes.length > 0));
  assert.equal(result.filter(item => item.moment === renameA).length, 1);
  assert.equal(result.find(item => item.moment === renameA).notes.length, 2);
  assert.equal(result.find(item => item.moment === renameB).notes[0].event.time, '宣和二年十一月九日');
});

test('模型更改阶段后，根事件仍保留自身日期，同年不同月不混成一次变化', () => {
  const extra = { moment: 1112 + 11 / 13, text: '又改置', event: { type: 'reorganize', time: '政和二年十一月' } };
  const result = markers([{ from: 960, to: 1100, name: '前期' }, { from: 1100, to: 1121, name: '后期' }], false, [...notes, extra]);
  assert.equal(result.some(item => item.moment === 1100), false);
  for (const moment of [renameA, renameB, extra.moment]) assert.ok(result.some(item => item.moment === moment && item.notes.length));
});

test('三司等人工配置保留原阶段标记与按期收纳证据的规则', () => {
  const result = markers([{ from: 960, to: 1121, name: '人工阶段' }], true);
  assert.equal(result.length, 2);
  assert.equal(result[0].moment, 960);
  assert.deepEqual(result[0].notes, notes);
  assert.equal(result[1].terminal, true);
});

test('通用配置名称分段不冒充人工配置，不阻断后续模型阶段请求', async () => {
  const oldFetch = globalThis.fetch, oldLocation = globalThis.location;
  globalThis.location = { search: '?entity=893' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: fixture(893), entries: {} }) });
  try {
    const { default: config } = await import('../../src/institution-evolution/config.js?root-name-header-fixture');
    assert.equal(config.hasConfiguredPhases, false);
    assert.equal(config.rootLabel, '公相厅');
    assert.deepEqual(config.phases.map(p => p.name), ['都堂', '公相厅', '都厅']);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldLocation === undefined) delete globalThis.location; else globalThis.location = oldLocation;
  }
});


test('年初显示起点不与十一月设置并列为两个事件，显示截止也不画三角', () => {
  const moment = 992 + 11 / 13;
  const result = rootEventMarkers({phases: [{from:992,to:1080,name:'马军专勾司'}],
    notes:[{moment,text:'始置',event:{type:'establish'}}], start:992,end:1080,endMoment:1080,endText:'展示范围止',configured:false});
  assert.equal(result.length,1);
  assert.equal(result[0].moment,moment);
  assert.equal(result[0].text,'设置');
});
test('没有真实事件时不产生空三角', () => {
  assert.deepEqual(markers([{from:960,to:1121,name:'默认区段'}],false,[]),[]);
});
