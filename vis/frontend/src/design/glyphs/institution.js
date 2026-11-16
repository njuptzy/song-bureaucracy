import artwork from './artwork.json' with { type: 'json' };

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
