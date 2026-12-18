import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { buildYearSnapshot, createYearEndHierarchyLiteReader } from '../../src/domain/snapshot.js';
import { buildInstitutionSkeleton, collectInstitutionScope, dropInheritedRevivals, enrichInstitutionData, resolveInstitutionRange, rootRenameIdentity } from '../../scripts/build_institution_evolution.mjs';
import { correctDirectData } from '../../scripts/build_evolution_semantics.mjs';

const point = (id, entityId, year, event = '存续记载', eventType = 'record', effect = 'preserve') => ({
  id, entity_id: entityId, time: year == null ? '宋代，年月未载' : `${year}年`, raw_time: year == null ? '宋代，年月未载' : `${year}年`,
  year_start: year, year_end: year, time_type: year == null ? 'undated' : 'exact',
  event, event_type: eventType, lifecycle_effect: effect, quotation: '辞典原文', prev_id: null, succ_id: null,
});
const edge = (id, parent, child, source, target) => ({ id, parent, child, periods: [], states: [{ id, subject_timepoint_id: source, object_timepoint_id: target }] });
function fixture() {
  const points = [point(11, 1, 1000, '始置', 'establish', 'activate'), point(12, 1, 1010, '罢', 'abolish', 'deactivate'), point(13, 1, 1012, '复置', 'restore', 'activate'),
    point(21, 2, 1000), point(31, 3, 1002), point(41, 4, 1005), point(51, 5, 1005), point(61, 6, null), point(71, 7, null), point(81, 8, 1000)];
  const entities = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, title: id === 1 ? '甲寺' : id === 6 ? '甲寺丞' : `机构${id}`, type: id === 6 ? '官职' : '机构' }));
  const timepoints = Object.fromEntries(entities.map((entity) => [entity.id, points.filter((p) => p.entity_id === entity.id)]));
  return { entities, timepoints, hierarchyEdges: [edge(101, 1, 2, 11, 21), edge(102, 2, 3, 21, 31), edge(104, 4, 5, 41, 51), edge(107, 1, 7, 71, 71)],
    staffEdges: [{ id: 106, org: 1, official: 6, staff_quota: 2, staff_type: '官', periods: [], states: [{ id: 106, subject_timepoint_id: 61, object_timepoint_id: 61 }] }],
    evolutionEdges: [{ id: 105, source: 2, target: 4, periods: [], states: [{ id: 105, subject_timepoint_id: 21, object_timepoint_id: 41 }] }],
    collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [] };
}

test('机构 ID 决定范围；上下级深度有界，关系外端点不扩成另一整棵树', () => {
  const data = fixture();
  const scope = collectInstitutionScope(data, 1, { maxDepth: 2 });
  assert.deepEqual([...scope.family].sort(), [1, 2, 3, 7]);
  assert.deepEqual([...scope.related], [4]);
  assert.equal(scope.orgIds.includes(5), false);
  assert.deepEqual([...scope.officials], [6]);
  data.hierarchyEdges.reverse(); data.evolutionEdges.reverse();
  assert.deepEqual(collectInstitutionScope(data, 1, { maxDepth: 2 }).orgIds, scope.orgIds);
  assert.equal(collectInstitutionScope(data, 1, { maxDepth: 1 }).family.has(3), false);
  assert.throws(() => collectInstitutionScope(data, 6), /不是机构/);
});

test('显示时间范围由当前候选机构记录确定，不受关系图外长历史影响', () => {
  const data = fixture();
  data.timepoints[4].push(point(42, 4, 1270));
  const scope = collectInstitutionScope(data, 1);
  assert.deepEqual(resolveInstitutionRange(data, scope), [1000, 1013]);
  assert.deepEqual(resolveInstitutionRange(data, scope, { start: 960, end: 1280 }), [960, 1280]);
});

test('复用官职的图外早晚历史不扩大窗口，绑定本机构的编制端点仍保留', () => {
  const data = fixture();
  data.timepoints[6] = [point(61, 6, 1001, '本寺置官', 'establish', 'activate'),
    point(62, 6, 970, '他机构的早期记载'), point(63, 6, 1212, '他机构改置此官')];
  data.staffEdges[0].states = [{ id: 106, subject_timepoint_id: 11, object_timepoint_id: 61 }];
  // The late record is explicitly bound to another institution, not just named so in prose.
  data.staffEdges.push({ id: 110, org: 8, official: 6, periods: [], states: [{ id: 110, subject_timepoint_id: 81, object_timepoint_id: 63 }] });
  const scope = collectInstitutionScope(data, 1);
  assert.deepEqual(resolveInstitutionRange(data, scope), [1000, 1013]);
  // Adding genuinely bound later staffing evidence must extend the window.
  data.staffEdges[0].states.push({ id: 109, subject_timepoint_id: 13, object_timepoint_id: 63 });
  assert.deepEqual(resolveInstitutionRange(data, scope), [1000, 1213]);
  assert.deepEqual(resolveInstitutionRange(data, scope, { start: 1000, end: 1015 }), [1000, 1015]);
});

test('单独打开下级机构时，范围覆盖入边上级端点，不漏掉较晚才有效的根机构截面', () => {
  const data = {
    entities: [{ id: 1, title: '上级机构', type: '机构' }, { id: 2, title: '研究机构', type: '机构' }],
    timepoints: {
      1: [point(11, 1, 1002, '始置', 'establish', 'activate'), point(12, 1, 1270)],
      2: [point(21, 2, 1001)],
    },
    hierarchyEdges: [edge(101, 1, 2, 11, 21)], staffEdges: [], evolutionEdges: [],
    collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 2);
  assert.deepEqual(out.meta.evidenceRange, [1001, 1003]);
  const root = out.orgs.find((org) => org.id === 2);
  assert.equal(root.displayOmission, null);
  // 自身见存早于上级关系生效：先保留无有效上级的一段，再展示真实隶属。
  assert.deepEqual(root.intervals.map((span) => [span.start, span.end, span.parents]), [[1001, 1002, []], [1002, out.meta.range[1], [1]]]);
  assert.deepEqual(out.orgs.map((org) => org.id), [2]);
  // Explicit user bounds still win, even if they exclude the relationship date.
  assert.deepEqual(buildInstitutionSkeleton(data, 2, { start: 1001, end: 1002 }).meta.range, [1001, 1002]);
});

