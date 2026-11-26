import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { familyTemporalSections, canReuseFamilyRow, canPlaceFamilyBlock, familyDescendants, familyDescendantsAt, staffSegmentGeometry, buildStaffRows } from "../../src/institution_evolution/layout.js";

// ── family_frame_geometry ──
await (async () => {
  const source = readFileSync(new URL('../../src/institution_evolution/renderer.js', import.meta.url), 'utf8');

  const extract = name => {
    const start = source.indexOf(`  function ${name}(`);
    assert.ok(start >= 0);
    return source.slice(start, source.indexOf('\n  }', start) + 4);
  };

  function geometry(items) {
    const band = { items, trunk: false };
    items.forEach(item => { item.band = band; });
    const context = vm.createContext({ familyTemporalSections,
      x: value => value, model: { links: [] }, itemByOrg: new Map(items.map(item => [item.org.id, item])),
      isUndatedMember: () => false });
    vm.runInContext(`${extract('familyBottom')}\n${extract('familyPath')}`, context);
    return { band, path: (...args) => context.familyPath(...args) };
  }

  const item = (id, parents, start, end, y) => ({
    org: { id, intervals: [{ start, end, parents }] }, y, h: 10, stripe: 10,
  });

  test('actual family contour releases a reused row after its child ends (Scheme B inner pad = 9px)', () => {
    const parent = item(2, [1], 0, 100, 0);
    const child = item(3, [2], 20, 30, 30);
    const unrelated = item(4, [1], 50, 90, 30);
    const { band, path } = geometry([parent, child, unrelated]);
    // At 50–90 the bottom stays at 10, not at the child's former bottom (30 + 10 + 9 = 49).
    assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10, { frame: true }),
      'M0,0 H100 V10 H90 V10 H50 V10 H30 V49 H20 V10 H0 Z');
  });

  test('actual family contour releases a child at its transfer boundary (Scheme B inner pad = 9px)', () => {
    const parent = item(2, [1], 0, 100, 0);
    const child = item(3, [2], 0, 40, 30);
    child.org.intervals.push({ start: 40, end: 100, parents: [1] });
    const grandchild = item(4, [3], 40, 100, 60);
    const { band, path } = geometry([parent, child, grandchild]);
    assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10, { frame: true }),
      'M0,0 H100 V10 H40 V49 H0 Z');
  });

  test('inset and open root edge preserve the temporal bottom boundary and graduated Scheme B margins', () => {
    const parent = item(2, [1], 0, 100, 0), child = item(3, [2], 20, 30, 30);
    const { band, path } = geometry([parent, child]);
    assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10,
      { frame: true, leftInset: 2, rightInset: 3, openLeft: true }),
      'M2,0 H97 V10 H30 V49 H20 V10 H2');
    // 2-level nesting (parent -> child -> grandchild) uses Scheme B mid bottom pad = 12px (60 + 10 + 12 = 82)
    const grand = item(4, [3], 20, 30, 60);
    const nested = geometry([parent, child, grand]);
    assert.equal(nested.path(nested.band, parent.org, parent.org.intervals[0], 0, 10, { frame: true }),
      'M0,0 H100 V10 H30 V82 H20 V10 H0 Z');
  });
})();

