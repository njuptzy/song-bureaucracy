import {PAGE_SIZE, scopes, statusLabels, timeLabels, prepare, filterRecords, inScope, countScopes, exportMarkdown} from '/model.mjs';

const $ = id => document.getElementById(id);
const state = {records:[],meta:{},scope:'960',page:0,query:'',entity:'all',status:'all',eventType:'all'};
let visible = [], filtered = [], counts = new Map();
const evidenceCache = new Map();
const format = n => n.toLocaleString('zh-CN');
const node = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
};
function message(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(message.timer); message.timer = setTimeout(() => $('toast').hidden = true, 2600);
}
function appendHighlighted(el, text) {
  text = String(text || '');
  const term = state.query.trim();
  if (!term || /\s/.test(term)) { el.textContent = text; return; }
  let start = 0, index;
  const lower = text.toLocaleLowerCase(), target = term.toLocaleLowerCase();
  while ((index = lower.indexOf(target, start)) !== -1) {
    el.append(document.createTextNode(text.slice(start,index)),node('mark','',text.slice(index,index+term.length)));
    start = index + term.length;
  }
  el.append(document.createTextNode(text.slice(start)));
}
function scopeTitle() {
  return /^\d+$/.test(state.scope) ? `${state.scope} 年` : (scopes.find(([key])=>key===state.scope)?.[1] || '所有年份');
}
function scrollToReadingTop() {
  if (getComputedStyle($('main')).overflowY === 'visible') $('main').scrollIntoView({block:'start'});
  else $('main').scrollTop = 0;
}
function navigate(scope, push = true) {
  state.scope = scope; state.page = 0;
  if (push) history.replaceState(null,'',`#${scope}`);
  render();
  $('years').querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
  if (push) scrollToReadingTop();
}
function yearButton(key, title) {
  const button = node('button', state.scope === key ? 'active' : '', '');
  if (state.scope === key) button.setAttribute('aria-current','true');
  const total = counts.get(key)||0;
  button.append(node('span','',title),node('span','year-count',format(total)));
  if (!total) button.classList.add('zero');
  if (/^\d+$/.test(key) && Number(key)%10 === 0) button.classList.add('decade');
  button.addEventListener('click',()=>navigate(key));
  return button;
}
function renderYears() {
  const top = $('years').scrollTop, left = $('years').scrollLeft;
  $('special-years').replaceChildren(...scopes.map(([key,title])=>yearButton(key,title)));
  const fragment = document.createDocumentFragment();
  for (let y=960;y<=1279;y++) fragment.append(yearButton(String(y),String(y)));
  $('years').replaceChildren(fragment); $('years').scrollTop = top; $('years').scrollLeft = left;
}
async function loadEvidence(id) {
  if (!evidenceCache.has(id)) {
    evidenceCache.set(id, fetch(`/api/evidence/${encodeURIComponent(id)}`).then(async response => {
      if (!response.ok) throw new Error('无法读取证据');
      return response.json();
    }).catch(error=>{evidenceCache.delete(id);throw error;}));
  }
  return evidenceCache.get(id);
}
function evidenceContent(e) {
  const fragment = document.createDocumentFragment();
  if (e.quotations?.length) {
    fragment.append(node('h4','','该记录的引文'));
    for (const q of e.quotations) fragment.append(node('blockquote','',q));
  }
  if (e.citations?.length) {
    fragment.append(node('h4','','出处与引文对应'));
    for (const c of e.citations) {
      const wrap = node('div','citation');
      wrap.append(node('p','',c.citation || '未填写书目出处'));
      if (c.quotation) wrap.append(node('blockquote','',c.quotation));
      if (c.note) wrap.append(node('p','',c.note));
      if (c.conflict_flag) wrap.append(node('p','conflict','数据库标记：存在冲突，待核对'));
      wrap.append(node('p','record-id',`引用 #${c.id}`)); fragment.append(wrap);
    }
  }
  if (!e.quotations?.length && !e.citations?.length) fragment.append(node('p','time-note','这条记录未附引文或出处，不能用其他对象的原文替代。'));
  if (e.sources?.length) {
    const sourceDetails = node('details','evidence');
    sourceDetails.append(node('summary','','查看源记录与关系端点'));
    for (const s of e.sources) {
      const lines = [`${s.table} #${s.id}`];
      if (s.entity_id) lines.push(`实体 #${s.entity_id}`);
      if (s.time) lines.push(`纪年：${s.time}`);
      if (s.event) lines.push(`记载：${s.event}`);
      if (s.event_type) lines.push(`原分类：${s.event_type}；存废影响：${s.lifecycle_effect || '未载'}`);
      if (s.attr_grade) lines.push(`记载品级：${s.attr_grade}`);
      if (s.attr_officer_type) lines.push(`官职性质：${s.attr_officer_type}`);
      if (s.attr_category) lines.push(`原类别：${s.attr_category}`);
      if (s.relation_type) lines.push(`关系：${s.relation_type}；时间点 #${s.subject_id} → #${s.object_id}`);
      sourceDetails.append(node('div','source-record',lines.join('\n')));
    }
    if (Object.keys(e.manualOverrides||{}).length) sourceDetails.append(node('pre','',`人工覆盖值\n${JSON.stringify(e.manualOverrides,null,2)}`));
    fragment.append(sourceDetails);
  }
  return fragment;
}
function card(r) {
  const article = node('article','entry'); article.dataset.status = r.status;
  const top = node('div','entry-top'), title = node('h3');
  appendHighlighted(title,r.title);
  top.append(title,node('span','record-id',r.id)); article.append(top);
  const badges = node('div','badges');
  badges.append(node('span',`badge ${r.status==='change'?'change':''}`,r.label),node('span','badge',r.entityType),node('span','badge',statusLabels[r.status]));
  if (state.scope==='all' || !/^\d+$/.test(state.scope)) badges.append(node('span','badge',r.timeKind==='exact'?`${r.year} 年`:timeLabels[r.timeKind]));
  if (r.changeHint) badges.append(node('span','badge','文字含变化线索 · 待核'));
  if (Object.keys(r.manualOverrides||{}).length) badges.append(node('span','badge','有人工修订'));
  article.append(badges);
  article.append(node('p','original-time',`原始纪年：${r.rawTime||'未载'}`));
  if (r.timeNote) article.append(node('p','time-note',r.timeNote));
  const text = node('p','event-text'); appendHighlighted(text,r.description||'未附事件文字'); article.append(text);
  if (r.staffQuota!==null && r.staffQuota!==undefined) article.append(node('p','original-time',`记载员额：${r.staffQuota} 员`));
  if (r.grade) article.append(node('p','original-time',`记载品级：${r.grade}`));
  if (r.staffType && r.staffType!=='unknown') article.append(node('p','original-time',`官职／人员类型：${({assignment:'差遣',functional:'职事官',rank:'阶官',clerk:'吏员'})[r.staffType]||r.staffType}`));
  if (r.kind==='relation') article.append(node('p','original-time',`关系类型：${r.relationType||'未分类'}。箭头按数据库方向记录；关系记载不自动视为新增或改隶。`));
  const detail = node('details','evidence'), content = node('div','evidence-content');
  detail.append(node('summary','',r.hasEvidence?'引文与出处':'出处缺失 · 查看源记录'),content);
  let loaded = false, loading = false;
  detail.addEventListener('toggle',async()=>{
    if (!detail.open || loaded || loading) return;
    loading = true; content.replaceChildren(node('p','original-time','正在读取证据…'));
    try { content.replaceChildren(evidenceContent(await loadEvidence(r.id))); loaded=true; }
    catch { content.replaceChildren(node('p','error','证据读取失败。请收起后重新展开重试。')); }
    finally { loading = false; }
  });
  article.append(detail); return article;
}
function render() {
  filtered = filterRecords(state.records,state); counts = countScopes(filtered);
  visible = inScope(filtered,state.scope);
  const totalPages = Math.max(1,Math.ceil(visible.length/PAGE_SIZE));
  state.page = Math.min(state.page,totalPages-1);
  renderYears(); $('heading').textContent=scopeTitle();
  const tally={change:0,unclassified:0,relation:0,observed:0};
  visible.forEach(r=>tally[r.status]++);
  $('summary').textContent=`${format(visible.length)} 条记录 · 已分类变化 ${format(tally.change)} · 待判断 ${format(tally.unclassified)} · 关系 ${format(tally.relation)} · 辅助 ${format(tally.observed)}`;
  $('search-note').textContent=state.query?`“${state.query}”在全部时间中匹配 ${format(filtered.length)} 条；左侧数字随筛选更新。点击“所有年份”可查看全部匹配。`:'';
  const begin=state.page*PAGE_SIZE;
  $('entries').replaceChildren(...(visible.length?visible.slice(begin,begin+PAGE_SIZE).map(card):[node('div','empty','当前条件下没有记录。可切换年份、查看待判断记载，或重置筛选。')]));
  $('entries').setAttribute('aria-busy','false');
  $('page-info').textContent=visible.length?`${format(begin+1)}—${format(Math.min(begin+PAGE_SIZE,visible.length))} / ${format(visible.length)} 条 · 第 ${state.page+1} / ${totalPages} 页`:'0 条记录';
  $('page-prev').disabled=state.page===0; $('page-next').disabled=state.page+1>=totalPages;
  const isYear=/^\d+$/.test(state.scope), year=Number(state.scope);
  $('previous').disabled=!isYear||year<=960; $('next').disabled=!isYear||year>=1279;
  $('export').disabled=!visible.length;
}
function applyFilters() {
  Object.assign(state,{query:$('search').value,entity:$('entity').value,status:$('status').value,eventType:$('event-type').value,page:0}); render();
}
for (const id of ['entity','status','event-type']) $(id).addEventListener('change',applyFilters);
let searchTimer;
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(applyFilters,180);});
$('reset').addEventListener('click',()=>{clearTimeout(searchTimer);$('search').value='';for(const id of ['entity','status','event-type']) $(id).value='all';applyFilters();});
$('jump-form').addEventListener('submit',e=>{e.preventDefault();const year=Number($('jump-year').value);if(Number.isInteger(year)&&year>=960&&year<=1279){navigate(String(year));$('years').querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});}});
$('previous').addEventListener('click',()=>navigate(String(Number(state.scope)-1)));
$('next').addEventListener('click',()=>navigate(String(Number(state.scope)+1)));
for(const [id,delta] of [['page-prev',-1],['page-next',1]]) $(id).addEventListener('click',()=>{state.page+=delta;render();scrollToReadingTop();});
$('about').addEventListener('click',()=>$('about-dialog').showModal());
$('close-about').addEventListener('click',()=>$('about-dialog').close());
$('export').addEventListener('click',()=>{
  const blob=new Blob([exportMarkdown(visible,state.meta)],{type:'text/markdown;charset=utf-8'});
  const url=URL.createObjectURL(blob),link=node('a');link.href=url;link.download=`宋代官制-${scopeTitle()}-文字记载.md`;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),3000);message(`已导出全部 ${format(visible.length)} 条当前结果，包含未翻到的页。`);
});
window.addEventListener('hashchange',()=>navigate(validScope(location.hash.slice(1)),false));
function validScope(value) {return (/^\d{3,4}$/.test(value)&&Number(value)>=960&&Number(value)<=1279)||scopes.some(([k])=>k===value)?value:'960';}
async function start() {
  try {
    const response=await fetch('/data.json');if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const data=await response.json();state.records=prepare(data.records);state.meta=data.meta;
    $('snapshot-date').textContent=`数据快照 ${data.meta.generatedAt.slice(0,16).replace('T',' ')}`;
    const types=new Map();for(const r of state.records)types.set(r.kind==='relation'?r.relationType:r.eventType,r.kind==='relation'?r.relationType:r.label);
    for(const [value,label] of [...types].filter(([v])=>v).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'))) {const option=node('option','',label);option.value=value;$('event-type').append(option);}
    $('provenance').textContent=`数据源：${data.meta.sourceDatabase}\n快照：${data.meta.generatedAt}\n时间点：${format(data.meta.counts.timepoints)}；关系：${format(data.meta.counts.relationships)}\n明确人工覆盖：${data.meta.counts.manualOverrideRecords} 条\n逻辑快照指纹：${data.meta.sourceFingerprint}\n重新启动此阅读服务可读取最新数据库。`;
    navigate(validScope(location.hash.slice(1)),false);
  } catch(error) {
    $('heading').textContent='数据未能载入';$('summary').textContent='请确认本地阅读服务仍在运行，然后重试。';
    const retry=node('button','retry','重新读取');retry.addEventListener('click',start);
    $('entries').replaceChildren(node('p','error',error.message),retry);$('entries').setAttribute('aria-busy','false');
  }
}
start();
