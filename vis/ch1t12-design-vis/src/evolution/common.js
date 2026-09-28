// 三司沿革图各版本共用：分期、节点、史料卡片、时间比例尺、数据整理、提示与详情。

import * as d3 from "d3";

export const START = 960;
export const END = 1083;
export const WIDTH = 2600;
export const LEFT = 70;
export const RIGHT = 230;
export const EPS = 1e-6;
export const GAP = 1.4;          // 子带之间的细缝
export const EASE = 10;          // 转折过渡的半宽（像素）

// 由外到内逐层变浅
export const DEPTH_FILL = ["#6c1a15", "#862820", "#a0443a", "#b45d4f", "#c2766a"];
export const STRIP_FILL = { 长官: "#c9874f", 副贰: "#d6a06c" };
export const GOLD = "#c8934a";

export const PHASES = [
  { from: 960, to: 983.2392, name: "三司使统领", sub: "宋初沿五代后唐之制" },
  { from: 983.2392, to: 993.4099, name: "三部分治", sub: "罢三司使，三部各置使" },
  { from: 993.4099, to: 993.7885, name: "复置三司使", sub: "" },
  { from: 993.7885, to: 994.9519, name: "总计司", sub: "左、右计" },
  { from: 994.9519, to: 1003.4964, name: "三部复分治", sub: "复置三部使" },
  { from: 1003.4964, to: 1082.3846, name: "三司使专领", sub: "咸平六年罢三部使，复置三司使一员" },
];

export const MILESTONES = [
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

export const CARDS = [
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

export const STRIPS = [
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

export const COLLECTIVE_ALIASES = {
  "三部勾院": ["三司盐铁勾院", "三司度支勾院", "三司户部勾院"],
  "三部凭由司": ["盐铁凭由司", "度支凭由司", "户部凭由司"],
  "在京粮料院": ["粮料院"],
};


export const escapeHtml = (value) => String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
export const textWidth = (text, size) => [...String(text)].reduce((sum, ch) => sum + (/[\x00-\xff]/.test(ch) ? size * 0.55 : size), 0);
export const shortDate = (moment, month = null, leap = false) => {
  const year = Math.floor(moment + EPS);
  return month ? `${year}.${leap ? "闰" : ""}${month}` : `${year}`;
};
export const quotaText = (quota, type) => {
  const count = quota === "" || quota == null ? "员额未载" : `${quota}员`;
  return type ? `${count}（${type}）` : count;
};

export function unionIntervals(intervals) {
  const merged = [];
  for (const interval of intervals.slice().sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end + EPS) { last.end = Math.max(last.end, interval.end); last.parts.push(interval); }
    else merged.push({ start: interval.start, end: interval.end, parts: [interval] });
  }
  return merged;
}

// ── 时间比例尺：变化越密的年份越宽；年内按变化时刻等距与线性各半。
export function buildTimeScale(data, width = WIDTH, right = RIGHT, constraints = []) {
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
  const knotsByYear = new Map();
  for (const [year, list] of byYear) {
    const fractions = [...new Set(list.map((moment) => moment - year))].filter((f) => f > EPS && f < 1 - EPS).sort((a, b) => a - b);
    knotsByYear.set(year, [[0, 0], ...fractions.map((f, index) => [f, 0.5 * f + 0.5 * (index + 1) / (fractions.length + 1)]), [1, 1]]);
  }
  // 年内位置：按该年变化时刻的节点，等距与线性各半
  const positionIn = (year, fraction) => {
    const knots = knotsByYear.get(year) || [[0, 0], [1, 1]];
    for (let index = 1; index < knots.length; index += 1) {
      const [f0, p0] = knots[index - 1];
      const [f1, p1] = knots[index];
      if (fraction <= f1 + EPS) return p0 + (p1 - p0) * ((fraction - f0) / Math.max(f1 - f0, EPS));
    }
    return 1;
  };
  // 宽度约束 {a, b, w}：a—b 这段至少 w 像素（名称要按层级字号写得下）。时间轴本不按时长等比：
  // 先按变化疏密分配基础宽度（逐年，年内按变化时刻等距与线性各半），再按各变化时刻切成小段，
  // 只给写不下的小段加宽、不压缩别处；基础宽度整体缩放使总宽等于可用宽度，压到很小仍放不下时整张图加宽。
  constraints = constraints.filter((c) => [c.a, c.b, c.w].every(Number.isFinite) && c.b - c.a > 1e-3 && c.w > 0);
  const cuts = [...new Set([
    ...d3.range(START, END + 1),
    ...[...moments],
    ...constraints.flatMap((c) => [c.a, c.b]).filter((moment) => moment > START && moment < END),
  ].map((moment) => +moment.toFixed(6)))].sort((a, b) => a - b);
  const yearPixelShare = (moment) => {
    const year = Math.min(END - 1, Math.floor(moment + EPS));
    return { year, position: positionIn(year, Math.max(0, Math.min(1, moment - year))) };
  };
  const baseTotal = d3.sum(weights);
  // 每小段的基础宽度（占总宽的比例）
  const baseShare = cuts.slice(0, -1).map((moment, index) => {
    const next = cuts[index + 1];
    const from = yearPixelShare(moment);
    const toYear = Math.min(END - 1, Math.floor(next - EPS));
    const toPosition = positionIn(toYear, Math.max(0, Math.min(1, next - toYear)));
    return from.year === toYear
      ? (weights[toYear - START] * (toPosition - from.position)) / baseTotal
      : (weights[from.year - START] * (1 - from.position)) / baseTotal;
  });
  const cutIndex = new Map(cuts.map((moment, index) => [moment.toFixed(6), index]));
  const spans = constraints.map((c) => ({
    w: c.w,
    from: cutIndex.get((+c.a.toFixed(6)).toFixed(6)),
    to: cutIndex.get((+c.b.toFixed(6)).toFixed(6)),
  })).filter((c) => c.from != null && c.to != null && c.to > c.from);
  const available = width - LEFT - right;
  const allocate = (alpha) => {
    const pixels = baseShare.map((share) => share * available * alpha);
    for (let pass = 0; pass < 100; pass += 1) {
      let changed = false;
      for (const c of spans) {
        let have = 0;
        for (let index = c.from; index < c.to; index += 1) have += pixels[index];
        if (have >= c.w - 0.3) continue;
        const factor = c.w / Math.max(have, 1e-6);
        for (let index = c.from; index < c.to; index += 1) pixels[index] = Math.max(pixels[index] * factor, (c.w - have) / (c.to - c.from) + pixels[index]);
        changed = true;
      }
      if (!changed) break;
    }
    return pixels;
  };
  let low = 0.01;
  let high = 1;
  let pixels = allocate(high);
  if (d3.sum(pixels) > available + 0.5) {
    for (let step = 0; step < 30; step += 1) {
      const mid = (low + high) / 2;
      if (d3.sum(allocate(mid)) > available) high = mid; else low = mid;
    }
    pixels = allocate(low);
  }
  const offsets = d3.cumsum([0, ...pixels]);
  const x = (moment) => {
    const clamped = Math.max(START, Math.min(END, moment));
    const index = Math.max(0, Math.min(pixels.length - 1, d3.bisectRight(cuts, clamped + 1e-9) - 1));
    const span = cuts[index + 1] - cuts[index];
    return LEFT + offsets[index] + pixels[index] * Math.max(0, Math.min(1, (clamped - cuts[index]) / Math.max(span, 1e-9)));
  };
  const totalWidth = Math.max(width, Math.ceil(LEFT + right + d3.sum(pixels)));
  const samples = d3.range(START, END, 0.002).map((moment) => [x(moment), moment]);
  const invert = (px) => samples[Math.max(0, Math.min(samples.length - 1, d3.bisector((sample) => sample[0]).center(samples, px)))][1];
  return { x, invert, width: totalWidth };
}


// ── 数据整理：索引，并把因改名退出的结束方式记为“改名”。
export function prepareBase(data) {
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
  return { ...data, orgByTitle, orgById, staffByOrg };
}

export const orgAt = (orgs, moment) => {
  for (const org of orgs) {
    const interval = org.intervals.find((span) => span.start <= moment + EPS && moment < span.end - EPS);
    if (interval) return { org, interval };
  }
  return null;
};

export function exitText(exit) {
  if (!exit || exit.kind === "撤" || exit.kind === "改名") return "";
  return exit.to.length ? `改隶${exit.to.map((item) => item.title).join("、")}` : "去向未载";
}

const tooltip = () => document.getElementById("tooltip");
const drawer = () => document.getElementById("drawer");
// ── 提示与详情
export function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || "系统外机构").join("、") : "无（最高机构）";
}

