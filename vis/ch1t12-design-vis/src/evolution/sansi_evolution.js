// 宋代三司机构设置沿革图：横轴为时间，每个机构一条色带；色带粗细表示层级，
// 分合用曲线相连，改隶出三司系统的渐隐并注去向；长官与副贰另起细条，编制变化以小三角标出。
// 数据由 scripts/build_sansi_evolution.mjs 依截面引擎生成（public/data/sansi-evolution.json）。

import * as d3 from "d3";
import "./sansi_evolution.css";

const START = 960;
const END = 1083;
const WIDTH = 2600;
const LEFT = 118;
const RIGHT = 150;
const EPS = 1e-6;

const COLORS = {
  trunk: "#761d18",
  bu: "#8c2a22",
  ji: "#b0503f",
  head: "#9f3d31",
  leaf: "#b5604e",
  strip: "#c47a4f",
  gold: "#c8934a",
};

// 长官体制分段（与 vis/reports/2026-09-28-三司整体变化.md 一致）。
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

// 层级树：每个节点占一行（同一行的实体须前后相接，如三司与总计司、盐铁与左计司），
// 有 children 的节点是“块”——块的底色随时间把在任的下级全部包住，层级即由包含关系表达。
// group 为三司之下的分组，标在左侧。
const leaf = (titles, h = 6, extra = {}) => ({ titles: [].concat(titles), h, ...extra });
const TREE = {
  titles: ["三司", "总计司"], h: 40, strips: true, children: [
    { titles: ["盐铁", "左计司"], h: 20, group: "三部", children: [leaf("盐铁凭由司"), leaf(["三司盐铁勾院", "左计勾院"])] },
    {
      titles: ["度支"], h: 20, group: "三部", children: [
        leaf("度支凭由司"), leaf("发运案"),
        { titles: ["百官案"], h: 6, children: [leaf("药蜜库", 5)] },
        leaf("骑案"), leaf("斛斗案"), leaf("三司度支勾院"),
      ],
    },
    {
      titles: ["户部", "右计司"], h: 20, group: "三部", children: [
        leaf("户部凭由司"),
        ...["衣料案", "两税案", "修造案", "曲案", "衣粮案", "上供案"].map((title) => leaf(title)),
        leaf(["三司户部勾院", "右计勾院"]),
      ],
    },
    leaf("盐铁、户部勾院", 8, { group: "勾院" }),
    leaf(["三司勾院", "三司都勾院"], 11, { group: "勾院" }),
    { titles: ["三司开拆司"], h: 13, group: "子司", children: ["发放司", "勾凿司", "催驱司", "受事司", "帐籍司"].map((title) => leaf(title)) },
    { titles: ["三司都磨勘司"], h: 13, group: "子司", children: [leaf("主辖支收司"), leaf("拘收司")] },
    leaf(["三司都凭由司", "三司都理欠、凭由司"], 9, { group: "子司" }),
    leaf(["征欠司", "蠲纳司", "三司都理欠司"], 9, { group: "子司" }),
    { titles: ["提举三司帐司、勾院磨勘司"], h: 12, group: "子司", children: [leaf("印司"), leaf("知杂司")] },
    ...[["勾簿司", "三司承受御宝凭由司"], "三司衙司", "三司使厅", "三司推勘院", "课利司", ["行在三司", "金耀门书库"], "三司河渠司"]
      .map((titles) => leaf(titles, 7, { group: "子司" })),
    { titles: ["左藏库"], h: 13, group: "库务", children: ["左藏钱库", "左藏金银库", "左藏丝绵库", "左藏生色匹帛、杂色匹帛库", "左藏南库"].map((title) => leaf(title, 5)) },
    leaf(["粮料院", "马军粮料院"], 7, { group: "库务" }),
    leaf("步军粮料院", 7, { group: "库务" }),
    { titles: ["东、西八作司"], h: 11, group: "库务", children: [leaf("东八作司", 5), leaf("西八作司", 5)] },
    ...["祗候库", "布库", "在京斗秤务", "西染院", "作坊物料库", "京西河洛抽税竹木务", "事材场", "东西退材场",
      "东水碾磨务", "西水碾磨务", "大通门水磨务", "弓弩院"].map((title) => leaf(title, 7, { group: "库务" })),
    { titles: ["都提举市易司"], h: 12, group: "市易", children: ["诸路州军市易务", "在京市易东务上界", "抵当所"].map((title) => leaf(title, 5)) },
  ],
};

// 长官、副贰细条：同名官职跨机构合并（三部使、三部副使）。
const STRIPS = [
  {
    label: "长官", groups: [
      { name: "三司使", members: [["三司", "三司使"]] },
      { name: "三部使（盐铁、度支、户部使）", members: [["盐铁", "盐铁使"], ["度支", "度支使"], ["户部", "户部使"]] },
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

// “三部勾院”等统称在图上即三条勾院。
const COLLECTIVE_ALIASES = {
  "三部勾院": ["三司盐铁勾院", "三司度支勾院", "三司户部勾院"],
  "三部凭由司": ["盐铁凭由司", "度支凭由司", "户部凭由司"],
  "在京粮料院": ["粮料院"],
};

const svg = d3.select("#chart");
const tooltip = document.getElementById("tooltip");
const drawer = document.getElementById("drawer");
const drawerBody = document.getElementById("drawer-body");

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const textWidth = (text, size) => [...String(text)].reduce((sum, ch) => sum + (/[\x00-\xff]/.test(ch) ? size * 0.55 : size), 0);

function shortDate(moment, month = null, leap = false) {
  const year = Math.floor(moment + EPS);
  return month ? `${year}.${leap ? "闰" : ""}${month}` : `${year}`;
}

function quotaText(quota, type) {
  const count = quota === "" || quota == null ? "员额未载" : `${quota}员`;
  return type ? `${count}（${type}）` : count;
}

// ── 时间比例尺：变化越密的年份越宽；年内按变化时刻等距与线性各半，避免同年多步挤在一起。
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
  const total = d3.sum(weights);
  const unit = (WIDTH - LEFT - RIGHT) / total;
  const offsets = d3.cumsum([0, ...weights]);
  const knotsByYear = new Map();
  for (const [year, list] of byYear) {
    const fractions = [...new Set(list.map((moment) => moment - year))].filter((f) => f > EPS && f < 1 - EPS).sort((a, b) => a - b);
    const knots = fractions.map((f, index) => [f, 0.5 * f + 0.5 * (index + 1) / (fractions.length + 1)]);
    knotsByYear.set(year, [[0, 0], ...knots, [1, 1]]);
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
  // 反查：取样后二分。
  const samples = d3.range(START, END, 0.002).map((moment) => [x(moment), moment]);
  const invert = (px) => {
    const index = d3.bisector((sample) => sample[0]).center(samples, px);
    return samples[Math.max(0, Math.min(samples.length - 1, index))][1];
  };
  return { x, invert };
}

// ── 数据整理
function prepare(data) {
  const orgByTitle = new Map(data.orgs.map((org) => [org.title, org]));
  const orgById = new Map(data.orgs.map((org) => [org.id, org]));
  const staffByOrg = d3.group(data.staff, (item) => item.org);
  // 因改名退出的（三司→总计司→三司），结束方式记为改名而非撤。
  for (const org of data.orgs) {
    for (const interval of org.intervals) {
      if (interval.exit?.kind !== "撤") continue;
      const rename = data.links.find((link) => link.source === org.id && link.kind === "rename"
        && Math.abs(link.moment - interval.end) < 0.02);
      if (rename) interval.exit = { kind: "改名", to: [{ id: rename.target, title: rename.targetTitle }] };
    }
  }
  return { ...data, orgByTitle, orgById, staffByOrg };
}

function unionIntervals(intervals) {
  const sorted = intervals.slice().sort((a, b) => a.start - b.start);
  const merged = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end + EPS) {
      last.end = Math.max(last.end, interval.end);
      last.parts.push(interval);
    } else merged.push({ start: interval.start, end: interval.end, parts: [interval] });
  }
  return merged;
}

// ── 布局：按层级树自上而下排行，记下每个块包住的下级行。
const LABEL_SPACE = 10;

function layout(model, x) {
  const placed = new Map();
  const lanes = [];
  const groups = [];
  const used = new Set();
  let stripInfo = null;
  let y = 156;
  const visit = (node, depth, parent) => {
    const orgs = node.titles.map((title) => model.orgByTitle.get(title)).filter(Boolean);
    orgs.forEach((org) => used.add(org.id));
    const isBlock = Boolean(node.children?.length);
    const labelAbove = node.h < 12;
    const top = y;
    if (labelAbove) y += LABEL_SPACE;
    const lane = { node, orgs, depth, isBlock, labelAbove, top, y, h: node.h, parent, children: [], group: node.group };
    lanes.push(lane);
    parent?.children.push(lane);
    for (const org of orgs) placed.set(org.id, { y: lane.y, h: lane.h, lane });
    y += node.h + 3;
    if (node.strips) {
      stripInfo = buildStrips(model, x, y + 3);
      y = stripInfo.bottom + 6;
    }
    lane.headerBottom = y;
    if (isBlock) {
      let group = null;
      for (const child of node.children) {
        if (depth === 0 && child.group !== group) {
          if (group !== null) y += 12;
          groups.push({ label: child.group, top: y, bottom: y });
          group = child.group;
        }
        visit(child, depth + 1, lane);
        if (depth === 0) groups.at(-1).bottom = y;
      }
      y += depth === 0 ? 10 : 5;
    }
    lane.bottom = y;
  };
  visit(TREE, 0, null);
  const rest = model.orgs.filter((org) => !used.has(org.id));
  if (rest.length) console.warn("未排入层级树的机构：", rest.map((org) => org.title));
  return { placed, lanes, groups, stripInfo, trunk: lanes[0], bodyBottom: y + 6 };
}

const laneActiveAt = (lane, moment) => lane.orgs.some((org) => org.intervals.some((interval) => interval.start <= moment + EPS && moment < interval.end - EPS));
const laneIntervals = (lane) => unionIntervals(lane.orgs.flatMap((org) => org.intervals));
const descendantsOf = (lane) => lane.children.flatMap((child) => [child, ...descendantsOf(child)]);

// 块的轮廓：块在任期间，底边随下级增设向下展开（只扩不缩），转折处用曲线过渡。
function blockEnvelopes(lane, x) {
  const descendants = descendantsOf(lane);
  const pad = lane.depth === 0 ? 8 : 4;
  const minBottom = lane.headerBottom + (lane.depth === 0 ? 2 : 1);
  return laneIntervals(lane).map(({ start, end }) => {
    const cuts = new Set([start, end]);
    for (const child of descendants) {
      for (const org of child.orgs) for (const interval of org.intervals) {
        for (const moment of [interval.start, interval.end]) if (moment > start + EPS && moment < end - EPS) cuts.add(moment);
      }
    }
    const moments = [...cuts].sort((a, b) => a - b);
    const segments = [];
    for (let index = 0; index + 1 < moments.length; index += 1) {
      const a = moments[index];
      const b = moments[index + 1];
      const mid = (a + b) / 2;
      const bottoms = descendants.filter((child) => laneActiveAt(child, mid)).map((child) => child.y + child.h + pad);
      // 只扩不缩：下级增设时块向下展开，下级中途撤并不回缩，避免轮廓忽上忽下。
      const bottom = Math.max(minBottom, segments.at(-1)?.bottom ?? minBottom, ...bottoms);
      const last = segments.at(-1);
      if (last && Math.abs(last.bottom - bottom) < 0.5) last.b = b;
      else segments.push({ a, b, bottom });
    }
    const points = [];
    segments.forEach((segment, index) => {
      const xa = x(segment.a);
      const xb = x(segment.b);
      const ease = Math.min(7, (xb - xa) / 3);
      points.push([index === 0 ? xa : xa + ease, segment.bottom]);
      points.push([index === segments.length - 1 ? xb : xb - ease, segment.bottom]);
    });
    return { start, end, top: lane.top - 2, points };
  });
}

function buildStrips(model, x, top) {
  const h = 10;
  const lanes = [];
  let y = top;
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
    // 同一细条内重叠的分到下一层。
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start)) {
      const extent = [x(segment.start), x(segment.end)];
      let index = rows.findIndex((row) => row.every(([a, b]) => extent[1] <= a + 0.5 || extent[0] >= b - 0.5));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(extent);
      segment.y = y + index * (h + 3);
      segment.h = h;
    }
    lanes.push({ label: strip.label, y, rows: rows.length, segments });
    y += rows.length * (h + 3) + 4;
  }
  return { lanes, bottom: y };
}