test('关系端点扩展显示窗口只读绑定时间点，不读外部机构其余早晚历史', () => {
  const data = fixture();
  data.timepoints[4].push(point(42, 4, 1020), point(43, 4, 1270));
  data.evolutionEdges[0].states[0].object_timepoint_id = 42;
  assert.deepEqual(resolveInstitutionRange(data, collectInstitutionScope(data, 1)), [1000, 1021]);
  data.timepoints[8].push(point(82, 8, 980), point(83, 8, 965));
  data.hierarchyEdges.push(edge(108, 8, 1, 82, 11));
  assert.deepEqual(resolveInstitutionRange(data, collectInstitutionScope(data, 1)), [980, 1021]);
});

test('单独打开统称实例时也评估派生入边的上级端点年份', () => {
  const data = fixture();
  data.timepoints[1] = [point(11, 1, 1020, '始置', 'establish', 'activate')];
  data.collectiveEntityIds = [2];
  data.hierarchyEdges = [edge(101, 1, 2, 11, 21)];
  data.collectiveInstanceEdges = [{ id: 202, collective: 2, instance: 3, periods: [],
    states: [{ id: 202, subject_timepoint_id: 21, object_timepoint_id: 31 }] }];
  data.evolutionEdges = [];
  data.staffEdges = [];
  const out = buildInstitutionSkeleton(data, 3);
  assert.deepEqual(out.meta.evidenceRange, [1002, 1021]);
  assert.equal(out.orgs[0].displayOmission, null);
  assert.deepEqual(out.orgs[0].intervals.map((span) => [span.start, span.end, span.parents]), [[1002, 1020, []], [1020, out.meta.range[1], [1]]]);
});

test('从当前时间点重建断续，不依赖旧案例；不明编制和隶属保留为显示占位', () => {
  const data = fixture();
  const out = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  const root = out.orgs.find((org) => org.id === 1);
  assert.deepEqual(root.intervals.map((span) => [span.start, span.end]), [[1000, 1010], [1012, 1015]]);
  assert.equal(root.intervals.at(-1).endLabel, '显示范围结束');
  assert.equal(out.meta.rangeEndIsDisplayCutoff, true);
  const undated = out.orgs.find((org) => org.id === 7);
  assert.equal(undated.undated, true);
  assert.deepEqual(undated.intervals[0].parents, []);
  assert.deepEqual(undated.intervals[0].displayParents, [1]);
  assert.equal(out.staff[0].id, '1:6');
  assert.equal(out.staff[0].undated, true);
  data.timepoints[1].push(point(14, 1, 1013, '改名记载', 'rename'));
  assert.equal(buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 }).orgs.find((org) => org.id === 1).events.some((event) => event.id === 14), true);
});

test('统称不伪装为机构；实例继承显示上级并保留两条原关系来源', () => {
  const data = fixture();
  data.collectiveEntityIds = [2];
  data.hierarchyEdges = [edge(101, 1, 2, 11, 21)];
  data.evolutionEdges = [];
  data.collectiveInstanceEdges = [{ id: 202, collective: 2, instance: 3, periods: [], states: [{ id: 202, subject_timepoint_id: 21, object_timepoint_id: 31 }] }];
  const out = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  assert.equal(out.orgs.some((org) => org.id === 2), false);
  assert.deepEqual(out.orgs.find((org) => org.id === 3).collectiveProvenance[0].relationIds, [101, 202]);
});

test('职责移交且 preserve 不会制造机构废止；所有引用保留', () => {
  const data = fixture();
  data.timepoints[1] = [point(11, 1, 1000, '始置', 'establish', 'activate'), point(12, 1, 1010, '部分职事归乙寺', 'duty_transfer', 'preserve')];
  data.hierarchyEdges = []; data.staffEdges = []; data.evolutionEdges = [];
  const skeleton = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  const evidence = { timepoints: data.timepoints[1], relations: [], citations: { T12: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, quotation: `引文${i}` })) }, buildRecords: {} };
  const out = enrichInstitutionData(skeleton, data, evidence);
  assert.deepEqual(out.orgs[0].intervals.map((span) => [span.start, span.end]), [[1000, 1015]]);
  assert.equal(out.orgs[0].intervals[0].exit, null);
  assert.equal(out.orgs[0].events.find((event) => event.id === 12).quotes.length, 4);
});

test('太府寺实数产物保留本机构罢复、原文证据及年月未定职责移交', () => {
  const file = new URL('../../public/institution-evolution/data/taifusi/data.json', import.meta.url);
  if (!fs.existsSync(file)) return;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const root = data.orgs.find((org) => org.id === 608);
  assert.equal(data.meta.case.rootTitle, '太府寺');
  assert.ok(root.intervals.some((span) => span.end > 1129 && span.end < 1130 && span.exit?.evidenceIds.includes('T6348')));
  assert.ok(root.intervals.some((span) => span.start >= 1131 && span.start < 1132));
  assert.ok(root.events.some((event) => event.id === 6350 && event.quotation && event.quotes.length));
  const duty = data.links.find((link) => link.id === 3366);
  assert.equal(duty.semanticKind, 'duty_transfer');
  assert.equal(duty.moment, null);
  assert.ok(data.relationEvidence.R3366.quotation);
  assert.ok(root.intervals.every((span) => span.end !== 0));
});

test('通用导出按改名事件端点定年，不以来源始置年替代；区间外关系仍保留', () => {
  const data = fixture();
  data.timepoints[2] = [point(21, 2, 1000, '始置', 'establish', 'activate')];
  data.timepoints[4] = [point(41, 4, 1005, '由机构2改名为机构4', 'rename', 'activate')];
  const skeleton = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  assert.equal(skeleton.links[0].moment, null);
  const evidence = {
    timepoints: Object.values(data.timepoints).flat(),
    relations: [{ id: 105, subject_id: 21, object_id: 41, relation_type: '前后演变' }],
    citations: { R105: [{ id: 1, quotation: '1005年由机构2改名为机构4。' }] }, buildRecords: {},
  };
  const out = enrichInstitutionData(skeleton, data, evidence);
  assert.equal(out.links[0].moment, 1005);
  assert.equal(out.links[0].sourceMoment, 1000);
  assert.equal(out.links[0].targetMoment, 1005);
  assert.equal(out.links.length, 1);
  assert.ok(out.relationEvidence.R105.citations.length);
  assert.equal(out.relationDisplayDiagnostics.length, 1);
});

