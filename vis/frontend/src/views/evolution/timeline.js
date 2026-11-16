/**
 * 机构沿革非线性变形时间轴（Warp Timeline）宿主桥接模块：在主画布底部时间轴上同步沿革图分期伸缩比例与密度色带。
 */
import { svgElement } from '../../design/svg.js';

/**
 * 创建沿革变形时间轴同步控制器。
 * @param {object} deps SVG 访问器、变形比例尺与轴绑定回调
 * @returns {{ mark: (svg: SVGSVGElement) => void, refresh: () => void }} 变形色带标记与增量刷新接口
 */
export function createEvolutionTimeline({getSvg,getWarp,scale,bottom,render,applyFrame,bindAxis}) {
function markEvolutionWarp(svg) {
  svg.querySelector(".evolution-warp-bands")?.remove();
  const warp = getWarp();
  if (!warp) return;
  const base = (warp.fr.at(-1) - warp.fr[0]) / (warp.years.at(-1) - warp.years[0]);
  const layer = svgElement("g", { class: "evolution-warp-bands", "pointer-events": "none" });
  for (let i = 1; i < warp.years.length; i += 1) {
    const density = (warp.fr[i] - warp.fr[i - 1]) / (warp.years[i] - warp.years[i - 1]);
    if (density < base * 1.15) continue;
    const x0 = scale(warp.years[i - 1]), x1 = scale(warp.years[i]);
    layer.appendChild(svgElement("rect", { x: x0, y: bottom + 4, width: Math.max(0.5, x1 - x0), height: 1024 - bottom - 4,
      fill: "#918069", "fill-opacity": 0.14 }));
  }
  svg.appendChild(layer);
}
// Focus changes only the horizontal year mapping. Keep the mounted diagram,
// detail reader and controls; rebuilding the whole design here blocks the
// iframe's animation on the same main thread.
function refreshEvolutionWarpTimeline() {
  const svg = getSvg();
  if (!svg) { render(); return; }
  applyFrame();
  // The first history binding consumes the design's tick lines. Preserve one
  // runtime tick as a donor before removing the old generated timeline layers.
  const tickTemplate = svg.querySelector('.timeline-year-ticks line[y1="1018"]')?.cloneNode(true)
    || svg.querySelector('.timeline-year-ticks line')?.cloneNode(true);
  svg.querySelectorAll(".timeline-year-ticks, .timeline-major-events, .timeline-data-labels, .timeline-range-control")
    .forEach(node => node.remove());
  if (tickTemplate) {
    tickTemplate.setAttribute("y1", "1018");
    svg.appendChild(tickTemplate);
  }
  bindAxis(svg);
  tickTemplate?.remove();
  markEvolutionWarp(svg);
}

return {mark:markEvolutionWarp,refresh:refreshEvolutionWarpTimeline};
}
