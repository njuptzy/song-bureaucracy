import { hierarchyAnimationShouldRun } from '../../layout/hierarchy_animation.js';
import { captureHierarchyFrame } from './transition.js';
import { buildSnapshotTransition, resolveTransitionSelection } from '../../domain/transition_model.js';

/** Commits one timeline selection and coordinates its single render/transition. */
export function createTimelineCommit({selection, focus, display, pan, yearMin, yearMax,
  getSvg, reducedMotion, getData, getChangeIndex, getEntity, yearSnapshot,
  expandAllChangedBranches, focusHierarchyContext, refreshTemplate, updateDetails, playHierarchyTransition}) {
  const {selectedRange,pendingRange,monthPicker,intraYearMoment,timelineSelectionActive,selectedId} = selection;
  const {evolutionEntryContext,hierarchyReturnNotice,focusedTransition,changeTrackEntityId} = focus;
  const {viewMode,stepReveal,institutionEvolutionActive,hierarchyAnimationEnabled,isEvolutionCanvasMode} = display;
  function commitTimelineRange(nextRange, { focusedChange = null, beforeRender = null } = {}) {
    const normalized = [
      Math.max(yearMin, Math.min(yearMax, Math.round(nextRange[0]))),
      Math.max(yearMin, Math.min(yearMax, Math.round(nextRange[1] ?? nextRange[0]))),
    ].sort((a, b) => a - b);
    const oldRange = [...selectedRange.value];
    const oldYear = oldRange[0];
    const nextYear = normalized[0];
    if (monthPicker.value && (normalized[0] !== normalized[1] || monthPicker.value.year !== nextYear)) monthPicker.value = null;
    if (intraYearMoment.value != null
      && (normalized[0] !== normalized[1] || Math.floor(intraYearMoment.value) !== nextYear)) {
      intraYearMoment.value = null;
    }
    pendingRange.value = [...normalized];
    timelineSelectionActive.value = true;
    if (isEvolutionCanvasMode() && evolutionEntryContext.value) {
      evolutionEntryContext.value = {
        ...evolutionEntryContext.value,
        currentYear: nextYear,
      };
    }
    hierarchyReturnNotice.value = null;
    if (oldRange[0] === normalized[0] && oldRange[1] === normalized[1]) {
      focusedTransition.value = focusedChange;
      if (viewMode.value === "hierarchy" && !stepReveal.value && !institutionEvolutionActive.value) {
        expandAllChangedBranches(nextYear);
        beforeRender?.();
        refreshTemplate();
        return;
      }
      const svg = getSvg();
      if (svg) updateDetails(svg);
      return;
    }

    const svg = getSvg();
    const animateHierarchy = hierarchyAnimationShouldRun({
      enabled: hierarchyAnimationEnabled.value,
      viewMode: viewMode.value,
      hasSvg: Boolean(svg),
      reduceMotion: reducedMotion(),
    });
    const oldFrame = animateHierarchy
      ? captureHierarchyFrame(svg, { cloneNodes: true })
      : null;
    const fromSnapshot = yearSnapshot(oldYear);
    const toSnapshot = yearSnapshot(nextYear);
    const currentEntityId = selectedId.value;
    const changes = buildSnapshotTransition({
      data: getData(),
      index: getChangeIndex(),
      fromSnapshot,
      toSnapshot,
      fromYear: oldYear,
      toYear: nextYear,
      focusEntityId: currentEntityId,
    });
    const selection = resolveTransitionSelection({
      changes,
      currentEntityId,
      targetSnapshot: toSnapshot,
      fromYear: oldYear,
      toYear: nextYear,
    });

    selectedRange.value = [...normalized];
    focusedTransition.value = focusedChange || selection.change;
    if (selection.entityId != null) selectedId.value = selection.entityId;
    // 步进揭示自有展开规则（beforeRender 里会清空重算），此处只管普通的年份切换：
    // 不论“展开”（错位分行）开关如何，切换年份都展开所有含当年变化的分支。
    const autoExpanded = viewMode.value === "hierarchy"
      && !stepReveal.value
      && !institutionEvolutionActive.value
      && expandAllChangedBranches(nextYear);
    if (selection.reason === "one-to-one-evolution") {
      if (changeTrackEntityId.value != null) changeTrackEntityId.value = selection.entityId;
      const target = getEntity(selection.entityId);
      // 自动展开已把选中机构计入关注度，不再用单路径覆盖它。
      if (target?.type === "机构" && !autoExpanded) focusHierarchyContext(target, true);
    } else if (selection.reason === "context-only" && currentEntityId != null) {
      changeTrackEntityId.value = currentEntityId;
    }
    // 调用方要在同一次重绘里做的调整（如步进揭示），放在重绘与层级动画之前，避免二次重绘打断动画。
    beforeRender?.();
    if (oldFrame && svg) {
      pan.transitionOverride = { x: pan.x, y: pan.y };
      try {
        refreshTemplate();
      } finally {
        pan.transitionOverride = null;
      }
    } else {
      refreshTemplate();
    }
    if (oldFrame && svg) playHierarchyTransition(svg, oldFrame, changes);
  }
  return {commitTimelineRange};
}
