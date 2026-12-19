import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSSRApp } from "vue";
import { parse, compileScript } from "vue/compiler-sfc";
import { renderToString } from "vue/server-renderer";
import { detailContentBinding, createDetailPanelHost, createDictionaryReader, createDetailCoordinator } from "../../src/panels/detail_panel.js";

// ── detail_panel ──
await (async () => {
  const filename = new URL('../../src/panels/DetailPanel.vue', import.meta.url);

  const compileSfcToDataUrl = (fileUrl, id) => {
    const { descriptor, errors } = parse(readFileSync(fileUrl, 'utf8'), { filename: fileUrl.pathname });
    assert.deepEqual(errors, []);
    const compiled = compileScript(descriptor, { id, inlineTemplate: true });
    const code = compiled.content.replace(/from (['"])([^'"]+)\1/g, (_all, _quote, specifier) => {
      if (specifier.startsWith('.') && specifier.endsWith('.vue')) {
        return `from ${JSON.stringify(compileSfcToDataUrl(new URL(specifier, fileUrl), `${id}-child`))}`;
      }
      return `from ${JSON.stringify(specifier.startsWith('.') ? new URL(specifier, fileUrl).href : import.meta.resolve(specifier))}`;
    });
    return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  };

  const { default: DetailPanel } = await import(compileSfcToDataUrl(filename, 'detail-panel-test'));

  const render = (sections, bounds = { x: 88, y: 512.81, width: 335, height: 300 }) => renderToString(createSSRApp(DetailPanel, {
    bounds, sections,
  }));

  const plainText = html => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

  test('同名待核机构只显示本条出处，切换旧库实体、编制官职和沿革多焦点时状态各自独立', async () => {
    const local = { id: 2, title: "档案房", type: "机构", category: "门类待核", identityStatus: "local", identityNote: "第17页“乙院”条", sourceEntryId: 9 };
    const other = { id: 1, title: local.title, type: "机构" };
    const office = { id: 3, title: "主簿", type: "官职", identityStatus: "local", sourceEntryId: 11 };
    const data = { dictionary: { 档案房: { text: "旧库甲院原文。" } },
      entityDictionarySources: { 2: [{ entries: [
        { id: 8, title: "档案房", text: "无关词条。" }, { id: 9, title: "乙院", page: 17, text: "乙院设档案房。" },
      ] }] },
    };
    let sections, selected = local, mode = "hierarchy", focus = [];
    const coordinator = createDetailCoordinator({
      data: { get: () => data, entityMap: new Map([local, other, office].map(item => [item.id, item])) },
      selection: { changeGroup: () => null, mode: () => mode, institutionEvolutionActive: () => !!focus.length,
        stripRelation: () => null, hierarchyLink: () => null, eventFocus: () => null, returnNotice: () => null,
        entity: () => selected, rangeLabel: () => "", focusIds: () => focus },
      dictionary: createDictionaryReader({ getData: () => data, fetchEntry: async () => ({ ok: false }), onEntryLoaded() {} }),
      content: { write: payload => { sections = payload.sections; }, resetScroll() {} },
      geometry: () => ({ folded: true }),
      chrome: { appendDetailCancelAction() {}, layoutDetailHeader() {}, appendDictionaryScanAction() {} },
      actions: { openScribeAgent() {}, updateInlineOfficialPage() {} },
    });
    async function show() {
      coordinator.updateDetails({ querySelectorAll: () => [], querySelector: () => null }, { refreshTimeline: false });
      return plainText(await render(sections));
    }
    const current = await show();
    assert.match(current, /跨词条身份待核.*史官核查.*第17页“乙院”条/s);
    assert.match(current, /乙院设档案房/);
    assert.match(current, /门类待核/);
    assert.doesNotMatch(current, /甲院|无关词条/);
    selected = other;
    assert.doesNotMatch(await show(), /跨词条身份待核|门类待核|乙院/);
    selected = office;
    mode = "composition";
    assert.match(await show(), /跨词条身份待核.*来源词条 #11.*同一官职/s);
    mode = "hierarchy";
    focus = [other.id, local.id];
    const both = await show();
    assert.equal(both.match(/跨词条身份待核/g)?.length, 1);
    assert.match(both, /甲院.*跨词条身份待核.*乙院/s);
  });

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
})();

// ── detail_panel_host ──
await (async () => {
  test('HTML detail bounds preserve artwork geometry through sidebar resize and vertical extension', () => {
    const sections = [{ label: '依据', value: '原文保持不变' }];
    const result = detailContentBinding({ sections }, { folded: false, shift: -133, narrow: 24, extra: -80, extension: 40 });
    assert.deepEqual(result.bounds, { x: 88, y: 379.80999999999995, width: 267, height: 404.4100000000001 });
    assert.equal(result.sections, sections);
    assert.equal(detailContentBinding({}, { folded: true }).bounds, null);
  });

  test('panel factory has only UI entrypoints and does not request evidence or mutate state on construction', () => {
    const fail = () => { throw new Error('not a render or user action'); };
    const host = createDetailPanelHost({ getGeometry: fail, badgeFor: fail, canCancel: fail, onCancel: fail, onScan: fail });
    assert.deepEqual(Object.keys(host), ['setupDetailPanel', 'layoutDetailHeader', 'appendDetailCancelAction', 'appendDictionaryScanAction']);
    host.appendDictionaryScanAction(null, 0, null);
    host.appendDetailCancelAction(null, 0);
  });

  test('scan and cancellation retain separate accessible actions and avoid each other', () => {
    class Element {
      constructor(tag) { this.tagName = tag; this.attrs = {}; this.children = []; this.listeners = {}; }
      setAttribute(k,v) { this.attrs[k] = String(v); }
      getAttribute(k) { return this.attrs[k]; }
      appendChild(node) { this.children.push(node); return node; }
      append(...nodes) { nodes.forEach(n => this.appendChild(n)); }
      addEventListener(kind,fn) { this.listeners[kind] = fn; }
      querySelector(selector) {
        const className = selector.split('.').at(-1);
        return this.children.find(n => (n.attrs.class || '').split(' ').includes(className)) || null;
      }
    }
    const previous = globalThis.document;
    globalThis.document = { createElementNS: (_ns,tag) => new Element(tag) };
    try {
      const layer = new Element('g'), actions = [], entry = { title: '机构原文', imagePages: [12,13] };
      const host = createDetailPanelHost({ getGeometry: () => ({ actionRight: 343 }), badgeFor: () => '',
        canCancel: () => true, onCancel: () => actions.push('cancel'), onScan: value => actions.push(value) });
      host.appendDetailCancelAction(layer, 100);
      const cancel = layer.querySelector('.detail-cancel-action');
      assert.equal(cancel.attrs.transform, 'translate(343 0)');
      host.appendDictionaryScanAction(layer, 100, entry);
      assert.equal(cancel.attrs.transform, 'translate(267 0)');
      const scan = layer.querySelector('.detail-scan-action');
      assert.match(scan.attrs['aria-label'], /第12、13页/);
      const event = { key: 'Enter', preventDefault() {}, stopPropagation() {} };
      scan.listeners.keydown(event); cancel.listeners.keydown(event);
      assert.deepEqual(actions, [entry,'cancel']);
    } finally { globalThis.document = previous; }
  });
})();

// ── dictionary_reader ──
await (async () => {
  test('concurrent references reuse a read request and disposal prevents late UI publication', async () => {
   let complete,requests=0,updates=0;
   const reader=createDictionaryReader({getData:()=>({}),onEntryLoaded:()=>updates++,fetchEntry:()=>{
    requests++;return new Promise(resolve=>complete=resolve);
   }});
   const a=reader.referencedDictionaryEntry('甲'),b=reader.referencedDictionaryEntry('甲');
   assert.equal(a,b);assert.equal(requests,1);assert.equal(a.status,'loading');
   reader.dispose();complete({ok:true,json:async()=>({title:'甲',text:'原文'})});
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(a.status,'loaded');assert.equal(a.entry.text,'原文');assert.equal(updates,0);
  });
  test('homonymous dictionary entries are read and cached separately by page', async () => {
   const urls=[];
   const reader=createDictionaryReader({getData:()=>({}),onEntryLoaded:()=>{},fetchEntry:url=>{
    urls.push(url);return Promise.resolve({ok:true,json:async()=>({title:'太官令',page:url.includes('page=327')?'327':'289'})});
   }});
   const first=reader.referencedDictionaryEntry('太官令'),byPage=reader.referencedDictionaryEntry('太官令','327');
   assert.notEqual(first,byPage);assert.equal(reader.referencedDictionaryEntry('太官令','327'),byPage);
   assert.deepEqual(urls,['/api/dictionary/entry?title=%E5%A4%AA%E5%AE%98%E4%BB%A4','/api/dictionary/entry?title=%E5%A4%AA%E5%AE%98%E4%BB%A4&page=327']);
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(byPage.entry.page,'327');assert.equal(first.entry.page,'289');
  });
})();
