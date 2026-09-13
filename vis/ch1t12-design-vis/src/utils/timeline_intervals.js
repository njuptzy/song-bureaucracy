/** 通用候选存续段：只消费结构化字段，不解析事件文字，不写回事实库。 */
const dated = p => p && p.year_start != null && p.year_start === p.year_end && !['undated','unresolved'].includes(p.time_type);
const year = p => Number(p.year_start);
export function intervalIndex(points) {
  const byEntity = new Map();
  for (const p of points.values()) {
    if (!byEntity.has(p.entity_id)) byEntity.set(p.entity_id, []);
    byEntity.get(p.entity_id).push(p);
  }
  for (const rows of byEntity.values()) rows.sort((a,b)=>year(a)-year(b) || (a.sort_order??0)-(b.sort_order??0) || a.id-b.id);
  return byEntity;
}
function segment(start,end,record,evidenceKeys,basis) {
  return { key:`${record.key}:${start}:${end}`,start,end,recordKey:record.key,evidenceKeys:[...new Set(evidenceKeys)],basis,review:'pending' };
}
export function buildRowIntervals(row,lane,byEntity,relationStates=new Map()) {
  const intervals=[];
  // Own lifecycle is separate from affiliation/staffing and duty events.
  if (row.records.some(r=>r.kind==='timepoint') && ['evolution','staff'].includes(lane)) {
    let opening=null;
    const own = row.records.find(r=>r.kind==='timepoint');
    const ownPoints=byEntity.get(own.entityId) || [];
    const uncertainBoundary=ownPoints.some(p=>!dated(p) && ['activate','deactivate'].includes(p.lifecycle_effect));
    for(const p of uncertainBoundary ? [] : ownPoints) {
      if (!['activate','deactivate'].includes(p.lifecycle_effect)) continue;
      // An undated lifecycle boundary breaks continuity; never bridge it.
      if (!dated(p)) { opening=null; continue; }
      if(p.lifecycle_effect==='activate') {
        if(!opening) opening=p;
      } else {
        if(opening && year(p)>year(opening)) {
          const record=row.records.find(r=>r.key===`T${opening.id}`);
          if(record) intervals.push(segment(year(opening),year(p),record,[`T${opening.id}`,`T${p.id}`],'机构或官职的激活—结束；结构化生命周期候选，待核'));
        }
        opening=null;
      }
    }
  }
  if (!['affiliation','staff'].includes(lane)) return intervals;
  const relations=row.records.filter(r=>r.kind==='relation' && ['上下级机构','编制隶属'].includes(r.raw.relation_type) && r.date.start!=null && r.date.start===r.date.end).sort((a,b)=>a.date.start-b.date.start || a.id-b.id);
  for(const r of relations) {
    const start=r.date.start;
    const endpoints=[r.source?.id,r.target?.id];
    // Ambiguous lifecycle boundaries cannot be positioned and must not be crossed.
    if(endpoints.some(id=>(byEntity.get(id)||[]).some(p=>!dated(p) && ['activate','deactivate'].includes(p.lifecycle_effect)))) continue;
    // A relation recorded at an already inactive endpoint does not restart it.
    if(endpoints.some(id=>(byEntity.get(id)||[]).filter(p=>dated(p)&&year(p)<=start&&['activate','deactivate'].includes(p.lifecycle_effect)).at(-1)?.lifecycle_effect==='deactivate')) continue;
    const stops=endpoints.flatMap(id=>(byEntity.get(id)||[]).filter(p=>dated(p)&&year(p)>start&&p.lifecycle_effect==='deactivate').map(p=>({end:year(p),key:`T${p.id}`,basis:'关系记载—任一端对象结束；延续为候选，待核'})));
    const assignments=relationStates.get(`${r.raw.relation_type}:${r.target?.id}`) || [];
    // Competing same-year assignments have no reliable sequence.
    if(assignments.some(a=>a.start===start && a.parent!==r.source?.id)) continue;
    for(const a of assignments.filter(a=>a.start>start && a.parent!==r.source?.id)) stops.push({end:a.start,key:a.key,basis:'关系记载—后续出现其他归属；是否转隶待核'});
    const next=relations.find(other=>other.date.start>start);
    if(next) stops.push({end:next.date.start,key:next.key,basis:'同一关系的相邻状态；中间延续为候选，待核'});
    const stop=stops.sort((a,b)=>a.end-b.end)[0];
    if(stop) intervals.push(segment(start,stop.end,r,[r.key,stop.key],stop.basis));
  }
  // Duplicate observations remain separate records, but need only one line.
  return intervals.filter((s,i,all)=>all.findIndex(t=>t.start===s.start&&t.end===s.end)===i);
}
