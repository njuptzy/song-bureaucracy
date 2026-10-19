import { buildModel } from './model.mjs';
import { layoutColumns, bandPath } from './layout.mjs';

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const make = (name, attributes = {}, content) => {
  const el = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  if (content != null) el.textContent = content;
  return el;
};
let raw, entries, model, layout, scope = 'core', selected = null;
const names = new Map();
const typeNames = {rename:'改名',merge:'合并',split:'分拆',incorporate:'并入',duty_transfer:'职事转移',affiliation_change:'改隶',reorganize:'改置',record:'沿革记载',abolish:'罢废',establish:'设置',restore:'复置',staffing_change:'编制变化'};
const palettes = ['#e7ddcb','#c9957e','#e6bca3','#f0d8bd','#f5e6d3'];
const color = node => node.id === 406 ? palettes[0] : palettes[Math.min(4, Math.max(1, node.depth))];
const cutOf = node => Number($('cuts').value) * Math.max(1,node.depth + 1) / 2;

function annotateText(parent, x, y, title, cls, attrs={}) {
  parent.append(make('text',{x,y,class:cls,...attrs},title));
}

function nodeEvents(el, node, column) {
  el.dataset.id = node.id;
  el.addEventListener('click', () => select(node.id, column));
  el.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(node.id, column); } });
  el.addEventListener('pointerenter', () => {
    $('tooltip').hidden = false;
    const parent = node.parentId == null ? (node.id === 406 ? '当前研究机构' : '当时有效上级未在图中显示') : `隶属：${column.byId.get(node.parentId)?.title || names.get(node.parentId)}`;
    $('tooltip').innerHTML = `<strong>${esc(node.title)}</strong><br>${esc(parent)}${node.secondaryParents.length ? '<br>另有并行隶属，点击查看' : ''}<br><small>${esc(column.label)} · 点击查原文</small>`;
  });
  el.addEventListener('pointermove', event => {
    $('tooltip').style.left = Math.min(event.clientX + 14, innerWidth - 325) + 'px';
    $('tooltip').style.top = Math.min(event.clientY + 14, innerHeight - 110) + 'px';
  });
  el.addEventListener('pointerleave', () => { $('tooltip').hidden = true; });
}