test('默认遍历全部下属并防环；限定层级列出省略对象且顺序稳定', () => {
  const data = fixture();
  data.hierarchyEdges.push(edge(108, 3, 8, 31, 81), edge(109, 8, 1, 81, 11));
  const scope = collectInstitutionScope(data, 1);
  assert.ok(scope.family.has(8));
  assert.equal(scope.depth.get(8), 3);
  assert.deepEqual(scope.excludedByDepth, []);
  const bounded = collectInstitutionScope(data, 1, { maxDepth: 2 });
  assert.deepEqual(bounded.excludedByDepth, [{ id: 8, title: '机构8', hierarchyDepth: 3 }]);
  data.hierarchyEdges.reverse();
  assert.deepEqual(collectInstitutionScope(data, 1).orgIds, scope.orgIds);
  // Acyclic live hierarchy verifies that deep descendants receive real intervals.
  data.hierarchyEdges = data.hierarchyEdges.filter(item => item.id !== 109);
  const out = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  assert.equal(out.meta.scope.depthMode, 'all');
  assert.ok(out.orgs.find(item => item.id === 8).intervals.some(span => !span.displayOnly));
});

test('官职独立时间点、品级、官吏属性与全部引文均保存，不依赖编制关系端点', () => {
  const data = fixture();
  data.timepoints[6].push({ ...point(62, 6, 1008, '官品改为正二品', 'staffing_change'), attr_grade: '正二品', attr_officer_type: '官', attr_category: '文官' });
  const skeleton = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  const evidence = { timepoints: Object.values(data.timepoints).flat(), relations: [
    { id: 105, subject_id: 21, object_id: 41, relation_type: '前后演变', quotation: '机构2改名机构4' },
  ], citations: { T62: [{ id: 901, quotation: '官品改为正二品', citation: '原书' }] }, buildRecords: {} };
  const out = enrichInstitutionData(skeleton, data, evidence);
  const official = out.officialDetails[6];
  assert.equal(official.type, '官职');
  assert.equal(official.timepoints.length, 2);
  const grade = official.timepoints.find(item => item.id === 62);
  assert.equal(grade.attr_grade, '正二品');
  assert.equal(grade.attr_officer_type, '官');
  assert.equal(grade.attr_category, '文官');
  assert.equal(grade.citations[0].citation, '原书');
  assert.deepEqual(official.staffingIds, ['1:6']);
  assert.equal(out.orgs[0].events.some(item => item.id === 62), false);
});

test('范围外的明确设撤机构和编制保留记录但不补年月未定条带', () => {
  const data = fixture();
  data.evolutionEdges = [];
  data.timepoints[2] = [point(21, 2, 1000, '始置', 'establish', 'activate'), point(22, 2, 1010, '罢', 'abolish', 'deactivate')];
  data.timepoints[6] = [point(61, 6, 1000, '置官', 'establish', 'activate'), point(62, 6, 1010, '罢官', 'abolish', 'deactivate')];
  data.staffEdges[0].states = [{ id: 106, subject_timepoint_id: 11, object_timepoint_id: 61 }];
  const out = buildInstitutionSkeleton(data, 1, { start: 1020, end: 1030 });
  const org = out.orgs.find(item => item.id === 2);
  assert.deepEqual(org.intervals, []);
  assert.equal(org.undated, false);
  assert.equal(org.displayOmission.status, 'outside_range');
  assert.deepEqual(org.outsideRangeEvents.map(item => item.id), [21, 22]);
  const staff = out.staff.find(item => item.official === 6);
  assert.deepEqual(staff.intervals, []);
  assert.equal(staff.undated, false);
  assert.equal(staff.displayOmission.status, 'outside_range');
  // A genuinely undated subordinate remains evidence-only dashed context.
  assert.equal(out.orgs.find(item => item.id === 7).intervals[0].displayOnly, true);
});

test('有范围内定年但无有效归属截面的对象不冒充年月未定', () => {
  const data = fixture();
  data.evolutionEdges = [];
  data.timepoints[1] = [point(11, 1, 1000, '罢', 'abolish', 'deactivate')];
  data.timepoints[2] = [point(21, 2, 1005, '记载')];
  const out = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1015 });
  const child = out.orgs.find(item => item.id === 2);
  assert.deepEqual(child.intervals, []);
  assert.equal(child.displayOmission.status, 'no_visible_snapshot');
});

function renameFixture() {
  const entities = [1, 2, 3, 4, 5].map(id => ({ id, title: `机构${id}`, type: '机构' }));
  const timepoints = {
    1: [point(11, 1, 1000, '始置', 'establish', 'activate'), point(12, 1, 1010, '改名机构2', 'rename', 'deactivate'), point(13, 1, 1020, '复称机构1', 'rename', 'activate')],
    2: [point(21, 2, 1010, '由机构1改名', 'rename'), point(22, 2, 1020, '改回机构1', 'rename', 'deactivate')],
    3: [point(31, 3, 1011, '始置', 'establish', 'activate')],
    4: [point(41, 4, 1015, '并入机构4', 'incorporate')],
    5: [point(51, 5, 1015)],
  };
  const evolution = (id, source, target, a, b) => ({ id, source, target, periods: [], states: [{ id, subject_timepoint_id: a, object_timepoint_id: b }] });
  return { entities, timepoints, hierarchyEdges: [edge(103, 2, 3, 21, 31), edge(145, 4, 5, 41, 51)], staffEdges: [],
    evolutionEdges: [evolution(112, 1, 2, 12, 21), evolution(121, 2, 1, 22, 13), evolution(124, 2, 4, 21, 41)],
    collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [] };
}

test('严格改名链包含改回循环、后继下属，保留选择根与关系证据，第三方并入机构不扩子树', () => {
  const data = renameFixture();
  const scope = collectInstitutionScope(data, 1);
  assert.deepEqual([...scope.rootIdentityIds], [1, 2]);
  assert.deepEqual([...scope.family].sort(), [1, 2, 3]);
  assert.deepEqual([...scope.related], [4]);
  assert.equal(scope.orgIds.includes(5), false);
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.case.rootIds, [1]);
  assert.deepEqual(out.meta.case.rootIdentityIds, [1, 2]);
  assert.deepEqual(out.roots, [1, 2]);
  assert.deepEqual(out.meta.scope.rootIdentityEvidence.map(e => e.relationId), [112, 121]);
  assert.equal(out.orgs.find(o => o.id === 2).scopeRole, 'root');
  assert.ok(out.orgs.find(o => o.id === 3).intervals.some(span => span.start === 1011 && span.parents.includes(2)));
  assert.ok(out.orgs.find(o => o.id === 3).intervals.some(span => span.start === 1020 && span.parents.includes(1)));
  assert.deepEqual(rootRenameIdentity(data, 2).ids, [2, 1]);
});