function exitText(exit) {
  if (!exit) return "";
  if (exit.kind === "撤" || exit.kind === "改名") return "";
  return exit.to.length ? `→ 改隶${exit.to.map((item) => item.title).join("、")}` : "→ 去向未载";
}

// ── 绘制
function render(raw) {
  const model = prepare(raw);
  const { x, invert } = buildTimeScale(model);
  const { placed, lanes, groups, stripInfo, trunk, bodyBottom } = layout(model, x);
  const axisY = bodyBottom + 118;
  const height = axisY + 96;
  svg.attr("width", WIDTH).attr("height", height).attr("viewBox", `0 0 ${WIDTH} ${height}`);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const hatch = defs.append("pattern").attr("id", "dual-parent").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2.4).attr("height", 6).attr("fill", COLORS.gold).attr("opacity", 0.85);
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#d6a35c");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#c8924a");

  const root = svg.append("g");
  const gridLayer = root.append("g");
  // 分合曲线压在块底色之下，穿过其他块时自然淡化，不抢层级。
  const linkLayer = root.append("g");
  const envelopeLayer = root.append("g");
  const bandLayer = root.append("g");
  const noteLayer = root.append("g");
  const overlay = root.append("g");

  // 分期表头与分隔虚线
  const phaseTop = 20;
  const phaseH = 58;
  PHASES.forEach((phase, index) => {
    const x0 = x(phase.from);
    const x1 = x(phase.to);
    const g = gridLayer.append("g");
    g.append("rect").attr("x", x0).attr("y", phaseTop).attr("width", Math.max(1, x1 - x0)).attr("height", phaseH)
      .attr("fill", "url(#phase-fill)").attr("opacity", index % 2 ? 0.86 : 1);
    const width = x1 - x0;
    if (width > textWidth(phase.name, 22) + 20) {
      g.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 30)
        .attr("text-anchor", "middle").attr("font-size", 22).attr("letter-spacing", 4).text(phase.name);
      if (phase.sub && width > textWidth(phase.sub, 11) + 16) {
        g.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 48)
          .attr("text-anchor", "middle").attr("font-size", 11).text(phase.sub);
      }
    } else {
      // 窄分期竖排
      g.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 8)
        .attr("font-size", Math.min(10, Math.max(8, width - 6))).attr("writing-mode", "vertical-rl")
        .attr("text-anchor", "start").text(phase.name);
    }
    if (index > 0) {
      gridLayer.append("line").attr("x1", x0).attr("x2", x0).attr("y1", phaseTop).attr("y2", axisY)
        .attr("stroke", COLORS.gold).attr("stroke-dasharray", "2 4").attr("opacity", 0.7);
    }
  });
  const lastPhase = PHASES.at(-1);
  gridLayer.append("rect").attr("x", x(lastPhase.to)).attr("y", phaseTop).attr("width", x(END) - x(lastPhase.to))
    .attr("height", phaseH).attr("fill", "#a8864f");
  gridLayer.append("text").attr("class", "phase-name").attr("x", x(lastPhase.to) + 6).attr("y", phaseTop + 8)
    .attr("writing-mode", "vertical-rl").attr("font-size", 11).text("罢归户部");

  // 左侧分组
  for (const group of groups) {
    gridLayer.append("line").attr("x1", LEFT - 14).attr("x2", LEFT - 14).attr("y1", group.top).attr("y2", group.bottom - 2)
      .attr("stroke", COLORS.trunk).attr("stroke-width", 2);
    const size = 15;
    const chars = [...group.label];
    const mid = (group.top + group.bottom) / 2;
    const text = gridLayer.append("text").attr("class", "section-label").attr("font-size", size).attr("text-anchor", "middle");
    chars.forEach((ch, index) => {
      text.append("tspan").attr("x", LEFT - 40).attr("y", mid + (index - (chars.length - 1) / 2) * (size + 3) + size / 3).text(ch);
    });
  }

  // ── 块的底色：外层先画，内层叠在上面，层层包含。
  const blockFill = ["rgba(118, 29, 24, 0.07)", "rgba(140, 42, 34, 0.14)", "rgba(159, 61, 49, 0.18)"];
  const blockStroke = ["rgba(118, 29, 24, 0.28)", "rgba(140, 42, 34, 0.32)", "rgba(159, 61, 49, 0.3)"];
  for (const lane of lanes.filter((item) => item.isBlock).sort((a, b) => a.depth - b.depth)) {
    for (const envelope of blockEnvelopes(lane, x)) {
      const area = d3.area().x((point) => point[0]).y0(envelope.top).y1((point) => point[1]).curve(d3.curveMonotoneX);
      envelopeLayer.append("path").attr("d", area(envelope.points))
        .attr("fill", blockFill[Math.min(lane.depth, 2)]).attr("stroke", blockStroke[Math.min(lane.depth, 2)]).attr("stroke-width", 0.8);
    }
  }

  // ── 下级自上级分出：块内后设的下级，从上级色带下缘引出一道弧线（示例中的分叉）。
  const linkTargets = new Set(model.links.map((link) => `${link.target}:${link.moment.toFixed(3)}`));
  for (const lane of lanes.filter((item) => item.isBlock && item.depth > 0)) {
    const headerSpans = laneIntervals(lane);
    for (const child of lane.children) {
      for (const org of child.orgs) for (const interval of org.intervals) {
        const span = headerSpans.find((item) => item.start < interval.start - 0.01 && interval.start < item.end);
        const previous = org.intervals.find((other) => Math.abs(other.end - interval.start) < EPS);
        if (!span || previous || linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`)) continue;
        const px = x(interval.start);
        const y0 = lane.y + lane.h;
        const y1 = child.y + child.h / 2;
        envelopeLayer.append("path")
          .attr("d", `M${px - 22},${y0 - 1} C${px - 8},${y0} ${px - 10},${y1} ${px + 2},${y1}`)
          .attr("fill", "none").attr("stroke", COLORS.leaf).attr("stroke-width", Math.max(1.5, child.h * 0.8)).attr("stroke-opacity", 0.55);
      }
    }
  }

  // ── 色带
  const laneColor = (lane) => lane.depth === 0 ? COLORS.trunk
    : lane.isBlock && lane.depth === 1 && lane.h >= 18 ? COLORS.bu
      : lane.isBlock || lane.h >= 9 ? COLORS.head : COLORS.leaf;
  const staffByOrg = model.staffByOrg;
  for (const org of model.orgs) {
    const place = placed.get(org.id);
    if (!place) continue;
    const lane = place.lane;
    const color = laneColor(lane);
    const inside = !lane.labelAbove;
    org.intervals.forEach((interval, index) => {
      const x0 = x(interval.start);
      const x1 = Math.max(x0 + 2, x(interval.end));
      const g = bandLayer.append("g").attr("class", "band").datum({ org, interval });
      let fill = color;
      if (interval.exit?.kind === "移出") {
        const id = `fade-${org.id}-${index}`;
        const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
        const fadeStart = Math.max(0, 1 - Math.min(40, (x1 - x0) * 0.5) / Math.max(1, x1 - x0));
        gradient.append("stop").attr("offset", fadeStart).attr("stop-color", color);
        gradient.append("stop").attr("offset", 1).attr("stop-color", color).attr("stop-opacity", 0.05);
        fill = `url(#${id})`;
      }
      g.append("rect").attr("x", x0).attr("y", place.y).attr("width", x1 - x0).attr("height", place.h)
        .attr("rx", Math.min(3, place.h / 2)).attr("fill", fill)
        .attr("opacity", org.title === "左计司" || org.title === "右计司" ? 0.72 : 1);
      if (interval.parents.length > 1) {
        g.append("rect").attr("x", x0).attr("y", place.y).attr("width", x1 - x0).attr("height", place.h)
          .attr("fill", "url(#dual-parent)").attr("opacity", 0.9);
      }
      // 名称：块首写在色带内，细线写在线上方；同一机构前后相接（只是隶属变了）不重写。
      const previous = org.intervals[index - 1];
      const continues = previous && Math.abs(previous.end - interval.start) < EPS;
      const size = inside ? Math.min(17, Math.max(10, place.h * 0.55)) : 9.5;
      const labelY = inside ? place.y + place.h / 2 + size * 0.36 : place.y - 3;
      const cls = inside ? "band-label" : "leaf-label";
      if (!continues && x1 - x0 > textWidth(org.title, size) * (inside ? 1 : 0.6) + (inside ? 12 : 0)) {
        noteLayer.append("text").attr("class", cls).attr("x", x0 + (inside ? 8 : 1)).attr("y", labelY).attr("font-size", size)
          .attr("letter-spacing", place.h > 30 ? 4 : 1)
          .style("font-family", place.h >= 18 ? "FZQingKeBenYueSongS, Songti SC, serif" : null).text(org.title);
      }
      for (let rx = x0 + 640; rx < x1 - textWidth(org.title, 9) - 40; rx += 640) {
        noteLayer.append("text").attr("class", cls).attr("opacity", inside ? 0.8 : 0.5).attr("x", rx).attr("y", inside ? place.y + place.h / 2 + 3.5 : labelY)
          .attr("font-size", inside ? Math.min(12, size) : 9).text(org.title);
      }
      // 结束方式
      const withParent = interval.exit?.kind === "移出" && interval.exit.to.length && interval.exit.to.every((to) => placed.has(to.id));
      const note = withParent || (interval.exit?.kind === "移出" && !interval.exit.to.length) ? "" : exitText(interval.exit);
      if (note) {
        noteLayer.append("text").attr("class", "note note-exit").attr("x", x1 + 4).attr("y", place.y + place.h / 2 + 3.5)
          .attr("font-size", 9.5).text(note);
      } else if (interval.exit?.kind === "撤" && interval.end < END - 0.5) {
        bandLayer.append("line").attr("x1", x1).attr("x2", x1).attr("y1", place.y - 2).attr("y2", place.y + place.h + 2)
          .attr("stroke", color).attr("stroke-width", 1.4);
      }
    });

    // 在三司系统内改隶（不含三司、总计司之间的改名）：小圆点
    const renameTitles = new Set(["三司", "总计司"]);
    org.intervals.forEach((interval, index) => {
      const previous = org.intervals[index - 1];
      if (!previous || Math.abs(previous.end - interval.start) > EPS || renameTitles.has(org.title)) return;
      const onlyRename = [...previous.parents, ...interval.parents].every((id) => renameTitles.has(model.orgById.get(id)?.title))
        && previous.parents.length === interval.parents.length;
      if (onlyRename) return;
      noteLayer.append("circle").attr("cx", x(interval.start)).attr("cy", place.y + place.h / 2).attr("r", Math.max(2, place.h / 2.6))
        .attr("fill", "#fff").attr("stroke", COLORS.gold).attr("stroke-width", 1.2);
    });

    // 编制变化：色带下缘小三角
    const boundaries = new Set(org.intervals.flatMap((interval) => [interval.start.toFixed(5), interval.end.toFixed(5)]));
    const changes = new Map();
    for (const item of staffByOrg.get(org.id) || []) {
      for (const interval of item.intervals) {
        for (const [moment, sign] of [[interval.start, "+"], [interval.end, "-"]]) {
          if (moment >= END - 0.5 || boundaries.has(moment.toFixed(5))) continue;
          const key = moment.toFixed(5);
          if (!changes.has(key)) changes.set(key, { moment, items: [] });
          changes.get(key).items.push({ sign, item, interval });
        }
      }
    }
    for (const change of changes.values()) {
      const cx = x(change.moment);
      const baseY = place.y + place.h;
      noteLayer.append("path").attr("d", `M${cx - 3.2},${baseY + 5.5} L${cx + 3.2},${baseY + 5.5} L${cx},${baseY + 0.8} Z`)
        .attr("fill", COLORS.gold).style("pointer-events", "all").style("cursor", "help")
        .datum({ org, change })
        .on("mouseenter", (event, datum) => showTooltip(event, staffChangeHtml(datum.org, datum.change)))
        .on("mousemove", moveTooltip).on("mouseleave", hideTooltip);
    }
  }

  // ── 分合曲线（前后演变）
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const externalNotes = new Map();
  const atBoundary = (orgId, moment, side) => model.orgById.get(orgId)?.intervals
    .some((interval) => Math.abs((side === "start" ? interval.start : interval.end) - moment) < 0.02);
  const addExternal = (orgId, moment, side, text) => {
    if (!atBoundary(orgId, moment, side)) return;
    const key = `${orgId}:${moment.toFixed(4)}:${side}`;
    if (!externalNotes.has(key)) externalNotes.set(key, { orgId, moment, side, texts: new Set() });
    externalNotes.get(key).texts.add(text);
  };
  const drawnPairs = new Set();
  for (const link of model.links) {
    const sources = placed.has(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = placed.has(link.target) ? [link.target] : aliasIds(link.targetTitle);
    if (!sources.length && !targets.length) continue;
    if (!sources.length) { targets.forEach((id) => addExternal(id, link.moment, "start", link.sourceTitle)); continue; }
    if (!targets.length) { sources.forEach((id) => addExternal(id, link.moment, "end", link.targetTitle)); continue; }
    for (const source of sources) for (const target of targets) {
      const a = placed.get(source);
      const b = placed.get(target);
      if (a.y === b.y) continue;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawnPairs.has(key)) continue;
      drawnPairs.add(key);
      const mx = x(link.moment);
      const ya = a.y + a.h / 2;
      const yb = b.y + b.h / 2;
      // 相邻行之间画成色带汇合；跨过其他块的只用细虚线示意来由。
      const far = Math.abs(yb - ya) > 60;
      const span = far ? Math.min(60, 14 + Math.abs(yb - ya) * 0.15) : Math.min(28, 8 + Math.abs(yb - ya) * 0.35);
      linkLayer.append("path")
        .attr("d", `M${mx - span},${ya} C${mx - 2},${ya} ${mx + 2},${yb} ${mx + span},${yb}`)
        .attr("fill", "none").attr("stroke", laneColor(b.lane))
        .attr("stroke-width", far ? 1.1 : Math.max(1.6, Math.min(a.h, b.h, 10) * 0.7))
        .attr("stroke-dasharray", far ? "3 3" : null)
        .attr("stroke-opacity", far ? 0.6 : 0.6).attr("stroke-linecap", "round")
        .append("title").text(`${link.time}：${link.sourceTitle} → ${link.targetTitle}（${link.event}）`);
    }
  }
  for (const note of externalNotes.values()) {
    const place = placed.get(note.orgId);
    const names = [...note.texts].join("、");
    const px = x(note.moment);
    if (note.side === "start") {
      const text = `由${names}`;
      noteLayer.append("text").attr("class", "note").attr("x", px - 4).attr("y", place.y + place.h / 2 + 3.2)
        .attr("text-anchor", "end").attr("font-size", 9).text(text.length > 18 ? `${text.slice(0, 17)}…` : text);
    } else {
      noteLayer.append("text").attr("class", "note note-exit").attr("x", px + 5).attr("y", place.y + place.h / 2 + 3.2)
        .attr("font-size", 9).text(`→ ${names}`);
    }
  }

  // ── 长官、副贰细条（在三司块内、三司色带之下）
  for (const lane of stripInfo?.lanes || []) {
    noteLayer.append("text").attr("class", "note").attr("x", LEFT - 4).attr("y", lane.y + 8.5).attr("text-anchor", "end")
      .attr("font-size", 10).text(lane.label);
    for (const segment of lane.segments) {
      const x0 = x(segment.start);
      const x1 = Math.max(x0 + 2, x(segment.end));
      const g = bandLayer.append("g").attr("class", "band").datum({ strip: segment });
      g.append("rect").attr("x", x0).attr("y", segment.y).attr("width", x1 - x0).attr("height", segment.h)
        .attr("rx", 2).attr("fill", lane.label === "长官" ? COLORS.strip : "#d49a6a");
      const label = segment.name.replace(/（.*?）/, "");
      if (x1 - x0 > textWidth(label, 9) + 8) {
        noteLayer.append("text").attr("class", "band-label").attr("x", x0 + 4).attr("y", segment.y + 8).attr("font-size", 9).text(label);
      }
    }
  }

  // ── 三司记事：写在三司色带上方（示例中的“1984.12 设立……”）
  const annotateTypes = new Set(["establish", "abolish", "rename", "merge", "split", "restore", "staffing_change", "reorganize"]);
  const occupied = [[], []];
  const trunkEvents = trunk.orgs.flatMap((org) => org.events)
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
    const ty = trunk.y - 8 - line * 12;
    noteLayer.append("path").attr("d", `M${px - 3},${trunk.y - 5} L${px + 3},${trunk.y - 5} L${px},${trunk.y - 1} Z`).attr("fill", COLORS.bu);
    const t = noteLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", ty).attr("font-size", 9.5);
    t.append("tspan").attr("class", "date").text(`${date} `);
    t.append("tspan").text(text);
  }

  // ── 底部时间轴、节点与史料卡片
  const axis = root.append("g");
  axis.append("line").attr("x1", LEFT - 10).attr("x2", x(END)).attr("y1", axisY).attr("y2", axisY)
    .attr("stroke", COLORS.trunk).attr("stroke-width", 2);
  for (let year = 960; year < END; year += 10) {
    axis.append("line").attr("x1", x(year)).attr("x2", x(year)).attr("y1", axisY - 4).attr("y2", axisY)
      .attr("stroke", COLORS.trunk);
    axis.append("text").attr("class", "axis-year").attr("x", x(year)).attr("y", axisY - 8).attr("text-anchor", "middle")
      .attr("font-size", 10).text(year);
  }
  const milestoneSpans = [[], []];
  for (const milestone of MILESTONES) {
    const px = x(milestone.moment);
    const width = Math.max(textWidth(milestone.date, 14), textWidth(milestone.text, 11)) + 12;
    let line = milestoneSpans.findIndex((spans) => spans.every(([a, b]) => px + width <= a || px - 4 >= b));
    if (line < 0) line = 1;
    milestoneSpans[line].push([px - 4, px + width]);
    const top = axisY + 12 + line * 42;
    axis.append("circle").attr("cx", px).attr("cy", axisY).attr("r", 4.5).attr("fill", COLORS.trunk);
    axis.append("line").attr("x1", px).attr("x2", px).attr("y1", axisY).attr("y2", top + 2).attr("stroke", COLORS.trunk).attr("opacity", 0.5);
    axis.append("rect").attr("x", px).attr("y", top + 20).attr("width", textWidth(milestone.text, 11) + 10).attr("height", 17)
      .attr("fill", COLORS.gold).attr("opacity", 0.18);
    axis.append("text").attr("class", "milestone-date").attr("x", px + 3).attr("y", top + 15).attr("font-size", 14).text(milestone.date);
    axis.append("text").attr("class", "milestone-text").attr("x", px + 5).attr("y", top + 32).attr("font-size", 11).text(milestone.text);
  }
  let cardRight = -Infinity;
  for (const card of CARDS) {
    const cx = Math.max(x(card.at), cardRight + 24);
    const cardW = Math.max(...card.lines.map((line) => textWidth(line, 11.5))) + 24;
    const cardH = 22 + card.lines.length * 18 + 8;
    const cy = axisY - cardH - 26;
    cardRight = cx + cardW;
    const g = axis.append("g");
    const anchorX = x(card.anchor);
    g.append("path").attr("d", `M${anchorX},${axisY - 2} L${anchorX},${cy + cardH + 10} L${cx + 20},${cy + cardH + 10} L${cx + 20},${cy + cardH}`)
      .attr("fill", "none").attr("stroke", COLORS.trunk).attr("stroke-width", 0.8).attr("opacity", 0.6);
    g.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", cardH)
      .attr("fill", "#fffaf1").attr("stroke", COLORS.line || "#cdb99b");
    g.append("rect").attr("x", cx).attr("y", cy).attr("width", cardW).attr("height", 20).attr("fill", "#efe4d0");
    g.append("text").attr("class", "card-title").attr("x", cx + 10).attr("y", cy + 14).attr("font-size", 11.5).text(card.title);
    card.lines.forEach((line, index) => {
      g.append("text").attr("class", "card-text").attr("x", cx + 12).attr("y", cy + 38 + index * 18).attr("font-size", 11.5).text(line);
    });
  }

  // ── 交互：悬停提示、竖向游标、点击详情
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, svg.node());
    if (px < LEFT || px > x(END) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    const moment = invert(px);
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).text(`${Math.floor(moment)}年`);
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  bandLayer.selectAll(".band")
    .on("mouseenter", (event, datum) => showTooltip(event, datum.strip ? stripHtml(datum.strip) : bandHtml(model, datum, invert(d3.pointer(event, svg.node())[0]))))
    .on("mousemove", (event, datum) => {
      if (!datum.strip) tooltip.innerHTML = bandHtml(model, datum, invert(d3.pointer(event, svg.node())[0]));
      moveTooltip(event);
    })
    .on("mouseleave", hideTooltip)
    .on("click", (event, datum) => { if (datum.org) openDrawer(model, datum.org); });
}

