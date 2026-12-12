import { label as translateLabel, t } from "../text/dict.js";
import { select } from "d3";
import { svgElement } from "../design/tokens.js";
import { svgTextRight as textRight, svgBoundsInDesign, svgLocalBounds } from "../stage/geometry.js";
import { canvasSlot } from "../design/tokens.js";

/**
 * 底部时间轴机构历年变化图例、悬浮摘要卡片与分类几何图元（改隶/设废/编制/改名）绘制工具。
 */

export const NODE_CHANGE_AXIS_Y = 1024;
export const NODE_CHANGE_CARD_BOTTOM = 903;
export const NODE_CHANGE_CARD_MAX_X = 1722; // 右侧留给 ◀ ▶ ＋ − 控件
export const NODE_CHANGE_PAPER = "#fbf8f1";
export const NODE_CHANGE_STYLE = {
  appear: { fill: NODE_CHANGE_PAPER, stroke: "#563905" },
  disappear: { fill: "#a23a26", stroke: "#a23a26" },
  reparent: { fill: "#563905", stroke: "#563905" },
  childAdded: { fill: "#8c6d3f", stroke: "#8c6d3f" },
  childRemoved: { fill: "#8c6d3f", stroke: "#8c6d3f" },
};


/**
 * 按变化类别（`reparent` / `lifecycle` / `staff` / `rename`）创建对应的彩色几何标记 SVG 图元。
 * @param {string} kind 变化类别标识
 * @param {number} x 中心 X 坐标
 * @param {number} y 中心 Y 坐标
 * @param {number} [scale=1] 尺寸缩放倍数
 * @returns {SVGElement} 变化标记图元节点
 */
export function nodeChangeGlyph(kind, x, y, scale = 1) {
  const style = NODE_CHANGE_STYLE[kind] || NODE_CHANGE_STYLE.reparent;
  const common = { fill: style.fill, stroke: style.stroke, "stroke-width": 1.1, "pointer-events": "none" };
  const r = 3.4 * scale;
  if (kind === "appear") return svgElement("circle", { ...common, cx: x, cy: y, r });
  if (kind === "disappear") {
    return svgElement("rect", { ...common, x: x - r * 0.9, y: y - r * 0.9, width: r * 1.8, height: r * 1.8 });
  }
  if (kind === "reparent") {
    return svgElement("polygon", {
      ...common,
      points: `${x},${y - r * 1.25} ${x + r},${y} ${x},${y + r * 1.25} ${x - r},${y}`,
    });
  }
  const h = r * 1.15;
  return svgElement("polygon", {
    ...common,
    points: kind === "childAdded"
      ? `${x},${y - h} ${x + r},${y + h * 0.75} ${x - r},${y + h * 0.75}`
      : `${x},${y + h} ${x + r},${y - h * 0.75} ${x - r},${y - h * 0.75}`,
  });
}

/**
 * 向目标图层追加统一样式的单行辅助说明 `<text>` 节点。
 * @param {Element} parent 父级 SVG 元素
 * @param {{ x: number, y: number, text: string, size?: number, fill?: string, anchor?: string }} options 坐标、字号、颜色与对齐参数
 * @returns {SVGTextElement} 创建的文本元素
 */
export function appendNodeChangeText(parent, {
  x, y, text, size = 10, fill = "#563905", anchor = "start",
}) {
  const label = svgElement("text", {
    class: "cls-39",
    x,
    y,
    "text-anchor": anchor,
    "dominant-baseline": "central",
    "pointer-events": "none",
  });
  label.style.fontSize = `${size}px`;
  label.style.fill = fill;
  label.textContent = text;
  parent.appendChild(label);
  return label;
}

/**
 * 在时间轴上方绘制选中或悬停变化年的变更明细卡片与指向引导线。
 * @param {SVGGElement} layer 时间轴变化图层
 * @param {object|null} model 卡片标题、变更行、引文依据与锚点坐标
 * @param {{ pinned: boolean, minX: number, onDismiss?: () => void }} options 固定态、左边界约束与关闭回调
 */
