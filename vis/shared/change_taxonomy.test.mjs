import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANGE_GROUPS,
  CHANGE_GROUP_ORDER,
  CHANGE_RELATION_TYPES,
  CHANGE_SUBTYPES,
  FORMAL_TAXONOMY_25,
  FORMAL_TAXONOMY_30,
  ORTHOGONAL_LIFECYCLE_STATES,
  detectChangeTypeConflict,
  deriveChangeGroup,
  inferEventTypeFromChangeTypes,
  inferRelationSubtypeFromChangeTypes,
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
  parseEditableChangeTypes,
} from './change_taxonomy.js';

test('7 大类与全部 25 个面板细类均可自映射且不标记为 coarse', () => {
  assert.equal(CHANGE_GROUPS.length, 7);
  const allSubtypes = CHANGE_GROUPS.flatMap(group => group.subtypes.map(type => [group.label, type]));
  assert.equal(allSubtypes.length, 25);
  assert.equal(CHANGE_SUBTYPES.length, 25);
  for (const [group, type] of allSubtypes) {
    assert.deepEqual(normalizeChangeType(type), { group, type, coarse: false });
  }
  assert.deepEqual(CHANGE_GROUP_ORDER.slice(0, 7), CHANGE_GROUPS.map(group => group.label));
});