function render() {
  model = buildModel(raw,{scope});
  const labelBudget = Math.max(...model.columns.flatMap(c=>c.nodes.map(n=>n.title.length*14+cutOf(n)+22)),100);
  layout = layoutColumns(model, Math.max(Number($('spacing').value), labelBudget+105));
  const svg = $('chart'); svg.replaceChildren();
  svg.setAttribute('width',layout.width);svg.setAttribute('height',layout.height);
  const defs = make('defs');
  const arrow = make('marker',{id:'arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:5,markerHeight:5,orient:'auto-start-reverse'});
  arrow.append(make('path',{d:'M0 0L10 5L0 10Z',fill:'#9d6c25'}));defs.append(arrow);svg.append(defs);
  const axes = make('g'), bands = make('g'), relationLayer = make('g'), labels = make('g');
  svg.append(axes,bands,relationLayer,labels);
  // Roots first, then descendants: containment must remain visible and hittable.
  const items = [];
  for (let i=0;i<layout.columns.length;i++) {
    const c = layout.columns[i], next = layout.columns[i+1];
    annotateText(axes,c.x,28,String(c.year),'time-year');
    const label = c.label.replace(/^北宋/,'');
    const chunks = label.match(/.{1,14}/gu) || [''];
    chunks.slice(0,3).forEach((line,j) => annotateText(axes,c.x,49+j*16,line,'time-label'));
    axes.append(make('path',{d:`M${c.x},90V${layout.height-38}`,stroke:'#cfbfa5','stroke-width':.7,'stroke-dasharray':'2 5'}));
    if (!c.nodes.length) annotateText(labels,c.x,140,'三司已罢','event-note');
    for (const n of c.nodes) {
      const after = next?.byId.get(n.id);
      const inset = cutOf(n);
      const endInset = after ? cutOf(after) : inset;
      const x1 = c.x + inset, x2 = next ? next.x - endInset : c.x + 90;
      const endNode = after || n;
      const curveStart=c.x+labelBudget,curveEnd=next?next.x-55:x2;
      // End a disappearing node at the boundary of its last snapshot block.
      // Its explicit succession relation crosses the transition zone; never
      // invent a thin tail returning to its parent's header.
      const endX=!after&&next?curveStart:x2;
      items.push({n,c,i,path:bandPath(x1,n.y,n.height,endX,endNode.y,endNode.height,Math.min(endX,curveStart),Math.min(endX,curveEnd)),x1,x2:endX,after});
      // The left half of a cut belongs to the preceding state; the label is
      // always placed in the flat section of the state immediately to its right.
    }
  }
  items.sort((a,b)=>a.n.depth-b.n.depth || a.i-b.i);
  for(const {n,c,path,x1,x2,after,i} of items) {
    const el=make('path',{d:path,fill:color(n),stroke:n.id===406?'#af9274':'#9e6f56',class:'band',tabindex:0,role:'button','aria-label':`${n.title}，${c.label}，查看证据`});
    nodeEvents(el,n,c);bands.append(el);
    const text=make('text',{x:x1+8,y:n.y+(n.id===406?27:20),class:n.id===406?'root-title':'node-title',fill:n.id===406?'#761d18':'#442b23','data-id':n.id},n.title);
    labels.append(text);
    if(n.secondaryParents.length) annotateText(labels,x1+8,n.y+n.height-5,'另有隶属 · 点击查看','time-label',{'data-id':n.id});
    if(n.parentId===null && n.id!==406) annotateText(labels,x1,n.y-8,'有效上级未在图中 · 非三司直属','time-label');
    if(!after && i<layout.columns.length-1) {
      const transition=model.links.some(l=>l.inScope&&l.source===n.id&&Math.abs(l.moment-layout.columns[i+1].moment)<.00001);
      const exit=n.interval.exit;
      if(!transition && exit) {
        const label=n.id===406?'罢':exit.kind==='移出'?'移出':'区段结束';
        annotateText(labels,x2+4,n.y+20,label,'event-note',{'data-id':n.id});
      }
    }
  }
  const seen=new Set();
  for(const link of model.links.filter(l=>l.inScope&&!l.continuity&&l.source!==l.target)) {
    const key=[link.source,link.target,link.moment,link.kind].join(':');if(seen.has(key))continue;seen.add(key);
    const index=layout.columns.findIndex(c=>c.relations.some(r=>r.id===link.id));if(index<1)continue;
    const prev=layout.columns[index-1],next=layout.columns[index];
    const from=prev.byId.get(link.source),to=next.byId.get(link.target);if(!from||!to)continue;
    const x1=prev.x+labelBudget,x2=next.x+cutOf(to)+5;
    const y1=from.y+from.header*.55,y2=to.y+to.header*.55;
    const path=make('path',{d:`M${x1},${y1}C${x1+65},${y1} ${x2-65},${y2} ${x2},${y2}`,class:'relation','marker-end':'url(#arrow)','data-from':from.id,'data-to':to.id});
    relationLayer.append(path);
  }
  // A clear explanation for the one identity whose display name changes.
  for(const c of layout.columns) {
    if(c.relations.some(l=>l.continuity)) annotateText(labels,c.x,layout.height-25,`改名为${c.byId.get(406)?.title || '三司'}`,'event-note');
  }
  $('summary').textContent=`${model.nodes.length} 个机构身份 · ${layout.columns.length} 个结构截面 · 截面等距，非等距年份`;
  drawNavigator();applySelection();syncPan();
}

function syncPan(){const v=$('viewport');$('pan').max=Math.max(0,v.scrollWidth-v.clientWidth);$('pan').value=v.scrollLeft;}
$('pan').addEventListener('input',()=>{$('viewport').scrollLeft=Number($('pan').value);});
$('viewport').addEventListener('scroll',syncPan,{passive:true});window.addEventListener('resize',syncPan);

function drawNavigator() {
  $('navigator').replaceChildren();
  const picks=[960,980,986,993,994,1003,1014,1082];
  const captions={960:'宋初结构',980:'勾院合置',986:'勾院分置',993:'改名与重组',994:'复名三司',1003:'勾院合置',1014:'诸案调整',1082:'元丰改制'};
  for(const year of picks) {
    const index=layout.columns.findIndex(c=>c.year===year);if(index<0)continue;
    const button=document.createElement('button');button.innerHTML=`${year}<small>${captions[year]}</small>`;
    button.onclick=()=>{$('viewport').scrollTo({left:Math.max(0,layout.columns[index].x-45),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});};
    $('navigator').append(button);
  }
}

function applySelection() {
  const related=new Set(selected==null?[]:[selected]);
  if(selected!=null) for(const l of model.links) if(l.source===selected||l.target===selected){related.add(l.source);related.add(l.target);}
  for(const el of $('chart').querySelectorAll('[data-id]')) {
    const id=Number(el.dataset.id);el.classList.toggle('dimmed',selected!=null&&!related.has(id)&&id!==406);
    if(el.classList.contains('band')) {
      el.style.stroke=selected===id?'#ae761c':'';el.style.strokeWidth=selected===id?'2.5':'';
      if(selected===id) el.style.fill='#d9b16c'; else el.style.fill='';
    }
  }
  for(const el of $('chart').querySelectorAll('.relation'))el.style.opacity=selected==null?'.6':related.has(Number(el.dataset.from))&&related.has(Number(el.dataset.to))?'1':'.08';
}

function select(id,column) {
  selected=id;applySelection();$('tooltip').hidden=true;
  const node=model.nodes.find(n=>n.id===id), current=column.byId.get(id);
  $('detail-title').textContent=current?.title||node.title;
  const sourceIds=node.sourceIds;
  const parents=current?.parentIds?.map(p=>column.byId.get(p)?.title||names.get(p)||String(p)).join('、');
  const observedEvents=node.events.filter(e=>!['staffing_change','record'].includes(e.displayType||e.type));
  const currentMoment=column.moment;
  const near=observedEvents.filter(e=>Math.abs(e.moment-currentMoment)<.001);
  let html=`<div class="fact">${esc(column.label)}<br>${id===406?'三司／总计司是同一机构的名称阶段。':parents?`当时隶属：${esc(parents)}`:'当前快照未给出可显示的有效上级。'}</div>`;
  const relations=model.links.filter(l=>sourceIds.includes(l.sourceOriginal)||sourceIds.includes(l.targetOriginal));
  if(relations.length) html+=`<h3>机构关系变化</h3>${relations.map(l=>{
    const index=layout.columns.findIndex(c=>c.relations.some(r=>r.id===l.id));
    const missing=l.inScope&&!l.continuity&&(index<1||!layout.columns[index-1].byId.has(l.source)||!layout.columns[index].byId.has(l.target));
    return `<p><small>${esc(l.time)}</small><br>${esc(l.sourceTitle)} → ${esc(l.targetTitle)} · ${esc(typeNames[l.kind]||l.kind)}<br>${esc(l.event)}${missing?'<br><small>此记载与存续区段未对齐，图中未补造连接；需核对原文。</small>':''}</p>`;
  }).join('')}`;
  html+=`<h3>机构事件与引文</h3>${observedEvents.map(e=>`<details ${near.includes(e)?'open':''}><summary>${esc(e.time)} · ${esc(e.displayEvent||e.event)}</summary>${(e.quotes||[]).map(q=>`<blockquote>${esc(q.quotation)}</blockquote><small>${esc(q.citation)}</small>`).join('')||'<p>此导出记录没有附引文，请核对下方词条原文。</p>'}</details>`).join('')||'<p>没有独立的机构事件记载。</p>'}`;
  html+='<h3>辞典原文</h3>';
  const shown=new Set();
  for(const title of [...new Set([current?.title,node.title,...sourceIds.map(s=>names.get(s))].filter(Boolean))]) {
    for(const entry of entries[title]||[]) {
      const key=`${entry.title}:${entry.page}`;if(shown.has(key))continue;shown.add(key);
      html+=`<details ${entry.own?'open':''}><summary>${esc(entry.title)} · 第${esc(entry.page)}页${entry.own?'':' · 相关词条'}</summary><p>${esc(entry.text)}</p>${Object.entries(entry.fields||{}).map(([key,text])=>`<h4>${esc(key)}</h4><p>${esc(text)}</p>`).join('')}</details>`;
    }
  }
  $('detail-content').innerHTML=html;$('detail').hidden=false;$('detail').scrollTop=0;
}

$('spacing').addEventListener('input',render);$('cuts').addEventListener('input',render);
document.querySelectorAll('[data-scope]').forEach(button=>button.onclick=()=>{scope=button.dataset.scope;selected=null;$('detail').hidden=true;document.querySelectorAll('[data-scope]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));render();$('viewport').scrollTo(0,0);});
$('clear').onclick=()=>{selected=null;applySelection();$('detail').hidden=true;};$('close').onclick=()=>{$('detail').hidden=true;};
$('help').onclick=()=>{const open=$('help-panel').hidden;$('help-panel').hidden=!open;$('help').setAttribute('aria-expanded',String(open));document.body.classList.toggle('help-open',open);};
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('detail').hidden=true;});
try {
  [raw,entries]=await Promise.all(['./source.json','./entries.json'].map(async url=>{const r=await fetch(url);if(!r.ok)throw new Error(`${url}: ${r.status}`);return r.json();}));
  raw.orgs.forEach(n=>names.set(n.id,n.title));render();
} catch(error) { $('summary').textContent=`无法载入三司数据：${error.message}`;console.error(error); }