export function drawNodeChangeCard(layer, model, { pinned, minX, onDismiss }) {
  layer.querySelector(".node-change-card")?.remove();
  layer.querySelector(".node-change-guide")?.remove();
  if (!model) return;
  const { kind, markerX, heading, lines, evidence } = model;
  layer.insertBefore(svgElement("line", {
    class: "node-change-guide",
    x1: markerX,
    x2: markerX,
    y1: NODE_CHANGE_AXIS_Y - 8,
    y2: NODE_CHANGE_CARD_BOTTOM,
    stroke: NODE_CHANGE_STYLE[kind].stroke,
    "stroke-width": 0.8,
    "stroke-dasharray": "2 2",
    "stroke-opacity": 0.75,
    "pointer-events": "none",
  }), layer.firstChild);

  const card = svgElement("g", { class: "node-change-card" });
  const shadow = svgElement("rect", { rx: 3, fill: "#351704", "fill-opacity": 0.07, "pointer-events": "none" });
  const panel = svgElement("rect", {
    rx: 3,
    fill: NODE_CHANGE_PAPER,
    stroke: "#563905",
    "stroke-opacity": 0.55,
    "stroke-width": 0.8,
  });
  const content = svgElement("g", { class: "node-change-card-content" });
  card.append(shadow, panel, content);
  layer.appendChild(card);

  const padX = 10;
  const lineGap = 15;
  const texts = [];
  let y = 0;
  texts.push(appendNodeChangeText(content, {
    x: padX, y, text: heading, size: 11.5, fill: "#351704",
  }));
  y += lineGap + 1;
  for (const line of lines) {
    content.appendChild(nodeChangeGlyph(line.kind, padX + 3.5, y, 0.85));
    texts.push(appendNodeChangeText(content, { x: padX + 12, y, text: line.text }));
    y += lineGap;
  }
  if (evidence) {
    texts.push(appendNodeChangeText(content, { x: padX, y, text: evidence, size: 9, fill: "#7a6a55" }));
    y += lineGap - 1;
  }
  if (!pinned) {
    texts.push(appendNodeChangeText(content, { x: padX, y, text: t('host.change.controls.click_to_go_to_this_year'), size: 9, fill: "#918069" }));
    y += lineGap - 1;
  }
  const width = Math.max(150, Math.max(...texts.map((text) => textRight(text, 200))) + padX + (pinned ? 14 : 0));
  // 文字以首行中线为 0：面板上沿留 9，下沿在末行中线下 7。
  const top = -9;
  const height = y - lineGap + 7 - top;
  const left = Math.max(minX, Math.min(NODE_CHANGE_CARD_MAX_X - width, markerX - width / 2));
  card.setAttribute("transform", `translate(${left} ${NODE_CHANGE_CARD_BOTTOM - height - top})`);
  for (const rect of [panel, shadow]) {
    rect.setAttribute("x", "0");
    rect.setAttribute("y", String(top));
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", String(height));
  }
  shadow.setAttribute("transform", "translate(1.6 1.6)");

  if (pinned) {
    const close = svgElement("g", {
      class: "node-change-close", role: "button", tabindex: 0, "aria-label": t('host.change.controls.close_change_details'),
    });
    close.append(svgElement("rect", { x: width - 17, y: -8, width: 14, height: 14, fill: "transparent" }));
    appendNodeChangeText(close, { x: width - 10, y: -1, text: "×", size: 12, fill: "#7a6a55", anchor: "middle" });
    close.style.cursor = "pointer";
    const dismiss = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    select(close)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", dismiss)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") dismiss(event);
      });
    card.appendChild(close);
  }
}

/**
 * 在时间轴底部绘制后台核查进度文案或四类变化图例说明。
 * @param {SVGGElement} layer 时间轴变化图层
 * @param {{ pending: boolean, progressText?: string, text?: string, legend?: Array<object> }} state 进度或图例状态
 */
export function drawNodeChangeCaption(layer, { pending, progressText, text, legend = [] }) {
  const x = 94;
  const y = 1064;
  if (pending) {
    if (progressText) appendNodeChangeText(layer, { x, y, text: progressText, size: 9.5, fill: "#918069" });
    return;
  }
  layer.appendChild(nodeChangeGlyph("reparent", x + 3, y, 0.8));
  const caption = appendNodeChangeText(layer, {
    x: x + 10,
    y,
    text,
  });
  if (!legend.length) return;
  let legendX = textRight(caption, x + 130) + 14;
  for (const [kind, label] of legend) {
    layer.appendChild(nodeChangeGlyph(kind, legendX + 3, y, 0.75));
    const legendText = appendNodeChangeText(layer, { x: legendX + 9, y, text: translateLabel(label), size: 9, fill: "#7a6a55" });
    legendX = textRight(legendText, legendX + 40) + 10;
  }
}

