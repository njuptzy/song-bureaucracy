// 三司沿革图各版本共用：分期、节点、史料卡片、时间比例尺、数据整理、提示与详情。
import { intervalExitLabel, intervalTimeLabel, relationLabel } from './data_semantics.js';

const d3 = globalThis.d3;

export const START = 960;
export const END = 1083;
export const WIDTH = 2600;
export const LEFT = 285;
export const RIGHT = 230;
export const EPS = 1e-6;
export const GAP = 1.4;          // 子带之间的细缝
export const EASE = 10;          // 转折过渡的半宽（像素）

// 由外到内逐层变浅
export const DEPTH_FILL = ["#351704", "#563905", "#756156", "#918069", "#a89a85"];
export const STRIP_FILL = { 长官: "#a5a68d", 副贰: "#c3c3ad" };
export const GOLD = "#918069";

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
// linear：与主项目时间轴一样每年等宽（直属版用，底部可直接套主项目时间轴原稿）
// range：只看其中一段时间（TimeScape 式缩放）；段外的不压扁，照比例画到可视区外，由调用方裁掉
export function buildTimeScale(data, width = WIDTH, right = RIGHT, constraints = [], { linear = false, range = [START, END], left = LEFT } = {}) {
  if (linear) {
    const available = width - left - right;
    const [r0, r1] = range;
    const x = (moment) => left + (moment - r0) / (r1 - r0) * available;
    const invert = (px) => Math.max(r0, Math.min(r1, r0 + (px - left) / available * (r1 - r0)));
    return { x, invert, width };
  }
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
  // The viewport is a hard width budget. Compress the time allocation rather
  // than scaling the whole SVG (which would shrink every glyph as well).
  const pixelTotal = d3.sum(pixels);
  if (pixelTotal > available) pixels = pixels.map((pixel) => pixel * available / pixelTotal);
  const offsets = d3.cumsum([0, ...pixels]);
  const x = (moment) => {
    const clamped = Math.max(START, Math.min(END, moment));
    const index = Math.max(0, Math.min(pixels.length - 1, d3.bisectRight(cuts, clamped + 1e-9) - 1));
    const span = cuts[index + 1] - cuts[index];
    return LEFT + offsets[index] + pixels[index] * Math.max(0, Math.min(1, (clamped - cuts[index]) / Math.max(span, 1e-9)));
  };
  const totalWidth = width;
  const samples = d3.range(START, END, 0.002).map((moment) => [x(moment), moment]);
  const invert = (px) => samples[Math.max(0, Math.min(samples.length - 1, d3.bisector((sample) => sample[0]).center(samples, px)))][1];
  return { x, invert, width: totalWidth };
}


// ── 数据整理仅建索引。退出原因由有证据的数据层决定，绘制时不改写历史记录。
export function prepareBase(data) {
  const orgByTitle = new Map(data.orgs.map((org) => [org.title, org]));
  const orgById = new Map(data.orgs.map((org) => [org.id, org]));
  const staffByOrg = d3.group(data.staff, (item) => item.org);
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
  return intervalExitLabel(exit);
}

const tooltip = () => document.getElementById("tooltip");
const drawer = () => document.getElementById("drawer");
// ── 提示与详情
export function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || model.entityTitles?.[id] || `图外机构 ${id}`).join("、") : "上级未载";
}

export function affiliationText(model, org, interval) {
  if (interval.displayOnly) {
    const records = interval.affiliationRecords || org.affiliationRecords || [];
    const descriptions = records.map((record) => {
      const time = record.targetTime?.raw_time || record.sourceTime?.raw_time || "年月未载";
      return `${time}：${parentsText(model, [record.parent])}`;
    });
    return [...new Set(descriptions)].join("；") || "年月未定，隶属详见原始记载";
  }
  return interval.parents.length ? parentsText(model, interval.parents)
    : (model.roots || []).includes(org.id) ? "本图研究主线" : "上级未载";
}

