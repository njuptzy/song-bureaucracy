/**
 * 机构沿革视图主入口、缩放平移交互、FLIP 过渡动画与外层宿主桥接模块（main.js）
 * 合并原入口壳 main.js 与 main.js
 */
import "./model.js";
import "./layout.js";
import "./renderer.js";
import "./time_warp.js";



// ── 悬停聚焦：悬停某机构时，它的各段色带、出根连线、名称与注记照常，其余虚化。
// 名称、注记、出根连线画在别的图层，按所在行与横向位置认归属，记在 data-entity-id 上
/**
 * 为全图色带、标签与连接图元补齐 `data-entity-id` 及关联关系元数据以加速悬停与多选DOM查询。
 * @param {any} root D3 根图层选择集
 * @param {Map<number, object>} itemByOrg 机构布局项映射
 * @param {(moment: number) => number} x 时间比例尺
 */
function tagByOrg(root, itemByOrg, x) {
  const rootNode = root.node();
  // 色带组本身的 data-entity-id 已有；独立带（lanes 带）的色带组用 datum 补上
  for (const node of rootNode.querySelectorAll(".band:not([data-entity-id])")) {
    const datum = d3.select(node).datum();
    if (datum?.org) node.setAttribute("data-entity-id", datum.org.id);
  }
  // 以实际画出的色带为准：每段色带占一行一段横向范围（含其下注记行）
  const segments = [];
  for (const node of rootNode.querySelectorAll(".band[data-entity-id]")) {
    let box;
    try { box = node.getBBox(); } catch { continue; }
    if (!box.width && !box.height) continue;
    segments.push({ id: node.getAttribute("data-entity-id"), x0: box.x, x1: box.x + box.width, y0: box.y, y1: box.y + box.height });
  }
  // 先看是否就落在色带里（否则才算它下方的注记行）；同样落在里面的，横向更近者优先，再取更矮（更具体）的那段
  // ——展开的下级画在上级色带的范围里，下级各行紧挨，下一行的名称不能算到上一行的注记里
  const ownerAt = (cx0, cx1, cy) => {
    const candidates = [];
    for (const seg of segments) {
      if (cy < seg.y0 - 2 || cy > seg.y1 + NOTE_ROW + 2) continue;
      // 横向距离按实距算（首尾相接的两段，名称写在后一段起头处，离前一段末端也只差几像素，不能算平手）
      const distance = cx0 >= seg.x0 - 1 && cx0 < seg.x1 ? 0 : cx1 < seg.x0 ? seg.x0 - cx1 : Math.max(0, cx0 - seg.x1);
      if (distance < 50) candidates.push({ id: seg.id, inside: cy <= seg.y1 + 2 ? 0 : 1, distance, height: seg.y1 - seg.y0 });
    }
    candidates.sort((p, q) => p.inside - q.inside || p.distance - q.distance || p.height - q.height);
    return candidates[0]?.id ?? null;
  };
  for (const node of rootNode.querySelectorAll("text, path, rect, g.direct-toggles > g, g.pinned-labels > text")) {
    if (node.closest(".band[data-entity-id], .grid-layer, .overlay-layer, .far-links, .external-endpoint-layer") || node.hasAttribute("data-entity-id")) continue;
    if (node.parentNode.closest?.("[data-entity-id]") && node.parentNode !== rootNode) continue;
    let box;
    try { box = node.getBBox(); } catch { continue; }
    if (!box.width && !box.height) continue;
    if (node.classList.contains("hierarchy-join")) {
      // 出根连线：看它落在哪段色带的左端
      let end = null;
      try {
        // 连线是闭合的扇形，最右的一点在色带左端那条竖边上
        const length = node.getTotalLength();
        for (let i = 0; i <= 40; i += 1) {
          const point = node.getPointAtLength((length * i) / 40);
          if (!end || point.x > end.x + 0.5) end = point;
        }
        if (end) end = { x: end.x, y: end.y + 1 };
      } catch { /* 空路径 */ }
      if (!end) continue;
      const seg = segments.filter((s) => end.y >= s.y0 - 1 && end.y <= s.y1 + 1)
        .sort((p, q) => Math.abs(p.x0 - end.x) - Math.abs(q.x0 - end.x))[0];
      if (seg && Math.abs(seg.x0 - end.x) < 30) node.setAttribute("data-entity-id", seg.id);
      continue;
    }
    const owner = ownerAt(box.x, box.x + box.width, box.y + box.height / 2);
    if (owner != null) node.setAttribute("data-entity-id", owner);
  }
  void itemByOrg; void x;
}
// 悬停／选中的过渡只在这段时间开着：聚焦时打开，复原后约 0.8 秒关上；收展下级重画时立即关上
let hoverAnimTimer = 0;
let flipUntil = 0;
/**
 * 在 FLIP 布局动画结束后安全启停色带悬停淡化 CSS 过渡类名。
 * @param {boolean} on 是否开启悬停动画过渡
 */
function hoverAnim(on) {
  clearTimeout(hoverAnimTimer);
  const wait = flipUntil - performance.now();
  if (on && wait > 0) hoverAnimTimer = setTimeout(() => svg.node().classList.add("hover-anim"), wait);
  else if (on) svg.node().classList.add("hover-anim");
  else hoverAnimTimer = setTimeout(() => svg.node().classList.remove("hover-anim"), 800);
}
/**
 * 执行单机构及其关联上下游连接边的悬停高亮与无关背景淡化。
 * @param {number|null} id 悬停聚焦机构 ID（`null` 表示清除悬停）
 * @param {Iterable<number>} [related=[]] 一并保持高亮的关联机构 ID
 */
function focusOrg(id, related = []) {
  const chart = svg.node();
  if (id != null && ROOT_BAND_IDS.has(id)) {
    // 根机构：只标亮主带本身，不淡化其余（全图都是它的下级）
    if (chart.classList.contains("is-hovering")) hoverAnim(false);
    chart.classList.remove("is-hovering");
    for (const node of chart.querySelectorAll(".hover-on, .hover-related")) node.classList.remove("hover-on", "hover-related");
    for (const node of chart.querySelectorAll(`[data-entity-id="${id}"]`)) node.classList.add("hover-on");
    return;
  }
  if (chart.classList.contains("is-hovering") || id != null) hoverAnim(id != null);
  chart.classList.toggle("is-hovering", id != null);
  for (const node of chart.querySelectorAll(".hover-on, .hover-related")) node.classList.remove("hover-on", "hover-related");
  if (id == null) return;
  for (const node of chart.querySelectorAll(`[data-entity-id="${id}"]`)) node.classList.add("hover-on");
  // 演变虚线另一头的机构：清楚但稍淡，看得出虚线连到哪里
  for (const other of related) for (const node of chart.querySelectorAll(`[data-entity-id="${other}"]`)) node.classList.add("hover-related");
  for (const selected of sideState.focusIds) for (const node of chart.querySelectorAll(`[data-entity-id="${selected}"]`)) { node.classList.remove("hover-related"); node.classList.add("hover-on"); }
}