test('单端改名、改置合并、年月日精度不一致与同时竞争后继不构成根身份', () => {
  const rejected = data => assert.deepEqual(rootRenameIdentity(data, 1).ids, [1]);
  for (const mutation of [
    data => { data.timepoints[2][0].event_type = 'reorganize'; },
    data => { data.timepoints[2][0].event = '由机构1合并改名'; },
    data => { data.timepoints[2][0].time_type = 'bounded'; },
    data => { data.timepoints[1][1].month = 2; data.timepoints[2][0].month = 2; data.timepoints[2][0].day = 1; },
    data => { data.timepoints[1][1].lifecycle_effect = 'preserve'; },
    data => { data.timepoints[4][0] = point(41, 4, 1010, '合并', 'merge'); data.evolutionEdges.push({ id: 114, source: 1, target: 4, states: [{ id: 114, subject_timepoint_id: 12, object_timepoint_id: 41 }] }); },
  ]) {
    const data = renameFixture();
    data.evolutionEdges = [data.evolutionEdges[0]];
    mutation(data);
    rejected(data);
  }
});

test('两端同为同一年代区间（如庆历初 1041–1043）的改名构成根身份，区间不同则拒绝', () => {
  const bounded = (data, end) => {
    for (const p of [data.timepoints[1][1], data.timepoints[2][0]]) Object.assign(p, { time_type: 'bounded', year_start: 1010, year_end: end });
  };
  const data = renameFixture();
  data.evolutionEdges = [data.evolutionEdges[0]];
  bounded(data, 1012);
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1, 2]);
  const mismatched = renameFixture();
  mismatched.evolutionEdges = [mismatched.evolutionEdges[0]];
  bounded(mismatched, 1012);
  mismatched.timepoints[2][0].year_end = 1013;
  assert.deepEqual(rootRenameIdentity(mismatched, 1).ids, [1]);
});

function boundedRenameFixture() {
  const data = renameFixture();
  data.evolutionEdges = [data.evolutionEdges[0]];
  data.timepoints[2] = [data.timepoints[2][0]];
  data.hierarchyEdges = [];
  for (const p of [data.timepoints[1][1], data.timepoints[2][0]]) Object.assign(p, { time_type: 'bounded', year_start: 1010, year_end: 1012 });
  data.timepoints[2][0].lifecycle_effect = 'activate';
  return data;
}

test('年代区间改名：新名从区间锚点起算，旧名仍在的区间内不另画新名的可能存在段', () => {
  const data = boundedRenameFixture();
  const out = buildInstitutionSkeleton(data, 1);
  const renamed = out.orgs.find(org => org.id === 2);
  assert.ok(renamed.existence.length > 0);
  assert.ok(renamed.existence.every(part => part.start >= 1012), JSON.stringify(renamed.existence));
  assert.ok(renamed.intervals.every(span => span.start >= 1012), JSON.stringify(renamed.intervals));
  assert.equal(renamed.intervals[0].startLabel, '1012年');
});

test('年代区间改名不得遮蔽新名在区间内的独立确切见存', () => {
  const data = boundedRenameFixture();
  data.timepoints[2].push(point(24, 2, 1011, '独立确切见存', 'record', 'attest'));
  assert.equal(buildYearSnapshot(data, 1011).possibleEntityIds.has(2), false);
  const renamed = buildInstitutionSkeleton(data, 1).orgs.find(org => org.id === 2);
  assert.ok(renamed.events.some(e => e.id === 24));
  assert.ok(renamed.existence.some(p => p.start <= 1011 && p.end > 1011 && p.state === 'certain'));
  assert.equal(renamed.intervals[0].start, 1011);
  assert.equal(renamed.intervals[0].startLabel, '1011年');
});

test('改名锚点不能裁掉新名另有明确隶属的先前截面', () => {
  const data = renameFixture();
  data.evolutionEdges = [data.evolutionEdges[0]];
  data.timepoints[2].unshift(point(24, 2, 1003, '已属机构1', 'affiliation_change', 'attest'));
  data.hierarchyEdges = [edge(120, 1, 2, 11, 24)];
  const child = buildInstitutionSkeleton(data, 1).orgs.find(org => org.id === 2);
  assert.ok(child.intervals.some(span => span.start <= 1005 && span.end > 1005 && span.parents.includes(1)));
});

test('改名端点必须属于关系两端机构，同年粗精度竞争保守拒绝', () => {
  const data = renameFixture();
  data.evolutionEdges = [data.evolutionEdges[0]];
  // Normal core omits entity_id; the map container still proves ownership.
  delete data.timepoints[1][1].entity_id; delete data.timepoints[2][0].entity_id;
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1, 2]);
  data.timepoints[2][0].entity_id = 4;
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1]);
  delete data.timepoints[2][0].entity_id;
  data.evolutionEdges[0].states[0].object_timepoint_id = 41;
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1]);
  data.evolutionEdges[0].states[0].object_timepoint_id = 21;
  data.timepoints[1][1].month = 5; data.timepoints[1][1].day = 3;
  data.timepoints[2][0].month = 5; data.timepoints[2][0].day = 3;
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1, 2]);
  data.timepoints[1].push(point(14, 1, 1010, '另一条变更记载'));
  data.timepoints[4][0] = point(41, 4, 1010, '合并', 'merge');
  data.evolutionEdges.push({ id: 114, source: 1, target: 4, states: [{ id: 114, subject_timepoint_id: 14, object_timepoint_id: 41 }] });
  assert.deepEqual(rootRenameIdentity(data, 1).ids, [1]);
});

