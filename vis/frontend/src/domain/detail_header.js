/**
 * 左栏词条详情区顶部实体名称与所选年份标签同行/上下折行自适应排版计算工具。
 */
const DEFAULTS = {
  titleX: 99.85,
  titleY: 505.87,
  yearMinX: 189.74,
  yearY: 502.91,
  stackedYearY: 525,
  panelRight: 475.49,
  inlineGap: 12,
  borderGap: 8,
  borderMinX: 308.55,
};

/**
 * 将测量宽度规整为非负有限数值。
 * @param {any} value 原始宽度值
 * @returns {number} 合法非负宽度
 */
function finiteWidth(value) {
  const width = Number(value);
  return Number.isFinite(width) && width > 0 ? width : 0;
}

/**
 * 根据实体标题宽度、年份标签宽度及栏宽判断同行右对齐还是上下双行堆叠排布。
 * @param {object} options 标题宽度、年份宽度、强制折行开关与坐标覆盖项
 * @returns {object} 标题与年份的精确坐标及总头部高度
 */
export function detailHeaderLayout({ titleWidth, yearWidth, forceStacked = false, ...overrides }) {
  const geometry = { ...DEFAULTS, ...overrides };
  const naturalTitleWidth = finiteWidth(titleWidth);
  const naturalYearWidth = finiteWidth(yearWidth);
  const titleRight = geometry.titleX + naturalTitleWidth;
  const inlineYearX = Math.max(
    geometry.yearMinX,
    titleRight + geometry.inlineGap,
  );
  const inline = !forceStacked && inlineYearX + naturalYearWidth <= geometry.panelRight;
  const yearX = inline ? inlineYearX : geometry.titleX;
  const yearY = inline ? geometry.yearY : geometry.stackedYearY;
  const headerRight = inline
    ? yearX + naturalYearWidth
    : Math.max(titleRight, yearX + naturalYearWidth);
  const borderStartX = Math.min(
    geometry.panelRight,
    Math.max(geometry.borderMinX, headerRight + geometry.borderGap),
  );

  return {
    titleX: geometry.titleX,
    titleY: geometry.titleY,
    yearX,
    yearY,
    borderStartX,
    stacked: !inline,
  };
}
