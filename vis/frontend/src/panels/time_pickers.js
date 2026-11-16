import { computed, nextTick } from 'vue';
import { hierarchyMonthOptions, hierarchyMonthEvents } from '../domain/hierarchy_months.js';
import { compareStageOptions, momentText } from '../domain/compare_moments.js';

/** Picker contents, positioning and focus; navigation actions remain in temporal navigation. */
export function createTimePickers({monthPicker,comparePicker,compareYearInput,getData,getHost,
  getYear,getStages,getMoment,stagesFor,stageContaining,yearMin,yearMax}) {
  const monthOptions = computed(() => monthPicker.value
    ? hierarchyMonthOptions(getData(), monthPicker.value.year) : []);
  const monthEventOptions = computed(() => monthPicker.value?.month
    ? hierarchyMonthEvents(getData(), monthPicker.value.year, monthPicker.value.month, monthPicker.value.leap) : []);

  const compareYear = computed(() => {
    const year = Number(String(compareYearInput.value).trim());
    return Number.isInteger(year) && year >= yearMin && year <= yearMax ? year : null;
  });
  const compareOptions = computed(() => {
    const year = compareYear.value;
    if (year == null || comparePicker.value == null) return [];
    return compareStageOptions(year, stagesFor(year));
  });
  const compareCurrentText = computed(() => {
    if (comparePicker.value == null) return "";
    const year = getYear();
    if (year == null) return "";
    const stages = getStages();
    if (!stages.length) return `${year}年`; // 无年内变化：年初即年末
    const moment = getMoment();
    const stage = moment == null ? null : stageContaining(stages, moment);
    return momentText(year, moment, stage?.label);
  });

  function openHierarchyMonthPicker(anchorElement) {
    const year = getYear();
    const host = getHost()?.getBoundingClientRect();
    const box = anchorElement?.getBoundingClientRect();
    if (year == null || !host || !box) return;
    closeComparePicker();
    monthPicker.value = {
      year, month: null, leap: false,
      left: Math.max(8, Math.min(host.width - 220, box.left - host.left)),
      top: box.bottom - host.top + 6,
    };
    nextTick(() => getHost()?.querySelector('.month-picker button')?.focus());
  }

  function openComparePicker(anchorElement) {
    monthPicker.value = null;
    const host = getHost()?.getBoundingClientRect();
    const box = anchorElement?.getBoundingClientRect();
    if (!host || !box) return;
    const year = getYear();
    if (!compareYearInput.value && year != null) compareYearInput.value = String(Math.min(yearMax, year + 1));
    comparePicker.value = {
      left: Math.max(8, Math.min(host.width - 220, box.left - host.left)),
      top: box.bottom - host.top + 6,
    };
    nextTick(() => {
      const input = getHost()?.querySelector(".compare-picker input");
      input?.focus();
      input?.select();
    });
  }

  function closeComparePicker() {
    comparePicker.value = null;
  }

  function dismissCanvasPickers(event) {
    if (comparePicker.value && !event.target?.closest?.(".intra-year-compare")) closeComparePicker();
    if (monthPicker.value && !event.target?.closest?.(".hierarchy-month-picker")) monthPicker.value = null;
  }
  return {monthOptions,monthEventOptions,compareYear,compareOptions,compareCurrentText,
    openHierarchyMonthPicker,openComparePicker,closeComparePicker,dismissCanvasPickers};
}
