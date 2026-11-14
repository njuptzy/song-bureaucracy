<template>
  <div ref="host" class="design-stage" :data-stage-ready="ready">
    <div class="design-stage-artboard" :style="artboardStyle">
      <div class="design-stage-svg"><slot name="svg" /></div>
      <div class="design-stage-html"><slot name="html" /></div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { DESIGN_CANVAS, fitDesignCanvas } from '../utils/design_canvas.js';
import { stageMapping, designToClient, designMatrixToClient, clientToDesign, designRectToClient,
  clientRectToDesign, clientToContainer, clientRectToContainer, isStageMappingReady } from './geometry.js';
import { readContainerMapping } from './surface_mapping.js';

const emit = defineEmits(['resize', 'ready-change']);
const host = ref(null);
const size = shallowRef({ width: 0, height: 0 });
const ready = ref(false);
const fit = computed(() => fitDesignCanvas(size.value.width, size.value.height));
const artboardStyle = computed(() => ({
  width: `${DESIGN_CANVAS.width}px`,
  height: `${DESIGN_CANVAS.height}px`,
  left: `${fit.value.offsetX}px`,
  top: `${fit.value.offsetY}px`,
  // Keep SVG matrices invertible before the host is measured. The slots stay
  // mounted so their refs are stable, but consumers await whenReady().
  transform: `scale(${fit.value.scale || 1})`,
  visibility: fit.value.scale > 0 ? 'visible' : 'hidden',
}));
let observer;
let disposed = false;
let resizeRevision = 0;
const readyWaiters = new Set();

// Screen-space consumers (the iframe and floating popovers) use this API.
// Read the origin on demand so scrolling an ancestor never leaves a stale offset.
function mapping() {
  const bounds = host.value?.getBoundingClientRect();
  if (!bounds?.width || !bounds?.height) return stageMapping();
  return stageMapping({
    left: bounds?.left ?? 0,
    top: bounds?.top ?? 0,
    ...size.value,
  });
}

async function resize(width, height) {
  if (size.value.width === width && size.value.height === height) return;
  const revision = ++resizeRevision;
  size.value = { width, height };
  ready.value = false;
  await nextTick();
  if (disposed || revision !== resizeRevision) return;
  const current = mapping();
  ready.value = isStageMappingReady(current);
  emit('ready-change', ready.value);
  emit('resize', current);
  if (ready.value) {
    for (const resolve of readyWaiters) resolve(current);
    readyWaiters.clear();
  }
}

function refresh() {
  // Layout dimensions match ResizeObserver's content box and do not include
  // the artboard transform. This host has no padding or border.
  if (host.value) return resize(host.value.clientWidth, host.value.clientHeight);
}

function whenReady() {
  if (disposed) return Promise.resolve(null);
  const current = mapping();
  if (ready.value && isStageMappingReady(current)) return Promise.resolve(current);
  return new Promise(resolve => readyWaiters.add(resolve));
}

onMounted(() => {
  refresh();
  observer = new ResizeObserver(([entry]) => {
    if (entry) resize(entry.contentRect.width, entry.contentRect.height);
  });
  observer.observe(host.value);
});

onUnmounted(() => {
  disposed = true;
  observer?.disconnect();
  for (const resolve of readyWaiters) resolve(null);
  readyWaiters.clear();
});

defineExpose({
  refresh, whenReady, ready,
  designToClient: point => designToClient(point, mapping()),
  designMatrixToClient: matrix => designMatrixToClient(matrix, mapping()),
  clientToDesign: point => clientToDesign(point, mapping()),
  designRectToClient: rect => designRectToClient(rect, mapping()),
  clientRectToDesign: rect => clientRectToDesign(rect, mapping()),
  clientToContainer: (point, container) => clientToContainer(point, readContainerMapping(container)),
  designRectToContainer: (rect, container) => clientRectToContainer(
    designRectToClient(rect, mapping()), readContainerMapping(container)),
});
</script>

<style scoped>
.design-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.design-stage-artboard {
  position: absolute;
  transform-origin: 0 0;
}
.design-stage-svg,
.design-stage-html {
  position: absolute;
  inset: 0;
}
.design-stage-svg { z-index: 0; }
.design-stage-html { z-index: 1; pointer-events: none; }
</style>
