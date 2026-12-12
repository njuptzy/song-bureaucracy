import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHierarchyLink, createHierarchyNodeShell, appendHiddenChildBars, appendJumpHighlight } from "../../../src/views/hierarchy/renderer.js";
import { createCollapsedRows } from "../../../src/views/hierarchy/viewport.js";
import { rowRunStackLayerCount, rowRunStackOffset } from "../../../src/layout/hierarchy_layout.js";

class Element {
  constructor(tag, doc) {
    this.tagName=tag;this.ownerDocument=doc;this.children=[];this.attrs={};this.dataset={};this.listeners={};
    this.style={removeProperty(k){delete this[k];}};
    this.classList={
      add:(...cs)=>{for(const c of cs)this.attrs.class=(((this.attrs.class||'')+' '+c).trim());},
      toggle:(c,on)=>{
        const set=new Set((this.attrs.class||'').split(/\s+/).filter(Boolean));
        if(on===undefined?!set.has(c):on)set.add(c);else set.delete(c);
        this.attrs.class=[...set].join(' ');
      },
      contains:(c)=>(this.attrs.class||'').split(/\s+/).includes(c),
    };
  }
  setAttribute(k,v){this.attrs[k]=String(v);} getAttribute(k){return this.attrs[k]??null;}
  removeAttribute(k){delete this.attrs[k];}
  appendChild(n){if(n.parentNode)n.remove();n.parentNode=this;this.children.push(n);return n;}
  append(...ns){ns.forEach(n=>this.appendChild(n));}
  replaceChildren(...ns){this.children=[];this.append(...ns);}
  insertBefore(n,ref){if(n.parentNode)n.remove();n.parentNode=this;const i=this.children.indexOf(ref);this.children.splice(i<0?this.children.length:i,0,n);}
  get firstChild(){return this.children[0];}
  cloneNode(deep){const n=new Element(this.tagName,this.ownerDocument);n.attrs={...this.attrs};if(deep)n.append(...this.children.map(c=>c.cloneNode(true)));return n;}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(n=>n!==this);this.parentNode=null;}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  removeEventListener(){}
  querySelector(sel){
    return this.children.find(n=>
      n.tagName===sel
      ||(sel==='g.cls-81'&&n.tagName==='g'&&n.classList.contains('cls-81'))
      ||(sel.startsWith('.')&&n.classList.contains(sel.slice(1)))
    )||null;
  }
  querySelectorAll(sel){return this.children.filter(n=>n.tagName===sel||(sel.startsWith('.')&&n.classList.contains(sel.slice(1))));}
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
test('Scheme A horizontal stacked plaque separates representative title from count seal and mounts bus collapse pill',()=>fixture((doc,layer)=>{
  assert.equal(rowRunStackLayerCount(1),0);
  assert.equal(rowRunStackLayerCount(3),1);
  assert.equal(rowRunStackLayerCount(4),2);
  assert.equal(rowRunStackLayerCount(28),3);
  assert.equal(rowRunStackOffset({isRun:true,memberTitles:['甲','乙','丙','丁']}),6.4);

  const collapsed=createCollapsedRows({onExpand(){},onCollapse(){}});
  const nodeGroup=doc.createElementNS('','g');
  const label=doc.createElementNS('','text');
  const poly=doc.createElementNS('','polygon');
  nodeGroup.append(label,poly);
  const bounds={x:747.3,y:160.96,width:33.22,height:126.85};
  collapsed.renderRowRunNode(nodeGroup,{
    id:'run:g|1',isRun:true,runKey:'g|1',representativeTitle:'内剥马务',title:'内剥马务等四',
    memberTitles:['内剥马务','店宅务','楼店务','竹木务'],memberStates:['certain','certain','certain','certain'],
  },bounds,label);
  assert.equal(nodeGroup.querySelectorAll('.row-run-stack-back').length,2,'4 members draw 2 hollow L-contour background edges');
  assert.equal(poly.style.fill,'none','front plaque stays transparent to preserve canvas paper texture');
  const renderedChars=label.children.map(span=>span.textContent).join('');
  assert.equal(renderedChars,'内剥马务','front plaque displays only clean representative title');
  const badge=nodeGroup.querySelector('.row-run-count-badge');
  assert.ok(badge,'renders bottom-rim count seal badge');
  assert.equal(badge.querySelector('.row-run-count-label').textContent,'等4');

  const parent={depth:1,data:{id:'g1',isVirtual:true,isInstitutionGroup:true},children:[]};
  const m1={parent,data:{id:101,openRunKey:'g1|101',openRunCount:4}};
  const m2={parent,data:{id:102,openRunKey:'g1|101',openRunCount:4}};
  parent.children=[m1,m2];
  const nodeLayout=new Map([
    [parent,{x:650,y:76,top:60,bottom:92}],
    [m1,{x:624,y:142,left:607,right:641,top:107,bottom:234}],
    [m2,{x:676,y:142,left:659,right:693,top:107,bottom:234}],
  ]);
  collapsed.appendOpenRunRails(layer,[parent,m1,m2],nodeLayout);
  assert.ok(layer.querySelector('.row-run-rail'),'draws bus span rail above opened group');
  const busPill=layer.querySelector('.row-run-bus-pill');
  assert.ok(busPill,'mounts non-column bus collapse capsule');
  assert.equal(busPill.querySelector('.row-run-bus-pill-label').textContent,'收起 4');
}));
test('virtual titles do not pretend to be historical entities',()=>fixture((doc,layer)=>{
  const {nodeGroup,hitBounds}=createHierarchyNodeShell(layer,{data:{id:'group:a',title:'行政',isVirtual:true,isInstitutionGroup:true,childCount:5}},
    {x:500,y:200,width:80,height:25},{emperorRect:doc.createElementNS('','rect'),emperorText:doc.createElementNS('','text')},
    {titleColor:'#563905'});
  assert.equal(nodeGroup.dataset.entityId,undefined);assert.equal(nodeGroup.dataset.virtualRole,'institution-group');
  assert.deepEqual(hitBounds,{x:-40,y:-12.5,width:80,height:25});
  assert.equal(nodeGroup.children.filter(n=>n.tagName==='rect').length,1,'only transparent hit rect remains');
}));
