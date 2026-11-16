import { momentText } from '../../domain/compare_moments.js';

/** Explicit year/month navigation; preserves full-year and fine-step semantics. */
export function createTemporalNavigation({selection, monthPicker, compare, getYear, getCanvasYear,
  getStages, stagesFor, getMoment, stageContaining, getChangeTimeline, getRevealBase,
  yearMin, yearMax, actions}) {
  function stepHierarchyStage(step) {
    const year = getYear();
    if (year == null || selection.mode.value !== "hierarchy") return false;
    const stages = getStages();
    if (stages.length) {
      const index = stages.indexOf(stageContaining(stages, getMoment() ?? Infinity));
      const target = index + step;
      if (target >= 0 && target < stages.length) {
        selectIntraYearStage(stages[target].moment, target === stages.length - 1);
        return true;
      }
    }
    if (step > 0 && year < yearMax) {
      const reveal = actions.prepareReveal();
      const nextStages = stagesFor(year + 1);
      selection.moment.value = nextStages.length ? nextStages[0].moment : null;
      actions.commitRange([year + 1, year + 1], { beforeRender: reveal });
      actions.prefetch(year + 1);
      return true;
    }
    return false;
  }

  function selectHierarchyMonth(option) {
    if (monthPicker.value?.year !== getYear() || selection.mode.value !== "hierarchy") return;
    if (getRevealBase()) actions.restoreExpansion(getRevealBase());
    actions.settleReveal();
    selection.navigation.value = null;
    selection.moment.value = option.moment;
    monthPicker.value.month = option.month ?? null;
    monthPicker.value.leap = Boolean(option.leap);
    actions.refresh();
  }

  function compareToMoment(option) {
    const year = compare.year;
    if (year == null || selection.mode.value !== "hierarchy") return;
    const target = option.key === "year" ? `${year}年` : momentText(year, option.moment, option.label);
    const reveal = actions.prepareReveal(`较${compare.currentText}（比较至${target}）`);
    compare.close();
    if (getYear() === year) {
      selection.moment.value = option.moment;
      reveal();
      actions.refresh();
      return;
    }
    selection.moment.value = option.moment;
    actions.commitRange([year, year], { beforeRender: reveal });
    actions.prefetch(year);
  }

  function stepHierarchyYear(step) {
    if (stepWholeYear(step)) return true;
    if (stepHierarchyStage(step)) return true;
    const year = getCanvasYear();
    const [start, end] = selection.active.value ? selection.range.value : [year, year];
    if ((step < 0 && start <= yearMin) || (step > 0 && end >= yearMax)) return false;
    const reveal = actions.prepareReveal();
    actions.commitRange([start + step, end + step], { beforeRender: reveal });
    if (start === end) actions.prefetch(start + step);
    return true;
  }

  function stepWholeYear(step) {
    const year = getYear();
    if (year == null || selection.mode.value !== "hierarchy" || !getChangeTimeline()) return false;
    const nextYear = year + step;
    if (nextYear < yearMin || nextYear > yearMax) return false;
    if (getRevealBase()) actions.restoreExpansion(getRevealBase());
    actions.settleReveal();
    selection.navigation.value = null;
    selection.moment.value = null;
    actions.commitRange([nextYear, nextYear], { beforeRender: () => actions.expandYear(nextYear) });
    actions.prefetch(nextYear);
    return true;
  }

  function selectIntraYearStage(moment, isLast) {
    const reveal = actions.prepareReveal();
    // 最后一段与年末截面相同，统一记为年末，避免同一画面两种状态。
    selection.moment.value = isLast ? null : moment;
    reveal();
    actions.refresh();
  }
  return { stepHierarchyStage, selectHierarchyMonth, compareToMoment, stepHierarchyYear,
    stepWholeYear, selectIntraYearStage };
}