// ── family_row_reuse ──
await (async () => {
  const org = (id, start, end, parents = []) => ({ id, intervals: [{ start, end, parents }] });

  const row = (...members) => ({ chains: members.map(member => [member]) });

  test('formerly nested row can be reused after its child ends, even while parent survives', () => {
    const rows = [row(org(1, 994, 1082)), row(org(2, 1008, 1013, [1]))];
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 1032, 1075)]), true);
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 1013, 1032)]), true);
  });

  test('foreign institution cannot occupy a row enclosed by a contemporaneous family', () => {
    const rows = [row(org(1, 960, 1082)), row(org(2, 960, 1000, [1])), row(org(3, 960, 1082, [1]))];
    assert.equal(canReuseFamilyRow(rows, 1, [org(4, 1000, 1082)]), false);
    assert.equal(canReuseFamilyRow(rows, 1, [org(4, 1000, 1082, [1])]), true);
  });

  test('active grandchild extends the ancestor frame across intervening row', () => {
    const rows = [row(org(1, 0, 10)), row(org(2, 0, 10, [1])), row(), row(org(3, 0, 10, [2]))];
    assert.equal(canReuseFamilyRow(rows, 2, [org(4, 2, 3)]), false);
  });

  test('transfer only reserves former family rows while relationship is active', () => {
    const child = { id: 2, intervals: [{ start: 0, end: 5, parents: [1] }, { start: 5, end: 10, parents: [9] }] };
    const rows = [row(org(1, 0, 10)), row(), row(child)];
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 4, 5)]), false);
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 5, 10)]), true);
  });

  test('unshown or inactive parents do not create enclosing frames', () => {
    const rows = [row(org(1, 0, 3)), row(), row(org(2, 3, 10, [1, 9]))];
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 3, 10)]), true);
  });

  test('cycles terminate and still reject unrelated occupants inside active frame', () => {
    const rows = [row(org(1, 0, 10, [2])), row(), row(org(2, 0, 10, [1]))];
    assert.equal(canReuseFamilyRow(rows, 1, [org(3, 0, 10)]), false);
    assert.equal(canReuseFamilyRow(rows, 3, [org(3, 0, 10)]), true);
  });

  test('full block insertion checks that moved existing rows do not enter another family frame', () => {
    const rows = [row(org(1, 0, 10)), row(org(2, 0, 5, [1])), row(org(3, 0, 10, [1]))];
    const block = [[org(4, 5, 10, [1])], [org(5, 5, 10, [4])]];
    assert.equal(canPlaceFamilyBlock(rows, 1, block), true);
    // Foreign block inserted between the family root and a surviving lower child.
    assert.equal(canPlaceFamilyBlock(rows, 1, [[org(4, 5, 10)], [org(5, 5, 10, [4])]]), false);
  });

  test('same-level sequential reuse and empty intervals remain legal', () => {
    const rows = [row(org(1, 0, 5, [99]))];
    assert.equal(canReuseFamilyRow(rows, 0, [org(2, 5, 10, [99])]), true);
    assert.equal(canReuseFamilyRow(rows, 1, [org(2, 5, 5)]), true);
    assert.equal(canReuseFamilyRow(rows, -1, [org(2, 5, 10)]), false);
  });
})();

