<template>
  <div v-for="item in items" :key="item.id" class="svg-html-anchor-clip" :style="item.clipStyle">
    <div class="inline-duty-page" :style="item.style" @wheel.stop @pointerdown.stop @click.stop @dblclick.stop>
      <div class="inline-duty-heading">{{ item.heading }}</div>
      <div class="inline-duty-body">{{ item.text }}</div>
    </div>
  </div>
</template>

<script setup>
/**
 * SVG 内嵌编制卡片 HTML 职掌富文本锚点同步层：实时追踪 SVG 局部矩阵、裁剪路径与渐变遮罩，将 HTML 浮层精确贴合于 SVG 卡片视口。
 */
import { onUnmounted, shallowRef, watch } from 'vue';
import { DESIGN_CANVAS } from "../layout/panel_layout.js";
import { rectPolygon, intersectPolygons, polygonCss } from "./geometry.js";
import { IDENTITY_MATRIX, multiplyMatrices, translateMatrix, scaleMatrix,
  svgLocalTransform, svgLocalBounds, svgMatrixInDesign } from './geometry.js';

const props = defineProps({ svgRoot: { type: Object, default: null } });
const items = shallowRef([]);
const ids = new WeakMap();
let sequence = 0, observer = null, frame = null, root = null;
const transitions = new Map();
let anchors = null;
function getAnchors() {
  return anchors ??= [...root.querySelectorAll('[data-inline-duty-anchor]')];
}
/**
 * 读取 SVG 节点的数值型属性（缺省为 0）。
 * @param {Element} node SVG 元素
 * @param {string} name 属性名
 * @returns {number} 数值结果
 */
const number = (node, name) => Number(node.getAttribute(name) || 0);
/**
 * 提取 `<rect>` 元素的 `{ x, y, width, height }` 数值矩形。
 * @param {Element} node SVG 矩形元素
 * @returns {{ x: number, y: number, width: number, height: number }} 矩形几何对象
 */
const rect = node => ({ x: number(node, 'x'), y: number(node, 'y'), width: number(node, 'width'), height: number(node, 'height') });
/**
 * 从 `url(#id)` 样式或属性值中提取被引用的定义元素 ID。
 * @param {string|null} value CSS `url(...)` 字符串
 * @returns {string|undefined} 引用的目标 ID
 */
const reference = value => /url\(["']?(?:[^#)]*)#([^"')]+)["']?\)/.exec(value || '')?.[1];
/**
 * 在当前 SVG 根节点内查找 `url(#id)` 指向的定义节点（如 `<clipPath>` 或 `<mask>`）。
 * @param {string|null} value CSS `url(...)` 字符串
 * @returns {Element|null} 匹配的定义节点
 */
function referenced(value) {
  const id = reference(value);
  return id ? root.querySelector(`#${CSS.escape(id)}`) : null;
}

/**
 * 将 SVG `<clipPath>` 单矩形裁剪区域经宿主矩阵变换为画板空间多边形顶点序列。
 * @param {Element} owner 持有 `clip-path` 的祖先元素
 * @param {Element} definition `<clipPath>` 元素
 * @param {object} ownerMatrix 宿主至设计画板的变换矩阵
 * @param {object} options 矩阵解析选项
 * @returns {Array<{ x: number, y: number }>|null} 裁剪多边形顶点列表
 */
function clipPolygon(owner, definition, ownerMatrix, options) {
  // Current viewports use a single rectangular clip. Unknown shapes fail closed.
  const children = [...definition.children].filter(child => child.localName !== 'title');
  if (children.length !== 1 || children[0].localName !== 'rect') return [];
  let matrix = ownerMatrix;
  if (definition.getAttribute('clipPathUnits') === 'objectBoundingBox') {
    const box = svgLocalBounds(owner);
    if (!box) return [];
    matrix = scaleMatrix(translateMatrix(matrix, box.x, box.y), box.width, box.height);
  }
  for (const node of [definition, children[0]]) {
    const transform = svgLocalTransform(node, options);
    if (!transform) return [];
    matrix = multiplyMatrices(matrix, transform);
  }
  return rectPolygon(rect(children[0]), matrix);
}

