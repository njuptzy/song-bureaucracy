/**
 * 左栏词条详情与内嵌官职页特性协调模块：维护详情滚动位置、待跳转分节与关系条带高亮焦点。
 */
import { nextTick } from 'vue';
import { createDictionaryReader } from '../panels/dictionary_reader.js';
import { useDictionaryScan } from '../panels/use_dictionary_scan.js';
import { createDetailPanelHost } from '../panels/detail_panel_host.js';
import { createEntityTimelinePanel } from '../panels/entity_timeline_panel.js';
import { createRelationSelection } from '../panels/relation_selection.js';
import { createDetailCoordinator } from '../panels/detail_coordinator.js';
import { buildInlineDetailValues } from '../domain/detail_values.js';
import { updateInlineOfficialPage as refreshOfficialPage } from '../views/composition/inline_official_page.js';
import { evolutionEventDetailPayload as buildEvolutionEventDetail } from '../domain/evolution_event_detail.js';
import { svgElement } from '../design/svg.js';
import { LEFT_COLUMN_NARROW, LEFT_FRAME_TOP, LEFT_FRAME_LEFT, DETAIL_HEADING_BASE,
  LEFT_PANEL_FONT, CATEGORY_HEADING_SCALE } from '../panels/left_panel_constants.js';

/**
 * 创建画布详情面板初始可变状态（滚动偏移、待定位分节与条带焦点）。
 * @returns {{ scrollOffset: number, pendingSection: string|null, stripFocus: object|null }} 详情状态对象
 */
export function createCanvasDetailState(){return {scrollOffset:0,pendingSection:null,stripFocus:null};}

/** Detail feature owns scroll/selection-local evidence surfaces; source data stays read-only. */
export function createCanvasDetailFeature({state,data,selection,layout,institutionEvolution,navigation,surface,onSelection}) {
  const dataModel=data.model;
  const currentSnapshot=dataModel.currentSnapshot;
  const {selectedId,selectedRange,viewMode,expandedDetailId,inlineDetailOfficialId,
    hierarchySelectedLink,stripSelectedRelation,changeTrackGroup,hierarchyReturnNotice,selectedCategory,timelineSelectionActive}=selection;
  const {selectedEntity,activeTimepoints,timepointActive,staffFor,titleOf,selectedRangeLabel}=data.entities;
  const {childrenFor,hierarchyRootEntities,quotaText,entityTypeLetter}=data;
  const currentCanvasYear=dataModel.currentCanvasYear;
  const {leftPanel,headerLayout,timelineAbsent}=layout;
  const {leftExtra,leftFrameRight,detailPanelShift,detailPanelBottom,detailPanelRight,leftColumnFolded,
    detailPanelExtension,stripTitleY}=leftPanel.geometry;
  const {sectionFoldToggle,renderLeftSectionResizers}=leftPanel;
  const {host:evolutionHost,active:institutionEvolutionActive,viewStates:evolutionViewStates,currentCase:evolutionCase,
    timepointOwner,relationIdsAtTimepoint,requestEvolutionEventDetails,postEvolutionEventLink}=institutionEvolution;
  const {selectLinkedEntity,revealHierarchyEntities,commitTimelineRange,refreshTemplate}=navigation;
  const {hostRef,svgMountRef,timelineHtmlMountRef,detailPanelRef,detailBounds,detailSections,detailScroll,detailScrollKey}=surface;
  const {viewer:scanViewerRef,entry:scanView,open:openDictionaryScan,placement:scanPlacementBox}=useDictionaryScan(()=>hostRef.value);
  const dictionaryReader = createDictionaryReader({ getData: () => data.get(), onEntryLoaded: () => {
    const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
    if (svg) updateDetails(svg, { refreshTimeline: false });
  } });

  const {entityDictionary}=dictionaryReader;

  function inlineDetailValues(entity) {
    return buildInlineDetailValues({ entity, data: data.get(), resolvedDictionary: entityDictionary(entity),
      timepoints: activeTimepoints(entity.id), snapshotPresent: Boolean(currentSnapshot.value),
      year: selectedRange.value[0], timepointActive, staff: staffFor(entity.id), children: childrenFor(entity.id), titleOf, quotaText });
  }

  function updateInlineOfficialPage(page) {
    return refreshOfficialPage(page, {getEntity:id=>dataModel.index.entityMap.get(id),getStatus:()=>data.get().entityDetailStatus,
      detailValues:inlineDetailValues,svgElement,font:LEFT_PANEL_FONT});
  }

  const detailHeaderActionRight = () => 447 - LEFT_COLUMN_NARROW + leftExtra();

  function cancelSelectedInstitution(event) {
    event?.preventDefault();
    event?.stopPropagation();
    selectedId.value = null;
    expandedDetailId.value = null;
    inlineDetailOfficialId.value = null;
    refreshTemplate();
  }

  const detailPanelHost = createDetailPanelHost({
    getGeometry: () => ({ shift: detailPanelShift(), bottom: detailPanelBottom(),
      frameRight: leftFrameRight(), panelRight: detailPanelRight(), compact: headerLayout().compact,
      frameTop: LEFT_FRAME_TOP, frameLeft: LEFT_FRAME_LEFT, actionRight: detailHeaderActionRight() }),
    badgeFor: entityTypeLetter,
    canCancel: () => selectedId.value != null,
    onCancel: cancelSelectedInstitution,
    onScan: openDictionaryScan,
  });

  const {setupDetailPanel,layoutDetailHeader,appendDetailCancelAction,appendDictionaryScanAction}=detailPanelHost;

  const entityTimelinePanel = createEntityTimelinePanel({
    getMount: () => timelineHtmlMountRef.value,
    data: { get: () => data.get(), entities: () => dataModel.index.entityMap },
    selection: { mode: () => viewMode.value, range: () => selectedRange.value, entity: selectedEntity,
      timeActive: () => timelineSelectionActive.value, focus: () => state.stripFocus,
      institutionEvolutionActive: () => institutionEvolutionActive.value, eventFocus: () => evolutionHost.state.eventFocus,
      relationId: () => stripSelectedRelation.value?.id, yearMin: layout.yearMin, yearMax: layout.yearMax },
    layout: { state: leftPanel.state, header: headerLayout, folded: leftColumnFolded, extra: leftExtra,
      titleY: stripTitleY, detailBottom: detailPanelBottom, detailShift: detailPanelShift, absent: timelineAbsent,
      headingBaseline: DETAIL_HEADING_BASE, font: LEFT_PANEL_FONT, headingScale: CATEGORY_HEADING_SCALE,
      foldToggle: sectionFoldToggle },
    actions: { selectEntity: selectLinkedEntity, selectRelation: selectStripRelation, postEventLink: postEvolutionEventLink,
      focusEvent(entity, event, year) {
        evolutionHost.state.eventFocus = { entityId: entity.id, ids: [Number(event.id)], relationIds: relationIdsAtTimepoint(event.id) };
        requestEvolutionEventDetails(evolutionHost.state.eventFocus);
        stripSelectedRelation.value = null; state.scrollOffset = 0;
        postEvolutionEventLink('evolution:event-focus', [Number(event.id)], year);
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg);
      },
      activateEvent(entity, event, year) {
        stripSelectedRelation.value = null;
        state.stripFocus = { entityId: entity.id, year, ids: [event.id] };
        state.scrollOffset = 0;
        commitTimelineRange([year, year], { beforeRender: () => { selectedId.value = entity.id; } });
      },
    }, svgElement,
  });

  function renderEntityTimelineStrip(svg){return entityTimelinePanel.render(svg);}

  function evolutionEventDetailPayload() {
    return buildEvolutionEventDetail({ data: data.get(), focus: evolutionHost.state.eventFocus, selectedId: selectedId.value, entityMap: dataModel.index.entityMap });
  }

  const relationSelection = createRelationSelection({
    data: { get: () => data.get(), entities: () => dataModel.index.entityMap, timepoints: () => dataModel.index.timepointRowById,
      snapshot: () => currentSnapshot.value, pointOwner: timepointOwner, dictionary: entityDictionary, year: currentCanvasYear },
    selection: { link: hierarchySelectedLink, relation: stripSelectedRelation, entityId: selectedId, range: selectedRange, mode: viewMode },
    actions: { resetScroll: () => { state.scrollOffset = 0; }, refresh: refreshTemplate,
      reveal: revealHierarchyEntities, commitRange: commitTimelineRange, select: value => onSelection(value) },
  });

  const {appendLinkHitArea,hierarchyLinkDetailPayload,stripRelationDetailPayload}=relationSelection;
  function selectStripRelation(...args){return relationSelection.selectStripRelation(...args);}

  const detailCoordinator = createDetailCoordinator({
    data: { get: () => data.get(), get entityMap() { return dataModel.index.entityMap; }, getChangeIndex: () => dataModel.index.structuralChangeIndex, titleOf },
    selection: { range: () => selectedRange.value, rangeLabel: selectedRangeLabel, entity: selectedEntity,
      changeGroup: () => changeTrackGroup.value, mode: () => viewMode.value, institutionEvolutionActive: () => institutionEvolutionActive.value,
      eventFocus: () => evolutionHost.state.eventFocus, stripRelation: () => stripSelectedRelation.value,
      hierarchyLink: () => hierarchySelectedLink.value, returnNotice: () => hierarchyReturnNotice.value,
      category: () => selectedCategory.value, rootEntities: hierarchyRootEntities,
      focusIds: () => evolutionViewStates.value[evolutionCase.value.rootId]?.focusIds },
    dictionary: dictionaryReader,
    payloads: { evolutionEvent: evolutionEventDetailPayload, stripRelation: stripRelationDetailPayload, hierarchyLink: hierarchyLinkDetailPayload },
    geometry: () => ({ folded: leftColumnFolded() || leftPanel.state.detailPanelCollapsed,
      shift: detailPanelShift(), narrow: LEFT_COLUMN_NARROW, extra: leftExtra(), extension: detailPanelExtension() }),
    content: { resetScroll: () => { state.scrollOffset = 0; }, write(binding) {
      detailBounds.value = binding.bounds; detailSections.value = binding.sections;
      detailScroll.value = state.scrollOffset; detailScrollKey.value += 1;
      if (state.pendingSection) {
        const key = state.pendingSection; state.pendingSection = null;
        nextTick(() => detailPanelRef.value?.scrollToSection(key));
      }
    } },
    chrome: { layoutDetailHeader, appendDetailCancelAction, appendDictionaryScanAction, headingBaseline: DETAIL_HEADING_BASE },
    actions: { commitTimelineRange, updateInlineOfficialPage, renderTimeline: renderEntityTimelineStrip, renderResizers: renderLeftSectionResizers },
  });
  function updateDetails(...args){return detailCoordinator.updateDetails(...args);}
  function onDetailScroll(top){state.scrollOffset=top;}
  return {state,dictionaryReader,entityDictionary,inlineDetailValues,scanViewerRef,scanView,
    openDictionaryScan,scanPlacementBox,onDetailScroll,updateInlineOfficialPage,cancelSelectedInstitution,
    detailPanelHost,setupDetailPanel,layoutDetailHeader,appendDetailCancelAction,appendDictionaryScanAction,
    entityTimelinePanel,renderEntityTimelineStrip,relationSelection,appendLinkHitArea,
    hierarchyLinkDetailPayload,stripRelationDetailPayload,selectStripRelation,evolutionEventDetailPayload,
    detailCoordinator,updateDetails};
}
