/**
 * 层级节点内嵌编制展开卡片纯几何布局模块：定义书脊、官职竖条柱体、员额标签与职掌详情区的相对坐标与尺寸常量及排布算法。
 */
export const INLINE_DETAIL_BOUNDS = {
  left: 747.3 - 763.56,
  top: 160.96 - 196.11,
  bottom: 287.81 - 196.11,
};
export const INLINE_COMPOSITION = {
  spineX: 763.56,
  panelX: 786.04,
  barX: 794.72,
  panelY: 160.96,
  panelHeight: 126.85,
  barY: 169.5,
  barHeight: 110,
  barWidth: 32,
  barPitch: 40,
  titleFontSize: 13.2,
  quotaFontSize: 7.5,
  personFontSize: 8,
  pageXOffset: 37,
  pageWidth: 126,
  pageShift: 134,
  panelRightPadding: 12,
  maxPanelWidth: 330,
  trackY: 284.6,
};
export const INLINE_TITLE_POLYGON_BOUNDS = {
  x: 747.3,
  y: 160.96,
  width: 33.22,
  height: 126.85,
};

import { clampCompositionScroll } from './composition_scroll.js';
/** Pure card geometry: data and selection in, positions out. */
export function layoutInlineComposition({ entityId, staff: inputStaff, changedOfficials,
  expandedDetailId, inlineDetailOfficialId, scrollOffset: inputScrollOffset }) {
  // 一个有效官职实体只生成一根书脊；重复关系和无标题端点不占空槽。
  const automatic = changedOfficials.size > 0;
  const staff = inputStaff.filter((edge) => !automatic || (edge.deferredYear == null && changedOfficials.has(edge.official)));
  const selectedIndex = staff.findIndex(
    (edge) => entityId === expandedDetailId && edge.official === inlineDetailOfficialId
  );
  const barX = (index) => (
    INLINE_COMPOSITION.barX
    + index * INLINE_COMPOSITION.barPitch
    + (selectedIndex >= 0 && index > selectedIndex ? INLINE_COMPOSITION.pageShift : 0)
  );
  let contentRight = staff.length
    ? barX(staff.length - 1) + INLINE_COMPOSITION.barWidth
    : INLINE_COMPOSITION.panelX + 4;
  if (selectedIndex >= 0) {
    contentRight = Math.max(
      contentRight,
      barX(selectedIndex) + INLINE_COMPOSITION.pageXOffset + INLINE_COMPOSITION.pageWidth
    );
  }
  const totalContentWidth = contentRight + INLINE_COMPOSITION.panelRightPadding
    - INLINE_COMPOSITION.panelX;
  const panelWidth = automatic ? totalContentWidth : Math.min(totalContentWidth, INLINE_COMPOSITION.maxPanelWidth);
  const panelRight = INLINE_COMPOSITION.panelX + panelWidth;
  const maxScroll = Math.max(0, totalContentWidth - panelWidth);
  let scrollOffset = clampCompositionScroll(
    automatic ? 0 : inputScrollOffset,
    maxScroll
  );
  if (selectedIndex >= 0 && maxScroll > 0) {
    const selectedLeft = barX(selectedIndex) - INLINE_COMPOSITION.panelX;
    const selectedRight = barX(selectedIndex)
      + INLINE_COMPOSITION.pageXOffset
      + INLINE_COMPOSITION.pageWidth
      - INLINE_COMPOSITION.panelX;
    if (selectedLeft < scrollOffset) {
      scrollOffset = selectedLeft;
    } else if (selectedRight > scrollOffset + panelWidth) {
      scrollOffset = selectedRight - panelWidth;
    }
    scrollOffset = clampCompositionScroll(
      scrollOffset,
      maxScroll
    );
  }
  return {
    staff,
    selectedIndex,
    barX,
    panelRight,
    panelWidth,
    totalContentWidth,
    maxScroll,
    scrollOffset,
    left: INLINE_DETAIL_BOUNDS.left,
    right: panelRight - INLINE_COMPOSITION.spineX,
  };
}
