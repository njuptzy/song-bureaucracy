import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entityRoleLetter, personnelKind } from '../../src/domain/entity_role_badge.js';

test('人员类型：含吏、公人、职役为吏，带官字仍作官', () => {
  assert.equal(personnelKind('吏'), '吏');
  assert.equal(personnelKind('公吏'), '吏');
  assert.equal(personnelKind('公人'), '吏');
  assert.equal(personnelKind('官或公吏'), '官');
  assert.equal(personnelKind('监官'), '官');
  assert.equal(personnelKind('乐工'), null);
});

test('徽标：机构为机；官职按当年编制、再按时间点判官吏', () => {
  assert.equal(entityRoleLetter({ id: 1, type: '机构' }), '机');
  const duliao = { id: 3275, type: '官职' };
  assert.equal(entityRoleLetter(duliao, { staffEdges: [{ official: 3275, staff_type: '吏' }] }), '吏');
  assert.equal(entityRoleLetter(duliao, { timepoints: [{ year_start: 960, attr_officer_type: '吏' }] }), '吏');
  // 专知官：当年在两处编制，一处记官或公吏，则作官
  assert.equal(entityRoleLetter(duliao, { staffEdges: [{ official: 3275, staff_type: '吏' }, { official: 3275, staff_type: '官或公吏' }] }), '官');
  // 按年份取最近的时间点
  const points = [{ year_start: 960, attr_officer_type: '职事官' }, { year_start: 1100, attr_officer_type: '公吏' }];
  assert.equal(entityRoleLetter(duliao, { timepoints: points, year: 1000 }), '官');
  assert.equal(entityRoleLetter(duliao, { timepoints: points, year: 1120 }), '吏');
  assert.equal(entityRoleLetter({ id: 9, type: '官职' }), '官');
  // 当年无编制、时间点无人员类型：退到各年全部编制
  assert.equal(entityRoleLetter(duliao, { allStaffEdges: [{ official: 3275, staff_type: '吏' }] }), '吏');
});

test('徽标：统称作“统”', () => {
  assert.equal(entityRoleLetter({ id: 5, type: '机构' }, { collectiveIds: new Set([5]) }), '统');
  assert.equal(entityRoleLetter({ id: 6, type: '机构' }, { collectiveIds: new Set([5]) }), '机');
});
