import { t } from "../text/dict.js";
import { SOURCE_SIDEBAR_DEFAULT_WIDTH, sourceMainRight, DESIGN_VIEW_BOX } from "../layout/panel_layout.js";
import { ref, computed, toRaw, onMounted, onUnmounted, nextTick } from "vue";
import { createCanvasSurface } from "../stage/geometry.js";
import { createCanvasStore, createCanvasData } from "../state/canvas_state.js";
import { readCanvasRoute } from "../state/canvas_state.js";
import { createTimelineGeometry } from "../layout/timeline_layout.js";
import { createLeftPanelController } from "../panels/left_panel.js";
import { headerLayoutFor } from "../layout/hierarchy_motion.js";
import { canvasSlot, createCanvasShell, compactTemplateHeader, arrangeTemplateTimeline, moveTemplateTimelineIcons } from "../design/tokens.js";
import { createSettingsControls, createHeaderControls, renderUndoControl, arrangeCategoryPanel, bindCategoryControls } from "../panels/top_controls.js";
import { institutionGroupId, entityInstitutionGroup } from "../domain/hierarchy_model.js";
import { svgLocalBounds } from "../stage/geometry.js";
import { createCompositionModel } from "../domain/composition.js";
import { createInlineCompositionController } from "../views/composition/renderer.js";
import { createCompositionRenderer } from "../views/composition/renderer.js";
import { INLINE_TITLE_POLYGON_BOUNDS } from "../layout/composition_layout.js";
import { appendSelectedNodeFrame, appendObservedNodeFrame } from "../views/hierarchy/renderer.js";

/**
 * 主画布组件 `BureaucracyCanvas` 的外部 Props 定义与对外自定义事件名契约。
 */

export const CANVAS_PROPS = {
  data: { type: Object, required: true },
  dataVersion: { type: String, default: "" },
  draftVersion: { type: String, default: "" },
  modelResult: { type: Object, default: null },
  initialState: { type: Object, default: null },
  sourcePanelWidth: { type: Number, default: SOURCE_SIDEBAR_DEFAULT_WIDTH },
  sourcePanelOpen: { type: Boolean, default: false },
  revisionPanelActive: { type: Boolean, default: false },
  editMode: { type: Boolean, default: false },
  // 修订工作区锁定或忙碌时，时间线记载的行内编辑只读
  timepointEditLocked: { type: Boolean, default: false },
  hierarchyReparentEnabled: { type: Boolean, default: false },
  hierarchyReparentProposal: { type: Object, default: null },
  globalUndoAvailable: { type: Boolean, default: false },
  fixedViewMode: { type: String, default: "" },
};
export const CANVAS_EVENTS = ["state-change", "selection-change", "detail-entity-change", "global-undo", "hierarchy-reparent", "hierarchy-drag-state", "left-settings-layout", "source-reference", "ready-change", "model-context", "relation-entity-ids", "details-request", "event-focus-change", "timepoint-edit", "inspect-issue", "timeline-agent-context"];

/**
 * 主画布基础设施装配模块：初始化画布响应式状态仓库、索引快照缓存、URL 路由同步与基础舞台表面。
 */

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
  selection: {active: timelineSelectionActive, range: selectedRange, moment: intraYearMoment, mode: viewMode, hideUndated: canvasStore.hideUndatedNodes},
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

/** Own browser listeners and async mount cancellation; features own their cleanup. */
export function useCanvasLifecycle({ fonts, attached, render, initialize, afterPaint, listeners=[], disposers=[] }) {
  let disposed=false;
  onMounted(async () => {
    initialize();
    for (const [target,event,listener] of listeners) target.addEventListener(event,listener);
    const loading=fonts();
    let mountedWithFallback=false;
    void loading.settled.then(result=>{
      if (!disposed && mountedWithFallback && result.changed && attached()) render();
    });
    const status=await loading.firstPaint;
    if(disposed)return;
    mountedWithFallback=status.timedOut;
    const rendered=await render();
    if(disposed || rendered?.status==='disposed' || !attached())return;
    await nextTick();
    if(!disposed && attached())afterPaint();
  });
  onUnmounted(()=>{
    disposed=true;
    for (const [target,event,listener] of listeners) target.removeEventListener(event,listener);
    for (const dispose of disposers) dispose();
  });
}

/**
 * 画布交互控件协调模块：绑定顶栏紧凑标签、左栏分类/设置开关及全局导航撤回按钮。
 */