/**
 * 在页面图例容器内绘制根主带、下属色带、不确定虚线框、演变丝带与各类事件微图标编码说明。
 */
function renderLegend() {
  const directItems = [
    [`<rect x='0.8' y='0.8' width='28.4' height='12.4' fill='none' stroke='${COLOR.trunk}' stroke-width='1.6'/><rect x='0.8' y='0.8' width='28.4' height='4' fill='${COLOR.trunk}'/>`, `${CONFIG.rootLabel}外框：全部下级都在框内；框顶深色标题条即${CONFIG.rootLabel}本身的存续，改名处换写新名，撤后复置另起一框（${Object.keys(PERIOD_COLORS).join("、")}等时期见顶部表头）`],
    [`<rect y='3' width='30' height='8' rx='1.5' fill='${COLOR.institution}'/>`, `一条色带即一个机构的存续，长短即有记载的起止；${CONFIG.startLabel}在场的自左缘起，后设的平头起笔`],
    [`<rect x='0.5' y='2.5' width='29' height='9' fill='${COLOR.institution}' fill-opacity='0.12' stroke='${COLOR.institution}' stroke-opacity='0.7' stroke-dasharray='4 3'/>`, "虚线浅框：时间未定或始设未载（长度取上级存续期，不是确切起止）"],
    [`<rect x='0.5' y='2.5' width='29' height='9' fill='rgba(145, 128, 105, 0.05)' stroke='#918069' stroke-width='0.6' stroke-dasharray='2 3'/>`, "极淡细虚线框：起止都未载，长度只是有记载的范围，不是确切存续"],
    [`<path d='M4,11 L10,11 L7,5 Z' fill='${NOTE_INK.selfDate}'/>`, "▲ 年份＋变化：始置、始见（首条记载）、分置、合置、复置、改名、废罢"],
    ...EVENT_ICONS.filter(([kind]) => kind === "staff" || kind === "staffEnd").map(([kind, label]) => [drawEventIcon(d3.create("svg:g"), kind, 7, 7).node().outerHTML,
      `${label}${kind === "staff" ? "：段首置、复置、员额增减、随机构置、随机构复置（全部编制见点击后的详情）" : kind === "staffEnd" ? "：段尾罢（机构仍在）、随机构罢" : ""}`]),
    [`<rect x='0' y='4' width='22' height='7' fill='none' stroke='#918069' stroke-width='0.8'/><rect x='21' y='2' width='4' height='11' fill='#563905'/>`, "粗竖杠：彻底废置（无并入、改名或取代的后继）"],
    [`<text x='0' y='11' font-size='11' fill='#866d6d'>→ 某</text>`, "改隶去向（色带在此止于本图）"],
    [`<rect x='2' y='1' width='26' height='12' rx='6' fill='#918069'/><text x='5' y='10' font-size='9' fill='#fbf8f1'>＋N</text>`, "收起的下级数量；点＋展开，点－收起"],
    [`<circle cx='5' cy='7' r='2.6' fill='${LINK_INK}'/><path d='M7,7 H22' stroke='${LINK_INK}' stroke-width='1.4'/><path d='M21,3 L28,7 L21,11 Z' fill='${LINK_INK}'/>`, "演变关系：圆点为来源，箭头为后继；实线为合、虚线为分，悬停或选中时线旁小牌注“合、分、改”"],
    [`<rect x='1' y='2' width='28' height='10' fill='none' stroke='#a0432e'/>`, "点击机构突出其上下级与三步内演变对象，其他机构淡显并可点击；Shift＋点击增减多选，点击空白或 Esc 清除"],
    [`<rect x='1' y='2' width='28' height='10' fill='${COLOR.institution}' stroke='#918069'/><path d='M1,7 H12' stroke='#918069'/>`, "内部合并以跨行框表示；带高和行距只用于布局，不表示机构规模或员额"],
  ];
  document.getElementById("legend").innerHTML = directItems.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
}

bindPageControls();
// ── 局部放大：滚轮上下滑以光标处为中心放大缩小，按住拖动平移，横向滚动左右平移；
// 底部时间轴拖选一段即放大到这段，双击时间轴或按 Home 还原。图层只做几何缩放（字随之变大），
// 时间轴不缩放，按可见年份重排帝王、年号、年份
const MAX_ZOOM = 16;
/**
 * 将画布平移缩放变换限制在视口边界与最大允许倍率之内。
 */
function clampZoom() {
  const c = zoomCtx;
  if (!c) return;
  zoom.k = Math.max(1, Math.min(MAX_ZOOM, zoom.k));
  zoom.tx = Math.min(0, Math.max(c.width - c.width * zoom.k, zoom.tx));
  zoom.ty = Math.min(0, Math.max(c.axisY - c.axisY * zoom.k, zoom.ty));
}
let historyTimer = 0;
/**
 * 将当前缩放平移矩阵应用至主图根容器并同步通知外层变形时间轴视窗。
 * @param {boolean} [immediate=false] 是否跳过平滑过渡立即应用
 */
function applyZoom(immediate = false) {
  const c = zoomCtx;
  if (!c) return;
  clampZoom();
  c.root.attr("transform", zoom.k === 1 && !zoom.tx && !zoom.ty ? null : `translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`);
  const y0 = c.invert((c.plotLeft - zoom.tx) / zoom.k);
  const y1 = c.invert((c.plotRight - zoom.tx) / zoom.k);
  c.hint.text(`${Math.floor(y0)}—${Math.max(Math.floor(y0), Math.ceil(y1) - 1)} 年${zoom.k > 1.01 ? ` · 放大 ${zoom.k.toFixed(1)} 倍` : ""} · ${TIME_ZOOM ? "上下滑缩放时段，捏合局部放大（放大后可拖动）；底部时间轴拖选一段，双击还原" : "捏合局部放大（放大后可拖动），Home 还原"}`);
  // 时间轴重排较费时，连续滚动时稍后再画
  const paint = () => { historyTimer = 0; c.paintHistory((year) => zoom.tx + zoom.k * c.x(year), y0, y1); };
  clearTimeout(historyTimer);
  if (immediate) paint(); else historyTimer = setTimeout(paint, 60);
}
/**
 * 以指定屏幕像素点为中心按倍率缩放沿革画布。
 * @param {number} factor 缩放倍率因子
 * @param {number} px 缩放中心 X 像素坐标
 * @param {number} py 缩放中心 Y 像素坐标
 */
function zoomAt(factor, px, py) {
  const k = Math.max(1, Math.min(MAX_ZOOM, zoom.k * factor));
  zoom.tx = px - (px - zoom.tx) * k / zoom.k;
  zoom.ty = py - (py - zoom.ty) * k / zoom.k;
  zoom.k = k;
  applyZoom();
}
/**
 * 重置画布缩放倍率为 `1` 并归零平移偏移。
 * @param {boolean} [apply=true] 是否立即触发视图矩阵更新
 */
