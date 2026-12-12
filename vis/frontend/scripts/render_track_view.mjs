#!/usr/bin/env node
/**
 * 机构沿革单体详图离线渲染：从运行中的服务读取载荷，按与页面完全相同的预处理与四层管线生成 SVG，
 * 供目视核对与全库几何自检使用。
 *
 * 用法：node scripts/render_track_view.mjs --ids 5244,5257 --out <dir> [--base http://127.0.0.1:8155] [--width 1400]
 */
import fs from "node:fs";
import path from "node:path";
import {
  adaptRelationData, expandCollectiveLinks, inferLifecycleKinds, projectInstitutionScope, splitReassignedSegments,
} from "../src/institution_evolution/relation_graph.js";
import { trimUnattestedStarts, textWidth, isUndatedMember } from "../src/institution_evolution/model.js";
import { prepareTrackView } from "../src/institution_evolution/track_view/pipeline.js";
import { sceneToSvgString } from "../src/institution_evolution/track_view/scene.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
  return acc;
}, []));
const base = args.base || "http://127.0.0.1:8155";
const out = args.out || ".";
const width = Number(args.width || 1400);
const channel = args.channel || "duty";
const xray = Boolean(args.xray && args.xray !== "0" && args.xray !== "false");
fs.mkdirSync(out, { recursive: true });

export async function loadPrepared(id) {
  const resp = await fetch(`${base}/api/institution-evolution/${id}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const payload = await resp.json();
  let data = payload.data;
  const rootTitles = (data.meta?.case?.rootIdentityIds || data.roots || []).map((rid) => data.orgs.find((o) => o.id === rid)?.title).filter(Boolean);
  data = projectInstitutionScope(data);
  trimUnattestedStarts(data);
  const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, {})));
  data = { ...adapted, allLinks: data.allLinks || data.links, links: adapted.renderLinks };
  data = splitReassignedSegments(data, data.orgs.filter((org) => rootTitles.includes(org.title)).map((org) => org.id));
  return data;
}

for (const id of String(args.ids || "").split(",").map(Number).filter(Boolean)) {
  const raw = await loadPrepared(id);
  const rootIds = new Set(raw.meta?.case?.rootIdentityIds || raw.roots || []);
  const undated = raw.orgs.filter((org) => !rootIds.has(org.id) && isUndatedMember(org));
  const view = prepareTrackView(raw, {
    width, plotLeft: 36, right: 24, channel, undatedList: undated, textWidth, footerGap: 24, HISTORY_H: 0, xray,
  });
  const renderW = view.width ?? width;
  const svg = sceneToSvgString(view.scene, { width: renderW, height: view.height, plotRight: view.plotRight });
  const suffix = xray ? "_xray" : "";
  const file = path.join(out, `track_${id}_${channel}${suffix}.svg`);
  fs.writeFileSync(file, svg);
  console.log(JSON.stringify({ id, file, width: renderW, height: view.height, lineages: view.tm.lineages.size, transitions: view.tm.transitions.length, issues: view.issues }));
}
