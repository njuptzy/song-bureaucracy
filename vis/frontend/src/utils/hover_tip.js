/**
 * 全局宣纸质感原生 `title` / `data-tip` 自定义悬停提示卡片安装器：替代浏览器默认原生 tooltip 并防止越出视口。
 */
// 全站统一悬停提示：接管浏览器原生 title（HTML 的 title 属性、SVG 的 <title> 子元素），
// 改用与页面纸纹对齐的卡片显示，外观与层级图、沿革图的悬停卡一致。
// 悬停期间只把原文字暂时清空（防止原生提示同时弹出），节点本身不动，离开即还原；
// 期间代码改写了提示文字，卡片同步更新，离开时还原为最新文字。

export const HOVER_CARD_CLASS = "song-hover-card";
const EMBED_TAGS = new Set(["iframe", "frame", "object", "embed"]);

/**
 * 生成宣纸背景悬停提示卡片的全局样式表文本。
 * @param {string} [paperUrl=''] 宣纸纹理图片 URL
 * @returns {string} CSS 规则文本
 */
export function hoverCardCss(paperUrl = "") {
  const paper = paperUrl ? ` url("${paperUrl}") center / cover fixed` : "";
  return `
.${HOVER_CARD_CLASS} {
  position: fixed; z-index: 2147483000; box-sizing: border-box;
  max-width: min(320px, calc(100vw - 24px)); padding: 6px 10px;
  background: #f5f3ec${paper};
  border: 1px solid rgba(145, 128, 105, 0.6); border-radius: 0; box-shadow: none;
  color: #563905; font: 13px/1.65 FZQingKeBenYueSongS, "Songti SC", SimSun, serif;
  white-space: pre-line; overflow-wrap: anywhere; pointer-events: none;
}
.${HOVER_CARD_CLASS}[hidden] { display: none; }`;
}

// 找到真正带提示的元素：HTML 取最近的 [title]，SVG 取最近一个有 <title> 子元素的祖先。
/**
 * 从事件起点向上查找携带 `data-tip` 或非空 `title` 的目标元素（跳过 `iframe` 等嵌入容器）。
 * @param {Element|null} start 事件触发元素
 * @param {Element|null} [boundary=null] 查找上界元素
 * @returns {Element|null} 命中的提示宿主元素
 */
export function findTipAnchor(start, boundary = null) {
  for (let node = start; node && node !== boundary && node.nodeType === 1; node = node.parentElement) {
    if (node.classList?.contains(HOVER_CARD_CLASS)) return null;
    // iframe 等嵌入元素的 title 只是给读屏用的名称，浏览器本不弹提示，这里也不接管
    if (EMBED_TAGS.has(node.localName)) return null;
    if (node.namespaceURI === "http://www.w3.org/2000/svg") {
      const title = [...node.children].find((child) => child.localName === "title");
      if (title && (title.textContent.trim() || title.__songTip)) return { node, title };
      continue;
    }
    if (node.hasAttribute?.("title") && (node.getAttribute("title").trim() || node.__songTip)) return { node, title: null };
  }
  return null;
}

/**
 * 在目标文档上幂等挂载全局悬停提示监听器与浮动卡片节点。
 * @param {{ doc?: Document, paperUrl?: string, delay?: number }} [options={}] 文档对象、背景图与弹出延迟配置
 * @returns {object} 提示控制器句柄
 */
