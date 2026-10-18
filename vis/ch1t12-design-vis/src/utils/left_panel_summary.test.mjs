import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeLeftPanel } from './left_panel_summary.js';
import { staffPairTypes } from './staff_role.js';

const entities = [
  { id: 1, type: '机构', category: '中央机构', title: '甲司' },
  { id: 2, type: '机构', category: '路级机构', title: '乙司' },
  { id: 3, type: '官职', title: '判官' },
  { id: 4, type: '官职', title: '书吏' },
  { id: 5, type: '官职', title: '某职' },
  { id: 9, type: '机构', category: '中央机构', title: '诸司' }, // 统称
];
const staffEdges = [
  { org: 1, official: 3, staff_type: '官' },
  { org: 2, official: 4, staff_type: '吏' },
  { org: 2, official: 5, staff_type: '' },
  { org: 1, official: 5, staff_type: '差遣官' },
  { org: 9, official: 3, staff_type: '官' },
];
const core = { entities, staffEdges, collectiveEntityIds: [9], dictionaryDefinitions: {} };

test('pair types follow the shared evidence rules, per institution', () => {
  const types = staffPairTypes(core);
  assert.deepEqual([...types].sort(), [['1:3', 'office'], ['1:5', 'office'], ['2:4', 'clerk'], ['2:5', 'unknown']]);
});

test('counts institutions and staff pairs of present objects', () => {
  const s = summarizeLeftPanel({ entities, staffEdges, pairTypes: staffPairTypes(core), collectiveIds: new Set([9]) });
  assert.deepEqual(s.kinds.map((k) => [k.key, k.count]), [['institution', 2], ['office', 2], ['clerk', 1], ['unknown', 1]]);
  assert.deepEqual(s.domains.map((d) => [d.name, d.count]), [['路级机构', 3], ['中央机构', 3]].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh')));
});

test('absent entities drop their pairs', () => {
  const s = summarizeLeftPanel({ entities, staffEdges, pairTypes: staffPairTypes(core), entityIds: new Set([1, 3, 4]) });
  assert.deepEqual(s.kinds.map((k) => k.count), [1, 1, 0, 0]);
  assert.deepEqual(s.domains.map((d) => [d.name, d.count]), [['中央机构', 2]]);
});