function formerChildFixture() {
  return {
    entities: [{ id: 1, title: '原属机构', type: '机构' }, { id: 2, title: '迁出机构', type: '机构' },
      { id: 3, title: '新属机构', type: '机构' }, { id: 4, title: '迁出机构官职', type: '官职' }],
    timepoints: { 1: [point(11, 1, 1000)],
      2: [point(21, 2, 1000), point(22, 2, 1010, '改隶新属机构', 'affiliation_change'), point(23, 2, 1200, '迁出后的记载')],
      3: [point(31, 3, 1000), point(32, 3, 1010)],
      4: [point(41, 4, 1200, '置官', 'establish', 'activate')] },
    hierarchyEdges: [edge(101, 1, 2, 11, 21), edge(102, 3, 2, 32, 22)],
    staffEdges: [{ id: 103, org: 2, official: 4, periods: [], states: [{ id: 103, subject_timepoint_id: 23, object_timepoint_id: 41 }] }],
    evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
}

test('曾属下级的离开后记载和编制端点不撑大窗口，退出当年和原始记录仍保留', () => {
  const data = formerChildFixture();
  assert.deepEqual(resolveInstitutionRange(data, collectInstitutionScope(data, 1)), [1000, 1201]);
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.evidenceRange, [1000, 1011]);
  const child = out.orgs.find(org => org.id === 2);
  assert.deepEqual(child.intervals.map(span => [span.start, span.end]), [[1000, 1010]]);
  assert.equal(child.events.at(-1).id, 22);
  assert.deepEqual(child.outsideRangeEvents.map(event => event.id), [23]);
  assert.equal(out.staff[0].displayOmission.status, 'outside_range');
  data.hierarchyEdges.reverse(); Object.values(data.timepoints).forEach(list => list.reverse());
  assert.deepEqual(buildInstitutionSkeleton(data, 1).meta.range, out.meta.range);
});

test('曾属下级重新归属时保留后段及其变化，不裁成首次归属', () => {
  const data = formerChildFixture();
  data.timepoints[1].push(point(12, 1, 1220));
  data.timepoints[2].push(point(24, 2, 1220, '复归原属机构', 'affiliation_change'), point(25, 2, 1225));
  data.hierarchyEdges[0].states.push({ id: 104, subject_timepoint_id: 12, object_timepoint_id: 24 });
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.evidenceRange, [1000, 1226]);
  assert.deepEqual(out.orgs.find(org => org.id === 2).intervals.map(span => [span.start, span.end]), [[1000, 1010], [1220, out.meta.range[1]]]);
});

test('根撤后明确的职事交接记载保留，不能以最后存续年裁断', () => {
  const data = formerChildFixture();
  data.timepoints[1].push(point(12, 1, 1050, '罢', 'abolish', 'deactivate'), point(13, 1, 1060, '不复置，职事交付他机构', 'record', 'deactivate'));
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.range, [1000, 1061]);
  const root = out.orgs.find(org => org.id === 1);
  assert.equal(root.intervals.at(-1).end, 1050);
  assert.equal(root.events.at(-1).id, 13);
});

test('显式范围优先，单侧范围仅精化另一端', () => {
  const data = formerChildFixture();
  assert.deepEqual(buildInstitutionSkeleton(data, 1, { start: 960, end: 1250 }).meta.range, [960, 1250]);
  assert.deepEqual(buildInstitutionSkeleton(data, 1, { start: 960 }).meta.evidenceRange, [960, 1011]);
  assert.deepEqual(buildInstitutionSkeleton(data, 1, { end: 1250 }).meta.range, [1000, 1250]);
});

test('根直接绑定的较晚编制证据不因未见有效截面被裁掉', () => {
  const data = formerChildFixture();
  data.staffEdges[0].org = 1;
  data.staffEdges[0].states[0].subject_timepoint_id = 11;
  assert.deepEqual(buildInstitutionSkeleton(data, 1).meta.evidenceRange, [1000, 1201]);
});

test('全部未定年时不凭范围精化伪造精确存续', () => {
  const data = formerChildFixture();
  Object.values(data.timepoints).forEach(list => list.forEach(p => Object.assign(p, { year_start: null, year_end: null, time_type: 'undated', time: '年月未定' })));
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.range, [960, 1280]);
  assert.ok(out.orgs.every(org => org.undated));
});

test('后来关系复用下属旧端点时按关系生效时间判断，不借旧归属扩大窗口', () => {
  const data = formerChildFixture();
  // At 1200 this office is attached to the former child, reusing its old 1000 point.
  data.staffEdges[0].states[0].subject_timepoint_id = 21;
  data.timepoints[3].push(point(33, 3, 1200));
  data.hierarchyEdges[1].states.push({ id: 105, subject_timepoint_id: 33, object_timepoint_id: 21 });
  assert.deepEqual(buildInstitutionSkeleton(data, 1).meta.evidenceRange, [1000, 1011]);
});

test('精化复用的区间与显式窄窗口重新计算一致', () => {
  for (const data of [formerChildFixture(), fixture()]) {
    const refined = buildInstitutionSkeleton(data, 1);
    const recomputed = buildInstitutionSkeleton(data, 1, { start: refined.meta.range[0], end: refined.meta.range[1] });
    // 区间与存在状态必须一致；记载归属与无截面原因按证据窗口划分，显式窗口则以所给范围为准，二者不比
    const shape = (rows) => rows.map(({ events, outsideRangeEvents, displayOmission, ...row }) => row);
    assert.deepEqual(shape(refined.orgs), shape(recomputed.orgs));
    assert.deepEqual(shape(refined.staff), shape(recomputed.staff));
    assert.deepEqual(refined.links, recomputed.links);
  }
});

function independentOfficeRecordFixture() {
  return {
    entities: [{ id: 1, title: '粮料院', type: '机构' }, { id: 2, title: '粮料院使', type: '官职' }],
    timepoints: { 1: [point(11, 1, 960)], 2: [point(21, 2, 960), point(22, 2, 973, '始命文臣知院事')] },
    hierarchyEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
    staffEdges: [{ id: 100, org: 1, official: 2, staff_type: '官', periods: [], states: [{ id: 100, subject_timepoint_id: 11, object_timepoint_id: 21 }] }],
  };
}

function renamedOfficeFixture(type = '官职') {
  const data = independentOfficeRecordFixture();
  data.entities.push({ id: 3, title: '新称', type });
  data.timepoints[2].push(point(23, 2, 980, '改称', 'rename', 'deactivate'));
  data.timepoints[3] = [point(31, 3, 980, '改称', 'rename', 'activate'), point(32, 3, 985)];
  data.evolutionEdges.push({ id: 101, source: 2, target: 3, states: [{ id: 101, subject_timepoint_id: 23, object_timepoint_id: 31 }] });
  return data;
}