function resetZoom(apply = true) {
  Object.assign(zoom, { k: 1, tx: 0, ty: 0 });
  if (apply) applyZoom(true);
}
// 时段缩放：改看的时段后重排（跨度至少 3 年、不越出全时段）；连续滑动时合并重画
let viewFrame = 0;
// 时间轴缩放（上下滑缩放时段、横向滑平移时段、底部时间轴拖选、＋－←→键、?range=）暂时禁用；
// 捏合局部放大照常。改回 true 即恢复
const TIME_ZOOM = false;
/**
 * 在启用时间域缩放时更新可见起止年份区间并触发重绘。
 * @param {[number, number]} range 新起止年份区间
 */
function setViewRange(range) {
  if (!TIME_ZOOM) return;
  let [a, b] = range.map(Number);
  if (!Number.isFinite(a + b)) return;
  const span = Math.min(END - START, Math.max(MIN_VIEW_SPAN, b - a));
  a = Math.min(END - span, Math.max(START, a));
  viewRange = [a, a + span];
  if (viewFrame || !lastData) return;
  // 页面在后台时 requestAnimationFrame 不触发，另设定时器兜底，哪个先到用哪个
  const redraw = () => { if (!viewFrame) return; viewFrame = 0; draw(lastData); };
  viewFrame = 1;
  requestAnimationFrame(redraw);
  setTimeout(redraw, 50);
}
// 以某一年为不动点缩放时段
/**
 * 围绕指定公元年份锚点缩放可见时间域跨度。
 * @param {number} factor 跨度缩放因子
 * @param {number} year 锚点公元年份
 */
