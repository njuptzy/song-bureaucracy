import test from 'node:test';
import assert from 'node:assert/strict';

import {
  recognizeInstitutionChanges,
  buildChronologicalChanges,
} from '../../src/institution_evolution/relation_judgments.js';
import batchJudgments from '../../src/institution_evolution/batch_change_judgments.json' with { type: 'json' };
import { CHANGE_GROUP_ORDER, normalizeChangeType } from '../../../shared/change_taxonomy.js';

function sampleData() {
  return {
    allOrgs: [
      {
        id: 10,
        title: '太府寺',
        scopeRole: 'root',
        events: [
          {
            id: 100,
            type: 'establish',
            time: '北宋建隆元年',
            moment: 960,
            event: '始置太府寺',
            sourceTime: { year_start: 960, year_end: 960, time_type: 'exact', raw_time: '北宋建隆元年' },
            quotes: [{ quotation: '建隆元年置太府寺', citation: '《宋代官制辞典》第364页' }],
          },
          {
            id: 101,
            type: 'record',
            time: '淳化元年',
            moment: 990,
            event: '一般记载',
            sourceTime: { year_start: 990, year_end: 990, time_type: 'exact', raw_time: '淳化元年' },
            quotes: [],
          },
        ],
      },
      {
        id: 20,
        title: '左藏库',
        scopeRole: 'descendant',
        events: [
          {
            id: 200,
            type: 'staffing_change',
            time: '元丰五年',
            moment: 1082,
            event: '增置监官一员',
            sourceTime: { year_start: 1082, year_end: 1082, time_type: 'exact', raw_time: '元丰五年' },
            quotes: [{ quotation: '元丰五年增置监官一员', citation: '《宋代官制辞典》第366页' }],
          },
        ],
      },
      {
        id: 30,
        title: '右藏库',
        scopeRole: 'descendant',
        events: [],
      },
    ],
    relationEvidence: {
      R1: {
        id: 1,
        relationType: '编制隶属',
        relationSubtype: '',
        source: 10,
        target: 999,
        sourceTitle: '太府寺',
        targetTitle: '太府卿',
        subjectTimepointId: 100,
        objectTimepointId: 900,
        sourcePoint: { time: '北宋建隆元年' },
        targetPoint: { time: '北宋建隆元年' },
        sourceTime: { year_start: 960, year_end: 960, time_type: 'exact' },
        targetTime: { year_start: 960, year_end: 960, time_type: 'exact' },
        citations: [],
      },
      R2: {
        id: 2,
        relationType: '上下级机构',
        relationSubtype: '',
        source: 10,
        target: 20,
        sourceTitle: '太府寺',
        targetTitle: '左藏库',
        subjectTimepointId: 100,
        objectTimepointId: 200,
        sourcePoint: { time: '元丰五年' },
        targetPoint: { time: '元丰五年' },
        sourceTime: { year_start: 1082, year_end: 1082, time_type: 'exact' },
        targetTime: { year_start: 1082, year_end: 1082, time_type: 'exact' },
        citations: [],
      },
      R3: {
        id: 3,
        relationType: '前后演变',
        relationSubtype: '',
        source: 20,
        target: 30,
        sourceTitle: '左藏库',
        targetTitle: '右藏库',
        subjectTimepointId: 200,
        objectTimepointId: 300,
        sourcePoint: { time: '淳化三年' },
        targetPoint: { time: '淳化三年' },
        sourceTime: { year_start: 992, year_end: 992, time_type: 'exact' },
        targetTime: { year_start: 992, year_end: 992, time_type: 'exact' },
        citations: [{ quotation: '以左藏库职事移交右藏库', citation: '测试出处' }],
      },
      R4: {
        id: 4,
        relationType: '兼管',
        relationSubtype: '',
        source: 10,
        target: 20,
        sourceTitle: '太府寺',
        targetTitle: '左藏库',
        subjectTimepointId: 100,
        objectTimepointId: 400,
        sourcePoint: { time: '建炎三年' },
        targetPoint: { time: '建炎三年' },
        sourceTime: { year_start: 1129, year_end: 1129, time_type: 'exact' },
        targetTime: { year_start: 1129, year_end: 1129, time_type: 'exact' },
        citations: [],
      },
    },
  };
}

test('过滤非演变关系并保留未判定的时间点变化', () => {
  const data = sampleData();
  const records = recognizeInstitutionChanges(data, {});
  assert.deepEqual(records.map(row => row.ref), ['T100', 'R3', 'T200', 'R4']);

  const changes = buildChronologicalChanges(data, records);
  assert.equal(changes.length, 4);

  const establish = changes.find(item => item.refs.has('T100'));
  assert.equal(establish.group, '存废变化');
  assert.equal(establish.type, '始置');
  assert.equal(establish.reviewState, '已归类');
  assert.equal(establish.source, '直接迁移');
  assert.equal(establish.subject, '母体变化');

  const staffing = changes.find(item => item.refs.has('T200'));
  assert.equal(staffing.group, '编制变化');
  assert.equal(staffing.type, '未细分');
  assert.equal(staffing.reviewState, '未判定');
  assert.equal(staffing.subject, '下级变化');

  const concurrent = changes.find(item => item.refs.has('R4'));
  assert.equal(concurrent.group, '隶属变化');
  assert.equal(concurrent.type, '多头统属／兼管');
  assert.equal(concurrent.reviewState, '已归类');
  assert.equal(concurrent.source, '直接迁移');
});

test('双模型冲突与细节待核均统一标记为待核，清晰细类标记为已归类', () => {
  const data = sampleData();
  const batch = {
    timepoints: {
      100: {
        time: '北宋建隆元年',
        summary: '始置太府寺',
        kind: 'establish',
        actions: [{ type: '始置', participants: ['太府寺'], reason: '建隆元年置' }],
        quotes: [],
      },
      200: {
        time: '元丰五年',
        summary: '增置监官一员',
        kind: 'staffing_change',
        actions: [{ type: '员额增减', participants: ['左藏库'], uncertain: { date: '年份待核' } }],
        quotes: [],
      },
    },
    relations: [
      {
        id: 3,
        source: 20,
        target: 30,
        sourcePoint: 200,
        targetPoint: 300,
        sourceTime: '淳化三年',
        targetTime: '淳化三年',
        modelCategoryConflict: true,
        actions: [{ type: '分出独立机构', participants: ['左藏库', '右藏库'] }],
        quotes: [],
      },
    ],
  };
  const changes = buildChronologicalChanges(data, recognizeInstitutionChanges(data, batch));
  assert.equal(changes.find(item => item.refs.has('T100')).reviewState, '已归类');
  assert.equal(changes.find(item => item.refs.has('T200')).reviewState, '待核');
  assert.equal(changes.find(item => item.refs.has('R3')).reviewState, '待核');
});

test('最新 batch_change_judgments.json 中出现的所有类别都能无遗漏地映射到规范大类', () => {
  const rawTypes = new Set();
  for (const row of Object.values(batchJudgments.timepoints || {})) {
    for (const action of row.actions || []) rawTypes.add(action.type);
  }
  for (const row of batchJudgments.relations || []) {
    for (const action of row.actions || []) rawTypes.add(action.type);
  }

  for (const raw of rawTypes) {
    const normalized = normalizeChangeType(raw);
    assert.ok(CHANGE_GROUP_ORDER.includes(normalized.group), `unexpected group for ${raw}: ${normalized.group}`);
    if (normalized.group === '待核') {
      assert.ok(raw === '待核' || raw.startsWith('待核'), `unmapped type fell into 待核: ${raw}`);
    }
  }
});
