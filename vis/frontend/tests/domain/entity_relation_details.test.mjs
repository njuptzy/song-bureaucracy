import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntityRelationIndex, entityRelationDetails, relationTimeLabel } from '../../src/domain/entity_relation_details.js';

test('关系纪年保留原文，并区分确切年、区间和模糊解析锚点', () => {
  assert.equal(relationTimeLabel({ time: '开宝三年', time_type: 'exact', year_start: 970 }), '开宝三年（970年）');
  assert.equal(relationTimeLabel({ time: '宋初', time_type: 'bounded', year_start: 960, year_end: 997 }), '宋初（约960—997年）');
  assert.equal(relationTimeLabel({ time: '宋前期', time_type: 'bounded', year_start: 960, year_end: 960 }), '宋前期（推定锚点960年）');
  assert.equal(relationTimeLabel({ time: '某时期', time_type: 'range', year_start: 970, year_end: 980 }), '某时期（970—980年）');
  assert.equal(relationTimeLabel({ time: '未详', time_type: 'unknown', year_start: 960 }), '未详');
  assert.equal(relationTimeLabel({ time: '某年', time_type: 'exact', year_start: null }), '某年');
  assert.equal(relationTimeLabel(null), '时间未载');
});

test('关系两端分别显示解析年份，原始纪年字段不变', () => {
  const data = fixture();
  Object.assign(data.timepoints[1][0], { time_type: 'bounded', year_start: 960, year_end: 997 });
  Object.assign(data.timepoints[2][0], { time_type: 'exact', year_start: 1078, year_end: 1078 });
  const row = entityRelationDetails(data, 1)[0];
  assert.equal(row.sourceTime, '宋前期');
  assert.equal(row.sourceTimeLabel, '宋前期（约960—997年）');
  assert.equal(row.targetTimeLabel, '元丰元年（1078年）');
});

const fixture = () => ({
  entities: [{ id: 1, title: '甲' }, { id: 2, title: '乙' }, { id: 3, title: '丙' }],
  timepoints: { 1: [{ id: 10, time: '宋初', raw_time: '宋前期' }],
    2: [{ id: 20, time: '元丰元年' }, { id: 21, time: '元丰八年' }],
    3: [{ id: 30, time: '未知' }] },
  timelineRelations: [{ id: 100, subject_id: 10, object_id: 20, relation_type: '上下级机构' },
    { id: 101, subject_id: 30, object_id: 20, relation_type: '上下级机构' },
    { id: 102, subject_id: 21, object_id: 30, relation_type: '编制隶属', staff_quota: 0, staff_type: '官' }],
});

test('keeps every parent and both raw endpoint times, rather than choosing a display tree', () => {
  const data = fixture();
  const rows = entityRelationDetails(data, 2);
  assert.deepEqual(rows.map(row => [row.sourceId, row.targetId]), [[1, 2], [3, 2], [2, 3]]);
  assert.equal(rows[0].sourceTime, '宋前期');
  assert.equal(rows[0].targetTime, '元丰元年');
  assert.equal(rows[2].staffQuota, 0);
  assert.equal(rows[2].staffType, '官');
});

test('uses merged relation quotation, and preserves citation provenance', () => {
  const data = fixture();
  data.timelineRelations[0].quotation = '关系本身的引文';
  data.citations = { R100: [{ id: 4, citation: '辞典第1页', quotation: '引用原句', conflict_flag: 1 }] };
  const row = entityRelationDetails(data, 2)[0];
  assert.equal(row.quotation, '关系本身的引文');
  assert.deepEqual(row.citations, data.citations.R100);
});

test('also reads unmerged detail quotations and falls back to citation quotations', () => {
  const data = fixture();
  data.relationQuotations = { 100: '接口原句' };
  data.citations = { R101: [{ quotation: '证据甲' }, { quotation: '证据甲' }, { quotation: '证据乙' }] };
  const rows = entityRelationDetails(data, 2);
  assert.equal(rows[0].quotation, '接口原句');
  assert.equal(rows[1].quotation, '证据甲\n证据乙');
});