/** Top navigation and left settings share explicit selection, expansion and action ports. */
export function createCanvasControls({ view, selection, settings, expansion, pan,
  getOpenRuns, getEntity, categoryFocus, headerLayout, sidebarGeometry, settingsGeometry,
  navigation, sidebar, actions, undo, reducedMotion }) {
  function activateHeaderView(mode) {
    if (view.locked.value) return;
    if (mode === 'evolution') { navigation.enterInstitutionEvolution(); return; }
    if (mode === 'hierarchy' && view.institutionEvolutionActive.value) { navigation.leaveInstitutionEvolution(); return; }
    if (mode === 'composition') { navigation.enterComposition(navigation.compositionEntity()); return; }
    if (view.mode.value === 'evolution') navigation.openHierarchy({ reason: 'top-entry' });
    else if (view.compositionFocusId.value != null) {
      const focus = getEntity(view.compositionFocusId.value);
      if (focus) { selection.id.value = focus.id; navigation.focusHierarchy(focus, true, { expandSelf: true }); }
    }
    view.mode.value = 'hierarchy';
  }
  function selectCategory(category) {
    expansion.pendingYearExpansion = null; actions.resetDetailScroll();
    expansion.collapsedHierarchyIds.clear(); expansion.expandedHierarchyPath = []; expansion.lastExpandedHierarchyId = null;
    pan.x = 0; pan.y = 0;
    selection.category.value = category; selection.id.value = null;
    selection.expandedDetail.value = null; selection.inlineOfficial.value = null;
    const focus = categoryFocus(category);
    expansion.lastExpandedInstitutionGroupId = focus ? institutionGroupId(category, entityInstitutionGroup(focus, category)) : null;
    expansion.expandedInstitutionGroupIds = expansion.lastExpandedInstitutionGroupId ? [expansion.lastExpandedInstitutionGroupId] : [];
    actions.refresh({ rebindControls: true });
  }
  function toggleVirtualNodeVisibility() {
    settings.virtual.value = !settings.virtual.value; pan.focusId = selection.id.value; actions.refresh();
  }
  function toggleUndatedNodeVisibility() {
    if (!settings.undated) return;
    settings.undated.value = !settings.undated.value; pan.focusId = selection.id.value; actions.refresh();
  }
  const settingsControls = createSettingsControls({
    getLayout: headerLayout,
    getState: () => ({ mode: view.mode.value, collapse: settings.collapse.value, animation: settings.animation.value,
      virtual: settings.virtual.value, undated: Boolean(settings.undated?.value), reducedMotion: reducedMotion() }),
    geometry: settingsGeometry,
    actions: { toggle(kind, svg) {
      if (kind === 'virtual') return toggleVirtualNodeVisibility();
      if (kind === 'undated') return toggleUndatedNodeVisibility();
      if (kind === 'collapse') {
        settings.collapse.value = !settings.collapse.value; getOpenRuns().clear(); pan.x = 0; pan.y = 0; actions.refresh();
      } else if (kind === 'animation' && !reducedMotion()) {
        settings.animation.value = !settings.animation.value;
        if (!settings.animation.value) { actions.cancelAnimation(svg); actions.refresh(); }
      }
    } },
  });
  const headerControls = createHeaderControls({
    getLayout: headerLayout,
    getState: () => {
      const target = view.institutionEvolutionActive.value ? navigation.evolutionTarget() : null;
      const entry = navigation.entryEntity ? navigation.entryEntity() : getEntity(selection.id.value);
      return { mode: view.mode.value, institutionEvolutionActive: view.institutionEvolutionActive.value, locked: view.locked.value,
        officialSelected: entry?.type === '官职',
        returnYear: navigation.returnYear(), compositionTitle: navigation.compositionEntity()?.title,
        evolutionTip: target?.year != null ? t('host.hierarchy.locate', {year:target.year,title:getEntity(target.entityId)?.title}) : null };
    },
    actions: { activateView: activateHeaderView }, measureLabel: element => { try { return svgLocalBounds(element); } catch { return null; } },
  });
  function ensureGlobalUndoControl(svg) { renderUndoControl(svg, { layout: headerLayout(), available: undo.available, onUndo: undo.run }); }
  function arrangeLeftPanel(svg) { arrangeCategoryPanel(svg, sidebarGeometry()); }
  function renderLeftPanelSummary(svg) {
    if (!['hierarchy', 'composition'].includes(view.mode.value)) return;
    arrangeLeftPanel(svg); svg.querySelector('.left-panel-summary')?.remove();
    sidebar.renderCategoryFold(svg); sidebar.renderSettings(svg);
  }
  function bindTemplateControls(svg) {
    svg.querySelectorAll('.view-mode-hit-area').forEach(element => element.remove());
    headerControls.ensureEvolutionViewControl(svg); ensureGlobalUndoControl(svg);
    settingsControls.bindVirtualNodeVisibilityControl(svg);
    settingsControls.bindUndatedNodeVisibilityControl(svg);
    svg.querySelector('.timetree-view-control')?.remove(); svg.querySelector('.comparison-view-control')?.remove();
    headerControls.styleCompactViewTabs(svg); headerControls.bindViewLabels(svg);
    bindCategoryControls(svg, { selectedCategory: sidebar.selectedCategory(),
      interactive: view.mode.value === 'hierarchy' && !view.institutionEvolutionActive.value, onSelect: selectCategory,
      categoryBadges: sidebar.categoryBadges?.() ?? null });
    settingsControls.bindSpaceAwareExpansionControl(svg); settingsControls.bindHierarchyAnimationControl(svg);
  }
  return { ...headerControls, ...settingsControls, activateHeaderView, selectCategory, toggleVirtualNodeVisibility,
    ensureGlobalUndoControl, arrangeLeftPanel, renderLeftPanelSummary, bindTemplateControls };
}

