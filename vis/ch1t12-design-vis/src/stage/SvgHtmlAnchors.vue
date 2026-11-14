<template>
  <div v-for="item in items" :key="item.id" class="svg-html-anchor-clip" :style="item.clipStyle">
    <div class="inline-duty-page" :style="item.style" @wheel.stop @pointerdown.stop @click.stop @dblclick.stop>
      <div class="inline-duty-heading">{{ item.heading }}</div>
      <div class="inline-duty-body">{{ item.text }}</div>
    </div>
  </div>
</template>

<script setup>
import { onUnmounted, shallowRef, watch } from 'vue';
import { DESIGN_CANVAS } from '../utils/design_canvas.js';
import { rectPolygon, intersectPolygons, polygonCss } from './anchor_geometry.js';

const props = defineProps({ svgRoot: { type: Object, default: null } });
const items = shallowRef([]);
const ids = new WeakMap();
let sequence = 0, observer = null, frame = null, root = null;
const transitions = new Map();
const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const number = (node, name) => Number(node.getAttribute(name) || 0);
const rect = node => ({ x: number(node, 'x'), y: number(node, 'y'), width: number(node, 'width'), height: number(node, 'height') });
function localTransform(node) {
  const list = node.transform?.baseVal;
  if (!list?.numberOfItems) return null;
  let matrix = list.getItem(0).matrix;
  for (let i = 1; i < list.numberOfItems; i++) matrix = matrix.multiply(list.getItem(i).matrix);
  return matrix;
}
const reference = value => /url\(["']?(?:[^#)]*)#([^"')]+)["']?\)/.exec(value || '')?.[1];
function referenced(value) {
  const id = reference(value);
  return id ? root.querySelector(`#${CSS.escape(id)}`) : null;
}

function clipPolygon(owner, definition, ownerMatrix) {
  // Current viewports use a single rectangular clip. Unknown shapes fail closed.
  const children = [...definition.children].filter(child => child.localName !== 'title');
  if (children.length !== 1 || children[0].localName !== 'rect') return [];
  let matrix = ownerMatrix;
  if (definition.getAttribute('clipPathUnits') === 'objectBoundingBox') {
    const box = owner.getBBox();
    matrix = matrix.translate(box.x, box.y).scale(box.width, box.height);
  }
  for (const node of [definition, children[0]]) {
    const transform = localTransform(node);
    if (transform) matrix = matrix.multiply(transform);
  }
  return rectPolygon(rect(children[0]), matrix);
}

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

function sync() {
  if (!root?.isConnected) { items.value = []; return; }
  const rootMatrix = root.getCTM();
  if (!rootMatrix || !rootMatrix.a || !rootMatrix.d) { items.value = []; return; }
  const inverse = rootMatrix.inverse();
  const cache = new Map();
  const styleOf = node => {
    if (!cache.has(node)) cache.set(node, getComputedStyle(node));
    return cache.get(node);
  };
  const next = [];
  for (const anchor of root.querySelectorAll('[data-inline-duty-anchor]')) {
    const content = anchor.__htmlText, ctm = anchor.getCTM();
    if (!content || !ctm) continue;
    const bounds = rect(anchor);
    if (!(bounds.width > 0 && bounds.height > 0)) continue;
    const matrix = inverse.multiply(ctm).translate(bounds.x, bounds.y);
    let polygon = rectPolygon({ x: 0, y: 0, ...DESIGN_CANVAS }, identity);
    let opacity = 1, visible = true, interactive = true, mask = {};
    for (let owner = anchor; owner && root.contains(owner); owner = owner.parentElement) {
      const style = styleOf(owner);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') visible = false;
      // The invisible anchor itself never takes input. Its parent may be an
      // animation-only clone; the HTML page must preserve that input boundary.
      if (owner !== anchor && style.pointerEvents === 'none') interactive = false;
      opacity *= Number(style.opacity);
      const ownerCTM = owner.getCTM?.();
      if (!ownerCTM) continue;
      const ownerMatrix = inverse.multiply(ownerCTM);
      const clip = referenced(style.clipPath || owner.getAttribute('clip-path'));
      if (clip) polygon = intersectPolygons(polygon, clipPolygon(owner, clip, ownerMatrix));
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

function animate() {
  frame = null;
  for (const target of transitions.keys()) if (!root?.contains(target)) transitions.delete(target);
  sync();
  if (transitions.size) frame = requestAnimationFrame(animate);
}
function transition(event) {
  if (!['transform', 'opacity'].includes(event.propertyName)) return;
  if (event.type === 'transitionrun') {
    if (!event.target.querySelector?.('[data-inline-duty-anchor]')) return;
    if (!transitions.has(event.target)) transitions.set(event.target, new Set());
    transitions.get(event.target).add(event.propertyName);
    if (frame == null) frame = requestAnimationFrame(animate);
  } else {
    const active = transitions.get(event.target);
    active?.delete(event.propertyName);
    if (!active?.size) transitions.delete(event.target);
    sync();
  }
}
function disconnect() {
  observer?.disconnect();
  if (frame != null) cancelAnimationFrame(frame);
  frame = null;
  transitions.clear();
  for (const name of ['transitionrun', 'transitionend', 'transitioncancel']) root?.removeEventListener(name, transition, true);
}
watch(() => props.svgRoot, value => {
  disconnect(); root = value;
  if (root) {
    // One mutation batch per layout/animation frame; no polling while idle.
    observer = new MutationObserver(sync);
    observer.observe(root, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['transform', 'style', 'class', 'clip-path', 'mask', 'opacity', 'display', 'visibility', 'pointer-events',
        'x', 'y', 'width', 'height', 'viewBox', 'data-content-revision', 'stop-opacity', 'offset'] });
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