function zoomViewAt(factor, year) {
  const [a, b] = viewRange;
  const ratio = Math.max(0, Math.min(1, (year - a) / (b - a)));
  const span = (b - a) * factor;
  setViewRange([year - span * ratio, year - span * ratio + span]);
}
{
  const node = svg.node();
  const pointOf = (event) => d3.pointer(event, node);
  node.addEventListener("wheel", (event) => {
    if (!zoomCtx) return;
    if (!TIME_ZOOM && !(event.ctrlKey || event.metaKey)) return;   // 时间轴缩放禁用时，普通滚轮照常滚动页面
    event.preventDefault();
    const [px, py] = pointOf(event);
    const c = zoomCtx;
    if (event.ctrlKey || event.metaKey) {   // 捏合：局部放大
      zoomAt(Math.exp(-event.deltaY * 0.01), px, Math.min(py, c.axisY));
      return;
    }
    const yearAt = c.invert((px - zoom.tx) / zoom.k);
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {   // 横向滑：时段左右平移
      const span = viewRange[1] - viewRange[0];
      setViewRange(viewRange.map((year) => year + event.deltaX / ((c.plotRight - c.plotLeft) * zoom.k) * span));
      return;
    }
    zoomViewAt(Math.exp(event.deltaY * 0.002), yearAt);   // 上下滑：时段缩放，光标所在年份不动
  }, { passive: false });
  // 按住拖动平移（拖过 4 像素才算，免得吞掉点击机构看详情）
  let pan = null;
  let suppressClick = false;
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !zoomCtx || zoom.k <= 1.001) return;
    const [px, py] = pointOf(event);
    if (py >= zoomCtx.axisY) return;
    pan = { px, py, tx: zoom.tx, ty: zoom.ty, moved: false, id: event.pointerId };
  });
  window.addEventListener("pointermove", (event) => {
    if (!pan) return;
    const [px, py] = pointOf(event);
    if (!pan.moved && Math.hypot(px - pan.px, py - pan.py) < 4) return;
    pan.moved = true;
    node.style.cursor = "grabbing";
    zoom.tx = pan.tx + px - pan.px;
    zoom.ty = pan.ty + py - pan.py;
    applyZoom();
  });
  window.addEventListener("pointerup", () => {
    if (pan?.moved) suppressClick = true;
    pan = null;
    node.style.cursor = "";
  });
  node.addEventListener("click", (event) => { if (suppressClick) { suppressClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
  // 键盘：＋－ 放大缩小，←→↑↓ 平移，Home 或 0 还原
  window.addEventListener("keydown", (event) => {
    if (!zoomCtx || event.target.closest?.("input, textarea, select")) return;
    const step = 80;
    const span = viewRange[1] - viewRange[0];
    if (event.key === "Home" || event.key === "0") { resetZoom(false); setViewRange([START, END]); if (!viewFrame) applyZoom(true); }
    else if (!TIME_ZOOM && ["+", "=", "-", "_", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    else if (["+", "="].includes(event.key)) zoomViewAt(0.7, (viewRange[0] + viewRange[1]) / 2);
    else if (["-", "_"].includes(event.key)) zoomViewAt(1 / 0.7, (viewRange[0] + viewRange[1]) / 2);
    else if (event.key === "ArrowLeft") setViewRange(viewRange.map((year) => year - Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowRight") setViewRange(viewRange.map((year) => year + Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowUp") { zoom.ty += step; applyZoom(); }
    else if (event.key === "ArrowDown") { zoom.ty -= step; applyZoom(); }
    else return;
    event.preventDefault();
  });
}

// 编制开关画在图上：选中机构（有编制记载的）时，在它最长一段框的右上角放一个“编制”小按钮，点它展开或收起框内的编制行。
// 嵌入主项目时本页左栏不显示，只能靠这个按钮；独立页面左栏的“编制”按钮与它同步
/**
 * 切换编制细带全局展开/收起状态并触发带过渡动画的重绘。
 */
function toggleStaff() {
  sideState.staffOpen = !sideState.staffOpen;
  document.getElementById("side-staff")?.classList.toggle("is-on", sideState.staffOpen);
  animateNext = true;
  if (lastData) draw(lastData);
}
/**
 * 在当前选中且拥有编制记录的机构色带旁绘制快捷展开/收起编制按钮。
 * @param {any} root D3 根图层选择集
 */
function drawStaffToggle(root) {
  root.selectAll(".staff-toggle").remove();
  const id = sideState.selected;
  if (id == null || !lastModel) return;
  const org = lastModel.orgById.get(id);
  if (!org || !staffRowsOf(lastModel, org).length) return;
  const segments = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"]`)]
    .map((node) => { try { return { node, box: node.getBBox() }; } catch { return null; } })
    .filter((item) => item && item.box.width > 40 && item.box.height > 10);
  if (!segments.length) return;
  const size = 11, h = size + 6;
  const label = sideState.staffOpen ? "编制 ▴" : "编制 ▾";
  const w = textWidth(label, size) + 10;
  // 放在名称右边的空白里：取名称右端之后放得下按钮的那一段（最宽的优先），都放不下就不画在框里，改放在最宽一段框的右上角外侧
  const nameRight = (box) => Math.max(box.x, ...[...root.node().querySelectorAll("text.band-label")]
    .map((t) => { try { return t.getBBox(); } catch { return null; } })
    .filter((b) => b && b.x >= box.x - 2 && b.x < box.x + box.width && b.y < box.y + box.height && b.y + b.height > box.y)
    .map((b) => b.x + b.width));
  const fits = segments.map((item) => ({ ...item, free: item.box.x + item.box.width - 14 - nameRight(item.box) }))
    .filter((item) => item.free >= w + 8).sort((a, b) => b.box.width - a.box.width);
  const pick = fits[0] || segments.reduce((best, item) => (item.box.width > best.box.width ? item : best));
  const { node, box } = pick;
  const x0 = box.x + box.width - w - 14;
  const y0 = fits[0] ? box.y + Math.min(4, (box.height - h) / 2) : box.y - h - 2;
  const g = d3.select(node.parentNode).append("g").attr("class", "staff-toggle")
    .attr("role", "button").attr("tabindex", 0).style("cursor", "pointer");
  g.append("rect").attr("x", x0).attr("y", y0).attr("width", w).attr("height", h).attr("rx", h / 2)
    .attr("fill", sideState.staffOpen ? "#563905" : "#fbf8f1").attr("stroke", "#563905").attr("stroke-width", 0.8);
  g.append("text").attr("x", x0 + w / 2).attr("y", y0 + h / 2 + size * 0.36).attr("text-anchor", "middle")
    .attr("font-size", size).attr("fill", sideState.staffOpen ? "#fbf8f1" : "#563905").style("pointer-events", "none").text(label);
  g.append("title").text(sideState.staffOpen ? "收起编制" : "展开编制");
  const stop = (event) => event.stopPropagation();
  g.on("pointerdown", stop).on("mousedown", stop).on("pointerup", stop).on("mouseup", stop)
    .on("click", (event) => { event.stopPropagation(); event.preventDefault(); toggleStaff(); })
    .on("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleStaff(); } });
}
// ── 左栏（照主项目层级视图）：折叠小标题、搜索机构或官职、四个按钮，点选后时间线与详情写在左栏
/**
 * 同步搜索匹配集与用户多选聚焦集在 SVG 色带及无纪年按钮上的 `.is-selected` / `.is-match` 状态。
 */
function applySideFocus() {
  const chart = svg.node();
  const focus = new Set([...sideState.matches, ...sideState.focusIds]);
  chart.classList.toggle("has-focus", sideState.matches.size > 0);
  document.getElementById("side-undated")?.classList.toggle("is-on", directState.showUndated);
  for (const node of chart.querySelectorAll(".band[data-entity-id]")) {
    const id = Number(node.getAttribute("data-entity-id"));
    node.classList.toggle("is-match", focus.has(id));
    node.classList.toggle("is-selected", sideState.focusIds.has(id));
  }
}
// 让某机构画出来：展开它的各级上级；直隶根机构而时间未载的，展开“时间未载”
/**
 * 沿目标机构的显示父链逐级自动展开所有被收起的上级分组以使其在图中可见。
 * @param {object} org 目标机构对象
 */
function revealOrg(org) {
  if (!directParentOf) return;
  const seen = new Set();
  for (let parent = directParentOf(org); parent && !seen.has(parent.id) && !TRUNK_ROOT_TITLES.includes(parent.title); parent = directParentOf(parent)) {
    seen.add(parent.id);
    revealDirectExpansion(directState, parent.id);
  }
  if (isUndatedMember(org)) directState.showUndated = true;
}
// 多选集合由全局导航记录；空白、Esc和清除按钮统一清空集合。
/**
 * 清空当前全部聚焦选中机构、收起临时灰带展开态并通知宿主取消选中。
 */
function clearSelection() {
  directState.ctxExpanded = false;   // 换了焦点，灰带重新收起
  sideState.focusIds.clear();
  sideState.selected = null;
  resetZoom(false);
  tellParent(null);
  if (lastData) { animateNext = true; draw(lastData); } else restSelection();
  notifyDirectViewState();
}
/**
 * 选中或 `Shift` 切换选中指定机构（自动归一改隶显示分身至本尊 ID），展开其父链并触发自适应聚焦重绘。
 * @param {number} id 点击或指定的机构 ID
 * @param {{ restoring?: boolean, toggle?: boolean, preserve?: boolean }} [options={}] 恢复态、切换态与保留多选选项
 */
function selectOrg(id, { restoring = false, toggle = false, preserve = false } = {}) {
  if (!preserve) directState.ctxExpanded = false;
  // 中途改隶拆出的显示分身：点它就是点本机构
  id = lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = lastModel?.orgById.get(id);
  if (!org) return;
  const next = updateFocusSelection({ ids: [...sideState.focusIds], activeId: sideState.selected }, id, { toggle, preserve });
  sideState.focusIds = new Set(next.ids);
  sideState.selected = next.activeId;
  if (sideState.selected != null) revealOrg(lastModel.orgById.get(sideState.selected));
  resetZoom(false);
  animateNext = true;
  draw(lastData);
  if (sideState.selected != null) openDrawer(lastModel, lastModel.orgById.get(sideState.selected));
  if (!restoring) { tellParent(sideState.selected); notifyDirectViewState(); }
}

if (document.getElementById("side-panel")) {
  for (const button of document.querySelectorAll("#side-panel [data-fold]")) {
    button.addEventListener("click", () => button.closest(".side-section").classList.toggle("is-folded"));
  }
  document.addEventListener("evolution:select", (event) => {
    if (event.detail.id !== sideState.selected) selectOrg(event.detail.id);
  });
  // 原项目左栏（搜索、时间线、详情）选中某机构：图里随之聚焦；选的不是本图的机构则取消聚焦
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.data?.type !== "evolution:axis") return;
    const { left, right } = event.data;
    if (!(right > left)) return;
    if (EMBED_AXIS && Math.abs(EMBED_AXIS.left - left) < 0.5 && Math.abs(EMBED_AXIS.right - right) < 0.5) return;
    EMBED_AXIS = { left, right };
    if (lastData) draw(lastData);
  });
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "evolution:select") return;
    const id = event.data.id ?? null;
    if (id === sideState.selected && (event.data.preserveFocus || event.data.restoring || sideState.focusIds.size === 1)) return;
    if (id == null || !lastModel?.orgById.has(id)) { if (sideState.selected != null) clearSelection({ all: true }); return; }
    selectOrg(id, { restoring: event.data.restoring === true, preserve: event.data.preserveFocus === true });
  });
  window.addEventListener("message", event => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "evolution:toggle-undated") return;
    directState.showUndated = !directState.showUndated;
    animateNext = true; draw(lastData); notifyDirectViewState();
  });
  window.addEventListener('message', restoreDirectViewState);
  // 独立页左栏：悬停、点选某条记载或编制，图上对应的事件图标高亮
  for (const id of ["side-timeline", "side-detail"]) {
    const host = document.getElementById(id);
    const evidenceAt = (target) => {
      const row = target.closest?.("[data-timepoint-id], [data-relation-id]");
      const tp = Number(row?.dataset.timepointId), rel = Number(row?.dataset.relationId);
      return row ? { timepointIds: Number.isSafeInteger(tp) && tp ? [tp] : [], relationIds: Number.isSafeInteger(rel) && rel ? [rel] : [] } : null;
    };
    host?.addEventListener("mouseover", (event) => { HOVER_LINKED_EVENT = evidenceAt(event.target); applyLinkedMarks(); });
    host?.addEventListener("mouseleave", () => { HOVER_LINKED_EVENT = null; applyLinkedMarks(); });
    host?.addEventListener("click", (event) => { const hit = evidenceAt(event.target); if (hit) { LINKED_EVENT = hit; applyLinkedMarks(); highlightSideTimeline(hit); } });
  }
  // 原项目左栏时间线悬停（evolution:event-highlight）或点选（evolution:event-focus）某条记载：图上对应的事件图标高亮
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin) return;
    const type = event.data?.type;
    if (type !== "evolution:event-highlight" && type !== "evolution:event-focus") return;
    const evidence = { timepointIds: event.data.timepointIds || [], relationIds: event.data.relationIds || [], year: event.data.year ?? null };
    const empty = !evidence.timepointIds.length && !evidence.relationIds.length;
    if (type === "evolution:event-focus") LINKED_EVENT = empty ? null : evidence;
    else HOVER_LINKED_EVENT = empty ? null : evidence;
    applyLinkedMarks();
  });
  // 点图上空白处或按 Esc 取消选中（点机构、收展按钮、表头注记不算空白）
  svg.node().addEventListener("click", (event) => {
    // 事件路径在派发时确定，重绘删除旧 DOM 后仍能识别原点击所属的控件。
    const controls = ".band, .direct-toggles, .top-event-notes, .history-host, .history-brush, .phase-name, .phase-sub, .staff-row, [role=button]";
    if (event.defaultPrevented || performance.now() < ignoreBlankClickUntil || event.composedPath().some((node) => node.matches?.(controls))) return;
    if (sideState.selected != null) clearSelection();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sideState.selected != null && !event.target.closest?.("input, textarea, select")) clearSelection();
  });
  const results = document.getElementById("side-results");
  document.getElementById("side-search").addEventListener("input", (event) => {
    const query = event.target.value.trim();
    sideState.query = query;
    sideState.matches = new Set();
    if (!query || !lastData) { results.innerHTML = ""; applySideFocus(); return; }
    const titleOf = new Map(lastData.orgs.map((org) => [org.id, org.title]));
    const hits = new Map();
    for (const org of lastData.orgs) if (org.title.includes(query)) hits.set(org.id, "");
    for (const post of lastData.staff) if (post.title.includes(query) && titleOf.has(post.org) && !hits.has(post.org)) hits.set(post.org, `设${post.title}`);
    sideState.matches = new Set(hits.keys());
    const drawn = new Set([...svg.node().querySelectorAll(".band[data-entity-id]")].map((node) => Number(node.getAttribute("data-entity-id"))));
    for (const org of lastData.orgs) if (TRUNK_ROOT_TITLES.includes(org.title)) drawn.add(org.id);   // 根机构是整条主带，另一种画法
    results.innerHTML = [...hits].slice(0, 60).map(([id, why]) => `<button type="button" data-id="${id}">${escapeHtml(titleOf.get(id))}<small>${escapeHtml([why, drawn.has(id) ? "" : "已收起"].filter(Boolean).join(" · "))}</small></button>`).join("")
      || '<p class="muted">没有匹配的机构或官职</p>';
    applySideFocus();
  });
  results.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-id]");
    if (button) selectOrg(Number(button.dataset.id), { toggle: event.shiftKey });
  });
  const staffButton = document.getElementById("side-staff");
  staffButton?.addEventListener("click", toggleStaff);
  const expandButton = document.getElementById("side-expand");
  expandButton.addEventListener("click", () => {
    sideState.expandAll = !sideState.expandAll;
    expandButton.classList.toggle("is-on", sideState.expandAll);
    expandButton.textContent = sideState.expandAll ? "收起" : "展开";
    if (sideState.expandAll) for (const org of lastData?.orgs || []) revealDirectExpansion(directState, org.id);
    else {
      directState.expanded.clear();
      for (const id of directState.autoExpanded) directState.collapsed.add(id);
    }
    animateNext = true;
    draw(lastData);
    notifyDirectViewState();
  });
  const undatedButton = document.getElementById("side-undated");
  undatedButton.addEventListener("click", () => {
    directState.showUndated = !directState.showUndated;
    undatedButton.classList.toggle("is-on", directState.showUndated);
    animateNext = true;
    draw(lastData);
    notifyDirectViewState();
  });
  document.getElementById("side-reset").addEventListener("click", () => {
    resetZoom(false);
    viewRange = [START, END];
    sideState.query = "";
    sideState.matches.clear();
    document.getElementById("side-search").value = "";
    results.innerHTML = "";
    clearSelection({ all: true });
  });
  document.getElementById("side-legend").addEventListener("click", () => { const help = document.querySelector(".chart-help"); help.open = !help.open; });
}

