/**
 * 画布时间轴关联图层门面模块：统一封装年份主标题、年内阶段条、时间轴刷选器与历年变化标记的更新入口。
 */
import { drawTimelineChangeMarks } from './timeline_change_marks.js';
import { drawSelectedYearHeader } from './year_header.js';
import { drawIntraYearStages } from './intra_year_controls.js';
import { drawNodeChangeCard, drawNodeChangeCaption } from './node_change_renderer.js';
import { bindTimelineRange as bindTimelineAxis } from './timeline_axis.js';
import { formatTimelineSelectionHeader } from '../domain/timeline_data.js';
import { hierarchyMonthLabel } from '../domain/hierarchy_months.js';
import { primaryChangeKind } from '../domain/node_change_marks.js';

const NODE_CHANGE_MARKS_VISIBLE = false;
const NODE_CHANGE_LEGEND = [
  ["appear", "新设"],
  ["disappear", "撤销"],
  ["reparent", "改隶"],
  ["childAdded", "下级增"],
  ["childRemoved", "下级减"],
];
const NODE_CHANGE_GROUP_LEGEND = [
  ["appear", "出现"],
  ["disappear", "消失"],
  ["childAdded", "成员增"],
  ["childRemoved", "成员减"],
];

/** Adapts current time and observation state to the independent SVG layer renderers. */
export function createTimelineLayers({getData,getIndex,selection,observation,calendar,geometry,actions}) {
  const {viewMode,timelineSelectionActive,pendingRange,selectedRange,pinnedNodeChange,
    stepReveal,stepDetailsOpen,monthPicker,comparePicker}=selection;
  const {nodeChangeSubject,currentIntraYearStages,currentStageChangeInfo,singleSelectedYear,
    stageContaining,activeIntraYearMoment,observedEntityId,nodeChangeEvidence,nodeChangeLines,
    titleOf,intraYearChangeText}=observation;
  const {yearMin:YEAR_MIN,yearMax:YEAR_MAX,scaleEnd:TIMELINE_SCALE_END,institutionEvolutionActive,evolutionYearRange}=calendar;
  const {scale:yearScale,headerLayout,selectedRangeLabel}=geometry;
  const {commitTimelineRange,openHierarchyMonthPicker,openComparePicker,closeComparePicker,selectIntraYearStage}=actions;
  function renderNodeChangeCard(layer, subject, change, { pinned }) {
    let model = null;
    if (change) {
      const header = formatTimelineSelectionHeader({ selectionActive: true,
        range: [change.year, change.year], rangeLabel: `${change.year}年`,
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns });
      // Group evidence comes from an actual changed member; the group has no independent source.
      const source = subject.isGroup
        ? [...(change.childrenAdded || []), ...(change.childrenRemoved || [])]
          .map(id => ({ id, text: nodeChangeEvidence(id, change.year) })).find(item => item.text)
        : { id: subject.entityId, text: nodeChangeEvidence(subject.entityId, change.year) };
      model = { kind: primaryChangeKind(change), markerX: yearScale(change.year),
        heading: `${subject.title} · ${header}`, lines: nodeChangeLines(change, subject),
        evidence: source?.text ? `${subject.isGroup ? `依据（${titleOf(source.id)}）：` : '依据：'}${source.text}` : '' };
    }
    drawNodeChangeCard(layer, model, { pinned, minX: geometry.state.min,
      onDismiss: () => { pinnedNodeChange.value = null; renderNodeChangeMarks(layer.ownerSVGElement); } });
  }

  function renderNodeChangeCaption(layer, subject, changes) {
    const progress = observation.progress();
    drawNodeChangeCaption(layer, {
      pending: !changes,
      progressText: progress == null ? '' : `正在推算${subject.title}的变化点… ${Math.round(progress * 100)}%`,
      text: changes?.length
        ? `${subject.title}${subject.isGroup ? '（分组）' : ''} · ${changes.length} 处${subject.isGroup ? '成员' : '结构'}变化`
        : `${subject.title} · 各年无结构变化`,
      legend: changes?.length ? (subject.isGroup ? NODE_CHANGE_GROUP_LEGEND : NODE_CHANGE_LEGEND) : [],
    });
  }

  function renderNodeChangeMarks(svg) {
    if (!svg) return;
    drawTimelineChangeMarks(svg, {visible: NODE_CHANGE_MARKS_VISIBLE && viewMode.value === 'hierarchy',
      subject: NODE_CHANGE_MARKS_VISIBLE && viewMode.value === 'hierarchy' ? nodeChangeSubject() : null, yearMin: YEAR_MIN, yearMax: YEAR_MAX, yearScale,
      singleYear: singleSelectedYear(), pinnedChange: pinnedNodeChange.value,
      caption: renderNodeChangeCaption, card: renderNodeChangeCard, lines: nodeChangeLines,
      onActivate: (subject, change) => { pinnedNodeChange.value = {key: subject.key, year: change.year};
        commitTimelineRange([change.year, change.year]); },
    });
  }

  function renderIntraYearStages(svg) {
    if (!svg) return;
    const stages = currentIntraYearStages();
    const changeInfo = stepReveal.value || currentStageChangeInfo();
    const year = singleSelectedYear();
    drawIntraYearStages(svg, {
      stages, active: stageContaining(stages, activeIntraYearMoment() ?? Infinity)?.moment,
      canCompare: year != null && getIndex().entityMap.get(observedEntityId())?.type === '机构',
      canBrowseMonths: year != null && viewMode.value === 'hierarchy',
      monthLabel: year != null && viewMode.value === 'hierarchy' ? hierarchyMonthLabel(getData(), year, activeIntraYearMoment()) : '',
      hasChangeInfo: Boolean(changeInfo), changeText: intraYearChangeText(changeInfo?.changes),
      changePrefix: changeInfo?.prefix, layout: headerLayout(),
    }, {
      toggleMonth: chip => { if (monthPicker.value) monthPicker.value = null; else openHierarchyMonthPicker(chip); },
      toggleCompare: chip => { if (comparePicker.value) closeComparePicker(); else openComparePicker(chip); },
      selectStage: selectIntraYearStage,
      openDetails: () => { stepDetailsOpen.value = true; },
    });
  }

  function bindTimelineRange(svg) {
    bindTimelineAxis(svg, {
      meta: getData()?.meta, yearScale,
      yearMin: institutionEvolutionActive.value ? evolutionYearRange.value[0] : YEAR_MIN,
      yearMax: institutionEvolutionActive.value ? evolutionYearRange.value[1] - 1 : YEAR_MAX,
      scaleEnd: institutionEvolutionActive.value ? evolutionYearRange.value[1] : TIMELINE_SCALE_END,
      geometry: { min: geometry.state.min, max: geometry.state.max, yearWidth: geometry.state.yearWidth },
      selection: { active: timelineSelectionActive, pending: pendingRange },
      selectionLimits: [YEAR_MIN, YEAR_MAX],
      onCommit: commitTimelineRange,
    });
  }

  function renderSelectedYearHeader(svg) {
    drawSelectedYearHeader(svg, {
      yearLabel: formatTimelineSelectionHeader({ selectionActive: timelineSelectionActive.value,
        range: selectedRange.value, rangeLabel: selectedRangeLabel(),
        eras: getData().meta?.eras, reigns: getData().meta?.emperorReigns }),
      stageLabel: stageContaining(currentIntraYearStages(), activeIntraYearMoment() ?? Infinity)?.label || '',
      layout: headerLayout(),
    });
  }
  return {renderNodeChangeCard,renderNodeChangeCaption,renderNodeChangeMarks,renderIntraYearStages,
    bindTimelineRange,renderSelectedYearHeader};
}