/**
 * 将 SVG 水平线性渐变 `<mask>` 转换为等价的 CSS `mask-image` 渐变样式。
 * @param {Element} definition `<mask>` 定义元素
 * @param {object} matrix 宿主变换矩阵
 * @returns {object} CSS 遮罩样式键值对
 */
function maskStyle(definition, matrix) {
  // The existing viewport fade is a horizontal linear gradient in user space.
  const shape = definition.querySelector(':scope > rect');
  const gradient = shape && referenced(shape.getAttribute('fill'));
  if (!shape || gradient?.localName !== 'linearGradient' || Math.abs(matrix.b) > 1e-8 || Math.abs(matrix.c) > 1e-8) return {};
  const bounds = rect(shape), corners = rectPolygon(bounds, matrix);
  const width = corners[1].x - corners[0].x, height = corners[3].y - corners[0].y;
  if (!(width > 0 && height > 0)) return {};
  const x1 = number(gradient, 'x1'), x2 = number(gradient, 'x2');
  const stops = [...gradient.querySelectorAll('stop')].map(stop => {
    const raw = stop.getAttribute('offset') || '0';
    const offset = parseFloat(raw) / (raw.endsWith('%') ? 100 : 1);
    const alpha = stop.getAttribute('stop-opacity') ?? '1';
    return `rgba(0,0,0,${alpha}) ${100 * (x1 + (x2 - x1) * offset - bounds.x) / bounds.width}%`;
  });
  const image = `linear-gradient(to right,${stops.join(',')})`;
  const position = `${corners[0].x}px ${corners[0].y}px`, size = `${width}px ${height}px`;
  return { maskImage: image, maskPosition: position, maskSize: size, maskRepeat: 'no-repeat',
    WebkitMaskImage: image, WebkitMaskPosition: position, WebkitMaskSize: size, WebkitMaskRepeat: 'no-repeat' };
}

/**
 * 扫描 SVG 内所有 `[data-inline-duty-anchor]` 锚点，重算其可见性、裁剪多边形与 HTML 定位样式。
 */
function sync() {
  if (!root?.isConnected) { items.value = []; return; }
  if (!getAnchors().length) {
    if (items.value.length) items.value = [];
    return;
  }
  const cache = new Map();
  const styleOf = node => {
    if (!cache.has(node)) cache.set(node, getComputedStyle(node));
    return cache.get(node);
  };
  const geometryOptions = { styleOf };
  const next = [];
  for (const anchor of anchors) {
    const content = anchor.__htmlText;
    const anchorMatrix = svgMatrixInDesign(anchor, root, geometryOptions);
    if (!content || !anchorMatrix) continue;
    const bounds = rect(anchor);
    if (!(bounds.width > 0 && bounds.height > 0)) continue;
    const matrix = translateMatrix(anchorMatrix, bounds.x, bounds.y);
    let polygon = rectPolygon({ x: 0, y: 0, ...DESIGN_CANVAS }, IDENTITY_MATRIX);
    let opacity = 1, visible = true, interactive = true, mask = {};
    for (let owner = anchor; owner && root.contains(owner); owner = owner.parentElement) {
      const style = styleOf(owner);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') visible = false;
      // The invisible anchor itself never takes input. Its parent may be an
      // animation-only clone; the HTML page must preserve that input boundary.
      if (owner !== anchor && style.pointerEvents === 'none') interactive = false;
      opacity *= Number(style.opacity);
      const ownerMatrix = svgMatrixInDesign(owner, root, geometryOptions);
      if (!ownerMatrix) { visible = false; break; }
      const clip = referenced(style.clipPath || owner.getAttribute('clip-path'));
      if (clip) polygon = intersectPolygons(polygon, clipPolygon(owner, clip, ownerMatrix, geometryOptions));
      const maskDefinition = referenced(owner.getAttribute('mask'));
      if (maskDefinition) mask = { ...mask, ...maskStyle(maskDefinition, ownerMatrix) };
    }
    if (!visible || opacity <= 0 || polygon.length < 3) continue;
    if (!ids.has(anchor)) ids.set(anchor, ++sequence);
    next.push({ id: ids.get(anchor), text: content.text, heading: content.heading,
      clipStyle: { clipPath: polygonCss(polygon), ...mask },
      style: { width: `${bounds.width}px`, height: `${bounds.height}px`, opacity, pointerEvents: interactive ? 'auto' : 'none',
        fontFamily: content.fontFamily,
        transform: `matrix(${matrix.a},${matrix.b},${matrix.c},${matrix.d},${matrix.e},${matrix.f})` } });
  }
  items.value = next;
}

