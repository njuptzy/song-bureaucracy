import { detailContentBinding } from './detail_panel_host.js';
import { crossReferencedTitles, entityOriginalSections } from '../domain/dictionary_entry.js';
import { CHANGE_TYPE_LABELS, changesForEntities, changeSummaryForEntities } from '../domain/transition_model.js';

/** Resolve detail priority and evidence sections without owning layout or navigation. */
export function createDetailCoordinator({ data, selection, dictionary, payloads, geometry, content, chrome, actions }) {
  const evidenceExpanded = new Set();
function setDetailContent(svg, payload, options = {}) {
  chrome.layoutDetailHeader(svg, payload.title, payload.year || selection.rangeLabel(), {
    ...options, endpoints: payload.endpoints, forceStacked: payload.yearBelowTitle === true,
  });
  content.write(detailContentBinding(payload, geometry()));
}

function updateEvolutionDetails(svg, payload) {
  if (payload) setDetailContent(svg, payload);
}

function transitionEndpointLabel(change) {
  const names = (ids) => ids.map((id) => data.titleOf(id)).join("、") || "未确定";
  if (change.type === "reparent") {
    return `${names([change.previousParentId])} → ${names([change.nextParentId])}`;
  }
  if (change.type === "create" || change.type === "restore") {
    return `来源未定 → ${names(change.targetIds)}`;
  }
  if (change.type === "remove") return `${names(change.sourceIds)} → 后继未定`;
  if (["evolve", "unclassified"].includes(change.type)) {
    return `${names(change.sourceIds)} → ${names(change.targetIds)}`;
  }
  return "同一机构保持对象身份";
}

function transitionEvidence(change) {
  const values = [...(change.citations || [])];
  if (change.quotation && !values.some((item) => item.quotation === change.quotation)) {
    values.unshift({ quotation: change.quotation, citation: "", note: "" });
  }
  return values;
}

function groupTransitionSummaryText(group) {
  const items = group.changes || changesForEntities(data.getChangeIndex(), group.memberEntityIds);
  const summary = changeSummaryForEntities(
    data.getChangeIndex(),
    group.memberEntityIds,
    selection.range()[0],
  );
  const parts = [
    `组内${group.memberEntityIds.length}个机构`,
    `共${items.length}项结构变化`,
  ];
  if (summary.past) parts.push(`最近过去为${summary.past.year}年`);
  if (summary.current) parts.push(`同年${summary.current.count}项`);
  if (summary.future) parts.push(`最近未来为${summary.future.year}年`);
  return parts.join("；");
}

function updateGroupChangeDetails(svg, group) {
  const items = group.changes || changesForEntities(data.getChangeIndex(), group.memberEntityIds);
  const sections = [{ key: "extra-1", label: "组内结构变化：", value: groupTransitionSummaryText(group) }];
  if (!items.length) sections.push({ key: "extra-2", label: "组内演变轨：", value: "当前机构暂无可定位的结构变化记录。" });
  for (const change of items) {
    const year = change.eventYear != null ? String(change.eventYear) : "未定";
    const evidence = transitionEvidence(change);
    const expanded = evidenceExpanded.has(change.key);
    const sectionActions = [{ label: `前往${year}年`, run: () => {
      actions.commitTimelineRange([change.eventYear, change.eventYear], { focusedChange: change });
    } }];
    if (evidence.length) sectionActions.push({ label: expanded ? "收起证据" : `查看证据（${evidence.length}）`, run: () => {
      if (expanded) evidenceExpanded.delete(change.key);
      else evidenceExpanded.add(change.key);
      updateDetails(svg);
    } });
    sections.push({ key: change.key, label: `${change.eventTime || `${year}年`} · ${CHANGE_TYPE_LABELS[change.type] || "结构变化"}`,
      value: `${change.eventText || "未载说明"}\n${transitionEndpointLabel(change)}`, actions: sectionActions });
    if (expanded) for (const item of evidence) {
      for (const [key, label] of [["quotation", "原文："], ["citation", "出处："], ["note", "说明："]]) {
        if (item[key]) sections.push({ label, value: item[key] });
      }
    }
  }
  setDetailContent(svg, { title: `${group.title} · 组内变化`, sections });
}

function updateDetails(svg, { refreshTimeline = true } = {}) {
  svg.querySelectorAll(".detail-scan-action, .detail-cancel-action").forEach((node) => node.remove());
  chrome.appendDetailCancelAction(svg.querySelector(".detail-panel-group"), chrome.headingBaseline);
  svg.querySelectorAll("[data-inline-official-page]").forEach(actions.updateInlineOfficialPage);
  if (refreshTimeline) {
    actions.renderTimeline(svg);
    actions.renderResizers(svg);
  }
  if (selection.changeGroup()) return updateGroupChangeDetails(svg, selection.changeGroup());
  if (selection.mode() === "hierarchy") {
    const payload = selection.institutionEvolutionActive() && selection.eventFocus() && !selection.stripRelation()
      ? payloads.evolutionEvent()
      : selection.stripRelation() ? payloads.stripRelation()
        : selection.hierarchyLink() ? payloads.hierarchyLink() : null;
    if (payload) return updateEvolutionDetails(svg, payload);
  }
  const notice = selection.returnNotice();
  if (notice && !notice.active) {
    content.resetScroll();
    return setDetailContent(svg, { title: notice.title || "返回层级", sections: [{ label: "当前实体：",
      value: `${notice.title}在${notice.year}年未确认存续，未生成虚假节点；已返回该年份可确认的最小层级结构。` }] });
  }
  const entity = selection.entity();
  if (!entity) {
    content.resetScroll();
    return setDetailContent(svg, { title: selection.category(), sections: [{ label: "当前截面：",
      value: selection.rootEntities(selection.category()).length
        ? "尚未选择机构。点击机构查看详情；合并格可点击展开。"
        : "所选年份没有可展示的非统称根机构。统称实体仍按规则排除；可切换年份或取消时间选择查看。" }] });
  }
  const focusedEntities = selection.institutionEvolutionActive()
    ? (selection.focusIds() || []).map(id => data.entityMap.get(Number(id))).filter(Boolean) : [];
  const detailEntities = focusedEntities.length > 1 ? focusedEntities : [entity];
  const multiDetail = detailEntities.length > 1;
  const status = data.get().entityDetailStatus?.[entity.id];
  if (!multiDetail && data.get().entityDetailStatus && status !== "loaded") {
    content.resetScroll();
    return setDetailContent(svg, { title: entity.title, sections: status === "error"
      ? [{ value: "详情加载失败，请重新选择词条" }] : [] }, { entity });
  }
  const sections = [];
  for (const item of detailEntities) {
    const highlightTerms = dictionary.entityNameHighlightTerms(item);
    if (multiDetail) sections.push({ label: `${item.title}：`, value: "" });
    const status = data.get().entityDetailStatus?.[item.id];
    if (data.get().entityDetailStatus && status !== "loaded") {
      sections.push({ value: status === "error" ? "详情加载失败，请重新选择词条。" : "正在读取词条原文…" });
      continue;
    }
    const appendBlock = block => sections.push({ label: block.label ? `${block.label}：` : "",
      value: block.text || "", highlightTerms: block.source ? [] : highlightTerms, highlightStyle: "name" });
    const resolved = dictionary.entityDictionary(item);
    const blocks = entityOriginalSections(resolved, item.title);
    blocks.forEach(appendBlock);
    const referencedTitles = crossReferencedTitles([
      ...blocks.filter(block => !block.source).map(block => block.text),
      ...(resolved.via ? (resolved.sourceEntries || []).map(entry => `据“${entry.title}”条`) : []),
    ], item.title);
    for (const title of referencedTitles) {
      const state = dictionary.referencedDictionaryEntry(title);
      if (state.status !== "loaded") {
        appendBlock({ label: `“${title}”条原文`, text: state.status === "missing" ? "辞典中没有该词条。" : "正在读取该词条原文…", source: true });
        continue;
      }
      entityOriginalSections({ entry: state.entry }, title).forEach((block, index) => appendBlock(index === 0
        ? { ...block, label: block.label ? `“${title}”条原文·${block.label}` : `“${title}”条原文` } : block));
    }
  }
  setDetailContent(svg, { title: multiDetail ? `已聚焦 · ${detailEntities.length} 个机构` : entity.title, sections }, multiDetail ? {} : { entity });
  const scanEntries = detailEntities.flatMap(item => {
    const source = dictionary.entityDictionary(item);
    return source.via ? source.sourceEntries : [source.entry].filter(Boolean);
  });
  chrome.appendDictionaryScanAction(svg.querySelector(".detail-panel-group"), chrome.headingBaseline, {
    title: scanEntries.map(entry => entry.title).filter(Boolean).join("、"),
    imagePages: [...new Set(scanEntries.flatMap(entry => entry.imagePages || []))],
  });

}
return { setDetailContent, updateEvolutionDetails, updateGroupChangeDetails, updateDetails };
}
