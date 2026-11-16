/**
 * 主画布 SVG 模板装配与增量刷新协调器：管理模板壳层挂载、顶栏/左栏/底栏几何排布与中心视图重绘。
 */
import { createRenderCoordinator } from './render_coordinator.js';
import { createCanvasShell } from '../design/canvas_shell.js';
import { DESIGN_VIEW_BOX } from '../layout/design_canvas.js';
import { compactTemplateHeader, arrangeTemplateTimeline, moveTemplateTimelineIcons } from '../design/template_chrome.js';

/** One ordered scene pipeline for first mount and updates; latest render wins. */
export function createCanvasRenderer({ surface, status, prepare, layout, layers, controls, interaction }) {
  const coordinator = createRenderCoordinator();
  const currentSvg = () => surface.mount()?.querySelector('svg.live-design-svg');
  async function render() {
    interaction.cancelResize();
    const requestedMode = surface.mode();
    status.start();
    return coordinator.run({
      prepare,
      commit(stage) {
        if (!stage || requestedMode !== surface.mode() || !surface.mount()) return;
        const svg = createCanvasShell(requestedMode);
        layout.applyFrame();
        surface.resetPanels();
        surface.mount().replaceChildren(svg);
        svg.removeAttribute('width'); svg.removeAttribute('height');
        svg.setAttribute('viewBox', DESIGN_VIEW_BOX);
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.classList.add('live-design-svg');
        compactTemplateHeader(svg, {layout: layout.header(), frameLeft: layout.left});
        scene(svg, {mount:true});
      },
      onError: status.error,
      onSettled: status.settled,
    });
  }
  function scene(svg, {mount=false, rebindControls=false}={}) {
    if (!mount) {
      if (surface.mode()==='hierarchy') {
        interaction.cancelTransition(svg);
        svg.querySelector('.dynamic-tree-viewport')?.remove();
        svg.querySelectorAll("clipPath[id^='dynamic-tree-'], clipPath[id^='inline-composition-'], [data-tree-fade-def]").forEach(node=>node.remove());
      }
    }
    layers.normalizeSelection(); layers.center(svg);
    if (mount || rebindControls) controls.bind(svg);
    controls.tabHover(svg); layers.summary(svg);
    if (mount) {
      controls.steps(svg); layers.axis(svg);
      arrangeTemplateTimeline(svg, {frameLeft:layout.timelineLeft,frameRight:layout.timelineRight,mapX:layout.timelineX});
      moveTemplateTimelineIcons(svg, {drop:layout.timelineDrop(),frameRight:layout.timelineRight});
      layers.setupDetails(svg);
    }
    layers.details(svg);
    if (!mount) {
      for (const method of ['__syncTimelineSelectionStyle','__moveTimelineSelection','__syncSpaceAwareExpansionControl','__syncHierarchyAnimationControl','__syncVirtualNodeVisibilityControl']) svg[method]?.();
      controls.steps(svg);
    }
    layers.changeMarks(svg); layers.yearStages(svg); layers.persistExpansion();
    if (mount) { controls.fold(svg); surface.setLive(svg); layers.warp(svg); layers.positionIframe(); }
  }
  function refresh(options={}) {
    if (coordinator.isPending()) return;
    interaction.cancelTransient();
    const svg=currentSvg();
    if (!svg) return render();
    scene(svg,options);
  }
  return {render,scene,refresh,dispose:coordinator.dispose,isPending:coordinator.isPending};
}
