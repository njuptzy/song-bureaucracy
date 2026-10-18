import './overview.css';
import { layoutTimescape, aggregateTimescapeEvents } from './timescape_layout.js';
import { createProjectTimeline } from './project_timeline.js';
import { renderDictionaryHtml as dictionaryHtml, renderEvidenceHtml as evidenceHtml } from './timescape_evidence.js';
import { routeTimescapeRelation } from './timescape_routes.js';
import { clusterTimescapeMarkers } from './timescape_marks.js';
import { renderTimescapeContext, hitTestTimescapeContext } from './timescape_context.js';
import { buildTimelineYearTicks } from '../utils/timeline_data.js';

const $ = (id) => document.getElementById(id);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
const assets = import.meta.glob('../assets/latest-timeline/*.svg', { eager: true, query: '?url', import: 'default' });
const icon = (name) => assets[`../assets/latest-timeline/${name}.svg`];
const iconFor = (o) => icon(o.type === 'institution' ? 'institution' : o.type === 'clerk' ? 'clerk' : 'functional');
const CATEGORIES = [
  { key:'name', label:'名称', color:'#9a713a' },
  { key:'structure', label:'机构与隶属', color:'#a05343' },
  { key:'staff', label:'编制与职级', color:'#637a6a' },
  { key:'duty', label:'职责', color:'#657e8b' },
];
const categoryMap = new Map(CATEGORIES.map(c => [c.key, c]));
const categoryColors = { '中央机构':'#735632', '内廷机构':'#956e58', '路级机构':'#617864', '州县机构':'#697d87', '军队机构':'#89636b' };
const state = { range:[960,1280], type:'all', category:'', query:'', detail:1, focus:null, event:null, eventCategory:null, selectedEvents:[], listLimit:100 };
let model, core, axis, worker, layout, frame = 0, detailVersion = 0, width = 0, pad = 20, pendingScrollKey = null;
let objectMap = new Map(), eventMap = new Map(), eventsByKey = new Map(), markersByKey = new Map();
const evidenceCache = new Map();
const measure = document.createElement('canvas').getContext('2d');
const isFiniteYear = (y) => y != null && Number.isFinite(Number(y));
const inRange = (e) => {
  const years=[e.startYear,e.year,e.endYear].filter(isFiniteYear).map(Number);
  return years.length>0 && Math.min(...years)<state.range[1] && Math.max(...years)>=state.range[0];
};
const displayTitle = (o) => o.orgId ? `${objectMap.get(`i:${o.orgId}`)?.title || '所属机构'} · ${o.title}` : o.title;
const rawTitle = (o) => o?.title || '对象';
const labelForTime = (e) => e.time || (isFiniteYear(e.year) ? `${Math.floor(e.year)}年` : '年代未明');
const x = (year) => (year - state.range[0]) / (state.range[1] - state.range[0]) * width;
const ticks = () => buildTimelineYearTicks(Math.ceil(state.range[0]), Math.floor(state.range[1] - .001), state.range[1] - state.range[0] > 180 ? 50 : state.range[1] - state.range[0] > 70 ? 20 : state.range[1] - state.range[0] > 25 ? 10 : 1);
const filtered = (o) => (!state.category || o.category === state.category) && (state.type === 'all' || (state.type === 'institution' ? o.type === 'institution' : o.type !== 'institution'));
const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };

function setRange(range) {
  const min = core?.meta?.yearMin ?? 960, max = (core?.meta?.yearMax ?? 1279) + 1;
  let [a,b] = range.map(Number);
  if (!Number.isFinite(a+b)) return;
  const span = Math.min(max-min, Math.max(3,b-a));
  a = Math.min(max-span,Math.max(min,a)); b = a+span;
  state.range = [a,b]; schedule();
}
function zoom(factor, anchor = .5) {
  const [a,b] = state.range, next = (b-a)*factor, center = a+(b-a)*anchor;
  setRange([center-next*anchor,center+next*(1-anchor)]);
}
function showTooltip(event, html) {
  const t = $('tooltip'); t.innerHTML = html; t.hidden = false;
  t.style.left = `${Math.max(8,Math.min(event.clientX+14,innerWidth-t.offsetWidth-12))}px`;
  t.style.top = `${Math.max(8,Math.min(event.clientY+14,innerHeight-t.offsetHeight-12))}px`;
}
function hideTooltip() { $('tooltip').hidden = true; $('context-hover')?.replaceChildren(); }
function selectedContext() {
  const pin = new Set(), related = new Set(), relations = [];
  if (state.focus) pin.add(state.focus);
  const chosen = state.event ? [eventMap.get(state.event)].filter(Boolean) : state.selectedEvents.map(id => eventMap.get(id)).filter(Boolean);
  chosen.forEach(e => (e.objectKeys || []).forEach(k => { if (objectMap.has(k)) { pin.add(k); related.add(k); } }));
  if (state.focus && !chosen.length) {
    const focus = objectMap.get(state.focus);
    if (focus?.type === 'institution') model.objects.forEach(o => { if (o.orgId === focus.entityId) related.add(o.key); });
    if (focus?.orgId) related.add(`i:${focus.orgId}`);
  }
  for (const relation of model.relations || []) {
    const keys = [...(relation.sourceKeys || []),...(relation.targetKeys || [])];
    // A histogram segment selects a set for inspection. Reveal its objects,
    // then draw complete branches when an individual event is selected.
    const chosenRelation = state.event && chosen.some(e => e.id === relation.eventId || e.relationIds?.some(id => relation.relationIds?.includes(id)));
    if (chosenRelation || (state.focus && !chosen.length && keys.includes(state.focus) && inRange(relation))) {
      relations.push(relation);
      keys.forEach(k => { if (objectMap.has(k)) { pin.add(k); related.add(k); } });
    }
  }
  return { pin, related, relations };
}
function renderList() {
  if (!model) return;
  const query = state.query.trim().toLowerCase();
  const results = model.objects.filter(o => filtered(o) && (!query || `${displayTitle(o)} ${o.group || ''}`.toLowerCase().includes(query)))
    .sort((a,b) => Number(b.key===state.focus)-Number(a.key===state.focus) || (b.priority || 0)-(a.priority || 0) || a.key.localeCompare(b.key));
  $('object-count').textContent = `${results.length} 个对象 · 机构与编制分别列示`;
  $('object-list').innerHTML = results.slice(0,state.listLimit).map(o => `<button type="button" data-object="${escape(o.key)}" aria-pressed="${o.key===state.focus}"><img src="${iconFor(o)}" alt=""/><span>${escape(rawTitle(o))}<small>${escape(o.orgId ? objectMap.get(`i:${o.orgId}`)?.title || '所属机构待核' : o.group || o.category || '分类未定')}${o.segments?.length ? '' : ' · 年代未明'}</small></span></button>`).join('') || '<p class="ov-muted">没有匹配对象，试试其他名称。</p>';
  $('more-objects').hidden = results.length <= state.listLimit;
}
function eventGlyph(e) {
  return icon(({ establish:'start',restore:'start',abolish:'end',merge:'merge',incorporate:'merge',split:'split',duty_transfer:'transfer',affiliation_change:'legend-affiliation',rename:'change',reorganize:'change' })[e.kind] || 'record');
}
function render() {
  if (!model) return;
  const active=document.activeElement;
  const activeScope=['plot','object-list','histogram','event-legend'].find(id=>$(id).contains(active));
  const focusAttribute=['data-events','data-object','data-bin','data-category-filter'].find(attr=>active?.hasAttribute?.(attr));
  const focusValue=focusAttribute?active.getAttribute(focusAttribute):null;
  const focusCategory=active?.getAttribute?.('data-category');
  pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--plot-pad')) || 20;
  width = Math.max(100,$('plot-scroll').clientWidth-pad*2);
  measure.font = '14px TimelineFZ';
  const context = selectedContext();
  const candidates = model.objects.filter(o => filtered(o) || context.pin.has(o.key));
  layout = layoutTimescape(candidates.map(o => ({ ...o, title:displayTitle(o),markerYears:(markersByKey.get(o.key)||[]).map(e=>e.year) })), {
    range:state.range,width,height:Math.max(160,$('plot-scroll').clientHeight-24)*state.detail,
    pinnedKeys:[...context.pin],relatedKeys:[...context.related],focusKey:state.focus,
    measureText:(text) => measure.measureText(text).width+24,
  });
  const h = Math.max($('plot-scroll').clientHeight,layout.contentHeight+28);
  const selectedKeys = new Set([...context.pin,...context.related]);
  if(state.eventCategory)model.events.filter(e=>e.category===state.eventCategory && inRange(e)).forEach(e=>e.objectKeys?.forEach(k=>selectedKeys.add(k)));
  const hasSelection = Boolean(state.focus || state.event || state.selectedEvents.length || state.eventCategory);
  const itemMap = new Map(layout.items.map(i => [i.key,i]));
  const grid = ticks().map(year => `<line x1="${x(year)}" x2="${x(year)}" y1="19" y2="${h}"/><text x="${x(year)}" y="11" text-anchor="middle">${year}</text>`).join('');
  const contextLines=renderTimescapeContext(layout.contextItems,{width,colorFor:o=>categoryColors[o.category] || '#756156'});
  const contentWidth=Math.max(width,layout.contentWidth || width)+(context.relations.length?40:0);
  const clustersByKey=new Map(layout.items.map(o=>[o.key,clusterTimescapeMarkers((markersByKey.get(o.key)||[]).filter(e=>e.year>=state.range[0]&&e.year<state.range[1]&&(!state.eventCategory||e.category===state.eventCategory)),{yearToX:x,selectedId:state.event})]));
  const labelObstacles=layout.items.map(o=>({x1:o.labelX-4,x2:o.labelX+o.labelWidth+4,y1:o.labelY+4,y2:o.labelY+24}));
  const markerObstacles=layout.items.flatMap(o=>(clustersByKey.get(o.key)||[]).map(c=>{const radius=c.events.some(e=>e.id===state.event)?8:5;return{x1:c.x-radius,x2:c.x+radius,y1:o.y+20-radius,y2:o.y+20+radius};}));
  let unrouted=0;
  // Preserve true endpoint years, and route around labels and other markers.
  const relations = context.relations.flatMap(r => (r.branches || []).filter(branch=>!branch.ambiguousPairMapping && branch.sourceKeys?.length===1 && branch.targetKeys?.length===1).flatMap(branch => (branch.sourceKeys || []).flatMap(source => (branch.targetKeys || []).map(target => {
    const a=itemMap.get(source),b=itemMap.get(target);
    if (!a || !b || !isFiniteYear(branch.sourceYear) || !isFiniteYear(branch.targetYear)) return '';
    const start={x:Math.max(0,Math.min(width,x(branch.sourceYear))),y:a.y+20},end={x:Math.max(0,Math.min(width,x(branch.targetYear))),y:b.y+20};
    const contains=(rect,p)=>p.x>=rect.x1-1&&p.x<=rect.x2+1&&p.y>=rect.y1-1&&p.y<=rect.y2+1;
    const obstacles=[...labelObstacles,...markerObstacles.filter(rect=>!contains(rect,start)&&!contains(rect,end))];
    const route=routeTimescapeRelation({source:start,target:end,obstacles,width:contentWidth,height:h});
    if(!route){unrouted++;return '';}
    const points=route.points.map(p=>({...p}));if(points.length<2)return '';
    // Stop at the glyph edge instead of putting the arrow inside the circle.
    for(const [index,neighbor] of [[0,1],[points.length-1,points.length-2]]){
      const p=points[index],q=points[neighbor],distance=Math.hypot(q.x-p.x,q.y-p.y),ratio=distance?Math.min(7,distance/2)/distance:0;
      p.x+=(q.x-p.x)*ratio;p.y+=(q.y-p.y)*ratio;
    }
    const path=points.map((p,i)=>`${i?'L':'M'}${p.x},${p.y}`).join(' ');
    const clipped=branch.sourceYear<state.range[0]||branch.sourceYear>=state.range[1]||branch.targetYear<state.range[0]||branch.targetYear>=state.range[1];
    return `<path d="${path}"${clipped?' stroke-dasharray="3 4"':''} marker-end="url(#relation-arrow)"><title>${escape(r.label || r.kind || '关系')}${clipped?'（有端点在当前时段外）':''}</title></path>`;
  })))).join('');
  const lines = layout.items.map(o => {
    const y=o.y+20,selected=selectedKeys.has(o.key),color=categoryColors[o.category] || '#756156';
    const intervals=o.intervals || (o.segments || []).map(s=>({...s,x1:x(s.start),x2:x(s.end)}));
    const segs=intervals.map(s=>{
      const a=Math.max(0,s.x1),b=Math.min(width,s.x2);
      if(b<a) return '';
      const cap=Math.min(12,(b-a)/3),startUncertain=s.uncertainStart&&!s.clippedStart,endUncertain=s.uncertainEnd&&!s.clippedEnd;
      const stroke=selected?'#a05343':color;
      return `<path class="life" d="M${a+(startUncertain?cap:0)},${y}H${b-(endUncertain?cap:0)}" stroke="${stroke}"/>${startUncertain?`<path class="life uncertain" d="M${a},${y}H${a+cap}" stroke="${stroke}"/>`:''}${endUncertain?`<path class="life uncertain" d="M${b-cap},${y}H${b}" stroke="${stroke}"/>`:''}${!s.clippedStart&&!startUncertain?`<circle cx="${a}" cy="${y}" r="2.7" fill="${stroke}"/>`:''}${!s.clippedEnd&&!endUncertain?`<circle cx="${b}" cy="${y}" r="2.7" fill="var(--paper)" stroke="${stroke}"/>`:''}`;
    }).join('');
    const lx=Math.max(0,Math.min(width-o.labelWidth,o.labelX ?? intervals[0]?.x1 ?? 0)),ly=(o.labelY ?? o.y-7)+20;
    const label=`<rect class="label-bg" x="${lx-2}" y="${ly-14}" width="${o.labelWidth+4}" height="18" rx="1" fill="var(--paper)"/><image href="${iconFor(o)}" x="${lx}" y="${ly-12}" width="13" height="14"/><text x="${lx+18}" y="${ly}">${escape(o.title)}</text>`;
    const marks=clustersByKey.get(o.key).map(cluster=>{
      const es=cluster.events,e=cluster.anchor,cx=cluster.x,active=es.some(v=>v.id===state.event);
      return `<g class="ov-marker" data-events="${escape(es.map(v=>v.id).join('|'))}" tabindex="0" role="button" aria-label="${escape(`${labelForTime(e)} ${e.title || e.text}${es.length>1?` 等${es.length}项变化`:''}`)}"><rect x="${cx-6}" y="${y-7}" width="12" height="14" fill="transparent"/><image href="${eventGlyph(e)}" x="${cx-5}" y="${y-5}" width="10" height="10"/>${active?`<circle cx="${cx}" cy="${y}" r="7" fill="none" stroke="#a05343"/>`:''}</g>`;
    }).join('');
    return `<g class="ov-object${selected?' is-selected':hasSelection?' is-dimmed':''}" data-object="${escape(o.key)}" role="button" tabindex="0" aria-label="${escape(o.title)}">${segs}${label}${marks}<title>${escape(o.title)} · ${o.type==='institution'?'机构':'编制'}${o.roleEvidence?` · ${o.roleEvidence}`:''}</title></g>`;
  }).join('');
  $('plot').setAttribute('width',contentWidth+pad*2);$('plot').setAttribute('height',h);
  $('plot').innerHTML=`<defs><marker id="relation-arrow" markerWidth="5" markerHeight="5" refX="5" refY="2.5" orient="auto"><path d="M0,0L5,2.5L0,5" fill="#a05343"/></marker></defs><g transform="translate(${pad},0)"><g class="ov-grid">${grid}</g><g class="ov-context" stroke-opacity="${layout.contextOpacity}" opacity="${hasSelection ? .5 : 1}">${contextLines}</g><g id="context-hover" class="ov-context-hover"></g><g class="ov-relations">${relations}</g>${lines}</g>`;
  $('empty').hidden=layout.contextItems.length>0;
  const lifeCount=layout.contextItems.filter(o=>o.intervals.length).length;
  const markerOnlyCount=layout.contextItems.filter(o=>!o.intervals.length&&o.markerXs.length).length;
  $('scene-status').textContent=`全量 ${lifeCount} 条存续线${markerOnlyCount?` · ${markerOnlyCount} 个仅有变化点的对象`:''} · ${layout.items.length} 个展开标签${unrouted?` · ${unrouted} 条连接空间不足，可展开细节查看`:''}`;
  $('range-label').textContent=`${Math.floor(state.range[0])}—${Math.ceil(state.range[1])-1} 年`;
  $('range-label').title='同时展示这一时期内的全部存续区间；拖动底轴可放大时段';
  $('clear-selection').disabled=!hasSelection && !state.eventCategory;
  renderHistogram(candidates.filter(filtered)); renderList();
  // Read actual geometry rather than assuming a scrollbar width on macOS.
  const plotBox=$('plot-scroll').getBoundingClientRect(),footer=$('project-timeline').parentElement;
  footer.style.paddingLeft=`${plotBox.left+pad}px`;footer.style.paddingRight=`${Math.max(0,innerWidth-plotBox.left-pad-width)}px`;
  axis?.update({range:state.range,width});
  $('project-timeline').style.width=`${width}px`;
  syncHorizontalScroll();
  if(pendingScrollKey){const item=itemMap.get(pendingScrollKey);if(item)$('plot-scroll').scrollTop=Math.max(0,item.y-$('plot-scroll').clientHeight*.35);pendingScrollKey=null;}
  if(activeScope&&!active.isConnected){const selector=focusAttribute?`[${focusAttribute}="${CSS.escape(focusValue)}"]${focusCategory?`[data-category="${CSS.escape(focusCategory)}"]`:''}`:null;const replacement=selector?$(activeScope).querySelector(selector):null;(replacement || $('plot-scroll')).focus({preventScroll:true});}
}
function syncHorizontalScroll(){
  const offset=$('plot-scroll').scrollLeft;
  $('histogram').style.transform=`translateX(${-offset}px)`;
  $('project-timeline').style.transform=`translateX(${-offset}px)`;
}
function filteredEvents(objects) {
  const keys=new Set(objects.map(o=>o.key));
  const entities=new Map(core.entities.map(e=>[e.id,e]));
  return model.events.filter(e=>{
    if((e.objectKeys || []).some(k=>keys.has(k)))return true;
    if(e.objectKeys?.length)return false;
    // A documented event with an unknown staffing location still belongs in
    // the distribution. Never invent a nearest/future institution to draw it.
    return (e.entityIds || []).some(id=>{
      const entity=entities.get(id);if(!entity)return false;
      return (!state.category || entity.category===state.category) &&
        (state.type==='all' || (state.type==='institution'?entity.type==='机构':entity.type==='官职'));
    });
  });
}
function renderHistogram(objects) {
  const events=filteredEvents(objects),span=state.range[1]-state.range[0],binYears=span>200?10:span>70?5:1;
  const distribution=aggregateTimescapeEvents(events,{range:state.range,binYears});
  state.distribution=distribution;
  const max=Math.max(1,...distribution.bins.map(b=>b.total)),height=90;
  $('histogram').setAttribute('viewBox',`0 0 ${width} ${height}`);
  $('histogram').style.width=`${width}px`;
  $('histogram').setAttribute('preserveAspectRatio','none');
  $('histogram').innerHTML=distribution.bins.map((b,i)=>{
    let cumulative=0;
    return CATEGORIES.map(c=>{
      const count=b.counts[c.key] || 0,barH=count/max*68,y=76-(cumulative+count)/max*68;cumulative+=count;
      const label=b.labelStart===b.labelEnd?`${b.labelStart}年`:`${b.labelStart}—${b.labelEnd}年`;
      return count?`<rect data-bin="${i}" data-category="${c.key}" x="${x(b.start)+.6}" y="${y}" width="${Math.max(.7,x(b.end)-x(b.start)-1.2)}" height="${barH}" fill="${c.color}" opacity="${!state.eventCategory||state.eventCategory===c.key?'.88':'.23'}" role="button" tabindex="0" aria-label="${label} ${c.label} ${count}项"><title>${label} · ${c.label} ${count}项${b.clippedStart||b.clippedEnd?'（仅统计当前范围内的记录）':''}</title></rect>`:'';
    }).join('');
  }).join('')+`<text x="0" y="9">${max} 项</text><line x1="0" x2="${width}" y1="77" y2="77" stroke="#918069" stroke-width=".6"/>`;
  const unbound=events.filter(e=>!e.objectKeys?.length && inRange(e)).length;
  $('histogram-note').textContent=`每柱 ${binYears} 年 · ${distribution.exactCount ?? distribution.bins.reduce((n,b)=>n+b.total,0)} 项可定年变化 · 全量统计${unbound?`，含 ${unbound} 项归属待定记载`:''}`;
  $('uncertain-events').textContent=`时间待定 ${distribution.uncertainCount || 0}`;
  $('event-legend').innerHTML=CATEGORIES.map(c=>`<button data-category-filter="${c.key}" aria-pressed="${state.eventCategory===c.key}" type="button"><i style="background:${c.color}"></i>${c.label}</button>`).join('');
}
function openDetails(title) {
  $('detail-title').textContent=title;$('details').hidden=false;document.body.classList.add('has-details');schedule();
}
function eventList(events) {
  return `<ul class="ov-event-list">${events.map(e=>`<li><button data-event="${escape(e.id)}" class="${e.id===state.event?'is-selected':''}"><small>${escape(labelForTime(e))} · ${escape(categoryMap.get(e.category)?.label || '变化')}</small>${escape(e.title || e.text || e.kind)}</button></li>`).join('')}</ul>`;
}
function showEventList(events,title) {
  detailVersion++;openDetails(title);
  $('detail-content').innerHTML=`<p class="ov-muted">${events.length} 项独立变化。选择一项可展开完整参与对象及原文证据。</p>${eventList(events)}`;
}
function selectObject(key) {
  const object=objectMap.get(key);if(!object) return;
  document.body.classList.remove('objects-open');$('toggle-objects').setAttribute('aria-expanded','false');
  state.focus=key;state.event=null;state.selectedEvents=[];state.eventCategory=null;
  openDetails(rawTitle(object));const token=++detailVersion;
  const events=(eventsByKey.get(key) || []).slice().sort((a,b)=>(a.year??Infinity)-(b.year??Infinity));
  const periods=(object.segments || []).map(s=>{
    const uncertain=[s.uncertainStart?'起点不确定':'',s.uncertainEnd?'止点不确定':''].filter(Boolean).join('，');
    return `${Math.floor(s.start)}—${Math.ceil(s.end)-1}年${uncertain?`（${uncertain}）`:''}`;
  }).join('、');
  $('detail-content').innerHTML=`<p class="ov-muted">${escape(object.orgId?`${objectMap.get(`i:${object.orgId}`)?.title || '机构'}的编制`:object.group || object.category || '机构')}</p><p>${periods?`存续区间：${escape(periods)}`:'暂无可定位到年份的存续区间。'}</p><div class="ov-detail-actions"><button data-fit-object="${escape(key)}">查看完整存续</button><a href="./?view=evolution&entity=${object.entityId}">打开详细演变</a></div>${object.roleEvidence?`<details class="ov-source"><summary>显示优先级依据</summary><p>${escape(object.roleEvidence)}</p><p class="ov-muted">由现有记载生成的展示排序，尚未进行历史重要性标注。</p></details>`:''}<h3>变化记载 · ${events.length}</h3>${events.length?eventList(events):'<p class="ov-muted">未记录可分类的独立变化。</p>'}<div id="source-content"><p class="ov-muted">正在读取词条原文…</p></div>`;
  loadEvidence('entity',object.entityId).then(data=>{if(token===detailVersion && $('source-content')) $('source-content').innerHTML=dictionaryHtml(data);}).catch(error=>{if(token===detailVersion && $('source-content')) $('source-content').textContent=`原文读取失败：${error.message}`;});
  pendingScrollKey=key;schedule();
}
function selectEvent(id) {
  const event=eventMap.get(id);if(!event) return;
  state.event=id;state.selectedEvents=[];state.eventCategory=null;
  if(!event.objectKeys?.includes(state.focus)) state.focus=event.objectKeys?.[0] || null;
  openDetails(event.title || '变化事件');const token=++detailVersion;
  const participants=[...new Set(event.objectKeys || [])].map(k=>objectMap.get(k)).filter(Boolean);
  $('detail-content').innerHTML=`<p class="ov-muted">${escape(labelForTime(event))} · ${escape(categoryMap.get(event.category)?.label || '变化')}${event.timeType!=='exact'?' · 时间有不确定性':''}</p><p>${escape(event.text || event.title)}</p><h3>参与对象 · ${participants.length}</h3><div class="ov-detail-actions">${participants.map(o=>`<button data-object="${escape(o.key)}">${escape(displayTitle(o))}</button>`).join('')}</div><div class="ov-detail-actions">${participants[0]?`<a href="./?view=evolution&entity=${participants[0].entityId}">详细演变与核验</a>`:''}</div><div id="source-content"><p class="ov-muted">正在读取本事件的原文证据…</p></div>`;
  if(!participants.length)$('source-content').insertAdjacentHTML('beforebegin','<p class="ov-muted">此事件已计入变化分布；所属机构或编制位置尚不明确，因此没有生成存续线。</p>');
  if(model.relations.some(r=>r.eventId===id && r.branches?.some(b=>b.ambiguousPairMapping || b.sourceKeys?.length>1 || b.targetKeys?.length>1)))$('source-content').insertAdjacentHTML('beforebegin','<p class="ov-muted">这条关系未区分具体编制归属，候选对象已高亮，未绘制未经证实的跨机构连接。</p>');
  // Relations carry their own source entries; endpoint entities supply T/R
  // citations and verbatim quotations. Neither endpoint's entry replaces the
  // provenance of the relation itself.
  const requests=[...(event.relationIds || []).map(id=>['relation',id]),...[...new Set([...(event.entityIds || []),...participants.map(o=>o.entityId)])].map(id=>['entity',id])];
  Promise.allSettled(requests.map(([type,id])=>loadEvidence(type,id))).then(results=>{
    if(token!==detailVersion || !$('source-content'))return;
    const data=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
    $('source-content').innerHTML=evidenceHtml(data,event)+(results.some(r=>r.status==='rejected')?'<p class="ov-muted">部分来源读取失败，可在详细演变中继续核对。</p>':'');
  });pendingScrollKey=state.focus;schedule();
}
async function loadEvidence(type,id) {
  const key=`${type}:${id}`;if(evidenceCache.has(key))return evidenceCache.get(key);
  const response=await fetch(`/api/details/${type}/${encodeURIComponent(id)}`);if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const data=await response.json();evidenceCache.set(key,data);return data;
}
function clearSelection() { state.focus=null;state.event=null;state.selectedEvents=[];state.eventCategory=null;detailVersion++;$('details').hidden=true;document.body.classList.remove('has-details');hideTooltip();schedule(); }
function activate(target) {
  if(target.dataset.events){const events=[...new Set(target.dataset.events.split('|'))].map(id=>eventMap.get(id)).filter(Boolean);if(events.length===1)selectEvent(events[0].id);else{state.selectedEvents=events.map(e=>e.id);state.event=null;showEventList(events,'邻近变化');schedule();}return;}
  if(target.dataset.event){selectEvent(target.dataset.event);return;}
  if(target.dataset.object){selectObject(target.dataset.object);return;}
  if(target.dataset.fitObject){const o=objectMap.get(target.dataset.fitObject);if(o?.segments?.length)setRange([Math.min(...o.segments.map(s=>s.start))-2,Math.max(...o.segments.map(s=>s.end))+2]);return;}
  if(target.dataset.bin){selectBin(Number(target.dataset.bin),target.dataset.category);return;}
}
function selectBin(index,category) {
  const bin=state.distribution?.bins[index];if(!bin)return;
  const events=bin.eventIds.map(id=>eventMap.get(id)).filter(e=>e && e.category===category);
  state.selectedEvents=events.map(e=>e.id);state.event=null;state.focus=null;
  showEventList(events,`${bin.labelStart===bin.labelEnd?bin.labelStart:`${bin.labelStart}—${bin.labelEnd}`}年 · ${categoryMap.get(category)?.label || '变化'}`);schedule();$('plot-scroll').scrollTop=0;
}
document.addEventListener('click',event=>{const target=event.target.closest('[data-events],[data-event],[data-object],[data-fit-object],[data-bin]');if(target)activate(target);});
document.addEventListener('keydown',event=>{
  if(['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))return;
  if(event.key==='Escape'){hideTooltip();$('details').hidden=true;document.body.classList.remove('has-details','objects-open');$('toggle-objects').setAttribute('aria-expanded','false');schedule();return;}
  if(event.key==='Enter'||event.key===' '){const target=event.target.closest('g[role=button],rect[role=button]');if(target){event.preventDefault();activate(target);}}
});
function contextAtPointer(event) {
  if(!layout)return null;
  const box=$('plot').getBoundingClientRect();
  const px=event.clientX-box.left-pad,py=event.clientY-box.top-20;
  if(px<0||px>width)return null;
  return hitTestTimescapeContext(layout.contextItems,px,py);
}
$('plot').addEventListener('click',event=>{
  if(event.target.closest('[data-object],[data-events]'))return;
  const item=contextAtPointer(event);if(item)selectObject(item.key);
});
$('plot').addEventListener('pointermove',event=>{
  const marker=event.target.closest('[data-events]'),row=event.target.closest('[data-object]');
  $('context-hover')?.replaceChildren();
  if(marker){const es=marker.dataset.events.split('|').map(id=>eventMap.get(id)).filter(Boolean);showTooltip(event,es.map(e=>`<strong>${escape(labelForTime(e))}</strong> ${escape(e.title || e.text)}`).join('<br/>'));}
  else {
    const item=row?null:contextAtPointer(event),o=objectMap.get(row?.dataset.object || item?.key);
    if(o){
      if(item)$('context-hover').innerHTML=renderTimescapeContext([item],{width,colorFor:()=> '#a05343'});
      showTooltip(event,`<strong>${escape(displayTitle(o))}</strong><br/>${escape(o.group || o.category || '分类未定')} · 点击查看存续、关系与原文`);
    }else hideTooltip();
  }
});
$('plot').addEventListener('pointerleave',hideTooltip);
$('plot-scroll').addEventListener('wheel',event=>{
  if(event.ctrlKey||event.metaKey){event.preventDefault();const box=$('plot-scroll').getBoundingClientRect();zoom(Math.exp(event.deltaY*.002),(event.clientX-box.left-pad+$('plot-scroll').scrollLeft)/width);}
  else if(Math.abs(event.deltaX)>Math.abs(event.deltaY)){event.preventDefault();const d=event.deltaX/width*(state.range[1]-state.range[0]);setRange(state.range.map(y=>y+d));}
},{passive:false});
$('plot-scroll').addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();const d=(state.range[1]-state.range[0])*.1*(event.key==='ArrowRight'?1:-1);setRange(state.range.map(y=>y+d));}});
$('plot-scroll').addEventListener('scroll',()=>{hideTooltip();syncHorizontalScroll();},{passive:true});
$('zoom-in').onclick=()=>zoom(.6);$('zoom-out').onclick=()=>zoom(1/.6);$('fit').onclick=()=>{if(core)setRange([core.meta.yearMin,core.meta.yearMax+1]);};
$('reset').onclick=()=>{if(!core)return;clearSelection();state.type='all';state.category='';state.query='';state.detail=1;$('search').value='';$('category').value='';$('detail-level').value=1;document.querySelectorAll('[data-type]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.type==='all'));$('details').hidden=true;document.body.classList.remove('has-details');setRange([core.meta.yearMin,core.meta.yearMax+1]);};
$('clear-selection').onclick=clearSelection;
$('toggle-objects').onclick=()=>{const open=document.body.classList.toggle('objects-open');$('toggle-objects').setAttribute('aria-expanded',String(open));if(open)$('search').focus();};
$('close-details').onclick=()=>{$('details').hidden=true;document.body.classList.remove('has-details');schedule();};
$('category').onchange=event=>{state.category=event.target.value;state.selectedEvents=[];schedule();};
$('detail-level').oninput=event=>{state.detail=Number(event.target.value);schedule();};
$('search').oninput=event=>{state.query=event.target.value;state.listLimit=100;renderList();};
$('more-objects').onclick=()=>{state.listLimit+=100;renderList();};
document.querySelectorAll('[data-type]').forEach(button=>button.onclick=()=>{state.type=button.dataset.type;state.selectedEvents=[];document.querySelectorAll('[data-type]').forEach(b=>b.setAttribute('aria-pressed',b===button));schedule();});
$('event-legend').onclick=event=>{const key=event.target.closest('[data-category-filter]')?.dataset.categoryFilter;if(key){state.eventCategory=state.eventCategory===key?null:key;schedule();}};
$('uncertain-events').onclick=()=>showEventList(state.distribution?.uncertainEvents || [],'时间待定的变化');
const resizeObserver=new ResizeObserver(schedule);resizeObserver.observe($('plot-scroll'));
async function start() {
  const response=await fetch('/data/song-bureaucracy-core.json',{cache:'no-store'});if(!response.ok)throw new Error(`数据读取失败：HTTP ${response.status}`);
  core=await response.json();state.range=[core.meta.yearMin,core.meta.yearMax+1];
  axis=createProjectTimeline($('project-timeline'),{data:core,onRangeChange:setRange});
  axis.ready.catch(error=>{$('scene-status').textContent=`时间轴读取失败：${error.message}`;});
  worker=new Worker(new URL('./timescape.worker.js',import.meta.url),{type:'module'});
  model=await new Promise((resolve,reject)=>{
    worker.onmessage=({data})=>{
      if(data.type==='ready')resolve(data.model);
      else if(data.type==='error')reject(new Error(data.message));
      else if(data.type==='progress'){const progress=typeof data.progress==='number'?data.progress:data.progress?.progress;$('scene-status').textContent=`正在计算真实存续与编制${Number.isFinite(progress)?` · ${Math.round(progress*100)}%`:''}…`;}
    };worker.onerror=event=>reject(new Error(event.message || '存续计算失败'));worker.postMessage(core);
  });worker.terminate();worker=null;
  objectMap=new Map(model.objects.map(o=>[o.key,o]));eventMap=new Map(model.events.map(e=>[String(e.id),{...e,id:String(e.id)}]));model.events=[...eventMap.values()];
  for(const e of model.events)for(const key of e.objectKeys || []){if(!eventsByKey.has(key))eventsByKey.set(key,[]);eventsByKey.get(key).push(e);}
  const branchesByEvent=new Map();
  for(const relation of model.relations || []){if(!branchesByEvent.has(relation.eventId))branchesByEvent.set(relation.eventId,[]);branchesByEvent.get(relation.eventId).push(...(relation.branches || []));}
  for(const [key,events] of eventsByKey){
    const markers=[];
    for(const e of events.filter(e=>e.timeType==='exact')){
      const branches=(branchesByEvent.get(e.id)||[]).filter(b=>b.sourceKeys.includes(key)||b.targetKeys.includes(key));
      const years=branches.length?branches.flatMap(b=>[...(b.sourceKeys.includes(key)?[b.sourceYear]:[]),...(b.targetKeys.includes(key)?[b.targetYear]:[])]):[e.year];
      for(const year of new Set(years.filter(isFiniteYear)))markers.push({...e,year:Number(year)});
    }
    markersByKey.set(key,markers);
  }
  $('object-kind-key').innerHTML=`<img src="${icon('institution')}" alt=""/>机构 <img src="${icon('functional')}" alt=""/>官 <img src="${icon('clerk')}" alt=""/>吏`;
  $('category').innerHTML='<option value="">全部领域</option>'+[...new Set(model.objects.map(o=>o.category).filter(Boolean))].map(c=>`<option>${escape(c)}</option>`).join('');
  await document.fonts.ready;schedule();
  const entity=new URLSearchParams(location.search).get('entity');if(entity && objectMap.has(`i:${entity}`))selectObject(`i:${entity}`);
}
start().catch(error=>{$('scene-status').textContent=error.message;$('object-count').textContent='加载失败，可刷新重试';$('empty').hidden=false;$('empty').textContent=`${error.message}。请刷新页面重试。`;worker?.terminate();worker=null;});
window.addEventListener('pagehide',()=>{worker?.terminate();axis?.destroy();resizeObserver.disconnect();if(frame)cancelAnimationFrame(frame);},{once:true});
