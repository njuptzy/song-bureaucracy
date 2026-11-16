/**
 * 顶部年份副标题栏同年多月阶段切换芯片、月份浏览与跨年对比入口绘制模块。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';
import { canvasSlot } from '../design/canvas_shell.js';
import { svgBoundsInDesign, svgLocalBounds } from '../stage/svg_geometry.js';
import { appendNodeChangeText, NODE_CHANGE_PAPER } from './node_change_renderer.js';
import { svgTextRight as textRight } from '../stage/svg_text_metrics.js';
const INTRA_YEAR_STAGE_Y = 110;
const INTRA_YEAR_CHANGE_MAX_X = 1385;
const INTRA_YEAR_ROW_MIN_X = 560;

/**
 * 在年内阶段控制栏追加带透明点击热区的文字操作胶囊。
 * @param {SVGGElement} layer 控制栏图层
 * @param {SVGGElement} chip 单个操作项容器
 * @param {number} x 起始水平设计坐标
 * @param {string} text 按钮文字
 * @returns {number} 该胶囊右边缘坐标
 */
function appendHeaderTextAction(layer, chip, x, text) {
  chip.classList.add("header-text-action");
  const hit = svgElement("rect", { class: "header-text-action-hit", x, y: INTRA_YEAR_STAGE_Y - 10, height: 20 });
  chip.appendChild(hit);
  const label = appendNodeChangeText(chip, { x, y: INTRA_YEAR_STAGE_Y + 0.5, text, size: 13, fill: "#918069" });
  label.classList.add("header-text-action-text");
  layer.appendChild(chip);
  const right = textRight(label, x + 40);
  hit.setAttribute("width", String(right - x));
  chip.insertBefore(svgElement("line", {
    class: "header-text-action-line", x1: x, x2: right,
    y1: INTRA_YEAR_STAGE_Y + 9, y2: INTRA_YEAR_STAGE_Y + 9,
  }), label);
  return right;
}

/**
 * 重绘所选年份下的年内分月阶段按钮、变更摘要文案及月份/对比触发器。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} model 阶段列表、当前激活阶段、变更文案与布局参数
 * @param {object} actions 阶段切换、月份选择与对比触发回调集合
 */