// ── root_family_outlets ──
await (async () => {
  const item = (id, parents, y, start = 960, end = 1082) => ({
    org: { id, intervals: [{ start, end, parents }] }, y, h: 10, stripe: 10,
  });

  test('family-frame eligibility excludes isolated merge targets and out-of-period children', () => {
    const parent = item(2, [1], 20), child = item(3, [2], 40, 980, 990);
    assert.deepEqual([...familyDescendants([parent], 2, {start: 960, end: 1082})], [2]);
    assert.deepEqual([...familyDescendants([parent, child], 2, {start: 960, end: 980})], [2]);
    assert.deepEqual([...familyDescendants([parent, child], 2, {start: 960, end: 1082})], [2, 3]);
  });

  test('temporal descendants never join parent paths from different periods', () => {
    const a = item(2, [1], 20);
    const b = item(3, [2], 40, 960, 1000);
    b.org.intervals.push({ start: 1000, end: 1082, parents: [1] });
    const c = item(4, [3], 60, 1000, 1082);
    const items = [a, b, c];
    assert.deepEqual([...familyDescendants(items, 2, { start: 960, end: 1082 })], [2, 3]);
    assert.deepEqual(familyTemporalSections(items, 2, { start: 960, end: 1082 })
      .map(section => [section.start, section.end, [...section.descendants]]),
    [[960, 1000, [2, 3]], [1000, 1082, [2]]]);
    assert.deepEqual([...familyDescendantsAt(items, 2, 1000)], [2]);
    assert.deepEqual([...familyDescendantsAt(items, 3, 1000)], [3, 4]);
    assert.deepEqual([...familyDescendantsAt(items, 3, 1082)], [3]);
  });

  test('simultaneous multilevel descendants are independent of item order and tolerate cycles', () => {
    const items = [item(4, [3], 60), item(3, [2, 4], 40), item(2, [1, 4], 20)];
    assert.deepEqual([...familyDescendantsAt(items, 2, 980)].sort(), [2, 3, 4]);
    assert.deepEqual([...familyDescendants(items, 2, { start: 970, end: 990 })].sort(), [2, 3, 4]);
    assert.deepEqual(familyTemporalSections(items, 2, { start: 970, end: 990 })
      .map(section => [section.start, section.end]), [[970, 990]]);
  });

  test('empty and reversed intervals have no temporal sections or descendant observations', () => {
    const items = [item(2, [1], 20), item(3, [2], 40)];
    for (const interval of [{ start: 980, end: 980 }, { start: 990, end: 980 }]) {
      assert.deepEqual(familyTemporalSections(items, 2, interval), []);
      assert.deepEqual([...familyDescendants(items, 2, interval)], [2]);
    }
    assert.deepEqual([...familyDescendantsAt([], 2, 980)], [2]);
    assert.deepEqual(familyTemporalSections([], 2, { start: 970, end: 990 }),
      [{ start: 970, end: 990, descendants: new Set([2]) }]);
  });
})();

// ── staff_geometry ──
await (async () => {
  const span = (start, end) => ({ start, end });

  test('short dated records render when the zoomed interval has enough pixels', () => {
    assert.deepEqual(staffSegmentGeometry(span(1000, 1000.01), span(990, 1010), year => (year - 1000) * 10000, 9),
      { start: 1000, end: 1000.01, x0: 9, x1: (1000.01 - 1000) * 10000 - 9 });
  });

  test('institution boundaries clip the record and disjoint ranges produce no cell', () => {
    assert.deepEqual(staffSegmentGeometry(span(10, 30), span(20, 40), year => year * 10, 2),
      { start: 20, end: 30, x0: 202, x1: 298 });
    assert.equal(staffSegmentGeometry(span(10, 20), span(20, 30), year => year, 0), null);
  });

  test('pixel width controls visibility without inventing time or a minimum width', () => {
    assert.equal(staffSegmentGeometry(span(10, 20), span(10, 20), year => year, 5), null);
    assert.equal(staffSegmentGeometry(span(NaN, 20), span(10, 20), year => year, 0), null);
    assert.equal(staffSegmentGeometry(span(10, 20), span(10, 20), () => Infinity, 0), null);
  });

  test('相接的两段在接缝处不内缩，存续段边缘仍内缩', () => {
    const span = { start: 0, end: 100 };
    const left = staffSegmentGeometry({ start: 0, end: 50 }, span, (year) => year, 9, 2, { joinEnd: true });
    const right = staffSegmentGeometry({ start: 50, end: 100 }, span, (year) => year, 9, 2, { joinStart: true });
    assert.deepEqual([left.x0, left.x1, right.x0, right.x1], [9, 50, 50, 91]);
  });
})();

// ── staff_rows ──
await (async () => {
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
})();

// ── staff_rows_integration ──
await (async () => {
  const source = readFileSync(new URL('../../src/institution_evolution/layout.js', import.meta.url), 'utf8');

  const start = source.indexOf('function staffRowsOf(');

  const end = source.indexOf('\nexport const staffHeightOf', start);

  function rowsFor(posts) {
    const context = vm.createContext({ buildStaffRows, runtime: { STAFF_PREFIX: '' },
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
})();
