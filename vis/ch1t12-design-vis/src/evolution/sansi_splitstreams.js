// 宋代三司机构设置沿革图（嵌套管道版）：只画层级本身的演变——谁隶属谁、何时设、何时撤、谁并入谁。
// 编制、记事、史料不在此图表达。
//   排序：组内兄弟次序按 Dobler & Nöllenburg (2024) 中位数启发式减少交叉，分组先后与三部次序不动；
//   定位：Dobler et al. (2026) 线性规划使带子上下摆动最少（HiGHS 求解）；
//   绘制：按 temporal treemap / 嵌套流的管道画法——每个机构一条带，下级被上级四周的边包住，
//         颜色只编码层级深度（外深内浅），带子有轻微阴影；
//         照 SplitStreams 原版（Bolte et al. 2020，github.com/CadanoX/SplitStreams）：新设、撤销从上级兄弟之间的缝里长出、收回，
//         分合画成同一条带的分叉与汇流；悬停的机构以橙色高亮。

import * as d3 from "d3";
import loadHighs from "highs";
import highsWasm from "highs/runtime?url";
import "./sansi_evolution.css";
import {
  START, END, LEFT, escapeHtml, textWidth, buildTimeScale, orgAt, parentsText, exitText,
  showTooltip, hideTooltip, openDrawer, bindPageControls,
} from "./common.js";
import { buildSansiTemporal, layoutSansiTemporal } from "./sansi_splitstreams_model.js";
import { anchorOffset } from "../utils/temporal_tree.js";

const EASE = 16;           // 变化时刻两侧转折过渡的半宽（像素）；每一时段都保证容得下
const CAP = 24;            // 圆头的最大横向半径
const TOP = 30;
const RIGHT = 60;
const LABEL_REPEAT = 560;  // 长带每隔这么远重写一次名称
const FAINT = 0.3;         // 机构暂罢而下级仍在时，以浅色示其位置

// 层级深度色：外层最深，向内逐层变浅
const DEPTH_FILL = ["#123f37", "#3a8c83", "#9fc6dd", "#e4e7f3", "#f7f7fb", "#ffffff"];  // 每层明显变亮
const HIGHLIGHT = "#f2b25c";
const INK = "#2b2420";

const svg = d3.select("#chart");

const fillOf = (item) => DEPTH_FILL[Math.min(item.depth, DEPTH_FILL.length - 1)];
const labelInk = (fill) => (d3.hsl(fill).l > 0.6 ? INK : "#fff");

function fontOf(item, hasChildren) {
  if (!hasChildren) return { size: item.depth >= 2 ? 8 : 8.5, spacing: 0.3 };
  return item.depth <= 1 ? { size: 12, spacing: 1.5, family: true } : { size: 10, spacing: 0.5 };
}

