/**
 * @file 机构沿革数据适配只读生成审计脚本（不代表史实正确性或浏览器视觉验收）。
 * Read-only generation audit. Does not validate historical truth or browser layout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { collectInstitutionScope, resolveInstitutionRange, buildInstitutionSkeleton, enrichInstitutionData } from './build_institution_evolution.mjs';
import { readDatabaseEvidence } from './build_evolution_semantics.mjs';
import { timepointMoment } from '../src/domain/snapshot.js';
import { filterSongData } from '../src/domain/song_scope.js';
import { projectInstitutionScope } from '../src/institution-evolution/institution_scope.js';
import { adaptRelationData } from '../src/institution-evolution/relation_adapter.js';

/**
 * 对全量核心数据执行轻量级机构沿革预检，排查缺失端点、自环及各宋代机构的候选规模。
 * @param {Object} core - 核心图谱数据对象
 * @returns {{institutions: Array<Object>, diagnostics: Array<Object>}} 各机构预检结果与结构诊断列表
 */
export function preflight(core) {
  const entities = new Map(core.entities.map(e => [e.id, e]));
  const points = new Map(Object.values(core.timepoints || {}).flat().map(p => [p.id, p]));
  const diagnostics = [];
  for (const [kind, keys] of [['hierarchyEdges', ['parent','child']], ['staffEdges',['org','official']], ['evolutionEdges',['source','target']]]) {
    for (const edge of core[kind] || []) {
      if (keys.some(k => !entities.has(edge[k]))) diagnostics.push({kind:'missing_entity', edgeId:edge.id, collection:kind});
      if (edge[keys[0]] === edge[keys[1]]) diagnostics.push({kind:'self_edge', edgeId:edge.id, collection:kind});
      for (const state of edge.states || []) for (const k of ['subject_timepoint_id','object_timepoint_id']) {
        if (state[k] != null && !points.has(state[k])) diagnostics.push({kind:'missing_timepoint',edgeId:edge.id,timepointId:state[k],collection:kind});
      }
    }
  }
  const song = filterSongData(core);
  const songIds = new Set(song.entities.map(e => e.id));
  const institutions = core.entities.filter(e => e.type === '机构').map(e => {
    if (!songIds.has(e.id)) return {id:e.id,title:e.title,status:'outside_song_scope',reason:'无宋代可展示记录或关系，不作为可生成机构'};
    try {
      const scope = collectInstitutionScope(song,e.id);
      const own = song.timepoints[String(e.id)] || [];
      const dated = own.filter(p => timepointMoment(p) != null);
      const parents = [...new Set(scope.hierarchy.filter(x => x.child === e.id).map(x => x.parent))];
      return {id:e.id,title:e.title,status:'preflight',descendants:scope.family.size-1,related:scope.related.size,officials:scope.officials.size,maxDepth:Math.max(...scope.depth.values()),range:resolveInstitutionRange(song,scope),timepoints:own.length,dated:dated.length,undated:own.length-dated.length,timeTypes:count(own,p=>p.time_type || 'unknown'),historicalParents:parents,multipleParentsMeaning:parents.length>1?'historical_candidates_not_simultaneous':null,evidenceStatus:'not_checked_in_preflight'};
    } catch(error) { return {id:e.id,title:e.title,status:'failed',error:error.message}; }
  });
  return {institutions,diagnostics};
}
/**
 * 按分组键函数统计数组元素频次字典。
 * @param {Array<any>} items 待统计列表
 * @param {(item: any) => string} key 分组键提取函数
 * @returns {Record<string, number>} 频次统计对象
 */
const count = (items, key) => items.reduce((out,x) => {const k=key(x);out[k]=(out[k]||0)+1;return out;},{});
/**
 * 对单个机构执行完整沿革骨架构建、数据库证据富化与关系适配审计。
 * @param {object} core 核心数据集
 * @param {number} id 机构实体 ID
 * @param {string} db SQLite 结果库路径
 * @returns {object} 单机构适配审计摘要
 */
export function verifyOne(core,id,db) {
  const skeleton = buildInstitutionSkeleton(core,id);
  const collective = [...new Set(skeleton.orgs.flatMap(o => (o.collectiveProvenance || []).flatMap(x=>x.relationIds)))];
  const evidence = readDatabaseEvidence(db,{...skeleton,links:[...skeleton.links,...collective.map(id=>({id}))]},{...core,evolutionEdges:[...core.evolutionEdges,...(core.collectiveInstanceEdges||[])]});
  const full = enrichInstitutionData(skeleton,core,evidence);
  const rendered = adaptRelationData(projectInstitutionScope(full));
  const invalidIntervals = [...full.orgs,...full.staff].flatMap(o=>(o.intervals||[]).filter(s=>!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start>=s.end).map(s=>({id:o.id,start:s.start,end:s.end})));
  return {id,title:full.meta.case.rootTitle,status:invalidIntervals.length?'invalid_intervals':'generated',counts:{orgs:full.orgs.length,renderedOrgs:rendered.orgs.length,staff:full.staff.length,officials:Object.keys(full.officialDetails||{}).length,links:full.links.length,renderLinks:rendered.renderLinks?.length||0},invalidIntervals,displayOmissions:full.orgs.filter(o=>o.displayOmission).map(o=>({id:o.id,reason:o.displayOmission})),undatedObjects:full.orgs.filter(o=>o.undated).map(o=>o.id),relationDiagnostics:rendered.relationDisplayDiagnostics||[],relationDiagnosticNote:'missing_endpoint 指当前画布端点不可见（包括外部关联对象与省略对象），不等于数据库端点缺失',evidence:{note:'quotation 为空仅指记录本身字段；citation 行可能保留引文，不等于缺失史料证据',timepoints:evidence.timepoints.length,relations:evidence.relations.length,missingTimepointQuotation:evidence.timepoints.filter(p=>!p.quotation?.trim()).map(p=>p.id),missingRelationQuotation:evidence.relations.filter(p=>!p.quotation?.trim()).map(p=>p.id),timepointsWithoutCitation:evidence.timepoints.filter(p=>!(evidence.citations[`T${p.id}`]||[]).length).map(p=>p.id),relationsWithoutCitation:evidence.relations.filter(p=>!(evidence.citations[`R${p.id}`]||[]).length).map(p=>p.id)}};
}
/**
 * 批量核验一组机构 ID 的沿革图适配状态并捕获各自异常。
 * @param {object} core 核心数据集
 * @param {number[]} ids 待审计机构 ID 数组
 * @param {string} db SQLite 结果库路径
 * @param {Function} [verify=verifyOne] 单机构核验函数
 * @returns {Array<object>} 各机构审计结果列表
 */
export function verifySelected(core,ids,db,verify=verifyOne) {
  return ids.map(id=>{try{return verify(core,id,db);}catch(error){return {id,status:'failed',error:error.message};}});
}
/**
 * 命令行审计入口：对代表性机构运行沿革适配核查并输出 JSON 审计报告。
 * @param {string[]} [args] 命令行参数数组
 */
export async function main(args=process.argv.slice(2)) {
  const opt={}; for(let i=0;i<args.length;i+=2) {if(!args[i].startsWith('--')||!args[i+1]) throw Error('参数须为 --名称 值');opt[args[i].slice(2)]=args[i+1];}
  if(!opt.core||!opt['entries-db']||!opt.output) throw Error('必须指定 --core --entries-db --output');
  const source = /^https?:/.test(opt.core) ? await (async()=>{const r=await fetch(opt.core);if(!r.ok)throw Error(`core HTTP ${r.status}`);return r.text();})() : fs.readFileSync(opt.core,'utf8');
  const core=JSON.parse(source), quick=preflight(core);
  const defaults=[406,608,174,798,847,1997,1998,599].filter(id=>quick.institutions.some(x=>x.id===id&&x.status==='preflight'));
  const leaf=quick.institutions.find(x=>x.status==='preflight'&&x.descendants===0&&x.dated>0);
  const undated=quick.institutions.find(x=>x.status==='preflight'&&x.dated===0);
  const ids=opt['verify-ids']?opt['verify-ids'].split(',').map(Number):[...new Set([...defaults,...[leaf,undated].filter(Boolean).map(x=>x.id)])];
  const report={generatedAt:new Date().toISOString(),validationBoundary:'数据适配生成检查；不等于史实正确性、引文完整性或浏览器视觉验收',source:{core:opt.core,sha256:createHash('sha256').update(source).digest('hex'),entriesDb:path.resolve(opt['entries-db'])},selection:{ids,leaf:leaf?.id,undated:undated?.id},...quick,verification:verifySelected(core,ids,opt['entries-db'])};
  fs.mkdirSync(path.dirname(opt.output),{recursive:true});fs.writeFileSync(opt.output,JSON.stringify(report,null,2)+'\n');
  const md=opt.markdown||opt.output.replace(/\.json$/,'.md');if(md===opt.output)throw Error('JSON 与 Markdown 不能使用相同路径');
  const rows=report.verification.map(x=>`| ${x.id} | ${x.title||''} | ${x.status} | ${x.counts?.orgs??''} | ${x.counts?.staff??''} | ${x.error||''} |`);
  fs.writeFileSync(md,`# 机构接入检查\n\n${report.validationBoundary}\n\n- 全量机构预检：${quick.institutions.length}\n- 引用字段：轻量 core 预检不判断数据库缺失；仅代表机构读取正式库核对。\n- 多历史父机构不等于同一时刻多父机构。\n- 关系 missing_endpoint 指画布端点不可见，不等于数据库端点缺失。\n- quotation 字段为空时，citation 行仍可能保存原文引文。\n- 结构诊断：${quick.diagnostics.length}\n\n| ID | 机构 | 生成状态 | 机构数 | 编制数 | 错误 |\n| --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n\n详细未定年、显示省略、证据缺失和关系诊断见同名 JSON。\n`);
  console.log(JSON.stringify({output:opt.output,markdown:md,institutions:quick.institutions.length,diagnostics:quick.diagnostics.length,verification:report.verification.map(x=>({id:x.id,status:x.status,counts:x.counts,error:x.error}))}));
  return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error=>{console.error(error);process.exitCode=1;});
