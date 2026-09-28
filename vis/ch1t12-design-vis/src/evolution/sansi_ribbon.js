// 宋代三司机构设置沿革图（色带版）：按“研究生院机构设置沿革”图的形式。
// 一条色带一个机构，色带之间留空；三层变化各有位置：
//   第一层 机构自身——色带本身（换名、断开、终止），带下 ▲ 注记；
//   第二层 下属机构——自三司分叉出的各条色带，及色带内部的细带（下级），下级后设时自带内分出；
//   第三层 官职编制——三司带内的长官、副贰细条，各机构带下 ◆ 注记编制增减。
// 取舍：三部勾院、三部凭由司本隶各部，为让分合直接汇成一股，各与合并后的三司直属机构编成一条辫带。
// 三司直属诸司、所领库务不再合成组带：每个都是一条单独的机构色带，直接叠在三司色块上。

import * as d3 from "d3";
import "./sansi_evolution.css";
import {
  START, END, LEFT, EPS, GOLD, STRIP_FILL, PHASES, MILESTONES, CARDS, STRIPS, COLLECTIVE_ALIASES,
  escapeHtml, textWidth, shortDate, unionIntervals, buildTimeScale, prepareBase, orgAt, exitText,
  bandHtml, stripHtml, showTooltip, hideTooltip, openDrawer, bindPageControls,
} from "./common.js";

const COLOR = {
  trunk: "#6c1a15",
  institution: "#8a2a21",
  braid: "#a8402f",       // 辫带各股：叠在三司深色上，比一般色带略亮以便看清分合
  successor: "#a24a3e",   // 同一色带内的改置（左计司、右计司）
  group: "#94463a",
  member: "rgba(255, 236, 226, 0.26)",
  memberDeep: "rgba(255, 236, 226, 0.16)",
  link: "rgba(255, 228, 214, 0.6)",
  flow: "rgba(255, 232, 220, 0.34)",      // 带内并入的水流
  strip: "rgba(255, 226, 214, 0.2)",      // 带内细带（下级机构），叠在色带上显得略浅
  staff: GOLD,
};
const ROW = 10;         // 带内一行
const STRAND = 11;      // 辫带一股的厚度
const STRAND_GAP = 6;   // 辫带分开时股间的空
const STRIPE = 8.6;     // 带内细带厚（一条细带即一个下级机构）
// 三司是一整块：所属各带直接叠在三司色里，带与带之间只留一道细缝；各带的注记写在带内底部
const SEAM = 2;
const NOTE_H = 12 * 2 + 3;  // 两行注记（NOTE_LINE）
const NOTE_INK = { self: "#f7e9df", selfDate: "#f2c39c", staff: "#f0d6a8", staffDate: "#e9b35f" };
// 字号分层：一级（三司）> 二级（直属机构、三部）> 三级（带内下级）
const STAFF_ROW = 9;     // 各机构带内编制细带的一行
const STAFF_STRIPE = 7.6;
const STAFF_FILL = { ...STRIP_FILL, 属官: "#e2bd8e" };
// 三部使、副使等已移到各部自己的色带内，三司带只留三司本身的长官、副贰
const TRUNK_ONLY = new Set(["三司", "总计司"]);
const FONT = { level1: 26, level2: 15, group: 12, braidMerged: 12, braid: 9, level3: 8 };
const NOTE_LINE = 12;

// items：带内成员。rows 指定所占行（[起, 止]，合并者跨多行）；不指定的自动排行。
const BANDS = [
  { key: "三司", lanes: ["三司", "总计司"], trunk: true },
  { key: "盐铁", lanes: ["盐铁", "左计司"], items: [] },
  { key: "度支", lanes: ["度支"], items: [["发运案", [0, 0]], ["百官案", [1, 1]], ["药蜜库", [2, 2]], ["骑案", [3, 3]], ["斛斗案", [4, 4]]] },
  {
    // 咸平四年并案：前身与并成的案同行或相邻，使并入就在带内汇合
    key: "户部", lanes: ["户部", "右计司"], items: [
      ["夏税案", [0, 0]], ["两税案", [0, 0]], ["秋税案", [1, 1]],
      ["东上供案", [2, 2]], ["上供案", [2, 2]], ["西上供案", [3, 3]],
      ["修造案", [4, 4]], ["竹木案", [5, 5]],
      ["曲案", [6, 6]],
      ["衣粮案", [7, 7]], ["仓案", [8, 8]],
      // 衣料案：辞典另立一条，无纪年，不在二十四案与户部五案之列；放在最下并以虚线标“时间未载”
      ["衣料案", [9, 9]],
    ],
  },
  // 勾院：三部勾院本隶各部，为让分合直接汇成一股，三股相邻编成一条辫带（盐铁、户部相邻，因 972 年二院先合）；
  // 合并时三股靠拢贴成一条粗带（三司直属的盐铁户部勾院、三司勾院、三司都勾院），分开时再张开。
  {
    // 每股拆成上下两半（半股），使总计司时期户部勾院能一半并入左计、一半并入右计，三股匀成两股
    key: "勾院", braid: 6, strand: STRAND / 2, unit: 2, items: [
      ["三司盐铁勾院", [0, 1]], ["三司户部勾院", [2, 3]], ["三司度支勾院", [4, 5]],
      ["左计勾院", [0, 2]], ["右计勾院", [3, 5]],
      ["盐铁、户部勾院", [0, 3]], ["三司勾院", [0, 5]], ["三司都勾院", [0, 5]],
    ],
  },
  { key: "开拆司", lanes: ["三司开拆司"], items: [["发放司"], ["勾凿司"], ["催驱司"], ["受事司"], ["帐籍司"]] },
  // 凭由、理欠：三部凭由司 991 年汇为三司都凭由司；996 年与征欠司并为三司都理欠、凭由司，
  // 此后同一机构 1022 年避讳改名蠲纳司、1025 年改名三司都理欠司（校订 747213bc）
  {
    key: "凭由", braid: 4, items: [
      ["盐铁凭由司", [0, 0]], ["度支凭由司", [1, 1]], ["户部凭由司", [2, 2]],
      ["三司都凭由司", [0, 2]], ["征欠司", [3, 3]],
      ["三司都理欠、凭由司", [0, 3]], ["蠲纳司", [0, 3]], ["三司都理欠司", [0, 3]],
    ],
  },
  { key: "都磨勘司", lanes: ["三司都磨勘司"], items: [["主辖支收司"], ["拘收司"]] },
  { key: "帐司", lanes: ["提举三司帐司、勾院磨勘司"], items: [["印司"], ["知杂司"]] },
  { key: "市易", lanes: ["都提举市易司"], items: [["诸路州军市易务"], ["在京市易东务上界"], ["抵当所"]] },
  {
    key: "诸司", label: "直属诸司", items: [
      ["三司衙司"], ["三司使厅"], ["三司推勘院"], ["课利司"], ["行在三司"], ["金耀门书库"], ["三司河渠司"],
      ["勾簿司"], ["三司承受御宝凭由司"],
    ],
  },
  {
    key: "库务", label: "所领库务", items: [
      ["左藏库"], ["左藏钱库"], ["左藏金银库"], ["左藏丝绵库"], ["左藏生色匹帛、杂色匹帛库"], ["左藏南库"], ["左藏北库"],
      // 马、步军粮料院：太平兴国八年合为马步军粮料院（占两行即两带并成一条），端拱后复分
      ["粮料院", [6, 6]], ["马军粮料院", [6, 6]], ["马步军粮料院", [6, 7]], ["步军粮料院", [7, 7]],
      ["东、西八作司"], ["东八作司"], ["西八作司"], ["祗候库"], ["布库"], ["在京斗秤务"], ["西染院"], ["作坊物料库"],
      ["京西河洛抽税竹木务"], ["事材场"], ["东西退材场"], ["东水碾磨务"], ["西水碾磨务"], ["大通门水磨务"], ["弓弩院"],
    ],
  },
];

const SELF_TYPES = new Set(["establish", "abolish", "rename", "restore", "merge", "split", "duty_transfer", "reorganize", "incorporate"]);

const svg = d3.select("#chart");

