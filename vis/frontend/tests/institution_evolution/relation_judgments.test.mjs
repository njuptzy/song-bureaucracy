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
  assert.equal(establish.subject, '本机构');

  const staffing = changes.find(item => item.refs.has('T200'));
  assert.equal(staffing.group, '编制变化');
  assert.equal(staffing.type, '未细分');
  assert.equal(staffing.reviewState, '未判定');
  assert.equal(staffing.subject, '下属机构');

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

test('pre_song 宋前源流时间点不会被直接迁移成宋代已归类变化', () => {
  const data = {
    orgs: [
      {
        id: 2744,
        title: '左龙武军',
        scopeRole: 'root',
        events: [
          {
            id: 5583,
            type: 'establish',
            time: '唐贞观中',
            event: '始置左、右龙武军',
            moment: 634,
            sourceTime: { time_type: 'pre_song', year_start: 634, year_end: 642 },
            citations: [],
          },
          {
            id: 809,
            type: 'establish',
            time: '北宋太平兴国五年十月',
            event: '始置',
            moment: 980,
            sourceTime: { time_type: 'exact', year_start: 980, year_end: 980 },
            citations: [],
          },
        ],
      },
    ],
    relationEvidence: {},
  };
  const changes = buildChronologicalChanges(data, recognizeInstitutionChanges(data, {}));
  assert.equal(changes.some(item => item.refs.has('T5583')), false);
  assert.equal(changes.some(item => item.refs.has('T809') && item.reviewState === '已归类'), true);
});

test('增置职位、改名、改隶、并入等变化表述区分机构与职位，不把机构与职位并用顿号硬拼', () => {
  const data = {
    allOrgs: [
      { id: 173, title: '太常礼院', scopeRole: 'root', events: [] },
      {
        id: 174,
        title: '太常寺',
        scopeRole: 'related',
        events: [
          {
            id: 4412,
            type: 'staffing_change',
            time: '北宋咸平元年五月五日',
            moment: 998,
            event: '始置有职事太庙宫闱令',
            sourceTime: { year_start: 998, year_end: 998, time_type: 'exact' },
            quotes: [],
          },
          {
            id: 6452,
            type: 'affiliation_change',
            time: '北宋元丰改制后',
            moment: 1082,
            event: '改隶',
            sourceTime: { year_start: 1082, year_end: 1082, time_type: 'exact' },
            quotes: [],
          },
        ],
      },
    ],
    relationEvidence: {},
  };
  const batch = {
    timepoints: {
      4412: {
        time: '北宋咸平元年五月五日',
        summary: '始置有职事太庙宫闱令',
        kind: 'staffing_change',
        actions: [{
          type: '增置职位',
          participants: ['太常寺', '太庙宫闱令'],
          participantDetails: [
            { name: '太常寺', role: '增置该职位的所属机构之一', continues: true },
            { name: '太庙宫闱令', role: '新置的有职事差遣官职位', continues: true },
          ],
        }],
      },
      6452: {
        time: '北宋元丰改制后',
        summary: '改隶',
        kind: 'affiliation_change',
        actions: [{
          type: '改隶',
          participants: ['左藏库', '三司', '太府寺', '户部'],
          participantDetails: [
            { name: '左藏库', role: '改隶机构', continues: true },
            { name: '三司', role: '原隶机构', continues: null },
            { name: '太府寺', role: '新隶机构', continues: true },
            { name: '户部', role: '新隶机构', continues: true },
          ],
        }],
      },
    },
    relations: [],
  };
  const changes = buildChronologicalChanges(data, recognizeInstitutionChanges(data, batch));
  const posChange = changes.find(c => c.refs.has('T4412'));
  assert.equal(posChange.description, '太常寺增置太庙宫闱令');
  assert.equal(posChange.subjectText, '太常寺');

  const reparentChange = changes.find(c => c.refs.has('T6452'));
  assert.equal(reparentChange.description, '左藏库改隶太府寺、户部');
});
