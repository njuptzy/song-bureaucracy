/**
 * 主画布基础设施装配模块：初始化画布响应式状态仓库、索引快照缓存、URL 路由同步与基础舞台表面。
 */
import { ref, computed, toRaw } from 'vue';
import { createCanvasSurface } from '../stage/canvas_surface.js';
import { createCanvasStore } from '../state/canvas_store.js';
import { createCanvasData } from '../state/canvas_data.js';
import { readCanvasRoute } from '../state/route.js';
import { createTimelineGeometry } from '../layout/timeline_geometry.js';
import { createLeftPanelController } from '../panels/left_panel_controller.js';
import { headerLayoutFor } from '../layout/hierarchy_animation.js';
import { canvasSlot } from '../design/canvas_shell.js';
import { sourceMainRight } from '../layout/source_sidebar_layout.js';

/** Stable per-canvas resources. No view controller is constructed or read here. */
export function createCanvasFoundation({props, emit, observedEntityId, renderTemplate}) {
const initialState = props.initialState || {};
const canvasStore = createCanvasStore(initialState);
const { timelineSelectionActive, selectedRange, intraYearMoment, hierarchySelectedLink } = canvasStore;
const surface = createCanvasSurface(() => ({open:props.sourcePanelOpen,width:props.sourcePanelWidth}));
const { designStageRef, searchBounds } = surface;
const VIEW_MODES = ["hierarchy", "composition"];
const viewMode = ref(VIEW_MODES.includes(props.fixedViewMode)
  ? props.fixedViewMode
  : ['institution-evolution', 'sansi'].includes(readCanvasRoute().view)
    ? "hierarchy"
    : VIEW_MODES.includes(initialState.viewMode)
      ? initialState.viewMode
      : "hierarchy");
const viewModeLocked = computed(() => VIEW_MODES.includes(props.fixedViewMode));
const headerLayout = () => headerLayoutFor(viewMode.value);
const contentShift = () => headerLayout().contentShift || 0;
const timelineAbsent = () => viewMode.value === "hierarchy" && hierarchySelectedLink.value != null;
const YEAR_MIN = props.data.meta?.yearMin ?? 960;
const YEAR_MAX = props.data.meta?.yearMax ?? 1279;
const TIMELINE_SCALE_END = YEAR_MAX + 1;
const dataModel = createCanvasData({
  getData: () => toRaw(props.data),
  selection: {active: timelineSelectionActive, range: selectedRange, moment: intraYearMoment, mode: viewMode},
  getObservedId: () => observedEntityId(), yearMin: YEAR_MIN,
});
const timelineGeometry = createTimelineGeometry({yearMin:YEAR_MIN,scaleEnd:TIMELINE_SCALE_END});
function position(element) {
 const match = /translate\(([-.\d]+)[ ,]([-.\d]+)/.exec(element.getAttribute('transform') || '');
 return match ? {x:Number(match[1]),y:Number(match[2])} : null;
}
const leftPanel = createLeftPanelController({
  viewMode, headerLayout, timelineAbsent, designStageRef, searchBounds,
  renderTemplate: () => renderTemplate(),
  onSettingsLayout: layout => emit("left-settings-layout", layout),
  categoryHeading: svg => canvasSlot(svg, 'category-heading'),
  position,
});
const { mainAreaLeft } = leftPanel.geometry;
const TREE_AREA_BOTTOM_COMPACT = 895;
const compositionContentBounds = () => {
  const x = mainAreaLeft() + 3.48;
  // 下界随时间轴控件下移而下延到 TREE_AREA_BOTTOM_COMPACT
  return { x, y: 147.58 - 59, width: sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth) - x, height: TREE_AREA_BOTTOM_COMPACT - (147.58 - 59) };
};
return { VIEW_MODES, initialState, canvasStore, surface, viewMode, viewModeLocked, headerLayout,contentShift,
 timelineAbsent,YEAR_MIN,YEAR_MAX,TIMELINE_SCALE_END,dataModel,timelineGeometry,leftPanel,compositionContentBounds };
}