/**
 * 编制视图特性装配模块：整合共享编制领域模型、层级内嵌编制卡控制器与独立编制视图渲染器。
 */

/** Composition feature assembly: shared model, inline card, and standalone renderer. */
export function createCanvasComposition({data,selection,step,geometry,presentation,actions}) {
  const getData=()=>toRaw(data.get());
  const model=createCompositionModel({getData,getIndex:data.index,getSnapshot:data.snapshot,
    getStepReveal:()=>step.reveal.value,getObservedEntityId:step.observedId});
  const inline=createInlineCompositionController({model,getData,getIndex:data.index,getSnapshot:data.snapshot,
    getSelection:()=>({expandedDetailId:selection.expanded.value,inlineDetailOfficialId:selection.official.value,
      jumpHighlightOfficialId:selection.highlight.value,jumpHighlightStartedAt:selection.highlightStart(),
      jumpHighlightPulseMs:selection.pulseMs,reparentChildId:selection.reparentChild()}),
    actions:{
      selectOfficial(entityId,officialId,isSelected){
        selection.expanded.value=entityId;selection.official.value=isSelected?null:officialId;
        selection.id.value=isSelected?entityId:officialId;actions.resetScroll();selection.field.value='duty';actions.refresh();
      },
      closeCard(entityId){
        step.clearBase();
        if(step.reveal.value)step.reveal.value={...step.reveal.value,
          closedCompositionIds:[...new Set([...(step.reveal.value.closedCompositionIds||[]),entityId])]};
        selection.expanded.value=null;selection.official.value=null;actions.refresh();
      },
    },
    presentation:{...presentation,decorateCard(card,label,entity,nodeData){
      if(nodeData?.isGhost && label?.parentElement)presentation.ghost(label.parentElement,INLINE_TITLE_POLYGON_BOUNDS,nodeData);
      if(!nodeData?.isGhost && entity.id===selection.id.value)appendSelectedNodeFrame(card,INLINE_TITLE_POLYGON_BOUNDS,label);
      if(entity.id===step.observedId() || (!nodeData?.isGhost && step.isRenamed(entity.id)))appendObservedNodeFrame(card,INLINE_TITLE_POLYGON_BOUNDS);
      else {
        const mark=step.marks().get(entity.id)||(model.stepCompositionOfficials(entity.id).size?'编制变化':null);
        if(mark)presentation.stepFrame(card,INLINE_TITLE_POLYGON_BOUNDS,mark);
      }
      if(!nodeData?.isGhost)presentation.possible(card,entity.id,label);
    }},
  });
  const renderer=createCompositionRenderer({getSelectedId:()=>selection.id.value,getFocus:selection.focus,
    getIndex:data.index,childrenFor:data.children,staffFor:data.staff,getBounds:geometry.bounds,
    actions:{selectEntity:actions.selectEntity,showHover:actions.showHover,
      scheduleHideHover:actions.scheduleHideHover,hideHover:actions.hideHover}});
  return {model,inline,...renderer};
}

/**
 * Owns asynchronous preparation and the synchronous commit of one render.
 * Superseded work may finish, but cannot mutate the view or its loading/error
 * state. This does not abort preparation: each promise remains observed.
 */
export function createRenderCoordinator() {
  let generation = 0;
  let pending = false;
  let disposed = false;

  const current = token => !disposed && token === generation;
  const skipped = () => ({ status: disposed ? 'disposed' : 'superseded' });

  // Error reporting is itself application code. A failing reporter must not
  // turn an already handled render failure into an unhandled rejection.
  function report(token, onError, error) {
    if (!current(token)) return;
    try { onError?.(error); } catch { /* The run still returns failed. */ }
  }

  async function run({ prepare, commit, onError, onSettled }) {
    if (disposed) return { status: 'disposed' };
    const token = ++generation;
    pending = true;
    let status = 'committed';
    try {
      const value = await prepare();
      if (!current(token)) return skipped();
      // isPending describes preparation, not commit or notification callbacks.
      pending = false;
      commit(value);
    } catch (error) {
      if (!current(token)) return skipped();
      pending = false;
      status = 'failed';
      report(token, onError, error);
    }

    // commit/onError may synchronously start another run. Never settle that
    // newer render from an older callback or clear its preparation flag.
    if (current(token)) {
      try { onSettled?.(); }
      catch (error) {
        status = 'failed';
        report(token, onError, error);
      }
    }
    return { status };
  }

  function invalidate() {
    generation += 1;
    pending = false;
  }

  function dispose() {
    disposed = true;
    invalidate();
  }

  return { run, invalidate, dispose, isPending: () => pending };
}

/**
 * 主画布 SVG 模板装配与增量刷新协调器：管理模板壳层挂载、顶栏/左栏/底栏几何排布与中心视图重绘。
 */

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
    layers.changeMarks(svg); layers.queryHistogram?.(svg); layers.yearStages(svg); layers.persistExpansion();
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
