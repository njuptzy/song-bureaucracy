import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStaffRows } from '../../src/institution-evolution/layout_geometry.js';
const post = (title, ...spans) => ({ title, intervals: spans.map(([start, end, quota = null, type = '官']) => ({ start, end, quota, type })) });
const build = (...posts) => buildStaffRows(posts, { orgTitle: '某院' }).filter(row => !row.header);
const quotas = row => row.segments.map(({ start, end, quota }) => [start, end, quota]);

test('known quota does not extend into a later unknown period', () => {
  const [row] = build(post('甲官', [10, 20, 3], [20, 30]));
  assert.deepEqual(quotas(row), [[10, 20, 3], [20, 30, null]]);
  assert.equal(row.segments[1].quotaDescription, '员额未载');
  assert.deepEqual(row.changes, []);
});
test('overlapping conflicting quotas preserve both evidence and enclosing tails', () => {
  const [row] = build(post('甲官', [10, 40, 3], [20, 30, 5]));
  assert.deepEqual(quotas(row), [[10, 20, 3], [20, 30, null], [30, 40, 3]]);
  assert.match(row.segments[1].name, /3员／5员/);
  assert.equal(row.segments[1].quotaConflict, true);
  assert.deepEqual(row.changes, []);
});
test('duplicate records merge, genuine gaps remain, unknown overlaps do not split a known quota', () => {
  const [row] = build(post('甲官', [10, 20, 3], [10, 20, '3'], [20, 30, 3], [40, 50, 3], [45, 50]));
  assert.deepEqual(quotas(row), [[10, 30, 3], [40, 50, 3]]);
  assert.deepEqual(row.changes, []);
});
test('an acting post without quota does not break the main post into conflict segments', () => {
  const rows = buildStaffRows([post('某院判官', [20, 40, 2], [40, 60, 3]), post('权某院判官', [30, 60])],
    { orgTitle: '某院', orgIntervals: [{ start: 10, end: 60 }] });
  assert.deepEqual(quotas(rows[1]), [[20, 40, 2], [40, 60, 3]]);
  assert.equal(rows[1].segments.some(segment => segment.quotaConflict), false);
  assert.deepEqual(rows[1].changes.map(change => change.text), ['置判官 2员', '判官 2→3员', '随机构罢判官']);
});
test('classification changes are limited to the corresponding time intervals', () => {
  const rows = build(post('甲职', [10, 20, null, '官'], [20, 30, null, '吏']));
  assert.deepEqual(rows.map(row => [row.type, row.segments.map(s => [s.start, s.end])]), [
    ['官', [[10, 20]]], ['吏', [[20, 30]]],
  ]);
});
test('public clerks normalize to clerks, other and missing categories do not become officials', () => {
  const rows = build(post('厅从', [10, 20, null, '公吏']), post('膳工', [10, 20, 200, '工匠']),
    post('学生', [10, 20, 30, '学生']), post('未定职', [10, 20, null, null]));
  assert.deepEqual(rows.map(row => row.type), ['吏', '学生', '工匠', '未分类']);
  assert.deepEqual(rows.map(row => row.name), ['厅从', '学生', '膳工', '未定职']);
  assert.ok(rows.every(row => row.type !== '官'));
});
test('text ranges and aggregate evidence remain literal and never become NaN', () => {
  const [row] = build(post('知院事', [10, 20, '1-2'], [20, 30, '与同修撰合计6员']));
  assert.deepEqual(quotas(row), [[10, 20, '1-2'], [20, 30, '与同修撰合计6员']]);
  assert.equal(row.segments[0].displayQuota, ' 1-2员');
  assert.equal(row.segments[1].displayQuota, ' 与同修撰合计6员');
  assert.match(row.segments[1].quotaDescription, /与同修撰合计6员/);
  assert.deepEqual(row.changes, []);
});
test('only unambiguous seamless numeric changes generate quota markers', () => {
  const [row] = build(post('甲官', [10, 20, 0], [20, 30, 3], [31, 40, 5], [40, 50]));
  assert.deepEqual(row.changes, [{ moment: 20, text: '甲官 0→3员' }]);
});
test('reversed and nonfinite intervals are ignored without mutating inputs', () => {
  const p = post('甲官', [20, 10, 3], [10, 10, 3], [NaN, 20, 3], [10, 20, 3]);
  const before = structuredClone(p);
  assert.deepEqual(quotas(build(p)[0]), [[10, 20, 3]]);
  assert.deepEqual(p, before);
  assert.deepEqual(build(post('乙官', [10, 10, 3])), []);
});
test('给出机构存续段时，职位的置、罢、复置与跨机构空档的员额增减都记为编制变化', () => {
  const orgIntervals = [{ start: 960, end: 993 }, { start: 995, end: 1082 }];
  const post = (title, intervals) => ({ title, intervals: intervals.map(([start, end, quota]) => ({ start, end, quota, type: '官' })) });
  const rows = buildStaffRows([
    post('推官', [[966, 993, 1], [995, 1082, 1]]),          // 966 置；993—995 机构自身不在，不算罢，995 随机构复置
    post('判官', [[960, 993, 1], [995, 1014, 2], [1014, 1082, 3]]),  // 跨空档 1→2，相接 2→3
    post('使', [[983, 990, 1], [995, 1003, 1]]),              // 983 置、990 罢、995 复置、1003 罢
  ], { orgIntervals });
  const changes = Object.fromEntries(rows.map(row => [row.name, row.changes.map(c => `${c.moment} ${c.text}`)]));
  assert.deepEqual(changes['推官'], ['966 置推官 1员', '993 随机构罢推官', '995 随机构复置推官 1员', '1082 随机构罢推官']);
  assert.deepEqual(changes['判官'], ['960 随机构置判官 1员', '993 随机构罢判官', '995 判官 1→2员', '1014 判官 2→3员', '1082 随机构罢判官']);
  assert.deepEqual(changes['使'], ['983 置使 1员', '990 罢使', '995 复置使 1员', '1003 罢使']);
});

