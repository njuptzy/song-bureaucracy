/**
 * 机构沿革图数据库证据读取与关系语义校订模块：对齐 SQLite 正式库/预览库中的时间点、引用及关系子类型，生成可审计的沿革关系分类。
 */
import { lifespanEvidence } from "../src/institution-evolution/lifespan_evidence.js";
// 修正现有沿革数据的证据语义，不改结果库，不重算/缩减图中实体和编制范围。
// node scripts/build_evolution_semantics.mjs --input public/institution-evolution/data.json \
//   --core http://127.0.0.1:8150/data/song-bureaucracy-core.json \
//   --entries-db /absolute/entries.db --output /tmp/institution-evolution-reviewed.json
// --check 仅在内存生成并打印诊断；输出不得覆盖输入，正式替换由调用方完成。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { boundaryTemporalStatus, classifyRelationEvidence, relationTemporalBasis, temporalMoment } from "./lib/evolution_data_semantics.mjs";

import { adaptRelationData, resolveRelationMoment } from "../src/institution-evolution/relation_adapter.js";

/**
 * 通过 JSON 序列化深拷贝纯数据对象。
 * @param {any} value 输入数据
 * @returns {any} 深拷贝副本
 */
const clone = (value) => JSON.parse(JSON.stringify(value));
/**
 * 判断两个有限浮点数是否在 `1e-7` 容差内相等。
 * @param {number} a 数值 A
 * @param {number} b 数值 B
 * @returns {boolean} 是否近似相等
 */
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-7;
/**
 * 计算数据对象 JSON 字符串的 SHA-256 哈希值。
 * @param {any} value 输入数据
 * @returns {string} 十六进制哈希值
 */
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const timeFields = ["raw_time", "year_start", "year_end", "month", "is_leap_month", "day", "end_month", "end_is_leap_month", "end_day", "month_text", "day_text", "end_month_text", "end_day_text", "sort_order", "time_type", "parse_note"];
/**
 * 提取时间点标准纪年属性字典。
 * @param {object|null} point 时间点记录
 * @returns {object} 纪年字段字典
 */
const timeOf = (point) => Object.fromEntries(timeFields.map((key) => [key, point?.[key] ?? (key === "raw_time" ? point?.time || "" : null)]));

const READ_EVIDENCE = String.raw`
import json, sqlite3, sys
db, request = sys.argv[1], json.loads(sys.argv[2])
con = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
con.row_factory = sqlite3.Row
con.execute('BEGIN')
def select_ids(table, ids, column='id', extra=''):
    out = []
    ids = sorted(set(ids))
    for start in range(0, len(ids), 400):
        part = ids[start:start+400]
        query = 'SELECT * FROM ' + table + ' WHERE ' + column + ' IN (' + ','.join('?' for _ in part) + ')' + extra
        out.extend(dict(r) for r in con.execute(query, part))
    return out
orgs = request['orgs']
officials = request['officials']
linked = select_ids('Relationships', request['links'])
relations = {r['id']: r for r in linked}
for start in range(0, len(orgs), 300):
    part = orgs[start:start+300]
    if not part: continue
    marks = ','.join('?' for _ in part)
    query = '''SELECT r.* FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id JOIN Timepoints o ON o.id=r.object_id
      WHERE (r.relation_type='上下级机构' AND o.entity_id IN (''' + marks + '''))
         OR (r.relation_type='编制隶属' AND s.entity_id IN (''' + marks + '))'
    for row in con.execute(query, part + part): relations[row['id']] = dict(row)
# Core API is authoritative for currently visible relationship IDs, including soft deletion.
visible = set(request['visibleRelations'])
relations = {k:v for k,v in relations.items() if k in visible}
points = select_ids('Timepoints', orgs + officials, 'entity_id')
point_by_id = {r['id']:r for r in points}
for row in select_ids('Timepoints', [r[k] for r in relations.values() for k in ('subject_id','object_id')]):
    point_by_id[row['id']] = row
relations = {k:v for k,v in relations.items() if v['relation_type'] != '编制隶属' or point_by_id[v['object_id']]['entity_id'] in officials}
citations = {}
for table, ids, prefix in [('Timepoints',point_by_id,'T'),('Relationships',relations,'R')]:
    for row in select_ids('Citations', ids, 'target_id', " AND target_table='"+table+"'"):
        citations.setdefault(prefix+str(row['target_id']),[]).append(row)
build_records = {}
if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='BuildRecords'").fetchone():
    for row in select_ids('BuildRecords', relations, 'target_id', " AND target_table='Relationships'"):
        build_records.setdefault('R'+str(row['target_id']),[]).append(row)
result = {'timepoints': sorted(point_by_id.values(),key=lambda r:r['id']), 'relations': sorted(relations.values(),key=lambda r:r['id']), 'citations':citations, 'buildRecords':build_records}
con.rollback()
con.close()
print(json.dumps(result,ensure_ascii=False))
`;

