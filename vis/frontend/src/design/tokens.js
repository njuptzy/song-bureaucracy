import artwork from "./glyphs/artwork.json" with { type: "json" };
import chrome from "./glyphs/chrome.json" with { type: "json" };
import { stackCategoryLabel } from "../text/labels.js";
import { t } from "../text/dict.js";

/** Design units. Values preserve the current artwork; none encode historical facts. */
export const DESIGN_TOKENS = Object.freeze({
  canvas: Object.freeze({ width: 1920, height: 1080 }),
  colors: Object.freeze({ paper: '#fbfaf7', ink: '#563905', text: '#351704', muted: '#918069', line: '#756156' }),
  fonts: Object.freeze({ display: 'FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif', source: 'AdobeSongStd-Light, serif' }),
  // Existing regular CSS aliases map to one physical face each; no synthetic bold.
  weights: Object.freeze({ display: 400, source: 400 }),
  category: Object.freeze({ headingX: 86.88, headingY: 305.41, ruleY: 319.8, fontSize: 19.34, baselineFactor: 0.88, buttonScale: 0.75, headingScale: 0.82, fold: 117.4 }),
  node: Object.freeze({ fontSize: 17.14, minSingleColumnSize: 12, baselineFactor: 0.82, verticalPadding: 10, horizontalPadding: 4, centerOffset: 1.5 }),
  left: Object.freeze({ top: 64, left: 79.61, right: 467.5, extraMin: -120, extraDefault: -80, extraMax: 600, narrow: 24, shift: -133, tabWidth: 22,
    compact: Object.freeze({ heading: -15, buttons: -16, stats: -13, detail: -34, rowStep: 18, columnLeft: 88, columnRight: 444 }) }),
  detail: Object.freeze({ titleY: 505.87, yearX: 189.74, yearY: 502.91, borderStartX: 229.27, borderY: 497.57, originalRight: 475.49, endpointIconGap: 28, contentX: 88, contentWidth: 371, contentBottom: 877.22, actionRight: 447, titleFontSize: 18, iconSize: 20, iconX: 99.85, titleX: 127.85, contentLeftShift: 12, charsPerLine: 25, contentTop: 512.81, firstLabelY: 532.92, designBottom: 877.67 }),
});
export const CATEGORY_NAMES = Object.freeze(['内廷机构', '中央机构', '路级机构', '州县机构', '军队机构']);

/** Rendering primitive: explicit document injection supports detached SVG and tests. */
export function svgElement(tag, attributes = {}, doc = document) {
  const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
}

/** One font source and readiness contract for SVG and HTML renderers.
 * Font aliases retain the existing regular (400) CSS mapping. sourceWeight
 * records the actual file metadata; it does not fabricate additional faces. */
export const DESIGN_FONTS = Object.freeze([
  { families: ['FZQINGKBYSS-M--GB1-0', 'FZQINGKBYSS-R--GB1-0', 'FZQingKeBenYueSongS'], path: '/api/design/fzqing.ttf', format: 'truetype', sourceWeight: 500 },
  { families: ['AdobeSongStd-Light-GBpc-EUC-H', 'AdobeSongStd-Light', 'Adobe Song Std'], path: '/api/design/adobe-song.otf', format: 'opentype', sourceWeight: 300 },
]);

/**
 * 生成设计稿全部定制中文字体（宋刻本/仿宋/思源宋体等）的 `@font-face` 样式表文本。
 * @param {(path: string) => string} [assetUrl] 资源路径版本化转换函数
 * @returns {string} 拼接后的 CSS `@font-face` 规则文本
 */
export function designFontCss(assetUrl = path => path) {
  return DESIGN_FONTS.flatMap(font => font.families.map(family =>
    `@font-face { font-family: "${family}"; src: url('${assetUrl(font.path)}') format('${font.format}'); font-weight: 400; font-style: normal; font-display: swap; }`
  )).join('\n') + '\n:root { font-synthesis: none; }';
}