export function installHoverTips({ doc = document, paperUrl = "", delay = 200 } = {}) {
  if (doc.__songHoverTips) return doc.__songHoverTips;
  const win = doc.defaultView;
  const style = doc.createElement("style");
  style.textContent = hoverCardCss(paperUrl);
  doc.head.appendChild(style);
  const card = doc.createElement("div");
  card.className = HOVER_CARD_CLASS;
  card.setAttribute("role", "tooltip");
  card.hidden = true;
  doc.body.appendChild(card);

  let active = null; // { node, title, text, observer }
  let timer = null;
  let point = { x: 0, y: 0 };

  const place = () => {
    const rect = card.getBoundingClientRect();
    const left = Math.min(point.x + 12, win.innerWidth - rect.width - 12);
    const top = point.y + 18 + rect.height <= win.innerHeight - 12
      ? point.y + 18 : point.y - rect.height - 10;
    card.style.left = `${Math.max(12, left)}px`;
    card.style.top = `${Math.max(12, top)}px`;
  };

  const readText = (anchor) => (anchor.title ? anchor.title.textContent : anchor.node.getAttribute("title")) || "";
  const clearText = (anchor) => {
    if (anchor.title) anchor.title.textContent = "";
    else anchor.node.setAttribute("title", "");
  };

  const release = () => {
    win.clearTimeout(timer);
    timer = null;
    card.hidden = true;
    if (!active) return;
    const { node, title, observer } = active;
    observer.disconnect();
    if (title) { title.textContent = active.text; delete title.__songTip; }
    else if (node.getAttribute("title") === "") { node.setAttribute("title", active.text); delete node.__songTip; }
    else delete node.__songTip;
    active = null;
  };

  const capture = (anchor) => {
    const text = readText(anchor);
    const observer = new win.MutationObserver(() => {
      const next = readText(anchor);
      if (!next) return; // 自己清空引起的变化
      active.text = next;
      card.textContent = next;
      observer.disconnect();
      clearText(anchor);
      observe();
      if (!card.hidden) place();
    });
    const observe = () => anchor.title
      ? observer.observe(anchor.title, { characterData: true, childList: true, subtree: true })
      : observer.observe(anchor.node, { attributes: true, attributeFilter: ["title"] });
    active = { ...anchor, text, observer };
    (anchor.title || anchor.node).__songTip = true;
    clearText(anchor);
    observe();
    card.textContent = text;
    timer = win.setTimeout(() => {
      timer = null;
      if (!active || !active.text.trim()) return;
      // 已有自绘悬停卡（层级变化卡、沿革图 #tooltip）在显示时不再叠一张
      if (doc.querySelector(`[role="tooltip"]:not(.${HOVER_CARD_CLASS}):not([hidden]), #tooltip:not([hidden])`)) return;
      card.hidden = false;
      place();
    }, delay);
  };

  const onOver = (event) => {
    point = { x: event.clientX, y: event.clientY };
    const anchor = findTipAnchor(event.target);
    if (active && anchor && anchor.node === active.node) return;
    if (active && active.node.contains(event.target) && !anchor) return;
    release();
    if (anchor) capture(anchor);
  };
  const onMove = (event) => {
    point = { x: event.clientX, y: event.clientY };
    if (active && !card.hidden) place();
  };
  const onOut = (event) => {
    if (!active) return;
    const to = event.relatedTarget;
    if (to && active.node.contains(to)) return;
    release();
  };
  const onKey = (event) => { if (event.key === "Escape") release(); };

  doc.addEventListener("mouseover", onOver, true);
  doc.addEventListener("mousemove", onMove, true);
  doc.addEventListener("mouseout", onOut, true);
  doc.addEventListener("pointerdown", release, true);
  doc.addEventListener("wheel", release, { capture: true, passive: true });
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("blur", release);

  const api = {
    card,
    release,
    destroy() {
      release();
      doc.removeEventListener("mouseover", onOver, true);
      doc.removeEventListener("mousemove", onMove, true);
      doc.removeEventListener("mouseout", onOut, true);
      doc.removeEventListener("pointerdown", release, true);
      doc.removeEventListener("wheel", release, { capture: true });
      doc.removeEventListener("keydown", onKey, true);
      win.removeEventListener("blur", release);
      card.remove();
      style.remove();
      delete doc.__songHoverTips;
    },
  };
  doc.__songHoverTips = api;
  return api;
}
