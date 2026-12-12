import test from 'node:test';
import assert from 'node:assert/strict';

import {
  recognizeInstitutionChanges,
  buildChronologicalChanges,
  serializeChronologicalChanges,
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

test('有明确变化归类的隶属关系不依赖模型缓存', () => {
  const data = sampleData();
  Object.assign(data.relationEvidence.R2, { changeType: '改隶', changeReviewStatus: '已归类' });
  const { items } = serializeChronologicalChanges(recognizeInstitutionChanges(data), data);
  const relation = items.find(item => item.relationIds.includes(2));
  assert.equal(relation.type, '改隶');
  assert.equal(relation.reviewState, '已归类');
  assert.deepEqual(relation.entityIds, [10, 20]);
});

test('同次变更合并后不会把数据库明确未判定的记录升级为已归类', () => {
  const data = sampleData();
  const event = data.allOrgs[0].events[0];
  Object.assign(event, { changeType: '设置', changeReviewStatus: '未判定' });
  data.allOrgs[0].events.push({ ...event, id: 102, changeReviewStatus: 'auto_v2' });
  const { items } = serializeChronologicalChanges(recognizeInstitutionChanges(data), data);
  const merged = items.find(item => item.refs.includes('T100'));
  assert.deepEqual(merged.refs, ['T100', 'T102']);
  assert.equal(merged.reviewState, '未判定');
});

test('合并同次改名后保留数据库待核，年底记录仍跳转到原年', () => {
  const time = '北宋淳化三年十一月';
  const date = { year_start: 992, year_end: 992, month: 11, time_type: 'exact', raw_time: time };
  const points = [{ id: 1, title: '甲', scopeRole: 'root', events: [{
    id: 10, type: 'rename', time, sourceTime: date, moment: 992.85, event: '甲改称乙',
    changeType: '改名', changeReviewStatus: '待核',
  }] }, { id: 2, title: '乙', scopeRole: 'descendant', events: [
    { id: 11, type: 'record', time, sourceTime: date, moment: 992.85 },
  ] }];
  const data = {
    orgs: points,
    relationEvidence: { R20: {
      id: 20, relationType: '前后演变', relationSubtype: '改名',
      source: 1, target: 2, sourceTitle: '甲', targetTitle: '乙',
      subjectTimepointId: 10, objectTimepointId: 11, sourcePoint: { time }, targetPoint: { time },
      sourceTime: date, targetTime: date, changeType: '改名', changeReviewStatus: '已归类',
    } },
  };
  const batch = { timepoints: { 10: {
    time, summary: '甲改称乙', kind: 'rename', actions: [{ type: '改名', participants: ['甲', '乙'] }],
  } } };
  const { items } = serializeChronologicalChanges(recognizeInstitutionChanges(data, batch), data);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].refs, ['T10', 'R20']);
  assert.equal(items[0].reviewState, '待核');
  assert.equal(items[0].yearText, '992年');
  assert.equal(items[0].year, 992);
});

test('过滤非演变关系并保留未判定的时间点变化', () => {
  const data = sampleData();
  const records = recognizeInstitutionChanges(data, {});
  assert.deepEqual(records.map(row => row.ref), ['T100', 'R3', 'T200', 'R4']);

  const changes = buildChronologicalChanges(data, records);
  assert.equal(changes.length, 4);

  const establish = changes.find(item => item.refs.has('T100'));
  assert.equal(establish.group, '存废变化');
  assert.equal(establish.type, '始置');
  assert.equal(establish.reviewState, '未判定');
  assert.deepEqual(establish.quotes, [{ text: '建隆元年置太府寺', source: '《宋代官制辞典》第364页' }]);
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
  assert.equal(concurrent.reviewState, '未判定');
  assert.equal(concurrent.source, '直接迁移');
});

test('显式离线模型建议即使无分歧也需核验，不替代数据库归类', () => {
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
  assert.equal(changes.find(item => item.refs.has('T100')).reviewState, '待核');
  assert.equal(changes.find(item => item.refs.has('T200')).reviewState, '待核');
  assert.equal(changes.find(item => item.refs.has('R3')).reviewState, '待核');
});

test('历史 batch_change_judgments.json 中出现的类别仍可在离线对照时映射到规范大类', () => {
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
  assert.equal(changes.some(item => item.refs.has('T809') && item.reviewState === '未判定'), true);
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

test('正式库 change_type / change_review_status 优先于离线 JSON，且仅借用 JSON 理由附注', () => {
  const data = {
    allOrgs: [
      {
        id: 173,
        title: '太常礼院',
        scopeRole: 'root',
        events: [
          {
            id: 17889,
            type: 'duty_transfer',
            time: '北宋康定元年十一月',
            moment: 1040.846,
            event: '太常寺从本院收回部分职事',
            changeGroup: '职责与职掌变化',
            changeType: '职事转出',
            changeReviewStatus: '已归类',
            sourceTime: { year_start: 1040, year_end: 1040, time_type: 'exact', raw_time: '北宋康定元年十一月' },
            quotes: [{ quotation: '太常寺从礼院收回部分职事', citation: '《宋代官制辞典》第297页' }],
          },
          {
            id: 359,
            type: 'affiliation_change',
            time: '北宋熙宁三年',
            moment: 1070,
            event: '礼院归太常寺置局',
            changeGroup: '改名与改置、分拆',
            changeType: '改置、分设下属机构',
            changeReviewStatus: '已归类',
            sourceTime: { year_start: 1070, year_end: 1070, time_type: 'exact', raw_time: '北宋熙宁三年' },
            quotes: [{ quotation: '熙宁三年，诏以太常礼院为审官西院，其礼院归太常寺置局', citation: '《宋代官制辞典》第105页' }],
          },
          {
            id: 9999,
            type: 'staffing_change',
            time: '北宋元丰元年',
            moment: 1078,
            event: '已人工标为非变化',
            changeGroup: '非变化',
            changeType: '非变化',
            changeReviewStatus: '非变化',
            sourceTime: { year_start: 1078, year_end: 1078, time_type: 'exact', raw_time: '北宋元丰元年' },
            quotes: [],
          },
        ],
      },
      {
        id: 135,
        title: '审官西院',
        scopeRole: 'related',
        events: [
          {
            id: 297,
            type: 'establish',
            time: '北宋熙宁三年五月',
            moment: 1070.3846,
            event: '始置',
            changeGroup: '存废变化',
            changeType: '始置',
            changeReviewStatus: '已归类',
            sourceTime: { year_start: 1070, year_end: 1070, time_type: 'exact', raw_time: '北宋熙宁三年五月' },
            quotes: [],
          },
        ],
      },
    ],
    relationEvidence: {
      R14477: {
        id: 14477,
        relationType: '前后演变',
        relationSubtype: '演变·改置',
        changeGroup: '改名与改置',
        changeType: '改置',
        changeReviewStatus: '已归类',
        source: 173,
        target: 135,
        sourceTitle: '太常礼院',
        targetTitle: '审官西院',
        subjectTimepointId: 359,
        objectTimepointId: 297,
        sourcePoint: { time: '北宋熙宁三年' },
        targetPoint: { time: '北宋熙宁三年五月' },
        sourceTime: { year_start: 1070, year_end: 1070, time_type: 'exact', raw_time: '北宋熙宁三年' },
        targetTime: { year_start: 1070, year_end: 1070, time_type: 'exact', raw_time: '北宋熙宁三年五月' },
        citations: [{ quotation: '熙宁三年，诏以太常礼院为审官西院，其礼院归太常寺置局', citation: '《宋代官制辞典》第105页' }],
      },
    },
  };
  const batch = {
    timepoints: {
      359: {
        time: '北宋熙宁三年',
        summary: '礼院归太常寺置局',
        kind: 'affiliation_change',
        actions: [
          { type: '改置', participants: ['太常礼院', '审官西院'], reason: '模型保留的理由备注' },
          { type: '分设下属机构', participants: ['太常寺', '礼院'], reason: '归太常寺置局' },
          { type: '职掌收窄', participants: ['太常礼院'], reason: '旧 JSON 多余项，库里已不含此类别' },
        ],
      },
      9999: {
        time: '北宋元丰元年',
        summary: '已人工标为非变化',
        kind: 'staffing_change',
        actions: [{ type: '增置职位', participants: ['太常礼院'], reason: '旧 JSON 误判' }],
      },
    },
    relations: [],
  };

  const records = recognizeInstitutionChanges(data, batch);
  const changes = buildChronologicalChanges(data, records);

  // 1. JSON 中没有的正式库新时间点 T17889 直接按数据库归类生效（不再显示“未判定”）
  const kangding = changes.find(c => c.refs.has('T17889'));
  assert.ok(kangding);
  assert.equal(kangding.type, '职事转出');
  assert.equal(kangding.reviewState, '已归类');
  assert.equal(kangding.source, '数据库归类');

  // 2. 正式库新边 R14477（无 JSON 条目）与端点 T359 的同类型“改置”合并为一条卡片，保留双方 refs 与 JSON 理由备注
  const gaizhi = changes.filter(c => c.type === '改置');
  assert.equal(gaizhi.length, 1);
  assert.equal(gaizhi[0].refs.has('T359'), true);
  assert.equal(gaizhi[0].refs.has('R14477'), true);
  assert.equal(gaizhi[0].reason, '模型保留的理由备注');
  assert.equal(gaizhi[0].reviewState, '已归类');

  // 3. 旧 JSON 中已被数据库删除的类别“职掌收窄”与被库标为“非变化”的 T9999 均不出现
  assert.equal(changes.some(c => c.type === '职掌收窄'), false);
  assert.equal(changes.some(c => c.refs.has('T9999')), false);
});
