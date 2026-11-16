import { focusFacts, focusLineage, diffFocusFacts } from './intra_year_stages.js';
import { YEAR_END_FRACTION } from './snapshot.js';

/** Resolves comparison intervals and facts, without changing the displayed time. */
export function createTemporalFocus({getData, getSnapshot, getNavigationStep, getStages,
  getObservedId, getMoment, getYear, getMode, yearSnapshot, yearMin}) {
  function stageContaining(stages, moment) {
    let found = null;
    for (const stage of stages) if (stage.moment <= moment) found = stage;
    return found;
  }

  function hasFocusChanges(changes) {
    return Boolean(changes) && Object.values(changes).some((list) => list.length);
  }

  function observedFactsAt(snapshot, entityId) {
    return focusFacts(snapshot, entityId, focusLineage(getData(), entityId));
  }

  function essentialStepChanges(changes) {
    return changes;
  }

  function stageInterval(stages, stage, year) {
    const index = stages.indexOf(stage);
    const from = index > 0 ? stages[index - 1].moment : year - 1 + YEAR_END_FRACTION;
    return { fromMoment: from, toMoment: getSnapshot()?.moment ?? stage.moment };
  }

  function currentStageChangeInfo() {
    const step = getNavigationStep();
    const stages = getStages();
    if (step?.entityId === getObservedId() && step.moment === getMoment()) {
      const stage = stages.find((item) => item.moment === step.moment);
      return {
        changes: step.changes, prefix: `${step.year}年${step.label} · 较上一时刻`,
        ...(stage ? stageInterval(stages, stage, step.year) : {}),
      };
    }
    const stage = stageContaining(stages, getMoment() ?? Infinity);
    return stage?.changes
      ? {
        changes: essentialStepChanges(stage.changes), prefix: stage.isYearStart ? "较上年末" : "较上一段",
        ...stageInterval(stages, stage, getYear()),
      }
      : null;
  }

  function currentStepChangeInfo() {
    const entityId = getObservedId();
    const year = getYear();
    if (entityId == null || year == null || getMode() !== "hierarchy") return null;
    const stageInfo = currentStageChangeInfo();
    if (stageInfo) return stageInfo;
    if (year <= yearMin) return null;
    return {
      changes: essentialStepChanges(
        diffFocusFacts(observedFactsAt(yearSnapshot(year - 1), entityId), observedFactsAt(yearSnapshot(year), entityId)),
      ),
      prefix: "较上一年",
      fromMoment: year - 1 + YEAR_END_FRACTION,
      toMoment: year + YEAR_END_FRACTION,
    };
  }
  return { stageContaining, hasFocusChanges, observedFactsAt, essentialStepChanges,
    stageInterval, currentStageChangeInfo, currentStepChangeInfo };
}