/**
 * 提取核心数据集中所有可见变更关系与三类边状态关联的关系 ID 去重列表。
 * @param {object} core 核心数据集
 * @returns {number[]} 可见关系 ID 数组
 */
function visibleRelationIds(core) {
  return [...new Set([
    ...(core.changeRelations || []).map((row) => row.id),
    ...[...(core.hierarchyEdges || []), ...(core.staffEdges || []), ...(core.evolutionEdges || [])].flatMap((edge) => (edge.states || [{ id: edge.id }]).map((state) => state.id)),
  ])];
}
/**
 * 通过只读 Python/SQLite 查询提取沿革骨架涉及机构、官职与关系的完整时间点及逐字引文证据。
 * @param {string} db SQLite 结果库路径
 * @param {object} direct 沿革骨架数据
 * @param {object} core 核心数据集
 * @returns {object} 数据库原始时间点、关系与引用证据包
 */
export function readDatabaseEvidence(db, direct, core) {
  const request = { orgs: direct.orgs.map((org) => org.id), officials: [...new Set(direct.staff.map((staff) => staff.official))], links: direct.links.map((link) => link.id), visibleRelations: visibleRelationIds(core) };
  const result = spawnSync("python3", ["-c", READ_EVIDENCE, path.resolve(db), JSON.stringify(request)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`只读证据查询失败：${result.stderr || result.error || result.status}`);
  return JSON.parse(result.stdout);
}

/**
 * 结合核心数据集与数据库原始引文证据，为沿革骨架补全关系分类依据、时间落定状态与出口说明。
 * @param {object} original 原始沿革骨架对象
 * @param {object} core 核心数据集
 * @param {object} evidence `readDatabaseEvidence` 返回的证据包
 * @returns {object} 校订补全后的沿革数据副本
 */
export function correctDirectData(original, core, evidence) {
  const out = clone(original);
  const corePoints = new Map(Object.entries(core.timepoints || {}).flatMap(([entityId, points]) => points.map((point) => [point.id, { ...point, entity_id: Number(entityId) }])));
  const points = new Map();
  for (const row of evidence.timepoints) {
    const normalized = corePoints.get(row.id);
    if (!normalized) throw new Error(`core 缺少当前库时间点 T${row.id}，拒绝混用不同快照`);
    for (const key of ["time", "event", "event_type", "lifecycle_effect"]) {
      if ((row[key] || "") !== (normalized[key] || "")) throw new Error(`core 与当前库的 T${row.id}.${key} 不一致，请刷新 core`);
    }
    points.set(row.id, { ...row, ...normalized, quotation: row.quotation || "", citations: evidence.citations[`T${row.id}`] || [] });
  }
  const byEntity = new Map();
  for (const point of points.values()) {
    if (!byEntity.has(point.entity_id)) byEntity.set(point.entity_id, []);
    byEntity.get(point.entity_id).push(point);
  }
  out.entityTitles = Object.fromEntries(core.entities.map((entity) => [entity.id, entity.title]));
  const relations = new Map();
  for (const row of evidence.relations) {
    const sourcePoint = points.get(row.subject_id);
    const targetPoint = points.get(row.object_id);
    if (!sourcePoint || !targetPoint) throw new Error(`R${row.id} 缺少端点时间点`);
    const basis = relationTemporalBasis(sourcePoint, targetPoint);
    relations.set(row.id, {
      id: row.id, relationType: row.relation_type, relationSubtype: row.relation_subtype || null,
      source: sourcePoint.entity_id, target: targetPoint.entity_id,
      sourceTitle: out.entityTitles[sourcePoint.entity_id], targetTitle: out.entityTitles[targetPoint.entity_id],
      subjectTimepointId: row.subject_id, objectTimepointId: row.object_id,
      sourcePoint, targetPoint, sourceTime: timeOf(sourcePoint), targetTime: timeOf(targetPoint),
      quotation: row.quotation || "", citations: evidence.citations[`R${row.id}`] || [],
      buildRecords: evidence.buildRecords?.[`R${row.id}`] || [], evidenceKey: `R${row.id}`,
      staffQuota: row.staff_quota, staffType: row.staff_type, timeBasis: basis,
    });
  }
  out.relationEvidence = Object.fromEntries([...relations].map(([id, relation]) => [`R${id}`, relation]));
  const diagnostics = { counts: {}, relationKindChanges: [], unclassifiedRelations: [], nonExactRelations: [], correctedExits: [], mergedUndatedSpans: [], unresolvedLifecycle: [] };
  for (const link of out.links) {
    const relation = relations.get(link.id);
    if (!relation) throw new Error(`当前库/API 未包含图中 R${link.id}，保留范围的前提已失效，需人工核对`);
    const classification = classifyRelationEvidence(relation);
    link.legacyKind ??= link.kind;
    link.legacyMoment ??= link.moment;
    Object.assign(link, {
      kind: classification.kind, semanticKind: classification.kind, classification,
      source_timepoint_id: relation.subjectTimepointId, target_timepoint_id: relation.objectTimepointId,
      sourceTime: relation.sourceTime, targetTime: relation.targetTime,
      sourceEvent: relation.sourcePoint.event, targetEvent: relation.targetPoint.event,
      sourceMoment: relation.timeBasis.sourceMoment, targetMoment: relation.timeBasis.targetMoment,
      sameTime: relation.timeBasis.sameTime, temporalStatus: relation.timeBasis.status, timeBasis: relation.timeBasis,
      quotation: relation.quotation, citations: relation.citations, evidenceKey: relation.evidenceKey,
    });
    const resolution = resolveRelationMoment(link, relation, out.orgs);
    link.moment = resolution.status === "resolved" ? resolution.moment : null;
    link.displayMoment = link.moment;
    link.dated = link.moment != null;
    link.dateResolution = resolution;
    if (resolution.status === "resolved") link.time = resolution.time;
    if (link.legacyKind !== link.kind) diagnostics.relationKindChanges.push({ id: link.id, from: link.legacyKind, to: link.kind });
    if (classification.kind === "unclassified") diagnostics.unclassifiedRelations.push(link.id);
    if (link.temporalStatus !== "exact") diagnostics.nonExactRelations.push({ id: link.id, status: link.temporalStatus });
  }
  const hierarchy = [...relations.values()].filter((relation) => relation.relationType === "上下级机构");
  const affiliationRecord = (relation) => ({
    relationId: relation.id, parent: relation.source, parentTitle: relation.sourceTitle, child: relation.target,
    sourceTime: relation.sourceTime, targetTime: relation.targetTime,
    sourceMoment: relation.timeBasis.sourceMoment, targetMoment: relation.timeBasis.targetMoment,
    sequenceHint: /先隶/.test(relation.targetPoint.time + relation.targetPoint.event) ? "先隶" : /改隶|后隶/.test(relation.targetPoint.time + relation.targetPoint.event) ? "后隶／改隶" : "",
    evidenceKey: relation.evidenceKey,
  });
  const dated = (point) => temporalMoment(point) != null;
  const boundaryEvidence = (entityPoints, moment, effects) => entityPoints.filter((point) => near(temporalMoment(point), moment) && (!effects || effects.includes(point.lifecycle_effect)));
  const eventOf = (event) => {
    const point = points.get(event.id);
    if (!point) throw new Error(`图中事件 T${event.id} 不在当前库范围内`);
    const basis = relationTemporalBasis(point, point);
    return { ...event, time: point.time, event: point.event, type: point.event_type, effect: point.lifecycle_effect,
      quotation: point.quotation, quotes: point.citations.map((citation) => ({ ...citation })), citations: point.citations,
      sourceTime: timeOf(point), timeBasis: basis, evidenceIds: [`T${point.id}`, ...point.citations.map((citation) => `C${citation.id}`)] };
  };
  for (const org of out.orgs) {
    const entityPoints = byEntity.get(org.id) || [];
    org.events = (org.events || []).map(eventOf);
    org.undatedEvents = (org.undatedEvents || []).map(eventOf);
    org.sourceDisplaySpans ??= clone(org.intervals);
    org.intervals = clone(org.sourceDisplaySpans);
    const orgRelations = hierarchy.filter((relation) => relation.target === org.id);
    org.affiliationRecords = orgRelations.map(affiliationRecord);
    org.lifecycleEvidence = entityPoints.filter((point) => ["activate", "deactivate"].includes(point.lifecycle_effect)).map((point) => ({
      timepointId: point.id, effect: point.lifecycle_effect, event: point.event, time: timeOf(point), moment: temporalMoment(point), evidenceKey: `T${point.id}`,
    }));
    for (const span of org.intervals) {
      const memberships = orgRelations.filter((relation) => (span.parents || []).includes(relation.source));
      const allDated = memberships.length && memberships.every((relation) => dated(relation.sourcePoint) && dated(relation.targetPoint));
      const someDated = memberships.some((relation) => dated(relation.sourcePoint) || dated(relation.targetPoint));
      span.displayOnly = Boolean(org.undated || span.attested);
      span.displaySpan = { start: span.start, end: span.end, startLabel: span.startLabel, endLabel: span.endLabel, basis: span.displayOnly ? "parent_envelope" : "snapshot", isHistoricalInterval: false };
      span.affiliationRecords = memberships.map(affiliationRecord);
      span.evidenceRelationIds = memberships.map((relation) => relation.id);
      span.timeBasis = { status: span.displayOnly ? "display_only" : "snapshot", affiliation: { status: allDated ? "dated" : someDated ? "one_sided" : memberships.length ? "undated" : "unattested", relationIds: span.evidenceRelationIds }, isHistoricalInterval: false };
      const starts = boundaryEvidence(entityPoints, span.start);
      const ends = boundaryEvidence(entityPoints, span.end);
      span.startAttested = !span.displayOnly && starts.some((point) => point.lifecycle_effect !== "deactivate" && relationTemporalBasis(point, point).status !== "inferred");
      span.startTemporalStatus = boundaryTemporalStatus(starts);
      span.endTemporalStatus = boundaryTemporalStatus(ends);
      span.endAttested = !span.displayOnly && ends.length > 0 && span.endTemporalStatus !== "inferred";
      span.startEvidenceIds = starts.map((point) => `T${point.id}`);
      span.endEvidenceIds = ends.map((point) => `T${point.id}`);
      if (!span.exit) continue;
      const originalKind = span.exit.kind;
      const abolished = boundaryEvidence(entityPoints, span.end, ["deactivate"]);
      const renamed = out.links.find((link) => link.source === org.id && link.semanticKind === "rename" && near(link.moment, span.end));
      const terminalRelation = out.links.find((link) => link.source === org.id && ["merge", "incorporate", "split", "duty_transfer"].includes(link.semanticKind) && near(link.moment, span.end));
      const affiliation = ends.find((point) => point.event_type === "affiliation_change");
      if (renamed) span.exit = { ...span.exit, kind: "改名", semanticKind: "rename", to: [{ id: renamed.target, title: renamed.targetTitle }], evidenceIds: renamed.classification.evidenceIds, reason: renamed.classification.reason, timeBasis: renamed.timeBasis };
      else if (abolished.length && terminalRelation) span.exit = { ...span.exit, kind: "终止", semanticKind: terminalRelation.semanticKind, to: [{ id: terminalRelation.target, title: terminalRelation.targetTitle }], evidenceIds: [...new Set([...abolished.map((point) => `T${point.id}`), ...terminalRelation.classification.evidenceIds])], reason: "本机构自身终止记载与当次关系演变证据对应", timeBasis: terminalRelation.timeBasis };
      else if (abolished.length) {
        const explicitAbolition = abolished.some((point) => point.event_type === "abolish");
        span.exit = { ...span.exit, kind: explicitAbolition ? "撤" : "终止", semanticKind: explicitAbolition ? "abolish" : "lifecycle_end", evidenceIds: abolished.map((point) => `T${point.id}`), reason: "本机构在该时刻有 lifecycle_effect=deactivate 的自身记载；未从显示集合消失反推废止", timeBasis: relationTemporalBasis(abolished[0], abolished[0]) };
      }
      else if (affiliation && !span.displayOnly) span.exit = { ...span.exit, kind: "移出", semanticKind: "affiliation_change", evidenceIds: [`T${affiliation.id}`, ...span.evidenceRelationIds.map((id) => `R${id}`)], reason: "自身记载为改隶，不是机构废止", timeBasis: relationTemporalBasis(affiliation, affiliation) };
      else span.exit = { ...span.exit, kind: span.displayOnly ? "未定" : "移出", semanticKind: span.displayOnly ? "unknown" : "scope_exit", to: [], evidenceIds: span.evidenceRelationIds.map((id) => `R${id}`), reason: "该段终点来自旧截面显示；未找到同刻自身废止证据", timeBasis: { status: "undated" } };
      span.exit.legacyKind = originalKind;
      if (originalKind !== span.exit.kind) diagnostics.correctedExits.push({ org: org.id, end: span.end, from: originalKind, to: span.exit.semanticKind });
      if (span.exit.semanticKind === "scope_exit") diagnostics.unresolvedLifecycle.push({ org: org.id, displayEnd: span.end });
    }
    // Unknown affiliation dates must not retain a seam at the next parent's founding date.
    // Display parents are only layout membership; actual historical affiliation stays in records.
    if (org.undated && org.intervals.length > 1 && org.intervals.every((span) => span.displayOnly)
      && org.intervals.some((span) => span.timeBasis.affiliation.status === "undated")) {
      const spans = org.intervals;
      const first = spans.reduce((a, b) => a.start <= b.start ? a : b);
      const last = spans.reduce((a, b) => a.end >= b.end ? a : b);
      const records = [...new Map(spans.flatMap((span) => span.affiliationRecords).map((record) => [record.relationId, record])).values()];
      org.intervals = [{ start: first.start, end: last.end, startLabel: "年月未定", endLabel: "年月未定", parents: [], parentTitles: [],
        displayParents: [...new Set(spans.flatMap((span) => span.parents))], displayOnly: true, startAttested: false, endAttested: false,
        displaySpan: { start: first.start, end: last.end, basis: "parent_envelope", isHistoricalInterval: false },
        timeBasis: { status: "display_only", affiliation: { status: "undated", relationIds: records.map((record) => record.relationId) }, isHistoricalInterval: false },
        affiliationRecords: records, evidenceRelationIds: records.map((record) => record.relationId),
        attested: [...new Set(spans.flatMap((span) => span.attested || []))], exit: null,
      }];
      diagnostics.mergedUndatedSpans.push({ org: org.id, before: spans.length, after: 1 });
    }
    const first = [...org.intervals].sort((a, b) => a.start - b.start)[0];
    const last = [...org.intervals].sort((a, b) => a.end - b.end).at(-1);
    org.lifespan = lifespanEvidence(entityPoints);
    // 起点处“有记载”与“始设有证据”分别保留。
    for (const span of org.intervals) {
      span.startRecorded = span.startAttested;
      span.startAttested = span.startAttested && boundaryEvidence(entityPoints, span.start)
        .some(point => org.lifespan.startEvidenceIds.includes(point.id));
      span.endRecorded = span.endAttested;
      span.endAttested = span.endAttested && boundaryEvidence(entityPoints, span.end)
        .some(point => org.lifespan.endEvidenceIds.includes(point.id));
      span.lifespanUncertain = org.lifespan.uncertain;
    }
    org.startAttested = Boolean(first?.startAttested);
    org.endAttested = Boolean(last?.endAttested);
  }
  for (const staff of out.staff) {
    const matching = [...relations.values()].filter((relation) => relation.relationType === "编制隶属" && relation.source === staff.org && relation.target === staff.official);
    staff.evidenceRelationIds = matching.map((relation) => relation.id);
    staff.evidenceKeys = matching.map((relation) => relation.evidenceKey);
    for (const span of staff.intervals) {
      span.displaySpan = { start: span.start, end: span.end, basis: "snapshot", isHistoricalInterval: false };
      span.evidenceRelationIds = matching.filter((relation) => String(relation.staffQuota ?? "") === String(span.quota ?? "") && (relation.staffType || "") === (span.type || "")).map((relation) => relation.id);
    }
  }
  diagnostics.counts = { orgs: out.orgs.length, staff: out.staff.length, links: out.links.length, relationshipEvidence: relations.size,
    preservedCitations: Object.values(evidence.citations).reduce((n, values) => n + values.length, 0),
    ownAbolitionExits: out.orgs.reduce((n, org) => n + org.intervals.filter((span) => span.exit?.semanticKind === "abolish").length, 0),
  };
  out.meta.semantics = { version: 1, sourceEvidenceSha256: hash(evidence), note: "机构存废、关系记载与显示区间分开；未知日期未推定，所有关系类别附判定证据。", diagnostics };
  return adaptRelationData(out);
}

/**
 * 命令行入口：核验或重新生成静态三司沿革语义数据包。
 */
async function main() {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 1) {
    const key = process.argv[i];
    if (key === "--check") options.check = true;
    else if (["--input", "--core", "--entries-db", "--output"].includes(key)) options[key.slice(2)] = process.argv[++i];
    else throw new Error(`未知参数 ${key}`);
  }
  if (!options.input || !options.core || !options["entries-db"] || (!options.output && !options.check)) throw new Error("需要 --input、--core、--entries-db，以及 --output 临时文件或 --check");
  if (options.output && path.resolve(options.output) === path.resolve(options.input)) throw new Error("输出不得覆盖输入；先生成独立文件审核");
  const direct = JSON.parse(fs.readFileSync(options.input, "utf8"));
  let core;
  if (/^https?:/.test(options.core)) {
    const response = await fetch(options.core);
    if (!response.ok) throw new Error(`core HTTP ${response.status}`);
    core = await response.json();
  } else core = JSON.parse(fs.readFileSync(options.core, "utf8"));
  const evidence = readDatabaseEvidence(options["entries-db"], direct, core);
  const output = correctDirectData(direct, core, evidence);
  if (options.output && !options.check) fs.writeFileSync(options.output, JSON.stringify(output));
  console.log(JSON.stringify(output.meta.semantics.diagnostics, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
