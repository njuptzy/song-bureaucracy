/** One font source and readiness contract for SVG and HTML renderers. */
export const DESIGN_FONTS = Object.freeze([
  { families: ['FZQINGKBYSS-M--GB1-0', 'FZQINGKBYSS-R--GB1-0', 'FZQingKeBenYueSongS'], path: '/api/design/fzqing.ttf', format: 'truetype' },
  { families: ['AdobeSongStd-Light-GBpc-EUC-H', 'AdobeSongStd-Light', 'Adobe Song Std'], path: '/api/design/adobe-song.otf', format: 'opentype' },
]);

export function designFontCss(assetUrl = path => path) {
  return DESIGN_FONTS.flatMap(font => font.families.map(family =>
    `@font-face { font-family: "${family}"; src: url('${assetUrl(font.path)}') format('${font.format}'); font-display: swap; }`
  )).join('\n');
}

const resources = new WeakMap();
/** firstPaint is bounded; settled reports actual loading, without faking success. */
export function prepareDesignFonts({ document: doc = document, assetUrl = path => path, timeout = 2500 } = {}) {
  const css = designFontCss(assetUrl);
  let resource = resources.get(doc);
  if (!resource || resource.css !== css) {
    let style = doc.getElementById('ch1t12-design-fonts');
    if (!style) { style = doc.createElement('style'); style.id = 'ch1t12-design-fonts'; doc.head.appendChild(style); }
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
