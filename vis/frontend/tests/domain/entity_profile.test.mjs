import test from 'node:test';
import assert from 'node:assert/strict';
import { entityProfileRows, hasProfileContent } from '../../src/domain/entity_profile.js';
import { entityRoleLetter } from '../../src/domain/entity_role_badge.js';

const data = {
  timepoints: {
    7: [
      { id: 2, time: '元丰新制', sort_order: 1082, attr_nature: '职事官', attr_system: '文官', attr_grade: '从三品' },
      { id: 1, time: '宋前期', sort_order: 960, attr_nature: '寄禄官', attr_system: '', attr_grade: '正四品上' },
      { id: 3, time: '南宋', sort_order: 1127, attr_nature: '', attr_system: '', attr_grade: '' },
    ],
  },
  entityProfiles: {
    7: {
      aliases: [{ id: 5, alias: '吏侍', kind: '简称', period: '', quotation: '②吏侍。' }],
      facts: [
        { id: 9, timepoint_id: 2, fact_type: 'duty', raw_time: '元丰新制', content: '分领左、右选', ref_title: '', quotation: '分领左、右选' },
        { id: 8, timepoint_id: 1, fact_type: 'appointment', content: '以朝官判', holder: '朝官', quotation: '以朝官判' },
      ],
    },
  },
  citations: { A5: [{ citation: '辞典第216页', quotation: '②吏侍。' }], T2: [{ citation: 'x' }] },
};

test('rows follow time order and merge class, system and grade per timepoint', () => {
  const rows = entityProfileRows(data, 7);
  assert.deepEqual(rows.classes.map(row => [row.time, row.nature, row.system, row.grade]),
    [['宋前期', '寄禄官', '', '正四品上'], ['元丰新制', '职事官', '文官', '从三品']]);
  assert.equal(rows.classes[1].citations.length, 1);
});

test('aliases, duties and appointments carry their own citations and timepoint time', () => {
  const rows = entityProfileRows(data, 7);
  assert.equal(rows.aliases[0].citations[0].citation, '辞典第216页');
  assert.equal(rows.duties[0].time, '元丰新制');
  assert.equal(rows.appointments[0].time, '时间未载', '原文无时间的事实不借用所挂时间点的纪年');
});

test('old databases without supplement data give an empty profile', () => {
  const rows = entityProfileRows({ timepoints: { 1: [{ id: 1, time: '宋初' }] } }, 1);
  assert.equal(hasProfileContent(rows), false);
});

test('personnel system decides the 官/吏 badge before older text fields', () => {
  const entity = { id: 1, type: '官职' };
  assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_system: '吏人', attr_officer_type: '官' }] }), '吏');
  assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_system: '内侍', attr_officer_type: '吏' }] }), '官');
  assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_officer_type: '公吏' }] }), '吏');
});
