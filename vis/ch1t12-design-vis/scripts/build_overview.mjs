// 生成“宋代机构演变总览”的数据：用层级视图同一套年末截面引擎逐年计算全部机构的存续与上级，
// 再把机构自身与其下属官职的变动记载按年归到机构名下。
//
// 用法：node scripts/build_overview.mjs [core.json 路径或 URL] [输出路径]
// 默认读 http://127.0.0.1:8650/data/song-bureaucracy-core.json，写 public/data/overview.json。
//
// 行的组织只用数据里的上下级关系：每个机构挂在它存续年份里最常隶属的上级之下；
// 没有上级的机构作为顶层。不另设分组或分类。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterSongData } from "../src/utils/song_scope.js";
import { buildYearSnapshot } from "../src/utils/snapshot.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = process.argv[2] || "http://127.0.0.1:8650/data/song-bureaucracy-core.json";
const output = process.argv[3] || path.join(HERE, "../public/data/overview.json");

const START = 960;
const END = 1279;

// 变动类别：记载的 event_type -> 总览中的类别。普通记载（record）不计为变动。
const CATEGORY_OF = {
  establish: "set", restore: "set",
  abolish: "abolish",
  rename: "rename",
  split: "split", merge: "split", incorporate: "split", reorganize: "split",
  affiliation_change: "affil", duty_transfer: "affil",
  staffing_change: "staff",
};
// 时间类型：exact 精确年份；bounded 推定的时段（如“宋初”）；range 明确的起止范围；
// undated / unresolved 年代未明，不进入时间轴。
const UNDATED = new Set(["undated", "unresolved"]);

const raw = /^https?:/.test(source)
  ? await (await fetch(source)).json()
  : JSON.parse(fs.readFileSync(source, "utf8"));
const data = filterSongData(raw);
const entityById = new Map(data.entities.map((entity) => [entity.id, entity]));
const collective = new Set(data.collectiveEntityIds || []);
const isInstitution = (id) => entityById.get(id)?.type === "机构" && !collective.has(id);

// 逐年截面：机构存续、各年上级、官职当年所属机构。
const presentYears = new Map();      // 机构 id -> 存续年份
const parentYears = new Map();       // 机构 id -> Map(上级 id -> 年数)
const parentKeyByYear = new Map();   // 机构 id -> Map(年 -> 上级集合键)
const orgOfOfficialByYear = new Map(); // 官职 id -> Map(年 -> 机构 id[])
const bump = (map, key, inner, by = 1) => {
  if (!map.has(key)) map.set(key, new Map());
  const counts = map.get(key);
  counts.set(inner, (counts.get(inner) || 0) + by);
};
for (let year = START; year <= END; year += 1) {
  const snapshot = buildYearSnapshot(data, year);
  const parentsOf = new Map();
  for (const edge of snapshot.hierarchyEdges) {
    if (!isInstitution(edge.parent) || !isInstitution(edge.child)) continue;
    if (!parentsOf.has(edge.child)) parentsOf.set(edge.child, []);
    parentsOf.get(edge.child).push(edge.parent);
  }
  for (const id of snapshot.entityIds) {
    if (!isInstitution(id)) continue;
    if (!presentYears.has(id)) presentYears.set(id, []);
    presentYears.get(id).push(year);
    const parents = (parentsOf.get(id) || []).sort((a, b) => a - b);
    for (const parent of parents) bump(parentYears, id, parent);
    if (!parentKeyByYear.has(id)) parentKeyByYear.set(id, new Map());
    parentKeyByYear.get(id).set(year, parents.join(","));
  }
  for (const edge of snapshot.staffEdges) {
    if (!isInstitution(edge.org)) continue;
    if (!orgOfOfficialByYear.has(edge.official)) orgOfOfficialByYear.set(edge.official, new Map());
    const byYear = orgOfOfficialByYear.get(edge.official);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(edge.org);
  }
}

// 不进入任何截面的机构（只有年代未明的记载等）退回原始上下级关系取上级。
const rawParents = new Map();
for (const edge of data.hierarchyEdges) {
  if (!isInstitution(edge.parent) || !isInstitution(edge.child)) continue;
  bump(rawParents, edge.child, edge.parent);
}
const rawOrgsOfOfficial = new Map();
for (const edge of data.staffEdges) {
  if (!isInstitution(edge.org)) continue;
  if (!rawOrgsOfOfficial.has(edge.official)) rawOrgsOfOfficial.set(edge.official, []);
  rawOrgsOfOfficial.get(edge.official).push(edge.org);
}