// 一屏放下：先按窗口宽排一次，量出图高；再把内部画布加宽到与可视区同宽高比，整体缩小到一屏，不上下滑动
const FIT_SCREEN = true;
/**
 * 执行带可选 FLIP 平滑几何过渡动画的完整沿革图重绘入口。
 * @param {object} data 沿革数据对象
 */
function draw(data) {
  lastData = data;
  clearTimeout(hoverAnimTimer);
  const animate = animateNext && renderInfo && zoom.k === 1 && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  animateNext = false;
  const viewBoxY = Number((svg.node().getAttribute?.("viewBox") || "0 0").trim().split(/[\s,]+/)[1]) || 0;
  const prev = animate ? { ...renderInfo, rows: new Map([...renderInfo.rows].map(([id, row]) => [id, { ...row }])), scale: currentScale(), viewBoxY } : null;
  if (prev) {
    // 从当前帧捕获纵向位置，包含悬停挪行和未结束的过渡；快速换焦点不退回旧基准。
    const inverse = renderInfo.root.getCTM()?.inverse();
    const previousBands = new Map();
    for (const node of renderInfo.root.querySelectorAll(".band[data-entity-id]")) {
      const id = Number(node.getAttribute("data-entity-id"));
      if (!previousBands.has(id)) previousBands.set(id, node);
    }
    for (const [id, row] of prev.rows) {
      const node = previousBands.get(id);
      if (!node || node.classList.contains("parent-ribbon-body") || !inverse) continue;
      const matrix = inverse.multiply(node.getCTM());
      row.y = new DOMPoint(0, row.y).matrixTransform(matrix).y;
    }
    const body = renderInfo.root.querySelector(".parent-ribbon-body");
    if (body) { try { const box = body.getBBox(); prev.rootBody = { y: box.y, height: box.height }; } catch { /* 隐藏容器无几何 */ } }
  }
  // Capture the on-screen CSS transition position before disabling hover
  // transitions; removing the class first snaps computed transforms to their end.
  svg.node().classList.remove("hover-anim");
  drawNow(data);
  if (prev) flipFrom(prev);
}
// 当前一屏缩放比例：样式宽 ÷ 画布宽
/**
 * 计算 SVG 元素当前 CSS 渲染像素宽度相对于逻辑属性宽度的缩放比例。
 * @returns {number} 当前屏幕缩放比
 */
function currentScale() {
  const node = svg.node();
  const css = parseFloat(node.style.width);
  return css && +node.getAttribute("width") ? css / +node.getAttribute("width") : 1;
}
// FLIP 过渡：每个图形按所在行，从“旧行位置、旧缩放比例”变换回到新位置。
// 横向按时间等比，只随画布宽与缩放比例伸缩；竖向按行平移。新出现的行从其上级的旧位置滑出并渐显
/**
 * 对比重绘前后两帧色带、分组框与标签几何快照，执行读写分离的 D3 FLIP 平滑位移动画。
 * @param {object|null} prev 重绘前捕获的几何快照
 */
function flipFrom(prev) {
  const info = renderInfo;
  if (!info || !prev) return;
  // drawNow restores selection highlighting and may re-enable hover CSS
  // transitions. Disable them again before D3 writes its FLIP start matrix:
  // otherwise CSS animates that matrix too and the two transitions compete.
  clearTimeout(hoverAnimTimer);
  svg.node().classList.remove("hover-anim");
  const c = prev.scale / currentScale();
  // CSS pixels are scale * (SVG y - viewBox.minY). Preserve that origin when
  // changing scale instead of treating the cropped viewBox as if it began at 0.
  const viewBoxY = Number((svg.node().getAttribute?.("viewBox") || "0 0").trim().split(/[\s,]+/)[1]) || 0;
  const originY = viewBoxY - c * (prev.viewBoxY ?? viewBoxY);
  const a = c * prev.available / info.available;
  const b = c * prev.plotLeft - a * info.plotLeft;
  const rows = [...info.rows].map(([id, row]) => ({ id, ...row })).sort((p, q) => p.y0 - q.y0);
  const rowAt = (y) => rows.find((row) => y >= row.y0 && y < row.y1) || null;
  const sourceY = (id) => {
    if (prev.rows.has(id)) return { y: prev.rows.get(id).y, fresh: false };
    const seen = new Set();
    for (let org = lastModel?.orgById.get(id); org && !seen.has(org.id); org = directParentOf?.(org)) {
      seen.add(org.id);
      if (prev.rows.has(org.id)) return { y: prev.rows.get(org.id).y, fresh: true };
    }
    return null;
  };
  const rootInverse = info.root.getCTM()?.inverse();
  const DURATION = 420;
  flipUntil = performance.now() + DURATION + 40;   // 收展动画进行中，悬停过渡先不开
  const animate = (element, d, fresh) => {
    const selection = d3.select(element);
    const original = element.getAttribute("transform") || "";
    selection.attr("transform", `matrix(${a},0,0,${c},${b},${d + originY}) ${original}`.trim())
      .transition().duration(DURATION).ease(d3.easeCubicInOut).attr("transform", original || "translate(0,0)")
      .on("end", () => { if (!original) element.removeAttribute("transform"); });
    if (fresh) selection.style("opacity", 0).transition("fade").delay(DURATION * 0.35).duration(DURATION * 0.65).style("opacity", null);
  };
  // Capture all geometry before the first animation write. Interleaving getBBox /
  // getCTM with transforms forces a new SVG layout for each following element.
  const animations = [];
  for (const layer of info.root.children) {
    const isBranch = layer.classList.contains("branch-layer");
    for (const element of [...layer.children]) {
      let center = null;
      if (isBranch) {
        const toNew = (selection) => selection.transition().duration(DURATION).ease(d3.easeCubicInOut);
        const oldSpace = `matrix(${a},0,0,${c},${b},${originY})`;
        if (element.classList.contains("parent-ribbon-body") && prev.rootBody) {
          const y = element.getAttribute("y"), height = element.getAttribute("height");
          animations.push(() => {
            toNew(d3.select(element).attr("transform", oldSpace).attr("y", prev.rootBody.y).attr("height", prev.rootBody.height))
              .attr("transform", "translate(0,0)").attr("y", y).attr("height", height)
              .on("end", () => element.removeAttribute("transform"));
          });
          continue;
        }
        if (element.tagName === "path" && element.classList.contains("hierarchy-join")) {
          let id = null;
          try { id = element.hasAttribute("data-entity-id") ? Number(element.getAttribute("data-entity-id")) : info.rowOf(element.getPointAtLength(element.getTotalLength() / 2).y); } catch { /* 空路径 */ }
          let from = id != null ? prev.fans.get(id) : null;
          let fresh = false;
          if (!from && id != null) {   // 新连出的：从其上级（或最近的已画出的祖先）原来的连线处长出
            const seen = new Set();
            for (let org = directParentOf?.(lastModel?.orgById.get(id)); org && !seen.has(org.id) && !from; org = directParentOf?.(org)) { seen.add(org.id); from = prev.fans.get(org.id); }
            fresh = true;
          }
          const d = element.getAttribute("d");
          animations.push(() => {
            if (from) {
              const selection = d3.select(element).attr("transform", oldSpace).attr("d", from);
              toNew(selection).attr("transform", "translate(0,0)").attrTween("d", () => d3.interpolateString(from, d))
                .on("end", () => element.removeAttribute("transform"));
              if (fresh) selection.style("opacity", 0).transition("fade").duration(DURATION).style("opacity", null);
            } else {
              d3.select(element).style("opacity", 0).transition("fade").delay(DURATION * 0.4).duration(DURATION * 0.6).style("opacity", null);
            }
          });
          continue;
        }
        animations.push(() => animate(element, 0, false));
        continue;
      }
      const owner = Number(element.getAttribute("data-entity-id"));
      const owned = element.hasAttribute("data-entity-id") ? info.rows.get(owner) : null;
      const isGrid = layer.classList.contains("grid-layer");
      // Tagged elements already have a row from the layout model. Only unowned
      // geometry needs a DOM measurement to identify the corresponding row.
      if (!owned && !isGrid) {
        try {
          const box = element.getBBox();
          const point = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(rootInverse.multiply(element.getCTM()));
          center = point.y;
        } catch { /* 无几何的元素 */ }
      }
      const row = isGrid ? null : owned ? { id: owner, ...owned } : center == null ? null : rowAt(center);
      if (!row) { animations.push(() => animate(element, 0, false)); continue; }
      const source = sourceY(row.id);
      animations.push(() => animate(element, source ? c * (source.y - row.y) : 0, !source || source.fresh));
    }
  }
  // 底部时间轴在图层之外：整体随上框线位置平移
  const history = svg.node().querySelector(".history-host");
  if (history) animations.push(() => animate(history, c * prev.axisY - info.axisY * c, false));
  for (const startAnimation of animations) startAnimation();
}
const FOCUS_ZOOM_MAX = 2.5;   // 焦点区域至多放大 2.5 倍
const CTX_MAX = 12;            // 聚焦时上下文行至多 12 高：够写小字，不与焦点抢空间
/**
 * 计算自适应聚焦字号倍率与局部时间拉伸参数，完成正式帧 SVG 绘制与状态上报。
 * @param {object} data 沿革数据对象
 */