test('旧关系判定、change_facts.py 输出及历史别名均归一化到标准命名', () => {
  const cases = [
    ['改称', { group: '改名与改置', type: '改名', coarse: false }],
    ['演变·改称', { group: '改名与改置', type: '改名', coarse: false }],
    ['改置·前身', { group: '改名与改置', type: '改置', coarse: false }],
    ['合成新机构', { group: '合并', type: '合成新机构', coarse: false }],
    ['合成另一机构', { group: '合并', type: '合成新机构', coarse: false }],
    ['并入既有', { group: '合并', type: '并入既有机构', coarse: false }],
    ['合并·部分并入·送出', { group: '合并', type: '并入既有机构', coarse: false }],
    ['合并', { group: '合并', type: '未细分', coarse: true }],
    ['分拆·一分为几·母体', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
    ['整体拆分为新机构', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
    ['整体拆分为另一机构', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
    ['分拆·分设下属·新生', { group: '隶属变化', type: '划为下属', coarse: false }],
    ['分拆·分出独立·母体', { group: '分拆', type: '分出独立机构', coarse: false }],
    ['分拆', { group: '分拆', type: '未细分', coarse: true }],
    ['隶属·独立', { group: '隶属变化', type: '转为独立', coarse: false }],
    ['隶属·降为下属', { group: '隶属变化', type: '划为下属', coarse: false }],
    ['隶属·多头统属', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
    ['职事·转入', { group: '职责与职掌变化', type: '职事转入', coarse: false }],
    ['职事·职掌收窄', { group: '职责与职掌变化', type: '职掌收窄', coarse: false }],
    ['编制·改为兼领', { group: '编制变化', type: '改为兼领', coarse: false }],
    ['改为兼领', { group: '编制变化', type: '改为兼领', coarse: false }],
    ['编制·官职改称', { group: '编制变化', type: '官职改称', coarse: false }],
    ['官职改称', { group: '编制变化', type: '官职改称', coarse: false }],
    ['编制·职位合并', { group: '编制变化', type: '职位合并', coarse: false }],
    ['职位合并', { group: '编制变化', type: '职位合并', coarse: false }],
    ['编制·职位分拆', { group: '编制变化', type: '职位分拆', coarse: false }],
    ['职位分拆', { group: '编制变化', type: '职位分拆', coarse: false }],
    ['不是变化·见存', { group: '非变化', type: '非变化', coarse: false }],
    ['待核·合并或改隶', { group: '待核', type: '待核', coarse: true }],
    ['请求或校验失败', { group: '待核', type: '待核', coarse: true }],
  ];
  for (const [raw, expected] of cases) {
    assert.deepEqual(normalizeChangeType(raw), expected, `alias: ${raw}`);
  }
});

test('人工编辑多细类解析、大类派算、旧字段映射与语义冲突提示', () => {
  assert.deepEqual(parseEditableChangeTypes('划为下属'), {
    group: '隶属变化',
    type: '划为下属',
    tokens: ['划为下属'],
    suggestedStatus: '已归类',
  });
  assert.deepEqual(parseEditableChangeTypes('职掌扩大、改为兼领、官职改称'), {
    group: '职责与职掌变化、编制变化',
    type: '职掌扩大、改为兼领、官职改称',
    tokens: ['职掌扩大', '改为兼领', '官职改称'],
    suggestedStatus: '已归类',
  });
  assert.deepEqual(parseEditableChangeTypes('非变化'), {
    group: '非变化',
    type: '非变化',
    tokens: ['非变化'],
    suggestedStatus: '非变化',
  });
  assert.throws(() => parseEditableChangeTypes('编造细类'), /无效的变化细类/);
  assert.equal(deriveChangeGroup('改置、分出独立机构'), '改名与改置、分拆');
  assert.equal(inferEventTypeFromChangeTypes('改为兼领'), 'staffing_change');
  assert.equal(inferEventTypeFromChangeTypes('划为下属'), 'affiliation_change');
  assert.equal(inferEventTypeFromChangeTypes('非变化'), 'record');
  assert.equal(inferRelationSubtypeFromChangeTypes('分出独立机构'), '演变·分拆');
  assert.equal(inferRelationSubtypeFromChangeTypes('划为下属'), null);
  assert.ok(detectChangeTypeConflict('改置、分出独立机构'));
  assert.equal(detectChangeTypeConflict('增置职位、职掌扩大'), null);
});

test('主库 event_type 与 relationType 映射符合白名单与粗细粒度规则', () => {
  assert.equal(CHANGE_RELATION_TYPES.has('前后演变'), true);
  assert.equal(CHANGE_RELATION_TYPES.has('兼管'), true);
  assert.equal(CHANGE_RELATION_TYPES.has('编制隶属'), false);
  assert.equal(CHANGE_RELATION_TYPES.has('上下级机构'), false);

  assert.deepEqual(normalizeEventType('establish'), { group: '存废变化', type: '始置', coarse: false });
  assert.deepEqual(normalizeEventType('staffing_change'), { group: '编制变化', type: '未细分', coarse: true });
  assert.deepEqual(normalizeEventType('merge'), { group: '合并', type: '未细分', coarse: true });
  assert.deepEqual(normalizeRelationType('兼管', ''), { group: '隶属变化', type: '多头统属／兼管', coarse: false });
  assert.deepEqual(normalizeRelationType('前后演变', '演变·改称'), { group: '改名与改置', type: '改名', coarse: false });
  assert.deepEqual(normalizeRelationType('前后演变', ''), { group: '待核', type: '前后演变', coarse: true });
  assert.equal(CHANGE_RELATION_TYPES.has('官职兼任官职'), true);
});

test('新版 4 轴 25 项细类与正交存续态均可被 normalizeChangeType 无损识别', () => {
  assert.equal(FORMAL_TAXONOMY_25.length, 25);
  assert.equal(FORMAL_TAXONOMY_30, FORMAL_TAXONOMY_25);
  assert.deepEqual(ORTHOGONAL_LIFECYCLE_STATES, ['名存实废']);
  for (const item of FORMAL_TAXONOMY_25) {
    const res = normalizeChangeType(item.type);
    assert.equal(res.group, item.group, `group mismatch for ${item.type}`);
    assert.equal(res.coarse, false, `must not be coarse for ${item.type}`);
  }
  assert.deepEqual(normalizeChangeType('机构改名'), { group: '改名与改置', type: '改名', coarse: false });
  assert.deepEqual(normalizeChangeType('官职兼领与复专'), { group: '编制变化', type: '改为兼领', coarse: false });
});
