import test from 'node:test';
import assert from 'node:assert/strict';
import {
  caseChangeFilterOptions,
  displayEventClassification,
  filterCaseChanges,
  formatAtomicOpLine,
  formatJudgmentDetails,
  isTimelineEventPending,
  renderCaseChangesList,
} from '../../src/panels/timeline_changes.js';
import { EVENT_TYPE_LABELS } from '../../src/domain/relation.js';
import { serializeChronologicalChanges } from '../../src/institution_evolution/relation_judgments.js';
import { createEvolutionChannel, EVOLUTION_MESSAGES } from '../../src/views/evolution_host/use_evolution_host.js';

test('displayEventClassification prefers specific change_type and flags pending/non-change statuses', () => {
  assert.deepEqual(
    displayEventClassification(
      { event_type: 'abolish', change_type: '归并', change_review_status: '已归类' },
      EVENT_TYPE_LABELS,
    ),
    { badge: '归并', status: '已归类', isPending: false, isNonChange: false },
  );
  assert.deepEqual(
    displayEventClassification(
      { event_type: 'rename', change_type: '待核', change_review_status: '待核' },
      EVENT_TYPE_LABELS,
    ),
    { badge: '改称', status: '待核', isPending: true, isNonChange: false },
  );
  assert.deepEqual(
    displayEventClassification(
      { event_type: 'record', change_type: '非变化', change_review_status: '非变化' },
      EVENT_TYPE_LABELS,
    ),
    { badge: '一般记载', status: '非变化', isPending: false, isNonChange: true },
  );
});

test('isTimelineEventPending detects pending status on either the timepoint or attached relations', () => {
  const rels = new Map([[20, [{ relation: { id: 1, change_review_status: '待核' } }]]]);
  assert.equal(isTimelineEventPending({ id: 10, item: { change_review_status: '待核' } }, rels), true);
  assert.equal(isTimelineEventPending({ id: 20, item: { change_review_status: '已归类' } }, rels), true);
  assert.equal(isTimelineEventPending({ id: 30, item: { change_review_status: '已归类' } }, rels), false);
});

test('formatJudgmentDetails extracts deduplicated reasons, uncertainties, conflicts, and quotes', () => {
  const details = formatJudgmentDetails({
    actions: [
      {
        type: '归并',
        reason: '元丰五年行新制，罢礼院并入太常寺。',
        uncertain: { date: '月份待考' },
        quotes: [{ text: '元丰五年五月行新制，罢礼院', page: 105, entry: '太常礼院' }],
      },
    ],
    modelCategoryConflict: true,
    modelResponses: [
      { attempt: 1, actions: [{ type: '归并', time: '元丰五年', reason: '并入太常寺' }] },
      { attempt: 2, actions: [{ type: '罢废', time: '元丰五年', reason: '直接罢废' }] },
    ],
  });
  assert.equal(details.hasContent, true);
  assert.deepEqual(details.reasons, ['元丰五年行新制，罢礼院并入太常寺。']);
  assert.ok(details.issues.includes('纪年待核：月份待考'));
  assert.ok(details.issues.includes('双模型类别分歧'));
  assert.equal(details.responses.length, 2);
  assert.equal(details.quotes.length, 1);
  assert.match(details.quotes[0].source, /第105页「太常礼院」条/);
});

test('caseChangeFilterOptions and filterCaseChanges filter by state, group, and onlyPending', () => {
  const items = [
    { id: 'T1', group: '机构存续', reviewState: '已归类' },
    { id: 'T2', group: '合并分拆', reviewState: '待核' },
    { id: 'R3', group: '名称调整', reviewState: '未判定' },
  ];
  const opts = caseChangeFilterOptions(items);
  assert.equal(opts.pendingCount, 1);
  assert.deepEqual(opts.states.map((s) => s.value), ['已归类', '待核', '未判定']);
  assert.deepEqual(filterCaseChanges(items, { onlyPending: true }).map((i) => i.id), ['T2']);
  assert.deepEqual(
    filterCaseChanges(items, { hiddenGroups: new Set(['名称调整']), hiddenStates: new Set(['已归类']) }).map((i) => i.id),
    ['T2'],
  );
});

test('serializeChronologicalChanges packs timepointIds, relationIds, entityIds, and year cleanly', () => {
  const data = {
    orgs: [{ id: 173, title: '太常礼院', scopeRole: 'root' }],
  };
  const records = [
    {
      ref: 'T360',
      title: '太常礼院',
      time: '北宋元丰五年五月',
      moment: 1082,
      date: { year_start: 1082, year_end: 1082, time_type: 'exact' },
      entityIds: [173],
      eventType: 'abolish',
      originalType: '废罢',
      summary: '罢礼院',
      actions: [{ type: '罢废', participants: ['太常礼院'], reason: '元丰改制罢礼院' }],
      quotes: [{ text: '元丰五年五月行新制，罢礼院', source: '《宋代官制辞典》第105页' }],
    },
  ];
  const serialized = serializeChronologicalChanges(records, data);
  assert.equal(serialized.items.length, 1);
  assert.deepEqual(serialized.items[0].timepointIds, [360]);
  assert.deepEqual(serialized.items[0].entityIds, [173]);
  assert.equal(serialized.items[0].year, 1082);
  assert.equal(serialized.items[0].reviewState, '已归类');
});