function drawNow(data) {
  const scroll = document.getElementById("chart-scroll");
  const node = svg.node();
  FOCUS_ZOOM = 1;
  ALL_ROW_EXTRA = 0;
  CTX_ROW = 4;
  CTX_SUMMARY_LANE = 6;
  // Geometry trials share immutable indexes, but never cache across draws: data
  // corrections and phase updates must be reflected in the next interaction.
  const preparedContext = { model: prepareBase(data) };
  preparedContext.parentOf = createDisplayParentResolver(preparedContext.model.orgs);
  // 容器还没有尺寸（隐藏的 iframe 等）时照常排，等 resize 再缩放
  if (!FIT_SCREEN || scroll.clientWidth < 50 || window.innerHeight < 50) { render(data, null, { preparedContext }); return; }
  node.style.width = "";
  node.style.height = "";
  const availW = scroll.clientWidth;
  const availH = Math.max(320, window.innerHeight - scroll.getBoundingClientRect().top - 4);
  // 嵌入且与原时间线对齐时：宽度就是 iframe 宽，不另放宽；放不下时整图缩小（见下）。
  // 缩小比沿用上一次的（点选、收展时图高变化不大），通常一次排版就定，不必从 1 起反复试算
  // 聚焦时由行高分配铺满一屏，缩小比从 1 起（压到最细仍放不下才缩小）；非聚焦沿用上次的
  if (!EMBED_AXIS || sideState.selected != null) EMBED_SCALE = 1;
  const baseW = EMBED_AXIS ? availW / EMBED_SCALE : Math.max(1100, availW);
  // 聚焦与全图共用原有尺寸规则，不把选中机构拉伸成另一套图。
  let finalWidth = baseW;
  const measure = (width) => { finalWidth = width; return render(data, width, { measureOnly: true, preparedContext }); };
  let metrics = measure(baseW);
  const h = metrics.height;
  if (h > availH && !EMBED_AXIS && !metrics.selected) metrics = measure(Math.max(1100, Math.round(h * availW / availH)));
  // 聚焦（焦点 + 上下文）：只调图中各行的高，表头与底部时间轴不放大。
  // 焦点行先加高，上下文行取放得下的最高一档（够高才写名），仍有余各行平均加高
  if (metrics.selected && (FOCUS_ROW_COUNT || CTX_ROWS.length)) {
    const limit = availH * baseW / availW;
    const base = metrics.height;
    const grow = (c) => d3.sum(CTX_ROWS, (nat) => Math.min(c, nat) - Math.min(4, nat));
    const k = FOCUS_NAT ? Math.max(1, Math.min(FOCUS_ZOOM_MAX, 1 + (limit - base) / FOCUS_NAT)) : 1;
    const room = limit - base - FOCUS_NAT * (k - 1);
    let ctx = 4;
    for (let c = k < FOCUS_ZOOM_MAX && FOCUS_NAT ? CTX_MAX : ROW2; c >= 4; c -= 0.5) if (grow(c) <= room) { ctx = c; break; }
    const left = room - grow(ctx);
    const all = ctx >= ROW2 && left > 0 ? Math.min(12, Math.floor(left / (CTX_ROWS.length + FOCUS_ROW_COUNT) * 2) / 2) : 0;
    if (ctx > 4 || k > 1 || all > 0) { CTX_ROW = ctx; FOCUS_ZOOM = k; ALL_ROW_EXTRA = all; metrics = measure(baseW); }
    // 各行都放到上限后仍有余：给灰带内的细线加行距，铺满一屏，不在框底留一片空白
    const spare = limit - metrics.height;
    if (CTX_LANE_COUNT && spare > 2) {
      CTX_SUMMARY_LANE = Math.min(16, 6 + Math.floor((spare / CTX_LANE_COUNT) * 2) / 2);
      metrics = measure(baseW);
    }
  }
  // 嵌入：仍放不下的整图缩小。按比例放宽排版宽度、对齐坐标同除，缩小后宽度仍是 iframe 宽、刻度仍对齐
  if (EMBED_AXIS) {
    // 放宽后行内折字可能变少、图变矮，多算几轮，直到正好撑满（不放大超过 1）
    for (let i = 0; i < 4; i += 1) {
      const target = Math.min(1, availH / metrics.height);
      if (Math.abs(target - EMBED_SCALE) < 0.002) break;
      EMBED_SCALE = target;
      metrics = measure(availW / EMBED_SCALE);
    }
  }
  // Commit one DOM tree after all sizing trials; trial layout uses the exact
  // same width, focus growth and scale convergence rules as the painted pass.
  render(data, finalWidth, { preparedContext, viewportHeight: EMBED_AXIS ? availH / EMBED_SCALE : 0 });
  // 放大倍数等留到下次重排前：悬停时补写的名称按它取字号，与图上放大后的字一致
  // 嵌入：横向鱼眼的分段比例告诉原项目，底部时间线按同一比例重画（变了才发）
  if (EMBED && SHOWN_START != null && SHOWN_START !== lastSentStart && lastCaseMessage) {
    lastSentStart = SHOWN_START;
    lastWarpKey = "";   // 原项目换范围时清掉鱼眼，重发一次
    window.parent.postMessage({ ...lastCaseMessage, start: SHOWN_START }, window.location.origin);
  }
  if (EMBED) {
    const key = JSON.stringify(CURRENT_WARP);
    if (key !== lastWarpKey) { lastWarpKey = key; window.parent.postMessage({ type: "evolution:warp", warp: CURRENT_WARP }, "*"); }
  }
  const w = +node.getAttribute("width"), h2 = +node.getAttribute("height");
  const scale = EMBED_AXIS ? EMBED_SCALE : Math.min(availW / w, availH / h2, 1);
  node.style.width = `${Math.floor(w * scale)}px`;
  node.style.height = `${Math.floor(h2 * scale)}px`;
  node.style.maxWidth = "none";
  if (EMBED) window.parent.postMessage({ type: "evolution:undated-state",
    rootId: lastModel?.orgByTitle.get(CONFIG.root[0])?.id,
    available: Boolean(directState.undatedHidden.length || directState.undatedShown),
    shown: Boolean(directState.undatedShown),
  }, window.location.origin);
}