/**
 * 顶部年份副标题栏同年多月阶段切换芯片、月份浏览与跨年对比入口绘制模块。
 */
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
  const layer = svgElement("g", { class: "intra-year-stages", role: "group", "aria-label": t('host.change.controls.within_year_stages') });
  svg.appendChild(layer);
  let x = 0;
  if (canBrowseMonths) {
    const chip = svgElement("g", { class: "hierarchy-month-picker", role: "button", tabindex: 0,
      "aria-haspopup": "dialog", "aria-label": t('host.change.controls.choose_a_monthly_snapshot') });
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
      "aria-label": t('host.change.controls.compare_with_a_selected_year_and_month'),
    });
    const right = appendHeaderTextAction(layer, chip, x, t('host.change.controls.compare'));
    chip.style.cursor = "pointer";
    const title = svgElement("title");
    title.textContent = t('host.change.controls.choose_a_year_and_month_to_compare_with_the_current_snapshot');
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
    const hint = appendNodeChangeText(layer, { x, y: INTRA_YEAR_STAGE_Y, text: t('host.change.controls.within_year'), size: 10, fill: "#918069" });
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
      "aria-label": t('host.changes.view_snapshot', {stage: translateLabel(stage.label)}),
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
    full = t('host.changes.full', {prefix:changePrefix,text:changeText});
    note = appendNodeChangeText(layer, {
      x: x + 6,
      y: INTRA_YEAR_STAGE_Y + 0.5,
      text: t('host.changes.all', {text: changeText.length > 90 ? changeText.slice(0, 90) + "…" : changeText}),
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
    note.setAttribute("aria-label", t('host.change.controls.view_all_changes_for_this_step'));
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

/**
 * 时间轴右侧观察机构前后变化年步进按钮 SVG 绘制模块。
 */

/**
 * 在主 SVG 时间轴右侧创建或更新前后变化步进按钮组的位置、可用态与提示。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ controls: Array<object>, drop: number, frameRight: number, visible: boolean }} options 按钮配置、纵向偏移、右边界与可见性
 */
export function drawHierarchyStepControls(svg, { controls, drop, frameRight, visible }) {
  let layer = svg.querySelector(".hierarchy-step-controls");
  if (!layer) {
    layer = svgElement("g", { class: "hierarchy-step-controls" });
    for (const control of controls) {
      const hit = svgElement("rect", {
        class: "hierarchy-step-control",
        x: control.x - 1.5,
        y: 887.5 + drop,
        width: control.width + 3,
        height: 18.5,
        rx: 2.5,
        role: "button",
        tabindex: 0,
        "aria-label": control.label,
        "data-control": control.key,
      });
      const title = svgElement("title");
      title.textContent = control.label;
      hit.appendChild(title);
      const activate = (event) => {
        event.preventDefault();
        event.stopPropagation();
        control.run();
      };
      select(hit)
        // 连续快速点击时，浏览器在 mousedown 阶段把第二、三下识别为双击/三击，
        // 会选中整页 SVG 文字；在此拦截，双击也不再冒泡到画布。
        .on("mousedown.hierarchy-step", (event) => event.preventDefault())
        .on("dblclick.hierarchy-step", (event) => {
          event.preventDefault();
          event.stopPropagation();
        })
        .on("click.hierarchy-step", activate)
        .on("keydown.hierarchy-step", (event) => {
          if (event.key === "Enter" || event.key === " ") activate(event);
        });
      layer.appendChild(hit);
      // 设计稿的两个方块里没有字形，这里补画“＋”“－”，与方块同心。
      if (control.glyph) {
        const cx = control.x + control.width / 2;
        const cy = 887.5 + drop + 9.25;
        const arm = 3.4;
        const d = control.glyph === "plus"
          ? `M${cx - arm} ${cy}H${cx + arm}M${cx} ${cy - arm}V${cy + arm}`
          : `M${cx - arm} ${cy}H${cx + arm}`;
        layer.appendChild(svgElement("path", {
          class: "hierarchy-step-glyph", d, fill: "none", stroke: "#351704", "stroke-width": 1.4,
          "stroke-linecap": "round", "pointer-events": "none",
        }));
      }
    }
  }
  layer.setAttribute("transform", `translate(${frameRight - 1813.32} 0)`);
  layer.style.display = visible ? "" : "none";
  // 放到最上层，避免被时间线刷选层或动态图层遮住。
  svg.appendChild(layer);
}
