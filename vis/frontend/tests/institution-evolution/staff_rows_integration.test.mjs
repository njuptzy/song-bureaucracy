import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildStaffRows } from '../../src/institution-evolution/layout_geometry.js';

const source = readFileSync(new URL('../../src/institution-evolution/ribbon_layout.js', import.meta.url), 'utf8');
const start = source.indexOf('function staffRowsOf(');
const end = source.indexOf('\nconst staffHeightOf', start);
function rowsFor(posts) {
  const context = vm.createContext({ buildStaffRows, STAFF_PREFIX: '',
    STAFF_ROLE_ORDER: { 属官: 2 }, staffRole: () => '属官' });
  vm.runInContext(source.slice(start, end), context);
  return context.staffRowsOf({ staffByOrg: new Map([[1, posts]]) }, { id: 1, title: '某院' });
}
test('renderer staff rows list successive offices on their own rows under a group header', () => {
  const rows = rowsFor([
    { title: '甲官', intervals: [{ start: 10, end: 20, quota: null, type: '官' }] },
    { title: '乙官', intervals: [{ start: 20, end: 30, quota: null, type: '官' }] },
  ]);
  assert.deepEqual(rows.map(row => (row.header ? `【${row.name}】` : row.segments.map(s => [s.start, s.end, s.name]))), [
    '【官员】', [[10, 20, '甲官']], [[20, 30, '乙官']],
  ]);
});
test('renderer clerk rows keep a known quota separate from a later unknown quota', () => {
  const rows = rowsFor([{ title: '甲吏', intervals: [
    { start: 10, end: 20, quota: 3, type: '吏' },
    { start: 20, end: 30, quota: null, type: '吏' },
  ] }]);
  assert.equal(rows[0].header && rows[0].name, '吏员');
  assert.deepEqual(rows[1].segments.map(s => [s.start, s.end, s.quota]), [[10, 20, 3], [20, 30, null]]);
});
