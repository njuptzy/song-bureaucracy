import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANGE_GROUPS,
  CHANGE_GROUP_ORDER,
  CHANGE_RELATION_TYPES,
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
} from './change_taxonomy.js';

test('7 大类与全部 23 个文档细类均可自映射且不标记为 coarse', () => {
  assert.equal(CHANGE_GROUPS.length, 7);
  const allSubtypes = CHANGE_GROUPS.flatMap(group => group.subtypes.map(type => [group.label, type]));
  assert.equal(allSubtypes.length, 23);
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
    ['合成新机构', { group: '合并', type: '合成另一机构', coarse: false }],
    ['合成另一机构', { group: '合并', type: '合成另一机构', coarse: false }],
    ['并入既有', { group: '合并', type: '并入既有机构', coarse: false }],
    ['合并·部分并入·送出', { group: '合并', type: '部分并入', coarse: false }],
    ['合并', { group: '合并', type: '未细分', coarse: true }],
    ['分拆·一分为几·母体', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
    ['整体拆分为新机构', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
    ['整体拆分为另一机构', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
    ['分拆·分设下属·新生', { group: '分拆', type: '分设下属机构', coarse: false }],
    ['分拆·分出独立·母体', { group: '分拆', type: '分出独立机构', coarse: false }],
    ['分拆', { group: '分拆', type: '未细分', coarse: true }],
    ['隶属·独立', { group: '隶属变化', type: '转为独立', coarse: false }],
    ['隶属·降为下属', { group: '隶属变化', type: '划为下属', coarse: false }],
    ['隶属·多头统属', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
    ['职事·转入', { group: '职责与职掌变化', type: '职事转入', coarse: false }],
    ['职事·职掌收窄', { group: '职责与职掌变化', type: '职掌收窄', coarse: false }],
    ['编制·改为兼领', { group: '编制变化', type: '省罢职位', coarse: false }],
    ['改为兼领', { group: '编制变化', type: '省罢职位', coarse: false }],
    ['不是变化·见存', { group: '非变化', type: '非变化', coarse: false }],
    ['待核·合并或改隶', { group: '待核', type: '待核', coarse: true }],
    ['请求或校验失败', { group: '待核', type: '待核', coarse: true }],
  ];
  for (const [raw, expected] of cases) {
    assert.deepEqual(normalizeChangeType(raw), expected, `alias: ${raw}`);
  }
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
});