renderLegend();
loadTimelineBootstrap({ config: CONFIG, embedded: EMBED })
  .then(({ data, history }) => { HISTORY.svg = history.svg; HISTORY.meta = history.meta; return data; })
  .then((data) => {
    data = projectInstitutionScope(data);
    if (!data.orgs.some(org => CONFIG.root.includes(org.title))) throw new Error("当前时间范围没有研究机构的有效截面，请调整导出的时间范围");
    trimUnattestedStarts(data);
    // 原始关系完整保留供详情核对；只有证据日期和两端区间一致的关系进入绘制。
    // 连到统称的关系展开到实例；只记作“记载”的演变关系按两端存废判定分合（见 relation_graph.js）
    const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, CONFIG.aliases)));
    data = { ...adapted, externalEndpointGroups: buildExternalEndpointGroups(data), allLinks: data.allLinks || data.links, links: adapted.renderLinks };
    // 关系按完整区段校验之后再拆中途改隶的显示分身
    data = splitReassignedSegments(data, data.orgs.filter((org) => CONFIG.root.includes(org.title)).map((org) => org.id));
    // ?select=机构名：打开时即点选该机构（核对与截图用）
    const askedSelect = new URLSearchParams(location.search).get("select");
    const selectedOrg = askedSelect && data.orgs.find((org) => org.title === askedSelect);
    if (selectedOrg) sideState.selected = selectedOrg.id;
    // 嵌入时告诉原项目本图画的是哪个机构、时间范围（原项目据此对齐时间轴、定位根机构）
    const rootOrg = data.orgs.find((org) => org.title === CONFIG.root[0]);
    lastCaseMessage = { type: "evolution:case", rootId: rootOrg?.id ?? null, rootTitle: CONFIG.rootLabel,
      relationEntityIds: institutionRelationCandidates(data), hasConfiguredPhases: CONFIG.hasConfiguredPhases, start: CONFIG.range[0], end: CONFIG.range[1] };
    if (EMBED) window.parent.postMessage(lastCaseMessage, window.location.origin);
    if (sideState.selected != null) sideState.focusIds.add(sideState.selected);
    draw(data);
    notifyDirectViewState(true);
    if (!CONFIG.hasConfiguredPhases && rootOrg) {
      const controller = new AbortController();
      let requestSerial = 0;
      const applyResult = result => {
        const applied = applyPhaseResponse(CONFIG, result, rootOrg.id);
        const disclosure = [result.inputDisclosure, Array.isArray(result.limitations) ? result.limitations.join("；") : result.limitations].filter(Boolean).join("\n");
        phaseSummaryState = applied ? { status: "ready", error: "", disclosure } : {
          status: "insufficient", error: Array.isArray(result.limitations) ? result.limitations.join("；") : String(result.limitations || "证据不足，暂不划分阶段"), disclosure
        };
      };
      const onModelResult = event => {
        if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin
          || event.data?.type !== 'evolution:phase-result' || Number(event.data.entityId) !== rootOrg.id) return;
        try {
          applyResult(event.data.result);
          requestSerial += 1; // A late automatic response must not replace a manual retry.
        } catch (error) {
          phaseSummaryState = { status: "error", error: error.message };
        }
        draw(data);
      };
      window.addEventListener('message', onModelResult);
      window.addEventListener("pagehide", () => {
        controller.abort(); window.removeEventListener('message', onModelResult);
      }, { once: true });
      const readOrGeneratePhases = async (allowGeneration = false) => {
        if (phaseSummaryState.status === "loading") return;
        const serial = ++requestSerial;
        const previousPhaseState = JSON.stringify(phaseSummaryState);
        phaseSummaryState = { status: allowGeneration ? "loading" : "idle", error: "" };
        // Reading an absent cached result must not rebuild an unchanged chart twice.
        if (allowGeneration || JSON.stringify(phaseSummaryState) !== previousPhaseState) draw(data);
        const pendingPhaseState = JSON.stringify(phaseSummaryState);
        let phaseGeometryChanged = false;
        try {
          const result = await loadPhaseSummary(rootOrg.id, {
            allowGeneration,
            signal: controller.signal,
            onProgress: progress => {
              if (controller.signal.aborted || serial !== requestSerial || phaseSummaryState.status !== "loading") return;
              const progressLabel = phaseProgressLabel(progress);
              if (phaseSummaryState.progressLabel !== progressLabel) {
                phaseSummaryState = { ...phaseSummaryState, progressLabel };
                draw(data);
              }
            },
          });
          if (controller.signal.aborted || serial !== requestSerial) return;
          if (result.status === "ready") { applyResult(result); phaseGeometryChanged = true; }
          else phaseSummaryState = { status: "idle", error: "" };
        } catch (error) {
          if (controller.signal.aborted || serial !== requestSerial) return;
          phaseSummaryState = { status: "error", error: error.message };
        }
        if (phaseGeometryChanged || JSON.stringify(phaseSummaryState) !== pendingPhaseState) draw(data);
      };
      retryPhaseSummary = () => readOrGeneratePhases(true);
      void readOrGeneratePhases();
    }
    let timer = null;
    const sizeOf = () => `${document.getElementById("chart-scroll").clientWidth}x${window.innerHeight}`;
    let lastSize = sizeOf();
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = sizeOf();
        if (now !== lastSize && (FIT_SCREEN || now.split("x")[0] !== lastSize.split("x")[0])) { lastSize = now; draw(data); }
      }, 150);
    };
    window.addEventListener("resize", onResize);
    // 嵌在原项目里时，iframe 随左栏收起、拖宽而变尺寸，不一定触发 resize：直接盯图的容器
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(document.getElementById("chart-scroll"));
  })
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });

Object.defineProperties(globalThis, {
  tagByOrg: { get: () => tagByOrg, configurable: true },
  hoverAnim: { get: () => hoverAnim, configurable: true },
  focusOrg: { get: () => focusOrg, configurable: true },
  renderLegend: { get: () => renderLegend, configurable: true },
  MAX_ZOOM: { get: () => MAX_ZOOM, configurable: true },
  clampZoom: { get: () => clampZoom, configurable: true },
  applyZoom: { get: () => applyZoom, configurable: true },
  zoomAt: { get: () => zoomAt, configurable: true },
  resetZoom: { get: () => resetZoom, configurable: true },
  TIME_ZOOM: { get: () => TIME_ZOOM, configurable: true },
  setViewRange: { get: () => setViewRange, configurable: true },
  zoomViewAt: { get: () => zoomViewAt, configurable: true },
  toggleStaff: { get: () => toggleStaff, configurable: true },
  drawStaffToggle: { get: () => drawStaffToggle, configurable: true },
  applySideFocus: { get: () => applySideFocus, configurable: true },
  revealOrg: { get: () => revealOrg, configurable: true },
  clearSelection: { get: () => clearSelection, configurable: true },
  selectOrg: { get: () => selectOrg, configurable: true },
  FIT_SCREEN: { get: () => FIT_SCREEN, configurable: true },
  draw: { get: () => draw, configurable: true },
  currentScale: { get: () => currentScale, configurable: true },
  flipFrom: { get: () => flipFrom, configurable: true },
  FOCUS_ZOOM_MAX: { get: () => FOCUS_ZOOM_MAX, configurable: true },
  CTX_MAX: { get: () => CTX_MAX, configurable: true },
  drawNow: { get: () => drawNow, configurable: true },
  hoverAnimTimer: { get: () => hoverAnimTimer, set: (v) => { hoverAnimTimer = v; }, configurable: true },
  flipUntil: { get: () => flipUntil, set: (v) => { flipUntil = v; }, configurable: true },
  historyTimer: { get: () => historyTimer, set: (v) => { historyTimer = v; }, configurable: true },
  viewFrame: { get: () => viewFrame, set: (v) => { viewFrame = v; }, configurable: true }
});

export { tagByOrg, hoverAnim, focusOrg, renderLegend, MAX_ZOOM, clampZoom, applyZoom, zoomAt, resetZoom, TIME_ZOOM, setViewRange, zoomViewAt, toggleStaff, drawStaffToggle, applySideFocus, revealOrg, clearSelection, selectOrg, FIT_SCREEN, draw, currentScale, flipFrom, FOCUS_ZOOM_MAX, CTX_MAX, drawNow, hoverAnimTimer, flipUntil, historyTimer, viewFrame };