// ── 布局
function layout(model, x) {
  const bands = [];
  const itemByOrg = new Map();
  let y = 104;
  const stripLanes = buildStrips(model);
  for (const spec of BANDS) {
    const lanes = (spec.lanes || []).map((title) => model.orgByTitle.get(title)).filter(Boolean);
    const band = { ...spec, lanes, items: [] };
    // 带内成员排行：先放指定行的，再把其余的按时间与名称宽度自动排
    const rows = [];
    const reserve = (row, extent) => { (rows[row] ||= []).push(extent); };
    const extentOf = (org) => org.intervals.map((interval) => {
      const x0 = x(interval.start);
      return [x0 - 2, Math.max(x(interval.end), x0 + textWidth(org.title, 7.5) + 8) + 4];
    });
    for (const [title, fixed] of spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || !fixed) continue;
      const item = { org, row0: fixed[0], row1: fixed[1] };
      for (let row = fixed[0]; row <= fixed[1]; row += 1) extentOf(org).forEach((extent) => reserve(row, extent));
      band.items.push(item);
    }
    for (const [title, fixed] of spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || fixed) continue;
      const extents = extentOf(org);
      let row = 0;
      while ((rows[row] || []).some(([a, b]) => extents.some(([c, d]) => c < b && d > a))) row += 1;
      extents.forEach((extent) => reserve(row, extent));
      band.items.push({ org, row0: row, row1: row });
    }
    const rowCount = spec.braid ? 0 : rows.length;
    band.titleH = spec.braid ? 0 : spec.trunk ? 34 : spec.lanes ? 20 : 11;
    band.staffLanes = spec.trunk || !lanes.length ? null : buildStaffLanes(model, lanes);
    band.stripH = spec.trunk ? d3.sum(stripLanes, (lane) => lane.rows * 10.5) + 4
      : band.staffLanes?.length ? d3.sum(band.staffLanes, (lane) => lane.rows) * STAFF_ROW + 3 : 0;
    band.y = y;
    band.rowsTop = y + band.titleH + band.stripH;
    band.strand = spec.strand || STRAND;
    band.unit = spec.unit || 1;
    band.h = spec.braid ? spec.braid * band.strand + (spec.braid / band.unit - 1) * STRAND_GAP
      : band.titleH + band.stripH + rowCount * ROW + (rowCount ? 3 : 0);
    band.noteTop = y + band.h + 1;
    band.fullH = band.h + NOTE_H + 1;
    band.stripLanes = spec.trunk ? stripLanes : null;
    for (const item of band.items) {
      item.band = band;
      if (spec.braid) {
        item.y = band.y + item.row0 * band.strand;
        item.h = (item.row1 - item.row0 + 1) * band.strand;
      } else {
        item.y = band.rowsTop + item.row0 * ROW + 0.8;
        item.h = (item.row1 - item.row0) * ROW + STRIPE;
      }
      itemByOrg.set(item.org.id, item);
    }
    const memberOrgs = band.items.map((item) => item.org);
    band.spans = unionIntervals((lanes.length ? lanes : memberOrgs).flatMap((org) => org.intervals));
    bands.push(band);
    y = band.y + band.fullH + SEAM;
  }
  const laneBand = new Map(bands.flatMap((band) => band.lanes.map((org) => [org.id, band])));
  return { bands, itemByOrg, laneBand, bottom: y };
}

// 编制细带上的员额：逐段合计在任各官的员额（权、权发遣等无定员的不计），员额变了另起一段
function quotaRuns(segment) {
  const numeric = segment.parts.filter((part) => /^\d+$/.test(String(part.quota)));
  if (!numeric.length) return [];
  const cuts = [...new Set([segment.start, ...segment.parts.flatMap((part) => [part.start, part.end])])]
    .filter((moment) => moment >= segment.start - EPS && moment < segment.end - EPS).sort((a, b) => a - b);
  const runs = [];
  for (const moment of cuts) {
    const covering = numeric.filter((part) => part.start <= moment + EPS && moment < part.end - EPS);
    const quota = covering.length ? d3.sum(covering, (part) => Number(part.quota)) : null;
    if (runs.length && runs.at(-1).quota === quota) continue;
    runs.push({ start: moment, quota });
  }
  return runs;
}

// 细带名称与员额：首段写“名称 N员”，员额变化处再写“N员”
function drawStaffLabels(layer, segment, x, y, size, clipEnd) {
  const runs = quotaRuns(segment);
  const x0 = x(segment.start);
  const x1 = clipEnd;
  // 首段员额：细带起点的员额；起点无定员而紧接着就有的（如权副使在前、副使稍后），也写在名称后
  const firstKnown = runs.find((run) => run.quota != null);
  const first = firstKnown && x(firstKnown.start) < x0 + textWidth(`${segment.name} 00员`, size) + 10 ? firstKnown : null;
  const head = first?.quota != null ? `${segment.name} ${first.quota}员` : segment.name;
  const headEnd = x0 + 3 + textWidth(head, size);
  if (x1 - x0 > textWidth(head, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(head);
  } else if (x1 - x0 > textWidth(segment.name, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(segment.name);
  }
  let lastEnd = headEnd;
  runs.forEach((run, index) => {
    if (run === first || run.start < (first?.start ?? -Infinity)) return;
    if (run.quota == null) return;
    const px = x(run.start);
    const text = `${run.quota}员`;
    const next = runs[index + 1] ? x(runs[index + 1].start) : x1;
    if (px < lastEnd + 4 || next - px < textWidth(text, size) + 6) return;
    layer.append("line").attr("x1", px).attr("x2", px).attr("y1", y - size * 0.9).attr("y2", y + size * 0.25)
      .attr("stroke", "#fff").attr("stroke-opacity", 0.8).attr("stroke-width", 0.8);
    layer.append("text").attr("class", "band-label").attr("x", px + 3).attr("y", y).attr("font-size", size).text(text);
    lastEnd = px + 3 + textWidth(text, size);
  });
}

// 各机构自身的编制：按长官、副贰、属官分行，同名（含权、权发遣）并为一条细带
function staffRole(name) {
  if (/副使|^同/.test(name)) return "副贰";
  if (/使$|^都?提举|^判/.test(name)) return "长官";
  return "属官";
}

function buildStaffLanes(model, orgs) {
  const groups = new Map();
  for (const org of orgs) {
    for (const item of model.staffByOrg.get(org.id) || []) {
      // 权、权发遣与正官并为一条；名称去掉本机构名（“、”不计），剩不下两字的保留全称
      const full = item.title.replace(/^(权发遣|权)/, "").replace(/公事$/, "").replace(/、/g, "");
      const short = full.replace(org.title.replace(/、/g, ""), "").replace(/三司/g, "");
      // 如“权发遣三司户部公事”：去掉权发遣后只剩机构名，实为代行本部长官
      const acting = !short && /^权发遣/.test(item.title) && staffRole(full) === "属官";
      const name = acting ? item.title.replace(/公事$/, "").replace(/三司/g, "") : short.length < 2 ? full : short;
      const role = acting ? "长官" : staffRole(full);
      const key = `${role}|${name}`;
      if (!groups.has(key)) groups.set(key, { role, name, intervals: [] });
      for (const interval of item.intervals) groups.get(key).intervals.push({ ...interval, orgTitle: org.title, officialTitle: item.title });
    }
  }
  const lanes = [];
  for (const role of ["长官", "副贰", "属官"]) {
    const segments = [...groups.values()].filter((group) => group.role === role)
      .flatMap((group) => unionIntervals(group.intervals).map((merged) => ({ ...merged, name: group.name, strip: `${orgs[0].title}·${role}` })));
    if (!segments.length) continue;
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start || b.end - a.end)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: role, rows: rows.length, segments });
  }
  return lanes;
}

function buildStrips(model) {
  const lanes = [];
  for (const strip of STRIPS) {
    const segments = [];
    for (const group of strip.groups) {
      if (!group.members.every(([orgTitle]) => TRUNK_ONLY.has(orgTitle))) continue;
      const intervals = [];
      for (const [orgTitle, officialTitle] of group.members) {
        const org = model.orgByTitle.get(orgTitle);
        const item = (model.staffByOrg.get(org?.id) || []).find((staff) => staff.title === officialTitle);
        for (const interval of item?.intervals || []) intervals.push({ ...interval, orgTitle, officialTitle });
      }
      for (const merged of unionIntervals(intervals)) segments.push({ ...merged, name: group.name, strip: strip.label });
    }
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: strip.label, rows: rows.length, segments });
  }
  return lanes;
}

// 编制变化的简称：去掉“三司”与本机构名前缀
function staffShortName(title, orgTitle) {
  return title.replace(/^三司/, "").replace(orgTitle, "") || title;
}

function staffChanges(model, org) {
  const boundaries = new Set(org.intervals.flatMap((interval) => [interval.start.toFixed(4), interval.end.toFixed(4)]));
  const byMoment = new Map();
  for (const item of model.staffByOrg.get(org.id) || []) {
    item.intervals.forEach((interval, index) => {
      const previous = item.intervals[index - 1];
      const joined = previous && Math.abs(previous.end - interval.start) < EPS;
      const push = (moment, text) => {
        if (moment >= END - 0.5 || boundaries.has(moment.toFixed(4))) return;
        const key = moment.toFixed(4);
        if (!byMoment.has(key)) byMoment.set(key, { moment, parts: [] });
        byMoment.get(key).parts.push(text);
      };
      const name = staffShortName(item.title, org.title);
      if (joined) {
        if (previous.quota !== interval.quota && interval.quota !== "" && previous.quota !== "") push(interval.start, `${name}${previous.quota}→${interval.quota}员`);
      } else push(interval.start, `置${name}`);
      const next = item.intervals[index + 1];
      if (!next || Math.abs(next.start - interval.end) > EPS) push(interval.end, `罢${name}`);
    });
  }
  return [...byMoment.values()].sort((a, b) => a.moment - b.moment);
}

// ── 绘制
function render(raw) {
  const model = prepareBase(raw);
  // 按窗口宽度排版，整张图不超出屏幕左右
  const width = Math.max(1100, Math.floor(document.getElementById("chart-scroll").clientWidth));
  const right = 150;
  const { x, invert } = buildTimeScale(model, width, right);
  const { bands, itemByOrg, laneBand, bottom } = layout(model, x);
  const axisY = bottom + 150;
  const height = axisY + 96;
  svg.attr("width", width).attr("height", height).attr("viewBox", `0 0 ${width} ${height}`);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill-r").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#d6a35c");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#c8924a");
  // 辫带新股起头：自纸色渐入色带色（盖在股的起头一段上）
  const braidFade = defs.append("linearGradient").attr("id", "braid-fade-in").attr("x1", 0).attr("x2", 1);
  braidFade.append("stop").attr("offset", 0).attr("stop-color", COLOR.trunk).attr("stop-opacity", 1);
  braidFade.append("stop").attr("offset", 1).attr("stop-color", COLOR.trunk).attr("stop-opacity", 0);
  for (const [id, from, to] of [["strip-fade-in", 0, 1], ["strip-fade-out", 1, 0]]) {
    const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
    gradient.append("stop").attr("offset", 0).attr("stop-color", "#ffe2d6").attr("stop-opacity", 0.2 * from);
    gradient.append("stop").attr("offset", 1).attr("stop-color", "#ffe2d6").attr("stop-opacity", 0.2 * to);
  }
  const hatch = defs.append("pattern").attr("id", "dual-parent-r").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2).attr("height", 6).attr("fill", GOLD).attr("opacity", 0.9);

  const root = svg.append("g");
  const gridLayer = root.append("g");
  const branchLayer = root.append("g");
  const bandLayer = root.append("g");
  const itemLayer = root.append("g");
  const linkLayer = root.append("g").style("pointer-events", "none");
  const textLayer = root.append("g").style("pointer-events", "none");
  const overlay = root.append("g").style("pointer-events", "none");

  // 分期表头
  const phaseTop = 20;
  const phaseH = 58;
  PHASES.forEach((phase, index) => {
    const x0 = x(phase.from);
    const x1 = x(phase.to);
    const width = x1 - x0;
    gridLayer.append("rect").attr("x", x0).attr("y", phaseTop).attr("width", Math.max(1, width)).attr("height", phaseH)
      .attr("fill", "url(#phase-fill-r)").attr("opacity", index % 2 ? 0.86 : 1);
    if (width > textWidth(phase.name, 22) + 20) {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 30)
        .attr("text-anchor", "middle").attr("font-size", 22).attr("letter-spacing", 4).text(phase.name);
      if (phase.sub && width > textWidth(phase.sub, 11) + 16) {
        gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 48)
          .attr("text-anchor", "middle").attr("font-size", 11).text(phase.sub);
      }
    } else {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 8)
        .attr("font-size", Math.min(10, Math.max(8, width - 6))).attr("writing-mode", "vertical-rl").text(phase.name);
    }
    if (index > 0) {
      gridLayer.append("line").attr("x1", x0).attr("x2", x0).attr("y1", phaseTop).attr("y2", axisY)
        .attr("stroke", GOLD).attr("stroke-dasharray", "2 4").attr("opacity", 0.6);
    }
  });
  const lastPhase = PHASES.at(-1);
  gridLayer.append("rect").attr("x", x(lastPhase.to)).attr("y", phaseTop).attr("width", x(END) - x(lastPhase.to))
    .attr("height", phaseH).attr("fill", "#a8864f");

  const trunk = bands[0];
  const titleSpans = new Map();

  // ── 三司整块：三司色铺满自三司带到最后一条所属色带，各带直接叠在上面（某机构尚未设立或已撤的时段露出三司色）
  {
    const last = bands.at(-1);
    const x0 = x(START);
    const x1 = x(1082.3846);
    branchLayer.append("rect").attr("x", x0).attr("y", trunk.y).attr("width", x1 - x0).attr("height", last.y + last.fullH - trunk.y)
      .attr("rx", 4).attr("fill", COLOR.trunk);
  }

  // ── 后设的色带在设立年份渐显出现
  for (const band of bands.slice(1)) {
    const start = band.spans[0]?.start ?? START;
    if (start > START + 0.5) {
      const px = x(start);
      const color = band.lanes.length ? COLOR.institution : COLOR.group;
      const id = `band-fade-in-${band.key}`;
      const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
      gradient.append("stop").attr("offset", 0).attr("stop-color", color).attr("stop-opacity", 0);
      gradient.append("stop").attr("offset", 1).attr("stop-color", color).attr("stop-opacity", 0.9);
      branchLayer.append("rect").attr("x", px - 36).attr("y", band.y).attr("width", 36).attr("height", band.fullH).attr("fill", `url(#${id})`);
    }
  }

  // ── 色带本体（第一层：机构自身）
  const bandFill = (band, org) => band.trunk ? COLOR.trunk
    : !band.lanes.length ? COLOR.group
      : org && band.lanes.indexOf(org) > 0 ? COLOR.successor : COLOR.institution;
  for (const band of bands) {
    const sources = band.lanes.length ? band.lanes : null;
    if (sources) {
      for (const org of sources) {
        org.intervals.forEach((interval, index) => {
          const previous = org.intervals[index - 1];
          const x0 = x(interval.start);
          const x1 = Math.max(x0 + 2, x(interval.end));
          const g = bandLayer.append("g").attr("class", "band").datum({ org, band });
          const fill = bandFill(band, org);
          let paint = fill;
          if (interval.exit?.kind === "移出") {
            const id = `fade-r-${org.id}-${index}`;
            const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
            gradient.append("stop").attr("offset", Math.max(0, 1 - 40 / Math.max(1, x1 - x0))).attr("stop-color", fill);
            gradient.append("stop").attr("offset", 1).attr("stop-color", fill).attr("stop-opacity", 0.05);
            paint = `url(#${id})`;
          }
          g.append("rect").attr("x", x0).attr("y", band.y).attr("width", x1 - x0).attr("height", band.fullH)
            .attr("rx", 3).attr("fill", paint);
          if (interval.parents.length > 1) {
            g.append("rect").attr("x", x0).attr("y", band.y).attr("width", x1 - x0).attr("height", band.titleH)
              .attr("fill", "url(#dual-parent-r)").attr("opacity", 0.5);
          }
          const continues = previous && Math.abs(previous.end - interval.start) < EPS;
          if (!continues) drawBandTitle(band, org.title, x0, x1);
        });
      }
    } else if (band.braid) {
      drawBraid(band);
    }
    // 直属诸司、所领库务：没有带底，各机构直接是三司色块上的一条条机构色带
  }

  // 辫带：逐时段按在任机构把各股排开或贴拢，股的上下边缘平滑弯曲——分合即色带本身的汇与分。
  function drawBraid(band) {
    const cuts = new Set();
    for (const item of band.items) for (const interval of item.org.intervals) { cuts.add(interval.start); cuts.add(interval.end); }
    const moments = [...cuts].sort((a, b) => a - b);
    const segments = [];
    for (let index = 0; index + 1 < moments.length; index += 1) {
      const a = moments[index];
      const b = moments[index + 1];
      if (b - a < EPS) continue;
      const mid = (a + b) / 2;
      const groups = band.items.filter((item) => orgAt([item.org], mid)).sort((p, q) => p.row0 - q.row0);
      // 每股有固定的原位；合并的一组以所占各股原位的中线为中心贴拢。别的股出现或消失，已有的股不动。
      const strand = band.strand;
      const base = (slot) => band.y + slot * strand + Math.floor(slot / band.unit) * STRAND_GAP + strand / 2;
      const slots = new Map();
      for (const item of groups) {
        const count = item.row1 - item.row0 + 1;
        const center = d3.mean(d3.range(item.row0, item.row1 + 1), base);
        let cursor = center - (count * strand) / 2;
        for (let slot = item.row0; slot <= item.row1; slot += 1) {
          slots.set(slot, { y0: cursor, y1: cursor + strand, item, last: slot === item.row1 });
          cursor += strand;
        }
      }
      segments.push({ a, b, slots, groups });
    }
    // 前后两段之间只隔几天或半月的空档（如三部勾院“十月”止、左右计勾院“十月十六日”起），
    // 沿用前一段的形态让色带连着流过去，不画成断开。
    const SHORT_GAP = 0.05;
    for (let index = 1; index + 1 < segments.length; index += 1) {
      const segment = segments[index];
      if (segment.b - segment.a >= SHORT_GAP) continue;
      const previous = segments[index - 1];
      const next = segments[index + 1];
      const bridged = [...previous.slots.keys()].some((slot) => !segment.slots.has(slot) && next.slots.has(slot));
      const empty = !segment.groups.length && previous.groups.length && next.groups.length;
      if (bridged || empty) {
        segment.slots = new Map(previous.slots);
        segment.groups = previous.groups;
      }
    }
    const area = d3.area().x((point) => point[0]).y0((point) => point[1]).y1((point) => point[2]).curve(d3.curveMonotoneX);
    const fadeIns = [];
    for (let slot = 0; slot < band.braid; slot += 1) {
      // 在任的连续各段画成一片，股间分合处平滑弯曲；不在任处断开，新出现的一股起头渐显（不从尖长出）
      if (!segments.some((segment) => segment.slots.has(slot))) continue;
      const points = [];
      segments.forEach((segment, index) => {
        const pos = segment.slots.get(slot);
        const xa = x(segment.a);
        const xb = x(segment.b);
        if (!pos) { points.push([xa, 0, 0, false]); return; }
        const before = segments[index - 1]?.slots.has(slot);
        const after = segments[index + 1]?.slots.has(slot);
        const ease = Math.min(18, (xb - xa) / 2.5);
        const y0 = pos.y0;
        const y1 = pos.last ? pos.y1 : pos.y1 + 0.8; // 同一股内相邻行略叠，免出缝
        points.push([before ? xa + ease : xa, y0, y1, true], [after ? xb - ease : xb, y0, y1, true]);
        if (!before && index > 0) {
          const fade = Math.min(26, (xb - xa) / 2);
          fadeIns.push({ x: xa, y: y0, h: y1 - y0, w: fade });
        }
      });
      bandLayer.append("path").attr("class", "band").attr("d", area.defined((point) => point[3])(points)).attr("fill", COLOR.braid)
        .datum({ braid: band, slot, segments });
    }
    for (const fade of fadeIns) {
      bandLayer.append("rect").attr("x", fade.x).attr("y", fade.y - 0.5).attr("width", fade.w).attr("height", fade.h + 1)
        .attr("fill", "url(#braid-fade-in)").style("pointer-events", "none");
    }
    // 名称：每股（或合成的一股）在任一段的起点写一次，长段隔一段再写
    const runs = [];
    for (const segment of segments) {
      for (const item of segment.groups) {
        const last = runs.findLast((run) => run.item === item);
        if (last && Math.abs(last.b - segment.a) < EPS) { last.b = segment.b; last.segs.push(segment); }
        else runs.push({ item, a: segment.a, b: segment.b, segs: [segment] });
      }
    }
    for (const run of runs) {
      const merged = (run.item.row1 - run.item.row0 + 1) * band.strand > STRAND + 1;
      const size = merged ? FONT.braidMerged : FONT.braid;
      const title = run.item.org.title;
      const width = textWidth(title, size);
      const x0 = x(run.a) + 18;
      const x1 = x(run.b) - 14;
      if (x1 - x0 < width + 4) continue;
      for (let px = x0; px < x1 - width; px += 620) {
        const segment = run.segs.find((item) => x(item.b) > px + width) || run.segs[0];
        const pos = segment.slots.get(run.item.row0);
        const posEnd = segment.slots.get(run.item.row1);
        textLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", (pos.y0 + posEnd.y1) / 2 + size * 0.36)
          .attr("font-size", size).attr("opacity", px === x0 ? 1 : 0.7)
          .style("font-family", merged ? "FZQingKeBenYueSongS, Songti SC, serif" : null).text(title);
      }
    }
  }

  function drawBandTitle(band, title, x0, x1) {
    let size = band.trunk ? FONT.level1 : band.lanes.length ? FONT.level2 : FONT.group;
    // 放不下时先缩字号（如三司带里短暂的总计司），但不小于下一层的字号
    const floor = band.trunk ? FONT.level2 + 2 : FONT.level3 + 3;
    while (size > floor && x1 - x0 < textWidth(title, size) + (band.trunk ? 6 * title.length : 0) + 10) size -= 1;
    const spans = titleSpans.get(band) || [];
    for (let px = x0 + 8; px < x1 - textWidth(title, size) - 6; px += 620) spans.push([px, px + textWidth(title, size)]);
    titleSpans.set(band, spans);
    const y = band.y + band.titleH / 2 + size * 0.36;
    const fontFamily = band.lanes.length ? "FZQingKeBenYueSongS, Songti SC, serif" : null;
    const width = textWidth(title, size);
    if (x1 - x0 < width + 10) {
      // 色带太短放不下名称的（如提举三司帐司、勾院磨勘司，1072—1080），写在色带左侧
      textLayer.append("text").attr("class", "note").attr("x", x0 - 8).attr("y", y).attr("text-anchor", "end")
        .attr("font-size", Math.min(size, 12)).style("fill", NOTE_INK.self).attr("font-weight", "bold")
        .style("font-family", fontFamily).text(title);
      spans.push([x0 - 8 - textWidth(title, Math.min(size, 12)), x0 - 8]);
      return;
    }
    for (let px = x0 + 8; px < x1 - width - 6; px += 620) {
      textLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", y).attr("font-size", size)
        .attr("letter-spacing", band.trunk ? 6 : 2).attr("opacity", px === x0 + 8 ? 1 : 0.7)
        .style("font-family", fontFamily).text(title);
    }
  }

  // 三司带内：长官、副贰（第三层）
  if (trunk.stripLanes) {
    let laneTop = trunk.y + trunk.titleH;
    for (const lane of trunk.stripLanes) {
      textLayer.append("text").attr("class", "note").attr("x", LEFT - 22).attr("y", laneTop + 8).attr("text-anchor", "end")
        .attr("font-size", 9.5).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, 1082.3846)));
        const y = laneTop + segment.row * 10.5;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", 9)
          .attr("rx", 1.5).attr("fill", STRIP_FILL[lane.label]).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 7.2, 8, x1);
      }
      laneTop += lane.rows * 10.5;
    }
  }

  // 各机构带内：自身的长官、副贰、属官（第三层，编制）
  for (const band of bands) {
    if (!band.staffLanes?.length) continue;
    let laneTop = band.y + band.titleH;
    for (const lane of band.staffLanes) {
      // 后设的机构（色带起点在右）：分行名写在色带起点左侧，不留在最左边
      const bandStart = x(band.spans[0]?.start ?? START);
      const labelX = bandStart > LEFT + 40 ? bandStart - 40 : LEFT - 22;
      textLayer.append("text").attr("class", "note").attr("x", labelX).attr("y", laneTop + 6.5).attr("text-anchor", "end")
        .attr("font-size", 8).style("fill", labelX > LEFT ? NOTE_INK.self : null).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, 1082.3846)));
        const y = laneTop + segment.row * STAFF_ROW;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", STAFF_STRIPE)
          .attr("rx", 1.2).attr("fill", STAFF_FILL[lane.label]).attr("opacity", 0.9).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 6, 7, x1);
      }
      laneTop += lane.rows * STAFF_ROW;
    }
  }

  // ── 带内下级（第二层）：一条实心细带即一个下级机构，名称写在带内；后设者在本行由尖长出
  const linkTargets = new Set(model.links.map((link) => `${link.target}:${link.moment.toFixed(3)}`));
  const sprouts = new Map();
  // 同一色带内的并入（如秋税案并入两税案）：并入者末段画成收窄的水流弯进目标行
  const mergeOut = new Map();
  const absorbs = new Map();
  for (const link of model.links) {
    const source = itemByOrg.get(link.source);
    const target = itemByOrg.get(link.target);
    if (!source || !target || source.band !== target.band || source.band.braid || source === target) continue;
    // 同一行前后相接（夏税案→两税案）是延续；只有从别的行并入的才算合并
    if (source.row0 === target.row0) continue;
    // 并成的机构本就占着来源那一行（马步军粮料院占马军、步军两行）：也是延续
    if (source.row0 >= target.row0 && source.row1 <= target.row1) continue;
    // 一分为几（粮料院分为三院、马步军粮料院复分）不是并入：各分支在自己的行上接着走
    const sameMoment = (l) => Math.abs(l.moment - link.moment) < 0.02;
    const fanOut = model.links.filter((l) => l.source === link.source && sameMoment(l) && itemByOrg.get(l.target)?.band === source.band).length;
    const fanIn = model.links.filter((l) => l.target === link.target && sameMoment(l) && itemByOrg.get(l.source)?.band === source.band).length;
    if (fanOut > 1 && fanIn === 1) continue;
    const adjacent = source.row0 === target.row1 + 1 || source.row1 === target.row0 - 1;
    mergeOut.set(`${link.source}:${link.moment.toFixed(3)}`, { target, adjacent });
    // 相邻并入：并入之后目标细带把来源那一行也占上，两条并成一条粗带
    if (adjacent) {
      if (!absorbs.has(link.target)) absorbs.set(link.target, []);
      absorbs.get(link.target).push({ moment: link.moment, row0: source.row0, row1: source.row1 });
    }
  }
  const rowsY = (band, row0, row1) => ({ y0: band.rowsTop + row0 * ROW + 0.8, y1: band.rowsTop + row1 * ROW + 0.8 + STRIPE });
  // 细带的颜色：机构色带内的下级为浅色细带；直接隶三司的（原诸司、库务）为机构色，其下再分的（左藏诸库等）稍浅
  const fadeIds = new Map();
  const fadeOf = (color, dir) => {
    const key = `${color}|${dir}`;
    if (!fadeIds.has(key)) {
      const id = `member-fade-${fadeIds.size}`;
      const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
      gradient.append("stop").attr("offset", 0).attr("stop-color", color).attr("stop-opacity", dir === "in" ? 0 : 1);
      gradient.append("stop").attr("offset", 1).attr("stop-color", color).attr("stop-opacity", dir === "in" ? 1 : 0);
      fadeIds.set(key, id);
    }
    return `url(#${fadeIds.get(key)})`;
  };
  const memberFill = (item) => {
    if (item.band.lanes.length) return COLOR.strip;
    const underMember = item.org.intervals.some((interval) => interval.parents.some((id) => itemByOrg.has(id)));
    return underMember ? COLOR.successor : COLOR.institution;
  };
  for (const item of itemByOrg.values()) {
    const { org, band } = item;
    if (band.braid) continue;
    const fill = memberFill(item);
    const fadeInFill = fill === COLOR.strip ? "url(#strip-fade-in)" : fadeOf(fill, "in");
    const fadeOutFill = fill === COLOR.strip ? "url(#strip-fade-out)" : fadeOf(fill, "out");
    org.intervals.forEach((interval, index) => {
      const previous = org.intervals[index - 1];
      const x0 = x(interval.start);
      const x1 = Math.max(x0 + 2, x(interval.end));
      const y0 = item.y;
      const y1 = item.y + STRIPE;
      const continues = previous && Math.abs(previous.end - interval.start) < EPS;
      const nextInterval = org.intervals[index + 1];
      const continuesAfter = nextInterval && Math.abs(nextInterval.start - interval.end) < EPS;
      const hasSuccessor = model.links.some((link) => link.source === org.id && Math.abs(link.moment - interval.end) < 0.02);
      const endsWithLane = band.lanes.some((lane) => lane.intervals.some((span) => Math.abs(span.end - interval.end) < 0.01));
      const merge = mergeOut.get(`${org.id}:${interval.end.toFixed(3)}`);
      const mergeTarget = merge && !merge.adjacent ? merge.target : null;
      // 结束方式：相邻并入——平头接进并成的粗带，两带间的缝收拢；隔行并入——收窄流进目标；撤销——收尖；延续或随本机构终止——平头
      const flowLen = 36;
      // 撤销：所属色带仍在而本机构结束（无后继、非并入）——末段渐隐
      const bandGoesOn = band.spans.some((span) => span.start <= interval.start + EPS && interval.end < span.end - 0.01);
      const fadeOut = !merge && !hasSuccessor && !endsWithLane && !continuesAfter && interval.exit?.kind !== "移出" && bandGoesOn ? Math.min(26, (x1 - x0) / 3) : 0;
      const bodyEnd = mergeTarget ? Math.max(x0, x1 - flowLen) : x1 - fadeOut;
      const g = itemLayer.append("g").attr("class", "band").datum({ org, band, item });
      // 本段内的占行：并入发生后把来源行也占上
      const cuts = [interval.start, ...(absorbs.get(org.id) || []).map((entry) => entry.moment)
        .filter((moment) => moment > interval.start + EPS && moment < interval.end - EPS), interval.end].sort((a, b) => a - b);
      let firstRows = null;
      for (let index = 0; index + 1 < cuts.length; index += 1) {
        const a = cuts[index];
        const b = cuts[index + 1];
        const taken = (absorbs.get(org.id) || []).filter((entry) => entry.moment <= a + EPS);
        const row0 = Math.min(item.row0, ...taken.map((entry) => entry.row0));
        const row1 = Math.max(item.row1, ...taken.map((entry) => entry.row1));
        const rows = rowsY(band, row0, row1);
        firstRows ||= rows;
        const sx0 = x(a);
        const sx1 = index + 2 === cuts.length ? bodyEnd : x(b);
        g.append("rect").attr("x", sx0).attr("y", rows.y0).attr("width", Math.max(1, sx1 - sx0)).attr("height", rows.y1 - rows.y0)
          .attr("fill", fill);
        // 中途并入后变粗的一段（如修造案并竹木案），在粗带起点重写名称
        if (index > 0 && sx1 - sx0 > textWidth(org.title, 8) + 8) {
          textLayer.append("text").attr("class", "band-label").attr("x", sx0 + 3).attr("y", (rows.y0 + rows.y1) / 2 + 8 * 0.36)
            .attr("font-size", 8).text(org.title);
        }
      }
      if (merge?.adjacent) {
        // 两带之间的缝在并入处收拢
        const target = merge.target;
        const gapTop = target.y < y0 ? target.y + STRIPE : y1;
        const gapBottom = target.y < y0 ? y0 : target.y;
        g.append("path").attr("d", `M${x1 - 18},${(gapTop + gapBottom) / 2} L${x1},${gapTop - 0.3} L${x1},${gapBottom + 0.3} Z`)
          .attr("fill", fill);
      }
      if (mergeTarget) {
        const ty0 = mergeTarget.y + STRIPE * 0.2;
        const ty1 = mergeTarget.y + STRIPE * 0.8;
        const b = x1 + 4;
        g.append("path")
          .attr("d", `M${bodyEnd},${y0} C${bodyEnd + flowLen * 0.55},${y0} ${b - flowLen * 0.45},${ty0} ${b},${ty0} L${b},${ty1} C${b - flowLen * 0.45},${ty1} ${bodyEnd + flowLen * 0.55},${y1} ${bodyEnd},${y1} Z`)
          .attr("fill", fill);
      } else if (fadeOut) {
        g.append("rect").attr("x", bodyEnd).attr("y", y0).attr("width", x1 - bodyEnd).attr("height", STRIPE).attr("fill", fadeOutFill);
      }
      // 后设的下级：有设立记载的起头渐显；划入的平头
      const bandSpan = band.spans.find((span) => span.start < interval.start - 0.01 && interval.start < span.end);
      const withLane = band.lanes.some((lane) => lane.intervals.some((span) => Math.abs(span.start - interval.start) < 0.01));
      const established = org.events.some((event) => Math.abs(event.moment - interval.start) < 0.02
        && ["establish", "split", "merge", "restore"].includes(event.type));
      // 没有任何可定时刻的记载（如衣料案只有“宋代（未载具体年月）”），视为时间未载
      const undated = org.events.every((event) => /未载具体年月/.test(event.time || ""));
      if (undated) {
        g.selectAll("rect").attr("fill", "none");
        g.append("rect").attr("x", x0 + 0.5).attr("y", y0 + 0.5).attr("width", Math.max(1, bodyEnd - x0 - 1)).attr("height", STRIPE - 1)
          .attr("fill", fill).attr("fill-opacity", fill === COLOR.strip ? 0.35 : 0.6).attr("stroke", "#f3d6c8").attr("stroke-opacity", 0.7)
          .attr("stroke-dasharray", "3 2").attr("stroke-width", 0.8);
      }
      if (bandSpan && !withLane && !continues && !linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`)) {
        if (established) {
          // 设立：起头一段由淡到浓显出
          const fadeIn = Math.min(26, (bodyEnd - x0) / 3);
          g.select("rect").attr("x", x0 + fadeIn).attr("width", Math.max(1, +g.select("rect").attr("width") - fadeIn));
          g.append("rect").attr("x", x0).attr("y", y0).attr("width", fadeIn).attr("height", STRIPE).attr("fill", fadeInFill);
        }
        const key = `${band.key}|${interval.start.toFixed(3)}`;
        if (!sprouts.has(key)) sprouts.set(key, { band, moment: interval.start, x0, items: [] });
        sprouts.get(key).items.push(item);
      }
      const labelSize = FONT.level3;
      // 同时另隶他司（如在京斗秤务与太府寺分隶）：细带下缘一道金色虚线标出这段，带内写明与谁分隶
      const otherParents = interval.parents.length > 1
        ? interval.parents.map((id, i) => [id, interval.parentTitles?.[i]]).filter(([id]) => !itemByOrg.has(id) && !laneBand.has(id)).map(([, title]) => title)
        : [];
      if (otherParents.length) {
        itemLayer.append("line").attr("x1", x0).attr("x2", bodyEnd).attr("y1", y1 - 0.6).attr("y2", y1 - 0.6)
          .attr("stroke", GOLD).attr("stroke-width", 1.2).attr("stroke-dasharray", "4 3").style("pointer-events", "none");
        const text = `与${otherParents.join("、")}分隶`;
        // 前一段已写过同样的分隶就不再重复
        const sameBefore = continues && previous.parentTitles?.some((title) => otherParents.includes(title));
        const tx = continues ? x0 + 3 : x0 + 3 + textWidth(org.title, labelSize) + 8;
        if (!sameBefore && tx + textWidth(text, 7.5) < bodyEnd - 4) {
          textLayer.append("text").attr("class", "band-label").attr("x", tx).attr("y", (y0 + y1) / 2 + 7.5 * 0.36)
            .attr("font-size", 7.5).attr("opacity", 0.8).style("fill", "#f3d49a").text(text);
        }
      }
      const labelY = ((firstRows?.y0 ?? y0) + (firstRows?.y1 ?? y1)) / 2 + labelSize * 0.36;
      if (!continues && bodyEnd - x0 > textWidth(org.title, labelSize) + 6) {
        textLayer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", labelY)
          .attr("font-size", labelSize).text(undated ? `${org.title}（时间未载）` : org.title);
      }
      for (let px = x0 + 620; px < bodyEnd - textWidth(org.title, labelSize) - 20; px += 620) {
        textLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", labelY)
          .attr("font-size", labelSize).attr("opacity", 0.6).text(org.title);
      }
      // 前身不在图上的：起点左侧注明来由（如两税案“由夏税案、秋税案合并”）
      if (!continues) {
        const sources = model.links.filter((link) => link.target === org.id && Math.abs(link.moment - interval.start) < 0.02
          && !itemByOrg.has(link.source) && !laneBand.has(link.source) && !(COLLECTIVE_ALIASES[link.sourceTitle]));
        if (sources.length) {
          const verb = sources.some((link) => link.kind === "merge") ? "合并" : "改置";
          const text = `由${[...new Set(sources.map((link) => link.sourceTitle))].join("、")}${verb}`;
          textLayer.append("text").attr("class", "band-label").attr("x", x0 - 5).attr("y", labelY)
            .attr("text-anchor", "end").attr("font-size", 7.5).attr("opacity", 0.8).text(text);
        }
      }
    });
  }

  // 分出处写明缘由：同一时刻一齐分出的写共同的记载（如“1014 列入户部五案”）
  for (const sprout of sprouts.values()) {
    const texts = sprout.items.map((item) => item.org.events.find((event) => Math.abs(event.moment - sprout.moment) < 0.02)?.event)
      .filter(Boolean);
    // 下级自身在分出时刻无记载的，取本带机构（上级）同时刻的记载，如户部“乾德五年 三部各领八案”
    const laneText = sprout.band.lanes.flatMap((lane) => lane.events)
      .find((event) => Math.abs(event.moment - sprout.moment) < 0.02)?.event;
    const common = texts[0] || laneText;
    if (!common) continue;
    const label = `${shortDate(sprout.moment)} ${common.length > 14 ? `${common.slice(0, 13)}…` : common}`;
    // 写在本带标题行、分叉起点右侧（左侧常被带首名称占去）
    const band = sprout.band;
    // 标题行避让：不压带名，也不与已写的缘由重叠
    let lx = sprout.x0 - 16;
    const lw = textWidth(label, 7.5);
    const taken = (titleSpans.get(band) || []);
    // 与带名相撞时挪到带名之后；仍与其他缘由相撞则不写（悬停可看）
    const hit = taken.find(([a, b]) => lx < b + 6 && lx + lw > a - 6);
    if (hit) lx = hit[1] + 12;
    if (taken.some(([a, b]) => lx < b + 6 && lx + lw > a - 6)) continue;
    taken.push([lx, lx + lw]);
    titleSpans.set(band, taken);
    textLayer.append("text").attr("class", "band-label").attr("x", lx)
      .attr("y", band.y + band.titleH + (band.trunk ? band.stripH : 0) - 3).attr("font-size", 7.5).attr("opacity", 0.85).text(label);
  }

  // ── 分合曲线（带内与带间）
  const placeOf = (orgId, moment, side) => {
    const item = itemByOrg.get(orgId);
    if (item) return { y: item.y + item.h / 2, h: item.h, top: item.band.y, bottom: item.band.y + item.band.h };
    const band = laneBand.get(orgId);
    if (band) return { y: band.y + band.titleH / 2, h: band.titleH * 0.6, top: band.y, bottom: band.y + band.h };
    return null;
  };
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const drawn = new Set();
  const farLinks = [];
  const isKnown = (id) => itemByOrg.has(id) || laneBand.has(id);
  for (const link of model.links) {
    const sources = isKnown(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = isKnown(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = placeOf(source);
      const b = placeOf(target);
      if (!a || !b || Math.abs(a.y - b.y) < 0.5) continue;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const mx = x(link.moment);
      const bandA = itemByOrg.get(source)?.band || laneBand.get(source);
      const bandB = itemByOrg.get(target)?.band || laneBand.get(target);
      if (bandA === bandB && bandA?.braid) continue; // 辫带的分合由形状本身表达
      if (bandA === bandB && (laneBand.has(source) || laneBand.has(target))) continue; // 同一色带内换名，不是分合
      if (bandA === bandB) {
        // 同一色带内：由分隔线收掉来表示（见带内下级），不另画线
        continue;
      } else {
        // 跨带：不画线，悬停时再显示
        farLinks.push({ source, target, d: `M${mx - 16},${a.y} C${mx + 6},${a.y} ${mx - 6},${b.y} ${mx + 16},${b.y}`, title: `${link.time}：${link.sourceTitle} → ${link.targetTitle}` });
      }
    }
  }

  // ── 注记：每条色带下两行。▲ 机构自身与下级变化，◆ 编制变化。
  for (const band of bands) {
    const notes = [];
    for (const org of band.lanes) {
      for (const event of org.events) {
        const selfChange = SELF_TYPES.has(event.type) || /改为|复为|罢|改名/.test(event.event);
        if (!selfChange || event.event.startsWith("所属") || event.type === "staffing_change") continue;
        notes.push({ moment: event.moment, date: shortDate(event.moment, event.month, event.leap), text: event.event, kind: "self" });
      }
      if (band.trunk) {
        for (const event of org.events.filter((item) => item.type === "staffing_change" && !item.event.startsWith("所属"))) {
          notes.push({ moment: event.moment, date: shortDate(event.moment, event.month, event.leap), text: event.event, kind: "staff" });
        }
      } else {
        for (const change of staffChanges(model, org)) {
          notes.push({ moment: change.moment, date: shortDate(change.moment), text: change.parts.join("、"), kind: "staff" });
        }
      }
    }
    if (band.lanes.length && !band.trunk) {
      // 机构带：记带内下级的并案（如“1001 由夏税案、秋税案合并……”），同一时刻只记一条
      const seenMoments = new Set();
      for (const link of model.links) {
        const target = itemByOrg.get(link.target);
        const source = itemByOrg.get(link.source);
        if (!target || !source || target.band !== band || source.band !== band || !link.event) continue;
        const key = link.moment.toFixed(3);
        if (seenMoments.has(key)) continue;
        seenMoments.add(key);
        const others = model.links.filter((other) => Math.abs(other.moment - link.moment) < 0.005
          && itemByOrg.get(other.target)?.band === band && itemByOrg.get(other.source)?.band === band);
        const targets = [...new Set(others.map((other) => other.targetTitle))];
        notes.push({ moment: link.moment, date: shortDate(link.moment), text: `并案，成${targets.join("、")}`, kind: "self" });
      }
    }
    if (!band.lanes.length) {
      // 组带：记带内的分合
      const seen = new Set();
      for (const link of model.links) {
        const ids = [link.source, link.target, ...aliasIds(link.sourceTitle), ...aliasIds(link.targetTitle)];
        if (!ids.some((id) => itemByOrg.get(id)?.band === band)) continue;
        const key = `${link.moment.toFixed(3)}:${link.event}`;
        if (seen.has(key) || !link.event) continue;
        seen.add(key);
        notes.push({ moment: link.moment, date: shortDate(link.moment), text: link.event, kind: "self" });
      }
    }
    placeNotes(band, notes);
  }

  function placeNotes(band, notes) {
    const occupied = [[], []];
    const dedup = new Set();
    for (const note of notes.sort((a, b) => a.moment - b.moment || (a.kind === "self" ? -1 : 1))) {
      const key = `${note.moment.toFixed(3)}:${note.text}`;
      if (dedup.has(key)) continue;
      dedup.add(key);
      const px = x(note.moment);
      const text = note.text.length > 16 ? `${note.text.slice(0, 15)}…` : note.text;
      const width = textWidth(note.date, 9) + textWidth(text, 9) + 14;
      // 注记写在三司色块之内：靠右端放不下的改为向左写
      const alignEnd = px + width > x(1082.3846) - 4;
      const left = alignEnd ? px - width : px;
      const line = occupied.findIndex((spans) => spans.every(([a, b]) => left + width <= a || left >= b));
      if (line < 0) continue;
      occupied[line].push([left - 2, left + width + 4]);
      const ty = band.noteTop + 9 + line * NOTE_LINE;
      const color = note.kind === "staff" ? NOTE_INK.staffDate : NOTE_INK.selfDate;
      if (note.kind === "staff") {
        textLayer.append("path").attr("d", `M${px},${band.noteTop - 3} l3,3 l-3,3 l-3,-3 Z`).attr("fill", color);
      } else {
        textLayer.append("path").attr("d", `M${px - 3},${band.noteTop + 2} L${px + 3},${band.noteTop + 2} L${px},${band.noteTop - 3} Z`).attr("fill", color);
      }
      const t = textLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", ty).attr("font-size", 9);
      t.append("tspan").attr("fill", color).text(`${note.date} `);
      t.append("tspan").attr("fill", note.kind === "staff" ? NOTE_INK.staff : NOTE_INK.self).text(text);
    }
  }

  // ── 改隶他司：自色带下缘分流而出，汇到去向名下
  const exits = [];
  for (const band of bands) {
    const orgs = [...band.lanes, ...band.items.map((item) => item.org)];
    for (const org of orgs) for (const interval of org.intervals) {
      if (interval.exit?.kind !== "移出" || !interval.exit.to.length) continue;
      if (interval.exit.to.every((to) => itemByOrg.has(to.id) || laneBand.has(to.id))) continue;
      exits.push({ band, org, interval, dest: exitText(interval.exit) });
    }
  }
  // 元丰改制时改隶的：去向直接写在色带右端外侧，各路细带平着引出、就近汇到去向名下
  // （细带本身就是机构，不再重复列名）。同一色带的几路去向按细带位置上下排开、互不重叠。
  const AT_REFORM = 1081.9;
  const rightX = x(1082.3846) + 12;
  const rightTaken = [];
  for (const [, entries] of d3.groups(exits.filter((entry) => entry.interval.end >= AT_REFORM), (entry) => `${entry.band.key}|${entry.dest}`)
    .sort(([, a], [, b]) => d3.mean(a, (entry) => placeOf(entry.org.id).y) - d3.mean(b, (entry) => placeOf(entry.org.id).y))) {
    const { dest } = entries[0];
    let destY = d3.mean(entries, (entry) => placeOf(entry.org.id).y);
    for (const taken of rightTaken.sort((a, b) => a - b)) if (Math.abs(destY - taken) < 13) destY = taken + 13;
    rightTaken.push(destY);
    for (const entry of entries) {
      const from = placeOf(entry.org.id);
      const mx = x(entry.interval.end);
      linkLayer.append("path").attr("d", `M${mx - 4},${from.y} C${rightX - 8},${from.y} ${rightX - 10},${destY} ${rightX - 2},${destY}`)
        .attr("fill", "none").attr("stroke", COLOR.group).attr("stroke-opacity", 0.55).attr("stroke-width", Math.max(1.2, Math.min(from.h * 0.6, 4)));
    }
    const text = dest.replace(/^改隶/, "→ ");
    const room = Math.floor((width - 4 - rightX) / 10);
    textLayer.append("text").attr("class", "note note-exit").attr("x", rightX).attr("y", destY + 3.5).attr("font-size", 10)
      .attr("font-weight", "bold").text(text.length > room ? `${text.slice(0, room - 1)}…` : text);
  }
  // 中途改隶的下级：细带平头截止，去向就写在本行截止处之后（此后本行空着），不再拉线穿过其他细带
  const inlineExit = (entry) => {
    const item = itemByOrg.get(entry.org.id);
    if (!item || entry.band.braid) return false;
    const px = x(entry.interval.end);
    const nextStart = Math.min(x(1082.3846) - 4, ...[...itemByOrg.values()]
      .filter((other) => other.band === item.band && other !== item && other.row0 <= item.row1 && other.row1 >= item.row0)
      .flatMap((other) => other.org.intervals.map((interval) => x(interval.start)))
      .filter((start) => start > px + 1));
    const text = `→ ${entry.dest.replace(/^改隶/, "改隶")}`;
    const room = nextStart - px - 8;
    if (room < textWidth("→ 改隶", 7.5) + 20) return false;
    const fit = textWidth(text, 7.5) <= room ? text : `${text.slice(0, Math.max(3, Math.floor(room / 7.5) - 1))}…`;
    const y = item.y + STRIPE / 2 + 7.5 * 0.36;
    textLayer.append("text").attr("class", "band-label").attr("x", px + 4).attr("y", y).attr("font-size", 7.5)
      .style("fill", "#f3d49a").text(fit);
    return true;
  };
  const exitRows = new Map();
  for (const [, entries] of d3.groups(exits.filter((entry) => entry.interval.end < AT_REFORM && !inlineExit(entry)), (entry) => `${entry.band.key}|${entry.interval.end.toFixed(3)}|${entry.dest}`)) {
    const { band, interval, dest } = entries[0];
    const mx = x(interval.end);
    const destX = mx + 30;
    // 写在两行注记之下；与同一色带已写的去向左右相撞时下移一行
    const names = entries.map((entry) => entry.org.title).join("、");
    const spanEnd = Math.min(width - 6, destX + 3 + textWidth(dest, 10) + 6 + textWidth(names, 9));
    const taken = exitRows.get(band.key) || [];
    let row = 0;
    while (taken.some((span) => span.row === row && destX < span.b + 8 && spanEnd > span.a - 8)) row += 1;
    taken.push({ row, a: destX, b: spanEnd });
    exitRows.set(band.key, taken);
    const destY = band.y + band.fullH + 14 + row * 13;
    for (const entry of entries) {
      const from = placeOf(entry.org.id);
      linkLayer.append("path").attr("d", `M${mx - 10},${from.y} C${mx + 12},${from.y} ${destX - 20},${destY} ${destX},${destY}`)
        .attr("fill", "none").attr("stroke", COLOR.group).attr("stroke-opacity", 0.55).attr("stroke-width", Math.max(1.4, Math.min(from.h, 5)));
    }
    textLayer.append("text").attr("class", "note note-exit").attr("x", destX + 3).attr("y", destY + 3.5).attr("font-size", 10)
      .attr("font-weight", "bold").text(dest);
    const namesX = destX + 3 + textWidth(dest, 10) + 6;
    const room = Math.max(0, Math.floor((width - 6 - namesX) / 9));
    if (room >= 3) {
      textLayer.append("text").attr("class", "note").attr("x", namesX).attr("y", destY + 3.5).attr("font-size", 9)
        .text(names.length > room ? `${names.slice(0, room - 1)}…` : names);
    }
  }
  textLayer.append("text").attr("class", "note note-exit").attr("x", x(1082.3846) + 8).attr("y", trunk.y + trunk.titleH / 2 + 4)
    .attr("font-size", 12).attr("font-weight", "bold").text("→ 罢三司，职归尚书省户部");

  // ── 底部时间轴、节点与史料卡片
  const axis = root.append("g");
  axis.append("line").attr("x1", LEFT - 10).attr("x2", x(END)).attr("y1", axisY).attr("y2", axisY).attr("stroke", COLOR.trunk).attr("stroke-width", 2);
  for (let year = 960; year < END; year += 10) {
    axis.append("line").attr("x1", x(year)).attr("x2", x(year)).attr("y1", axisY - 4).attr("y2", axisY).attr("stroke", COLOR.trunk);
    axis.append("text").attr("class", "axis-year").attr("x", x(year)).attr("y", axisY - 8).attr("text-anchor", "middle").attr("font-size", 10).text(year);
  }
  const milestoneSpans = [[], []];
  for (const milestone of MILESTONES) {
    const px = x(milestone.moment);
    const width = Math.max(textWidth(milestone.date, 14), textWidth(milestone.text, 11)) + 12;
    let line = milestoneSpans.findIndex((spans) => spans.every(([a, b]) => px + width <= a || px - 4 >= b));
    if (line < 0) line = 1;
    milestoneSpans[line].push([px - 4, px + width]);
    const y = axisY + 12 + line * 42;
    axis.append("circle").attr("cx", px).attr("cy", axisY).attr("r", 4.5).attr("fill", COLOR.trunk);
    axis.append("line").attr("x1", px).attr("x2", px).attr("y1", axisY).attr("y2", y + 2).attr("stroke", COLOR.trunk).attr("opacity", 0.5);
    axis.append("rect").attr("x", px).attr("y", y + 20).attr("width", textWidth(milestone.text, 11) + 10).attr("height", 17).attr("fill", GOLD).attr("opacity", 0.18);
    axis.append("text").attr("class", "milestone-date").attr("x", px + 3).attr("y", y + 15).attr("font-size", 14).text(milestone.date);
    axis.append("text").attr("class", "milestone-text").attr("x", px + 5).attr("y", y + 32).attr("font-size", 11).text(milestone.text);
  }
  let cardRight = -Infinity;
  for (const card of CARDS) {
    const cx = Math.max(x(card.at), cardRight + 24);
    const cardW = Math.max(...card.lines.map((line) => textWidth(line, 11.5))) + 24;
    const cardH = 22 + card.lines.length * 18 + 8;
    const cy = axisY - cardH - 26;
    cardRight = cx + cardW;
    const anchorX = x(card.anchor);
    axis.append("path").attr("d", `M${anchorX},${axisY - 2} L${anchorX},${cy + cardH + 10} L${cx + 20},${cy + cardH + 10} L${cx + 20},${cy + cardH}`)
      .attr("fill", "none").attr("stroke", COLOR.trunk).attr("stroke-width", 0.8).attr("opacity", 0.6);
    axis.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", cardH).attr("fill", "#fffaf1").attr("stroke", "#cdb99b");
    axis.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", 20).attr("fill", "#efe4d0");
    axis.append("text").attr("class", "card-title").attr("x", cx + 10).attr("y", cy + 14).attr("font-size", 11.5).text(card.title);
    card.lines.forEach((line, index) => {
      axis.append("text").attr("class", "card-text").attr("x", cx + 12).attr("y", cy + 38 + index * 18).attr("font-size", 11.5).text(line);
    });
  }

  // ── 交互
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, svg.node());
    if (px < LEFT || px > x(END) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).text(`${Math.floor(invert(px))}年`);
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitOf = (datum, event) => {
    const moment = invert(d3.pointer(event, svg.node())[0]);
    if (datum.strip) return { html: stripHtml(datum.strip) };
    if (datum.braid) {
      const segment = datum.segments.find((item) => item.a <= moment + EPS && moment < item.b - EPS);
      const item = segment?.slots.get(datum.slot)?.item;
      const hit = item && orgAt([item.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: item.org } : null;
    }
    if (datum.org) {
      const hit = orgAt([datum.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: datum.org } : null;
    }
    // 组带：列出此刻带内成员
    const members = datum.band.items.map((item) => orgAt([item.org], moment)).filter(Boolean).map((hit) => hit.org.title);
    return { html: `<h3>〔${escapeHtml(datum.band.label)}〕</h3><div class="muted">${Math.floor(moment)}年在任：</div><div>${escapeHtml(members.join("、") || "无")}</div>` };
  };
  const hoverLinks = overlay.append("g");
  const showLinksOf = (orgIds) => {
    hoverLinks.selectAll("*").remove();
    for (const link of farLinks.filter((item) => orgIds.includes(item.source) || orgIds.includes(item.target))) {
      hoverLinks.append("path").attr("d", link.d).attr("fill", "none").attr("stroke", GOLD).attr("stroke-width", 2)
        .attr("stroke-dasharray", "4 3");
    }
  };
  root.selectAll(".band")
    .style("cursor", "pointer")
    .on("mouseenter", (event, datum) => {
      const ids = datum.org ? [datum.org.id] : datum.braid ? datum.braid.items.map((item) => item.org.id)
        : datum.band ? [...datum.band.lanes, ...datum.band.items.map((item) => item.org)].map((org) => org.id) : [];
      showLinksOf(ids);
    })
    .on("mouseenter.tip mousemove", (event, datum) => {
      const hit = hitOf(datum, event);
      if (hit) showTooltip(event, hit.html); else hideTooltip();
    })
    .on("mouseleave", () => { hideTooltip(); hoverLinks.selectAll("*").remove(); })
    .on("click", (event, datum) => { const hit = hitOf(datum, event); if (hit?.org) openDrawer(model, hit.org); });
}

function renderLegend() {
  const items = [
    [`<rect width='30' height='12' rx='2' fill='${COLOR.institution}'/>`, "机构色带（第一层：自身；换名、断开、终止）"],
    [`<rect width='30' height='12' rx='2' fill='${COLOR.institution}'/><rect x='3' y='4' width='27' height='6' fill='${COLOR.strip}'/>`, "带内细带：一条即一个下级机构（第二层）"],
    [`<defs><linearGradient id='lg-in'><stop offset='0' stop-color='#ffe2d6' stop-opacity='0'/><stop offset='.5' stop-color='#ffe2d6' stop-opacity='.2'/></linearGradient></defs><rect width='30' height='14' fill='${COLOR.institution}'/><rect x='2' y='4' width='28' height='6' fill='url(#lg-in)'/>`, "设立：渐显"],
    [`<rect width='30' height='14' fill='${COLOR.institution}'/><rect x='2' y='2' width='26' height='4.5' fill='${COLOR.strip}'/><rect x='2' y='8' width='12' height='4.5' fill='${COLOR.strip}'/><path d='M14,8 C20,8 20,4 26,4 L26,6 C22,6 20,12.5 14,12.5 Z' fill='${COLOR.strip}'/>`, "并入：两条并成一条"],
    [`<defs><linearGradient id='lg-out'><stop offset='.5' stop-color='#ffe2d6' stop-opacity='.2'/><stop offset='1' stop-color='#ffe2d6' stop-opacity='0'/></linearGradient></defs><rect width='30' height='14' fill='${COLOR.institution}'/><rect x='0' y='4' width='28' height='6' fill='url(#lg-out)'/>`, "撤销：渐隐"],
    [`<path d='M0,1 L6,1 C14,1 14,4 30,4 L30,10 C14,10 14,13 6,13 L0,13 L0,9 L6,9 C10,9 10,5 6,5 L0,5 Z' fill='${COLOR.institution}'/>`, "分股、合股（勾院、凭由）"],
    [`<path d='M8,10 L14,10 L11,4 Z' fill='${COLOR.institution}'/>`, "机构变化注记"],
    [`<path d='M11,3 l4,4 l-4,4 l-4,-4 Z' fill='${GOLD}'/>`, "编制变化注记（第三层）"],
    [`<rect width='30' height='10' rx='2' fill='${STRIP_FILL.长官}'/>`, "长官、副贰"],
    [`<rect width='30' height='10' rx='2' fill='${STAFF_FILL.属官}'/>`, "属官（判官、推官、巡官等）"],
  ];
  document.getElementById("legend").innerHTML = items.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
}

bindPageControls();
renderLegend();
fetch("./data/sansi-evolution.json", { cache: "no-store" })
  .then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
  .then((data) => {
    render(data);
    let timer = null;
    let lastWidth = document.getElementById("chart-scroll").clientWidth;
    window.addEventListener("resize", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const widthNow = document.getElementById("chart-scroll").clientWidth;
        if (Math.abs(widthNow - lastWidth) > 4) { lastWidth = widthNow; render(data); }
      }, 150);
    });
  })
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });
