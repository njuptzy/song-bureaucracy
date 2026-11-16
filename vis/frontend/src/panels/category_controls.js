/**
 * 左栏顶层机构分类导航面板排版与选中交互绑定模块。
 */
import * as d3 from 'd3';
import { DESIGN_TOKENS, CATEGORY_NAMES } from '../design/tokens.js';
import { canvasSlot } from '../design/canvas_shell.js';
import { categoryGlyphBounds } from '../design/glyphs/institution.js';
import { stackCategoryLabel } from '../text/vertical_label.js';

/**
 * 采集 SVG 内全部分类导航项并完成标签竖排初始化。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @returns {Array<{ group: Element, category: string, label: Element }>} 分类导航项列表
 */
function categoryItems(svg) {
  return [...svg.querySelectorAll('.shared-category-navigation > .shared-category-item')]
    .map(group => {
      const textElement = group.querySelector('.shared-category-label');
      stackCategoryLabel(textElement);
      return { category: group.dataset.category, textElement, group };
    });
}

/**
 * 按左栏当前宽度、紧凑模式与分列数排布机构分类标题与各分类图标按钮坐标。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} layout 左栏偏移、紧凑态与列数参数
 */
export function arrangeCategoryPanel(svg, { shift, compact, extra, folded, compactOffsets, columns }) {
  if (svg.dataset.leftPanelArranged) return;
  svg.dataset.leftPanelArranged = "1";
  const heading = canvasSlot(svg, 'category-heading');
  const point = { x: DESIGN_TOKENS.category.headingX, y: DESIGN_TOKENS.category.headingY };
  heading?.setAttribute('transform', `translate(${point.x} ${point.y + shift + compactOffsets.heading})${compact ? ` scale(${DESIGN_TOKENS.category.headingScale})` : ""}`);
  const rule = canvasSlot(svg, 'category-rule');
  rule?.setAttribute('y1', DESIGN_TOKENS.category.ruleY + shift + compactOffsets.heading);
  rule?.setAttribute('y2', DESIGN_TOKENS.category.ruleY + shift + compactOffsets.heading);
  const pitch = (columns.right + extra - columns.left) / CATEGORY_NAMES.length;
  for (const { group, category } of categoryItems(svg)) {
    const outline = [...group.children].find((child) => child.tagName.toLowerCase() === "polygon");
    const box = compact ? categoryGlyphBounds(category) : null;
    const center = box ? box.x + box.width / 2 : 0;
    const dx = box ? columns.left + pitch * (CATEGORY_NAMES.indexOf(category) + 0.5) - center : 0;
    group.setAttribute("transform", box
      ? `translate(${dx} ${shift + compactOffsets.buttons}) translate(${center} ${box.y}) scale(${Math.min(DESIGN_TOKENS.category.buttonScale, (pitch - 4) / box.width)}) translate(${-center} ${-box.y})`
      : `translate(0 ${shift})`);
    group.style.display = folded ? "none" : "";
  }
}

/**
 * 绑定机构分类按钮的激活态印章高亮、点击与键盘切换事件。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ selectedCategory: string, interactive: boolean, onSelect: (category: string) => void }} options 当前分类与选择回调
 */
export function bindCategoryControls(svg, {selectedCategory, interactive, onSelect}) {
  const items = categoryItems(svg);
  const selectionTemplate = items
    .map(({ group }) => [...group.children].find(
      (child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("shared-category-selection")
        )
    ))
    .find(Boolean)?.cloneNode(true);

  for (const { group } of items) {
    [...group.children]
      .filter((child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("shared-category-selection")
        ))
      .forEach((child) => child.remove());
  }

  const selectedItem = items.find(
    ({ category }) => category === selectedCategory
  );
  const selectedOutline = selectedItem
    ? [...selectedItem.group.children].find((child) => child.tagName.toLowerCase() === "polygon")
    : null;
  if (selectionTemplate && selectedItem && selectedOutline) {
    const selectionPolygon = selectionTemplate.querySelector("polygon");
    selectionPolygon?.setAttribute("points", selectedOutline.getAttribute("points") || "");
    selectedItem.group.insertBefore(selectionTemplate, selectedItem.group.firstChild);
  }

  d3.select(svg)
    .selectAll('.shared-category-label')
    .each(function () {
      const text = this.parentElement?.dataset.category;
      if (CATEGORY_NAMES.includes(text)
        && !this.closest(".detail-panel-group, .left-panel-summary, .dynamic-tree-viewport")) {
        const category = text;
        const group = this.parentElement;
        const categoryInteractive = interactive;
        if (!categoryInteractive) {
          this.style.cursor = "default";
          d3.select(this).on("click.category", null);
          if (group?.tagName.toLowerCase() === "g") {
            group.style.cursor = "default";
            group.style.pointerEvents = "none";
            d3.select(group).on("click.category", null);
          }
          return;
        }
        const activate = event => { event.stopPropagation(); onSelect(category); };
        this.style.cursor = "pointer";
        d3.select(this).on("click.category", activate);
        if (group?.tagName.toLowerCase() === "g") {
          group.style.cursor = "pointer";
          group.style.pointerEvents = "bounding-box";
          d3.select(group).on("click.category", activate);
        }
      }
    });

}