test('deduplicates only relation IDs, never same endpoints or different dates', () => {
  const data = fixture();
  data.timelineRelations.push({ ...data.timelineRelations[0] }, { ...data.timelineRelations[0], id: 103 });
  assert.deepEqual(entityRelationDetails(data, 2).map(row => row.id), [100, 101, 102, 103]);
});

test('uses explicit classified display type without guessing from event prose', () => {
  const data = fixture();
  data.changeRelations = [{ id: 100, display_relation_type: '前后演变（未分类）' }];
  assert.equal(entityRelationDetails(data, 1)[0].type, '前后演变（未分类）');
  assert.equal(entityRelationDetails(data, 2)[1].type, '上下级机构');
});

test('handles missing endpoint records and empty data without inventing dates or entities', () => {
  const data = fixture();
  delete data.timepoints[1];
  const row = entityRelationDetails(data, 2)[0];
  assert.equal(row.sourceId, null);
  assert.equal(row.sourceTitle, '来源实体未载');
  assert.equal(row.sourceTime, '时间未载');
  assert.deepEqual(entityRelationDetails({}, 1), []);
  assert.deepEqual(entityRelationDetails(data, 999), []);
});


test('multiple entity queries reuse one index without rescanning data or copying timepoint fields', () => {
  const data = fixture();
  Object.defineProperty(data.timepoints[1][0], 'unusedEvidence', {
    enumerable: true, get() { throw new Error('timepoints must not be spread'); },
  });
  const index = createEntityRelationIndex(data);
  for (const name of ['entities', 'timepoints', 'timelineRelations', 'changeRelations', 'citations']) {
    Object.defineProperty(data, name, { get() { throw new Error('query rescanned data'); } });
  }
  assert.deepEqual(index.rowsByEntity.get('1').map(row => row.id), [100]);
  assert.deepEqual(index.rowsByEntity.get('2').map(row => row.id), [100, 101, 102]);
  assert.equal(index.rowsByEntity.get('1')[0], index.rowsByEntity.get('2')[0]);
  assert.equal(index.entities.get('1').title, '甲');
  assert.equal(index.rawRelations.get('100').subject_id, 10);
});

test('a hydrated data snapshot rebuilds evidence without mutating the earlier index', () => {
  const data = fixture();
  const before = createEntityRelationIndex(data);
  const hydrated = { ...data, relationQuotations: { 100: '后载原文' },
    citations: { R100: [{ id: 8, quotation: '后载引文', citation: '宋史' }] } };
  const after = createEntityRelationIndex(hydrated);
  assert.equal(before.rowsByEntity.get('1')[0].quotation, '');
  assert.equal(after.rowsByEntity.get('1')[0].quotation, '后载原文');
  assert.equal(after.rowsByEntity.get('2')[0].citations[0].citation, '宋史');
});

test('self relations and duplicate IDs appear once per entity and raw rows retain the first record', () => {
  const data = fixture();
  const self = { id: 103, subject_id: 20, object_id: 21, relation_type: '前后演变' };
  const duplicate = { ...self, quotation: 'duplicate' };
  data.timelineRelations.push(self, duplicate);
  const index = createEntityRelationIndex(data);
  assert.equal(index.rowsByEntity.get('2').filter(row => row.id === 103).length, 1);
  assert.equal(index.rowsByEntity.get('2').at(-1).quotation, '');
  assert.equal(index.rawRelations.get('103'), self);
});

test('duplicate relation IDs with distinct endpoints preserve each entity first matching row', () => {
  const data = fixture();
  data.timelineRelations.push({ id: 100, subject_id: 30, object_id: 21, quotation: '第三实体首条' });
  const index = createEntityRelationIndex(data);
  assert.equal(index.rowsByEntity.get('2').find(row => row.id === 100).quotation, '');
  assert.equal(index.rowsByEntity.get('3').find(row => row.id === 100).quotation, '第三实体首条');
});
