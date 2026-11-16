/**
 * 画布交互控件协调模块：绑定顶栏紧凑标签、左栏分类/设置开关及全局导航撤回按钮。
 */
import { createSettingsControls } from '../panels/settings_controls.js';
import { createHeaderControls } from '../panels/header_controls.js';
import { renderUndoControl } from '../panels/undo_control.js';
import { arrangeCategoryPanel, bindCategoryControls } from '../panels/category_controls.js';
import { institutionGroupId, entityInstitutionGroup } from '../domain/central_groups.js';
import { svgLocalBounds } from '../stage/svg_geometry.js';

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
  const settingsControls = createSettingsControls({
    getLayout: headerLayout,
    getState: () => ({ mode: view.mode.value, collapse: settings.collapse.value, animation: settings.animation.value,
      virtual: settings.virtual.value, reducedMotion: reducedMotion() }),
    geometry: settingsGeometry,
    actions: { toggle(kind, svg) {
      if (kind === 'virtual') return toggleVirtualNodeVisibility();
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
        evolutionTip: target?.year != null ? `在${target.year}年层级图中定位「${getEntity(target.entityId)?.title}」` : null };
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
    svg.querySelector('.timetree-view-control')?.remove(); svg.querySelector('.comparison-view-control')?.remove();
    headerControls.styleCompactViewTabs(svg); headerControls.bindViewLabels(svg);
    bindCategoryControls(svg, { selectedCategory: sidebar.selectedCategory(),
      interactive: view.mode.value === 'hierarchy' && !view.institutionEvolutionActive.value, onSelect: selectCategory });
    settingsControls.bindSpaceAwareExpansionControl(svg); settingsControls.bindHierarchyAnimationControl(svg);
  }
  return { ...headerControls, ...settingsControls, activateHeaderView, selectCategory, toggleVirtualNodeVisibility,
    ensureGlobalUndoControl, arrangeLeftPanel, renderLeftPanelSummary, bindTemplateControls };
}