// ── 提示与详情
function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || "系统外机构").join("、") : "无（最高机构）";
}

function staffAt(model, orgId, moment) {
  return (model.staffByOrg.get(orgId) || [])
    .map((item) => ({ item, interval: item.intervals.find((interval) => interval.start <= moment + EPS && moment < interval.end - EPS) }))
    .filter(({ interval }) => interval);
}

function bandHtml(model, { org, interval }, moment) {
  const inside = Math.min(Math.max(moment, interval.start), interval.end - EPS);
  const staff = staffAt(model, org.id, inside);
  const exit = interval.exit
    ? interval.exit.kind === "撤" ? "撤销"
      : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}`
        : `移出三司系统，${exitText(interval.exit).replace("→ ", "")}`
    : "";
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < END ? `（${Math.floor(interval.end)}）` : ""}</div>
    <div>隶属：${escapeHtml(parentsText(model, interval.parents))}${interval.parents.length > 1 ? "（分隶）" : ""}</div>
    ${exit ? `<div>结束：${escapeHtml(exit)}</div>` : ""}
    <div>${Math.floor(inside)}年编制：${staff.length ? "" : "未载"}</div>
    ${staff.length ? `<ul>${staff.slice(0, 8).map(({ item, interval: s }) => `<li>${escapeHtml(item.title)} · ${escapeHtml(quotaText(s.quota, s.type))}</li>`).join("")}${staff.length > 8 ? `<li>…共 ${staff.length} 项</li>` : ""}</ul>` : ""}
    ${events.length ? `<div style="margin-top:4px">记载：</div><ul>${events.map((event) => `<li>${escapeHtml(event.time)}：${escapeHtml(event.event)}</li>`).join("")}</ul>` : ""}
    <div class="hint">点击查看全部记载与原文</div>`;
}

