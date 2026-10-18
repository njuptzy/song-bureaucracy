import './overview.css';
import { layoutTimescape, aggregateTimescapeEvents } from './timescape_layout.js';
import { createProjectTimeline } from './project_timeline.js';
import { renderDictionaryHtml as dictionaryHtml, renderEvidenceHtml as evidenceHtml } from './timescape_evidence.js';
import { routeTimescapeRelation } from './timescape_routes.js';
import { clusterTimescapeMarkers } from './timescape_marks.js';
import { renderTimescapeGlyphs } from './timescape_glyphs.js';
import { captureTimescapeScrollAnchor, resolveTimescapeScrollAnchor, visibleTimescapeLabels } from './timescape_viewport.js';
import { buildTimelineYearTicks } from '../utils/timeline_data.js';
import { layoutFocusedView } from './timescape_focus.js';
import { KIND_ORDER, contextRows, emptyFilters, facetCounts, filtersActive, histogramBins, kindOf, passesFilters } from './timescape_panels.js';

const $ = (id) => document.getElementById(id);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
const assets = import.meta.glob('../assets/latest-timeline/*.svg', { eager: true, query: '?url', import: 'default' });
const icon = (name) => assets[`../assets/latest-timeline/${name}.svg`];
const iconFor = (o) => icon(o.type === 'institution' ? 'institution' : o.type === 'clerk' ? 'clerk' : 'functional');
// 对象类型标记：色块加单字，参照 TimeScape 名称前的类型小图标。unknown 为官、吏未能判定的编制。
const KIND_BADGES = {
  institution: { text:'机', fill:'#8b3a2e', label:'机构' },
  office: { text:'官', fill:'#3f5f7a', label:'官' },
  clerk: { text:'吏', fill:'#5d7a52', label:'吏' },
  unknown: { text:'职', fill:'#9a8b7a', label:'官吏未定' },
};
const badgeFor = (o) => KIND_BADGES[o.type] || KIND_BADGES.unknown;
const badgeHtml = (o) => { const b = badgeFor(o); return `<span class="ov-kind" style="background:${b.fill}" aria-hidden="true">${b.text}</span>`; };
const CATEGORIES = [
  { key:'name', label:'名称', color:'#9a713a' },
  { key:'structure', label:'机构与隶属', color:'#a05343' },
  { key:'staff', label:'编制与职级', color:'#637a6a' },
  { key:'duty', label:'职责', color:'#657e8b' },
];
const categoryMap = new Map(CATEGORIES.map(c => [c.key, c]));
const categoryColors = { '中央机构':'#735632', '内廷机构':'#956e58', '路级机构':'#617864', '州县机构':'#697d87', '军队机构':'#89636b' };
const BOOKMARK_KEY = 'song-overview-bookmarks';
const loadBookmarks = () => { try { const value = JSON.parse(localStorage.getItem(BOOKMARK_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } };
const saveBookmarks = () => { try { localStorage.setItem(BOOKMARK_KEY, JSON.stringify(state.bookmarks)); } catch { /* 无痕模式等无法保存时只在本页保留 */ } };
const state = { range:[960,1280], query:'', detail:1, focus:null, selected:[], view:'global', event:null, eventCategory:null, selectedEvents:[], filters:emptyFilters(), contextWeights:{overview:{},focus:{}}, bookmarks:loadBookmarks(), priorityMax:1 };
let model, core, axis, worker, layout, frame = 0, detailVersion = 0, width = 0, pad = 20, pendingScrollKey = null, pendingVerticalScroll = null;
let objectMap = new Map(), eventMap = new Map(), eventsByKey = new Map(), markersByKey = new Map();
let viewportGlyphs = [];
// 每个选中对象一种系统色，用于关联色条与聚焦视图的连线。
const SELECTION_COLORS = ['#a05343','#3f5f7a','#5d7a52','#9a713a','#85558f','#4f7f86'];
const selectionColor = (key) => SELECTION_COLORS[Math.max(0,state.selected.indexOf(key)) % SELECTION_COLORS.length];
let globalLayout = null;
const duplicateTitles = new Set();
const evidenceCache = new Map();
const measure = document.createElement('canvas').getContext('2d');
const widthCache = new Map();
const measureText = (text,o) => { const key=`${o.fontSize}|${text}`; let w=widthCache.get(key); if(w===undefined){measure.font=`${o.fontSize}px TimelineFZ`;w=measure.measureText(text).width;widthCache.set(key,w);} return w; };
// 交给布局的候选数组只在筛选或固定集合变化时重建，布局才能复用与时间范围无关的全局参考阶段。
let candidateCache = { signature: null, objects: null, raw: null };
function layoutCandidates(pinKeys) {
  const signature = `${JSON.stringify({ k: state.filters.keyword, p: state.filters.priority, t: [...state.filters.kinds], c: [...state.filters.categories], o: [...state.filters.orgs] })}|${[...pinKeys].sort().join(',')}`;
  if (candidateCache.signature === signature) return candidateCache;
  const raw = model.objects.filter(o => filtered(o) || pinKeys.has(o.key));
  const objects = raw.map(o => ({ ...o, title:rawTitle(o),accessibleTitle:displayTitle(o),contextTitle:o.orgId&&duplicateTitles.has(o.title)?objectMap.get(`i:${o.orgId}`)?.title || '所属机构待核':'',markerYears:(markersByKey.get(o.key)||[]).map(e=>e.year) }));
  candidateCache = { signature, objects, raw };
  return candidateCache;
}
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
const searchTextByKey = new Map();
const searchText = (o) => searchTextByKey.get(o.key) || String(o.title || '').toLowerCase();
const filtered = (o) => passesFilters(o, state.filters, { searchText });
const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
// 连续交互（滚轮缩放、平移、拖选时段、悬停重排）时先只做严格采样，停止 150ms 后再补齐空隙，保证帧率。
let interacting = false, settleTimer = null;
const scheduleInteractive = () => { interacting = true; clearTimeout(settleTimer); settleTimer = setTimeout(() => { interacting = false; schedule(); }, 150); schedule(); };

function setRange(range) {
  const min = core?.meta?.yearMin ?? 960, max = (core?.meta?.yearMax ?? 1279) + 1;
  let [a,b] = range.map(Number);
  if (!Number.isFinite(a+b)) return;
  const span = Math.min(max-min, Math.max(3,b-a));
  a = Math.min(max-span,Math.max(min,a)); b = a+span;
  state.range = [a,b]; scheduleInteractive();
}
function zoom(factor, anchor = .5, verticalAnchor = .5) {
  const [a,b] = state.range, next = (b-a)*factor, center = a+(b-a)*anchor;
  const before = state.detail;
  state.detail = Math.max(1,Math.min(12,state.detail/factor));
  const viewport = $('plot-scroll');
  pendingVerticalScroll = captureTimescapeScrollAnchor(layout, {
    scrollTop:viewport.scrollTop,height:viewport.clientHeight,
    fraction:verticalAnchor,scaleRatio:state.detail/before,
  });
  setRange([center-next*anchor,center+next*(1-anchor)]);
}
function showTooltip(event, html) {
  const t = $('tooltip'); t.innerHTML = html; t.hidden = false;
  t.style.left = `${Math.max(8,Math.min(event.clientX+14,innerWidth-t.offsetWidth-12))}px`;
  t.style.top = `${Math.max(8,Math.min(event.clientY+14,innerHeight-t.offsetHeight-12))}px`;
}
function hideTooltip() { $('tooltip').hidden = true; $('tooltip').classList.remove('is-label'); }
// 当前生效的选中集合：已选对象 + 悬停对象（TimeScape：悬停即临时选中，移开撤销）。
function selectedRelatedKeys() {
  const keys=new Set();
  for(const k of state.selected)for(const r of (relevanceOf(k) || new Map()).keys())keys.add(r);
  return keys;
}
function effectiveSelection() {
  const keys=state.selected.filter(k=>objectMap.has(k));
  if(hoverKey && objectMap.has(hoverKey) && !keys.includes(hoverKey))keys.push(hoverKey);
  return keys;
}
// 关联强度：与右栏“上下文信息”同一套分量与权重，按每个选中对象归一到 0..1。
const relevanceCache=new Map();
function relevanceOf(key) {
  const cacheKey=`${key}|${state.range.join(',')}|${JSON.stringify(state.contextWeights.focus)}`;
  if(relevanceCache.has(cacheKey))return relevanceCache.get(cacheKey);
  const focus=objectMap.get(key);
  const result=contextRows({objects:model.objects,focus,range:state.range,eventsByKey,relations:model.relations || [],weights:state.contextWeights.focus,limit:200});
  const max=Math.max(1e-9,...result.rows.map(r=>r.score));
  const map=new Map(result.rows.map(r=>[r.object.key,r.score/max]));
  if(relevanceCache.size>60)relevanceCache.clear();
  relevanceCache.set(cacheKey,map);
  return map;
}
function selectedContext() {
  const pin = new Set(), related = new Set(), relations = [];
  const selection = effectiveSelection();
  state.selected.forEach(k=>{if(objectMap.has(k))pin.add(k);});
  const chosen = state.event ? [eventMap.get(state.event)].filter(Boolean) : state.selectedEvents.map(id => eventMap.get(id)).filter(Boolean);
  chosen.forEach(e => (e.objectKeys || []).forEach(k => { if (objectMap.has(k)) { pin.add(k); related.add(k); } }));
  const relevance = new Map(selection.map(k=>[k,relevanceOf(k)]));
  if (!chosen.length) for (const map of relevance.values()) for (const k of map.keys()) related.add(k);
  for (const relation of model.relations || []) {
    const keys = [...(relation.sourceKeys || []),...(relation.targetKeys || [])];
    const chosenRelation = state.event && chosen.some(e => e.id === relation.eventId || e.relationIds?.some(id => relation.relationIds?.includes(id)));
    // 演变连线只画已确认选中的当前对象，悬停与多选只做布局和色条，避免连线过密。
    if (chosenRelation || (state.focus && !chosen.length && keys.includes(state.focus) && inRange(relation))) relations.push(relation);
  }
  return { pin, related, relations, selection, relevance };
}
function renderSearchResults() {
  const box=$('search-results');
  const query=state.query.trim().toLowerCase();
  if(!model || !query){box.hidden=true;box.innerHTML='';return;}
  const results=model.objects.filter(o=>`${displayTitle(o)} ${o.group || ''}`.toLowerCase().includes(query))
    .sort((a,b)=>(b.priority || 0)-(a.priority || 0) || a.key.localeCompare(b.key)).slice(0,12);
  box.innerHTML=results.map(o=>`<button type="button" data-object="${escape(o.key)}">${badgeHtml(o)}<span>${escape(rawTitle(o))}<small>${escape(o.orgId ? objectMap.get(`i:${o.orgId}`)?.title || '所属机构待核' : o.group || o.category || '分类未定')}${o.segments?.length ? '' : ' · 年代未明'}</small></span></button>`).join('') || '<p class="ov-muted">没有匹配对象，试试其他名称。</p>';
  box.hidden=false;
}
// 左栏：交叉筛选。每项计数只受其他筛选影响，多项筛选取交集。
function facetBars(entries, selected, attribute, labelOf, colorOf) {
  const max=Math.max(1,...entries.map(([,count])=>count));
  return entries.map(([key,count])=>`<button type="button" data-${attribute}="${escape(key)}" aria-pressed="${selected.has(key)}" aria-label="${escape(labelOf(key).replace(/<span class="ov-kind"[^>]*>[^<]*<\/span>/,'').replace(/<[^>]+>/g,''))} ${count}"><span class="ov-bar-label">${labelOf(key)}</span><span class="ov-bar"><i style="width:${(count/max*100).toFixed(1)}%;background:${colorOf(key)}"></i></span><span class="ov-bar-count">${count}</span></button>`).join('') || '<p class="ov-muted">无</p>';
}
let panelSignature=null;
function renderPanels() {
  if(!model)return;
  const signature=JSON.stringify({k:state.filters.keyword,p:state.filters.priority,t:[...state.filters.kinds],c:[...state.filters.categories],o:[...state.filters.orgs],w:$('priority-hist').clientWidth});
  if(signature===panelSignature && !priorityDrag)return;
  panelSignature=signature;
  const f=state.filters,counts=facetCounts(model.objects,f,{searchText});
  $('object-total').textContent=filtersActive(f)?`筛选后 ${counts.total} / 共 ${model.objects.length} 个对象`:`共 ${model.objects.length} 个对象`;
  $('clear-filters').hidden=!filtersActive(f);
  const withSelected=(entries,selected)=>{const keys=new Set(entries.map(([k])=>k));return [...entries,...[...selected].filter(k=>!keys.has(k)).map(k=>[k,0])];};
  $('type-facet').innerHTML=facetBars(withSelected(KIND_ORDER.map(k=>[k,counts.kinds.get(k)||0]).filter(([,n])=>n),f.kinds),f.kinds,'kind',
    k=>`<span class="ov-kind" style="background:${KIND_BADGES[k].fill}" aria-hidden="true">${KIND_BADGES[k].text}</span>${KIND_BADGES[k].label}`,k=>KIND_BADGES[k].fill);
  $('category-facet').innerHTML=facetBars(withSelected([...counts.categories].sort((a,b)=>b[1]-a[1]),f.categories),f.categories,'category',
    c=>escape(c),c=>categoryColors[c] || '#918069');
  const orgs=withSelected([...counts.orgs].sort((a,b)=>b[1]-a[1]).slice(0,40),f.orgs);
  $('org-facet').innerHTML=orgs.map(([id,count])=>`<button type="button" data-org="${escape(id)}" aria-pressed="${f.orgs.has(id)}"><span>${escape(objectMap.get(`i:${id}`)?.title || `机构 ${id}`)}</span><span class="ov-bar-count">${count}</span></button>`).join('') || '<p class="ov-muted">无</p>';
  renderPriority(counts.priorities);
}
let priorityDrag=null;
function renderPriority(values) {
  const svg=$('priority-hist'),w=Math.max(120,svg.clientWidth || 200),h=46,bins=histogramBins(values,{bins:24,min:0,max:state.priorityMax});
  const max=Math.max(1,...bins.counts),bw=w/bins.counts.length,toX=v=>v/state.priorityMax*w;
  const range=priorityDrag?.range || state.filters.priority;
  svg.setAttribute('viewBox',`0 0 ${w} ${h+12}`);
  svg.innerHTML=bins.counts.map((n,i)=>{const bh=n?Math.max(1.5,Math.sqrt(n/max)*h):0;const mid=bins.lo+(i+.5)*bins.width;const inside=!range || (mid>=range[0]&&mid<=range[1]);return `<rect x="${i*bw+.5}" y="${h-bh}" width="${Math.max(.5,bw-1)}" height="${bh}" fill="#8b6b4a" opacity="${inside?.85:.25}"/>`;}).join('')
    +(range?`<rect class="ov-brush" x="${toX(range[0])}" y="0" width="${Math.max(1,toX(range[1])-toX(range[0]))}" height="${h}"/>`:'')
    +`<text x="0" y="${h+10}">低</text><text x="${w}" y="${h+10}" text-anchor="end">高</text><text x="${w}" y="9" text-anchor="end">${max}</text>`;
  $('priority-note').textContent=state.filters.priority?`${state.filters.priority[0].toFixed(2)}—${state.filters.priority[1].toFixed(2)}，双击清除`:'拖动选择区间';
}
// 书签：保存当前时间范围、纵向展开、滚动位置与选中对象，只存在本浏览器。
function renderBookmarks() {
  $('bookmark-list').innerHTML=state.bookmarks.length?state.bookmarks.map((b,i)=>`<div class="ov-bookmark"><button type="button" data-bookmark="${i}">${escape(b.label)}</button><button type="button" class="ov-bookmark-remove" data-bookmark-remove="${i}" aria-label="删除书签">×</button></div>`).join('')
    :'<p class="ov-muted">保存当前的时间范围与纵向展开，点击即可返回。</p>';
}
function addBookmark() {
  const [a,b]=state.range,focus=state.focus?objectMap.get(state.focus):null;
  state.bookmarks.push({range:[a,b],detail:state.detail,scrollTop:$('plot-scroll').scrollTop,focus:state.focus,
    label:`${Math.floor(a)}—${Math.ceil(b)-1}年${state.detail>1?` · 展开×${state.detail}`:''}${focus?` · ${rawTitle(focus)}`:''}`});
  saveBookmarks();renderBookmarks();
}
function restoreBookmark(index) {
  const b=state.bookmarks[index];if(!b)return;
  state.detail=Number(b.detail) || 1;pendingVerticalScroll=Number(b.scrollTop) || 0;
  if(b.focus && objectMap.has(b.focus))selectObject(b.focus);else clearSelection();
  pendingScrollKey=null;setRange(b.range);
}
// 右栏：上下文信息。未选中时按当前时段与筛选列出对象；选中后列出隶属、演变、同事件相关的对象。
function renderContext() {
  if(!model)return;
  // 主图悬停时上下文临时切到悬停对象；在列表内悬停不改列表本身。
  const focusKey=(!hoverFromList && hoverKey) || state.focus;
  const focus=focusKey?objectMap.get(focusKey):null,mode=focus?'focus':'overview';
  const result=contextRows({objects:focus?model.objects:(candidateCache.raw || model.objects.filter(filtered)),focus,range:state.range,eventsByKey,relations:model.relations || [],weights:state.contextWeights[mode]});
  $('context-mode').textContent=focus?`与“${rawTitle(focus)}”相关`:'当前时段 · 当前筛选';
  const weights=$('context-weights');
  if(weights.dataset.mode!==mode){
    weights.dataset.mode=mode;
    weights.innerHTML=`<span class="ov-muted">权重</span>`+result.components.map(c=>`<label title="${c.label}的权重"><span>${c.label}</span><input type="range" min="0" max="2" step="0.25" value="${state.contextWeights[mode][c.key] ?? 1}" data-weight="${c.key}" /></label>`).join('');
  }
  const columns=`minmax(0,1fr) repeat(${result.components.length},30px)`;
  const head=`<div class="ov-context-row ov-context-head" style="grid-template-columns:${columns}"><span></span>${result.components.map(c=>`<span>${c.label}</span>`).join('')}</div>`;
  const rows=result.rows.map(({object,parts})=>`<button type="button" class="ov-context-row" data-object="${escape(object.key)}" style="grid-template-columns:${columns}" title="${escape(displayTitle(object))}"><span class="ov-context-name">${badgeHtml(object)}<span>${escape(rawTitle(object))}</span></span>${result.components.map(c=>`<span class="ov-context-bar"><i style="width:${Math.round((parts[c.key] || 0)*100)}%"></i></span>`).join('')}</button>`).join('');
  $('context-list').innerHTML=rows?head+rows:`<p class="ov-muted">${focus?'没有找到与之有隶属、演变或同一事件记载的对象。':'当前时段与筛选下没有可定年的对象。'}</p>`;
}
function eventGlyph(e) {
  return icon(({ establish:'start',restore:'start',abolish:'end',merge:'merge',incorporate:'merge',split:'split',duty_transfer:'transfer',affiliation_change:'legend-affiliation',rename:'change',reorganize:'change' })[e.kind] || 'record');
}
// 聚焦视图（TimeScape 4.1.2 / 5.1.4，受 PivotPaths 启发）：只保留选中对象与其相关对象。
let focusedLinks=[];
function associationTimes(focal, key) {
  const times=[],f=objectMap.get(focal),o=objectMap.get(key);
  for(const e of eventsByKey.get(focal) || []){
    if(!(e.objectKeys || []).includes(key))continue;
    const year=isFiniteYear(e.year)?Number(e.year):isFiniteYear(e.startYear)?Number(e.startYear):null;
    if(year!=null)times.push({focal,year,label:e.title || e.text || '变化',eventId:e.id});
  }
  for(const r of model.relations || []){
    const ends=[...(r.sourceKeys || []),...(r.targetKeys || [])];
    if(!ends.includes(focal) || !ends.includes(key))continue;
    for(const b of r.branches || []){
      const year=isFiniteYear(b.sourceYear)?Number(b.sourceYear):isFiniteYear(b.targetYear)?Number(b.targetYear):null;
      if(year!=null)times.push({focal,year,label:r.label || r.kind || '演变',eventId:r.eventId ?? null});
    }
  }
  // 只有隶属、没有共同记载的，连到两者存续重叠的起点。
  const affiliated=(f?.type==='institution' && o?.orgId===f.entityId) || (o?.type==='institution' && f?.orgId===o.entityId);
  if(!times.length && affiliated){
    let start=null;
    for(const a of f.segments || [])for(const b of o.segments || []){const s=Math.max(a.start,b.start);if(s<Math.min(a.end,b.end) && (start==null||s<start))start=s;}
    if(start!=null)times.push({focal,year:start,label:'隶属',eventId:null});
  }
  return times;
}
function renderFocused(context) {
  pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--plot-pad')) || 20;
  width = Math.max(100,$('plot-scroll').clientWidth-pad*2);
  const focals=state.selected.filter(k=>objectMap.has(k));
  const rowOf=key=>globalLayout?.positionsByKey?.get(key)?.row ?? 0;
  const relatedMap=new Map();
  for(const focal of focals){
    const rel=context.relevance.get(focal) || relevanceOf(focal);
    [...rel].sort((a,b)=>b[1]-a[1]).slice(0,40).forEach(([key,score])=>{
      if(focals.includes(key) || !objectMap.has(key))return;
      if(!relatedMap.has(key))relatedMap.set(key,new Map());
      relatedMap.get(key).set(focal,score);
    });
  }
  measure.font='13px TimelineFZ';
  const related=[...relatedMap].map(([key,scores])=>({key,globalRow:rowOf(key),scores,times:focals.flatMap(f=>scores.has(f)?associationTimes(f,key):[]),labelWidth:measure.measureText(rawTitle(objectMap.get(key))).width+20}));
  const L=layoutFocusedView({focals:focals.map(key=>({key,globalRow:rowOf(key)})),related,range:state.range,width});
  focusedLinks=L.links;
  const h=Math.max($('plot-scroll').clientHeight,L.height);
  const grid=ticks().map(year=>`<line x1="${x(year)}" x2="${x(year)}" y1="19" y2="${h}"/><text x="${x(year)}" y="11" text-anchor="middle">${year}</text>`).join('');
  const relatedByKey=new Map(L.related.map(r=>[r.key,r]));
  const links=L.links.map((l,i)=>{
    const color=selectionColor(l.focal),op=(.35+.55*l.score).toFixed(2);
    if(l.outside){
      // 关联时间在视口外：只画相关对象一侧的一小段，示意存在与先后。
      const dx=l.x2-l.x1,dy=l.y2-l.y1,len=Math.hypot(dx,dy) || 1,k=Math.min(1,22/len);
      return `<path class="ov-focus-link is-outside" data-link="${i}" d="M${l.x1},${l.y1}L${l.x1+dx*k},${l.y1+dy*k}" stroke="${color}" stroke-opacity="${op}"/>`;
    }
    const my=(l.y1+l.y2)/2;
    return `<path class="ov-focus-link" data-link="${i}" d="M${l.x1},${l.y1}C${l.x1},${my} ${l.x2},${my} ${l.x2},${l.y2}" stroke="${color}" stroke-opacity="${op}"/><circle cx="${l.x2}" cy="${l.y2}" r="2.2" fill="${color}"/>`;
  }).join('');
  const focalsSvg=L.focals.map(({key,y})=>{
    const o=objectMap.get(key),color=selectionColor(key),badge=badgeFor(o);
    const segs=(o.segments || []).filter(sg=>sg.end>state.range[0]&&sg.start<state.range[1]);
    const lines=segs.map(sg=>`<path class="life" d="M${x(Math.max(sg.start,state.range[0]))},${y}H${x(Math.min(sg.end,state.range[1]))}" stroke="${color}" stroke-width="3"${sg.uncertainStart||sg.uncertainEnd?' stroke-dasharray="6 4"':''}/>`).join('');
    const lx=Math.max(0,Math.min(width-200,segs.length?x(Math.max(segs[0].start,state.range[0]))+2:0)),ly=y-14;
    const markers=(markersByKey.get(key) || []).filter(e=>e.year>=state.range[0]&&e.year<state.range[1]).map(e=>`<g class="ov-marker" data-object="${escape(key)}" data-events="${escape(e.id)}" role="button" tabindex="0" aria-label="${escape(`${labelForTime(e)} ${e.title || e.text}`)}"><rect x="${x(e.year)-6}" y="${y-7}" width="12" height="14" fill="transparent"/><image href="${eventGlyph(e)}" x="${x(e.year)-5}" y="${y-5}" width="10" height="10"/></g>`).join('');
    return `<g class="ov-object ov-focal is-selected" data-object="${escape(key)}">${lines}<g class="ov-name" data-object="${escape(key)}" role="button" tabindex="0"><g class="ov-kind-mark"><rect x="${lx}" y="${ly-20}" width="22" height="22" rx="3.5" fill="${badge.fill}"/><text x="${lx+11}" y="${ly-9}" text-anchor="middle" dominant-baseline="central" style="font-size:16px">${badge.text}</text></g><text x="${lx+28}" y="${ly}" style="font-size:22px">${escape(rawTitle(o))}</text><rect x="${lx+28}" y="${ly+4}" width="40" height="3" fill="${color}"/></g>${markers}</g>`;
  }).join('');
  const relatedSvg=L.related.map(r=>{
    const o=objectMap.get(r.key),badge=badgeFor(o),scores=relatedMap.get(r.key);
    let bx=r.x+18;
    const bars=[...scores].map(([f,v])=>{const w=Math.max(2,(r.labelWidth-20)*v/scores.size),rect=`<rect x="${bx}" y="${r.y+4}" width="${w}" height="2.5" fill="${selectionColor(f)}"/>`;bx+=w+1;return rect;}).join('');
    return `<g class="ov-object ov-name ov-focus-related" data-object="${escape(r.key)}" role="button" tabindex="0" style="opacity:${(.45+.55*r.score).toFixed(2)}"><title>${escape(displayTitle(o))}</title><g class="ov-kind-mark"><rect x="${r.x}" y="${r.y-12}" width="14" height="14" rx="2.5" fill="${badge.fill}"/><text x="${r.x+7}" y="${r.y-5}" text-anchor="middle" dominant-baseline="central" style="font-size:10px">${badge.text}</text></g><text x="${r.x+18}" y="${r.y}" style="font-size:13px">${escape(rawTitle(o))}</text>${bars}</g>`;
  }).join('');
  $('plot').setAttribute('width',width+pad*2);$('plot').setAttribute('height',h);
  $('plot').innerHTML=`<g transform="translate(${pad},0)"><g class="ov-grid">${grid}</g><g class="ov-focus-links">${links}</g>${focalsSvg}${relatedSvg}</g>`;
  viewportGlyphs=[];
  $('empty').hidden=true;
  $('scene-mode').hidden=false;
  $('scene-status').textContent=`聚焦视图 · ${focals.length} 个焦点、${L.related.length} 个相关对象 · 双击相关对象切换焦点，双击空白或按 Esc 返回全局`;
  $('range-label').textContent=`${Math.floor(state.range[0])}—${Math.ceil(state.range[1])-1} 年`;
  renderPanels(); renderContext();
  const plotBox=$('plot-scroll').getBoundingClientRect(),footer=$('project-timeline').parentElement;
  const footerBox=footer.getBoundingClientRect();footer.style.paddingLeft=`${plotBox.left-footerBox.left+pad}px`;footer.style.paddingRight=`${Math.max(0,footerBox.right-plotBox.left-pad-width)}px`;
  axis?.update({range:state.range,width});
  $('project-timeline').style.width=`${width}px`;
  syncHorizontalScroll();
  if(pendingVerticalScroll!=null){$('plot-scroll').scrollTop=typeof pendingVerticalScroll==='number'?pendingVerticalScroll:0;pendingVerticalScroll=null;}
}
function render() {
  if (!model) return;
  const active=document.activeElement;
  const activeScope=['plot','context-list','search-results','type-facet','category-facet','org-facet','bookmark-list','histogram','event-legend'].find(id=>$(id)?.contains(active));
  const focusAttribute=['data-events','data-object','data-bin','data-category-filter'].find(attr=>active?.hasAttribute?.(attr));
  const focusValue=focusAttribute?active.getAttribute(focusAttribute):null;
  const focusCategory=active?.getAttribute?.('data-category');
  pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--plot-pad')) || 20;
  width = Math.max(100,$('plot-scroll').clientWidth-pad*2);
  const context = selectedContext();
  if (state.view === 'focused' && state.selected.length) { renderFocused(context); return; }
  if (state.view === 'focused') state.view = 'global';
  $('scene-mode').hidden = true;
  const { raw: candidates, objects: candidateObjects } = layoutCandidates(context.pin);
  const viewport = $('plot-scroll');
  const centerFraction = layout ? Math.max(0, Math.min(1, (viewport.scrollTop + viewport.clientHeight / 2) / Math.max(1, layout.contentHeight))) : .5;
  // 全景（纵向未放大）时单体布局插值为 0，悬停只改样式，复用上一次的布局，不重新计算。
  const layoutSignature = JSON.stringify([state.range, width, $('plot-scroll').clientHeight, state.detail, [...context.pin], state.event, state.selectedEvents, state.eventCategory, state.selected, state.detail > 1.001 ? hoverKey : null, interacting, state.contextWeights.focus, candidateCache.signature]);
  if (!(layout && layout.signature === layoutSignature)) layout = Object.assign(layoutTimescape(candidateObjects, {
    range:state.range,width,height:Math.max(160,$('plot-scroll').clientHeight-24)*state.detail,
    pinnedKeys:[...context.pin],relatedKeys:[...(state.detail > 1.001 || !hoverKey ? context.related : selectedRelatedKeys())],focusKey:state.focus,
    // TimeScape 单体布局：按纵向缩放把相关对象插值拉向选中对象（全景下不动）。
    selections:(state.detail > 1.001 ? context.selection : state.selected).map(key=>({key,relevance:context.relevance.get(key)})).filter(s=>s.relevance),verticalZoom:state.detail,centerFraction,
    leadKeys:hoverKey?[hoverKey]:[],
    showMarkers:state.range[1]-state.range[0]<=80 && state.detail>=2,
    measureText, fillGaps:!interacting,
  }), { signature: layoutSignature });
  const h = Math.max($('plot-scroll').clientHeight,layout.contentHeight+28);
  // 高亮（选中红）只给选中对象与悬停对象本身；相关对象保持原色，用色条与不透明度表示关联强度（TimeScape），
  // 无关对象变淡。只选了事件、未选对象时，事件参与者仍按原样高亮。
  const selectedKeys = new Set(context.selection.length ? [...context.pin,...context.selection] : [...context.pin,...context.related]);
  if(state.eventCategory)model.events.filter(e=>e.category===state.eventCategory && inRange(e)).forEach(e=>e.objectKeys?.forEach(k=>selectedKeys.add(k)));
  const hasSelection = Boolean(state.focus || state.event || state.selectedEvents.length || state.eventCategory);
  const itemMap = new Map(layout.items.map(i => [i.key,i]));
  const grid = ticks().map(year => `<line x1="${x(year)}" x2="${x(year)}" y1="19" y2="${h}"/><text x="${x(year)}" y="11" text-anchor="middle">${year}</text>`).join('');
  const contentWidth=Math.max(width,layout.contentWidth || width)+(context.relations.length?40:0);
  const clustersByKey=new Map(layout.items.map(o=>[o.key,o.showMarkers?clusterTimescapeMarkers((markersByKey.get(o.key)||[]).filter(e=>e.year>=state.range[0]&&e.year<state.range[1]&&(!state.eventCategory||e.category===state.eventCategory)),{yearToX:x,selectedId:state.event}):[]]));
  const labelObstacles=layout.items.flatMap(o=>o.labels.map(({box})=>({x1:box.x1-2,x2:box.x2+2,y1:box.y1-2,y2:box.y2+2})));
  const markerObstacles=layout.items.flatMap(o=>(clustersByKey.get(o.key)||[]).map(c=>{const radius=c.events.some(e=>e.id===state.event)?8:5;return{x1:c.x-radius,x2:c.x+radius,y1:o.y-radius,y2:o.y+radius};}));
  let unrouted=0;
  // Preserve true endpoint years, and route around labels and other markers.
  const relations = context.relations.flatMap(r => (r.branches || []).filter(branch=>!branch.ambiguousPairMapping && branch.sourceKeys?.length===1 && branch.targetKeys?.length===1).flatMap(branch => (branch.sourceKeys || []).flatMap(source => (branch.targetKeys || []).map(target => {
    const a=itemMap.get(source),b=itemMap.get(target);
    if (!a || !b || !isFiniteYear(branch.sourceYear) || !isFiniteYear(branch.targetYear)) return '';
    const start={x:Math.max(0,Math.min(width,x(branch.sourceYear))),y:a.y},end={x:Math.max(0,Math.min(width,x(branch.targetYear))),y:b.y};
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
  globalLayout = layout;
  const hoverOnly = hoverKey && !state.selected.includes(hoverKey);
  const barsFor = o => context.selection.filter(k=>k!==o.key && context.relevance.get(k)?.has(o.key)).map(k=>({color:k===hoverKey&&hoverOnly?'#918069':selectionColor(k),value:context.relevance.get(k).get(o.key)}));
  const opacityFor = o => {
    if (!context.selection.length || context.selection.includes(o.key)) return null;
    const score = Math.max(0,...context.selection.map(k=>context.relevance.get(k)?.get(o.key) || 0));
    return score>0 ? .4+.6*score : null;
  };
  const glyphs = renderTimescapeGlyphs(layout.items, {iconFor,badgeFor,barsFor,opacityFor,colorFor:o=>categoryColors[o.category] || '#756156',selectedKeys,hasSelection:hasSelection || context.selection.length>0,markersFor:o=>{
    const y=o.y;
    return clustersByKey.get(o.key).map(cluster=>{
      const es=cluster.events,e=cluster.anchor,cx=cluster.x,active=es.some(v=>v.id===state.event);
      const labelIndex=o.intervals.find(interval=>cx>=interval.x1&&cx<=interval.x2)?.labelIndex
        ?? o.labels.reduce((best,label,index)=>Math.abs(label.x-cx)<Math.abs(o.labels[best].x-cx)?index:best,0);
      return `<g class="ov-marker" data-object="${escape(o.key)}" data-label-index="${labelIndex}" data-events="${escape(es.map(v=>v.id).join('|'))}" tabindex="0" role="button" aria-label="${escape(`${labelForTime(e)} ${e.title || e.text}${es.length>1?` 等${es.length}项变化`:''}`)}"><rect x="${cx-6}" y="${y-7}" width="12" height="14" fill="transparent"/><image href="${eventGlyph(e)}" x="${cx-5}" y="${y-5}" width="10" height="10"/>${active?`<circle cx="${cx}" cy="${y}" r="7" fill="none" stroke="#a05343"/>`:''}</g>`;
    }).join('');
  }});
  $('plot').setAttribute('width',contentWidth+pad*2);$('plot').setAttribute('height',h);
  $('plot').innerHTML=`<defs><marker id="relation-arrow" markerWidth="5" markerHeight="5" refX="5" refY="2.5" orient="auto"><path d="M0,0L5,2.5L0,5" fill="#a05343"/></marker></defs><g transform="translate(${pad},0)"><g class="ov-grid">${grid}</g>${glyphs.lines}<g class="ov-relations">${relations}</g>${glyphs.labels}</g>`;
  viewportGlyphs=[...$('plot').querySelectorAll('.ov-lifespan[data-label-index],.ov-marker[data-label-index]')];
  $('empty').hidden=layout.items.length>0;
  $('scene-status').textContent=`${layout.items.length} / ${layout.totalCandidates} 个可定年对象 · 放大查看其他对象${unrouted?` · ${unrouted} 条连接空间不足，可展开细节查看`:''}`;
  $('range-label').textContent=`${Math.floor(state.range[0])}—${Math.ceil(state.range[1])-1} 年`;
  $('range-label').title='覆盖完整时期，按重要性显示可读对象；拖动底轴可放大时段';
  renderHistogram(candidates.filter(filtered)); renderPanels(); renderContext();
  // Read actual geometry rather than assuming a scrollbar width on macOS.
  const plotBox=$('plot-scroll').getBoundingClientRect(),footer=$('project-timeline').parentElement;
  // 时间轴位于中间栏底部，按主图的绘图区左右对齐。
  const footerBox=footer.getBoundingClientRect();footer.style.paddingLeft=`${plotBox.left-footerBox.left+pad}px`;footer.style.paddingRight=`${Math.max(0,footerBox.right-plotBox.left-pad-width)}px`;
  axis?.update({range:state.range,width});
  $('project-timeline').style.width=`${width}px`;
  syncHorizontalScroll();
  if(pendingVerticalScroll!=null){$('plot-scroll').scrollTop=typeof pendingVerticalScroll==='number'?pendingVerticalScroll:resolveTimescapeScrollAnchor(pendingVerticalScroll,layout);pendingVerticalScroll=null;}
  if(pendingScrollKey){const item=itemMap.get(pendingScrollKey);if(item)$('plot-scroll').scrollTop=Math.max(0,item.y-$('plot-scroll').clientHeight*.35);pendingScrollKey=null;}
  syncGlyphVisibility();
  if(activeScope&&!active.isConnected){const selector=focusAttribute?`[${focusAttribute}="${CSS.escape(focusValue)}"]${focusCategory?`[data-category="${CSS.escape(focusCategory)}"]`:''}`:null;const replacement=selector?$(activeScope).querySelector(`${selector}[tabindex="0"],button${selector}`):null;(replacement || $('plot-scroll')).focus({preventScroll:true});}
}
function syncGlyphVisibility(){
  if(!layout)return;
  const viewport=$('plot-scroll');
  const visible=visibleTimescapeLabels(layout.items,{
    x1:viewport.scrollLeft-pad,x2:viewport.scrollLeft+viewport.clientWidth-pad,
    y1:viewport.scrollTop,y2:viewport.scrollTop+viewport.clientHeight,
  });
  for(const node of viewportGlyphs){
    const show=visible.get(node.dataset.object)?.has(Number(node.dataset.labelIndex));
    node.style.visibility=show?'':'hidden';
    node.setAttribute('aria-hidden',String(!show));
    if(node.classList.contains('ov-marker'))node.setAttribute('tabindex',show?'0':'-1');
  }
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
      // 归属待定的记载没有对象可供筛选，只在未加筛选时计入。
      return !filtersActive(state.filters);
    });
  });
}
function renderHistogram(objects) {
  if ($('histogram').closest('.ov-distribution').hidden) return;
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
  $('detail-title').textContent=title;document.body.classList.add('has-details');schedule();
}
const DEFAULT_DETAIL='<p class="ov-muted">点击主图中的机构或编制，或在上方查找，这里显示其存续、变化记载与原文。</p>';
function eventList(events) {
  return `<ul class="ov-event-list ov-timeline">${events.map(e=>{const c=categoryMap.get(e.category);return `<li><button data-event="${escape(e.id)}" class="${e.id===state.event?'is-selected':''}"><small>${escape(labelForTime(e))}</small><span class="ov-tag" style="background:${c?.color || '#918069'}">${escape(c?.label || '变化')}</span>${escape(e.title || e.text || e.kind)}</button></li>`;}).join('')}</ul>`;
}
function showEventList(events,title) {
  detailVersion++;openDetails(title);
  $('detail-content').innerHTML=`<p class="ov-muted">${events.length} 项独立变化。选择一项可展开完整参与对象及原文证据。</p>${eventList(events)}`;
}
function selectObject(key) {
  const object=objectMap.get(key);if(!object) return;
  document.body.classList.remove('objects-open');
  if(state.query){state.query='';$('search').value='';renderSearchResults();}
  if(!state.selected.includes(key))state.selected.push(key);
  state.focus=key;state.event=null;state.selectedEvents=[];state.eventCategory=null;
  hoverKey=null;renderHoverPreview();
  openDetails('选中对象信息');const token=++detailVersion;const badge=badgeFor(object);
  const events=(eventsByKey.get(key) || []).slice().sort((a,b)=>(a.year??Infinity)-(b.year??Infinity));
  const periods=(object.segments || []).map(s=>{
    const uncertain=[s.uncertainStart?'起点不确定':'',s.uncertainEnd?'止点不确定':''].filter(Boolean).join('，');
    return `${Math.floor(s.start)}—${Math.ceil(s.end)-1}年${uncertain?`（${uncertain}）`:''}`;
  }).join('、');
  $('detail-content').innerHTML=`${selectedListHtml()}<p class="ov-chip" style="background:${badge.fill}"><span>${badge.text}</span>${escape(rawTitle(object))}</p><p class="ov-muted">${escape(object.orgId?`${objectMap.get(`i:${object.orgId}`)?.title || '机构'}的编制`:object.group || object.category || '机构')}</p><p>${periods?`存续区间：${escape(periods)}`:'暂无可定位到年份的存续区间。'}</p><div class="ov-detail-actions"><button data-fit-object="${escape(key)}">查看完整存续</button><a href="./?view=evolution&entity=${object.entityId}">打开详细演变</a></div>${object.roleEvidence?`<details class="ov-source"><summary>显示优先级依据</summary><p>${escape(object.roleEvidence)}</p><p class="ov-muted">由现有记载生成的展示排序，尚未进行历史重要性标注。</p></details>`:''}<h3>变化记载 · ${events.length}</h3>${events.length?eventList(events):'<p class="ov-muted">未记录可分类的独立变化。</p>'}<div id="source-content"><p class="ov-muted">正在读取词条原文…</p></div>`;
  loadEvidence('entity',object.entityId).then(data=>{if(token===detailVersion && $('source-content')) $('source-content').innerHTML=dictionaryHtml(data);}).catch(error=>{if(token===detailVersion && $('source-content')) $('source-content').textContent=`原文读取失败：${error.message}`;});
  pendingScrollKey=key;schedule();
}
function selectEvent(id) {
  const event=eventMap.get(id);if(!event) return;
  state.event=id;state.selectedEvents=[];state.eventCategory=null;
  if(!event.objectKeys?.includes(state.focus)) state.focus=event.objectKeys?.[0] || null;
  openDetails('选中变化');const token=++detailVersion;
  const participants=[...new Set(event.objectKeys || [])].map(k=>objectMap.get(k)).filter(Boolean);
  $('detail-content').innerHTML=`<p class="ov-chip" style="background:${categoryMap.get(event.category)?.color || '#918069'}">${escape(event.title || '变化事件')}</p><p class="ov-muted">${escape(labelForTime(event))} · ${escape(categoryMap.get(event.category)?.label || '变化')}${event.timeType!=='exact'?' · 时间有不确定性':''}</p><p>${escape(event.text || event.title)}</p><h3>参与对象 · ${participants.length}</h3><div class="ov-detail-actions">${participants.map(o=>`<button data-object="${escape(o.key)}">${escape(displayTitle(o))}</button>`).join('')}</div><div class="ov-detail-actions">${participants[0]?`<a href="./?view=evolution&entity=${participants[0].entityId}">详细演变与核验</a>`:''}</div><div id="source-content"><p class="ov-muted">正在读取本事件的原文证据…</p></div>`;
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
// 已选对象列表（多选）：色点为该对象的系统色，点名称切换右栏，× 取消选中。
function selectedListHtml() {
  if(state.selected.length<2)return '';
  return `<div class="ov-selected-list"><span class="ov-muted">已选 ${state.selected.length} 个${state.view==='focused'?' · 聚焦视图':''}</span>${state.selected.map(k=>{const o=objectMap.get(k);return o?`<span class="ov-selected-item${k===state.focus?' is-current':''}"><i style="background:${selectionColor(k)}"></i><button type="button" data-object="${escape(k)}">${escape(rawTitle(o))}</button><button type="button" class="ov-unselect" data-unselect="${escape(k)}" aria-label="取消选中">×</button></span>`:'';}).join('')}</div>`;
}
function deselect(key) {
  state.selected=state.selected.filter(k=>k!==key);
  if(!state.selected.length){clearSelection();return;}
  if(state.focus===key||!state.selected.includes(state.focus))selectObject(state.selected.at(-1));else{const html=$('detail-content').querySelector('.ov-selected-list');if(html)html.outerHTML=selectedListHtml();schedule();}
}
function clearSelection() { state.selected=[];state.view='global';state.focus=null;state.event=null;state.selectedEvents=[];state.eventCategory=null;detailVersion++;$('detail-title').textContent='选中对象信息';$('detail-content').innerHTML=DEFAULT_DETAIL;document.body.classList.remove('has-details');hideTooltip();schedule(); }
function activate(target) {
  if(target.dataset.events){const events=[...new Set(target.dataset.events.split('|'))].map(id=>eventMap.get(id)).filter(Boolean);if(events.length===1)selectEvent(events[0].id);else{state.selectedEvents=events.map(e=>e.id);state.event=null;showEventList(events,'邻近变化');schedule();}return;}
  if(target.dataset.event){selectEvent(target.dataset.event);return;}
  if(target.dataset.unselect){deselect(target.dataset.unselect);return;}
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
// 主图与聚焦视图中的对象：单击切换选中（可多选），双击进入/退出聚焦视图（TimeScape）。其余位置单击即选中。
let plotClickTimer=null;
document.addEventListener('click',event=>{
  const target=event.target.closest('[data-unselect],[data-events],[data-event],[data-object],[data-fit-object],[data-bin],[data-link]');
  if(!target)return;
  if(target.dataset.link!=null){const link=focusedLinks[Number(target.dataset.link)];if(link?.eventId)selectEvent(String(link.eventId));return;}
  const inPlot=$('plot').contains(target) && target.dataset.object && !target.dataset.events;
  if(!inPlot){activate(target);return;}
  const key=target.dataset.object;
  clearTimeout(plotClickTimer);
  plotClickTimer=setTimeout(()=>{plotClickTimer=null;if(state.selected.includes(key))deselect(key);else selectObject(key);},240);
});
document.addEventListener('dblclick',event=>{
  if(!$('plot').contains(event.target))return;
  clearTimeout(plotClickTimer);plotClickTimer=null;
  const key=event.target.closest('[data-object]')?.dataset.object;
  if(state.view==='focused'){
    // 聚焦视图中双击相关对象：以它为新的焦点（PivotPaths 式切换）；双击焦点或空白：回到全局视图。
    if(key && !state.selected.includes(key)){state.selected=[];selectObject(key);state.view='focused';schedule();return;}
    state.view='global';schedule();return;
  }
  if(!key)return;
  if(!state.selected.includes(key))selectObject(key);
  state.view='focused';pendingVerticalScroll=0;schedule();
});
document.addEventListener('keydown',event=>{
  if(['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))return;
  if(event.key==='Escape'){hideTooltip();document.body.classList.remove('objects-open');if(state.view==='focused'){state.view='global';schedule();}else clearSelection();return;}
  if(event.key==='Enter'||event.key===' '){const target=event.target.closest('g[role=button],rect[role=button]');if(target){event.preventDefault();activate(target);}}
});
// 悬停：参照 TimeScape，悬停对象即临时选中——与单击一样参与单体布局、色条与不透明度，
// 右栏临时显示它的信息与上下文；移开即撤销。为免布局变化后鼠标下的对象来回切换，重排做短暂防抖。
let hoverKey=null,hoverFromList=false,hoverTimer=null;
function renderHoverPreview(){
  const preview=$('detail-preview'),real=$('detail-content');
  const object=hoverKey && hoverKey!==state.focus ? objectMap.get(hoverKey) : null;
  if(!object){preview.hidden=true;real.hidden=false;return;}
  const badge=badgeFor(object),events=(eventsByKey.get(object.key) || []).slice().sort((a,b)=>(a.year??Infinity)-(b.year??Infinity));
  const periods=(object.segments || []).map(s=>`${Math.floor(s.start)}—${Math.ceil(s.end)-1}年`).join('、');
  preview.innerHTML=`<p class="ov-chip" style="background:${badge.fill}"><span>${badge.text}</span>${escape(rawTitle(object))}</p><p class="ov-muted">${escape(object.orgId?`${objectMap.get(`i:${object.orgId}`)?.title || '机构'}的编制`:object.group || object.category || '机构')}</p><p>${periods?`存续区间：${escape(periods)}`:'暂无可定位到年份的存续区间。'}</p><h3>变化记载 · ${events.length}</h3>${events.length?eventList(events.slice(0,12)):'<p class="ov-muted">未记录可分类的独立变化。</p>'}${events.length>12?`<p class="ov-muted">另有 ${events.length-12} 项，点击对象查看全部与原文。</p>`:'<p class="ov-muted">点击对象查看原文。</p>'}`;
  preview.hidden=false;real.hidden=true;
}
function setHover(key,{fromList=false}={}){
  const next=key && objectMap.has(key)?key:null;
  if(next===hoverKey)return;
  clearTimeout(hoverTimer);
  hoverTimer=setTimeout(()=>{hoverKey=next;hoverFromList=Boolean(next&&fromList);renderHoverPreview();if(state.detail>1.001)scheduleInteractive();else schedule();},next?90:160);
}
function showEventLabel(marker,events){
  const t=$('tooltip'),box=marker.getBoundingClientRect();
  t.innerHTML=events.map(e=>escape(e.title || e.text)).join('<br/>')+(events.length>1?`<small>${events.length} 项变化</small>`:'');
  t.classList.add('is-label');t.hidden=false;
  t.style.left=`${Math.max(8,Math.min(box.left+box.width/2-t.offsetWidth/2,innerWidth-t.offsetWidth-8))}px`;
  t.style.top=`${Math.max(8,box.top-t.offsetHeight-6)}px`;
}
$('plot').addEventListener('pointermove',event=>{
  const link=event.target.closest('[data-link]');
  if(link){const l=focusedLinks[Number(link.dataset.link)];if(l){showTooltip(event,`<strong>${escape(rawTitle(objectMap.get(l.focal)))}—${escape(rawTitle(objectMap.get(l.key)))}</strong><br/>${Math.floor(l.year)}年 · ${escape(l.label)}${l.outside?'（在当前时段外）':''}${l.eventId?'<br/><span class="ov-muted">点击查看这条记载</span>':''}`);}return;}
  const marker=event.target.closest('[data-events]'),row=event.target.closest('[data-object]');
  if(marker){showEventLabel(marker,marker.dataset.events.split('|').map(id=>eventMap.get(id)).filter(Boolean));}
  else{hideTooltip();}
  setHover(marker?null:row?.dataset.object || null);
});
$('plot').addEventListener('pointerleave',()=>{hideTooltip();setHover(null);});
for(const id of ['context-list','search-results']){
  $(id).addEventListener('pointerover',event=>{const row=event.target.closest('[data-object]');if(row)setHover(row.dataset.object,{fromList:true});});
  $(id).addEventListener('pointerleave',()=>setHover(null));
}
$('plot-scroll').addEventListener('wheel',event=>{
  if(event.ctrlKey||event.metaKey){event.preventDefault();const box=$('plot-scroll').getBoundingClientRect();zoom(Math.exp(event.deltaY*.002),(event.clientX-box.left-pad+$('plot-scroll').scrollLeft)/width,(event.clientY-box.top)/box.height);}
  else if(Math.abs(event.deltaX)>Math.abs(event.deltaY)){event.preventDefault();const d=event.deltaX/width*(state.range[1]-state.range[0]);setRange(state.range.map(y=>y+d));}
},{passive:false});
$('plot-scroll').addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();const d=(state.range[1]-state.range[0])*.1*(event.key==='ArrowRight'?1:-1);setRange(state.range.map(y=>y+d));}});
$('plot-scroll').addEventListener('scroll',()=>{hideTooltip();syncHorizontalScroll();syncGlyphVisibility();},{passive:true});
$('reset').onclick=()=>{if(!core)return;clearSelection();state.filters=emptyFilters();state.query='';state.detail=1;$('search').value='';$('keyword').value='';renderSearchResults();setRange([core.meta.yearMin,core.meta.yearMax+1]);};
$('close-details').onclick=clearSelection;
$('search').oninput=event=>{state.query=event.target.value;renderSearchResults();};
$('keyword').oninput=event=>{state.filters.keyword=event.target.value;state.selectedEvents=[];schedule();};
const toggleIn=(set,value)=>{if(set.has(value))set.delete(value);else set.add(value);};
$('object-panel').addEventListener('click',event=>{
  const f=state.filters,target=event.target.closest('[data-kind],[data-category],[data-org],[data-bookmark],[data-bookmark-remove]');if(!target)return;
  if(target.dataset.bookmarkRemove!=null){state.bookmarks.splice(Number(target.dataset.bookmarkRemove),1);saveBookmarks();renderBookmarks();return;}
  if(target.dataset.bookmark!=null){restoreBookmark(Number(target.dataset.bookmark));return;}
  if(target.dataset.kind)toggleIn(f.kinds,target.dataset.kind);
  else if(target.dataset.category)toggleIn(f.categories,target.dataset.category);
  else if(target.dataset.org)toggleIn(f.orgs,Number(target.dataset.org));
  state.selectedEvents=[];schedule();
});
$('add-bookmark').onclick=addBookmark;
$('clear-filters').onclick=()=>{state.filters=emptyFilters();$('keyword').value='';schedule();};
$('context-weights').addEventListener('input',event=>{const key=event.target.dataset.weight;if(!key)return;const mode=state.focus?'focus':'overview';state.contextWeights[mode][key]=Number(event.target.value);renderContext();});
// 显示优先级直方图：拖动刷选区间，双击清除。
const priorityValue=event=>{const box=$('priority-hist').getBoundingClientRect();return Math.max(0,Math.min(1,(event.clientX-box.left)/box.width))*state.priorityMax;};
$('priority-hist').addEventListener('pointerdown',event=>{priorityDrag={start:priorityValue(event),x:event.clientX,range:null};$('priority-hist').setPointerCapture(event.pointerId);});
$('priority-hist').addEventListener('pointermove',event=>{if(!priorityDrag)return;const v=priorityValue(event);priorityDrag.range=[Math.min(priorityDrag.start,v),Math.max(priorityDrag.start,v)];renderPriority(facetCounts(model.objects,state.filters,{searchText}).priorities);});
$('priority-hist').addEventListener('pointerup',event=>{if(!priorityDrag)return;const drag=priorityDrag;priorityDrag=null;if(Math.abs(event.clientX-drag.x)>3 && drag.range)state.filters.priority=drag.range;schedule();});
$('priority-hist').addEventListener('dblclick',()=>{state.filters.priority=null;schedule();});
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
  const titleCounts=new Map();for(const o of model.objects)titleCounts.set(o.title,(titleCounts.get(o.title)||0)+1);
  for(const [title,count] of titleCounts)if(count>1)duplicateTitles.add(title);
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
  $('object-kind-key').innerHTML=Object.values(KIND_BADGES).map(b=>`<span class="ov-kind" style="background:${b.fill}" aria-hidden="true">${b.text}</span>${b.label}`).join(' ');
  for(const o of model.objects)searchTextByKey.set(o.key,[displayTitle(o),o.group || '',o.category || '',...(eventsByKey.get(o.key) || []).map(e=>`${e.title || ''} ${e.text || ''}`)].join(' ').toLowerCase());
  state.priorityMax=Math.max(1e-6,...model.objects.map(o=>Number(o.priority) || 0));
  renderBookmarks();
  await document.fonts.ready;schedule();
  const entity=new URLSearchParams(location.search).get('entity');if(entity && objectMap.has(`i:${entity}`))selectObject(`i:${entity}`);
}
start().catch(error=>{$('scene-status').textContent=error.message;$('object-total').textContent='加载失败，可刷新重试';$('empty').hidden=false;$('empty').textContent=`${error.message}。请刷新页面重试。`;worker?.terminate();worker=null;});
window.addEventListener('pagehide',()=>{worker?.terminate();axis?.destroy();resizeObserver.disconnect();if(frame)cancelAnimationFrame(frame);},{once:true});
