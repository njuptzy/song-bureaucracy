import { label as translateLabel, locale, t } from "../text/dict.js";
import { svgTextLength, svgSubstringLength, svgLocalBounds } from "../stage/geometry.js";
import { svgElement, DESIGN_TOKENS } from "../design/tokens.js";
import { canvasSlot, canvasSlots } from "../design/tokens.js";
import { detailHeaderLayout } from "../domain/entity_detail.js";
import { DETAIL_PANEL_RIGHT, DETAIL_PANEL_DESIGN_BOTTOM, DETAIL_CONTENT_LEFT_SHIFT, LEFT_PANEL_FONT } from "./left_panel.js";
import { crossReferencedTitles, entityOriginalSections, resolveEntityDictionary, mentionNames, collectiveDictionaryTitles } from "../domain/dictionary.js";
import { CHANGE_TYPE_LABELS, changesForEntities, changeSummaryForEntities } from "../domain/transition_model.js";
import { ref, nextTick } from "vue";
import { relationBasisPayload as buildRelationEvidence } from "../domain/relation.js";
import { hierarchyTimeEncoding } from "../domain/hierarchy_model.js";
import { recordQuotations, locateQuotations, quotationSources, dictionarySourceKey } from "../domain/quote_locate.js";

/**
 * 左栏词条详情区 SVG 标题栏、分页锚点与空状态宿主桥接模块。
 */

const DETAIL = DESIGN_TOKENS.detail;
const { titleFontSize: DETAIL_TITLE_FONT_SIZE, iconSize: DETAIL_ICON_SIZE, iconX: DETAIL_ICON_X,
  titleX: DETAIL_TITLE_X, endpointIconGap: ENDPOINT_ICON_GAP } = DETAIL;
/**
 * 安全更新目标 DOM 节点的纯文本内容。
 * @param {Node|null} node 目标节点
 * @param {string|number|null|undefined} value 待写入文本
 */
const setText = (node, value) => { if (node) node.textContent = String(value ?? ''); };