test('官职改称后沿革与截面同显新称，原编制与改称各自的关系和引文仍可追溯', () => {
  const data = renamedOfficeFixture();
  assert.deepEqual(buildYearSnapshot(data, 981).staffEdges.map(e => e.official), [3]);
  const skeleton = buildInstitutionSkeleton(data, 1);
  const out = enrichInstitutionData(skeleton, data, {
    timepoints: Object.values(data.timepoints).flat(),
    relations: [{ id: 100, subject_id: 11, object_id: 21, relation_type: '编制隶属', staff_type: '官' },
      { id: 101, subject_id: 23, object_id: 31, relation_type: '前后演变' }],
    citations: { R100: [{ id: 1, quotation: '旧名编制。' }], R101: [{ id: 2, quotation: '改称。' }] }, buildRecords: {},
  });
  const office = out.staff.find(s => s.official === 3);
  assert.ok(office);
  assert.equal(office.intervals[0].start, 980);
  assert.deepEqual(office.events.map(e => e.id), [31, 32]);
  assert.deepEqual(office.records.map(r => r.relationId), [100]);
  assert.deepEqual(office.intervals[0].evidenceRelationIds, [100]);
  assert.deepEqual(office.intervals[0].renameRelationIds, [101]);
  assert.equal(out.relationEvidence.R100.target, 2);
  assert.equal(out.relationEvidence.R100.citations[0].quotation, '旧名编制。');
  assert.equal(out.relationEvidence.R101.citations[0].quotation, '改称。');
});

test('连续改称按时间追溯；同额新编制接替沿用段，不随焦点、名称与输入顺序改变', () => {
  for (const shift of [0, 41]) {
    const data = renamedOfficeFixture();
    data.entities.push({ id: 4, title: '后称', type: '官职' }, { id: 5, title: '上级', type: '机构' });
    data.timepoints[3].push(point(33, 3, 990, '改称', 'rename', 'deactivate'));
    data.timepoints[4] = [point(41, 4, 990, '改称', 'rename', 'activate'), point(42, 4, 995)];
    data.timepoints[5] = [point(51, 5, 960)];
    data.hierarchyEdges.push(edge(103, 5, 1, 51, 11));
    data.evolutionEdges.push({ source: 3, target: 4, states: [{ id: 102, subject_timepoint_id: 33, object_timepoint_id: 41 }] });
    data.staffEdges.push({ org: 1, official: 4, staff_type: '官', states: [{ id: 104, subject_timepoint_id: 11, object_timepoint_id: 42 }] });
    if (shift) {
      for (const e of data.entities.reverse()) e.title = `代称${e.id}`;
      for (const list of Object.values(data.timepoints)) for (const p of list.reverse()) {
        p.year_start += shift; p.year_end += shift;
        p.raw_time = p.time = `${p.year_start}年`;
      }
      data.staffEdges.reverse();
      data.evolutionEdges.reverse();
    }
    const out = buildInstitutionSkeleton(data, shift ? 5 : 1);
    const [carried, direct] = out.staff.find(s => s.official === 4).intervals;
    assert.deepEqual([carried.start, carried.end, direct.start], [990 + shift, 995 + shift, 995 + shift]);
    assert.deepEqual(carried.renameRelationIds, [101, 102]);
    assert.equal(direct.carriedFrom, undefined);
  }
});

test('连续改称优先沿用中间称的最新自身编制，正逆序截面与沿革一致', () => {
  for (const reverse of [false, true]) {
    const data = renamedOfficeFixture();
    data.entities.push({ id: 4, title: '后称', type: '官职' });
    data.timepoints[3].push(point(33, 3, 990, '改称', 'rename', 'deactivate'));
    data.timepoints[4] = [point(41, 4, 990, '改称', 'rename', 'activate')];
    data.evolutionEdges.push({ source: 3, target: 4, states: [{ id: 102, subject_timepoint_id: 33, object_timepoint_id: 41 }] });
    data.staffEdges[0].staff_quota = 2;
    data.staffEdges.push({ org: 1, official: 3, staff_type: '官', staff_quota: 5, states: [{ id: 104, subject_timepoint_id: 11, object_timepoint_id: 32 }] });
    if (reverse) data.staffEdges.reverse();
    const [edge] = buildYearSnapshot(data, 991).staffEdges;
    const [span] = buildInstitutionSkeleton(data, 1).staff.find(s => s.official === 4).intervals;
    assert.deepEqual([edge.staff_quota, edge.id, edge.renameRelationIds], [5, 104, [102]]);
    assert.deepEqual([span.quota, span.carriedRelationId, span.renameRelationIds], [5, 104, [102]]);
  }
});

test('跨类型改名不沿用编制或机构下级；官职上下级仍独立存在', () => {
  const data = renamedOfficeFixture('机构');
  data.entities.push({ id: 4, title: '旧机构', type: '机构' }, { id: 5, title: '首官', type: '官职' },
    { id: 6, title: '属官', type: '官职' });
  data.timepoints[4] = [point(41, 4, 960), point(42, 4, 980, '改名', 'rename', 'deactivate')];
  data.timepoints[5] = [point(51, 5, 980, '改名', 'rename', 'activate')];
  data.timepoints[6] = [point(61, 6, 980)];
  data.evolutionEdges.push({ source: 4, target: 5, states: [{ id: 102, subject_timepoint_id: 42, object_timepoint_id: 51 }] });
  data.hierarchyEdges.push(edge(103, 4, 1, 41, 11), edge(104, 5, 6, 51, 61), edge(105, 5, 3, 51, 31));
  const snapshot = buildYearSnapshot(data, 981);
  assert.deepEqual(snapshot.staffEdges, []);
  assert.equal(snapshot.renamedFrom.size, 0);
  for (const snap of [snapshot, createYearEndHierarchyLiteReader(data)(981)]) {
    assert.deepEqual(snap.hierarchyEdges.map(e => [e.parent, e.child]), [[5, 6]]);
  }
  assert.deepEqual(collectInstitutionScope(data, 3).hierarchy.map(e => e.id), [103]);
  assert.equal(buildInstitutionSkeleton(data, 1).orgs[0].intervals.some(span => span.parents.includes(5)), false);
});

test('有效编制中的官职独立记载扩展机构范围并保留展示事件', () => {
  const data = independentOfficeRecordFixture();
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.evidenceRange, [960, 974]);
  assert.equal(out.staff[0].events.find(event => event.id === 22)?.time, '973年');
  assert.equal(out.orgs[0].events.some(event => event.id === 22), false);
});

test('机构罢后和官职始属本机构之前的独立记载不扩范围', () => {
  const data = independentOfficeRecordFixture();
  data.timepoints[1].push(point(12, 1, 970, '罢', 'abolish', 'deactivate'));
  data.timepoints[2].unshift(point(20, 2, 950));
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.range, [960, 971]);
  assert.equal(out.staff[0].events.some(event => event.id === 22), false);
});