export function bandHtml(model, { org, interval }, moment) {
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

export function stripHtml(segment) {
  const parts = segment.parts.map((part) => `<li>${escapeHtml(part.officialTitle)}（${escapeHtml(part.orgTitle)}）：${escapeHtml(part.startLabel)}—${escapeHtml(part.endLabel || "")} · ${escapeHtml(quotaText(part.quota, part.type))}</li>`);
  return `<h3>${escapeHtml(segment.name)}</h3><div class="muted">${escapeHtml(segment.strip)}</div><ul>${parts.join("")}</ul>`;
}

export function showTooltip(event, html) {
  tooltip().innerHTML = html;
  tooltip().hidden = false;
  const pad = 14;
  const rect = tooltip().getBoundingClientRect();
  let left = event.clientX + pad;
  let topPx = event.clientY + pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (topPx + rect.height > window.innerHeight - 8) topPx = Math.max(8, window.innerHeight - rect.height - 8);
  tooltip().style.left = `${left}px`;
  tooltip().style.top = `${topPx}px`;
}

export function hideTooltip() { tooltip().hidden = true; }

export function openDrawer(model, org) {
  hideTooltip();
  const intervals = org.intervals.map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit))}` : ""}</li>`).join("");
  const staff = (model.staffByOrg.get(org.id) || []).map((item) => `<li>${escapeHtml(item.title)}：${item.intervals.map((interval) => `${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}（${escapeHtml(quotaText(interval.quota, interval.type))}）`).join("；")}</li>`).join("");
  const events = org.events.map((event) => `<div class="event"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${event.quotes.map((quote) => `<blockquote>“${escapeHtml(quote.quotation.length > 160 ? `${quote.quotation.slice(0, 160)}……` : quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`).join("");
  document.getElementById("drawer-body").innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>存续与隶属</h4><ul>${intervals}</ul>
    <h4>编制</h4>${staff ? `<ul>${staff}</ul>` : '<div class="muted">未载</div>'}
    <h4>记载与原文</h4>${events || '<div class="muted">无</div>'}`;
  drawer().hidden = false;
}


export function bindPageControls() {
  document.getElementById("drawer-close").addEventListener("click", () => { drawer().hidden = true; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer().hidden = true; });
  document.getElementById("fit-width").addEventListener("change", (event) => {
    document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
  });
}
