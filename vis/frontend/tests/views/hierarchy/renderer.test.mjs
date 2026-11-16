import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHierarchyLink } from '../../../src/views/hierarchy/renderer_links.js';
import { createHierarchyNodeShell, appendHiddenChildBars, appendJumpHighlight } from '../../../src/views/hierarchy/renderer_nodes.js';
class Element {
  constructor(tag, doc) {
    this.tagName=tag;this.ownerDocument=doc;this.children=[];this.attrs={};this.dataset={};
    this.style={removeProperty(k){delete this[k];}};
    this.classList={add:(c)=>{this.attrs.class=((this.attrs.class||'')+' '+c).trim();}};
  }
  setAttribute(k,v){this.attrs[k]=String(v);} getAttribute(k){return this.attrs[k]??null;}
  removeAttribute(k){delete this.attrs[k];}
  appendChild(n){n.parentNode=this;this.children.push(n);return n;} append(...ns){ns.forEach(n=>this.appendChild(n));}
  insertBefore(n,ref){n.parentNode=this;const i=this.children.indexOf(ref);this.children.splice(i<0?this.children.length:i,0,n);}
  get firstChild(){return this.children[0];}
  cloneNode(deep){const n=new Element(this.tagName,this.ownerDocument);n.attrs={...this.attrs};if(deep)n.append(...this.children.map(c=>c.cloneNode(true)));return n;}
  remove(){this.parentNode.children=this.parentNode.children.filter(n=>n!==this);}
  querySelector(sel){return this.children.find(n=>n.tagName===sel||sel==='g.cls-81'&&n.tagName==='g'&&n.attrs.class==='cls-81')||null;}
}
function fixture(run){const old=globalThis.document;const doc={createElementNS:(_ns,t)=>new Element(t,doc)};globalThis.document=doc;try{run(doc,doc.createElementNS('','g'));}finally{globalThis.document=old;}}
test('uncertain link dashes only final segment, preserves selection and supplies original edge to hit target',()=>fixture((_doc,layer)=>{
  const edge={id:3}, calls=[];
  appendHierarchyLink(layer,{points:'0,0 10,0 10,20',rawPoints:[[0,0],[10,0],[10,20]],endpoints:{sourceId:1,targetId:2},edge,encoding:{uncertain:true,effectivePrecision:'bounded',dash:'3 2'},selected:true},
    {bracketColor:'#000',onHitArea:(...args)=>calls.push(args)});
  assert.equal(layer.children.length,2);
  assert.equal(layer.children[0].style.strokeDasharray,undefined);
  assert.equal(layer.children[1].style.strokeDasharray,'3 2');
  assert.equal(layer.children[1].dataset.timePrecision,'bounded');
  assert.equal(layer.children[0].style.strokeWidth,'2.4px');
  assert.equal(calls[0][2],edge);assert.deepEqual(calls[0][1],[[10,0],[10,20]]);
}));
test('virtual group bracket is presentation-only and creates no relationship hit target',()=>fixture((_doc,layer)=>{
  appendHierarchyLink(layer,{points:'0,0 10,0',style:'group-bracket'}, {bracketColor:'#abc',onHitArea(){throw Error('not a historical edge');}});
  assert.equal(layer.children.length,1);assert.equal(layer.children[0].attrs.stroke,'#abc');
}));
test('institution shell keeps original donor origin, entity identity and hit bounds',()=>fixture((doc,layer)=>{
  const templateGroup=doc.createElementNS('','g');templateGroup.append(doc.createElementNS('','text'));
  const bounds={x:746,y:180,width:35,height:34};
  const {nodeGroup,label,hitBounds}=createHierarchyNodeShell(layer,{data:{id:7,title:'测试机构'}},{x:800,y:250},
    {templateGroup,templatePolygonBounds:bounds},{selectedId:7,titleColor:'#563905'});
  assert.equal(nodeGroup.attrs.transform,'translate(36.440000000000055 53.889999999999986)');
  assert.equal(label.textContent,'测试机构');assert.equal(nodeGroup.dataset.entityId,'7');assert.equal(hitBounds,bounds);
  appendHiddenChildBars(nodeGroup,bounds,9);assert.equal(nodeGroup.children.filter(n=>n.attrs.height==='1.8').length,4);
  appendJumpHighlight(nodeGroup,bounds,true);assert.match(nodeGroup.children.at(-1).attrs.class,/jump-highlight-ring pulsing/);
}));
test('virtual titles do not pretend to be historical entities',()=>fixture((doc,layer)=>{
  const {nodeGroup,hitBounds}=createHierarchyNodeShell(layer,{data:{id:'group:a',title:'行政',isVirtual:true,isInstitutionGroup:true,childCount:5}},
    {x:500,y:200,width:80,height:25},{emperorRect:doc.createElementNS('','rect'),emperorText:doc.createElementNS('','text')},
    {titleColor:'#563905'});
  assert.equal(nodeGroup.dataset.entityId,undefined);assert.equal(nodeGroup.dataset.virtualRole,'institution-group');
  assert.deepEqual(hitBounds,{x:-40,y:-12.5,width:80,height:25});
  assert.equal(nodeGroup.children.filter(n=>n.tagName==='rect').length,1,'only transparent hit rect remains');
}));
