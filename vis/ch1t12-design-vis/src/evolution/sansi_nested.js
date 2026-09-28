// 宋代三司机构设置沿革图（嵌套版）：仿“研究生院机构设置沿革”图。
// 三司是一整条实心色带，所属机构是它内部的子带，子带之内再分下级；每一时段按在任机构自上而下堆叠，
// 色带粗细随之伸缩，转折处以曲线过渡——设立时子带自上级内部长出，撤并时收拢，改隶他司时分流而出。
// 数据：public/data/sansi-evolution.json（scripts/build_sansi_evolution.mjs 依截面引擎生成）。

import * as d3 from "d3";
import "./sansi_evolution.css";

const START = 960;
const END = 1083;
const WIDTH = 2600;
const LEFT = 70;
const RIGHT = 230;
const EPS = 1e-6;
const GAP = 1.4;          // 子带之间的细缝
const EASE = 10;          // 转折过渡的半宽（像素）

// 由外到内逐层变浅
const DEPTH_FILL = ["#6c1a15", "#862820", "#a0443a", "#b45d4f", "#c2766a"];
const STRIP_FILL = { 长官: "#c9874f", 副贰: "#d6a06c" };
const GOLD = "#c8934a";

const PHASES = [
  { from: 960, to: 983.2392, name: "三司使统领", sub: "宋初沿五代后唐之制" },
  { from: 983.2392, to: 993.4099, name: "三部分治", sub: "罢三司使，三部各置使" },
  { from: 993.4099, to: 993.7885, name: "复置三司使", sub: "" },
  { from: 993.7885, to: 994.9519, name: "总计司", sub: "左、右计" },
  { from: 994.9519, to: 1003.4964, name: "三部复分治", sub: "复置三部使" },
  { from: 1003.4964, to: 1082.3846, name: "三司使专领", sub: "咸平六年罢三部使，复置三司使一员" },
];

const MILESTONES = [
  { moment: 960, date: "960年", text: "沿五代后唐之制置三司" },
  { moment: 983.2392, date: "983年3月", text: "分置盐铁、度支、户部三使" },
  { moment: 993.4099, date: "993年5月", text: "复置三司使，总领三部" },
  { moment: 993.7885, date: "993年10月", text: "改名总计司，分左、右计" },
  { moment: 994.9519, date: "994年12月", text: "复为三司，复置三部使" },
  { moment: 1003.4964, date: "1003年6月", text: "罢三部使，复置三司使一员" },
  { moment: 1005.7873, date: "1005年10月", text: "置都大提举在京诸司库务司" },
  { moment: 1073.7716, date: "1073年10月", text: "置都提举市易司" },
  { moment: 1082.3846, date: "1082年5月", text: "元丰改制，罢三司归户部" },
];

const CARDS = [
  {
    anchor: 983.2392, at: 1012,
    title: "《宋史·职官志二》三司使",
    lines: ["太平興國八年，分置三使。淳化四年，復置使一員，總領三部。",
      "……五年，罷十道左右計使，復置三部使。咸平六年，罷三部使，復置三司一員。"],
  },
  {
    anchor: 993.7885, at: 1040,
    title: "《宋代官制辞典》第125页“三司”条",
    lines: ["淳化四年五月二十一日，三部又合并为三司。十月，三司改为总计度司。",
      "次年十二月二十四日，分总计司为三部，至咸平六年重合为一司。"],
  },
];

const STRIPS = [
  {
    label: "长官", groups: [
      { name: "三司使", members: [["三司", "三司使"]] },
      { name: "三部使", members: [["盐铁", "盐铁使"], ["度支", "度支使"], ["户部", "户部使"]] },
      { name: "三司总计度使", members: [["总计司", "三司总计度使"]] },
      { name: "左、右计使", members: [["左计司", "三司左计使"], ["右计司", "三司右计使"]] },
    ],
  },
  {
    label: "副贰", groups: [
      { name: "判三司事", members: [["三司", "判三司事"]] },
      { name: "三司副使", members: [["三司", "三司副使"]] },
      { name: "同判三司事", members: [["三司", "同判三司事"]] },
      { name: "三部副使", members: [["盐铁", "三司盐铁副使"], ["度支", "三司度支副使"], ["户部", "三司户部副使"]] },
      { name: "权三司使公事", members: [["三司", "权三司使公事"]] },
    ],
  },
];

const COLLECTIVE_ALIASES = {
  "三部勾院": ["三司盐铁勾院", "三司度支勾院", "三司户部勾院"],
  "三部凭由司": ["盐铁凭由司", "度支凭由司", "户部凭由司"],
  "在京粮料院": ["粮料院"],
};

