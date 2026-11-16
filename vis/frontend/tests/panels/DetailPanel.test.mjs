import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSSRApp } from 'vue';
import { parse, compileScript } from 'vue/compiler-sfc';
import { renderToString } from 'vue/server-renderer';

// Compile the actual component using the repository's Vue dependency. This
// checks real HTML output without a browser or additional test dependencies.
const filename = new URL('../../src/panels/DetailPanel.vue', import.meta.url);
const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename: filename.pathname });
assert.deepEqual(errors, []);
const compiled = compileScript(descriptor, { id: 'detail-panel-test', inlineTemplate: true });
const code = compiled.content.replace(/from (['"])([^'"]+)\1/g, (_all, _quote, specifier) =>
  `from ${JSON.stringify(specifier.startsWith('.') ? new URL(specifier, filename).href : import.meta.resolve(specifier))}`);
const { default: DetailPanel } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const render = (sections, bounds = { x: 88, y: 512.81, width: 335, height: 300 }) => renderToString(createSSRApp(DetailPanel, {
  bounds, sections,
}));
const plainText = html => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

test('未取得正文边界或折叠时隐藏，保留内容以供恢复', async () => {
  const html = await render([{ key: 'origin', value: '原文' }], null);
  assert.match(html, /display:none/);
  assert.equal(plainText(html), '原文');
});

test('正文输出全文，标记与来源链接不改变原文字符', async () => {
  const value = `  據《宋史》卷一，置三司。\r\n\t𠮷司🙂\n${'保留全文；'.repeat(1000)}  `;
  const html = await render([{ key: 'origin', value, highlightTerms: ['宋史', '三司'], highlightStyle: 'name' }]);
  assert.equal(plainText(html), value);
  assert.match(html, /<a[^>]*source-citation-link[\s\S]*<mark class="detail-name-highlight"[^>]*>宋史<\/mark>/);
  assert.match(html, /aria-label="查看《宋史》卷一古籍原文"/);
  assert.match(html, /left:88px;top:512\.81px;width:335px;height:300px/);
});

test('文本中的 HTML 仅作为原文显示', async () => {
  const value = '<script>alert("引用")</script> & 原文';
  const html = await render([{ key: 'literal', value, highlightTerms: ['<script>'] }]);
  assert.equal(plainText(html), value);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test('复核语气、禁用动作和附加动作保留语义', async () => {
  const html = await render([{
    key: 'review', label: '引用核验：', value: '待核验', reviewTone: 'amber',
    evidenceAction: { label: '核验中…', disabled: true, ariaLabel: '正在核验引文' },
    actions: [{ label: '查看依据', run() {} }],
  }]);
  assert.match(html, /class="detail-section-value review-tone-amber"/);
  assert.match(html, /<button[^>]*disabled[^>]*aria-label="正在核验引文"[^>]*>核验中…<\/button>/);
  assert.match(html, /<button[^>]*>查看依据<\/button>/);
  assert.equal(plainText(html), '引用核验：核验中…查看依据待核验');
});
