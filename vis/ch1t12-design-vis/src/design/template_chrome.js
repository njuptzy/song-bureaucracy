/** Legacy design-resource adapter, isolated from live view rendering.
 * All inputs and output geometry use design units; never infer layout from
 * viewport pixels. This adapter is removed as the remaining glyphs migrate.
 */
import { svgBoundsInDesign } from '../stage/svg_geometry.js';
const normalizeText = element => (element.textContent || '').replace(/\s+/g, '').trim();
const position = element => {
  const match = /translate\(([-.\d]+)[ ,]([-.\d]+)/.exec(element.getAttribute('transform') || '');
  return match ? { x: +match[1], y: +match[2] } : null;
};

export function compactTemplateHeader(svg, { layout, frameLeft }) {
  if (!layout.compact || svg.dataset.compactHeader) return;
  // 原稿朝代名比项目标题高 3.35；缩放之前统一文字基线，层级与编制共用。
  const headerTexts = [...svg.querySelectorAll("text")];
  const projectTitle = headerTexts.find((element) => normalizeText(element) === "中国古代职官体系");
  const dynasty = headerTexts.find((element) => normalizeText(element) === "宋朝");
  const titlePoint = projectTitle ? position(projectTitle) : null;
  const dynastyPoint = dynasty ? position(dynasty) : null;
  if (titlePoint && dynastyPoint) {
    dynasty.setAttribute("transform", `translate(${dynastyPoint.x} ${titlePoint.y})`);
  }
  // 0.72：标题字约 31px，仍是全页最大的文字，高约 39px 落在栏内。
  const brandTransform = `translate(${frameLeft} ${layout.centerY}) scale(0.72) translate(${- (titlePoint?.x ?? 184.7)} -78)`;
  const updates = [];
  for (const element of svg.querySelectorAll("text, line, rect, polygon, polyline, path, circle, image")) {
    if (element.closest("defs")) continue;
    if (element.tagName.toLowerCase() === "line"
      && Math.abs(Number(element.getAttribute("y1")) - 122.52) < 0.1
      && Math.abs(Number(element.getAttribute("y2")) - 122.52) < 0.1) {
      updates.push(() => {
        element.setAttribute("y1", layout.ruleY);
        element.setAttribute("y2", layout.ruleY);
      });
      continue;
    }
    const bounds = svgBoundsInDesign(element, svg);
    if (!bounds || (!bounds.width && !bounds.height)) continue;
    const a = { x: bounds.x, y: bounds.y }, b = { x: bounds.x + bounds.width, y: bounds.y + bounds.height };
    if (a.x < 70 || b.x > 700 || a.y < 40 || b.y > 112) continue;
    // 原稿徽标由标题左侧四条 path 组成；不改动原始设计素材。
    if (element.tagName.toLowerCase() === "path" && b.x < (titlePoint?.x ?? 184.7)) {
      updates.push(() => element.remove());
      continue;
    }
    const transform = `${brandTransform} ${element.getAttribute("transform") || ""}`.trim();
    updates.push(() => element.setAttribute("transform", transform));
  }
  // 完成整图测量后再写入，避免每改一个图元就强制重新布局。
  updates.forEach((update) => update());
  svg.dataset.compactHeader = "1";
}


export function arrangeTemplateTimeline(svg, { frameLeft, frameRight, mapX }) {
  const runtimeLayers = ".hierarchy-step-controls, .timeline-year-ticks, [data-year-tick], .timeline-major-events, .timeline-data-labels, .timeline-range-control, .detail-panel-group, .left-panel-summary, defs";
  const updates = [];
  for (const element of svg.querySelectorAll("text, line, rect, polygon, polyline, path, circle")) {
    if (element.closest(runtimeLayers)) continue;
    if (getComputedStyle(element).display === "none") continue;
    const bounds = svgBoundsInDesign(element, svg);
    if (!bounds || (!bounds.width && !bounds.height)) continue;
    // 上沿 896：右上角 ◀ ▶ 控件（y≈889–903）不属于编码信息框，须保留。
    if (bounds.y < 896 || bounds.y + bounds.height > 1032) continue;
    if (bounds.x + bounds.width <= 190 || bounds.x >= 1590) {
      updates.push(() => { element.style.display = "none"; });
      continue;
    }
    if (element.tagName.toLowerCase() !== "line") continue;
    const x1 = Number(element.getAttribute("x1")), x2 = Number(element.getAttribute("x2"));
    if (Math.abs(x1 - x2) < 0.01) {
      updates.push(() => {
        element.setAttribute("x1", mapX(x1));
        element.setAttribute("x2", mapX(x2));
      });
    } else if (Math.abs(x1 - 191.96) < 0.5) {
      updates.push(() => {
        element.setAttribute("x1", frameLeft);
        element.setAttribute("x2", frameRight);
      });
    }
  }
  updates.forEach((update) => update());
}


export function moveTemplateTimelineIcons(svg, { drop, frameRight }) {
  const dy = drop, dx = frameRight - 1813.32;
  for (const element of svg.querySelectorAll("path, rect, line, polygon, polyline")) {
    if (element.closest("defs, .hierarchy-step-controls, .timeline-cancel-selection")) continue;
    const bounds = svgBoundsInDesign(element, svg);
    if (!bounds) continue;
    const box = { left: bounds.x, top: bounds.y, bottom: bounds.y + bounds.height };
    if (box.left > 1730 && box.top > 885 && box.bottom < 908) {
      element.setAttribute("transform", `translate(${dx} ${dy}) ${element.getAttribute("transform") || ""}`.trim());
    }
  }
}