export function drawIntraYearStages(svg, { stages, active, canCompare, canBrowseMonths, hasChangeInfo, monthLabel, changeText, changePrefix, layout }, actions) {
  if (!svg) return;
  svg.querySelector(".intra-year-stages")?.remove();
  if (!stages.length && !hasChangeInfo && !canCompare && !canBrowseMonths) return;
  const layer = svgElement("g", { class: "intra-year-stages", role: "group", "aria-label": "年内分段" });
  svg.appendChild(layer);
  let x = 0;
  if (canBrowseMonths) {
    const chip = svgElement("g", { class: "hierarchy-month-picker", role: "button", tabindex: 0,
      "aria-haspopup": "dialog", "aria-label": "选择月份截面" });
    const right = appendHeaderTextAction(layer, chip, 0,
      `${monthLabel} ▾`);
    chip.style.cursor = "pointer";
    const open = event => {
      event.preventDefault(); event.stopPropagation();
      actions.toggleMonth(chip);
    };
    select(chip).on("mousedown", event => event.preventDefault())
      .on("click", open).on("keydown", event => {
        if (event.key === "Enter" || event.key === " ") open(event);
      });
    x = right + 10;
  }
  if (canCompare) {
    const chip = svgElement("g", {
      class: "intra-year-compare",
      role: "button",
      tabindex: 0,
      "aria-haspopup": "dialog",
      "aria-label": "与指定年份月份的截面比较",
    });
    const right = appendHeaderTextAction(layer, chip, x, "比较…");
    chip.style.cursor = "pointer";
    const title = svgElement("title");
    title.textContent = "以当前画面为前一截面，选择年份和月份比较";
    chip.appendChild(title);
    const open = (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.toggleCompare(chip);
    };
    select(chip)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", open)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") open(event);
      });
    x = right + 10;
  }
  if (stages.length) {
    const hint = appendNodeChangeText(layer, { x, y: INTRA_YEAR_STAGE_Y, text: "年内", size: 10, fill: "#918069" });
    x = textRight(hint, x + 22) + 8;
  }
  const chips = [];
  stages.forEach((stage, index) => {
    const isActive = stage.moment === active;
    const isLast = index === stages.length - 1;
    const chip = svgElement("g", {
      class: "intra-year-stage",
      role: "button",
      tabindex: 0,
      "aria-pressed": String(isActive),
      "aria-label": `查看${stage.label}的截面`,
    });
    const surface = svgElement("rect", {
      y: INTRA_YEAR_STAGE_Y - 7.5,
      height: 15,
      rx: 7.5,
      fill: isActive ? "#563905" : NODE_CHANGE_PAPER,
      stroke: "#563905",
      "stroke-opacity": isActive ? 1 : 0.45,
      "stroke-width": 0.8,
    });
    chip.appendChild(surface);
    const label = appendNodeChangeText(chip, {
      x: x + 8,
      y: INTRA_YEAR_STAGE_Y + 0.5,
      text: stage.label,
      size: 10,
      fill: isActive ? NODE_CHANGE_PAPER : "#563905",
    });
    layer.appendChild(chip);
    const right = textRight(label, x + 60) + 8;
    surface.setAttribute("x", String(x));
    surface.setAttribute("width", String(right - x));
    chip.style.cursor = isActive ? "default" : "pointer";
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isActive) actions.selectStage(stage.moment, isLast);
    };
    select(chip)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", activate)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });
    chips.push(chip);
    x = right + 6;
  });
  // 按钮与右侧变化说明整体居中于标题（x = 960）下方；左不越过标题区，
  // 右不越过控件区，放不下时截断说明（悬停可看全文）。
  const chipsWidth = x - 6;
  let note = null;
  let full = "";
  if (changeText) {
    full = `查看全部变化 · ${changePrefix}　${changeText}`;
    note = appendNodeChangeText(layer, {
      x: x + 6,
      y: INTRA_YEAR_STAGE_Y + 0.5,
      text: `查看全部变化 · ${changeText.slice(0, 90)}${changeText.length > 90 ? "…" : ""}`,
      size: 10,
      fill: "#7a6a55",
    });
  }
  const totalWidth = note ? textRight(note, x + 6) : chipsWidth;
  // 细长标题栏：年内分段与年份同一行，紧接年份右侧，右边界为设置控件。
  const compact = layout.compact;
  const yearBox = compact ? svgLocalBounds(svg.querySelector(".hierarchy-year-marker text")) : null;
  // 设置控件已移到左栏，右边界改为视图标签
  const rowMaxX = compact ? layout.undoX - 16 : INTRA_YEAR_CHANGE_MAX_X;
  // 编制画板没有年份标题，紧接品牌标题（“宋朝”）右侧。
  const brandRight = () => {
    const brand = canvasSlot(svg, 'dynasty');
    const box = svgBoundsInDesign(brand, svg);
    return box ? box.x + box.width + 40 : 420;
  };
  const offset = compact
    ? (yearBox && yearBox.width ? yearBox.x + yearBox.width + 18 : brandRight())
    : Math.max(INTRA_YEAR_ROW_MIN_X, Math.min(INTRA_YEAR_CHANGE_MAX_X - totalWidth, 960 - totalWidth / 2));
  layer.setAttribute("transform", `translate(${offset} ${compact ? layout.centerY - INTRA_YEAR_STAGE_Y : 0})`);
  if (note) {
    const limit = rowMaxX - offset;
    let shown = note.textContent;
    while (shown.length > 6 && textRight(note, 0) > limit) {
      shown = shown.slice(0, -1);
      note.textContent = `${shown}…`;
    }
    // 细长标题栏放不下说明时整条省去，不能压住右侧的设置控件。
    if (compact && textRight(note, 0) > limit) {
      note.remove();
      return;
    }
    note.setAttribute("class", `${note.getAttribute("class")} intra-year-change`);
    note.setAttribute("pointer-events", "auto");
    note.setAttribute("role", "button");
    note.setAttribute("tabindex", "0");
    note.setAttribute("aria-label", "查看本步完整变化");
    note.style.cursor = "pointer";
    const openDetails = (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.openDetails();
    };
    select(note).on("click", openDetails).on("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") openDetails(event);
    });
    const title = svgElement("title");
    title.textContent = full;
    note.appendChild(title);
  }
}
