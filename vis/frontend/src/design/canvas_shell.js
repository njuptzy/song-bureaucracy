/**
 * 1920×1080 设计模板 SVG 壳层装载与具名插槽（`data-slot`）查询工具。
 */
import chrome from './glyphs/chrome.json' with { type: 'json' };
const paperUrl = new URL('./glyphs/canvas-paper.png', import.meta.url).href;
import { createGlyph, createCategoryGlyph } from './glyphs/institution.js';
import { CATEGORY_NAMES } from './tokens.js';
import { stackCategoryLabel } from '../text/vertical_label.js';

/** Named slots are a render contract, not a search over artwork text/coordinates. */
export const canvasSlot = (svg, name) => svg.querySelector(`[data-slot="${name}"]`);
/**
 * 查询主设计 SVG 内匹配指定前缀的全部具名插槽节点。
 * @param {ParentNode} svg SVG 根节点或容器
 * @param {string} prefix `data-slot` 属性前缀
 * @returns {Element[]} 匹配的插槽元素列表
 */
export const canvasSlots = (svg, prefix) => [...svg.querySelectorAll(`[data-slot^="${prefix}"]`)];

/** Create only permanent UI chrome. All historical content comes from domain data.
 * CSS classes are retained for the existing data renderers; the source artboards
 * are development inputs and are never fetched or parsed by this runtime.
 */
export function createCanvasShell(mode = 'hierarchy', doc = document) {
  const kind = mode === 'composition' ? 'composition' : 'hierarchy';
  const source = chrome[kind];
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 1920 1080');
  svg.setAttribute('data-canvas-mode', kind);
  svg.setAttribute('data-canvas-shell', '1');
  svg.style.backgroundColor = '#fbfaf7';
  const defs = doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = source.style;
  defs.appendChild(style); svg.appendChild(defs);
  const paper = createGlyph({ tag: 'image', attrs: { ...chrome.paper, href: paperUrl, opacity: '0.35', 'data-slot': 'paper' } }, doc);
  svg.appendChild(paper);
  // Rectangular tab plates must precede labels; object-key order is not paint order.
  const parts = Object.values(source.slots);
  for (const spec of [...parts.filter(p => p.tag !== 'text'), ...parts.filter(p => p.tag === 'text')]) {
    svg.appendChild(createGlyph(spec, doc));
  }
  for (const mode of ['hierarchy', 'composition']) {
    canvasSlot(svg, `view-${mode}-tab`).dataset.viewTab = mode;
    canvasSlot(svg, `view-${mode}-label`).dataset.viewMode = mode;
  }
  canvasSlot(svg, 'detail-title').dataset.detailHeaderTitle = '';
  canvasSlot(svg, 'detail-year').dataset.detailHeaderYear = '';
  const navigation = createGlyph({ tag: 'g', attrs: { class: 'shared-category-navigation', 'data-slot': 'categories' } }, doc);
  for (const category of CATEGORY_NAMES) {
    const group = createCategoryGlyph(category, doc);
    // Shared classes intentionally replace the artboards' incompatible cls-N maps.
    for (const node of [group, ...group.querySelectorAll('[class]')]) node.removeAttribute('class');
    group.classList.add('shared-category-item');
    group.dataset.category = category;
    const label = [...group.children].find(n => n.tagName.toLowerCase() === 'text');
    label.classList.add('shared-category-label'); stackCategoryLabel(label);
    const outline = [...group.children].find(n => n.tagName.toLowerCase() === 'polygon');
    outline?.classList.add('shared-category-outline');
    const selected = [...group.children].find(n => n.tagName.toLowerCase() === 'g');
    selected?.classList.add('shared-category-selection');
    selected?.querySelector('polygon')?.classList.add('shared-category-selection-shape');
    navigation.appendChild(group);
  }
  svg.appendChild(navigation);
  return svg;
}

/** Donors live outside the SVG tree; no fictional year/entity is ever displayed. */
export function createHistoryGlyph(svg, name) {
  const mode = svg.getAttribute('data-canvas-mode') === 'composition' ? 'composition' : 'hierarchy';
  const spec = chrome[mode].history[name];
  if (!spec) throw new Error(`未知时间轴 glyph: ${name}`);
  return createGlyph(spec, svg.ownerDocument || document);
}