test('createEvolutionChannel accepts evolution:changes from embedded iframe', () => {
  assert.equal(EVOLUTION_MESSAGES['evolution:changes']?.direction, 'frame-to-host');
  const received = [];
  const fakeWindow = {};
  const channel = createEvolutionChannel({
    getWindow: () => fakeWindow,
    origin: 'http://127.0.0.1:8150',
    onMessage: (data) => received.push(data),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  const ok = channel.receive({
    source: fakeWindow,
    origin: 'http://127.0.0.1:8150',
    data: { type: 'evolution:changes', rootId: 173, items: [{ id: 'T360' }] },
  });
  assert.equal(ok, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].rootId, 173);
});

test('renderCaseChangesList returns { list, focusRow } matching both timepointIds and relationIds', () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag;
      this.attrs = {};
      this.style = {};
      this.children = [];
      this.listeners = {};
      this.textContent = '';
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    appendChild(node) { this.children.push(node); return node; }
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  }
  const fakeDoc = {
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
  };
  const container = new FakeEl('div');
  const items = [
    { id: 'T1', year: 960, timepointIds: [10], relationIds: [], type: '始置', description: '甲' },
    { id: 'R2', year: 998, timepointIds: [], relationIds: [200], type: '增置职位', description: '乙' },
  ];
  const res = renderCaseChangesList({
    document: fakeDoc,
    container,
    items,
    focusedIds: new Set(),
    focusedRelationIds: new Set([200]),
  });
  assert.ok(res.list);
  assert.equal(res.list.children.length, 2);
  assert.equal(res.focusRow, res.list.children[1]);

  // 当指定了唯一卡片 focusedCaseChangeId 时，即使同一年多条卡片共享 T359/T362，也只单独高亮所点那一张
  const sameYearContainer = new FakeEl('div');
  const sameYearItems = [
    { id: 'T359+T362#0', year: 1070, timepointIds: [359, 362], relationIds: [], type: '改置', description: '太常礼院改置为审官西院' },
    { id: 'T359#1', year: 1070, timepointIds: [359], relationIds: [], type: '分设下属机构', description: '礼院归太常寺置局' },
    { id: 'T362#2', year: 1070, timepointIds: [362], relationIds: [], type: '职事转入', description: '太常礼院将职事移交太常寺' },
  ];
  const singleRes = renderCaseChangesList({
    document: fakeDoc,
    container: sameYearContainer,
    items: sameYearItems,
    focusedCaseChangeId: 'T359#1',
    focusedIds: new Set([359, 362]),
    focusedRelationIds: new Set(),
  });
  assert.equal(singleRes.focusRow, singleRes.list.children[1]);
  assert.equal(singleRes.list.children[0].attrs.style.includes('box-shadow:inset 1px 0'), false);
  assert.equal(singleRes.list.children[1].attrs.style.includes('box-shadow:inset 1px 0'), true);
  assert.equal(singleRes.list.children[2].attrs.style.includes('box-shadow:inset 1px 0'), false);
});

test('formatJudgmentDetails formats 4-axis atomicOps cleanly even without legacy batch actions', () => {
  const details = formatJudgmentDetails({
    actions: [],
    atomicOps: [
      {
        axis: 'D',
        op: 'Rename',
        edgeKind: '',
        subtypeCode: 29,
        subtypeLabel: '机构改名',
        sources: ['御药院'],
        targets: ['内药局'],
      },
      {
        axis: 'C',
        op: 'Assign',
        edgeKind: 'E_D',
        subtypeCode: 22,
        subtypeLabel: '机构职事移交与共掌',
        sources: ['尚药局'],
        targets: ['供御汤药事'],
      },
    ],
  });
  assert.equal(details.hasContent, true);
  assert.equal(details.atomicLines.length, 2);
  assert.equal(
    formatAtomicOpLine({ axis: 'D', op: 'Rename', subtypeCode: 29, subtypeLabel: '机构改名', sources: ['御药院'], targets: ['内药局'] }),
    'D轴·名称/属性 机构改名 #29 Rename：御药院 → 内药局',
  );
  assert.match(details.atomicLines[1], /\[E_D\].*尚药局 → 供御汤药事/);
});