test('编制行按官员、吏员分组：组前一行小标题，组内各职位逐行列出，员额未载的也单独成行', () => {
  const rows = buildStaffRows([post('巡官', [10, 20]), post('某院判官', [10, 20, 2]),
    post('孔目官', [10, 20, null, '吏']), post('勾覆官', [10, 20, 1, '吏'])], { orgTitle: '某院' });
  assert.deepEqual(rows.map(row => (row.header ? `【${row.name}】` : row.name)), ['【官员】', '巡官', '判官', '【吏员】', '孔目官', '勾覆官']);
});
test('机构中断后恢复，职位随之重新出现的（员额未载的吏员也算）记为随机构复置', () => {
  const rows = buildStaffRows([post('孔目官', [10, 20, null, '吏'], [25, 40, null, '吏'])],
    { orgIntervals: [{ start: 10, end: 20 }, { start: 25, end: 40 }] });
  assert.deepEqual(rows.find(row => !row.header).changes.map(change => `${change.moment} ${change.text}`), ['10 随机构置孔目官', '20 随机构罢孔目官', '25 随机构复置孔目官', '40 随机构罢孔目官']);
  // 机构终点未见记载（图上截断）的不记随机构罢
  const open = buildStaffRows([post('孔目官', [10, 40, null, '吏'])], { orgIntervals: [{ start: 10, end: 40, endRecorded: false }] });
  assert.deepEqual(open.find(row => !row.header).changes.map(change => change.text), ['随机构置孔目官']);
});

test('合成一行的几条编制，同一时段取最强的状态，相邻同状态合并', () => {
  const [row] = buildStaffRows([
    { title: '判官', intervals: [{ start: 1000, end: 1050, quota: 2, type: '官' }],
      existence: [{ start: 1000, end: 1010, state: 'certain' }, { start: 1010, end: 1050, state: 'presumed' }] },
    { title: '权判官', intervals: [{ start: 1000, end: 1050, quota: null, type: '官' }],
      existence: [{ start: 1000, end: 1030, state: 'certain' }, { start: 1030, end: 1050, state: 'weak' }] },
  ], { orgTitle: '某院' }).filter(item => !item.header);
  assert.deepEqual(row.existence, [
    { start: 1000, end: 1030, state: 'certain' }, { start: 1030, end: 1050, state: 'presumed' }]);
});

test('员额由未载变为有数不切段，合成一段并写上员额', () => {
  const [row] = build(post('某院副使', [1003, 1003.5, null], [1003.5, 1082, 1]));
  assert.equal(row.segments.length, 1);
  assert.deepEqual([row.segments[0].start, row.segments[0].end, row.segments[0].quota], [1003, 1082, 1]);
});
