/**
 * 时间轴右侧观察机构前后变化年步进按钮 SVG 绘制模块。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';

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
