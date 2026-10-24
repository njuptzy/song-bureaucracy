import test from 'node:test';
import assert from 'node:assert/strict';
import { affiliationText, bandHtml, openDrawer } from './common.js';

const org = {id: 1, title: '某院', events: [], intervals: []};
const model = {orgs: [org], roots: [], links: [], orgById: new Map([[1, org]]), staffByOrg: new Map(), entityTitles: {2: '甲司', 3: '乙司'}};
test('未定年两段隶属在详情中保留先后原记载，不冒充同时分隶或960年的事实', () => {
  const interval = {start: 960, end: 1082, startLabel: '宋初', endLabel: '元丰', parents: [], displayOnly: true,
    affiliationRecords: [{parent: 2, targetTime: {raw_time: '先隶甲司（未载年月）'}}, {parent: 3, targetTime: {raw_time: '后隶乙司（未载年月）'}}]};
  const html = bandHtml(model, {org, interval}, 1000);
  assert.match(html, /年月未定/); assert.match(html, /先隶甲司/); assert.match(html, /后隶乙司/);
  assert.doesNotMatch(html, /分隶|960|1000年|最高机构/);
  assert.match(affiliationText(model, org, {parents: []}), /上级未载/);
});
test('截面退出不能在提示中称为废止', () => {
  const interval = {start: 960, end: 993, startLabel: '宋初', endLabel: '淳化四年', parents: [2],
    exit: {kind: '移出', semanticKind: 'scope_exit', to: []}};
  const html = bandHtml(model, {org, interval}, 990);
  assert.match(html, /非废止结论/); assert.doesNotMatch(html, /撤销|改隶/);
});
test('详情完整保留长引文及关系自身的证据', () => {
  const nodes = new Map(['tooltip', 'side-detail', 'side-timeline'].map((id) => [id, {innerHTML: '', hidden: false}]));
  const savedDocument = globalThis.document, savedEvent = globalThis.CustomEvent;
  globalThis.document = {getElementById: (id) => nodes.get(id), dispatchEvent: () => {}};
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
  try {
    const longQuote = '原文'.repeat(120) + '引文末尾仍应保留';
    const subject = {...org, events: [{time: '某年', event: '某事件', quotes: [{quotation: longQuote, citation: '词条出处'}]}]};
    openDrawer({...model, links: [{id: 8, source: 1, target: 2, sourceTitle: '某院', targetTitle: '甲司', semanticKind: 'unclassified',
      quotation: '关系本身的引文', citations: [{quotation: '关系引用原文', citation: '关系独立出处'}]}]}, subject);
    assert.match(nodes.get('side-timeline').innerHTML, /引文末尾仍应保留/);
    assert.match(nodes.get('side-detail').innerHTML, /关系本身的引文/);
    assert.match(nodes.get('side-detail').innerHTML, /关系独立出处/);
  } finally { globalThis.document = savedDocument; globalThis.CustomEvent = savedEvent; }
});
