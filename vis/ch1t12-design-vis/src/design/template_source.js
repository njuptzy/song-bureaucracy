/** Transitional resource boundary. Templates are immutable donors, never live state.
 * Retained until glyph migration; this module does no screen/layout measurement. */
export function createTemplateSource({ fetchResource = (...args) => fetch(...args), parse = source => new DOMParser().parseFromString(source, 'image/svg+xml'), importNode = node => document.importNode(node, true) } = {}) {
  const cache = new Map(), pending = new Map();
  async function load(url) {
    if (cache.has(url)) return cache.get(url);
    if (pending.has(url)) return pending.get(url);
    const task = (async () => {
      const response = await fetchResource(url, { cache: 'force-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const parsed = parse(await response.text()), svg = parsed.documentElement;
      if (svg.localName !== 'svg' || parsed.querySelector('parsererror')) throw new Error('原 SVG 无法解析');
      softenCanvasBackground(svg);
      const template = importNode(svg);
      cache.set(url, template);
      return template;
    })();
    pending.set(url, task);
    try { return await task; } finally { pending.delete(url); }
  }
  return { has: url => cache.has(url), get: url => cache.get(url), load,
    clone: url => { const template = cache.get(url); if (!template) throw new Error(`未加载设计资源: ${url}`); return template.cloneNode(true); } };
}

function softenCanvasBackground(svg) {
  const viewBox = (svg.getAttribute("viewBox") || "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite)) return;
  const [, , viewWidth, viewHeight] = viewBox;
  const backgroundImage = [...svg.querySelectorAll("image")].find((image) => (
    Math.abs(Number(image.getAttribute("width")) - viewWidth) < 0.5
    && Math.abs(Number(image.getAttribute("height")) - viewHeight) < 0.5
  ));
  if (!backgroundImage) return;
  svg.style.backgroundColor = "#fbfaf7";
  backgroundImage.setAttribute("opacity", "0.35");
}