test('同名官职同时属于多机构时不把无归属独立记载分给每个机构', () => {
  const data = independentOfficeRecordFixture();
  data.entities.push({ id: 3, title: '别院', type: '机构' });
  data.timepoints[3] = [point(31, 3, 960)];
  data.staffEdges.push({ id: 101, org: 3, official: 2, periods: [], states: [{ id: 101, subject_timepoint_id: 31, object_timepoint_id: 21 }] });
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.evidenceRange, [960, 961]);
  assert.equal(out.staff[0].events.some(event => event.id === 22), false);
});

test('上级短暂复置时，没有自身记载的下级不随之重现；复置期内另有记载或存续到图末的照旧', () => {
  const span = (start, end, parents = []) => ({ start, end, parents });
  const scope = { rootIdentityIds: new Set([1]) };
  const build = (rootSpans, childSpans, rootEvidence = [], childEvidence = []) => {
    const intervals = new Map([[1, rootSpans], [2, childSpans]]);
    dropInheritedRevivals(intervals, scope, new Map([[1, rootEvidence], [2, childEvidence]]), 200);
    return intervals.get(2).map(s => [s.start, s.end]);
  };
  // 根 100 年撤，150 年复置、151 年又撤：下级随复置重现的一段删去
  assert.deepEqual(build([span(0, 100), span(150, 151)], [span(10, 100, [1]), span(150, 151, [1])]), [[10, 100]]);
  // 下级在复置期内有自己的记载：保留
  assert.deepEqual(build([span(0, 100), span(150, 151)], [span(10, 100, [1]), span(150, 151, [1])], [], [150.5]),
    [[10, 100], [150, 151]]);
  // 根复置期内另有记载（不算短暂）：保留
  assert.deepEqual(build([span(0, 100), span(150, 180)], [span(10, 100, [1]), span(150, 180, [1])], [160]),
    [[10, 100], [150, 180]]);
  // 根复置后存续到图末：保留
  assert.deepEqual(build([span(0, 100), span(150, 200)], [span(10, 100, [1]), span(150, 200, [1])]),
    [[10, 100], [150, 200]]);
});

test('色带存在状态取存在与隶属中较弱者：隶属为模糊时期时到区间终点前画可能', () => {
  const vague = { ...point(12, 1, 1000, '前期隶属记载'), time: '前期', raw_time: '前期', year_end: 1010, time_type: 'bounded' };
  const data = {
    entities: [{ id: 1, title: '上级机构', type: '机构' }, { id: 2, title: '下级机构', type: '机构' }],
    timepoints: {
      1: [point(11, 1, 1000, '始置', 'establish', 'activate'), vague, point(13, 1, 1020)],
      2: [point(21, 2, 1000, '始置', 'establish', 'activate'), point(22, 2, 1020)],
    },
    hierarchyEdges: [edge(101, 1, 2, 12, 21)], staffEdges: [], evolutionEdges: [],
    collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 1, { start: 1000, end: 1021 });
  const child = out.orgs.find((org) => org.id === 2);
  // 下级本身 1000 年确切始置，但隶属只知“前期”（1000—1010），1010 年起才确定。
  assert.deepEqual(child.existence.map((segment) => [segment.start, segment.end, segment.state]),
    [[1000, 1010, 'possible'], [1010, 1021, 'certain']]);
});

test('复置后再无记载的机构：显示范围与层级图一致延到截面仍存在的末端，证据窗口不变', () => {
  const data = {
    entities: [{ id: 1, title: '冰井务', type: '机构' }],
    timepoints: { 1: [point(11, 1, 961, '设置', 'establish', 'activate'), point(12, 1, 1072, '罢置', 'abolish', 'deactivate'), point(13, 1, 1073, '复置', 'restore', 'activate')] },
    hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.evidenceRange, [961, 1074]);
  assert.ok(out.meta.range[1] > 1074);
  const org = out.orgs[0];
  assert.equal(org.intervals.at(-1).end, out.meta.range[1]);
  // 尾段按截面状态显示（推定、弱推定），不冒充确定存在
  assert.ok(org.existence.some((part) => part.start >= 1074 && part.state !== 'certain'));
  assert.deepEqual(org.events.map((event) => event.id), [11, 12, 13]);
});

test('罢废后不再延长显示范围', () => {
  const data = {
    entities: [{ id: 1, title: '某司', type: '机构' }],
    timepoints: { 1: [point(11, 1, 961, '设置', 'establish', 'activate'), point(12, 1, 1072, '罢', 'abolish', 'deactivate')] },
    hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.range, out.meta.evidenceRange);
});

test('导出直属下级的多跳外部归属轨迹与外部上级存续，不拉宽根机构窗口', () => {
  const data = {
    entities: [
      { id: 1, title: '甲司', type: '机构' },
      { id: 2, title: '属场', type: '机构' },
      { id: 3, title: '提举司', type: '机构' },
      { id: 4, title: '将作监', type: '机构' },
    ],
    timepoints: {
      1: [point(11, 1, 960, '始置', 'establish', 'activate'), point(12, 1, 1082, '罢', 'abolish', 'deactivate')],
      2: [point(21, 2, 960), point(22, 2, 1005, '改隶提举司', 'affiliation_change'), point(23, 2, 1082, '改隶将作监', 'affiliation_change'), point(24, 2, 1180, '南宋后期记载')],
      3: [point(31, 3, 1005, '始置', 'establish', 'activate')],
      4: [point(41, 4, 960), point(42, 4, 1082)],
    },
    hierarchyEdges: [
      edge(101, 1, 2, 11, 21),
      edge(102, 3, 2, 31, 22),
      edge(103, 4, 2, 42, 23),
    ],
    staffEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 1);
  assert.deepEqual(out.meta.range, [960, 1083]);
  const child = out.orgs.find((org) => org.id === 2);
  assert.deepEqual(child.externalAffiliations.map((item) => [item.parentId, item.parentTitle, item.start]), [
    [3, '提举司', 1005],
    [4, '将作监', 1082],
  ]);
  assert.deepEqual(out.externalParents.map((p) => p.title).sort(), ['将作监', '提举司']);
});

