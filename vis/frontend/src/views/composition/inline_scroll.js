/**
 * @file 内嵌编制详情卡片横向滚动与滑块交互绑定模块。
 * 为卡片内部的裁剪视口绑定滚轮事件、滑块轨道点击定位与滑块拖拽平移，所有监听器随卡片 DOM 生命周期自动销毁。
 */
import * as d3 from 'd3';
import { clampCompositionScroll, compositionSliderGeometry, compositionScrollAfterDrag } from '../../layout/composition_scroll.js';
import { INLINE_COMPOSITION } from '../../layout/inline_composition.js';

/**
 * 为内嵌编制卡片绑定横向滚动控制（滚轮、滑块点击与滑块拖拽），并同步更新内容组平移与滑块位置。
 * 事件处理器仅挂载在当前卡片 DOM 节点上，随卡片卸载而自然释放。
 *
 * @param {object} options - 滚动绑定参数
 * @param {SVGGElement} options.card - 内嵌详情卡片根 SVG 组元素
 * @param {object} options.geometry - 内嵌编制面板几何参数（含 `panelWidth`、`totalContentWidth`、`scrollOffset`、`maxScroll`）
 * @param {SVGRectElement|null} options.panelRect - 卡片背景面板矩形元素
 * @param {SVGElement|null} options.panelTrack - 底部滚动条轨道元素
 * @param {SVGElement|null} options.panelProgress - 底部滚动条滑块元素
 * @param {SVGGElement} options.compositionContent - 承载官职书脊与书页的可平移内容组
 * @param {SVGGElement} options.compositionViewport - 施加裁剪路径的内嵌编制视口组
 * @param {Function} options.onScroll - 滚动偏移更新时的回调，接收裁剪后的最新偏移量
 * @returns {void}
 */
export function bindInlineScroll({ card, geometry, panelRect, panelTrack, panelProgress,
  compositionContent, compositionViewport, onScroll }) {
  const panelWidth = geometry.panelWidth;
  let cardScrollOffset = geometry.scrollOffset;
  const slider = compositionSliderGeometry({
    panelWidth,
    totalContentWidth: geometry.totalContentWidth,
    scrollOffset: geometry.scrollOffset,
    maxScroll: geometry.maxScroll,
  });
  const sliderEnabled = slider.enabled;
  const { thumbWidth, thumbTravel } = slider;
  const updateCompositionScroll = (nextOffset) => {
    cardScrollOffset = clampCompositionScroll(nextOffset, geometry.maxScroll);
    onScroll(cardScrollOffset);
    compositionContent.setAttribute(
      "transform",
      `translate(${-cardScrollOffset} 0)`
    );
    if (panelProgress && sliderEnabled) {
      const thumbX = INLINE_COMPOSITION.panelX
        + compositionSliderGeometry({
          panelWidth,
          totalContentWidth: geometry.totalContentWidth,
          scrollOffset: cardScrollOffset,
          maxScroll: geometry.maxScroll,
        }).thumbOffset;
      panelProgress.setAttribute("x", String(thumbX));
    }
  };

  if (panelTrack) {
    panelTrack.removeAttribute("transform");
    panelTrack.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    panelTrack.setAttribute("y", String(INLINE_COMPOSITION.trackY));
    panelTrack.setAttribute("width", String(panelWidth));
    panelTrack.setAttribute("height", "2.77");
    panelTrack.style.display = sliderEnabled ? "" : "none";
  }
  if (panelProgress) {
    panelProgress.removeAttribute("transform");
    panelProgress.setAttribute("y", String(INLINE_COMPOSITION.trackY - 0.7));
    panelProgress.setAttribute("width", String(thumbWidth));
    panelProgress.setAttribute("height", "4.2");
    panelProgress.setAttribute("rx", "2.1");
    panelProgress.style.display = sliderEnabled ? "" : "none";
    panelProgress.style.cursor = sliderEnabled ? "grab" : "default";
  }
  if (sliderEnabled && panelProgress) {
    const sliderHitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    sliderHitArea.classList.add("inline-composition-slider-hit-area");
    sliderHitArea.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    sliderHitArea.setAttribute("y", String(INLINE_COMPOSITION.trackY - 5));
    sliderHitArea.setAttribute("width", String(panelWidth));
    sliderHitArea.setAttribute("height", "12");
    sliderHitArea.setAttribute("fill", "transparent");
    sliderHitArea.style.cursor = "ew-resize";
    card.insertBefore(sliderHitArea, panelProgress);
    d3.select(sliderHitArea).on("click.inline-composition-slider", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const [pointerX] = d3.pointer(event, card);
      const desiredThumbOffset = Math.max(
        0,
        Math.min(thumbTravel, pointerX - INLINE_COMPOSITION.panelX - thumbWidth / 2)
      );
      updateCompositionScroll(desiredThumbOffset / Math.max(1, thumbTravel) * geometry.maxScroll);
    });
  }
  updateCompositionScroll(geometry.scrollOffset);


  const scrollComposition = (event) => {
    if (!sliderEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;
    updateCompositionScroll(cardScrollOffset + delta);
  };
  compositionViewport.addEventListener("wheel", scrollComposition, { passive: false });
  panelRect?.addEventListener("wheel", scrollComposition, { passive: false });
  if (panelProgress && sliderEnabled) {
    d3.select(panelProgress).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          panelProgress.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          updateCompositionScroll(compositionScrollAfterDrag({
            currentOffset: cardScrollOffset,
            deltaX: event.dx,
            maxScroll: geometry.maxScroll,
            thumbTravel,
          }));
        })
        .on("end", () => {
          panelProgress.style.cursor = "grab";
        })
    );
  }

}