function stripHtml(segment) {
  const parts = segment.parts.map((part) => `<li>${escapeHtml(part.officialTitle)}（${escapeHtml(part.orgTitle)}）：${escapeHtml(part.startLabel)}—${escapeHtml(part.endLabel || "")} · ${escapeHtml(quotaText(part.quota, part.type))}</li>`);
  return `<h3>${escapeHtml(segment.name)}</h3><div class="muted">${escapeHtml(segment.strip)}</div><ul>${parts.join("")}</ul>`;
}

function staffChangeHtml(org, change) {
  const lines = [];
  const byItem = d3.group(change.items, (entry) => entry.item.official);
  for (const entries of byItem.values()) {
    const plus = entries.find((entry) => entry.sign === "+");
    const minus = entries.find((entry) => entry.sign === "-");
    const title = escapeHtml(entries[0].item.title);
    if (plus && minus) lines.push(`<li>${title}：${escapeHtml(quotaText(minus.interval.quota, ""))} → ${escapeHtml(quotaText(plus.interval.quota, plus.interval.type))}</li>`);
    else if (plus) lines.push(`<li>增 ${title} · ${escapeHtml(quotaText(plus.interval.quota, plus.interval.type))}</li>`);
    else lines.push(`<li>罢 ${title}</li>`);
  }
  const label = change.items[0].sign === "+" ? change.items[0].interval.startLabel : change.items[0].interval.endLabel;
  return `<h3>${escapeHtml(org.title)} · 编制变化</h3><div class="muted">${escapeHtml(label)}（${Math.floor(change.moment)}）</div><ul>${lines.join("")}</ul>`;
}

