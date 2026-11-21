import test from 'node:test';
import assert from 'node:assert/strict';

import {
  availableSubtypesForGroup,
  recognizeInstitutionChanges,
  buildChronologicalChanges,
  showInstitutionChanges,
} from '../../src/institution_evolution/relation_judgments.js';
import batchJudgments from '../../src/institution_evolution/batch_change_judgments.json' with { type: 'json' };
import relationJudgments from '../../src/institution_evolution/relation_judgments.json' with { type: 'json' };
import timepointJudgments from '../../src/institution_evolution/timepoint_judgments.json' with { type: 'json' };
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
  const records = recognizeInstitutionChanges(data, [], {}, {});
  const refs = records.map(row => row.ref);
  assert.deepEqual(refs, ['T100', 'R3', 'T200', 'R4']);

  const changes = buildChronologicalChanges(data, records);
  assert.equal(changes.length, 4);

  const establish = changes.find(item => item.refs.has('T100'));
  assert.equal(establish.group, '存废变化');
  assert.equal(establish.type, '始置');
  assert.equal(establish.reviewState, '未判定');
  assert.equal(establish.source, '数据库原字段');
  assert.equal(establish.subject, '母体变化');

  const staffing = changes.find(item => item.refs.has('T200'));
  assert.equal(staffing.group, '编制变化');
  assert.equal(staffing.type, '编制变化');
  assert.equal(staffing.reviewState, '未判定');
  assert.equal(staffing.subject, '下级变化');

  const concurrent = changes.find(item => item.refs.has('R4'));
  assert.equal(concurrent.group, '隶属变化');
  assert.equal(concurrent.type, '多头统属／兼管');
  assert.equal(concurrent.reviewState, '未判定');
});

test('旧关系判定中的职事移交在第三方视角下不强行猜方向，且粗类分拆与冲突均归为待核', () => {
  const data = sampleData();
  const legacyCatalog = [
    {
      id: 3,
      source: 20,
      target: 30,
      sourcePoint: 200,
      targetPoint: 300,
      sourceTime: '淳化三年',
      targetTime: '淳化三年',
      status: '职事移交',
      verdict: '职事移交',
      subtype: '职掌·移交',
      reason: '左藏库职事转归右藏库',
      quotes: [],
    },
  ];
  const records = recognizeInstitutionChanges(data, legacyCatalog, {}, {});
  const changes = buildChronologicalChanges(data, records);
  const transfer = changes.find(item => item.refs.has('R3'));
  assert.equal(transfer.group, '职责与职掌变化');
  assert.equal(transfer.type, '职事移交');
  assert.equal(transfer.reviewState, '待核');

  // 当 root 为 source 时，正确识别为职事转出且已归类
  data.allOrgs[0].scopeRole = 'other';
  data.allOrgs[1].scopeRole = 'root';
  const asSource = buildChronologicalChanges(data, recognizeInstitutionChanges(data, legacyCatalog, {}, {}))
    .find(item => item.refs.has('R3'));
  assert.equal(asSource.type, '职事转出');
  assert.equal(asSource.reviewState, '已归类');
});

test('双模型冲突、调用失败与细节待核均统一标记为待核', () => {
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
  const changes = buildChronologicalChanges(data, recognizeInstitutionChanges(data, [], {}, batch));
  assert.equal(changes.find(item => item.refs.has('T100')).reviewState, '已归类');
  assert.equal(changes.find(item => item.refs.has('T200')).reviewState, '待核');
  assert.equal(changes.find(item => item.refs.has('R3')).reviewState, '待核');
});

test('现有三个 JSON 产物中出现的所有类别都能无遗漏地映射到规范大类', () => {
  const rawTypes = new Set();
  for (const row of Object.values(batchJudgments.timepoints || {})) {
    for (const action of row.actions || []) rawTypes.add(action.type);
  }
  for (const row of batchJudgments.relations || []) {
    for (const action of row.actions || []) rawTypes.add(action.type);
  }
  for (const row of relationJudgments || []) {
    for (const candidate of [row.refinedVerdict, row.verdict, row.subtype, row.status]) {
      if (candidate) rawTypes.add(candidate);
    }
  }
  for (const row of Object.values(timepointJudgments || {})) {
    for (const action of row.actions || []) rawTypes.add(action.type);
  }

  for (const raw of rawTypes) {
    const normalized = normalizeChangeType(raw);
    assert.ok(CHANGE_GROUP_ORDER.includes(normalized.group), `unexpected group for ${raw}: ${normalized.group}`);
    if (normalized.group === '待核') {
      assert.ok(['待核', '请求或校验失败'].includes(raw) || raw.startsWith('待核'), `unmapped type fell into 待核: ${raw}`);
    }
  }
});

test('选择大类后，细类下拉选项只保留该大类下的细类并自动重置失效选择', () => {
  const sampleChanges = [
    { group: '合并', type: '合成新机构' },
    { group: '分拆', type: '分拆' },
    { group: '分拆', type: '整体拆分为新机构' },
    { group: '分拆', type: '分出独立机构' },
    { group: '存废变化', type: '始置' },
  ];
  assert.deepEqual(availableSubtypesForGroup(sampleChanges, '分拆'), [
    '分出独立机构',
    '整体拆分为新机构',
    '分拆',
  ]);
  assert.deepEqual(availableSubtypesForGroup(sampleChanges, '合并'), ['合成新机构']);
  assert.deepEqual(availableSubtypesForGroup(sampleChanges, ''), [
    '始置',
    '分出独立机构',
    '整体拆分为新机构',
    '合成新机构',
    '分拆',
  ]);

  // 轻量 mock DOM 验证 showInstitutionChanges 的大类→细类联动与重置
  function createMockElement(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      className: '',
      textContent: '',
      hidden: false,
      value: '',
      listeners: new Map(),
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      addEventListener(event, handler) { this.listeners.set(event, handler); },
      dispatch(event) { this.listeners.get(event)?.(); },
      querySelector(selector) {
        if (selector === 'summary') return this.children.find(c => c.tagName === 'SUMMARY');
        if (selector === '.help-content') return this.children.find(c => c.className === 'help-content');
        return null;
      },
    };
    return el;
  }

  const panel = createMockElement('details');
  panel.append(createMockElement('summary'));
  const helpContent = createMockElement('div');
  helpContent.className = 'help-content';
  panel.append(helpContent);

  const prevDocument = globalThis.document;
  globalThis.document = {
    getElementById(id) { return id === 'relation-judgments' ? panel : null; },
    createElement: createMockElement,
  };
  try {
    const data = sampleData();
    const records = recognizeInstitutionChanges(data, [], {}, {});
    showInstitutionChanges(records, data);

    const filters = helpContent.children.find(c => c.className === 'change-record-filters');
    const [groupSelect, categorySelect] = filters.children.map(label => label.children[0]);
    const list = helpContent.children.find(c => c.className === 'change-record-list');

    // 先选一个属于存废变化的细类「始置」
    categorySelect.value = '始置';
    categorySelect.dispatch('change');
    assert.equal(list.children.filter(entry => !entry.hidden).length, 1);

    // 切换大类为「编制变化」，细类下拉选项应只剩「全部」和「编制变化」，且选中值重置为全部
    groupSelect.value = '编制变化';
    groupSelect.dispatch('change');
    assert.deepEqual(
      categorySelect.children.map(option => option.textContent),
      ['全部', '编制变化'],
    );
    assert.equal(categorySelect.value, '');
    assert.equal(list.children.filter(entry => !entry.hidden).length, 1);
  } finally {
    globalThis.document = prevDocument;
  }
});
