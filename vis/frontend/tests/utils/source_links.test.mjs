import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceSegments, sourceReferences, safeSourceUrl } from '../../src/utils/source_links.js';
test('original offsets preserve astral characters and merge overlapping spans', () => {
  assert.deepEqual(evidenceSegments('甲𠀀乙丙', [{start:1,end:3},{start:2,end:4}]), [{text:'甲',highlighted:false},{text:'𠀀乙丙',highlighted:true}]);
});
test('recognizes supported books and locators without linking similar book names', () => {
  const refs = sourceReferences('《宋史全文》《宋史》卷一六一及《宋會要輯稿》職官三');
  assert.deepEqual(refs.map(r => [r.label,r.book]), [['《宋史》卷一六一','songshi'],['《宋會要輯稿》職官三','huiyao']]);
});
test('external source URLs reject executable protocols', () => {
  assert.equal(safeSourceUrl('javascript:alert(1)'),null);
  assert.equal(safeSourceUrl('https://example.org/a'),'https://example.org/a');
});
test('split SVG line book titles keep one citation target and keyboard activation', async () => {
  const { decorateSourceReferences } = await import('../../src/utils/source_links.js');
  class Node {
    constructor(tagName, text = '') { this.tagName=tagName; this.nodeType=tagName === '#text' ? 3 : 1; this.textContent=text; this.childNodes=[]; this.attrs={}; this.listeners={}; this.classList={add(){}}; }
    get children(){return this.childNodes.filter(n=>n.nodeType===1);}
    append(...nodes){this.childNodes.push(...nodes);}
    replaceChildren(){this.childNodes=[];}
    setAttribute(k,v){this.attrs[k]=v;}
    addEventListener(k,v){this.listeners[k]=v;}
  }
  const old = globalThis.document;
  globalThis.document={createTextNode:t=>new Node('#text',t),createElementNS:(_,tag)=>new Node(tag)};
  try {
    const root=new Node('text');
    for(const t of ['见《宋','史》卷一六一。']) {const span=new Node('tspan');span.append(new Node('#text',t));root.append(span);}
    let clicked;
    decorateSourceReferences(root, '见《宋史》卷一六一。', ref=>clicked=ref);
    const links=root.children.flatMap(n=>n.children);
    assert.equal(links.length,2);
    links[1].listeners.keydown({key:'Enter',preventDefault(){},stopPropagation(){}});
    assert.equal(clicked.label,'《宋史》卷一六一');
    assert.equal(clicked.text,'见《宋史》卷一六一。');
    assert.equal(links[0].attrs.tabindex,'0');
  } finally {globalThis.document=old;}
});
test('HTML references keep highlighting even when a book title spans highlight boundaries', async () => {
  const {linkedEvidenceSegments} = await import('../../src/utils/source_links.js');
  const input = [{text:'据《宋',highlighted:false},{text:'史》卷一六一',highlighted:true},{text:'记载。',highlighted:false}];
  const segments=linkedEvidenceSegments(input);
  assert.equal(segments.map(p=>p.text).join(''),input.map(p=>p.text).join(''));
  assert.equal(segments.filter(p=>p.reference).length,2);
  assert.equal(segments.find(p=>p.text==='史》卷一六一').highlighted,true);
  assert.ok(segments.filter(p=>p.reference).every(p=>p.reference.label==='《宋史》卷一六一'));
});