function showTooltip(event, html) {
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  moveTooltip(event);
}

function moveTooltip(event) {
  const pad = 14;
  const rect = tooltip.getBoundingClientRect();
  let left = event.clientX + pad;
  let top = event.clientY + pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (top + rect.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - rect.height - 8);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function hideTooltip() { tooltip.hidden = true; }

function openDrawer(model, org) {
  hideTooltip();
  const intervals = org.intervals.map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit).replace("→ ", ""))}` : ""}</li>`).join("");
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
    ["<rect x='-2' y='-3' width='30' height='16' fill='rgba(140,42,34,.16)' stroke='rgba(140,42,34,.35)'/><rect width='26' height='4' fill='#8c2a22'/><rect y='7' width='18' height='3' fill='#b5604e'/>", "上级（色带）连同底色块包含其下级"],
    ["<path d='M0,1 C8,1 6,9 14,9 L26,9' stroke='#b5604e' stroke-width='3' stroke-opacity='.6' fill='none'/>", "下级自上级分出"],
    ["<path d='M0,9 C13,9 13,1 26,1' stroke='#b5604e' stroke-width='4' stroke-opacity='.55' fill='none'/>", "分合、改置（虚线为跨块）"],
    ["<defs><linearGradient id='lg-fade'><stop offset='.3' stop-color='#9f3d31'/><stop offset='1' stop-color='#9f3d31' stop-opacity='.05'/></linearGradient></defs><rect width='26' height='10' fill='url(#lg-fade)'/>", "改隶出三司系统"],
    ["<rect width='26' height='10' fill='#9f3d31'/><line x1='26' x2='26' y1='-2' y2='12' stroke='#9f3d31' stroke-width='1.5'/>", "撤销"],
    ["<rect width='26' height='10' fill='#9f3d31'/><rect width='26' height='10' fill='url(#dual-parent)'/>", "分隶两个上级"],
    ["<rect width='26' height='10' fill='#9f3d31'/><circle cx='13' cy='5' r='3.5' fill='#fff' stroke='#c8934a'/>", "系统内改隶"],
    ["<path d='M9,10 L17,10 L13,3 Z' fill='#c8934a'/>", "编制变化（悬停查看）"],
    ["<rect width='26' height='10' rx='2' fill='#c47a4f'/>", "长官、副贰任职"],
  ];
  document.getElementById("legend").innerHTML = items.map(([icon, text]) => `<span><svg width="26" height="12" viewBox="0 0 26 12">${icon}</svg>${text}</span>`).join("");
}

renderLegend();
fetch("./data/sansi-evolution.json", { cache: "no-store" })
  .then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
  .then(render)
  .catch((error) => {
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });
