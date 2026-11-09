// 三司沿革 SplitStreams 版的数据模型：把层级树与逐时段在任情况整理成时序树，供排序与弯折最小化使用。
// 不涉及页面，可在 Node 中直接运行（见 temporal_tree.test.mjs 与页面脚本）。

import * as d3 from "d3";
import { START, END, EPS, COLLECTIVE_ALIASES, prepareBase, orgAt } from "./common.js";
import { TREE } from "./sansi_tree.js";
import { buildTemporalTree, minimizeCrossings, solveWiggles, stackStep, totalWiggle } from "../utils/temporal_tree.js";

// 嵌套管道式：上级不另占标题带，下级被上级四周的宽边（border）包住；同级之间只隔一道细缝（gap）；
// 无下级的带一律同厚（leaf）
const MIN_SLICE_YEARS = 0.5;
export const LAYOUT = { gap: 1, border: 5, groupGap: 1, slack: 0.15, maxSlack: 30, leaf: 10 };
// 三部（盐铁、度支、户部）次序是制度上的固定排列，不交给算法
const LOCKED_GROUPS = new Set(["三部"]);

export function buildSansiTemporal(data, { leaf, ...layout } = LAYOUT) {
  const model = prepareBase(data);
  const nodes = [];
  const walk = (spec, depth, parent) => {
    const item = { ...spec, id: nodes.length, depth, parent, group: spec.group || parent?.group };
    item.orgs = spec.titles.map((title) => model.orgByTitle.get(title)).filter(Boolean);
    nodes.push(item);
    item.children = spec.children.map((child) => walk(child, depth + 1, item));
    return item;
  };
  const root = walk(TREE, 0, null);
  const nodeByOrg = new Map(nodes.flatMap((item) => item.orgs.map((org) => [org.id, item])));
  const missing = data.orgs.filter((org) => !nodeByOrg.has(org.id)).map((org) => org.title);

  // 时段：任一机构设立或结束处切开
  const cuts = new Set([START, 1082.3846 + 0.3]);
  for (const item of nodes) for (const org of item.orgs) for (const interval of org.intervals) {
    cuts.add(interval.start);
    cuts.add(Math.min(interval.end, END));
  }
  const sorted = [...cuts].filter((moment) => moment >= START && moment <= END).sort((a, b) => a - b);
  // 相隔不足半年的变化合成一次转折：中间那几天、几个月的过渡态不单独画（核对过没有机构只存在于这些短段里），
  // 否则几十次转折挤在一起，每次只剩十来像素，带子只能陡上陡下
  const moments = [sorted[0]];
  for (const moment of sorted.slice(1, -1)) if (moment - moments.at(-1) >= MIN_SLICE_YEARS) moments.push(moment);
  if (sorted.at(-1) - moments.at(-1) < MIN_SLICE_YEARS && moments.length > 1) moments.pop();
  moments.push(sorted.at(-1));
  const slices = [];
  for (let index = 0; index + 1 < moments.length; index += 1) {
    const a = moments[index];
    const b = moments[index + 1];
    if (b - a > EPS) slices.push({ a, b, mid: (a + b) / 2 });
  }
  const hits = slices.map((slice) => new Map(nodes.map((item) => [item.id, orgAt(item.orgs, slice.mid)])));
  // 罢三司之后的空段不画
  while (slices.length && ![...hits.at(-1).values()].some(Boolean)) { slices.pop(); hits.pop(); }

  // 跨节点的前后关系（分合、改置）：接在关系发生时刻所在的切口上
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const links = [];
  for (const link of model.links) {
    // 接到最近的切口（短段合并后，关系时刻可能落在合并段之内）
    const step = d3.minIndex(slices.slice(0, -1), (slice) => Math.abs(slice.b - link.moment));
    if (step < 0 || Math.abs(slices[step].b - link.moment) > MIN_SLICE_YEARS + 0.1) continue;
    const sources = nodeByOrg.has(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = nodeByOrg.has(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = nodeByOrg.get(source);
      const b = nodeByOrg.get(target);
      if (a && b && a !== b) links.push({ source: a.id, target: b.id, step, link });
    }
  }

  const tt = buildTemporalTree({
    root,
    steps: slices.length,
    isActive: (item, s) => Boolean(hits[s].get(item.id)),
    headOf: (item, { active, hasChildren }) => (active && !hasChildren ? leaf : 0),
    links,
    ...layout,
  });
  return { model, nodes, root, nodeByOrg, slices, hits, links, tt, missing };
}

// 排序（交叉最少）+ 定位（弯折最少）。highs 为已加载的 HiGHS 实例；缺省时只排序、紧凑堆叠。
export function layoutSansiTemporal(temporal, highs, flexOptions = {}) {
  const { tt } = temporal;
  const tight = tt.steps.map((_, s) => stackStep(tt, s));
  const before = { wiggle: totalWiggle(tt, tight) };
  const crossing = minimizeCrossings(tt, { canReorder: (parent, group) => !(parent.id === temporal.root.id && LOCKED_GROUPS.has(group)) });
  const ordered = tt.steps.map((_, s) => stackStep(tt, s));
  const solved = highs ? solveWiggles(tt, highs, { flexible: true, ...flexOptions }) : { tops: ordered, status: "skipped" };
  return {
    tops: solved.tops,
    status: solved.status,
    stats: {
      crossingsBefore: crossing.initial,
      crossingsAfter: crossing.crossings,
      wiggleBefore: before.wiggle,
      wiggleOrdered: totalWiggle(tt, ordered),
      wiggleAfter: totalWiggle(tt, solved.tops),
    },
  };
}
