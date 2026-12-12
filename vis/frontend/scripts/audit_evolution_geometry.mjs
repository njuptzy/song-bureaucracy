#!/usr/bin/env node
/**
 * 机构沿革全库几何审计脚本：
 * 批量对运行中服务返回的机构沿革载荷运行四层管线与几何不变量自检，统计每类违规与异常。
 *
 * 用法：
 *   node scripts/audit_evolution_geometry.mjs --fixtures   # 离线，全部编号、焦点与通道
 *   node scripts/audit_evolution_geometry.mjs --ids 5244,5257,2711 [--base http://127.0.0.1:8155]
 *   node scripts/audit_evolution_geometry.mjs --id-file /path/to/ids.txt [--limit 200] [--concurrency 6]
 */
import fs from "node:fs";
import {
  adaptRelationData, expandCollectiveLinks, inferLifecycleKinds, projectInstitutionScope, splitReassignedSegments,
} from "../src/institution_evolution/relation_graph.js";
import { trimUnattestedStarts, textWidth, isUndatedMember } from "../src/institution_evolution/model.js";
import { prepareTrackView } from "../src/institution_evolution/track_view/pipeline.js";
import { sceneToSvgString } from "../src/institution_evolution/track_view/scene.js";
import { cases, fixtureFor } from "./fixtures/evolution_rule_cases.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
  return acc;
}, []));

const base = args.base || "http://127.0.0.1:8155";
const width = Number(args.width || 1400);
const limit = Number(args.limit || 200);
const concurrency = Math.max(1, Number(args.concurrency || 6));

let ids = [];
if (args.ids) {
  ids = String(args.ids).split(",").map((s) => Number(s.trim())).filter(Boolean);
} else if (args["id-file"]) {
  ids = fs.readFileSync(args["id-file"], "utf8")
    .split(/\s+/)
    .map((s) => Number(s.trim()))
    .filter(Boolean);
}
if (limit > 0 && ids.length > limit) ids = ids.slice(0, limit);
const offline = Object.hasOwn(args, "fixtures");
if (offline && ids.length) throw Error("--fixtures 不与机构 ID 列表混用");
const jobs = offline
  ? cases.flatMap(example => example.roots.map(id => ({ id, example })))
  : ids.map(id => ({ id }));
if (!jobs.length) {
  console.error("请通过 --fixtures 使用离线样例，或通过 --ids / --id-file 提供机构 ID 列表");
  process.exit(1);
}

async function loadPrepared(id) {
  const resp = await fetch(`${base}/api/institution-evolution/${id}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const payload = await resp.json();
  let data = payload.data;
  const rootTitles = (data.meta?.case?.rootIdentityIds || data.roots || [])
    .map((rid) => data.orgs.find((o) => o.id === rid)?.title)
    .filter(Boolean);
  data = projectInstitutionScope(data);
  trimUnattestedStarts(data);
  const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, {})));
  data = { ...adapted, allLinks: data.allLinks || data.links, links: adapted.renderLinks };
  data = splitReassignedSegments(data, data.orgs.filter((org) => rootTitles.includes(org.title)).map((org) => org.id));
  return data;
}

const stats = {
  total: jobs.length,
  scenes: 0,
  operations: {},
  ok: 0,
  failed: 0,
  errors: 0,
  byType: {},
  samplesByType: {},
  errorSamples: [],
};

function recordIssue(type, detail) {
  stats.byType[type] = (stats.byType[type] || 0) + 1;
  if (!stats.samplesByType[type]) stats.samplesByType[type] = [];
  if (stats.samplesByType[type].length < 8) stats.samplesByType[type].push(detail);
}

let cursor = 0;
async function worker() {
  while (cursor < jobs.length) {
    const { id, example } = jobs[cursor++];
    try {
      const raw = example ? fixtureFor(example, id) : await loadPrepared(id);
      const title = raw.meta?.case?.title || raw.orgs.find((o) => o.scopeRole === "root")?.title || String(id);
      const rootIds = new Set(raw.meta?.case?.rootIdentityIds || raw.roots || []);
      const undated = raw.orgs.filter((org) => !rootIds.has(org.id) && isUndatedMember(org));
      let passed = true;
      for (const channel of ["duty", "staff", "both"]) {
        const view = prepareTrackView(raw, {
          width, plotLeft: 36, right: 24, channel, undatedList: undated, textWidth, footerGap: 24, HISTORY_H: 0,
        });
        stats.scenes++;
        const detail = { id, title, channel, case: example?.key };
        const issues = [...view.issues];
        const painted = new Set(Object.values(view.scene.layers).flat().flatMap(n =>
          JSON.parse(n.attrs["data-operation-keys"] || "[]")));
        const traced = new Set();
        for (const event of view.coverage) {
          const status = event.status;
          stats.operations[status] = (stats.operations[status] || 0) + event.operationIds.length;
          if (status === "visible" && !painted.has(event.key)) issues.push({type:"missing_glyph", key:event.key});
          if (status === "annotated") issues.push({type:"annotation_only", key:event.key});
          if (status === "visible" || (channel !== "both" && status === "filtered")) {
            for (const oid of event.operationIds) traced.add(oid);
          }
        }
        if (offline) for (const op of raw.atomicOperations) {
          if (!traced.has(op.id)) issues.push({type:"untraced_operation", operation:op.id});
        }
        const svg = sceneToSvgString(view.scene, { width: view.width, height: view.height, plotRight: view.plotRight });
        if (/NaN|Infinity|undefined/.test(svg)) issues.push({ type: "svg_nonfinite" });
        for (const iss of issues) recordIssue(iss.type, { ...detail, ...iss });
        if (issues.length) passed = false;
      }
      if (passed) stats.ok++;
      else stats.failed++;
    } catch (err) {
      stats.errors += 1;
      if (stats.errorSamples.length < 10) {
        stats.errorSamples.push({ id, case: example?.key, error: String(err?.message || err) });
      }
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
console.log(JSON.stringify(stats, null, 2));
if (stats.errors || stats.failed) process.exitCode = 1;
