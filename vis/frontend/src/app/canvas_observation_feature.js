/**
 * 节点观察与历年变化分析装配模块：连接后台变化计算 Worker、观察态控制器与年内编制变动标记。
 */
import { createObservationController } from '../views/hierarchy/observation_controller.js';
import { createObservedChanges } from '../domain/observed_changes.js';
import { createCanvasChangeAnalysis } from './canvas_change_analysis.js';
import { summaryFromYearChanges, staffMarksForChange, nodeChangeEvidence } from '../domain/observation_summary.js';
import { changeSummaryForEntity } from '../domain/transition_model.js';
import { YEAR_END_FRACTION } from '../domain/snapshot.js';

/** Owns observation identity, group caches and worker lifecycle.
 * Navigation and rendering are lazy action ports; construction starts no work. */
export function createCanvasObservationFeature({ data, observation, selection, hierarchy, steps, actions, yearMin, yearMax }) {
  const controller = createObservationController({ observation, selection,
    getSnapshot: data.snapshot,
    actions: { settleStep: () => steps().settle(), focusGroup, revealGhost: () => steps().revealGhost(), refresh: actions.refresh },
  });
  const observed = createObservedChanges({ getData: data.get, getTimeline: () => analysis.state.timeline,
    getIndex: () => ({ entities: data.index().entityMap, seats: data.index().seatEntityIds, collectives: data.index().collectiveEntityIds }),
    getObservation: () => ({ group: observation.group.value, entityId: controller.entityId() }),
    categoryOf: hierarchy.categoryOf, yearMin,
  });
  const analysis = createCanvasChangeAnalysis({ yearMin, yearMax,
    onReset: observed.reset, onFocusReady: actions.updateIndicators, onProgress: actions.renderMarks,
    onReady: timelineReady, onError: actions.onError,
  });
  function focusGroup(node) {
    observation.group.value = { id: node.id, title: node.title, rule: observed.ruleFor(node), changes: null };
  }
  function timelineReady() {
    observed.cache.clear();
    const pending = hierarchy.expansion.pendingYearExpansion;
    if (pending === data.year() && pending != null && selection.mode.value === 'hierarchy'
      && !steps().reveal.value && !selection.institutionEvolutionActive.value) hierarchy.expandYear(pending);
    hierarchy.expansion.pendingYearExpansion = null;
    if (actions.getSvg()) actions.refresh();
  }
  function entitySummary(entityId, year) {
    if (entityId === controller.entityId()) {
      return analysis.query(entityId, data.moment() ?? year + YEAR_END_FRACTION, data.get());
    }
    return analysis.state.timeline
      ? summaryFromYearChanges(analysis.state.timeline.get(entityId), year)
      : changeSummaryForEntity(data.index().structuralChangeIndex, entityId, year);
  }
  function staffMarks(orgId) {
    const step = steps();
    return staffMarksForChange(orgId, { info: step.reveal.value || step.currentInfo(), observedId: controller.entityId(),
      staffEdges: data.snapshot()?.staffEdges, describeStaffChange: data.describeStaffChange, titleOf: data.titleOf });
  }
  return { controller, analysis, observed, focusGroup, timelineReady, entitySummary, staffMarks,
    evidence: (entityId, year) => nodeChangeEvidence(data.index().structuralChangeIndex, entityId, year),
    subject: observed.subject, start: analysis.start, schedule: analysis.schedule,
    dispose() { controller.dispose(); analysis.dispose(); },
  };
}
