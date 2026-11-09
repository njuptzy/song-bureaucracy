// 生成“三司机构沿革”图的数据：用层级视图同一套截面引擎逐时刻计算三司一系
// 的机构、隶属与编制，得到各机构、各编制的逐段存续区间，再附前后演变与原始记载。
//
// 用法：node scripts/build_sansi_evolution.mjs [core.json 路径或 URL] [输出路径]
// 默认读 http://127.0.0.1:8050/data/song-bureaucracy-core.json，写 public/data/sansi-evolution.json。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterSongData } from "../src/utils/song_scope.js";
import { buildMomentSnapshot, timepointMoment } from "../src/utils/snapshot.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = process.argv[2] || "http://127.0.0.1:8050/data/song-bureaucracy-core.json";
const output = process.argv[3] || path.join(HERE, "../public/data/sansi-evolution.json");

// 三司主线：三司与改名后的总计司、三部、左右计。其余机构凡某一时刻挂在它们之下即纳入。
// 换别的机构时由环境变量指定起点机构与时间范围（088d 的 build/engine.mjs 按机构配置设好再调本脚本）
const ROOT_TITLES = process.env.SANSI_ROOTS ? process.env.SANSI_ROOTS.split(",") : ["三司", "总计司", "盐铁", "度支", "户部", "左计司", "右计司"];
const [START, END] = process.env.SANSI_RANGE ? process.env.SANSI_RANGE.split(",").map(Number) : [960, 1083];

const raw = /^https?:/.test(source)
  ? await (await fetch(source)).json()
  : JSON.parse(fs.readFileSync(source, "utf8"));
const data = filterSongData(raw);
const entityById = new Map(data.entities.map((entity) => [entity.id, entity]));
const titleOf = (id) => entityById.get(id)?.title ?? String(id);
const roots = data.entities.filter((entity) => ROOT_TITLES.includes(entity.title) && entity.type === "机构").map((entity) => entity.id);
const collective = new Set(data.collectiveEntityIds || []);

// 候选实体：任意时期经上下级关系可达主线的机构及其编制官职，只用于挑选计算时刻。
const children = new Map();
for (const edge of data.hierarchyEdges) {
  if (!children.has(edge.parent)) children.set(edge.parent, new Set());
  children.get(edge.parent).add(edge.child);
}
const closure = new Set(roots);
for (const pending = [...roots]; pending.length;) {
  for (const child of children.get(pending.pop()) || []) {
    if (!closure.has(child)) { closure.add(child); pending.push(child); }
  }
}
for (const edge of data.evolutionEdges) {
  if (closure.has(edge.source) || closure.has(edge.target)) { closure.add(edge.source); closure.add(edge.target); }
}
const officials = new Set(data.staffEdges.filter((edge) => closure.has(edge.org)).map((edge) => edge.official));
const momentSet = new Set([START]);
for (const id of [...closure, ...officials]) {
  for (const timepoint of data.timepoints[String(id)] || []) {
    const moment = timepointMoment(timepoint);
    if (moment != null && moment >= START && moment < END) momentSet.add(moment);
  }
}
const moments = [...momentSet].sort((a, b) => a - b);
console.error(`候选机构 ${closure.size}，计算时刻 ${moments.length}`);

// 逐时刻截面。
const orgIntervals = new Map();   // id -> [{start, end, parents, exit}]
const staffIntervals = new Map(); // "org:official" -> [{start, end, quota, type}]
const openOrg = new Map();
const openStaff = new Map();
const staffKeyOf = (org, official) => `${org}:${official}`;
for (const moment of moments) {
  const snapshot = buildMomentSnapshot(data, moment);
  const parentsOf = new Map();
  for (const edge of snapshot.hierarchyEdges) {
    if (!parentsOf.has(edge.child)) parentsOf.set(edge.child, []);
    parentsOf.get(edge.child).push(edge.parent);
  }
  const family = new Set(roots.filter((id) => snapshot.entityIds.has(id)));
  for (let grew = true; grew;) {
    grew = false;
    for (const edge of snapshot.hierarchyEdges) {
      if (family.has(edge.parent) && !family.has(edge.child) && !collective.has(edge.child)) {
        family.add(edge.child);
        grew = true;
      }
    }
  }
  for (const id of family) {
    const parents = (parentsOf.get(id) || []).slice().sort((a, b) => a - b);
    const current = openOrg.get(id);
    if (current && String(current.parents) === String(parents)) continue;
    if (current) current.end = moment;
    const interval = { start: moment, end: null, parents, exit: null };
    if (!orgIntervals.has(id)) orgIntervals.set(id, []);
    orgIntervals.get(id).push(interval);
    openOrg.set(id, interval);
  }
  for (const [id, interval] of openOrg) {
    if (family.has(id)) continue;
    interval.end = moment;
    // 截面中仍在、只是不再挂在三司一系下的，记为移出，并记下新上级。
    interval.exit = snapshot.entityIds.has(id)
      ? { kind: "移出", to: (parentsOf.get(id) || []).slice().sort((a, b) => a - b) }
      : { kind: "撤", to: [] };
    openOrg.delete(id);
  }
  const staffNow = new Map();
  for (const edge of snapshot.staffEdges) {
    if (!family.has(edge.org)) continue;
    staffNow.set(staffKeyOf(edge.org, edge.official), {
      org: edge.org, official: edge.official,
      quota: edge.staff_quota ?? "", type: edge.staff_type || "",
    });
  }
  for (const [key, value] of staffNow) {
    const current = openStaff.get(key);
    if (current && current.quota === value.quota && current.type === value.type) continue;
    if (current) current.end = moment;
    const interval = { start: moment, end: null, quota: value.quota, type: value.type };
    if (!staffIntervals.has(key)) staffIntervals.set(key, []);
    staffIntervals.get(key).push(interval);
    openStaff.set(key, interval);
  }
  for (const [key, interval] of openStaff) {
    if (staffNow.has(key)) continue;
    interval.end = moment;
    openStaff.delete(key);
  }
}

// 时刻的文字标签：取该时刻生效记载中最短、非区间的时间写法。
const labelsByMoment = new Map();
for (const id of [...closure, ...officials]) {
  for (const timepoint of data.timepoints[String(id)] || []) {
    const moment = timepointMoment(timepoint);
    if (moment == null || !timepoint.time) continue;
    const key = moment.toFixed(6);
    if (!labelsByMoment.has(key)) labelsByMoment.set(key, new Set());
    labelsByMoment.get(key).add(timepoint.time.replace(/^北宋(?!初)/, ""));
  }
}
function momentLabel(moment) {
  if (moment == null) return null;
  const labels = [...(labelsByMoment.get(moment.toFixed(6)) || [])];
  const plain = labels.filter((label) => !label.includes("至") && !label.includes("（"));
  const pick = (plain.length ? plain : labels).sort((a, b) => a.length - b.length)[0];
  return pick || `${Math.floor(moment)}年`;
}

const familyIds = new Set(orgIntervals.keys());
const timepointById = new Map();
for (const [entityId, timepoints] of Object.entries(data.timepoints)) {
  for (const timepoint of timepoints) timepointById.set(timepoint.id, { ...timepoint, entity_id: Number(entityId) });
}

// 原始记载：core 数据不带引文，按机构从详情接口取，键为 T<时间点编号>。
const detailsOrigin = process.env.SANSI_DETAILS_ORIGIN
  || (/^https?:/.test(source) ? new URL(source).origin : "http://127.0.0.1:8050");
const quotesByTimepoint = new Map();
for (const id of familyIds) {
  try {
    const response = await fetch(`${detailsOrigin}/api/details/entity/${id}`);
    if (!response.ok) continue;
    const details = await response.json();
    for (const [key, list] of Object.entries(details.citations || {})) {
      const match = /^T(\d+)$/.exec(key);
      if (!match) continue;
      quotesByTimepoint.set(Number(match[1]), (list || []).map((item) => ({
        quotation: String(item.quotation || "").trim(), citation: item.citation || "",
      })).filter((item) => item.quotation));
    }
  } catch (error) {
    console.error(`取 ${titleOf(id)} 详情失败：${error.message}`);
  }
}

function eventsOf(id) {
  return (data.timepoints[String(id)] || [])
    .map((timepoint) => ({ timepoint, moment: timepointMoment(timepoint) }))
    .filter(({ moment }) => moment != null && moment >= START && moment < END)
    .map(({ timepoint, moment }) => ({
      id: timepoint.id, moment, time: timepoint.time, event: timepoint.event,
      month: timepoint.year_start === Math.floor(moment) ? timepoint.month ?? null : null,
      leap: Boolean(timepoint.is_leap_month), day: timepoint.day ?? null,
      type: timepoint.event_type, effect: timepoint.lifecycle_effect,
      quotes: (quotesByTimepoint.get(timepoint.id) || []).slice(0, 2),
    }))
    .sort((a, b) => a.moment - b.moment);
}

// 截面判为“撤”、但本机构在同一时刻有改隶记载（如弓弩院熙宁后改隶军器监，军器监在截面中
// 因无设立记载而不在场）：按改隶处理，去向取该时刻所挂的上级。
const timepointMomentById = new Map(Object.values(data.timepoints).flat()
  .map((timepoint) => [timepoint.id, timepointMoment(timepoint)]));
for (const [id, intervals] of orgIntervals) {
  const last = intervals.at(-1);
  if (last.exit?.kind !== "撤" || last.end == null) continue;
  const moved = (data.timepoints[String(id)] || []).some((timepoint) => timepoint.event_type === "affiliation_change"
    && Math.abs((timepointMoment(timepoint) ?? -1) - last.end) < 0.02);
  if (!moved) continue;
  const to = data.hierarchyEdges.filter((edge) => edge.child === id && !roots.includes(edge.parent)
    && edge.states.some((state) => Math.abs((timepointMomentById.get(state.object_timepoint_id) ?? -1) - last.end) < 0.02))
    .map((edge) => edge.parent);
  if (to.length) last.exit = { kind: "移出", to: [...new Set(to)].sort((a, b) => a - b) };
}

const orgs = [...orgIntervals].map(([id, intervals]) => ({
  id,
  title: titleOf(id),
  intervals: intervals.map((interval) => ({
    start: interval.start, end: interval.end ?? END,
    startLabel: momentLabel(interval.start), endLabel: momentLabel(interval.end),
    parents: interval.parents,
    parentTitles: interval.parents.map(titleOf),
    exit: interval.exit ? { kind: interval.exit.kind, to: interval.exit.to.map((to) => ({ id: to, title: titleOf(to) })) } : null,
  })),
  events: eventsOf(id),
}));

const staff = [...staffIntervals].map(([key, intervals]) => {
  const [org, official] = key.split(":").map(Number);
  return {
    org, official, title: titleOf(official),
    intervals: intervals.map((interval) => ({
      start: interval.start, end: interval.end ?? END,
      startLabel: momentLabel(interval.start), endLabel: momentLabel(interval.end),
      quota: interval.quota, type: interval.type,
    })),
  };
});

// 前后演变：至少一端在三司一系内、生效于本图时段的。
const links = [];
for (const edge of data.evolutionEdges) {
  if (!familyIds.has(edge.source) && !familyIds.has(edge.target)) continue;
  for (const state of edge.states || []) {
    const endpoints = [state.subject_timepoint_id, state.object_timepoint_id].map((id) => timepointById.get(id));
    const endpointMoments = endpoints.map((point) => (point ? timepointMoment(point) : null)).filter((moment) => moment != null);
    if (!endpointMoments.length) continue;
    const moment = Math.max(...endpointMoments);
    if (moment < START || moment >= END) continue;
    const target = endpoints[1];
    links.push({
      id: state.id, source: edge.source, target: edge.target,
      sourceTitle: titleOf(edge.source), targetTitle: titleOf(edge.target),
      moment, time: target?.time || endpoints[0]?.time || "", kind: target?.event_type || "",
      event: target?.event || "",
    });
  }
}

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({
  meta: {
    generated: new Date().toISOString().slice(0, 10),
    range: [START, END],
    note: "由 scripts/build_sansi_evolution.mjs 依截面引擎生成；moment = 年 + 年内位置，只载年份的记在该年年初。",
  },
  roots,
  orgs, staff, links,
  officials: Object.fromEntries([...new Set(staff.map((item) => item.official))].map((id) => [id, titleOf(id)])),
}));
console.error(`写出 ${output}：机构 ${orgs.length}，编制 ${staff.length}，演变 ${links.length}`);
