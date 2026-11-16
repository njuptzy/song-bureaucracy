/**
 * 画布顶部中央所选公元年份与宋代庙号年号主标题 SVG 绘制模块。
 */
import { svgElement } from '../design/svg.js';
import { canvasSlot } from '../design/canvas_shell.js';
import { svgBoundsInDesign, svgLocalBounds } from '../stage/svg_geometry.js';
import { LEFT_PANEL_FONT } from './left_panel_constants.js';

/**
 * 在主 SVG 顶栏绘制当前所选年份大字标题与年内阶段副标题。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ yearLabel: string, stageLabel?: string, layout: object }} options 年份文本、阶段文本与顶栏布局参数
 */
export function drawSelectedYearHeader(svg, { yearLabel, stageLabel, layout }) {
  svg.querySelector(".hierarchy-year-marker")?.remove();
  const yearMarker = svgElement("g", { class: "hierarchy-year-marker" });
  // 原稿标题基线为 94.2，42.86px 字号的可见字框中轴约为 78；
  // 使用固定中轴和与原稿文字一致的 central 基线，避免年号贴到上端。
  const headerCenterY = 78;
  const yearText = svgElement("text", {
    class: "selected-year-heading",
    x: 960,
    y: headerCenterY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  yearText.style.writingMode = "horizontal-tb";
  yearText.style.textOrientation = "mixed";
  yearText.style.fontSize = "32px";
  yearText.style.fontFamily = LEFT_PANEL_FONT;
  yearText.style.fill = "#563905";
  yearText.textContent = yearLabel;
  if (stageLabel) {
    // 月日继承时间标题的字体、字号和颜色，作为同一行完整纪年居中显示。
    const stageSpan = svgElement("tspan");
    stageSpan.textContent = ` · ${stageLabel}`;
    yearText.appendChild(stageSpan);
  }
  yearMarker.appendChild(yearText);
  svg.appendChild(yearMarker);
  // 以实际字框和右侧控件界定标题空间，长月日整体等比例缩小，不能压住品牌标题。
  {
    const brand = canvasSlot(svg, 'dynasty');
    const controls = svg.querySelector('.space-aware-expansion-control');
    const brandBox = svgBoundsInDesign(brand, svg);
    const controlBox = svgBoundsInDesign(controls, svg);
    const left = brandBox ? (brandBox.x + brandBox.width) + 32 : 690;
    const right = controlBox ? controlBox.x - 20 : 1385;
    if (layout.compact) {
      // 时间以整个画板的水平中点为中心；比较按钮仍跟在时间右侧。
      const compactLeft = brandBox ? (brandBox.x + brandBox.width) + 28 : 420;
      const viewBox = svg.viewBox.baseVal;
      const centerX = viewBox.x + viewBox.width / 2;
      yearText.setAttribute("text-anchor", "middle");
      yearText.setAttribute("x", String(centerX));
      yearText.setAttribute("y", String(layout.centerY));
      yearText.style.fontSize = "24px";
      const maxWidth = Math.max(1, Math.min(330, 2 * (centerX - compactLeft), 2 * (layout.undoX - 16 - centerX)));
      const width = svgLocalBounds(yearText)?.width || 0;
      if (width > maxWidth) yearText.style.fontSize = `${24 * maxWidth / width}px`;
    } else {
      const availableWidth = Math.max(1, right - left);
      const textWidth = svgLocalBounds(yearText)?.width || 0;
      yearText.setAttribute('x', String((left + right) / 2));
      if (textWidth > availableWidth) yearText.style.fontSize = `${32 * availableWidth / textWidth}px`;
    }
  }
}