const institutionIds = data.entities.filter((entity) => isInstitution(entity.id)).map((entity) => entity.id);
const pickParent = (counts) => {
  if (!counts?.size) return null;
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
};

// 行上级：最常隶属的上级；若会形成环，则该机构作为顶层。
const rowParent = new Map();
const createsCycle = (child, parent) => {
  for (let node = parent; node != null; node = rowParent.get(node)) {
    if (node === child) return true;
  }
  return false;
};
// 存续越久的机构越先定上级，环由存续较短的一方断开。
const byPresence = institutionIds.slice().sort((a, b) => (
  (presentYears.get(b)?.length || 0) - (presentYears.get(a)?.length || 0) || a - b
));
for (const id of byPresence) {
  const parent = pickParent(parentYears.get(id)) ?? pickParent(rawParents.get(id));
  rowParent.set(id, parent != null && parent !== id && !createsCycle(id, parent) ? parent : null);
}

// 存续年份压成区间。
const toIntervals = (years = []) => {
  const intervals = [];
  for (const year of years) {
    const last = intervals.at(-1);
    if (last && last[1] === year - 1) last[1] = year;
    else intervals.push([year, year]);
  }
  return intervals;
};

// 截面里上级发生变化（存续中换了上级、或由无上级变为有上级等）的年份。
const parentChangeYears = (id) => {
  const byYear = parentKeyByYear.get(id);
  if (!byYear) return [];
  const years = [];
  let previous = null;
  let previousYear = null;
  for (const [year, key] of byYear) {
    if (previous != null && previousYear === year - 1 && key !== previous) years.push(year);
    previous = key;
    previousYear = year;
  }
  return years;
};

// 变动记载：机构自身的记载归本行；官职的记载归它当年（或最近一年）所属的机构，类别记为编制。
const shortText = (text = "", limit = 70) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
const events = [];
const nearestOrgs = (official, year) => {
  const byYear = orgOfOfficialByYear.get(official);
  if (byYear?.size) {
    if (year != null && byYear.has(year)) return [...new Set(byYear.get(year))];
    const years = [...byYear.keys()];
    const target = year ?? years[0];
    const nearest = years.reduce((best, y) => (Math.abs(y - target) < Math.abs(best - target) ? y : best), years[0]);
    return [...new Set(byYear.get(nearest))];
  }
  const rawOrgs = rawOrgsOfOfficial.get(official);
  return rawOrgs?.length ? [Math.min(...rawOrgs)] : [];
};
const involved = new Set();
for (const [entityIdText, timepoints] of Object.entries(data.timepoints)) {
  const entityId = Number(entityIdText);
  const entity = entityById.get(entityId);
  if (!entity || collective.has(entityId)) continue;
  for (const timepoint of timepoints) {
    const category = CATEGORY_OF[timepoint.event_type];
    if (!category) continue;
    const undated = UNDATED.has(timepoint.time_type) || timepoint.year_start == null;
    const start = undated ? null : Math.max(START, Math.min(END, timepoint.year_start));
    const end = undated ? null : Math.max(start, Math.min(END, timepoint.year_end ?? timepoint.year_start));
    const base = {
      y0: start, y1: end,
      tt: undated ? "undated" : timepoint.time_type,
      tp: timepoint.id,
      src: entityId,
      et: timepoint.event_type,
      time: timepoint.time || timepoint.raw_time || "",
      text: shortText(timepoint.event || ""),
    };
    if (entity.type === "机构") {
      if (!isInstitution(entityId)) continue;
      events.push({ ...base, org: entityId, cat: category });
      involved.add(entityId);
    } else {
      for (const org of nearestOrgs(entityId, start)) {
        events.push({ ...base, org, cat: "staff" });
        involved.add(entityId);
      }
    }
  }
}

const institutions = institutionIds.map((id) => ({
  id,
  title: entityById.get(id).title,
  parent: rowParent.get(id),
  present: toIntervals(presentYears.get(id)),
  reparent: parentChangeYears(id),
}));
const names = Object.fromEntries([...involved].map((id) => [id, entityById.get(id).title]));

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({
  meta: {
    start: START,
    end: END,
    generatedAt: new Date().toISOString(),
    source: /^https?:/.test(source) ? source : path.basename(source),
    note: "行按最常隶属的上级组织；官职记载归入其当年所属机构，类别记为编制。",
  },
  institutions,
  events,
  names,
}));
const undatedCount = events.filter((event) => event.tt === "undated").length;
console.error(`机构 ${institutions.length}（顶层 ${institutions.filter((item) => item.parent == null).length}），`
  + `变动记载 ${events.length}（年代未明 ${undatedCount}），写入 ${output}`);