/** Geometry and action callbacks are supplied by the host. No entities, snapshots or Vue refs are owned here. */
export function createDetailPanelHost({ getGeometry, badgeFor, canCancel, onCancel, onScan,
  computedStyle = element => getComputedStyle(element) }) {
  function setupDetailPanel(svg) {
    const geometry = getGeometry();
    const panelNodes = canvasSlots(svg, 'detail-');
    if (!panelNodes.length) return;
    const panelGroup = svgElement('g', {class: 'detail-panel-group'});
    if (geometry.shift) panelGroup.setAttribute('transform', `translate(0 ${geometry.shift})`);
    svg.insertBefore(panelGroup, panelNodes[0]);
    panelNodes.forEach(node => panelGroup.appendChild(node));
    panelGroup.__topRightBorder = canvasSlot(svg, 'detail-border-right');
    panelGroup.__topLeftBorder = canvasSlot(svg, 'detail-border-left');
    for (const border of [panelGroup.__topRightBorder, panelGroup.__topLeftBorder]) {
      border?.classList.add('detail-panel-frame');
      const points = border?.getAttribute('points') || '';
      border?.setAttribute('points', points.replaceAll(String(DETAIL_PANEL_DESIGN_BOTTOM), String(geometry.bottom))
        .replaceAll(String(DETAIL.originalRight), String(DETAIL_PANEL_RIGHT)));
    }
  }

  function clearTextWidthConstraint(element) {
    if (!element) return;
    element.removeAttribute("textLength");
    element.removeAttribute("lengthAdjust");
  }

  function detailHeaderSlots(svg) {
    return { title: canvasSlot(svg, 'detail-title'), year: canvasSlot(svg, 'detail-year') };
  }

  function detailTypeIcon(letterText, x, centerY, color, ariaLabel) {
    const icon = svgElement("g", {
      class: "detail-entity-type-icon",
      transform: `translate(${-DETAIL_CONTENT_LEFT_SHIFT} 0)`,
      role: "img", "aria-label": translateLabel(ariaLabel),
    });
    icon.appendChild(svgElement("rect", {
      x, y: centerY - DETAIL_ICON_SIZE / 2, width: DETAIL_ICON_SIZE, height: DETAIL_ICON_SIZE, rx: 3, fill: color,
    }));
    const letter = svgElement("text", {
      x: x + DETAIL_ICON_SIZE / 2, y: centerY, "text-anchor": "middle",
      "dominant-baseline": "central", fill: "#fff",
      "font-size": 14, "font-family": LEFT_PANEL_FONT,
    });
    letter.textContent = translateLabel(letterText);
    icon.appendChild(letter);
    return icon;
  }

  function layoutDetailHeader(svg, titleText, yearText, options = {}) {
    const geometry = getGeometry();
    const slots = detailHeaderSlots(svg);
    slots.title?.style.setProperty("font-size", `${DETAIL_TITLE_FONT_SIZE}px`);
    const endpoints = Array.isArray(options.endpoints) && options.endpoints.length === 2 && options.endpoints.every(Boolean)
      ? options.endpoints : null;
    const endpointPrefix = endpoints ? `${endpoints[0].title} → ` : "";
    if (endpoints && slots.title) {
      const tail = svg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "tspan");
      tail.setAttribute("dx", String(ENDPOINT_ICON_GAP));
      tail.textContent = endpoints[1].title;
      slots.title.replaceChildren(svg.ownerDocument.createTextNode(endpointPrefix), tail);
    } else {
      setText(slots.title, titleText);
    }
    setText(slots.year, yearText);
    slots.title?.style.removeProperty("display");
    slots.year?.style.setProperty("display", "none");
    clearTextWidthConstraint(slots.title);
    clearTextWidthConstraint(slots.year);
    if (!slots.title || !slots.year) return { ...slots, contentOffsetY: 0 };

    svg.querySelectorAll(".detail-entity-type-icon").forEach((node) => node.remove());
    const entityType = (endpoints ? endpoints[0] : options.entity)?.type;
    const hasTypeIcon = entityType === "机构" || entityType === "官职";
    if (hasTypeIcon) {
      const titleBox = svgLocalBounds(slots.title) || { x: 0, y: 0, width: 0, height: 0 };
      const centerY = DETAIL.titleY + titleBox.y + titleBox.height / 2;
      const titleColor = computedStyle(slots.title).fill || "#563905";
      const first = endpoints ? endpoints[0] : options.entity;
      const letter = badgeFor(first) || (entityType === "机构" ? "机" : "官");
      slots.title.parentNode.insertBefore(
        detailTypeIcon(letter, DETAIL_ICON_X, centerY, titleColor, letter === "吏" ? "吏" : letter === "统" ? "统称" : entityType),
        slots.title,
      );
      if (endpoints) {
        slots.title.setAttribute("transform", `translate(${DETAIL_TITLE_X - DETAIL_CONTENT_LEFT_SHIFT} ${DETAIL.titleY})`);
        const before = svgSubstringLength(slots.title, 0, endpointPrefix.length);
        const second = endpoints[1];
        const secondLetter = badgeFor(second) || (second.type === "机构" ? "机" : "官");
        slots.title.parentNode.insertBefore(
          detailTypeIcon(secondLetter, DETAIL_TITLE_X + before + (ENDPOINT_ICON_GAP - DETAIL_ICON_SIZE) / 2, centerY, titleColor,
            secondLetter === "吏" ? "吏" : secondLetter === "统" ? "统称" : second.type),
          slots.title,
        );
      }
    }
    slots.title.setAttribute("transform", `translate(${(hasTypeIcon ? DETAIL_TITLE_X : DETAIL_ICON_X) - DETAIL_CONTENT_LEFT_SHIFT} ${DETAIL.titleY})`);
    slots.year.setAttribute("transform", `translate(${DETAIL.yearX} ${DETAIL.yearY})`);
    const layout = detailHeaderLayout({
      titleWidth: svgTextLength(slots.title),
      yearWidth: svgTextLength(slots.year),
      forceStacked: options.forceStacked === true,
      panelRight: geometry.panelRight,
    });
    slots.year.setAttribute("transform", `translate(${layout.yearX} ${layout.yearY})`);

    const panelGroup = svg.querySelector(".detail-panel-group");
    const topRightBorder = panelGroup?.__topRightBorder;
    if (geometry.compact) {
      const frameTop = geometry.frameTop - geometry.shift;
      if (panelGroup && !panelGroup.__frameTopLine) {
        panelGroup.__frameTopLine = svgElement("line", { class: "left-column-top-border", stroke: "#563905", "stroke-width": 1.15 });
        panelGroup.appendChild(panelGroup.__frameTopLine);
      }
      panelGroup?.__frameTopLine?.setAttribute("x1", geometry.frameLeft);
      panelGroup?.__frameTopLine?.setAttribute("x2", geometry.frameRight);
      panelGroup?.__frameTopLine?.setAttribute("y1", frameTop);
      panelGroup?.__frameTopLine?.setAttribute("y2", frameTop);
      panelGroup?.__topLeftBorder?.setAttribute("points", `${geometry.frameLeft} ${frameTop} ${geometry.frameLeft} ${geometry.bottom}`);
      panelGroup?.__topLeftBorder?.style.setProperty("stroke", "#563905");
      panelGroup?.__topLeftBorder?.style.setProperty("stroke-opacity", "0.3");
      topRightBorder?.setAttribute("points", `${geometry.frameLeft} ${geometry.bottom} ${geometry.frameRight} ${geometry.bottom}`);
      topRightBorder?.style.removeProperty("stroke");
      topRightBorder?.style.removeProperty("stroke-opacity");
      if (panelGroup && !panelGroup.__dividerLine) {
        panelGroup.__dividerLine = svgElement("line", { class: "left-column-divider", stroke: "#563905", "stroke-opacity": 0.3, "stroke-width": 1.15 });
        panelGroup.appendChild(panelGroup.__dividerLine);
      }
      panelGroup?.__dividerLine?.setAttribute("x1", geometry.frameRight);
      panelGroup?.__dividerLine?.setAttribute("x2", geometry.frameRight);
      panelGroup?.__dividerLine?.setAttribute("y1", frameTop);
      panelGroup?.__dividerLine?.setAttribute("y2", geometry.bottom);
    } else {
      topRightBorder?.setAttribute(
        "points",
        `${DETAIL.borderStartX} ${geometry.bottom} ${DETAIL_PANEL_RIGHT} ${geometry.bottom} ${DETAIL_PANEL_RIGHT} ${DETAIL.borderY} ${layout.borderStartX} ${DETAIL.borderY}`,
      );
    }
    return {
      ...slots,
      contentOffsetY: 0,
    };
  }


  function placeDetailCancelAction(layer) {
    const action = layer?.querySelector(":scope > .detail-cancel-action");
    if (!action) return;
    const right = getGeometry().actionRight - (layer.querySelector(":scope > .detail-scan-action") ? 76 : 0);
    action.setAttribute("transform", `translate(${right} 0)`);
  }

  function appendDetailCancelAction(layer, labelY) {
    if (!layer || !canCancel()) return;
    const action = svgElement("g", { class: "detail-evidence-action detail-cancel-action", role: "button", tabindex: "0" });
    action.setAttribute("aria-label", t('host.detail.panel.deselect_the_current_institution_and_keep_the_selected_year'));
    const text = svgElement("text", { class: "detail-cancel-action-text", x: 0, y: labelY, "text-anchor": "end" });
    text.textContent = t('host.detail.panel.deselect');
    const hit = svgElement("rect", { class: "detail-evidence-action-hit", x: -66, y: labelY - 21, width: 66, height: 30 });
    const tip = svgElement("title");
    tip.textContent = t('host.detail.panel.deselect_the_current_institution_and_keep_the_selected_year');
    action.append(hit, text, tip);
    action.addEventListener("click", onCancel);
    action.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") onCancel(event);
    });
    layer.appendChild(action);
    placeDetailCancelAction(layer);
  }

  function appendDictionaryScanAction(layer, labelY, entry) {
    const pages = entry?.imagePages || [];
    if (!layer || !pages.length) return;
    const action = svgElement("g", { class: "detail-evidence-action detail-scan-action", role: "button", tabindex: "0" });
    action.setAttribute("aria-label", t('host.detail.view_pages', {title:entry.title || translateLabel("词条"),pages:pages.join("、")}));
    const right = getGeometry().actionRight;
    const hit = svgElement("rect", { class: "detail-evidence-action-hit", x: right - 73, y: labelY - 21, width: 73, height: 30 });
    const surface = svgElement("line", { class: "detail-evidence-action-surface", x1: right - 60, x2: right, y1: labelY + 5, y2: labelY + 5 });
    const text = svgElement("text", { class: "cls-51 detail-evidence-action-text", x: right, y: labelY, "text-anchor": "end" });
    text.textContent = t('host.detail.panel.view_scan');
    action.append(hit, surface, text);
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onScan(entry);
    };
    action.addEventListener("click", activate);
    action.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
    layer.appendChild(action);
    placeDetailCancelAction(layer);
  }
  return { setupDetailPanel, layoutDetailHeader, appendDetailCancelAction, appendDictionaryScanAction };
}

/** Serializable HTML panel binding; scrolling and Vue scheduling remain host responsibilities. */
export function detailContentBinding(payload, geometry) {
  return {
    bounds: geometry.folded ? null : {
      x: DETAIL.contentX, y: DETAIL.contentTop + geometry.shift,
      width: DETAIL.contentWidth - geometry.narrow + geometry.extra,
      height: Math.max(0, DETAIL.contentBottom - DETAIL.contentTop + geometry.extension),
    },
    sections: payload.sections || [],
  };
}

function identityNotice(entity) {
  const categoryNotice = entity.category === "门类待核" ? [{
    key: `category-${entity.id}`, label: "门类待核", reviewTone: "amber", locatable: false,
    value: "现有记载不足以确定该机构所属门类。",
  }] : [];
  if (entity.identityStatus !== "local") return categoryNotice;
  const source = entity.identityNote?.trim() || (entity.sourceEntryId != null ? `来源词条 #${entity.sourceEntryId}` : "");
  return [{
    key: `identity-${entity.id}`, label: "跨词条身份待核", reviewTone: "amber", locatable: false,
    value: [source, `本条事实已收录，尚未确认与其他词条所载是否为同一${entity.type}。`].filter(Boolean).join("\n"),
  }, ...categoryNotice];
}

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
  if (!payload) return;
  if (!selection.institutionEvolutionActive() && actions.openScribeAgent && Array.isArray(payload.sections) && payload.sections.length) {
    const first = payload.sections[0];
    const hasAsk = Array.isArray(first.actions) && first.actions.some((a) => a?.key === "ask-scribe-rel");
    if (!hasAsk) {
      const link = selection.hierarchyLink();
      const rel = selection.stripRelation();
      const askAction = {
        key: "ask-scribe-rel",
        label: "史官核查",
        title: "打开右侧 ScribeAgent 提问或核查该关系的出处、类型与时间锚点",
        run: () => {
          if (rel) actions.openScribeAgent({ kind: "relation", relation: rel });
          else if (link) actions.openScribeAgent({ kind: "hierarchy_link", hierarchyEdge: { parent: link.parentId, child: link.childId, ...(link.edge || {}) } });
        },
      };
      payload = {
        ...payload,
        sections: [
          { ...first, actions: [...(first.actions || []), askAction] },
          ...payload.sections.slice(1),
        ],
      };
    }
  }
  setDetailContent(svg, payload);
}

function transitionEndpointLabel(change) {
  const names = (ids) => ids.map((id) => data.titleOf(id)).join("、") || t('host.detail.panel.unknown');
  if (change.type === "reparent") {
    return `${names([change.previousParentId])} → ${names([change.nextParentId])}`;
  }
  if (change.type === "create" || change.type === "restore") {
    return t('host.detail.unknown_source', {targets:names(change.targetIds)});
  }
  if (change.type === "remove") return t('host.detail.unknown_successor', {sources:names(change.sourceIds)});
  if (["evolve", "unclassified"].includes(change.type)) {
    return `${names(change.sourceIds)} → ${names(change.targetIds)}`;
  }
  return t('host.detail.panel.the_institution_retains_its_identity');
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
    t('host.detail.group_size', {count:group.memberEntityIds.length}),
    t('host.detail.group_changes', {count:items.length}),
  ];
  if (summary.past) parts.push(t('host.detail.previous_year', {year:summary.past.year}));
  if (summary.current) parts.push(t('host.detail.same_year', {count:summary.current.count}));
  if (summary.future) parts.push(t('host.detail.next_year', {year:summary.future.year}));
  return parts.join("；");
}

function updateGroupChangeDetails(svg, group) {
  const items = group.changes || changesForEntities(data.getChangeIndex(), group.memberEntityIds);
  const sections = [{ key: "extra-1", label: t('host.detail.panel.structural_changes_within_the_group'), value: groupTransitionSummaryText(group) }];
  if (!items.length) sections.push({ key: "extra-2", label: t('host.detail.panel.changes_within_the_group'), value: t('host.detail.panel.no_dated_structural_changes_are_available_for_this_institution') });
  for (const change of items) {
    const year = change.eventYear != null ? String(change.eventYear) : t('host.detail.panel.unknown_2');
    const evidence = transitionEvidence(change);
    const expanded = evidenceExpanded.has(change.key);
    const sectionActions = [{ label: t('host.detail.go_year', {year}), run: () => {
      actions.commitTimelineRange([change.eventYear, change.eventYear], { focusedChange: change });
    } }];
    if (evidence.length) sectionActions.push({ label: expanded ? t('host.detail.panel.hide_evidence') : t('host.detail.show_evidence', {count:evidence.length}), run: () => {
      if (expanded) evidenceExpanded.delete(change.key);
      else evidenceExpanded.add(change.key);
      updateDetails(svg);
    } });
    sections.push({ key: change.key, label: `${change.eventTime || t('host.year', {year})} · ${translateLabel(CHANGE_TYPE_LABELS[change.type]) || t('host.detail.panel.structural_change')}`,
      value: `${change.eventText || t('host.detail.panel.no_description_recorded')}\n${transitionEndpointLabel(change)}`, actions: sectionActions });
    if (expanded) for (const item of evidence) {
      for (const [key, label] of [["quotation", t('host.detail.panel.original_text')], ["citation", t('host.detail.panel.source')], ["note", t('host.detail.panel.notes')]]) {
        if (item[key]) sections.push({ label, value: item[key] });
      }
    }
  }
  setDetailContent(svg, { title: t('host.detail.group_title', {title:group.title}), sections });
}

/**
 * 在词条原文上标出时间线所选记载的逐字引文位置并滚动到第一处。
 * 引文全都不在当前原文中、而出自另一词条（出处中的“某”条）时，详情栏直接打开那个词条：
 * 原文整页换成该词条，在其中高亮引文；当前机构与左栏时间线不变。
 * @param {object[]} sections 已组装的原文分节（会就地写入 quoteRanges；打开出处词条时整体替换）
 * @param {object} focus 引文定位焦点（见 canvas_features 的 timelineQuoteFocus）
 * @param {boolean} pending 原文或引文是否仍在读取（读完前不下结论）
 * @param {Set<string>} shownTitles 已在详情中完整显示的词条名
 * @returns {{ title: string, entry: object }|null} 打开的出处词条，未切换时为 null
 */
function applyQuoteFocus(sections, focus, pending, shownTitles) {
  const quotations = recordQuotations(data.get(), focus.keys, focus.fallback, focus.extraQuotes);
  const locateIn = list => {
    const targets = list.map((section, index) => (section.locatable ? index : -1)).filter(index => index >= 0);
    const located = locateQuotations(targets.map(index => list[index].value), quotations);
    targets.forEach((sectionIndex, n) => { if (located.ranges[n].length) list[sectionIndex].quoteRanges = located.ranges[n]; });
    return located;
  };
  let located = locateIn(sections);
  let opened = null;
  const sources = quotationSources(data.get(), focus.keys, focus.extraQuotes);
  const substantiveHit = located.found.some((idx) => String(quotations[idx] || "").replace(/\s+/g, "").length >= 4);
  const hasLongerQuotes = quotations.some((q) => String(q || "").replace(/\s+/g, "").length >= 4);
  const needsCrossEntry = quotations.length && (!located.found.length || (hasLongerQuotes && !substantiveHit));
  if (needsCrossEntry) {
    // 若仅偶然命中“一人”等短于 4 字的片段，优先打开引文真正出处词条并定位长句
    const missingIdx = located.missing.length ? located.missing : quotations.map((_, idx) => idx);
    const refs = [...new Map(missingIdx.flatMap(quote => sources.get(quotations[quote]) || [])
      .map(ref => [dictionarySourceKey(ref.title, ref.page), ref])).values()]
      .filter(ref => !shownTitles.has(dictionarySourceKey(ref.title, ref.page)));
    for (const { title, page } of refs) {
      const state = dictionary.referencedDictionaryEntry(title, page);
      if (state.status === "loading") { pending = true; continue; }
      if (state.status !== "loaded") continue;
      const owner = [...data.entityMap.values()].find(item => item.title === title);
      const terms = owner ? dictionary.entityNameHighlightTerms(owner) : [title];
      const entrySections = entityOriginalSections({ entry: state.entry }, title).map(block => ({
        label: block.label ? t('host.detail.section_label', {label:translateLabel(block.label)}) : "", value: block.text || "",
        highlightTerms: block.source ? [] : terms, highlightStyle: "name", locatable: !block.source }));
      const inEntry = locateIn(entrySections);
      if (!inEntry.found.length) continue;
      sections.splice(0, sections.length, ...entrySections);
      located = inEntry; opened = { title, entry: { ...state.entry, title } };
      break;
    }
  }
  if (!focus.scroll || (pending && !opened && located.found.length < quotations.length)) return opened;
  focus.scroll = false;
  if (located.found.length) {
    // 一条记载常同时引几个词条；本页只高亮属于本页的引文，其余出自别的词条，不再提示
    content.requestQuoteScroll(located.found[0]);
    return opened;
  }
  if (!quotations.length) { content.requestQuoteScroll(-1, t('host.detail.panel.this_record_has_no_verbatim_quotation')); return opened; }
  const titles = [...new Set([...sources.values()].flat().map(ref => ref.title))];
  content.requestQuoteScroll(-1, t('host.detail.quote_not_found', {entries: titles.length ? titles.map(title => t('host.detail.quoted_entry', {title})).join(locale.value === "zh-CN" ? "、" : ", ") : translateLabel("原文")}));
  return opened;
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
    // 左栏时间线点记载产生的事件焦点不替换详情：照常显示词条原文，只高亮该记载的引文
    const payload = selection.institutionEvolutionActive() && selection.eventFocus() && !selection.eventFocus().fromTimeline && !selection.stripRelation()
      ? payloads.evolutionEvent()
      : selection.stripRelation() ? payloads.stripRelation()
        : selection.hierarchyLink() ? payloads.hierarchyLink() : null;
    if (payload) return updateEvolutionDetails(svg, payload);
  } else if (selection.stripRelation()) {
    const payload = payloads.stripRelation();
    if (payload) return updateEvolutionDetails(svg, payload);
  }
  const notice = selection.returnNotice();
  if (notice && !notice.active) {
    content.resetScroll();
    return setDetailContent(svg, { title: notice.title || t('host.detail.panel.back_to_hierarchy'), sections: [{ label: t('host.detail.panel.current_entity'),
      value: t('host.detail.unconfirmed', {title:notice.title,year:notice.year}) }] });
  }
  const entity = selection.entity();
  if (!entity) {
    content.resetScroll();
    return setDetailContent(svg, { title: translateLabel(selection.category()), sections: [{ label: t('host.detail.panel.current_snapshot'),
      value: selection.rootEntities(selection.category()).length
        ? t('host.detail.panel.select_an_institution_to_see_its_details_click_a_folded_node_to_expand_it')
        : t('host.detail.panel.no_individual_root_institutions_are_visible_in_the_selected_year_try_another_year_or_clear_the_date_selection') }] });
  }
  const focusedEntities = selection.institutionEvolutionActive()
    ? (selection.focusIds() || []).map(id => data.entityMap.get(Number(id))).filter(Boolean) : [];
  const detailEntities = focusedEntities.length > 1 ? focusedEntities : [entity];
  const multiDetail = detailEntities.length > 1;
  const status = data.get().entityDetailStatus?.[entity.id];
  if (!multiDetail && data.get().entityDetailStatus && status !== "loaded") {
    content.resetScroll();
    const sections = identityNotice(entity);
    if (status === "error") sections.push({ value: t('host.detail.panel.could_not_load_details_reselect_the_entry_to_try_again') });
    return setDetailContent(svg, { title: entity.title, sections }, { entity });
  }
  const sections = [];
  // 原文是否仍有未读完的部分（词条或互见词条），读完前不判定“未定位到”
  let originalPending = false;
  const shownTitles = new Set();
  for (const item of detailEntities) {
    const highlightTerms = dictionary.entityNameHighlightTerms(item);
    if (multiDetail) sections.push({ label: `${item.title}：`, value: "" });
    sections.push(...identityNotice(item));
    const status = data.get().entityDetailStatus?.[item.id];
    if (data.get().entityDetailStatus && status !== "loaded") {
      if (status !== "error") originalPending = true;
      sections.push({ value: status === "error" ? t('host.detail.panel.could_not_load_details_reselect_the_entry_to_try_again_2') : t('host.detail.panel.loading_the_original_entry') });
      continue;
    }
    const appendBlock = block => sections.push({ label: block.label ? t('host.detail.section_label', {label:translateLabel(block.label)}) : "",
      value: block.text || "", highlightTerms: block.source ? [] : highlightTerms, highlightStyle: "name", locatable: !block.source });
    const resolved = dictionary.entityDictionary(item);
    // 经“据某条”转述的来源词条只显示提及本机构的部分，不算完整显示
    [...(resolved.via ? [] : [resolved.entry]), ...(resolved.collectiveEntries || [])]
      .forEach(entry => { if (entry?.title) shownTitles.add(entry.title).add(dictionarySourceKey(entry.title, entry.page)); });
    const blocks = entityOriginalSections(resolved, item.title);
    blocks.forEach(appendBlock);
    const referencedTitles = crossReferencedTitles([
      ...blocks.filter(block => !block.source).map(block => block.text),
      ...(resolved.via ? (resolved.sourceEntries || []).map(entry => t('host.detail.from_entry', {title:entry.title})) : []),
    ], item.title);
    for (const title of referencedTitles) {
      shownTitles.add(title);
      const state = dictionary.referencedDictionaryEntry(title);
      if (state.entry) shownTitles.add(dictionarySourceKey(title, state.entry.page));
      if (state.status !== "loaded") {
        if (state.status === "loading") originalPending = true;
        appendBlock({ label: t('host.detail.original_entry', {title}), text: state.status === "missing" ? t('host.detail.panel.this_entry_is_absent_from_the_dictionary') : t('host.detail.panel.loading_the_original_entry_2'), source: true });
        continue;
      }
      entityOriginalSections({ entry: state.entry }, title).forEach((block, index) => appendBlock(index === 0
        ? { ...block, label: block.label ? t('host.detail.original_section', {title,section:translateLabel(block.label)}) : t('host.detail.original_entry', {title}) } : block));
    }
  }
  const quoteFocus = selection.quoteFocus?.();
  if (actions.openScribeAgent && sections.length && !multiDetail) {
    const first = sections[0];
    const modeLabel = selection.institutionEvolutionActive()
      ? "词条原文"
      : (selection.mode() === "composition" ? "编制与原文" : "词条原文");
    sections[0] = {
      ...first,
      label: first.label || modeLabel,
      actions: [
        ...(first.actions || []),
        {
          key: "ask-scribe-entity",
          label: "史官核查",
          title: selection.institutionEvolutionActive()
            ? "打开右侧 ScribeAgent 核查当前机构沿革、编制、职事与出处"
            : selection.mode() === "composition"
              ? "打开右侧 ScribeAgent 提问或核查当前年份的设官编制与员额"
              : "打开右侧 ScribeAgent 提问或核查当前年份的上下级层级与存续",
          run: () => actions.openScribeAgent({ kind: "entity", entity }),
        },
      ],
    };
  }
  const factFocus = selection.institutionEvolutionActive() ? selection.factFocus?.() : null;
  const relatedPending = Boolean(
    quoteFocus?.relatedEntityIds?.length
    && data.get().entityDetailStatus
    && quoteFocus.relatedEntityIds.some((id) => {
      const st = data.get().entityDetailStatus[id];
      return st !== "loaded" && st !== "error";
    }),
  );
  const opened = quoteFocus && (quoteFocus.fromFactInspect || detailEntities.some(item => item.id === quoteFocus.entityId))
    ? applyQuoteFocus(sections, quoteFocus, originalPending || relatedPending, shownTitles) : null;
  if (factFocus) {
    const shortCite = (raw, dictEntryId) => {
      const s = String(raw || "").trim();
      const m = /#\d+\s*《([^》\n]{1,40})》(?:\s*\(p\.(\d+)\))?/u.exec(s);
      if (m) return `《${m[1]}》${m[2] ? ` p.${m[2]}` : ""}`;
      const m2 = /[“"「]([^”"」\n]{1,40})[”"」]\s*条/u.exec(s);
      const pg = /第\s*(\d+)\s*页/u.exec(s)?.[1] || /\(p\.(\d+)\)/i.exec(s)?.[1] || "";
      if (m2) return `《${m2[1]}》${pg ? ` p.${pg}` : ""}`;
      if (s) return s.replace(/^《中国历代官制大辞典[·・]宋代卷》\s*/, "");
      return dictEntryId != null ? `辞典 #${dictEntryId}` : "";
    };
    const codeTag = factFocus.subtypeCode ? `#${factFocus.subtypeCode} ` : "";
    const badge = `${codeTag}${factFocus.subtypeLabel || "溯源事实"}`;
    const tone = factFocus.factKind === "duty"
      ? "duty"
      : factFocus.factKind === "rename"
        ? "rename"
        : factFocus.factKind === "ribbon" || factFocus.factKind === "hierarchy_ramp"
          ? "flow"
          : "staff";
    const entityChips = (factFocus.entities || []).slice(0, 3).map((chip) => ({
      id: chip.id,
      title: chip.title,
      isCurrent: Number(chip.id) === Number(entity.id),
      run: Number(chip.id) !== Number(entity.id) && actions.selectEntity ? () => actions.selectEntity(chip.id) : null,
    }));
    const rawTitle = String(factFocus.title || "").trim();
    const rawSummary = String(factFocus.summary || "").trim();
    const normStr = (v) => v.replace(/[\s→：:（()）·]/g, "");
    const extraSummary = rawSummary && !normStr(rawSummary).includes(normStr(rawTitle)) && normStr(rawSummary) !== normStr(factFocus.subtypeLabel || "")
      ? rawSummary
      : "";
    const parseCitePage = (raw) => {
      const s = String(raw || "").trim();
      const pg = /\(p\.(\d+)\)/i.exec(s)?.[1] || /第\s*(\d+)\s*页/u.exec(s)?.[1] || "";
      const title = /#\d+\s*《([^》\n]{1,40})》/u.exec(s)?.[1] || /[“"「]([^”"」\n]{1,40})[”"」]\s*条/u.exec(s)?.[1] || "";
      return { page: pg ? Number(pg) : null, title };
    };
    const activeQuoteIdx = selection.factQuoteIdx?.() || 0;
    const rawCitations = factFocus.citations || [];
    const quotes = rawCitations
      .map((c, origIdx) => {
        const parsed = (c.page != null && c.entryTitle) ? { page: Number(c.page), title: c.entryTitle } : parseCitePage(c.citation);
        const page = Number.isFinite(Number(c.page)) && Number(c.page) > 0 ? Number(c.page) : parsed.page;
        const entryTitle = String(c.entryTitle || parsed.title || "").trim();
        const shortSource = (entryTitle ? `《${entryTitle}》${page ? ` p.${page}` : ""}` : shortCite(c.citation, c.dictEntryId));
        return {
          origIdx,
          dictEntryId: c.dictEntryId ?? null,
          quotation: String(c.quotation || "").trim(),
          shortSource,
          fullSource: String(c.citation || "").trim(),
          page,
          entryTitle,
          scope: c.scope || "",
          isActive: origIdx === activeQuoteIdx,
          onSelect: actions.selectFactQuote ? () => actions.selectFactQuote(origIdx) : null,
        };
      })
      .filter((q) => q.quotation || q.shortSource)
      .slice(0, 6);
    const activeQ = quotes.find((q) => q.origIdx === activeQuoteIdx) || quotes[0] || null;
    const scanPagesFromQuotes = quotes.map((q) => q.page).filter(Number.isFinite);
    const dictScanFallback = (!scanPagesFromQuotes.length && activeQ?.dictEntryId != null && dictionary?.entryById)
      ? (dictionary.entryById(activeQ.dictEntryId)?.imagePages || [])
      : [];
    const scanPages = [...new Set([...scanPagesFromQuotes, ...dictScanFallback])];
    const onOpenScan = actions.openScan && scanPages.length
      ? () => actions.openScan({
        title: activeQ?.entryTitle || factFocus.title || entity.title,
        imagePages: activeQ?.page ? [activeQ.page, ...scanPages.filter((p) => p !== activeQ.page)] : scanPages,
      })
      : null;
    const recordIds = Array.isArray(factFocus.recordIds) ? factFocus.recordIds : [];
    const metaTags = Array.isArray(factFocus.metaTags) ? factFocus.metaTags : [];

    sections.unshift({
      key: `fact-focus-${factFocus.factKey || "active"}`,
      locatable: false,
      factCard: {
        tone,
        badge,
        time: factFocus.rawTime || "",
        eraTime: factFocus.eraTime && factFocus.eraTime !== factFocus.rawTime ? factFocus.eraTime : "",
        isBounded: factFocus.timeType === "bounded",
        quotaText: factFocus.quotaText || "",
        title: rawTitle,
        summary: extraSummary,
        entities: entityChips,
        metaTags,
        officeDutyNames: Array.isArray(factFocus.officeDutyNames) ? factFocus.officeDutyNames : [],
        recordIds,
        quotes,
        totalCitations: rawCitations.length,
        onOpenScan,
        onAskScribe: actions.openScribeAgent ? () => actions.openScribeAgent({ kind: "fact", entity, fact: factFocus }) : null,
        onClear: actions.clearFactFocus ? () => actions.clearFactFocus() : null,
      },
    });
  }
  if (opened) {
    // 打开引文出处词条：标题即该词条名，图版也换成该词条的
    const owner = [...data.entityMap.values()].find(item => item.title === opened.title);
    setDetailContent(svg, { title: opened.title, sections }, owner ? { entity: owner } : {});
  } else {
    setDetailContent(svg, { title: multiDetail ? t('host.detail.multi_focus', {count:detailEntities.length}) : entity.title, sections }, multiDetail ? {} : { entity });
  }
  const scanEntries = opened ? [opened.entry] : detailEntities.flatMap(item => {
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

/** Read-only dictionary cache shared by all detail consumers in one canvas. */
export function createDictionaryReader({ getData, onEntryLoaded, fetchEntry = fetch }) {
  const collectiveEntryCache = new Map();
  const referencedDictionaryEntries = new Map();
  let disposed = false;
function collectiveDictionaryEntry(title) {
  const direct = getData().dictionary?.[title];
  if (direct) return { ...direct, title };
  if (collectiveEntryCache.has(title)) return collectiveEntryCache.get(title);
  collectiveEntryCache.set(title, null);
  fetchEntry(`/api/dictionary/entry?title=${encodeURIComponent(title)}`, { cache: "no-store" })
    .then(response => response.ok ? response.json() : null)
    .then(entry => {
      if (!entry || entry.error) return;
      collectiveEntryCache.set(title, entry);
      if (!disposed) onEntryLoaded();
    }).catch(() => collectiveEntryCache.delete(title));
  return null;
}

function entityDictionary(entity) {
  const resolved = resolveEntityDictionary(getData(), entity || {});
  if (entity?.identityStatus === "local") return { ...resolved, collectiveEntries: [] };
  const collectiveEntries = collectiveDictionaryTitles(getData(), entity?.id)
    .map(collectiveDictionaryEntry).filter(Boolean);
  return { ...resolved, collectiveEntries };
}

function entityNameHighlightTerms(entity) {
  if (!entity?.title) return [];
  const resolvedDictionary = entityDictionary(entity);
  const sources = resolvedDictionary.via ? resolvedDictionary.sourceEntries : [];
  return [...new Set([
    entity.title,
    ...sources.flatMap((entry) => mentionNames(entity.title, entry.title)),
  ])];
}

/** 按词条名（同名词条再按页码）读取并缓存辞典原文。 */
function referencedDictionaryEntry(title, page = "") {
  const key = dictionarySourceKey(title, page);
  const cached = referencedDictionaryEntries.get(key);
  if (cached) return cached;
  const state = { status: "loading", entry: null };
  referencedDictionaryEntries.set(key, state);
  const pageQuery = String(page ?? "").trim() ? `&page=${encodeURIComponent(String(page).trim())}` : "";
  fetchEntry(`/api/dictionary/entry?title=${encodeURIComponent(title)}${pageQuery}`, { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((entry) => {
      state.status = entry && !entry.error ? "loaded" : "missing";
      state.entry = entry && !entry.error ? entry : null;
    })
    .catch(() => { state.status = "missing"; })
    .finally(() => {
      if (!disposed) onEntryLoaded();
    });
  return state;
}
  return { entityDictionary, entityNameHighlightTerms, referencedDictionaryEntry,
    dispose() { disposed = true; } };
}

/** Scan viewer state and viewport placement are independent of the SVG renderer. */
export function useDictionaryScan(getHost) {
  const viewer=ref(null),entry=ref({pages:[],title:''});
  function open(source) {
    const pages=(source?.imagePages||[]).filter(page=>Number.isFinite(Number(page)));
    if(!pages.length)return;
    entry.value={pages,title:source.title||''};
    nextTick(()=>viewer.value?.open(pages[0]));
  }
  function placement() {
    const rect=getHost()?.getBoundingClientRect();
    if(!rect)return null;
    const left=rect.left+rect.width*0.25;
    return {left,right:Math.min(rect.right-16,left+720),top:rect.top+rect.height*0.16,bottom:rect.top+rect.height*0.8};
  }
  return {viewer,entry,open,placement};
}

/** Relation selection owns no layout: expand and year changes are semantic callbacks. */
export function createRelationSelection({ data, selection, actions }) {
function appendLinkHitArea(layer, polylines, segment, edge, encoding) {
  const hit = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  hit.setAttribute("class", "dynamic-tree-link-hit");
  hit.setAttribute("points", segment.map((point) => point.join(",")).join(" "));
  hit.setAttribute("fill", "none");
  hit.setAttribute("stroke", "transparent");
  hit.setAttribute("stroke-width", "12");
  hit.setAttribute("pointer-events", "stroke");
  hit.style.cursor = "pointer";
  const parent = data.entities().get(edge.parent);
  const child = data.entities().get(edge.child);
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = t('host.detail.edge_evidence', {parent:parent?.title || edge.parent,child:child?.title || edge.child,description:translateLabel(encoding.description)});
  hit.setAttribute("role", "button");
  hit.setAttribute("tabindex", "0");
  hit.setAttribute("aria-label", title.textContent);
  hit.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    selectHierarchyLink(edge);
  });
  hit.appendChild(title);
  const selected = () => polylines.some(polyline => polyline.classList.contains("is-selected-relation"));
  hit.addEventListener("mouseenter", () => {
    if (selected()) return;
    polylines.forEach(polyline => { polyline.style.stroke = "#563905"; polyline.style.strokeWidth = "2px"; });
  });
  hit.addEventListener("mouseleave", () => {
    if (selected()) return;
    polylines.forEach(polyline => { polyline.style.removeProperty("stroke"); polyline.style.removeProperty("stroke-width"); });
  });
  hit.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    selectHierarchyLink(edge);
  });
  layer.appendChild(hit);
}

function hierarchyLinkRelationIds(edge) {
  return (edge.sourceRelationIds?.length ? edge.sourceRelationIds : [edge.id]).filter((id) => id != null);
}

function selectHierarchyLink(edge) {
  const current = selection.link.value;
  const deselect = current?.parentId === edge.parent && current?.childId === edge.child;
  selection.link.value = deselect ? null : { parentId: edge.parent, childId: edge.child, edge };
  selection.relation.value = null;
  const relationIds = hierarchyLinkRelationIds(edge);
  actions.select( deselect ? null : {
    kind: "relation",
    id: relationIds[0],
    entityId: edge.child,
    relatedEntityIds: [edge.parent, edge.viaCollective].filter((id) => id != null),
    item: { evidenceKeys: relationIds.map((id) => `R${id}`), hierarchyLink: true },
  });
  actions.resetScroll();
  actions.refresh();
}

function hierarchyLinkDetailPayload() {
  const link = selection.link.value;
  const edge = (data.snapshot()?.hierarchyEdges || [])
    .find((item) => item.parent === link?.parentId && item.child === link?.childId);
  if (!edge) return null;
  const via = edge.viaCollective != null ? data.entities().get(edge.viaCollective) : null;
  return relationBasisPayload({
    source: data.entities().get(edge.parent),
    target: data.entities().get(edge.child),
    via,
    relationIds: hierarchyLinkRelationIds(edge),
    relationLabel: via ? t('host.detail.via_collective', {title:via.title}) : translateLabel("上下级机构"),
    timeEvidence: hierarchyTimeEncoding(edge, data.timepoints(), new Map((data.get().timelineRelations || []).map(row => [String(row.id), row])), data.entities(), data.snapshot()?.moment).description,
  });
}

function stripRelationDetailPayload() {
  const relation = selection.relation.value;
  if (!relation) return null;
  return relationBasisPayload({
    source: data.entities().get(relation.source),
    target: data.entities().get(relation.target),
    relationIds: [relation.id],
    relationLabel: translateLabel(relation.display_relation_type || relation.relation_type || "关联"),
  });
}

function selectStripRelation(relation, year) {
  if (!relation) return;
  selection.link.value = null;
  selection.relation.value = relation;
  const keepSelected = selection.entityId.value;
  const ends = [relation.source, relation.target].map((id) => data.entities().get(id)).filter((entity) => entity?.type === "机构");
  const reveal = () => {
    selection.entityId.value = keepSelected;
    if (selection.mode.value === "hierarchy") actions.reveal(ends);
  };
  actions.select( {
    kind: "relation",
    id: relation.id,
    entityId: relation.target,
    relatedEntityIds: [relation.source].filter((id) => id != null),
    item: { evidenceKeys: [relation.evidence_key || `R${relation.id}`] },
  });
  actions.resetScroll();
  const [start, end] = selection.range.value;
  if (Number.isFinite(year) && !(start === year && end === year)) {
    actions.commitRange([year, year], { beforeRender: reveal });
    return;
  }
  reveal();
  actions.refresh();
}

function relationBasisPayload(options) {
  return buildRelationEvidence(options, { data: data.get(), entityMap: data.entities(), timepointRowById: data.timepoints(),
    timepointOwner: data.pointOwner, entityDictionary: data.dictionary, year: data.year() });
}
return {appendLinkHitArea,hierarchyLinkRelationIds,selectHierarchyLink,hierarchyLinkDetailPayload,stripRelationDetailPayload,selectStripRelation,relationBasisPayload};
}
