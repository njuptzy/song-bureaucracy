/* Read-only evidence workbench; semantic decisions come from the curated data. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const n=document.createElement(tag); if(text!==undefined)n.textContent=text; if(cls)n.className=cls; return n; };
  const labels={direct:'直接下属候选',nested:'展开下一级',collective:'统称分组',review:'待核区',context:'制度背景',exclude:'不画机构行'};
  const renderLabels={period_segment:'可绘关系段',endpoint_only:'仅画单端点',undated_record:'未定年关系',review_annotation:'待核注记'};
  const tones={direct:'#2d7354',nested:'#2c6596',collective:'#80548f',review:'#a0432e',context:'#756156',exclude:'#63666a',period_segment:'#2d7354',endpoint_only:'#2c6596',undated_record:'#756156',review_annotation:'#a0432e'};
  const basisLabels={explicit:'原文陈述',explicit_cross_reference:'原文明确交叉参照',cross_reference_inference:'交叉引用推定',entry_continuity_inference:'依据条目连续叙述推定',entry_context_inference:'依据同条上下文推定'};
  let data, raw, sources, qmap, amap, cmap, emap, mode='audits', selected='A-E417', claimId=null, quoteIds=[];
  function badge(text,tone){const n=el('span',text,'badge');n.style.setProperty('--tone',tones[tone]||'#756156');return n;}
  function button(text,fn){const n=el('button',text);n.type='button';n.addEventListener('click',fn);return n;}
  function sourceIds(obj){return obj.evidence||[];}
  function current(){return pool().find(a=>a.id===selected);}
  function pool(){return mode==='audits'?data.audits:mode==='members'?data.supplemented_members:data.unresolved;}
  function heading(a){return a.title||a.question;}
  function filterRows(){
    const term=$('search').value.trim().toLowerCase(),placement=$('placement').value,render=$('render').value;
    return pool().filter(a=>{
      const text=[a.id,a.source_entity_id,a.title,a.question,a.immediate_parent,a.parent,a.decision].join(' ').toLowerCase();
      return (!term||text.includes(term))&&(mode!=='audits'||(placement==='all'||a.placement===placement)&&(render==='all'||a.assertion_ids.some(id=>cmap[id].render===render)));
    });
  }
  function select(id){selected=id;claimId=null;drawList();drawDetail();if(mode==='audits')history.replaceState(null,'','#'+id);}
  function drawList(){
    const rows=filterRows();$('list').replaceChildren();$('list-count').textContent=`${rows.length} / ${pool().length} 项`;
    for(const a of rows){
      const b=button('',()=>select(a.id));b.className='item';b.dataset.id=a.id;b.setAttribute('aria-pressed',String(a.id===selected));
      const name=el('span',undefined,'name');name.append(el('span',heading(a)));
      if(a.placement)name.append(badge(labels[a.placement],a.placement));b.append(name);
      b.append(el('small',mode==='issues'?`${a.entities.length} 个相关对象`:a.immediate_parent||a.parent));
      if(mode==='audits')b.append(el('small',[...new Set(a.assertion_ids.map(id=>renderLabels[cmap[id].render]))].join(' · ')));
      $('list').append(b);
    }
    if(!rows.length)$('list').append(el('p','没有匹配项。可修改关键词或重置筛选。','empty'));
    alignSelection();
  }
  function alignSelection(){const active=$('list').querySelector('[aria-pressed=true]');if(active){const area=$('list').getBoundingClientRect(),rect=active.getBoundingClientRect();if(rect.top<area.top||rect.bottom>area.bottom)$('list').scrollTop+=rect.top-area.top;}}
  function refreshFilter(){const rows=filterRows();claimId=null;if(!rows.some(a=>a.id===selected)){selected=rows[0]?.id||null;}drawList();drawDetail();}
  function setMode(next){mode=next;selected=null;claimId=null;$('search').value='';$('placement').value='all';$('render').value='all';
    $('placement').disabled=$('render').disabled=mode!=='audits';document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));refreshFilter();}
  function section(title){const n=el('section',undefined,'section');n.append(el('h3',title));return n;}
  function evidence(refs){
    quoteIds=[...new Set(refs)].filter(id=>qmap[id]);const select=$('evidence-select');select.replaceChildren();
    if(quoteIds.length){const all=el('option',`全部引用（${quoteIds.length} 条）`);all.value='all';select.append(all);}
    for(const id of quoteIds){const q=qmap[id];const o=el('option',`《${q.title}》· ${q.field} · ${id}`);o.value=id;select.append(o);}
    $('evidence-count').textContent=`${quoteIds.length} 条引用`;showQuote(quoteIds.length?'all':null);
  }
  function showQuote(id){
    const box=$('evidence');box.replaceChildren();const rows=id==='all'?quoteIds.map(key=>qmap[key]):qmap[id]?[qmap[id]]:[];if(!rows.length){box.append(el('p','当前没有选中的证据。','empty'));return;}
    $('evidence-select').value=id;for(const q of rows){box.append(el('h3',`《${q.title}》`),el('p',`词条 #${q.entry_id} · 辞典第 ${q.page} 页 · ${q.field==='text'?'正文':q.field}`,'source'),
      el('p','已逐字核对本地辞典','verification'),el('blockquote',q.quotation,'quotation'));
    const full=el('details'),summary=el('summary','展开该字段完整原文');full.append(summary);
    const entry=sources[q.entry_id],text=q.field==='text'?entry.text:entry.fields[q.field];full.append(el('blockquote',text));if(text!==q.quotation)box.append(full);}
    box.append(el('p','证据层级：辞典正文及其转引；尚未重新核对所引古籍原本。','source'));box.scrollTop=0;
  }
  function sketch(a){
    if(!['period_segment','endpoint_only'].includes(a.render))return null;
    const f=el('figure');const ns='http://www.w3.org/2000/svg';const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 500 72');svg.setAttribute('role','img');svg.setAttribute('aria-label',renderLabels[a.render]+'：'+a.period_label);
    const path=d=>{const n=document.createElementNS(ns,'path');n.setAttribute('d',d);n.setAttribute('fill','none');n.setAttribute('stroke','currentColor');n.setAttribute('stroke-width','6');svg.append(n);};
    const circle=x=>{const n=document.createElementNS(ns,'circle');n.setAttribute('cx',x);n.setAttribute('cy','36');n.setAttribute('r','8');n.setAttribute('fill','currentColor');svg.append(n);};
    if(a.render==='period_segment'){path('M30 36H470');if(a.start.boundary_role==='relationship_start')circle(30);path('M470 24V48');}
    else if(a.start)circle(250);else path('M250 24V48');
    f.append(svg);const dates=el('div',undefined,'end-labels');
    if(a.render==='period_segment'){for(const end of [a.start,a.end]){const n=el('span',end.label);n.append(el('em',end.boundary_role==='already_attested'?'已存在；不是精确开始':end.boundary_role==='relationship_start'?'隶属开始':'隶属结束'));dates.append(n);}}
    else{const n=el('span',(a.start||a.end).label);n.style.textAlign='center';n.append(el('em',a.start?'仅确认开始；不补未知终点':'仅确认结束；不补未知起点'));dates.append(n);}
    f.append(dates,el('figcaption','局部编码示意；长度不表示时长，正式视图将与历史时间轴对齐。'));return f;
  }
  function drawClaim(a,container){
    container.replaceChildren();container.append(badge(renderLabels[a.render],a.render),el('p',a.period_label,'period'));
    const graph=sketch(a);if(graph)container.append(graph);container.append(el('p',a.reason),el('p','依据类型：'+(basisLabels[a.basis]||a.basis),'basis'));
    if(a.render==='undated_record')container.append(el('p','放入未定年区；不能把原数据库时间当成已确认的关系起点。','small'));
    if(a.render==='review_annotation')container.append(el('p','保留对象与问题说明，暂不生成确定隶属线。','small'));
    evidence(a.evidence);
  }
  function drawDetail(){
    const a=current(),box=$('detail');box.replaceChildren();$('selection-id').textContent=a?.id||'';
    if(!a){box.append(el('p','没有选中对象。','empty'));evidence([]);return;}
    const head=el('div',undefined,'object-head');head.append(el('h3',heading(a)));if(a.placement)head.append(badge(labels[a.placement],a.placement));
    if(mode!=='issues')head.append(el('p','直接上级／归属语境：'+(a.immediate_parent||a.parent),'parent'),el('p',a.decision,'judgment'));
    box.append(head);evidence(sourceIds(a));
    if(mode==='issues'){
      box.append(el('p','此问题尚未解决，不根据数据库现有连线补出历史结论。','small'));
      const related=el('div',undefined,'related');for(const id of a.entities){if(amap[id])related.append(button(amap[id].title,()=>{setMode('audits');select(amap[id].id);}));}box.append(related);return;
    }
    if(mode==='members'){const n=section('成员如何展示');n.append(el('p',a.decision),el('p','由辞典成员记载补入；未伪造数据库关系编号或精确隶属日期。','small'));box.append(n);return;}
    const claims=section('关系段与端点');
    const tabs=el('div',undefined,'claim-buttons'),panel=el('div',undefined,'selected-claim');
    claimId=a.assertion_ids.includes(claimId)?claimId:a.assertion_ids.find(id=>cmap[id].render===$('render').value)||a.assertion_ids[0];
    for(const [i,id] of a.assertion_ids.entries()){
      const b=button(`${i+1} · ${renderLabels[cmap[id].render]}`,()=>{claimId=id;for(const n of tabs.children)n.setAttribute('aria-pressed',String(n.dataset.id===id));drawClaim(cmap[id],panel);});
      b.dataset.id=id;b.setAttribute('aria-pressed',String(id===claimId));tabs.append(b);
    }
    claims.append(tabs,panel);box.append(claims);if(claimId)drawClaim(cmap[claimId],panel);
    if(a.event_ids.length){const sec=section('相关变化与安排');for(const id of a.event_ids){const e=emap[id],row=el('div',undefined,'event');
      row.append(button(e.label,()=>evidence(e.evidence)),el('span',e.time.label,'small'),el('p',e.relation_consequence));sec.append(row);}box.append(sec);}
    const original=section(`原数据库关系 · ${a.source_relationship_ids.length} 条`);
    original.append(el('p','原始端点日期仅供核对，不能直接当作关系有效期。点击原关系可查看其原始引用。','small'));
    for(const id of a.source_relationship_ids){const r=raw.find(x=>x.id===id),row=el('div',undefined,'raw');if(!r)continue;
      row.append(button(`R${id} · ${r.source_entity_id===410?'总计司':'三司'} → ${a.title}`,()=>showRaw(r,a)),el('p',`原上级端点：${r.raw_source_time}　原下级端点：${r.raw_target_time}`));original.append(row);}
    box.append(original);box.scrollTop=0;
  }
  function showRaw(r,a){
    $('evidence-select').replaceChildren(el('option',`原关系 R${r.id} 的引用`));$('evidence-count').textContent='原始记录';
    const box=$('evidence');box.replaceChildren(el('h3',`R${r.id} · ${a.title}`),el('p','原数据库关系引用；此面板保留抽取结果，不表示原关系及日期已被审核通过。','source'),el('blockquote',r.quotation||'原关系未附引文。','quotation'));
    for(const cite of r.citations||[]){box.append(el('p',cite.citation,'source'));if(cite.quotation!==r.quotation)box.append(el('blockquote',cite.quotation,'quotation'));}
    box.append(button('返回当前关系的辞典证据',()=>evidence(claimId?cmap[claimId].evidence:a.evidence)));box.scrollTop=0;
  }
  async function load(){
    const files=await Promise.all(['data.json','sources.json','raw-relations.json'].map(async path=>{const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw Error(`${path}: ${r.status}`);return r.json();}));
    [data,raw]=[files[0],files[2]];sources=Object.fromEntries(files[1].map(s=>[s.id,s]));qmap=Object.fromEntries(data.evidence.map(q=>[q.id,q]));amap=Object.fromEntries(data.audits.map(a=>[a.source_entity_id,a]));cmap=Object.fromEntries(data.relation_assertions.map(a=>[a.id,a]));emap=Object.fromEntries(data.events.map(e=>[e.id,e]));
    const c=data.counts;$('summary').replaceChildren();for(const [n,label] of [[c.database_targets,'个候选对象已初审'],[c.render_modes.period_segment,'段可绘关系'],[c.render_modes.endpoint_only,'个单端点'],[data.unresolved.length,'组问题待核']]){const p=el('span');p.append(el('strong',n+' '),document.createTextNode(label));$('summary').append(p);}
    $('summary').append(el('span','单端点不代表完整关系；推定依据保留标注','note'));
    document.querySelector('[data-mode=audits]').textContent=`候选 ${data.audits.length}`;document.querySelector('[data-mode=members]').textContent=`成员 ${data.supplemented_members.length}`;document.querySelector('[data-mode=issues]').textContent=`待核 ${data.unresolved.length}`;
    const hash=decodeURIComponent(location.hash.slice(1));if(data.audits.some(a=>a.id===hash))selected=hash;
    $('search').addEventListener('input',refreshFilter);$('placement').addEventListener('change',refreshFilter);$('render').addEventListener('change',refreshFilter);
    $('reset').addEventListener('click',()=>{$('search').value='';$('placement').value='all';$('render').value='all';refreshFilter();});
    document.querySelectorAll('[data-mode]').forEach(b=>b.addEventListener('click',()=>setMode(b.dataset.mode)));
    $('evidence-select').addEventListener('change',e=>showQuote(e.target.value));new ResizeObserver(alignSelection).observe($('list'));drawList();drawDetail();
  }
  load().catch(error=>{$('summary').replaceChildren(el('span','数据读取失败，请刷新重试。','error'),button('重新载入',()=>location.reload()));$('detail').textContent=error.message;});
})();
