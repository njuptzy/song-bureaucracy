<template>
  <div ref="host" class="design-stage" :data-stage-ready="ready" @scroll.passive="lockStageOrigin">
    <div class="design-stage-artboard" :style="artboardStyle">
      <div class="design-stage-svg"><slot name="svg" /></div>
      <div class="design-stage-html"><slot name="html" /></div>
    </div>
  </div>
</template>

<script setup>
/**
 * 等比自适应 1920×1080 设计画板舞台容器：监听宿主尺寸变化、维护设计坐标与屏幕客户区像素的双向仿射映射。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { DESIGN_CANVAS, fitDesignCanvas } from "../layout/panel_layout.js";
import { stageMapping, designToClient, designMatrixToClient, clientToDesign, designRectToClient, clientRectToDesign, clientToContainer, clientRectToContainer, isStageMappingReady, readContainerMapping } from "./geometry.js";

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
/**
 * 计算当前宿主容器下 1920×1080 画板的缩放倍率与屏幕左上角偏移映射。
 * @returns {object} 舞台坐标映射对象
 */
function lockStageOrigin(event) {
  const el = event?.currentTarget || host.value;
  if (!el) return;
  if (el.scrollLeft !== 0) el.scrollLeft = 0;
  if (el.scrollTop !== 0) el.scrollTop = 0;
}

function mapping() {
  const bounds = host.value?.getBoundingClientRect();
  if (!bounds?.width || !bounds?.height) return stageMapping();
  return stageMapping({
    left: bounds?.left ?? 0,
    top: bounds?.top ?? 0,
    ...size.value,
  });
}

/**
 * 更新舞台视口宽高并在下一渲染帧确认有效几何后派发 `resize` 与就绪通知。
 * @param {number} width 宿主内容区宽度
 * @param {number} height 宿主内容区高度
 */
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

/**
 * 主动读取宿主元素当前 `clientWidth/clientHeight` 并触发舞台尺寸重算。
 * @returns {Promise<void>|undefined} 重算任务
 */
function refresh() {
  // Layout dimensions match ResizeObserver's content box and do not include
  // the artboard transform. This host has no padding or border.
  if (host.value) return resize(host.value.clientWidth, host.value.clientHeight);
}

/**
 * 返回在舞台完成首次有效非零几何映射后兑现的 Promise。
 * @returns {Promise<object|null>} 就绪后的舞台映射对象
 */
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
  overflow: clip;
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