function render(raw, highs) {
  const temporal = buildSansiTemporal(raw);
  const layout = layoutSansiTemporal(temporal, highs);
  console.info("嵌套管道版布局", layout.status, layout.stats);
  const { tt, slices, nodes, model, hits } = temporal;
  const tops = layout.tops;
  const S = slices.length;
  const maxDepth = d3.max(nodes, (item) => item.depth);
  const recAt = (s, id) => tt.steps[s]?.nodes.get(id);

  // 横向按窗口宽度排，每一时段至少容得下两侧过渡
  const constraints = slices.map((slice) => ({ a: slice.a, b: slice.b, w: 2 * EASE + 8 }));
  const available = Math.max(1200, document.getElementById("chart-scroll").clientWidth - 4);
  const { x, invert, width } = buildTimeScale(model, available, RIGHT, constraints);

  const bottom = d3.max(tt.steps, (step, s) => (step.root != null ? tops[s].get(step.root) + step.nodes.get(step.root).alpha : 0));
  const axisY = TOP + bottom + 26;
  const height = axisY + 34;
  svg.attr("width", width).attr("height", height).attr("viewBox", `0 0 ${width} ${height}`);
  svg.selectAll("*").remove();

  // 管道阴影：每层压在上一层上，下沿投一道细影
  const defs = svg.append("defs");
  defs.append("filter").attr("id", "tube-shadow").attr("x", "-2%").attr("y", "-10%").attr("width", "104%").attr("height", "130%")
    .append("feDropShadow").attr("dx", 0).attr("dy", 1.1).attr("stdDeviation", 0.9).attr("flood-color", "#000").attr("flood-opacity", 0.42);

  const chart = svg.append("g");
  const gridLayer = chart.append("g");
  const layers = d3.range(maxDepth + 1).map(() => chart.append("g").attr("filter", "url(#tube-shadow)"));
  const labelLayer = chart.append("g").style("pointer-events", "none");
  const overlay = chart.append("g");

  const topAt = (s, id) => TOP + tops[s].get(id);
  // 每一时段的平段起止：所有带子共用同一组节点，转折用横向切线的三次曲线连接，
  // 各带弯法相同，嵌套不会互相穿出；段短于两倍过渡宽度时只在中点留一个节点
  const knots = slices.map((slice) => {
    const xa = x(slice.a);
    const xb = x(slice.b);
    const ease = Math.min(EASE, (xb - xa) * 0.3);
    return xb - xa > 2 * ease + 6 ? [xa + ease, xb - ease] : [(xa + xb) / 2, (xa + xb) / 2];
  });

  const area = d3.area().x((point) => point[0]).y0((point) => point[1]).y1((point) => point[2]).curve(d3.curveBumpX);

  // ── 分合（照 SplitStreams 原版）：前后两机构画成同一条带的分叉与汇流——一块与带子同色的面，
  //    上下沿各用横向切线的曲线从前一机构的位置接到后一机构的位置。两端都是一进一出的（改置、改名）整条带接过去；
  //    后者原已在任的（并入）只汇入它中线处一条与来者同厚的口子，前者仍在任的（分出）只从它中线处分出同厚的一股。
  const linkedIn = new Set();   // `${s}:${id}`：该时段起头由分合接入
  const linkedOut = new Set();  // `${s}:${id}`：该时段收尾由分合接出
  let gradientCount = 0;
  tt.edges.forEach((list, s) => {
    for (const edge of list) {
      if (edge.kind !== "link") continue;
      const u = recAt(s, edge.u);
      const v = recAt(s + 1, edge.v);
      const uEnds = !recAt(s + 1, edge.u);
      const vStarts = !recAt(s, edge.v);
      if (uEnds) linkedOut.add(`${s}:${edge.u}`);
      if (vStarts) linkedIn.add(`${s + 1}:${edge.v}`);
      const thickness = Math.min(u.alpha, v.alpha);
      const span = (step, id, rec, whole) => {
        const top = topAt(step, id);
        if (whole) return [top, top + rec.alpha];
        const mid = top + anchorOffset(rec);
        const y0 = Math.max(top, Math.min(mid - thickness / 2, top + rec.alpha - thickness));
        return [y0, y0 + thickness];
      };
      const [u0, u1] = span(s, edge.u, u, uEnds);
      const [v0, v1] = span(s + 1, edge.v, v, vStarts);
      const x0 = knots[s][1];
      const x1 = knots[s + 1][0];
      const fillU = fillOf(u.node);
      const fillV = fillOf(v.node);
      let paint = fillU;
      if (fillU !== fillV) {
        const id = `link-gradient-${gradientCount += 1}`;
        const gradient = defs.append("linearGradient").attr("id", id).attr("gradientUnits", "userSpaceOnUse")
          .attr("x1", x0).attr("x2", x1).attr("y1", 0).attr("y2", 0);
        gradient.append("stop").attr("offset", 0).attr("stop-color", fillU);
        gradient.append("stop").attr("offset", 1).attr("stop-color", fillV);
        paint = `url(#${id})`;
      }
      // 归到承接的那条带：悬停、点击与它一起
      const owner = vStarts ? v.node : u.node;
      // 跨距大的（上下移动超过两端较厚者的两倍，如勾院在各部与合并后的勾院之间）压到最外一层下级带之下，
      // 只在各带之间的缝里露出，不横穿遮住途经的机构；跨距小的照旧压在同层带上
      const shift = Math.abs((v0 + v1) / 2 - (u0 + u1) / 2);
      const far = shift > 2 * Math.max(u1 - u0, v1 - v0);
      const target = far ? layers[Math.min(1, layers.length - 1)] : layers[Math.max(u.depth, v.depth)];
      (far ? target.insert("path", ":first-child") : target.append("path")).attr("class", "band link")
        .attr("d", area([[x0, u0, u1], [x1, v0, v1]])).attr("fill", paint)
        .datum({ item: owner, base: paint })
        .append("title").text(`${hits[s].get(edge.u)?.org.title || ""} → ${hits[s + 1].get(edge.v)?.org.title || ""}`);
    }
  });

  // ── 设立、撤销（照 SplitStreams 原版）：从最近一个前一时段仍在的上级里、兄弟之间的缝中长出，
  //    撤销时收回到后一时段该上级兄弟之间的缝里。新设的几级一同长出时，按最外一级的中线找缝，同出一点。
  //    返回缝的纵坐标；连上级也找不到（最外一层）时返回 null，退回圆头。
  const seamAt = (item, s, step) => {
    let outer = item;
    while (outer.parent && !recAt(step, outer.parent.id)) outer = outer.parent;
    const anchor = outer.parent && recAt(step, outer.parent.id);
    if (!anchor) return null;
    const outerRec = recAt(s, outer.id);
    const mid = topAt(s, outer.id) + outerRec.alpha / 2;
    const top = topAt(step, anchor.id);
    const kids = anchor.children.map((id) => ({ y0: topAt(step, id), y1: topAt(step, id) + recAt(step, id).alpha }))
      .sort((a, b) => a.y0 - b.y0);
    if (!kids.length) return top + anchor.alpha / 2;
    const index = kids.findIndex((kid) => mid <= (kid.y0 + kid.y1) / 2);
    if (index === 0) return (top + kids[0].y0) / 2;
    if (index === -1) return (kids.at(-1).y1 + top + anchor.alpha) / 2;
    return (kids[index - 1].y1 + kids[index].y0) / 2;
  };

  // ── 色带：按段画（在任为实色，暂罢而下级仍在为浅色），外层先画、内层压上
  for (const item of nodes) {
    const runs = [];
    for (let s = 0; s < S; s += 1) {
      const rec = recAt(s, item.id);
      if (!rec) continue;
      const last = runs.at(-1);
      if (last && last.s1 === s - 1 && last.active === rec.active) last.s1 = s;
      else runs.push({ s0: s, s1: s, active: rec.active });
    }
    const layer = layers[item.depth];
    const fill = fillOf(item);
    for (const run of runs) {
      // 起头：图首或在任状态切换处平头；由分合接入的从过渡处接上；其余新设的从上级缝里长出，找不到上级的画圆头
      const fresh = run.s0 > 0 && !recAt(run.s0 - 1, item.id);
      const gone = run.s1 < S - 1 && !recAt(run.s1 + 1, item.id);
      const startKind = !fresh ? "flat" : linkedIn.has(`${run.s0}:${item.id}`) ? "link" : "grow";
      const endKind = !gone ? "flat" : linkedOut.has(`${run.s1}:${item.id}`) ? "link" : "grow";
      const seamStart = startKind === "grow" ? seamAt(item, run.s0, run.s0 - 1) : null;
      const seamEnd = endKind === "grow" ? seamAt(item, run.s1, run.s1 + 1) : null;
      const capStart = startKind === "grow" && seamStart == null;
      const capEnd = endKind === "grow" && seamEnd == null;
      const radius = (s) => Math.min(CAP, recAt(s, item.id).alpha / 2);
      const points = [];
      if (seamStart != null) points.push([knots[run.s0 - 1][1], seamStart, seamStart]);
      for (let s = run.s0; s <= run.s1; s += 1) {
        const rec = recAt(s, item.id);
        const y0 = topAt(s, item.id);
        const left = s !== run.s0 ? knots[s][0]
          : startKind === "flat" ? x(slices[s].a) : capStart ? x(slices[s].a) + radius(s) : knots[s][0];
        const right = s !== run.s1 ? knots[s][1]
          : endKind === "flat" ? x(slices[s].b) : capEnd ? x(slices[s].b) - radius(s) : knots[s][1];
        points.push([left, y0, y0 + rec.alpha]);
        if (right > left + 0.5) points.push([right, y0, y0 + rec.alpha]);
      }
      if (seamEnd != null) points.push([knots[run.s1 + 1][0], seamEnd, seamEnd]);
      const datum = { item, base: fill };
      const group = layer.append("g").attr("fill-opacity", run.active ? 1 : FAINT);
      group.append("path").attr("class", "band").attr("d", area(points)).attr("fill", fill).datum(datum);
      const cap = (s, cx) => {
        const rec = recAt(s, item.id);
        group.append("ellipse").attr("class", "band").attr("cx", cx).attr("cy", topAt(s, item.id) + rec.alpha / 2)
          .attr("rx", radius(s)).attr("ry", rec.alpha / 2).attr("fill", fill).datum(datum);
      };
      if (capStart) cap(run.s0, x(slices[run.s0].a) + radius(run.s0));
      if (capEnd) cap(run.s1, x(slices[run.s1].b) - radius(run.s1));
    }
  }

  // ── 名称：每段在任（同名）的开头写一次，长段隔一段重写；有下级的写在上沿、加描边，不被下级遮住
  const placed = [];
  const fits = (x0, y0, w, h) => {
    if (placed.some((r) => x0 < r.x1 && x0 + w > r.x0 && y0 < r.y1 && y0 + h > r.y0)) return false;
    placed.push({ x0, y0, x1: x0 + w, y1: y0 + h });
    return true;
  };
  const jobs = [];
  for (const item of nodes) {
    if (item.depth === 0) continue;
    const runs = [];
    for (let s = 0; s < S; s += 1) {
      const hit = hits[s].get(item.id);
      const last = runs.at(-1);
      if (hit && last && last.org === hit.org && last.s1 === s - 1) last.s1 = s;
      else if (hit) runs.push({ org: hit.org, s0: s, s1: s });
    }
    for (const run of runs) {
      const title = run.org.title;
      let lastX = -Infinity;
      for (let s = run.s0; s <= run.s1; s += 1) {
        const rec = recAt(s, item.id);
        const parent = rec.children.length > 0;
        // 只写有下级的机构名，无下级的悬停时看
        if (!parent) continue;
        const font = fontOf(item, parent);
        const w = textWidth(title, font.size) + font.spacing * [...title].length;
        // 新设的从缝里长出（或分合接入），平段从过渡之后开始；最外层无上级可依的仍是圆头
        const fresh = s === run.s0 && s > 0 && !recAt(s - 1, item.id);
        const capped = fresh && !linkedIn.has(`${s}:${item.id}`) && seamAt(item, s, s - 1) == null;
        const px = s === 0 ? x(slices[0].a) + 5 : capped ? x(slices[s].a) + Math.min(CAP, rec.alpha / 2) + 4 : knots[s][0] + 4;
        if (px - lastX < LABEL_REPEAT) continue;
        if (x(slices[run.s1].b) - px < w + 6) break;
        const cy = parent ? topAt(s, item.id) + font.size * 0.62 : topAt(s, item.id) + rec.alpha / 2;
        const first = lastX === -Infinity;
        jobs.push({
          order: item.depth + (first ? 0 : 10), px, cy, w, font, title, parent,
          ink: labelInk(fillOf(item)), halo: fillOf(item), opacity: first ? 1 : 0.65,
        });
        lastX = px;
      }
    }
  }
  jobs.sort((a, b) => a.order - b.order || a.px - b.px);
  for (const job of jobs) {
    if (!fits(job.px, job.cy - job.font.size / 2, job.w, job.font.size)) continue;
    const text = labelLayer.append("text").attr("x", job.px).attr("y", job.cy + job.font.size * 0.36)
      .attr("font-size", job.font.size).attr("letter-spacing", job.font.spacing).attr("opacity", job.opacity)
      .style("fill", job.ink).style("font-family", job.font.family ? "FZQingKeBenYueSongS, Songti SC, serif" : null).text(job.title);
    if (job.parent) text.style("paint-order", "stroke").style("stroke", job.halo).style("stroke-width", "3px").style("stroke-linejoin", "round");
  }

  // ── 左侧分组括注（取各组最早出现时的位置）
  for (const group of [...new Set(temporal.root.children.map((child) => child.group))]) {
    const members = temporal.root.children.filter((child) => child.group === group);
    const s = d3.range(S).find((step) => members.some((child) => recAt(step, child.id)));
    if (s == null) continue;
    const recs = members.map((child) => recAt(s, child.id)).filter(Boolean);
    const y0 = d3.min(recs, (rec) => topAt(s, rec.id)) + 1;
    const y1 = d3.max(recs, (rec) => topAt(s, rec.id) + rec.alpha) - 1;
    const bx = LEFT - 8;
    gridLayer.append("path").attr("d", `M${bx + 4},${y0} H${bx} V${y1} H${bx + 4}`)
      .attr("fill", "none").attr("stroke", INK).attr("stroke-width", 1.2);
    const chars = [...group];
    const text = gridLayer.append("text").attr("class", "section-label").attr("font-size", 13).attr("text-anchor", "middle").style("fill", INK);
    chars.forEach((ch, index) => text.append("tspan").attr("x", LEFT - 22)
      .attr("y", (y0 + y1) / 2 + (index - (chars.length - 1) / 2) * 15 + 4.5).text(ch));
  }

  // ── 时间轴
  const axis = chart.append("g");
  const axisEnd = x(slices.at(-1).b);
  axis.append("line").attr("x1", LEFT).attr("x2", axisEnd).attr("y1", axisY).attr("y2", axisY).attr("stroke", INK).attr("stroke-width", 1.2);
  for (let year = START; year < END; year += 10) {
    axis.append("line").attr("x1", x(year)).attr("x2", x(year)).attr("y1", axisY).attr("y2", axisY + 4).attr("stroke", INK);
    axis.append("text").attr("class", "axis-year").attr("x", x(year)).attr("y", axisY + 16).attr("text-anchor", "middle").attr("font-size", 10).text(year);
  }

  // ── 交互：竖线读年份；悬停的机构橙色高亮并提示存续与隶属，点击看全部记载
  const cursor = overlay.append("g").style("display", "none").style("pointer-events", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", TOP - 10).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", TOP - 14);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, svg.node());
    if (px < LEFT || px > axisEnd || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).text(`${Math.floor(invert(px))}年`);
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitAt = (item, event) => orgAt(item.orgs, invert(d3.pointer(event, svg.node())[0]));
  const tipHtml = ({ org, interval }) => {
    const end = interval.exit
      ? interval.exit.kind === "撤" ? "撤销" : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}` : exitText(interval.exit)
      : "";
    return `<h3>${escapeHtml(org.title)}</h3>
      <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < END ? `（${Math.floor(interval.end)}）` : ""}</div>
      <div>隶属：${escapeHtml(parentsText(model, interval.parents))}</div>
      ${end ? `<div>结束：${escapeHtml(end)}</div>` : ""}
      <div class="hint">点击查看全部记载</div>`;
  };
  const bands = chart.selectAll(".band");
  const outlineLayer = chart.insert("g", () => labelLayer.node()).style("pointer-events", "none");
  let hovered = null;
  // 悬停高亮：无下级的整条涂橙；有下级的只描外轮廓——它的大部分面积被下级盖住，
  // 涂色只会在各处缝隙里露出零碎的橙色
  const highlight = (item) => {
    if (hovered === item) return;
    hovered = item;
    outlineLayer.selectAll("*").remove();
    const parent = item && item.children.length > 0;
    bands.attr("fill", (datum) => (item && !parent && datum.item === item ? HIGHLIGHT : datum.base));
    if (!parent) return;
    bands.filter(function (datum) { return datum.item === item && this.tagName === "path" && !this.classList.contains("link"); }).each(function () {
      outlineLayer.append(() => this.cloneNode(false)).attr("class", null).attr("fill", "none")
        .attr("stroke", HIGHLIGHT).attr("stroke-width", 2.5).attr("stroke-linejoin", "round");
    });
  };
  bands
    .on("mouseenter mousemove", (event, datum) => {
      highlight(datum.item);
      const hit = hitAt(datum.item, event);
      if (hit) showTooltip(event, tipHtml(hit)); else hideTooltip();
    })
    .on("mouseleave", () => { highlight(null); hideTooltip(); })
    .on("click", (event, datum) => { const hit = hitAt(datum.item, event); if (hit) openDrawer(model, hit.org); });
}

function renderLegend() {
  const ramp = DEPTH_FILL.slice(0, 4).map((color, index) => `<rect x='0' y='${index * 2}' width='30' height='${14 - index * 4}' rx='${(14 - index * 4) / 2}' fill='${color}'/>`).join("");
  const items = [
    [ramp, "外层深、内层浅：下级被上级包在里面"],
    [`<rect width='30' height='14' fill='${DEPTH_FILL[1]}'/><rect y='1' width='30' height='3' fill='${DEPTH_FILL[2]}'/><path d='M0,7 C6,7 6,5 12,5 L30,5 L30,12 L12,12 C6,12 6,7 0,7 Z' fill='${DEPTH_FILL[2]}'/>`, "从上级兄弟之间的缝里长出、收回：设立、撤销"],
    [`<rect width='12' height='5' fill='${DEPTH_FILL[2]}'/><path d='M8,0 C18,0 18,4 30,4 L30,9 C18,9 18,5 8,5 Z' fill='${DEPTH_FILL[2]}'/><rect y='9' width='30' height='5' fill='${DEPTH_FILL[1]}'/>`, "分叉、汇流：分合与改置"],
    [`<rect width='30' height='12' fill='${DEPTH_FILL[0]}' fill-opacity='${FAINT}'/>`, "浅色：本机构暂罢，下级仍在"],
    [`<rect x='0' y='2' width='30' height='10' rx='5' fill='${HIGHLIGHT}'/>`, "悬停高亮"],
  ];
  document.getElementById("legend").innerHTML = items.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
}

renderLegend();
bindPageControls();
Promise.all([
  fetch("./data/sansi-evolution.json", { cache: "no-store" }).then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); }),
  loadHighs({ locateFile: () => highsWasm }).catch((error) => { console.warn("HiGHS 加载失败，改用紧凑堆叠", error); return null; }),
])
  .then(([data, highs]) => render(data, highs))
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });
