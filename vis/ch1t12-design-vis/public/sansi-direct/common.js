// 三司沿革图各版本共用：分期、节点、史料卡片、时间比例尺、数据整理、提示与详情。
// 与具体机构有关的（时间范围、分期、大事、史料卡片、编制条、合称）取自机构配置（config.js → configs/<id>.js）
import CONFIG from "./config.js";
import { installHoverTips } from "./main-project/hover_tip.js?v=3";

// 原生 title 提示统一换成与纸纹对齐的悬停卡（与主项目同一模块）
installHoverTips({ paperUrl: new URL("./main-project/paper.png", import.meta.url).href });

const d3 = globalThis.d3;

export const START = CONFIG.range[0];
export const END = CONFIG.range[1];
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

export const PHASES = CONFIG.phases;

export const MILESTONES = CONFIG.milestones;

export const CARDS = CONFIG.cards;

export const STRIPS = CONFIG.staffStrips;

export const COLLECTIVE_ALIASES = CONFIG.aliases;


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


// ── 数据整理：索引，并把因改名退出的结束方式记为“改名”。
export function prepareBase(data) {
  // 中途改隶拆出的显示分身与本机构同名，按名称只取本机构
  const orgByTitle = new Map(data.orgs.filter((org) => org.displayOf == null).map((org) => [org.title, org]));
  const orgById = new Map([...(data.allOrgs || []), ...data.orgs].map((org) => [org.id, org]));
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
    ? interval.exit.kind === "撤" ? "撤销" : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}` : `移出${CONFIG.rootLabel}系统，${exitText(interval.exit)}`
    : "";
  const children = model.orgs.filter((other) => other.intervals.some((span) => span.parents.includes(org.id) && span.start <= inside + EPS && inside < span.end - EPS));
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < END ? `（${Math.floor(interval.end)}）` : ""}</div>
    <div>隶属：${escapeHtml(parentsText(model, interval.parents))}${interval.parents.length > 1 ? "（分隶）" : ""}${interval.note ? `<span class="muted">（${escapeHtml(interval.note)}）</span>` : ""}</div>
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

export function showTooltip(event, html, variant = "") {
  tooltip().classList.toggle("tooltip--destination", variant === "destination");
  tooltip().innerHTML = html;
  tooltip().hidden = false;
  const pad = 14;
  const rect = tooltip().getBoundingClientRect();
  let left = event.clientX + pad;
  let topPx = event.clientY + pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (topPx + rect.height > window.innerHeight - 8) topPx = Math.max(8, window.innerHeight - rect.height - 8);
  tooltip().style.left = `${Math.max(8, left)}px`;
  tooltip().style.top = `${topPx}px`;
}

export function hideTooltip() { tooltip().hidden = true; }

export function openDrawer(model, org) {
  hideTooltip();
  // Embedded charts use the host detail panels. Keep the selection event, but
  // do not construct and parse a second, invisible copy during the animation.
  if (document.body.classList.contains("is-embedded")) {
    document.dispatchEvent(new CustomEvent("sansi:select", { detail: { id: org.id } }));
    return;
  }
  const intervals = (org.affiliationSegments || org.intervals).map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.note ? `（${escapeHtml(interval.note)}）` : ""}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit))}` : ""}</li>`).join("");
  // 编制：职位 × 时段 × 员额，按设置先后排；员额未载的明写“未载”
  const posts = (model.staffByOrg.get(org.id) || []).slice().sort((a, b) => a.intervals[0].start - b.intervals[0].start);
  // data-relation-id / data-timepoint-id：与图上事件图标互相高亮（见 sansi_ribbon.js bindEventLink）
  const staff = posts.map((item) => item.intervals.map((interval, index) => `<tr data-relation-id="${(interval.evidenceRelationIds || [])[0] ?? ""}">${index === 0 ? `<td rowspan="${item.intervals.length}">${escapeHtml(item.title)}</td>` : ""}<td>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}</td><td class="${interval.quota === "" || interval.quota == null ? "muted" : ""}">${interval.quota === "" || interval.quota == null ? "未载" : `${interval.quota}员`}${interval.type ? `（${escapeHtml(interval.type)}）` : ""}</td></tr>`).join("")).join("");
  const eventHtml = (event) => `<div class="event" data-timepoint-id="${event.id ?? ""}"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${event.quotes.map((quote) => `<blockquote>“${escapeHtml(quote.quotation.length > 160 ? `${quote.quotation.slice(0, 160)}……` : quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`;
  const events = org.events.map(eventHtml).join("");
  // 年月未载的记载（只有朝代或“先隶”“后入”一类说法）单列，不放进时间轴
  const undatedEvents = (org.undatedEvents || []).map(eventHtml).join("");
  const relationHtml = (model.allLinks || model.links || []).filter(link => String(link.source) === String(org.id) || String(link.target) === String(org.id)).map(link => {
    const key = link.evidenceKey || `R${link.id}`;
    const evidence = model.relationEvidence?.[key] || link;
    const diagnostic = model.relationDisplayDiagnostics?.find(item => item.evidenceKey === key);
    const quotes = evidence.citations || link.quotes || [];
    const text = evidence.quotation || link.quotation || "";
    return `<details class="entry" data-relation-id="${link.id ?? ""}"><summary>${escapeHtml(link.sourceTitle || "")} → ${escapeHtml(link.targetTitle || "")}</summary>
      <p>${escapeHtml(diagnostic?.time || link.time || "年月未明")}</p>
      ${diagnostic && diagnostic.status !== "renderable" ? `<p class="muted">图中未绘线：${escapeHtml(diagnostic.reason)}</p>` : ""}
      ${text ? `<blockquote>${escapeHtml(text)}</blockquote>` : ""}
      ${quotes.map(quote => `<blockquote>${escapeHtml(quote.quotation || "")}${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</details>`;
  }).join("");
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
      <h4>存续与隶属</h4>${org.undated ? '<div class="muted">隶属只有单点记载或未载年月，区间暂取上级存续期，图上画虚线</div>' : ""}<ul>${intervals}</ul>
      <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}`;
    document.getElementById("side-timeline").innerHTML = `${events || '<div class="muted">无可定年的记载</div>'}${relationHtml ? `<h4>关系原文</h4>${relationHtml}` : ""}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
    for (const id of ["side-detail", "side-timeline"]) document.getElementById(id).scrollTop = 0;
    document.dispatchEvent(new CustomEvent("sansi:select", { detail: { id: org.id } }));
    return;
  }
  document.getElementById("drawer-body").innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>辞典原文</h4>${dictionary || '<div class="muted">辞典未单列词条</div>'}
    <h4>存续与隶属</h4>${org.undated ? '<div class="muted">隶属只有单点记载或未载年月，区间暂取上级存续期，图上画虚线</div>' : ""}<ul>${intervals}</ul>
    <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}
    ${relationHtml ? `<h4>关系原文</h4>${relationHtml}` : ""}<h4>记载与原文</h4>${events || '<div class="muted">无</div>'}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
  drawer().hidden = false;
}


export function bindPageControls() {
  document.getElementById("drawer-close").addEventListener("click", () => { drawer().hidden = true; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer().hidden = true; });
  document.getElementById("fit-width").addEventListener("change", (event) => {
    document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
  });
}
