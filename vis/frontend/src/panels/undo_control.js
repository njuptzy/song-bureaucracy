/**
 * 画布右上角全局浏览状态撤回按钮 SVG 渲染与交互绑定模块。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';

/**
 * 根据顶栏常规/紧凑布局及历史栈可撤回状态创建或更新撤回按钮。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ layout: object, available: boolean, onUndo: () => void }} options 布局参数、是否可撤回及点击回调
 */
export function renderUndoControl(svg, { layout, available, onUndo }) {
  const compact = layout.compact;
  const x = compact ? layout.undoX : 1828;
  const y = compact ? layout.viewRowY : 75;
  const width = compact ? 56 : 39;
  const height = compact ? layout.viewHeight : 36;
  let control = svg.querySelector(".global-undo-control");
  if (!control) {
    control = svgElement("g", { class: "global-undo-control", role: "button" });
    control.appendChild(svgElement("title"));
    control.appendChild(svgElement("rect", { class: "global-undo-surface", rx: 0, fill: "#563905", "fill-opacity": 0, stroke: "none" }));
    control.appendChild(svgElement("path", {
      class: "global-undo-icon", d: "M7 4 L3 8 L7 12 M3 8 H10 A5 5 0 0 1 10 18 H7",
      fill: "none", stroke: "currentColor", "stroke-width": 1.35,
      "stroke-linecap": "round", "stroke-linejoin": "round", "pointer-events": "none",
    }));
    const label = svgElement("text", { class: "global-undo-label", "pointer-events": "none" });
    label.style.fontFamily = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif";
    label.style.fontSize = "12px";
    label.style.fontWeight = "400";
    label.textContent = "撤回";
    control.appendChild(label);
  }
  control.setAttribute("transform", `translate(${x} ${y})`);
  const active = available();
  const surface = control.querySelector(".global-undo-surface");
  surface.setAttribute("width", String(width));
  surface.setAttribute("height", String(height));
  const icon = control.querySelector(".global-undo-icon");
  icon.setAttribute("transform", `translate(${compact ? 3 : 10} ${(height - 22) / 2})`);
  const label = control.querySelector("text");
  label.setAttribute("x", "25");
  label.setAttribute("y", String(height / 2 + 4));
  label.style.display = compact ? "" : "none";
  label.style.fill = "currentColor";
  control.querySelector("title").textContent = active ? "撤回上一步界面操作" : "暂无可撤回的界面操作";
  control.setAttribute("tabindex", active ? "0" : "-1");
  control.setAttribute("aria-label", "撤回上一步界面操作");
  control.setAttribute("aria-disabled", String(!active));
  control.style.cursor = active ? "pointer" : "default";
  const paint = highlighted => {
    control.style.color = active ? (highlighted ? "#563905" : "#918069") : "#b7aa91";
    // 与相邻视图标签一致；无历史时仍反馈悬停，但保持禁用文字与点击保护。
    surface.setAttribute("fill-opacity", highlighted ? "0.1" : "0");
  };
  control.style.pointerEvents = "all";
  surface.setAttribute("pointer-events", "all");
  paint(control.matches(":hover") || control.contains(svg.ownerDocument.activeElement));
  const activate = event => {
    event.preventDefault(); event.stopPropagation();
    if (available()) onUndo();
  };
  select(control)
    .on("click.global-undo", activate)
    .on("keydown.global-undo", event => { if (event.key === "Enter" || event.key === " ") activate(event); })
    .on("mouseenter.global-undo focusin.global-undo", () => paint(true))
    .on("mouseleave.global-undo focusout.global-undo", () => paint(false));
  svg.appendChild(control);
}
