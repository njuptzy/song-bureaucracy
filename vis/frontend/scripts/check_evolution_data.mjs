#!/usr/bin/env node
/**
 * 机构沿革绘前数据一致性命令行批量/单体检核工具（Pre-render Data Checker CLI）
 *
 * 与前端沿革页（evolution.html）共用同一套纯函数规则 `checkEvolutionData`，
 * 在渲染之前批量扫描单个或全部机构子图中的：
 * - R1: 终止性演化边与后续明确存续（preserve）实证冲突
 * - R2: 同刻上下级隶属内嵌与平级拆合流带双重编码
 * - R3: 隶属关系跨朝代 / 挂入非存续期上级（同名异体错链）
 * - R4: 瞬时演变关系首尾时间点脱节
 * - R5: 参与定年演变关系但缺失有效存续区间
 * - R6: 存续终点被旧截面提前截断（早于自身后续记载）
 * - R7: 同对机构相近时刻重复或互斥演变边
 * - R8: 同一存续段并列多个直属上级机构
 *
 * 用法：
 *   node vis/frontend/scripts/check_evolution_data.mjs --ids 1860,5244,1758 [--base http://127.0.0.1:8155] [--severity error] [--json out.json]
 */
import fs from "node:fs";
import {
  adaptRelationData, expandCollectiveLinks, inferLifecycleKinds, projectInstitutionScope, splitReassignedSegments,
} from "../src/institution_evolution/relation_graph.js";
import { trimUnattestedStarts } from "../src/institution_evolution/model.js";
import { checkEvolutionData } from "../src/institution_evolution/data_checker.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
  return acc;
}, []));

function prepareEvolutionData(payload) {
  let data = payload.data || payload.payload || payload;
  const rootTitles = (data.meta?.case?.rootIdentityIds || data.roots || []).map((rid) => data.orgs?.find((o) => o.id === rid)?.title).filter(Boolean);
  data = projectInstitutionScope(data);
  trimUnattestedStarts(data);
  const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, {})));
  data = { ...adapted, allLinks: data.allLinks || data.links, links: adapted.renderLinks };
  data = splitReassignedSegments(data, (data.orgs || []).filter((org) => rootTitles.includes(org.title)).map((org) => org.id));
  return data;
}

function roundMoment(val) {
  return Number.isFinite(Number(val)) ? Math.round(Number(val) * 100) / 100 : null;
}

function summarizeClusterTopology(data) {
  const orgs = (data?.orgs || []).slice(0, 40).map((org) => ({
    id: org.id,
    title: org.title || "",
    scopeRole: org.scopeRole || "",
    intervals: (org.intervals || []).map((iv) => ({
      start: roundMoment(iv.start),
      end: roundMoment(iv.end),
      startLabel: iv.startLabel || "",
      endLabel: iv.endLabel || "",
      parents: Array.isArray(iv.parents) ? iv.parents : [],
      parentTitles: Array.isArray(iv.parentTitles) ? iv.parentTitles : [],
      startEvidenceIds: Array.isArray(iv.startEvidenceIds) ? iv.startEvidenceIds : [],
      endEvidenceIds: Array.isArray(iv.endEvidenceIds) ? iv.endEvidenceIds : [],
      exit: iv.exit
        ? {
            kind: iv.exit.kind || iv.exit.semanticKind || "",
            to: Array.isArray(iv.exit.to)
              ? iv.exit.to.map((t) => ({ id: t.id, title: t.title || "" }))
              : [],
            evidenceIds: Array.isArray(iv.exit.evidenceIds) ? iv.exit.evidenceIds : [],
          }
        : null,
    })),
  }));
  const links = (data?.allLinks || data?.links || []).slice(0, 60).map((l) => ({
    id: l.id,
    kind: l.semanticKind || l.kind || "",
    subtypeLabel: l.subtypeLabel || "",
    time: l.time || "",
    moment: roundMoment(l.moment),
    source: l.source,
    sourceTitle: l.sourceTitle || "",
    sourceTpId: l.source_timepoint_id ?? l.sourceTpId ?? null,
    target: l.target,
    targetTitle: l.targetTitle || "",
    targetTpId: l.target_timepoint_id ?? l.targetTpId ?? null,
  }));
  return { orgs, links };
}

if (args.stdin) {
  const rawInput = fs.readFileSync(0, "utf8");
  const payload = JSON.parse(rawInput);
  const data = prepareEvolutionData(payload);
  const report = checkEvolutionData(data);
  const clusterTopology = summarizeClusterTopology(data);
  const out = JSON.stringify({ ...report, clusterTopology });
  process.stdout.write(out, () => {
    process.exit(0);
  });
  await new Promise(() => {});
}

const base = args.base || "http://127.0.0.1:8155";
const minSeverity = args.severity === "error" ? "error" : "all";
const ids = String(args.ids || "1860").split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0);

async function loadPreparedData(id) {
  const resp = await fetch(`${base}/api/institution-evolution/${id}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for entity ${id}`);
  const payload = await resp.json();
  return prepareEvolutionData(payload);
}

const results = [];
for (const id of ids) {
  const data = await loadPreparedData(id);
  const report = checkEvolutionData(data);
  const filteredItems = minSeverity === "error"
    ? report.items.filter((it) => it.severity === "error")
    : report.items;
  results.push({ ...report, items: filteredItems });
  console.log(`\n[${id}] ${report.rootTitle} — 共 ${report.summary.total} 项（冲突 ${report.summary.errors} / 待核 ${report.summary.warnings}）`);
  for (const it of filteredItems) {
    const tag = it.severity === "error" ? "冲突" : "待核";
    const relStr = it.relationIds.length ? ` R:[${it.relationIds.map((r) => `R${r}`).join(",")}]` : "";
    const tpStr = it.timepointIds.length ? ` T:[${it.timepointIds.slice(0, 4).map((t) => `T${t}`).join(",")}${it.timepointIds.length > 4 ? "…" : ""}]` : "";
    console.log(`  [${tag}] ${it.timeLabel} | ${it.ruleLabel} | ${it.title}${relStr}${tpStr}`);
  }
}

if (args.json && args.json !== "1") {
  fs.writeFileSync(args.json, JSON.stringify(results, null, 2), "utf8");
  console.log(`\nJSON 报告已写入 ${args.json}`);
}
