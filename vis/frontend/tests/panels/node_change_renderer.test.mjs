import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeChangeGlyph, drawNodeChangeCard, drawNodeChangeCaption } from '../../src/panels/node_change_renderer.js';
import { svgTextRight } from '../../src/stage/svg_text_metrics.js';
import { fitVerticalBarLabel, fitQuotaLabel } from '../../src/text/inline_labels.js';

class Element {
  constructor(tag, doc) { this.tagName=tag; this.ownerDocument=doc; this.attrs={}; this.children=[]; this.style={}; this.listeners={}; }
  setAttribute(k,v) { this.attrs[k]=String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(n) { n.parentNode=this;this.children.push(n);return n; }
  append(...ns) { ns.forEach(n=>this.appendChild(n)); }
  insertBefore(n,ref) { n.parentNode=this; const i=this.children.indexOf(ref); this.children.splice(i<0?this.children.length:i,0,n); }
  replaceChildren(...ns) { this.children=[];this.append(...ns); }
  remove() { this.parentNode.children=this.parentNode.children.filter(n=>n!==this); }
  get firstChild() { return this.children[0]; }
  addEventListener(type,listener) { this.listeners[type]=listener; }
  removeEventListener(type) { delete this.listeners[type]; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) { return this.children.flatMap(n=>[...((selector[0]==='.'?(n.attrs.class||'').split(' ').includes(selector.slice(1)):n.tagName===selector)?[n]:[]),...n.querySelectorAll(selector)]); }
  getComputedTextLength() { return (this.textContent||'').length*10; }
}
function withSvg(run) {
  const previous=globalThis.document;
  const doc={createElementNS:(_ns,tag)=>new Element(tag,doc)};
  globalThis.document=doc;
  try { run(doc.createElementNS('', 'svg'),doc); } finally { globalThis.document=previous; }
}
test('event glyphs preserve appearance, disappearance, reparent and child-direction encodings',()=>withSvg(()=>{
  assert.equal(nodeChangeGlyph('appear',1,2).tagName,'circle');
  assert.equal(nodeChangeGlyph('disappear',1,2).tagName,'rect');
  assert.equal(nodeChangeGlyph('reparent',1,2).attrs.points.split(' ').length,4);
  assert.notEqual(nodeChangeGlyph('childAdded',1,2).attrs.points,nodeChangeGlyph('childRemoved',1,2).attrs.points);
}));
test('pinned card uses supplied evidence and dismiss callback, then removes old card on clear',()=>withSvg(layer=>{
  let dismissed=0;
  drawNodeChangeCard(layer,{kind:'reparent',markerX:500,heading:'机构 · 年份',lines:[{kind:'reparent',text:'改隶：甲 → 乙'}],evidence:'依据：引文'},
    {pinned:true,minX:94,onDismiss:()=>dismissed++});
  assert.ok(layer.querySelectorAll('text').some(t=>t.textContent==='依据：引文'));
  layer.querySelector('.node-change-close').listeners.click({preventDefault(){},stopPropagation(){}});
  assert.equal(dismissed,1);
  drawNodeChangeCard(layer,null,{pinned:false,minX:94,onDismiss(){}});
  assert.equal(layer.querySelector('.node-change-card'),null);
  assert.equal(layer.querySelector('.node-change-guide'),null);
}));
test('caption distinguishes pending progress from a completed empty change list',()=>withSvg(layer=>{
  drawNodeChangeCaption(layer,{pending:true,progressText:'计算中 20%'});
  assert.equal(layer.querySelectorAll('text')[0].textContent,'计算中 20%');
  assert.equal(layer.querySelectorAll('polygon').length,0);
  layer.replaceChildren();drawNodeChangeCaption(layer,{pending:false,text:'各年无结构变化',legend:[]});
  assert.equal(layer.querySelectorAll('text').length,1);
}));
test('label rendering preserves every character and distinguishes absent quota from numeric text',()=>withSvg((layer,doc)=>{
  const rect=doc.createElementNS('','rect');
  for(const [k,v] of Object.entries({x:0,y:0,width:35,height:160})) rect.setAttribute(k,v);
  const label=doc.createElementNS('','text'), quota=doc.createElementNS('','text'), person=doc.createElementNS('','text');
  const style={titleFontSize:16,quotaFontSize:12,personFontSize:10};
  const title='尚书省某某某某官职';fitVerticalBarLabel(label,title,rect,style);
  assert.equal(label.children.map(n=>n.textContent).join(''),title);
  fitQuotaLabel(quota,person,{staff_quota:null},rect,style);assert.equal(quota.textContent,'未载');assert.equal(person.style.display,'none');
  fitQuotaLabel(quota,person,{staff_quota:'二'},rect,style);assert.equal(quota.textContent,'（二）');assert.equal(person.style.display,'');
}));
test('text metric adapter falls back for throwing or nonfinite measurements',()=>{
  assert.equal(svgTextRight({getAttribute:()=>5,getComputedTextLength:()=>20},99),25);
  assert.equal(svgTextRight({getAttribute:()=>5,getComputedTextLength:()=>NaN},99),99);
  assert.equal(svgTextRight({getAttribute(){throw Error('detached');}},99),99);
});

test('undo is keyboard accessible when available and guards activation against current availability', async()=>{
  const { renderUndoControl } = await import('../../src/panels/undo_control.js');
  withSvg(layer=>{
    Element.prototype.matches=()=>false;Element.prototype.contains=()=>false;
    let available=true, count=0;
    renderUndoControl(layer,{layout:{compact:true,undoX:1800,viewRowY:24,viewHeight:24},available:()=>available,onUndo:()=>count++});
    const control=layer.querySelector('.global-undo-control');
    assert.equal(control.attrs['aria-disabled'],'false');
    const event={key:'Enter',preventDefault(){},stopPropagation(){}};
    control.listeners.keydown(event);assert.equal(count,1);
    available=false;control.listeners.click(event);assert.equal(count,1);
    control.listeners.mouseenter(event);
    assert.equal(control.querySelector('.global-undo-surface').attrs['fill-opacity'],'0.1');
    delete Element.prototype.matches;delete Element.prototype.contains;
  });
});