/**
 * 在父级 SVG 组执行位移动画期间按帧持续同步 HTML 锚点位置。
 */
function animate() {
  frame = null;
  for (const target of transitions.keys()) if (!root?.contains(target)) transitions.delete(target);
  sync();
  if (transitions.size) frame = requestAnimationFrame(animate);
}
/**
 * 监听 SVG 容器的 `transform/opacity` CSS 过渡起止事件以启停逐帧跟随同步。
 * @param {TransitionEvent} event CSS 过渡事件
 */
function transition(event) {
  if (!['transform', 'opacity'].includes(event.propertyName)) return;
  if (event.type === 'transitionrun') {
    if (!getAnchors().some(anchor => event.target.contains(anchor))) return;
    if (!transitions.has(event.target)) transitions.set(event.target, new Set());
    transitions.get(event.target).add(event.propertyName);
    if (frame == null) frame = requestAnimationFrame(animate);
  } else {
    const active = transitions.get(event.target);
    if (!active) return;
    active?.delete(event.propertyName);
    if (!active?.size) transitions.delete(event.target);
    sync();
  }
}
/**
 * 销毁 `MutationObserver`、取消挂起动画帧并移除过渡事件监听。
 */
function disconnect() {
  anchors = null;
  observer?.disconnect();
  if (frame != null) cancelAnimationFrame(frame);
  frame = null;
  transitions.clear();
  for (const name of ['transitionrun', 'transitionend', 'transitioncancel']) root?.removeEventListener(name, transition, true);
}
watch(() => props.svgRoot, value => {
  disconnect(); root = value;
  if (root) {
    // 平移只改变坐标，锚点集合仅在节点增删或标识改变时失效。
    observer = new MutationObserver(records => {
      if (records.some(r => r.type === 'childList' || r.attributeName === 'data-inline-duty-anchor')) anchors = null;
      if (anchors?.length === 0) return;
      if (anchors && frame == null) sync();
      else if (frame == null) frame = requestAnimationFrame(animate);
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['transform', 'style', 'class', 'clip-path', 'mask', 'opacity', 'display', 'visibility', 'pointer-events',
        'x', 'y', 'width', 'height', 'viewBox', 'data-inline-duty-anchor', 'data-content-revision', 'stop-opacity', 'offset'] });
    for (const name of ['transitionrun', 'transitionend', 'transitioncancel']) root.addEventListener(name, transition, true);
  }
  sync();
}, { immediate: true, flush: 'post' });
onUnmounted(disconnect);
</script>

<style scoped>
.svg-html-anchor-clip { position: absolute; inset: 0; pointer-events: none; }
.inline-duty-page {
  position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: auto;
  display: flex; flex-direction: column; color: #351704; font-size: 10px; line-height: 1.5;
}
.inline-duty-heading { flex: none; font-size: 11px; margin-bottom: 4px; }
.inline-duty-body { min-height: 0; overflow: auto; overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