const resources = new WeakMap();
/** firstPaint is bounded; settled reports actual loading, without faking success. */
export function prepareDesignFonts({ document: doc = document, assetUrl = path => path, timeout = 2500 } = {}) {
  const css = designFontCss(assetUrl);
  let resource = resources.get(doc);
  if (!resource || resource.css !== css) {
    let style = doc.getElementById('song-bureaucracy-design-fonts');
    if (!style) { style = doc.createElement('style'); style.id = 'song-bureaucracy-design-fonts'; doc.head.appendChild(style); }
    style.textContent = css;
    let result, timer;
    const settled = doc.fonts
      ? Promise.allSettled(DESIGN_FONTS.flatMap(font => font.families.map(family => doc.fonts.load(`17.14px "${family}"`))))
        .then(results => {
          const available = results.map(item => item.status === 'fulfilled' && item.value.length > 0);
          return { loaded: available.every(Boolean), changed: available.some(Boolean), timedOut: false };
        })
      : Promise.resolve({ loaded: false, changed: false, timedOut: false });
    const completed = settled.then(value => { result = value; return value; });
    // The timeout belongs to the resource, not each caller. Mount and later
    // renders share one budget and never restart another 2.5-second wait.
    const budget = Promise.race([
      completed,
      new Promise(resolve => { timer = setTimeout(() => resolve({ loaded: false, changed: false, timedOut: true }), timeout); }),
    ]).finally(() => clearTimeout(timer));
    resource = { css, settled: completed, get firstPaint() { return result ? Promise.resolve(result) : budget; } };
    resources.set(doc, resource);
  }
  return { firstPaint: resource.firstPaint, settled: resource.settled };
}

/** Named artwork parts. No network, original-page lookup, or DOM measurement.
 * Coordinates remain in the existing design space so renderers keep the same
 * transform origins and animation paths during migration.
 */
export const INSTITUTION_GLYPH_BOUNDS = Object.freeze({ x: 747.3, y: 160.96, width: 33.22, height: 126.85 });
export const INSTITUTION_LABEL_ANCHOR = Object.freeze({ x: 763.56, y: 196.11 });

/**
 * 按声明式图元规格递归创建 SVG 几何元素子树。
 * @param {object} spec 图元标签名、属性、文本与子节点描述
 * @param {Document} [doc=document] 所属文档对象
 * @returns {SVGElement} 构建完成的 SVG 元素
 */
export function createGlyph(spec, doc = document) {
  const element = doc.createElementNS('http://www.w3.org/2000/svg', spec.tag);
  for (const [key, value] of Object.entries(spec.attrs || {})) element.setAttribute(key, value);
  if (spec.text) element.textContent = spec.text;
  for (const child of spec.children || []) element.appendChild(createGlyph(child, doc));
  return element;
}

/**
 * 生成层级视图机构节点书脊、内嵌详情框与帝号徽章的标准模板图元集合。
 * @param {Document} [doc=document] 所属文档对象
 * @returns {object} 包含模板节点与包围盒常量的图元包
 */
export function createInstitutionGlyphs(doc = document) {
  return {
    templateGroup: createGlyph(artwork.institution, doc),
    inlineDetailTemplate: createGlyph(artwork.inlineInstitution, doc),
    templatePolygonBounds: { ...INSTITUTION_GLYPH_BOUNDS },
    emperorText: createGlyph(artwork.rootLabel, doc),
    emperorRect: createGlyph(artwork.rootFrame, doc),
  };
}

/**
 * 按顶层机构分类名称生成左栏分类导航专属纹样图标 SVG 组。
 * @param {string} category 机构分类名称
 * @param {Document} [doc=document] 所属文档对象
 * @returns {SVGGElement} 分类图标 SVG `<g>` 元素
 */
export function createCategoryGlyph(category, doc = document) {
  const spec = artwork.categories[category];
  if (!spec) throw new Error(`未知机构分类: ${category}`);
  const group = createGlyph(spec, doc);
  group.dataset.category = category;
  return group;
}

/**
 * 读取指定机构分类图标的本地设计包围盒尺寸。
 * @param {string} category 机构分类名称
 * @returns {{ x: number, y: number, width: number, height: number }|null} 包围盒副本或 `null`
 */
