import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDictionaryHtml, renderEvidenceHtml } from './timescape_evidence.js';

test('entity details render full sections, merged fields, and extra source fields', () => {
  const html = renderDictionaryHtml({ dictionary: { 三司: {
    page: 12, summary: '摘要不应代替原文', text: '机构定义',
    origin: '完整沿革\n下一行', duty: '完整沿革\n下一行',
    mergedSections: { duty: { key: '职源及职掌', with: 'origin' } },
    children: '下属机构原文', office: '衙署原文', extraSections: [['其他字段', '额外原文']],
  } } });
  assert.match(html, /机构定义/);
  assert.match(html, /职源与沿革、职掌/);
  assert.equal(html.split('完整沿革').length - 1, 1);
  assert.match(html, /下属机构原文/);
  assert.match(html, /衙署原文/);
  assert.match(html, /额外原文/);
  assert.doesNotMatch(html, /摘要不应代替原文/);
});

test('entity without a same-title entry uses entityDictionarySources', () => {
  const html = renderDictionaryHtml({ dictionary: {}, entityDictionarySources: { 42: [{
    sourceEntry: '勾院', sourcePage: '18', decision: '依该词条记载建置',
    entries: [{ id: 7, title: '勾院', page: 18, originalText: '盐铁、户部勾院的完整原文' }],
  }] } });
  assert.match(html, /“勾院”/);
  assert.match(html, /实体来源/);
  assert.match(html, /盐铁、户部勾院的完整原文/);
  assert.match(html, /依该词条记载建置/);
  assert.doesNotMatch(html, /暂未关联/);
});

test('relation response preserves complete originalText rather than clipped section fields', () => {
  const originalText = `词条首段\n职源与沿革：${'完整记载'.repeat(400)}\n最后一行`;
  const html = renderEvidenceHtml([{ relationId: 8, relationshipSources: { 8: [{
    sourceEntry: '甲机构', sourcePage: '10', entries: [{
      id: 1, title: '甲机构', page: 10, text: '词条首段',
      origin: '截断摘要', summary: '摘要', originalText,
    }],
  }] } }], { relationIds: [8] });
  assert.ok(html.includes(originalText));
  assert.match(html, /关系来源/);
  assert.doesNotMatch(html, /截断摘要/);
  assert.doesNotMatch(html, /暂未关联到可读取的词条原文/);
});

test('multiple real relation sources retain their own titles and pages', () => {
  const html = renderEvidenceHtml([{ relationshipSources: { 8: [{
    sourceEntry: '甲/乙', sourcePage: '10-11', entries: [
      { title: '甲', page: 10, originalText: '甲原文' },
      { title: '乙', page: 11, originalText: '乙原文' },
    ],
  }], 9: [{ sourceEntry: '无关词条', entries: [{ title: '无关词条', originalText: '不应展示' }] }] } }], { relationIds: [8] });
  assert.match(html, /“甲” · 第 10 页/);
  assert.match(html, /“乙” · 第 11 页/);
  assert.match(html, /甲原文/);
  assert.match(html, /乙原文/);
  assert.doesNotMatch(html, /不应展示/);
});

test('citations include only requested T/R targets and deduplicate endpoint responses', () => {
  const citation = { id: 1, citation: '《宋史》卷一', quotation: '所选事件引文', note: '核对注记', conflict_flag: 1 };
  const payload = { citations: {
    T3: [citation], R8: [{ citation: '另一出处', quotation: '所选关系引文' }],
    T4: [{ citation: '无关出处', quotation: '邻近时间点引文' }],
    R9: [{ quotation: '其他关系引文' }], V3: [{ quotation: '不同目标表引文' }],
  } };
  const html = renderEvidenceHtml([payload, payload], { timepointIds: [3], relationIds: ['8'] });
  assert.equal(html.split('所选事件引文').length - 1, 1);
  assert.match(html, /所选关系引文/);
  assert.match(html, /《宋史》卷一/);
  assert.match(html, /核对注记/);
  assert.match(html, /冲突标记/);
  assert.doesNotMatch(html, /邻近时间点引文|其他关系引文|不同目标表引文/);
});

test('target quotation fields remain available when a target has no citation rows', () => {
  const html = renderEvidenceHtml([{
    timepointQuotations: { 3: '原始时间点引文', 4: '其他时间点' },
    relationQuotations: { 8: '原始关系引文', 9: '其他关系' },
  }], { timepointIds: [3], relationIds: [8] });
  assert.match(html, /原始时间点引文/);
  assert.match(html, /原始关系引文/);
  assert.doesNotMatch(html, /其他时间点|其他关系|未读取到该事件的引文/);
});

test('a citation excerpt does not replace a different full target quotation', () => {
  const html = renderEvidenceHtml([{
    citations: { T3: [{ citation: '史料出处', quotation: '引用行中的摘录' }] },
    timepointQuotations: { 3: '时间点保存的另一段完整引文' },
  }], { timepointIds: [3] });
  assert.match(html, /引用行中的摘录/);
  assert.match(html, /时间点保存的另一段完整引文/);
});

test('the same dictionary entry keeps real-source roles and prefers its full original', () => {
  const html = renderEvidenceHtml([
    { dictionary: { 勾院: { page: 18, text: '端点概述', origin: '沿革' } } },
    { relationshipSources: { 8: [{ entries: [{ title: '勾院', page: '18', originalText: '该关系真实来源的完整原文' }] }] } },
  ], { relationIds: [8] });
  assert.equal(html.split('“勾院”').length - 1, 1);
  assert.match(html, /对象词条、关系来源/);
  assert.match(html, /该关系真实来源的完整原文/);
  assert.doesNotMatch(html, /端点概述/);
});

test('unmatched source records remain visible without inventing an original', () => {
  const html = renderDictionaryHtml({ entityDictionarySources: { 42: [{
    sourceEntry: '待核来源', sourcePage: 99, decision: '原记录依据', matchStatus: 'unmatched', entries: [],
  }] } });
  assert.match(html, /待核来源 · 第 99 页/);
  assert.match(html, /尚未匹配/);
  assert.match(html, /原记录依据/);
});

test('all source and citation text is escaped, including extra field names', () => {
  const html = renderEvidenceHtml([{ dictionary: { '<img>': {
    page: '<script>', text: '<b>原文</b>', extraSections: [['<svg>', '&补充']],
  } }, citations: { T3: [{ quotation: '<img onerror="x">', citation: '<出处>', note: '<注>' }] } }], { timepointIds: [3] });
  assert.doesNotMatch(html, /<img|<script|<svg|<b>/);
  assert.match(html, /&lt;img onerror=&quot;x&quot;&gt;/);
  assert.match(html, /&lt;出处&gt;/);
  assert.match(html, /&lt;svg&gt;/);
  assert.match(html, /&amp;补充/);
});