export function bandHtml(model, { org, interval }, moment) {
  const inside = Math.min(Math.max(moment, interval.start), interval.end - EPS);
  const staff = (model.staffByOrg.get(org.id) || [])
    .map((item) => ({ item, span: item.intervals.find((span) => span.start <= inside + EPS && inside < span.end - EPS) }))
    .filter(({ span }) => span);
  const exit = intervalExitLabel(interval);
  const children = interval.displayOnly ? [] : model.orgs.filter((other) => other.intervals.some((span) => !span.displayOnly && span.parents.includes(org.id) && span.start <= inside + EPS && inside < span.end - EPS));
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(intervalTimeLabel(interval))}</div>
    <div>隶属记载：${escapeHtml(affiliationText(model, org, interval))}${interval.note ? `<span class="muted">（${escapeHtml(interval.note)}）</span>` : ""}</div>
    ${children.length ? `<div>${Math.floor(inside)}年下辖：${escapeHtml(children.map((child) => child.title).join("、"))}</div>` : ""}
    ${exit ? `<div>结束：${escapeHtml(exit)}</div>` : ""}
    <div>${interval.displayOnly ? '编制记载（年月未定）' : `${Math.floor(inside)}年编制`}：${staff.length ? "" : "未载"}</div>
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
  const intervals = org.intervals.map((interval) => `<li>${escapeHtml(intervalTimeLabel(interval))}：${escapeHtml(affiliationText(model, org, interval))}${interval.note ? `（${escapeHtml(interval.note)}）` : ""}${interval.exit ? `；${escapeHtml(intervalExitLabel(interval))}` : ""}${interval.exit?.reason ? `<div class="muted">${escapeHtml(interval.exit.reason)}</div>` : ""}</li>`).join("");
  // 编制：职位 × 时段 × 员额，按设置先后排；员额未载的明写“未载”
  const posts = (model.staffByOrg.get(org.id) || []).slice().sort((a, b) => a.intervals[0].start - b.intervals[0].start);
  const staff = posts.map((item) => item.intervals.map((interval, index) => `<tr>${index === 0 ? `<td rowspan="${item.intervals.length}">${escapeHtml(item.title)}</td>` : ""}<td>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}</td><td class="${interval.quota === "" || interval.quota == null ? "muted" : ""}">${interval.quota === "" || interval.quota == null ? "未载" : `${interval.quota}员`}${interval.type ? `（${escapeHtml(interval.type)}）` : ""}</td></tr>`).join("")).join("");
  const eventHtml = (event) => `<div class="event"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${(event.quotes || []).map((quote) => `<blockquote>“${escapeHtml(quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`;
  const events = org.events.map(eventHtml).join("");
  // 年月未载的记载（只有朝代或“先隶”“后入”一类说法）单列，不放进时间轴
  const undatedEvents = (org.undatedEvents || []).map(eventHtml).join("");
  const relations = (model.links || []).filter((link) => link.source === org.id || link.target === org.id).map((link) => {
    const evidence = model.relationEvidence?.[`R${link.id}`] || link;
    const citations = evidence.citations || link.citations || [];
    const quote = evidence.quotation || link.quotation || "";
    return `<details class="entry"><summary>${escapeHtml(link.sourceTitle)} → ${escapeHtml(link.targetTitle)} · ${escapeHtml(relationLabel(link))}</summary>
      <div>${escapeHtml(link.timeBasis?.sourceTime || "来源纪年未载")} → ${escapeHtml(link.timeBasis?.targetTime || "去向纪年未载")}</div>
      ${quote ? `<blockquote>${escapeHtml(quote)}</blockquote>` : '<div class="muted">关系引文未载</div>'}
      ${citations.map((citation) => `<blockquote>${escapeHtml(citation.quotation || '')}${citation.citation ? `<br>——${escapeHtml(citation.citation)}` : ''}</blockquote>`).join('')}
      ${link.classification?.reason ? `<div class="muted">${escapeHtml(link.classification.reason)}</div>` : ''}</details>`;
  }).join('');
  // 辞典原文：本条完整列出；记载所引的相关词条（如“三司”条、“三司二十四案”条）折叠，点开再看
  const FIELD_ORDER = ["职源", "职源与沿革", "职掌", "职能", "编制", "品位", "官品", "品阶", "序位", "位遇", "简称", "简称与别名", "别名", "别称", "省称", "省称与别名"];
  const entryHtml = (entry) => {
    const keys = [...FIELD_ORDER.filter((key) => entry.fields[key]), ...Object.keys(entry.fields).filter((key) => !FIELD_ORDER.includes(key))];
    const fields = keys.map((key) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(entry.fields[key])}</dd>`).join("");
    return `${entry.text ? `<p>${escapeHtml(entry.text)}</p>` : ""}${fields ? `<dl>${fields}</dl>` : ""}`;
  };
  const cite = (entry) => `《宋代官制辞典》第${escapeHtml(entry.page)}页“${escapeHtml(entry.title)}”条`;
  const entries = model.entries?.[org.title] || [];
  const dictionary = [
    ...entries.filter((entry) => entry.own).map((entry) => `<div class="entry"><div class="entry-head">${cite(entry)}</div>${entryHtml(entry)}</div>`),
    ...entries.filter((entry) => !entry.own).map((entry) => `<details class="entry"><summary>相关词条：${cite(entry)}</summary>${entryHtml(entry)}</details>`),
  ].join("");
  // 直属版有左栏（照主项目层级视图）：记载写进“时间线”，其余写进“详情”，不弹右侧抽屉
  const side = document.getElementById("side-detail");
  if (side) {
    side.innerHTML = `<h3>${escapeHtml(org.title)}</h3>
      <h4>辞典原文</h4>${dictionary || '<div class="muted">辞典未单列词条</div>'}
      <h4>沿革与隶属记载</h4><ul>${intervals}</ul>${relations ? `<h4>演变关系及其证据</h4>${relations}` : ''}
      <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}`;
    document.getElementById("side-timeline").innerHTML = `${events || '<div class="muted">无可定年的记载</div>'}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
    for (const id of ["side-detail", "side-timeline"]) document.getElementById(id).scrollTop = 0;
    document.dispatchEvent(new CustomEvent("sansi:select", { detail: { id: org.id } }));
    return;
  }
  document.getElementById("drawer-body").innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>辞典原文</h4>${dictionary || '<div class="muted">辞典未单列词条</div>'}
    <h4>沿革与隶属记载</h4><ul>${intervals}</ul>${relations ? `<h4>演变关系及其证据</h4>${relations}` : ''}
    <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}
    <h4>记载与原文</h4>${events || '<div class="muted">无</div>'}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
  drawer().hidden = false;
}


export function bindPageControls() {
  document.getElementById("drawer-close").addEventListener("click", () => { drawer().hidden = true; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer().hidden = true; });
  document.getElementById("fit-width").addEventListener("change", (event) => {
    document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
  });
}