export function categoryGlyphBounds(category) {
  const bounds = artwork.categories[category]?.bounds;
  return bounds ? { ...bounds } : null;
}

/**
 * 1920×1080 设计模板 SVG 壳层装载与具名插槽（`data-slot`）查询工具。
 */
const paperUrl = new URL('./glyphs/canvas-paper.png', import.meta.url).href;

/** Named slots are a render contract, not a search over artwork text/coordinates. */
export const canvasSlot = (svg, name) => svg.querySelector(`[data-slot="${name}"]`);
/**
 * 查询主设计 SVG 内匹配指定前缀的全部具名插槽节点。
 * @param {ParentNode} svg SVG 根节点或容器
 * @param {string} prefix `data-slot` 属性前缀
 * @returns {Element[]} 匹配的插槽元素列表
 */
export const canvasSlots = (svg, prefix) => [...svg.querySelectorAll(`[data-slot^="${prefix}"]`)];

/** Keep the authored SVG layout while updating its permanent labels. */
export function localizeCanvasShell(svg) {
  for (const [name, key] of Object.entries({
    'project-title': 'app.projectTitle',
    dynasty: 'app.dynasty',
    'category-heading': 'app.categories',
  })) {
    const node = canvasSlot(svg, name);
    const span = node?.querySelector('tspan') ?? node;
    if (span) span.textContent = t(key);
  }
}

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
  localizeCanvasShell(svg);
  return svg;
}

/** Donors live outside the SVG tree; no fictional year/entity is ever displayed. */
export function createHistoryGlyph(svg, name) {
  const mode = svg.getAttribute('data-canvas-mode') === 'composition' ? 'composition' : 'hierarchy';
  const spec = chrome[mode].history[name];
  if (!spec) throw new Error(`未知时间轴 glyph: ${name}`);
  return createGlyph(spec, svg.ownerDocument || document);
}

/** Permanent shell geometry. Named slots replace artwork text/bounds searches. */

/**
 * 在紧凑顶栏模式下重排项目主标题与朝代副标题的对齐基线与横向位置。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ layout: object, frameLeft: number }} options 顶栏布局配置与主内容区左边界
 */
export function compactTemplateHeader(svg, { layout, frameLeft }) {
  if (!layout.compact || svg.dataset.compactHeader) return;
  const title = canvasSlot(svg, 'project-title'), dynasty = canvasSlot(svg, 'dynasty');
  // Both aliases use the authored hierarchy baseline, shared by every view.
  dynasty?.setAttribute('transform', 'translate(573.56 94.2)');
  const brandTransform = `translate(${frameLeft} ${layout.centerY}) scale(0.72) translate(-184.7 -78)`;
  for (const name of ['project-title', 'dynasty', 'dynasty-rule', 'dynasty-previous', 'dynasty-next']) {
    const node = canvasSlot(svg, name);
    if (node) node.setAttribute('transform', `${brandTransform} ${node.getAttribute('transform') || ''}`.trim());
  }
  const rule = canvasSlot(svg, 'header-rule');
  rule?.setAttribute('y1', layout.ruleY); rule?.setAttribute('y2', layout.ruleY);
  svg.dataset.compactHeader = '1';
}

/**
 * 按主视图左右边界伸缩底部时间轴上下装饰横线。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ frameLeft: number, frameRight: number }} bounds 时间轴左右设计坐标
 */
export function arrangeTemplateTimeline(svg, { frameLeft, frameRight }) {
  for (const line of canvasSlots(svg, 'timeline-rule-')) {
    line.setAttribute('x1', frameLeft); line.setAttribute('x2', frameRight);
  }
}

/**
 * 根据右侧栏开合后的右边界与紧凑模式纵向偏移平移时间轴工具图标组。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ drop: number, frameRight: number }} position 纵向偏移与右边界坐标
 */
export function moveTemplateTimelineIcons(svg, { drop, frameRight }) {
  const dx = frameRight - 1813.32;
  for (const group of canvasSlots(svg, 'timeline-tool-')) {
    group.setAttribute('transform', `translate(${dx} ${drop})`);
  }
}
