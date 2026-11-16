import { ref, shallowRef, computed } from 'vue';
import { sourceSidebarBounds } from '../layout/source_sidebar_layout.js';

/** Element handles and HTML-layer geometry share the design stage lifetime. */
export function createCanvasSurface(getSidebar) {
const designStageRef = ref(null);
const liveSvgRoot = shallowRef(null);
const searchBounds = shallowRef(null);
const timelineHtmlMountRef = ref(null);
const detailPanelRef = ref(null);
const detailBounds = shallowRef(null);
const detailSections = shallowRef([]);
const detailScroll = ref(0);
const detailScrollKey = ref(0);
const sourceSidebarStyle = computed(() => {
  const { x, y, width, height } = sourceSidebarBounds(!getSidebar().open, false, getSidebar().width);
  return { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` };
});
const reparentDragLabel = ref("");
const reparentDragStyle = ref({});
const hostRef = ref(null);
const svgMountRef = ref(null);
const loading = ref(true);
const error = ref("");
const panelSurface = computed(() => ({
  searchBounds: searchBounds.value, detailBounds: detailBounds.value, sections: detailSections.value,
  scrollOffset: detailScroll.value, scrollKey: detailScrollKey.value, svgRoot: liveSvgRoot.value,
  sourceStyle: sourceSidebarStyle.value,
}));
const bindTimelinePanel = element => { timelineHtmlMountRef.value = element; };
const bindDetailPanel = component => { detailPanelRef.value = component; };
return { panelSurface, bindTimelinePanel, bindDetailPanel, designStageRef, liveSvgRoot, searchBounds, timelineHtmlMountRef, detailPanelRef, detailBounds, detailSections, detailScroll, detailScrollKey, sourceSidebarStyle, reparentDragLabel, reparentDragStyle, hostRef, svgMountRef, loading, error };
}
