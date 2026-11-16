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
