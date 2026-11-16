/**
 * @file 内嵌编制卡片中翻开的官职执掌详情书页更新模块。
 * 按官职详情异步加载状态同步书页内的执掌文本锚点属性与无障碍提示。
 */
import { INLINE_COMPOSITION } from '../../layout/inline_composition.js';

/**
 * 更新内嵌编制详情卡片中已翻开的官职书页内容与修订号，驱动外层 HTML 文本叠加层同步重绘。
 *
 * @param {SVGGElement} page - 官职详情书页 SVG 元素
 * @param {object} options - 书页更新依赖配置
 * @param {Function} options.getEntity - 按 ID 获取官职实体对象的函数
 * @param {Function} options.getStatus - 获取详情异步加载状态表的函数
 * @param {Function} options.detailValues - 提取官职执掌等详情字段的函数
 * @param {Function} options.svgElement - 创建 SVG 元素的辅助函数
 * @param {string} options.font - 执掌正文使用的字体族名称
 * @returns {void}
 */
export function updateInlineOfficialPage(page, { getEntity, getStatus, detailValues, svgElement, font }) {
  const official = getEntity(Number(page.dataset.inlineOfficialPage));
  if (!official) return;
  page.querySelector("text.cls-66")?.remove();
  const loaded = !getStatus() || getStatus()[official.id] === "loaded";
  const text = loaded ? detailValues(official).duty : "正在载入…";
  let content = page.querySelector("[data-inline-duty-anchor]");
  if (!content) {
    content = svgElement("rect", {
      "data-inline-duty-anchor": official.id, x: 822.52, y: INLINE_COMPOSITION.barY + 9,
      width: INLINE_COMPOSITION.pageWidth - 20, height: INLINE_COMPOSITION.barHeight - 18,
      fill: "none", "pointer-events": "none",
    });
    page.appendChild(content);
  }
  content.__htmlText = { text, heading: "执掌", fontFamily: font };
  content.setAttribute("data-content-revision", String(Number(content.getAttribute("data-content-revision") || 0) + 1));
  let title = page.querySelector(":scope > title");
  if (!title) {
    title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    page.appendChild(title);
  }
  title.textContent = text ? `${official.title}：${text}` : official.title;
}