test('导出根与关联机构的 2–3 层上级祖先链、动态隶属区间与上级改名链，不拉宽主窗口', () => {
  const data = {
    entities: [
      { id: 10, title: '市易务', type: '机构' },
      { id: 20, title: '都提举司', type: '机构' },
      { id: 21, title: '提举务司', type: '机构' },
      { id: 30, title: '旧中枢', type: '机构' },
      { id: 31, title: '太府寺', type: '机构' },
      { id: 40, title: '尚书省', type: '机构' },
      { id: 50, title: '榷货务', type: '机构' },
      { id: 99, title: '无关旧上级', type: '机构' },
    ],
    timepoints: {
      10: [point(101, 10, 1072, '始置', 'establish', 'activate'), point(102, 10, 1074, '隶都提举司', 'affiliation_change'), point(103, 10, 1090, '存续')],
      20: [point(201, 20, 1074, '由提举务司改名', 'rename', 'activate'), point(202, 20, 1082, '改隶太府寺', 'affiliation_change')],
      21: [point(211, 21, 1074, '改名都提举司', 'rename', 'deactivate')],
      30: [point(301, 30, 1000, '始置', 'establish', 'activate'), point(302, 30, 1082, '罢', 'abolish', 'deactivate')],
      31: [point(311, 31, 1060, '始置', 'establish', 'activate'), point(312, 31, 1082, '隶尚书省', 'affiliation_change')],
      40: [point(401, 40, 1060, '始置', 'establish', 'activate')],
      50: [point(501, 50, 1070, '始置', 'establish', 'activate'), point(502, 50, 1084, '隶太府寺', 'affiliation_change')],
      99: [point(991, 99, 960, '始置', 'establish', 'activate'), point(992, 99, 970, '罢', 'abolish', 'deactivate')],
    },
    hierarchyEdges: [
      edge(1, 20, 10, 201, 102),
      edge(2, 30, 20, 301, 201),
      edge(3, 31, 20, 312, 202),
      edge(4, 40, 31, 401, 312),
      edge(5, 31, 50, 312, 502),
      edge(6, 99, 30, 991, 301),
    ],
    staffEdges: [],
    evolutionEdges: [
      { id: 200, source: 21, target: 20, periods: [], states: [{ id: 200, subject_timepoint_id: 211, object_timepoint_id: 201 }] },
      { id: 201, source: 50, target: 10, periods: [], states: [{ id: 201, subject_timepoint_id: 501, object_timepoint_id: 101 }] },
    ],
    collectiveEntityIds: [],
    collectiveInstanceEdges: [],
    changeRelations: [],
  };
  const out = buildInstitutionSkeleton(data, 10, { start: 1070, end: 1100 });
  assert.deepEqual(out.meta.range, [1070, 1100]);
  const epById = new Map((out.externalParents || []).map((ep) => [ep.id, ep]));

  // 直接上级、改名前名、两任祖父级与曾祖父级全部导出；窗口外早已罢废的无关旧上级自动裁剪
  assert.ok(epById.has(20), 'direct root parent 都提举司 included');
  assert.ok(epById.has(21), 'direct parent rename predecessor 提举务司 included');
  assert.ok(epById.has(30), 'earlier grandparent 旧中枢 included');
  assert.ok(epById.has(31), 'later grandparent 太府寺 included');
  assert.ok(epById.has(40), 'great-grandparent 尚书省 included');
  assert.equal(epById.has(99), false, 'out-of-range inactive ancestor pruned');

  const sup = epById.get(20);
  assert.equal(sup.ancestorHop, 0);
  // 按窗口内活跃时长选主上级：太府寺（1082–1100, 18 年）长于旧中枢（1074–1082, 8 年）
  assert.equal(sup.parentId, 31);
  assert.equal(sup.parentTitle, '太府寺');
  assert.deepEqual(
    sup.intervals.map((iv) => [iv.start, iv.end, iv.parents]),
    [[1074, 1082, [30]], [1082, 1100, [31]]],
  );
  assert.equal(sup.renames.length, 1);
  assert.equal(sup.renames[0].fromId, 21);
  assert.equal(sup.renames[0].toId, 20);
  assert.equal(sup.renames[0].moment, 1074);

  const grand = epById.get(31);
  assert.equal(grand.parentId, 40);
  assert.ok(grand.intervals.some((iv) => iv.start === 1082 && iv.parents.includes(40)));
  assert.ok(Array.isArray(grand.existence) && grand.existence.length > 0);
});

test('bounded 增置职位(#18)对齐区间下界、省罢职位(#19)对齐区间上界，避免产生重复官徽或漏画红叉', () => {
  const core = {
    entities: [{ id: 1, title: '三司', type: '机构' }, { id: 113, title: '判三司事', type: '官职' }],
    timepoints: {
      1: [point(10, 1, 960)],
      113: [
        { ...point(216, 113, 960, '宋初沿置', 'establish', 'activate'), time: '宋初', raw_time: '宋初', year_end: 963, time_type: 'bounded' },
        { ...point(217, 113, 1054, '至和间罢', 'abolish', 'deactivate'), time: '至和年间', raw_time: '至和年间', year_end: 1056, time_type: 'bounded' },
      ],
    },
  };
  const original = {
    meta: { range: [960, 1085] },
    orgs: [{ id: 1, title: '三司', intervals: [{ start: 960, end: 1085, parents: [] }], events: [] }],
    staff: [{ id: '1:113', org: 1, official: 113, title: '判三司事', intervals: [{ start: 960, end: 1056, quota: 1, type: '长官' }], events: [] }],
    links: [],
  };
  const evidence = {
    timepoints: [],
    relations: [],
    citations: {},
    atomicOperations: [
      { id: 230, eventId: 105, subtypeCode: 18, subtypeLabel: '增置职位', op: 'Assign', sourceIds: [1], targetIds: [113], time: { raw_time: '宋初', time_type: 'bounded', year_start: 960, year_end: 963 } },
      { id: 368, eventId: 242, subtypeCode: 19, subtypeLabel: '省罢职位', op: 'Revoke', sourceIds: [1], targetIds: [113], time: { raw_time: '至和年间', time_type: 'bounded', year_start: 1054, year_end: 1056 } },
    ],
  };
  const out = correctDirectData(original, core, evidence);
  const op18 = out.atomicOperations.find((o) => o.id === 230);
  const op19 = out.atomicOperations.find((o) => o.id === 368);
  assert.equal(op18.moment, 960);
  assert.equal(op18.timeType, 'bounded');
  assert.deepEqual([op18.yearStart, op18.yearEnd], [960, 963]);
  assert.equal(op19.moment, 1056);
  assert.equal(op19.timeType, 'bounded');
  assert.deepEqual([op19.yearStart, op19.yearEnd], [1054, 1056]);
});
