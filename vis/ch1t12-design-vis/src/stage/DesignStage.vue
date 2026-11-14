<template>
  <div ref="host" class="design-stage">
    <div class="design-stage-artboard" :style="artboardStyle">
      <div class="design-stage-svg"><slot name="svg" /></div>
      <div class="design-stage-html"><slot name="html" /></div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { DESIGN_CANVAS, fitDesignCanvas } from '../utils/design_canvas.js';
import { stageMapping, designToClient, clientToDesign, designRectToClient } from './geometry.js';

const emit = defineEmits(['resize']);
const host = ref(null);
const size = shallowRef({ width: 0, height: 0 });
const fit = computed(() => fitDesignCanvas(size.value.width, size.value.height));
const artboardStyle = computed(() => ({
  width: `${DESIGN_CANVAS.width}px`,
  height: `${DESIGN_CANVAS.height}px`,
  left: `${fit.value.offsetX}px`,
  top: `${fit.value.offsetY}px`,
  transform: `scale(${fit.value.scale})`,
}));
let observer;
let disposed = false;

// Screen-space consumers (the iframe and floating popovers) use this API.
// Read the origin on demand so scrolling an ancestor never leaves a stale offset.
function mapping() {
  const bounds = host.value?.getBoundingClientRect();
  return stageMapping({
    left: bounds?.left ?? 0,
    top: bounds?.top ?? 0,
    ...size.value,
  });
}

async function resize(width, height) {
  if (size.value.width === width && size.value.height === height) return;
  size.value = { width, height };
  await nextTick();
  if (!disposed) emit('resize', mapping());
}

function refresh() {
  const bounds = host.value?.getBoundingClientRect();
  if (bounds) return resize(bounds.width, bounds.height);
}

onMounted(() => {
  refresh();
  observer = new ResizeObserver(([entry]) => {
    if (entry) resize(entry.contentRect.width, entry.contentRect.height);
  });
  observer.observe(host.value);
});

onUnmounted(() => { disposed = true; observer?.disconnect(); });

defineExpose({
  refresh,
  designToClient: point => designToClient(point, mapping()),
  clientToDesign: point => clientToDesign(point, mapping()),
  designRectToClient: rect => designRectToClient(rect, mapping()),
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