// 层级树。同一节点内的几个实体须前后相接（如三司与总计司、盐铁与左计司），共用一条子带。
// head：有下级时，本机构自身所占的顶层厚度；leaf：无下级时的子带厚度。
const node = (titles, children = [], extra = {}) => ({ titles: [].concat(titles), children, ...extra });
const grouped = (group, items) => items.map((item) => ({ ...item, group }));
const TREE = node(["三司", "总计司"], [
  ...grouped("三部", [
  node(["盐铁", "左计司"], [node("盐铁凭由司"), node(["三司盐铁勾院", "左计勾院"])]),
  node("度支", [
    node("度支凭由司"), node("发运案"), node("百官案", [node("药蜜库")]), node("骑案"), node("斛斗案"), node("三司度支勾院"),
  ]),
  node(["户部", "右计司"], [
    node("户部凭由司"), ...["衣料案", "两税案", "修造案", "曲案", "衣粮案", "上供案"].map((title) => node(title)),
    node(["三司户部勾院", "右计勾院"]),
  ]),
  ]),
  ...grouped("勾院", [node("盐铁、户部勾院"), node(["三司勾院", "三司都勾院"])]),
  ...grouped("子司", [
  node("三司开拆司", ["发放司", "勾凿司", "催驱司", "受事司", "帐籍司"].map((title) => node(title))),
  node("三司都磨勘司", [node("主辖支收司"), node("拘收司")]),
  node(["三司都凭由司", "三司都理欠、凭由司"]),
  node(["征欠司", "蠲纳司", "三司都理欠司"]),
  node("提举三司帐司、勾院磨勘司", [node("印司"), node("知杂司")]),
  node(["勾簿司", "三司承受御宝凭由司"]),
  ...["三司衙司", "三司使厅", "三司推勘院", "课利司", "行在三司", "金耀门书库", "三司河渠司"].map((title) => node(title)),
  ]),
  ...grouped("库务", [
  node("左藏库", ["左藏钱库", "左藏金银库", "左藏丝绵库", "左藏生色匹帛、杂色匹帛库", "左藏南库"].map((title) => node(title))),
  node(["粮料院", "马军粮料院"]),
  node("步军粮料院"),
  node("东、西八作司", [node("东八作司"), node("西八作司")]),
  ...["祗候库", "布库", "在京斗秤务", "西染院", "作坊物料库", "京西河洛抽税竹木务", "事材场", "东西退材场",
    "东水碾磨务", "西水碾磨务", "大通门水磨务", "弓弩院"].map((title) => node(title)),
  ]),
  ...grouped("市易", [node("都提举市易司", ["诸路州军市易务", "在京市易东务上界", "抵当所"].map((title) => node(title)))]),
], { trunk: true });

// 同一色系内按分组略调色相：[有下级者的顶层, 一级子带, 二级子带, 三级子带]
const GROUP_FILL = {
  三部: ["#852720", "#9b3a2f", "#b0564a", "#c07266"],
  勾院: ["#8d3027", "#a0463a", "#b35e51", "#c3786c"],
  子司: ["#80302a", "#98463b", "#ad6155", "#bd7b70"],
  库务: ["#8a3a24", "#a2513a", "#b56b52", "#c4846c"],
  市易: ["#7a3f28", "#93563d", "#a86f56", "#b98870"],
};
const GROUP_GAP = 4;

function headHeight(item) {
  if (item.trunk) return 30;
  if (!item.children.length) return item.depth >= 2 ? 9.5 : 11;
  return item.depth === 1 && ["盐铁", "度支", "户部"].includes(item.titles[0]) ? 17 : 13;
}

const svg = d3.select("#chart");
const tooltip = document.getElementById("tooltip");
const drawer = document.getElementById("drawer");
const drawerBody = document.getElementById("drawer-body");

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const textWidth = (text, size) => [...String(text)].reduce((sum, ch) => sum + (/[\x00-\xff]/.test(ch) ? size * 0.55 : size), 0);
const shortDate = (moment, month = null, leap = false) => {
  const year = Math.floor(moment + EPS);
  return month ? `${year}.${leap ? "闰" : ""}${month}` : `${year}`;
};
const quotaText = (quota, type) => {
  const count = quota === "" || quota == null ? "员额未载" : `${quota}员`;
  return type ? `${count}（${type}）` : count;
};

function unionIntervals(intervals) {
  const merged = [];
  for (const interval of intervals.slice().sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end + EPS) { last.end = Math.max(last.end, interval.end); last.parts.push(interval); }
    else merged.push({ start: interval.start, end: interval.end, parts: [interval] });
  }
  return merged;
}

// ── 时间比例尺：变化越密的年份越宽；年内按变化时刻等距与线性各半。
function buildTimeScale(data) {
  const moments = new Set();
  const add = (moment) => { if (moment != null && moment >= START && moment < END) moments.add(+moment.toFixed(6)); };
  for (const org of data.orgs) for (const interval of org.intervals) { add(interval.start); add(interval.end); }
  for (const item of data.staff) for (const interval of item.intervals) { add(interval.start); add(interval.end); }
  for (const link of data.links) add(link.moment);
  const byYear = d3.group([...moments], (moment) => Math.floor(moment + EPS));
  const weights = [];
  for (let year = START; year < END; year += 1) {
    const count = byYear.get(year)?.length || 0;
    let weight = 0.32 + 0.8 * Math.min(count, 10);
    if (year === 993) weight += 9;
    if (year === 994) weight += 3;
    weights.push(weight);
  }
  const unit = (WIDTH - LEFT - RIGHT) / d3.sum(weights);
  const offsets = d3.cumsum([0, ...weights]);
  const knotsByYear = new Map();
  for (const [year, list] of byYear) {
    const fractions = [...new Set(list.map((moment) => moment - year))].filter((f) => f > EPS && f < 1 - EPS).sort((a, b) => a - b);
    knotsByYear.set(year, [[0, 0], ...fractions.map((f, index) => [f, 0.5 * f + 0.5 * (index + 1) / (fractions.length + 1)]), [1, 1]]);
  }
  const x = (moment) => {
    const clamped = Math.max(START, Math.min(END, moment));
    const year = Math.min(END - 1, Math.floor(clamped + EPS));
    const fraction = Math.max(0, clamped - year);
    const knots = knotsByYear.get(year) || [[0, 0], [1, 1]];
    let position = fraction;
    for (let index = 1; index < knots.length; index += 1) {
      const [f0, p0] = knots[index - 1];
      const [f1, p1] = knots[index];
      if (fraction <= f1 + EPS) { position = p0 + (p1 - p0) * ((fraction - f0) / Math.max(f1 - f0, EPS)); break; }
    }
    return LEFT + (offsets[year - START] + weights[year - START] * position) * unit;
  };
  const samples = d3.range(START, END, 0.002).map((moment) => [x(moment), moment]);
  const invert = (px) => samples[Math.max(0, Math.min(samples.length - 1, d3.bisector((sample) => sample[0]).center(samples, px)))][1];
  return { x, invert };
}

// ── 数据与树
function prepare(data) {
  const orgByTitle = new Map(data.orgs.map((org) => [org.title, org]));
  const orgById = new Map(data.orgs.map((org) => [org.id, org]));
  const staffByOrg = d3.group(data.staff, (item) => item.org);
  for (const org of data.orgs) {
    for (const interval of org.intervals) {
      if (interval.exit?.kind !== "撤") continue;
      const rename = data.links.find((link) => link.source === org.id && link.kind === "rename" && Math.abs(link.moment - interval.end) < 0.02);
      if (rename) interval.exit = { kind: "改名", to: [{ id: rename.target, title: rename.targetTitle }] };
    }
  }
  const nodes = [];
  const used = new Set();
  const walk = (spec, depth, parent) => {
    const item = { ...spec, depth, parent, group: spec.group || parent?.group, orgs: spec.titles.map((title) => orgByTitle.get(title)).filter(Boolean) };
    item.orgs.forEach((org) => used.add(org.id));
    item.head = headHeight(item);
    nodes.push(item);
    item.children = spec.children.map((child) => walk(child, depth + 1, item));
    return item;
  };
  const root = walk(TREE, 0, null);
  const missing = data.orgs.filter((org) => !used.has(org.id)).map((org) => org.title);
  if (missing.length) console.warn("未排入层级树的机构：", missing);
  const nodeByOrg = new Map(nodes.flatMap((item) => item.orgs.map((org) => [org.id, item])));
  return { ...data, orgByTitle, orgById, staffByOrg, nodes, root, nodeByOrg };
}

const orgAt = (item, moment) => {
  for (const org of item.orgs) {
    const interval = org.intervals.find((span) => span.start <= moment + EPS && moment < span.end - EPS);
    if (interval) return { org, interval };
  }
  return null;
};

function buildStrips(model) {
  const lanes = [];
  for (const strip of STRIPS) {
    const segments = [];
    for (const group of strip.groups) {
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

// ── 逐时段堆叠：每一时段内在任的节点自上而下排列，上级厚度 = 自身顶层 + 在任下级之和。
function stackLayout(model, top, stripHeight) {
  const cuts = new Set([START, 1082.3846 + 0.3]);
  for (const item of model.nodes) for (const org of item.orgs) for (const interval of org.intervals) {
    cuts.add(interval.start);
    cuts.add(Math.min(interval.end, END));
  }
  const moments = [...cuts].filter((moment) => moment >= START && moment <= END).sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index + 1 < moments.length; index += 1) {
    const a = moments[index];
    const b = moments[index + 1];
    if (b - a < EPS) continue;
    const mid = (a + b) / 2;
    const boxes = new Map();
    const shift = (item, dy) => {
      const box = boxes.get(item);
      box.y0 += dy; box.y1 += dy; box.headY1 += dy;
      item.children.forEach((child) => shift(child, dy));
    };
    const place = (item, y) => {
      const active = Boolean(orgAt(item, mid));
      let cursor = y + (active ? item.head : 0) + (item.trunk && active ? stripHeight : 0);
      const innerTop = cursor;
      let lastGroup = null;
      for (const child of item.children) {
        const height = place(child, cursor);
        if (height > 0 && lastGroup && child.group !== lastGroup) {
          // 与上一组之间留粗缝：整组下移
          shift(child, GROUP_GAP);
          cursor += GROUP_GAP;
        }
        if (height > 0) lastGroup = child.group;
        cursor += height;
      }
      const inner = cursor - innerTop;
      const height = cursor - y + (inner > 0 && active ? GAP : 0);
      boxes.set(item, { y0: y, y1: y + height, headY1: y + (active ? item.head : 0), active });
      return height > 0.01 ? height + (item.trunk ? 0 : GAP) : 0;
    };
    place(model.root, top);
    segments.push({ a, b, boxes });
  }
  return segments;
}

function exitText(exit) {
  if (!exit || exit.kind === "撤" || exit.kind === "改名") return "";
  return exit.to.length ? `改隶${exit.to.map((item) => item.title).join("、")}` : "去向未载";
}

// ── 绘制
function render(raw) {
  const model = prepare(raw);
  const { x, invert } = buildTimeScale(model);
  const stripLanes = buildStrips(model);
  const stripRowH = 9;
  const stripHeight = d3.sum(stripLanes, (lane) => lane.rows * (stripRowH + 1.5)) + 3;
  const top = 150;
  const segments = stackLayout(model, top, stripHeight);
  const massBottom = d3.max(segments, (segment) => segment.boxes.get(model.root).y1);
  const exitAreaBottom = massBottom + 150;
  const axisY = exitAreaBottom + 110;
  const height = axisY + 96;
  svg.attr("width", WIDTH).attr("height", height).attr("viewBox", `0 0 ${WIDTH} ${height}`);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const hatch = defs.append("pattern").attr("id", "dual-parent-n").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2.2).attr("height", 6).attr("fill", GOLD).attr("opacity", 0.9);
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill-n").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#d6a35c");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#c8924a");

  const root = svg.append("g");
  const gridLayer = root.append("g");
  const tailLayer = root.append("g");
  const massLayer = root.append("g");
  const linkLayer = root.append("g");
  const labelLayer = root.append("g").style("pointer-events", "none");
  const overlay = root.append("g");

  // 分期表头
  const phaseTop = 20;
  const phaseH = 58;
  PHASES.forEach((phase, index) => {
    const x0 = x(phase.from);
    const x1 = x(phase.to);
    const width = x1 - x0;
    gridLayer.append("rect").attr("x", x0).attr("y", phaseTop).attr("width", Math.max(1, width)).attr("height", phaseH)
      .attr("fill", "url(#phase-fill-n)").attr("opacity", index % 2 ? 0.86 : 1);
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
        .attr("stroke", GOLD).attr("stroke-dasharray", "2 4").attr("opacity", 0.7);
    }
  });
  const lastPhase = PHASES.at(-1);
  gridLayer.append("rect").attr("x", x(lastPhase.to)).attr("y", phaseTop).attr("width", x(END) - x(lastPhase.to))
    .attr("height", phaseH).attr("fill", "#a8864f");

  // ── 色带：先画外层，再画内层，内层压在外层之上，只留细缝。
  const pointsOf = (item, key0, key1) => {
    const points = [];
    segments.forEach((segment, index) => {
      const box = segment.boxes.get(item);
      const xa = x(segment.a);
      const xb = x(segment.b);
      const ease = Math.min(EASE, (xb - xa) / 3);
      points.push([index === 0 ? xa : xa + ease, box[key0], box[key1]]);
      points.push([index === segments.length - 1 ? xb : xb - ease, box[key0], box[key1]]);
    });
    return points;
  };
  const area = d3.area().x((point) => point[0]).y0((point) => point[1]).y1((point) => point[2]).curve(d3.curveMonotoneX);
  const ordered = model.nodes.slice().sort((a, b) => a.depth - b.depth);
  for (const item of ordered) {
    const palette = GROUP_FILL[item.group];
    const fill = item.trunk ? DEPTH_FILL[0]
      : item.children.length ? palette[0] : palette[Math.min(item.depth, 3)];
    massLayer.append("path").attr("class", "band").attr("d", area(pointsOf(item, "y0", "y1")))
      .attr("fill", fill).datum({ item });
    // 有下级的，顶层（机构自身）略深，与其下级子带区分
    if (item.children.length && !item.trunk) {
      massLayer.append("path").attr("d", area(pointsOf(item, "y0", "headY1"))).attr("fill", "rgba(40, 8, 6, 0.18)")
        .style("pointer-events", "none");
    }
  }

  // 分隶：在该时段子带上加斜纹
  for (const item of model.nodes) {
    for (const segment of segments) {
      const hit = orgAt(item, (segment.a + segment.b) / 2);
      if (!hit || hit.interval.parents.length < 2) continue;
      const box = segment.boxes.get(item);
      massLayer.append("rect").attr("x", x(segment.a)).attr("y", box.y0).attr("width", x(segment.b) - x(segment.a))
        .attr("height", item.children.length ? box.headY1 - box.y0 : box.y1 - box.y0)
        .attr("fill", "url(#dual-parent-n)").attr("opacity", 0.55).style("pointer-events", "none");
    }
  }

  // ── 名称：每段在任的起点写在子带内；长段每隔一段重写一次。
  // 名称避让：与已写名称重叠的不再写（首段名称优先）
  const placedLabels = [];
  const labelFits = (x0, y0, w, h) => {
    if (placedLabels.some((r) => x0 < r.x1 && x0 + w > r.x0 && y0 < r.y1 && y0 + h > r.y0)) return false;
    placedLabels.push({ x0, y0, x1: x0 + w, y1: y0 + h });
    return true;
  };
  const trunkBox = (moment) => segments.find((segment) => segment.a <= moment + EPS && moment < segment.b - EPS)?.boxes.get(model.root);
  const labelJobs = [];
  for (const item of model.nodes) {
    const runs = [];
    for (const segment of segments) {
      const hit = orgAt(item, (segment.a + segment.b) / 2);
      const last = runs.at(-1);
      if (hit && last && last.org === hit.org && Math.abs(last.b - segment.a) < EPS) last.b = segment.b;
      else if (hit) runs.push({ org: hit.org, a: segment.a, b: segment.b });
    }
    for (const run of runs) {
      const size = item.trunk ? 19 : item.children.length ? (item.head >= 16 ? 13 : 10) : item.depth >= 2 ? 8.5 : 9.5;
      const firstSegment = segments.find((segment) => Math.abs(segment.a - run.a) < EPS);
      const x0 = x(run.a) + EASE + 3;
      const x1 = x(run.b) - EASE;
      const width = textWidth(run.org.title, size);
      const draw = (px, opacity) => {
        const segment = segments.find((item2) => x(item2.a) <= px && px < x(item2.b)) || firstSegment;
        const box = segment.boxes.get(item);
        const cy = (box.y0 + (item.children.length ? box.headY1 : box.y1)) / 2;
        if ((item.children.length ? box.headY1 - box.y0 : box.y1 - box.y0) < 6) return;
        if (!labelFits(px, cy - size * 0.5, textWidth(run.org.title, size), size)) return;
        labelLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", cy + size * 0.36).attr("font-size", size)
          .attr("opacity", opacity).attr("letter-spacing", item.trunk ? 5 : item.head >= 16 ? 2 : 0.5)
          .style("font-family", item.head >= 16 || item.trunk ? "FZQingKeBenYueSongS, Songti SC, serif" : null).text(run.org.title);
      };
      if (x1 - x0 < width * 0.8) continue;
      labelJobs.push({ order: item.depth, px: x0, draw: () => draw(x0, 0.95) });
      for (let px = x0 + 560; px < x1 - width - 30; px += 560) labelJobs.push({ order: 10 + item.depth, px, draw: () => draw(px, 0.55) });
    }
  }
  // 层级高的、段首的先占位
  labelJobs.sort((a, b) => a.order - b.order || a.px - b.px).forEach((job) => job.draw());

  // 左侧分组名（取 960 年时各组在三司色带内的位置）
  const firstSegment = segments[0];
  for (const [group] of Object.entries(GROUP_FILL)) {
    const members = model.root.children.filter((child) => child.group === group);
    const boxes = members.map((child) => firstSegment.boxes.get(child)).filter((box) => box && box.y1 - box.y0 > 0.5);
    const later = boxes.length ? boxes : members.map((child) => segments.find((segment) => segment.boxes.get(child).y1 - segment.boxes.get(child).y0 > 0.5)?.boxes.get(child)).filter(Boolean);
    if (!later.length) continue;
    const y0 = d3.min(later, (box) => box.y0);
    const y1 = d3.max(later, (box) => box.y1);
    gridLayer.append("line").attr("x1", LEFT - 6).attr("x2", LEFT - 6).attr("y1", y0 + 1).attr("y2", y1 - 1)
      .attr("stroke", GROUP_FILL[group][0]).attr("stroke-width", 2);
    const chars = [...group];
    const text = gridLayer.append("text").attr("class", "section-label").attr("font-size", 13).attr("text-anchor", "middle");
    chars.forEach((ch, index) => text.append("tspan").attr("x", LEFT - 20)
      .attr("y", (y0 + y1) / 2 + (index - (chars.length - 1) / 2) * 15 + 4.5).text(ch));
  }

  // ── 长官、副贰：写在三司色带顶层之内
  const trunkTop = top + model.root.head;
  stripLanes.forEach((lane, laneIndex) => {
    const laneTop = trunkTop + d3.sum(stripLanes.slice(0, laneIndex), (item) => item.rows * (stripRowH + 1.5));
    labelLayer.append("text").attr("class", "note").attr("x", LEFT - 6).attr("y", laneTop + 7.5).attr("text-anchor", "end")
      .attr("font-size", 9.5).text(lane.label);
    for (const segment of lane.segments) {
      const x0 = x(segment.start);
      const x1 = Math.max(x0 + 2, x(Math.min(segment.end, 1082.3846)));
      const y = laneTop + segment.row * (stripRowH + 1.5);
      massLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", stripRowH)
        .attr("rx", 1.5).attr("fill", STRIP_FILL[lane.label]).datum({ strip: segment });
      const label = segment.name;
      if (x1 - x0 > textWidth(label, 8) + 6) {
        labelLayer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y + 7).attr("font-size", 8).text(label);
      }
    }
  });

  // ── 分合（前后演变）：子带之间的浅色弧带
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const centerAt = (item, moment, side) => {
    const probe = side === "before" ? moment - 0.0005 : moment + 0.0005;
    const segment = segments.find((candidate) => candidate.a <= probe && probe < candidate.b);
    const box = segment?.boxes.get(item);
    if (!box || !box.active) return null;
    return { y: (box.y0 + (item.children.length ? box.headY1 : box.y1)) / 2, h: (item.children.length ? box.headY1 : box.y1) - box.y0 };
  };
  const drawn = new Set();
  for (const link of model.links) {
    const sources = model.nodeByOrg.has(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = model.nodeByOrg.has(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = model.nodeByOrg.get(source);
      const b = model.nodeByOrg.get(target);
      if (!a || !b || a === b) continue;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const from = centerAt(a, link.moment, "before");
      const to = centerAt(b, link.moment, "after");
      if (!from || !to) continue;
      const mx = x(link.moment);
      const span = Math.min(30, 10 + Math.abs(to.y - from.y) * 0.25);
      linkLayer.append("path")
        .attr("d", `M${mx - span},${from.y} C${mx - 2},${from.y} ${mx + 2},${to.y} ${mx + span},${to.y}`)
        .attr("fill", "none").attr("stroke", "#f3d2bf").attr("stroke-opacity", 0.55)
        .attr("stroke-width", Math.max(1.2, Math.min(from.h, to.h) * 0.55)).attr("stroke-linecap", "round")
        .append("title").text(`${link.time}：${link.sourceTitle} → ${link.targetTitle}（${link.event}）`);
    }
  }

  // ── 改隶他司：子带自主流下缘分出，汇到去向名下（同一时刻、同一去向合为一股）
  const exits = [];
  for (const item of model.nodes) for (const org of item.orgs) for (const interval of org.intervals) {
    if (interval.exit?.kind !== "移出") continue;
    const toIds = interval.exit.to.map((to) => to.id);
    if (!toIds.length) continue; // 去向未载的只随色带收拢
    if (toIds.every((id) => model.nodeByOrg.has(id))) continue; // 随上级一并移出
    exits.push({ item, org, interval, dest: exitText(interval.exit) });
  }
  const exitGroups = d3.groups(exits, (entry) => `${entry.interval.end.toFixed(4)}|${entry.dest}`);
  const destSlots = [];
  for (const [key, entries] of exitGroups.sort((a, b) => a[1][0].interval.end - b[1][0].interval.end)) {
    const moment = entries[0].interval.end;
    const mx = x(moment);
    const box = trunkBox(moment - 0.0005);
    const baseY = (box?.y1 ?? massBottom) + 26;
    const labelLines = [entries[0].dest, entries.map((entry) => entry.org.title).join("、")];
    const labelWidth = Math.max(textWidth(labelLines[0], 11), textWidth(labelLines[1], 9)) + 10;
    let row = 0;
    while (destSlots.some((slot) => slot.row === row && !(mx + 40 > slot.x1 || mx + 40 + labelWidth < slot.x0))) row += 1;
    const destX = mx + 40;
    const destY = baseY + row * 34;
    destSlots.push({ row, x0: destX, x1: destX + labelWidth });
    for (const entry of entries) {
      const from = centerAt(entry.item, moment, "before");
      if (!from) continue;
      tailLayer.append("path")
        .attr("d", `M${mx - 16},${from.y} C${mx + 10},${from.y} ${destX - 26},${destY} ${destX - 2},${destY}`)
        .attr("fill", "none").attr("stroke", GROUP_FILL[entry.item.group]?.[1] || DEPTH_FILL[2]).attr("stroke-opacity", 0.6)
        .attr("stroke-width", Math.max(1.4, Math.min(from.h, 8))).attr("stroke-linecap", "round");
    }
    labelLayer.append("text").attr("class", "note note-exit").attr("x", destX + 2).attr("y", destY + 4).attr("font-size", 11)
      .attr("font-weight", "bold").text(labelLines[0]);
    labelLayer.append("text").attr("class", "note").attr("x", destX + 2).attr("y", destY + 16).attr("font-size", 9)
      .text(labelLines[1].length > 30 ? `${labelLines[1].slice(0, 29)}…` : labelLines[1]);
  }
  // 三司罢归户部
  const endBox = trunkBox(1082.3);
  if (endBox) {
    labelLayer.append("text").attr("class", "note note-exit").attr("x", x(1082.3846) + 14).attr("y", (endBox.y0 + top + model.root.head) / 2 + 4)
      .attr("font-size", 12).attr("font-weight", "bold").text("→ 罢三司，职归尚书省户部");
  }

  // ── 三司记事（色带上方）
  const annotateTypes = new Set(["establish", "abolish", "rename", "merge", "split", "restore", "staffing_change", "reorganize"]);
  const occupied = [[], []];
  const trunkEvents = model.root.orgs.flatMap((org) => org.events)
    .filter((event) => (annotateTypes.has(event.type) || event.effect !== "preserve") && !event.event.startsWith("所属"))
    .sort((a, b) => a.moment - b.moment);
  for (const event of trunkEvents) {
    const px = x(event.moment);
    const text = event.event.length > 15 ? `${event.event.slice(0, 14)}…` : event.event;
    const date = shortDate(event.moment, event.month, event.leap);
    const width = textWidth(date, 9.5) + textWidth(text, 9.5) + 10;
    const alignEnd = px + width > x(END) + RIGHT - 16;
    const left = alignEnd ? px - width - 4 : px;
    const line = occupied.findIndex((spans) => spans.every(([a, b]) => left + width <= a || left >= b));
    if (line < 0) continue;
    occupied[line].push([left - 2, left + width + 6]);
    labelLayer.append("path").attr("d", `M${px - 3},${top - 5} L${px + 3},${top - 5} L${px},${top - 1} Z`).attr("fill", DEPTH_FILL[1]);
    const t = labelLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", top - 8 - line * 12).attr("font-size", 9.5);
    t.append("tspan").attr("class", "date").text(`${date} `);
    t.append("tspan").text(text);
  }

  // ── 底部时间轴、节点与史料卡片
  const axis = root.append("g");
  axis.append("line").attr("x1", LEFT - 10).attr("x2", x(END)).attr("y1", axisY).attr("y2", axisY).attr("stroke", DEPTH_FILL[0]).attr("stroke-width", 2);
  for (let year = 960; year < END; year += 10) {
    axis.append("line").attr("x1", x(year)).attr("x2", x(year)).attr("y1", axisY - 4).attr("y2", axisY).attr("stroke", DEPTH_FILL[0]);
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
    axis.append("circle").attr("cx", px).attr("cy", axisY).attr("r", 4.5).attr("fill", DEPTH_FILL[0]);
    axis.append("line").attr("x1", px).attr("x2", px).attr("y1", axisY).attr("y2", y + 2).attr("stroke", DEPTH_FILL[0]).attr("opacity", 0.5);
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
      .attr("fill", "none").attr("stroke", DEPTH_FILL[0]).attr("stroke-width", 0.8).attr("opacity", 0.6);
    axis.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", cardH).attr("fill", "#fffaf1").attr("stroke", "#cdb99b");
    axis.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", 20).attr("fill", "#efe4d0");
    axis.append("text").attr("class", "card-title").attr("x", cx + 10).attr("y", cy + 14).attr("font-size", 11.5).text(card.title);
    card.lines.forEach((line, index) => {
      axis.append("text").attr("class", "card-text").attr("x", cx + 12).attr("y", cy + 38 + index * 18).attr("font-size", 11.5).text(line);
    });
  }

  // ── 交互
  const cursor = overlay.append("g").style("display", "none").style("pointer-events", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, svg.node());
    if (px < LEFT || px > x(END) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).text(`${Math.floor(invert(px))}年`);
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitAt = (datum, event) => {
    const moment = invert(d3.pointer(event, svg.node())[0]);
    if (datum.strip) return { html: stripHtml(datum.strip) };
    const hit = orgAt(datum.item, moment);
    return hit ? { html: bandHtml(model, hit, moment), org: hit.org } : null;
  };
  massLayer.selectAll(".band")
    .style("cursor", "pointer")
    .on("mouseenter mousemove", (event, datum) => {
      const hit = hitAt(datum, event);
      if (!hit) { hideTooltip(); return; }
      showTooltip(event, hit.html);
    })
    .on("mouseleave", hideTooltip)
    .on("click", (event, datum) => { const hit = hitAt(datum, event); if (hit?.org) openDrawer(model, hit.org); });
}

// ── 提示与详情
function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || "系统外机构").join("、") : "无（最高机构）";
}

function bandHtml(model, { org, interval }, moment) {
  const inside = Math.min(Math.max(moment, interval.start), interval.end - EPS);
  const staff = (model.staffByOrg.get(org.id) || [])
    .map((item) => ({ item, span: item.intervals.find((span) => span.start <= inside + EPS && inside < span.end - EPS) }))
    .filter(({ span }) => span);
  const exit = interval.exit
    ? interval.exit.kind === "撤" ? "撤销" : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}` : `移出三司系统，${exitText(interval.exit)}`
    : "";
  const children = model.orgs.filter((other) => other.intervals.some((span) => span.parents.includes(org.id) && span.start <= inside + EPS && inside < span.end - EPS));
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < END ? `（${Math.floor(interval.end)}）` : ""}</div>
    <div>隶属：${escapeHtml(parentsText(model, interval.parents))}${interval.parents.length > 1 ? "（分隶）" : ""}</div>
    ${children.length ? `<div>${Math.floor(inside)}年下辖：${escapeHtml(children.map((child) => child.title).join("、"))}</div>` : ""}
    ${exit ? `<div>结束：${escapeHtml(exit)}</div>` : ""}
    <div>${Math.floor(inside)}年编制：${staff.length ? "" : "未载"}</div>
    ${staff.length ? `<ul>${staff.slice(0, 8).map(({ item, span }) => `<li>${escapeHtml(item.title)} · ${escapeHtml(quotaText(span.quota, span.type))}</li>`).join("")}${staff.length > 8 ? `<li>…共 ${staff.length} 项</li>` : ""}</ul>` : ""}
    ${events.length ? `<div style="margin-top:4px">记载：</div><ul>${events.map((event) => `<li>${escapeHtml(event.time)}：${escapeHtml(event.event)}</li>`).join("")}</ul>` : ""}
    <div class="hint">点击查看全部记载与原文</div>`;
}

function stripHtml(segment) {
  const parts = segment.parts.map((part) => `<li>${escapeHtml(part.officialTitle)}（${escapeHtml(part.orgTitle)}）：${escapeHtml(part.startLabel)}—${escapeHtml(part.endLabel || "")} · ${escapeHtml(quotaText(part.quota, part.type))}</li>`);
  return `<h3>${escapeHtml(segment.name)}</h3><div class="muted">${escapeHtml(segment.strip)}</div><ul>${parts.join("")}</ul>`;
}

function showTooltip(event, html) {
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const pad = 14;
  const rect = tooltip.getBoundingClientRect();
  let left = event.clientX + pad;
  let topPx = event.clientY + pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (topPx + rect.height > window.innerHeight - 8) topPx = Math.max(8, window.innerHeight - rect.height - 8);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${topPx}px`;
}

function hideTooltip() { tooltip.hidden = true; }

function openDrawer(model, org) {
  hideTooltip();
  const intervals = org.intervals.map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit))}` : ""}</li>`).join("");
  const staff = (model.staffByOrg.get(org.id) || []).map((item) => `<li>${escapeHtml(item.title)}：${item.intervals.map((interval) => `${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}（${escapeHtml(quotaText(interval.quota, interval.type))}）`).join("；")}</li>`).join("");
  const events = org.events.map((event) => `<div class="event"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${event.quotes.map((quote) => `<blockquote>“${escapeHtml(quote.quotation.length > 160 ? `${quote.quotation.slice(0, 160)}……` : quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`).join("");
  drawerBody.innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>存续与隶属</h4><ul>${intervals}</ul>
    <h4>编制</h4>${staff ? `<ul>${staff}</ul>` : '<div class="muted">未载</div>'}
    <h4>记载与原文</h4>${events || '<div class="muted">无</div>'}`;
  drawer.hidden = false;
}

document.getElementById("drawer-close").addEventListener("click", () => { drawer.hidden = true; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer.hidden = true; });
document.getElementById("fit-width").addEventListener("change", (event) => {
  document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
});

function renderLegend() {
  const items = [
    [`<rect width='30' height='14' fill='${DEPTH_FILL[0]}'/><rect y='5' width='30' height='4' fill='${DEPTH_FILL[1]}'/><rect y='10' width='30' height='3' fill='${DEPTH_FILL[2]}'/>`, "上级色带内含其下级子带"],
    [`<path d='M0,2 L8,2 C16,2 16,12 30,12 L30,14 C14,14 14,5 0,5 Z' fill='${DEPTH_FILL[1]}'/>`, "粗细随在任机构伸缩"],
    ["<path d='M0,3 C12,3 18,11 30,11' stroke='#e7b9a2' stroke-width='3' fill='none'/>", "分合、改置"],
    [`<path d='M0,3 C12,3 18,12 30,12' stroke='${DEPTH_FILL[2]}' stroke-opacity='.6' stroke-width='3' fill='none'/>`, "改隶他司，分流而出"],
    [`<rect width='30' height='10' fill='${DEPTH_FILL[2]}'/><rect width='30' height='10' fill='url(#dual-parent-n)'/>`, "分隶两个上级"],
    [`<rect width='30' height='10' rx='2' fill='${STRIP_FILL.长官}'/>`, "长官、副贰"],
  ];
  document.getElementById("legend").innerHTML = items.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
}

renderLegend();
fetch("./data/sansi-evolution.json", { cache: "no-store" })
  .then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
  .then(render)
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });
