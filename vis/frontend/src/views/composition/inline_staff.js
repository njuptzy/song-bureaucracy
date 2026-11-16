import * as d3 from 'd3';
import { staffEdgeStateOf } from '../../domain/staff_state.js';
import { INLINE_COMPOSITION } from '../../layout/inline_composition.js';

/** Render officers and a single opened page; selection/navigation are host actions. */
export function renderInlineStaff({ compositionContent, officialTemplate, pageTemplate,
  geometry, entity, entities, data, snapshot, selection, presentation, actions }) {
  const titleOf = id => entities.get(id)?.title || `#${id}`;
  const selectedOfficial = geometry.selectedIndex >= 0
    ? entities.get(geometry.staff[geometry.selectedIndex].official)
    : null;
  const values = selectedOfficial ? presentation.detailValues(selectedOfficial) : null;
  geometry.staff.forEach((edge, index) => {
    if (!officialTemplate) return;
    const group = officialTemplate.cloneNode(true);
    const label = group.querySelector('[data-glyph-part="staff-label"]');
    const offsetX = geometry.barX(index) - INLINE_COMPOSITION.barX;
    group.setAttribute("transform", `translate(${offsetX} 0)`);
    for (const bar of group.querySelectorAll("rect")) {
      bar.setAttribute("y", String(INLINE_COMPOSITION.barY));
      bar.setAttribute("width", String(INLINE_COMPOSITION.barWidth));
      bar.setAttribute("height", String(INLINE_COMPOSITION.barHeight));
    }
    const officialTitleText = titleOf(edge.official);
    presentation.fitVerticalBarLabel(label, officialTitleText, group.querySelector('[data-glyph-part="staff-frame"]'));
    const quota = group.querySelector('[data-glyph-part="staff-quota"]');
    const person = group.querySelector('[data-glyph-part="staff-person"]');
    presentation.fitQuotaLabel(quota, person, edge, group.querySelector('[data-glyph-part="staff-frame"]'));
    const isSelected = entity.id === selection.expandedDetailId && edge.official === selection.inlineDetailOfficialId;
    label.style.fill = isSelected ? "#866d6d" : "#351704";
    const isJumpTarget = isSelected && edge.official === selection.jumpHighlightOfficialId;
    group.style.cursor = "pointer";
    if (edge.ghostRemoved) {
      // 本步撤去的编制保留虚影样式，也允许点击核对详情。
      group.classList.add("inline-official-ghost");
      group.style.cursor = "pointer";
      group.style.pointerEvents = "auto";
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        // 虚线留给“可能”；撤去的编制只用朱红淡框与“撤”字标出。
        bar.style.opacity = "0.4";
        bar.style.stroke = "#a23a26";
        bar.style.strokeOpacity = "0.6";
        bar.style.strokeDasharray = "";
      }
      label.style.opacity = "0.45";
      if (quota) quota.style.opacity = "0.45";
      if (person) person.style.opacity = "0.45";
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "400";
      tag.style.fill = "#a23a26";
      tag.textContent = "撤";
      group.appendChild(tag);
      compositionContent.appendChild(group);
      return;
    }
    const stageMark = edge.deferredYear == null ? presentation.staffMarks(entity.id).get(edge.official) : null;
    if (stageMark) {
      // 本段新增或员额变化的编制：书脊描朱红边框，顶端标“新”/“改”。
      group.classList.add("inline-official-stage-change");
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.stroke = "#a23a26";
        bar.style.strokeWidth = "1.6";
        bar.style.strokeDasharray = "";
      }
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "400";
      tag.style.fill = "#a23a26";
      tag.textContent = stageMark.short;
      group.appendChild(tag);
      const tagTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      tagTitle.textContent = `${officialTitleText}：${stageMark.text}`;
      group.appendChild(tagTitle);
    }
    if (edge.deferredYear == null && !edge.ghostRemoved && snapshot) {
      // 编制的确定程度与机构框同一编码：可能画虚线框，推定、弱推定框线淡到 55%、20%；官名与员额保持清晰。
      const state = staffEdgeStateOf(data, snapshot, edge);
      group.dataset.staffState = state;
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        if (state === "possible") bar.style.strokeDasharray = "4 3";
        if (state === "presumed") bar.style.strokeOpacity = "0.55";
        if (state === "weak") bar.style.strokeOpacity = "0.2";
      }
    }
    if (edge.deferredYear != null) {
      group.classList.add("inline-official-deferred");
      // 只淡化书脊底色与官名，年份提示保持实色，保证小尺寸下可读。
      // 虚线与淡框留给确定程度，占位书脊不画外框，只写“某年始见”。
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.stroke = "none";
        bar.style.opacity = isSelected ? "0.9" : "0.55";
      }
      label.style.opacity = isSelected ? "1" : "0.6";
      const bar = group.querySelector('[data-glyph-part="staff-frame"]');
      const barBottom = Number(bar?.getAttribute("y")) + Number(bar?.getAttribute("height"));
      if (quota && Number.isFinite(barBottom)) {
        presentation.setText(quota, edge.deferredShort ?? String(edge.deferredYear));
        quota.style.fontSize = "9px";
        quota.style.fontWeight = "400";
        quota.style.fill = "#7a3b1e";
        quota.setAttribute("y", String(barBottom - 13));
      }
      if (person && Number.isFinite(barBottom)) {
        presentation.setText(person, edge.deferredSuffix ?? "年始见");
        person.style.display = "";
        person.style.fontSize = "8px";
        person.style.fill = "#7a3b1e";
        person.setAttribute("y", String(barBottom - 3));
      }
      const hintTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      hintTitle.textContent = `${officialTitleText}：本机构此时尚无编制记录，`
        + `最早一批编制关系锚定于${edge.deferredText ?? `${edge.deferredYear}年`}`
        + `${edge.staff_quota ? `（${edge.staff_quota}人${edge.staff_type ? `，${edge.staff_type}` : ""}）` : ""}。`
        + (edge.deferredSuffix === "始见" ? "" : "若原文员额为概述性记载，锚定时间可能偏晚，待核。");
      group.appendChild(hintTitle);
    }
    group.classList.toggle("inline-official-selected", isSelected);
    group.setAttribute("aria-pressed", String(isSelected));
    group.setAttribute("role", "button");
    if (isSelected) {
      for (const bar of group.querySelectorAll('[data-glyph-part="staff-frame"]')) {
        bar.style.fill = "#d9c5a2";
        bar.style.fillOpacity = "1";
        bar.style.stroke = "#795325";
        bar.style.strokeWidth = "2";
        bar.style.opacity = "1";
      }
      label.style.fill = "#563905";
      label.style.fontWeight = "400";
      label.style.opacity = "1";
    }
    d3.select(group).on("click.inline-official", (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.selectOfficial(entity.id, edge.official, isSelected);
    });
    compositionContent.appendChild(group);
    if (isJumpTarget) {
      const bar = group.querySelector('[data-glyph-part="staff-frame"]') || group.querySelector("rect");
      const barX = Number(bar?.getAttribute("x"));
      const box = Number.isFinite(barX)
        ? {
          x: barX,
          y: INLINE_COMPOSITION.barY,
          width: INLINE_COMPOSITION.barWidth,
          height: INLINE_COMPOSITION.barHeight,
        }
        : null;
      if (box) {
        const pulsing = performance.now() - selection.jumpHighlightStartedAt < selection.jumpHighlightPulseMs;
        for (const [className, inset] of [["jump-highlight-halo", 4], ["jump-highlight-ring", 1.5]]) {
          const ring = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          ring.classList.add(className);
          if (pulsing) ring.classList.add("pulsing");
          ring.setAttribute("x", String(box.x - inset));
          ring.setAttribute("y", String(box.y - inset));
          ring.setAttribute("width", String(box.width + inset * 2));
          ring.setAttribute("height", String(box.height + inset * 2));
          ring.setAttribute("rx", String(inset));
          ring.setAttribute("aria-hidden", "true");
          group.appendChild(ring);
        }
      }
    }
  });

  if (selectedOfficial && pageTemplate && values) {
    const pageX = geometry.barX(geometry.selectedIndex) + INLINE_COMPOSITION.pageXOffset;
    pageTemplate.setAttribute("transform", `translate(${pageX - 812.52} 0)`);
    for (const [index, pageRect] of [...pageTemplate.querySelectorAll("rect")].entries()) {
      pageRect.setAttribute("y", String(INLINE_COMPOSITION.barY + (index ? 4 : 0)));
      pageRect.setAttribute("width", String(INLINE_COMPOSITION.pageWidth));
      pageRect.setAttribute("height", String(INLINE_COMPOSITION.barHeight - (index ? 8 : 0)));
    }
    const description = pageTemplate.querySelector('[data-glyph-part="duty-text"]');
    description.setAttribute(
      "transform",
      `translate(${812.52 + INLINE_COMPOSITION.pageWidth - 12} ${INLINE_COMPOSITION.barY + 10})`
    );
    description.style.fontSize = "9px";
    pageTemplate.dataset.inlineOfficialPage = String(selectedOfficial.id);
    presentation.updatePage(pageTemplate);
    compositionContent.appendChild(pageTemplate);
  }


}
