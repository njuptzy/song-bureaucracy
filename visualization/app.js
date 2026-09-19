/* 职官演变审查界面：按辞典条目逐条审查，原文与结构化数据双向联动。 */

const state = {
  entries: [],
  entities: [],
  meta: null,
  currentEntryId: null,
  currentEntityModalId: null,
  currentEntityModalData: null,
  visibleRelationTypes: new Set(["上下级机构", "编制隶属", "前后演变", "统称与实例"]),
  reviewedTimepointIds: new Set(),
  reviewedRelationshipIds: new Set(),
  filterText: "",
  onlyIssues: false,
  filterIssueType: null,
  showRecords: false,
  showDeletedRelations: false,
  relationEditStatus: null,
};

const RELATION_TYPE_ORDER = ["上下级机构", "编制隶属", "前后演变", "统称与实例"];

const $ = (id) => document.getElementById(id);
const entityEmbedMode = new URLSearchParams(location.search).get("embed") === "entity";
if (entityEmbedMode) document.body.classList.add("entity-embed");

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderBuildRecords(records) {
  if (!state.showRecords || !records || !records.length) return "";
  const items = records
    .map(
      (br) => `
      <div class="build-record">
        <span class="br-source">${escapeHtml(br.source_entry || "?")}${br.source_page ? ` p${escapeHtml(br.source_page)}` : ""}</span>
        <span class="br-decision">${escapeHtml(br.decision)}</span>
      </div>`
    )
    .join("");
  return `<div class="build-records">${items}</div>`;
}

function renderRecordToggle() {
  const button = $("toggleRecords");
  if (!button) return;
  button.textContent = state.showRecords ? "隐藏 record" : "显示 record";
  button.classList.toggle("record-toggle-active", state.showRecords);
}

function refreshCurrentView() {
  renderRecordToggle();
  if (state.currentEntryId !== null) selectEntry(state.currentEntryId);
}

async function fetchJson(url) {
  const resp = await fetch(url);
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || resp.statusText);
  return data;
}

async function postJson(url, body) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  let data = {};
  try {
    data = await resp.json();
  } catch {
    data = {};
  }
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

/* ---------------- 关系软删除 ---------------- */

function relationSummaryText(rel) {
  const arrow = rel.role === "subject" ? "→" : "←";
  const other = rel.other_entity_title || "?";
  return `${rel.relation_type || "关系"} ${arrow} ${other}`;
}

function relationEditsEnabled() {
  return Boolean(state.meta?.relationship_edits?.enabled);
}

/** 删除是软删除：Relationships 行与它的引用、构建记录都保留，可再恢复。 */
async function deleteRelationship(relId, summary) {
  const reason = window.prompt(
    `删除关系 #${relId}（${summary}）\n\n` +
      "这是软删除：关系行、它的引用与构建记录都会保留，之后可以恢复。\n" +
      "请填写删除理由（必填）：",
    ""
  );
  if (reason === null) return;
  if (!reason.trim()) {
    window.alert("必须填写删除理由，本次未删除。");
    return;
  }
  await runRelationEdit(`/api/relationships/${relId}/delete`, { reason, actor: "review-ui" }, "删除");
}

async function restoreRelationship(relId, summary) {
  const reason = window.prompt(
    `恢复关系 #${relId}（${summary}）\n\n可填写恢复理由（可留空）：`,
    ""
  );
  if (reason === null) return;
  await runRelationEdit(`/api/relationships/${relId}/restore`, { reason, actor: "review-ui" }, "恢复");
}

async function runRelationEdit(url, body, label) {
  try {
    const result = await postJson(url, body);
    const events = result.deactivated_event_ids || result.reactivated_event_ids || [];
    state.relationEditStatus = {
      error: false,
      text: `${label}成功：关系 #${result.relationship.id}${
        events.length ? `，同步${label === "删除" ? "停用" : "恢复"}派生事件 ${events.length} 条` : ""
      }${result.backup ? `；检查点 ${result.backup.split("/").pop()}` : ""}`,
    };
    state.meta = await fetchJson("/api/meta");
    if (state.currentEntityModalId !== null) {
      await openEntityModal(state.currentEntityModalId);
    }
    renderMeta();
  } catch (err) {
    state.relationEditStatus = { error: true, text: `${label}失败：${err.message}` };
    renderModalToolbar();
  }
}

/* ---------------- 顶栏 ---------------- */

function renderMeta() {
  const m = state.meta;
  $("dbPath").textContent = m.entry_db;
  $("metaCounts").innerHTML = Object.entries(m.counts)
    .map(([k, v]) => `<span class="count-pill">${escapeHtml(k)} <b>${v}</b></span>`)
    .join("");
  const deleted = m.relationship_edits?.deleted_count || 0;
  if (deleted) {
    $("metaCounts").innerHTML +=
      `<span class="count-pill count-pill-deleted" title="软删除的关系仍保留在库中，可恢复">` +
      `已删除关系 <b>${deleted}</b></span>`;
  }

  const chips = Object.entries(m.issue_counts)
    .sort((a, b) => b[1] - a[1])
    .map(
      ([type, n]) => `
      <button class="chip ${state.filterIssueType === type ? "chip-active" : ""}" data-type="${type}">
        ${escapeHtml(m.issue_labels[type] || type)} <b>${n}</b>
      </button>`
    )
    .join("");
  $("issueChips").innerHTML =
    `<span class="chip chip-total">问题总数 <b>${m.issue_total}</b></span>` + chips;

  $("issueChips").querySelectorAll(".chip[data-type]").forEach((el) => {
    el.addEventListener("click", () => {
      state.filterIssueType = state.filterIssueType === el.dataset.type ? null : el.dataset.type;
      renderMeta();
      renderEntryList();
    });
  });
}

/* ---------------- 左栏：条目列表 ---------------- */

function entryVisible(e) {
  const q = state.filterText.trim();
  if (q && !(`${e.title}`.includes(q) || `${e.page}`.includes(q))) return false;
  if (state.onlyIssues && e.issue_count === 0) return false;
  if (state.filterIssueType && !e.issue_types.includes(state.filterIssueType)) return false;
  return true;
}

function matchingEntities() {
  const q = state.filterText.trim();
  if (!q || state.onlyIssues || state.filterIssueType) return [];
  return state.entities
    .filter((entity) => `${entity.title}`.includes(q) || `${entity.id}` === q)
    .map((entity, index) => ({
      entity,
      index,
      // “礼部”应优先命中原词条实体“尚书省礼部”，而不是“礼部尚书”。
      // 后缀匹配只用于检索排序，不生成别名，也不改变数据库标题。
      score: `${entity.title}` === q
        ? 0
        : `${entity.title}`.endsWith(q)
          ? 1
          : `${entity.title}`.startsWith(q)
            ? 2
            : 3,
    }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ entity }) => entity);
}

async function selectSearchedEntity(entity) {
  state.filterText = entity.title;
  if ($("entrySearch")) $("entrySearch").value = entity.title;
  renderEntryList();
  if (entity.primary_entry_id !== null) {
    await selectEntry(entity.primary_entry_id);
  }
  await openEntityModal(entity.id);
}

function renderEntryList() {
  const rows = state.entries.filter(entryVisible);
  const entityRows = matchingEntities();
  const unlinked = state.meta.unlinked_entities.length || state.meta.unlinked_issue_count;
  let html = "";
  if (unlinked && !state.filterText && !state.filterIssueType) {
    html += `
      <div class="entry-item entry-unlinked ${state.currentEntryId === "unlinked" ? "selected" : ""}"
           data-id="unlinked">
        <span class="entry-name">⚠ 未关联条目的实体 / 问题</span>
        <span class="badges">
          <span class="badge badge-entity">${state.meta.unlinked_entities.length} 实体</span>
          ${state.meta.unlinked_issue_count ? `<span class="badge badge-issue">${state.meta.unlinked_issue_count} 问题</span>` : ""}
        </span>
      </div>`;
  }
  if (entityRows.length) {
    html += `<div class="search-section-title">结构化实体</div>`;
    html += entityRows
      .map(
        (entity) => `
      <div class="entry-item entity-search-item" data-entity-id="${entity.id}">
        <span class="entry-name">${escapeHtml(entity.title)} <span class="entry-page">#${entity.id}</span>${entity.primary_entry_title ? `<small class="entity-source">来源：${escapeHtml(entity.primary_entry_title)} p${escapeHtml(entity.primary_entry_page)}</small>` : `<small class="entity-source">未关联辞典词条</small>`}</span>
        <span class="badges"><span class="badge badge-entity">${escapeHtml(entity.type || "实体")}</span></span>
      </div>`
      )
      .join("");
  }
  if (state.filterText.trim() && rows.length) {
    html += `<div class="search-section-title">辞典词条</div>`;
  }
  html += rows
    .map(
      (e) => `
      <div class="entry-item ${state.currentEntryId === e.id ? "selected" : ""}" data-id="${e.id}">
        <span class="entry-name"><span class="entry-no" title="对应 records_${e.record_no}_*.json">#${e.record_no}</span>${escapeHtml(e.title)} <span class="entry-page">p${escapeHtml(e.page)}</span></span>
        <span class="badges">
          ${e.entity_count ? `<span class="badge badge-entity">${e.entity_count} 实体</span>` : `<span class="badge badge-none">无数据</span>`}
          ${e.issue_count ? `<span class="badge badge-issue">${e.issue_count} 问题</span>` : ""}
        </span>
      </div>`
    )
    .join("");
  $("entryList").innerHTML = html || `<p class="placeholder-tip">没有符合条件的条目</p>`;
  $("entryList").querySelectorAll(".entry-item").forEach((el) => {
    el.addEventListener("click", () => {
      if (el.dataset.entityId) {
        const entity = state.entities.find((item) => String(item.id) === el.dataset.entityId);
        if (entity) selectSearchedEntity(entity);
        return;
      }
      selectEntry(el.dataset.id);
    });
  });
}

/* ---------------- 中栏：原文 + 高亮 ---------------- */

function renderTextWithHighlights(text, highlights) {
  if (!text) return `<p class="placeholder-tip">（无原文）</p>`;
  // 后端高亮区间按 Unicode 码点计算，必须用码点数组切片（生僻字占两个 UTF-16 单元）
  const chars = [...text];
  const points = new Set([0, chars.length]);
  highlights.forEach((h) => {
    points.add(Math.max(0, Math.min(h.start, chars.length)));
    points.add(Math.max(0, Math.min(h.end, chars.length)));
  });
  const sorted = [...points].sort((a, b) => a - b);
  let html = "";
  for (let i = 0; i < sorted.length - 1; i++) {
    const [s, e] = [sorted[i], sorted[i + 1]];
    if (s >= e) continue;
    const cover = highlights.filter((h) => h.start <= s && e <= h.end);
    const seg = escapeHtml(chars.slice(s, e).join(""));
    if (cover.length) {
      const cids = cover.map((h) => h.citation_id).join(",");
      const partial = cover.every((h) => h.status === "partial");
      html += `<mark class="hl ${partial ? "hl-partial" : ""}" data-cids="${cids}">${seg}</mark>`;
    } else {
      html += seg;
    }
  }
  return html;
}

function bindHighlightEvents(container) {
  container.querySelectorAll("mark.hl").forEach((el) => {
    el.addEventListener("click", () => {
      const cid = el.dataset.cids.split(",")[0];
      const cite = document.querySelector(`.citation[data-cid="${cid}"]`);
      if (cite) {
        cite.scrollIntoView({ behavior: "smooth", block: "center" });
        flash(cite);
      }
    });
  });
}

function flash(el) {
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1200);
}

function focusHighlight(citationId, textRoot) {
  const root = textRoot || $("entryText");
  root.querySelectorAll("mark.hl.active").forEach((m) => m.classList.remove("active"));
  const marks = [...root.querySelectorAll("mark.hl")].filter((m) =>
    m.dataset.cids.split(",").includes(String(citationId))
  );
  marks.forEach((m) => m.classList.add("active"));
  if (marks.length) marks[0].scrollIntoView({ behavior: "smooth", block: "center" });
}

/* ---------------- 右栏：实体卡片 / 时间线 ---------------- */

function renderCitation(c, currentEntryId) {
  const inThisEntry = c.entry_id !== null && c.entry_id === currentEntryId;
  const badges = [];
  if (c.conflict_flag) badges.push(`<span class="tag tag-red">冲突</span>`);
  if (c.entry_id === null) {
    badges.push(`<span class="tag tag-red">出处未关联</span>`);
  } else if (c.quotation && !c.match) {
    badges.push(`<span class="tag tag-red">原文匹配失败</span>`);
  } else if (c.match && c.match.status === "partial") {
    badges.push(`<span class="tag tag-orange">部分匹配</span>`);
  }
  if (c.entry_id !== null && !inThisEntry) {
    badges.push(
      `<span class="tag tag-gray">出自 ${escapeHtml(c.entry_title)} p${escapeHtml(c.entry_page)}</span>`
    );
  }
  return `
    <div class="citation ${inThisEntry && c.match ? "citation-linked" : ""}" data-cid="${c.id}">
      <div class="citation-quote"><span class="cite-id">#${c.id}</span>${escapeHtml(c.quotation || "（无原文片段）")}</div>
      <div class="citation-src">${escapeHtml(c.citation || "（无出处）")} ${badges.join(" ")}</div>
      ${c.note ? `<div class="citation-note">备注：${escapeHtml(c.note)}</div>` : ""}
      ${renderBuildRecords(c.build_records)}
    </div>`;
}

function relationText(rel) {
  const arrow = rel.role === "subject" ? "→" : "←";
  const other = `${escapeHtml(rel.other_entity_title || "?")}<span class="tp-ref">@${escapeHtml(rel.other_time || "?")}</span>`;
  const extra = [];
  if (rel.staff_quota != null) extra.push(`编制 ${rel.staff_quota} 人`);
  if (rel.staff_type) extra.push(escapeHtml(rel.staff_type));
  return `<b>${escapeHtml(rel.relation_type || "关系")}</b> ${arrow} ${other}
    ${extra.length ? `<span class="rel-extra">（${extra.join("，")}）</span>` : ""}`;
}

function reviewedTimepointsStorageKey() {
  return `song-bureaucracy:reviewed-timepoints:${state.meta?.entry_db || "default"}`;
}

function loadReviewedTimepoints() {
  try {
    const ids = JSON.parse(localStorage.getItem(reviewedTimepointsStorageKey()) || "[]");
    state.reviewedTimepointIds = new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    state.reviewedTimepointIds = new Set();
  }
}

function saveReviewedTimepoints() {
  const value = JSON.stringify(
    [...state.reviewedTimepointIds].sort((a, b) => Number(a) - Number(b))
  );
  try {
    localStorage.setItem(reviewedTimepointsStorageKey(), value);
  } catch {
    // 内嵌模式下部分浏览器会限制第三方 localStorage。
    // 此时仍保留当前页面内的确认状态，不让存储异常阻断复选框交互。
  }
}

function reviewedRelationshipsStorageKey() {
  return `song-bureaucracy:reviewed-relationships:${state.meta?.entry_db || "default"}`;
}

function loadReviewedRelationships() {
  try {
    const ids = JSON.parse(localStorage.getItem(reviewedRelationshipsStorageKey()) || "[]");
    state.reviewedRelationshipIds = new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    state.reviewedRelationshipIds = new Set();
  }
}

function saveReviewedRelationships() {
  const value = JSON.stringify(
    [...state.reviewedRelationshipIds].sort((a, b) => Number(a) - Number(b))
  );
  try {
    localStorage.setItem(reviewedRelationshipsStorageKey(), value);
  } catch {
    // 内嵌模式下部分浏览器会限制第三方 localStorage。
    // 此时仍保留当前页面内的确认状态，不让存储异常阻断复选框交互。
  }
}

function uniqueModalTimepoints() {
  const seen = new Set();
  const timepoints = [];
  for (const tp of state.currentEntityModalData?.timepoints || []) {
    const key = tp.id == null ? `missing:${timepoints.length}` : `id:${tp.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    timepoints.push(tp);
  }
  return timepoints;
}

function uniqueModalRelationships() {
  const seen = new Set();
  const relationships = [];
  for (const tp of state.currentEntityModalData?.timepoints || []) {
    for (const rel of tp.relationships || []) {
      const key = rel.id == null ? `missing:${tp.id}:${relationships.length}` : `id:${rel.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      relationships.push(rel);
    }
  }
  return relationships;
}

function modalRelationTypes() {
  const types = new Set(uniqueModalRelationships().map((rel) => rel.relation_type || "关系"));
  return [
    ...RELATION_TYPE_ORDER.filter((type) => types.has(type)),
    ...[...types].filter((type) => !RELATION_TYPE_ORDER.includes(type)).sort(),
  ];
}

function renderModalToolbar() {
  const toolbar = $("modalToolbar");
  if (!toolbar) return;
  const timepoints = uniqueModalTimepoints();
  const relationships = uniqueModalRelationships();
  const types = modalRelationTypes();
  const counts = new Map();
  relationships.forEach((rel) => {
    const type = rel.relation_type || "关系";
    counts.set(type, (counts.get(type) || 0) + 1);
  });
  const reviewedTimepoints = timepoints.filter(
    (tp) => tp.id != null && state.reviewedTimepointIds.has(String(tp.id))
  ).length;
  const activeRelationships = relationships.filter((rel) => !rel.deleted);
  const deletedCount = relationships.length - activeRelationships.length;
  const reviewedRelationships = activeRelationships.filter(
    (rel) => rel.id != null && state.reviewedRelationshipIds.has(String(rel.id))
  ).length;

  const status = state.relationEditStatus;
  toolbar.innerHTML = `
    <div class="relation-filters">
      <span class="modal-toolbar-label">显示关系：</span>
      ${types
        .map(
          (type) => `
        <label class="relation-filter">
          <input type="checkbox" data-relation-type="${escapeHtml(type)}" ${
            state.visibleRelationTypes.has(type) ? "checked" : ""
          }>
          <span>${escapeHtml(type)}</span><b>${counts.get(type) || 0}</b>
        </label>`
        )
        .join("")}
      ${
        deletedCount
          ? `<button type="button" class="record-toggle ${
              state.showDeletedRelations ? "record-toggle-active" : ""
            }" data-toggle-deleted="1">${
              state.showDeletedRelations ? "隐藏" : "显示"
            }已删除关系 ${deletedCount}</button>`
          : ""
      }
      ${status ? `<span class="rel-edit-status ${status.error ? "is-error" : ""}">${escapeHtml(status.text)}</span>` : ""}
    </div>
    <div class="review-progress">
      <span>时间点已确认 <b>${reviewedTimepoints}</b> / ${timepoints.length}</span>
      <span class="review-progress-sep">·</span>
      <span>关系已确认 <b>${reviewedRelationships}</b> / ${activeRelationships.length}</span>
    </div>`;

  toolbar.querySelectorAll("input[data-relation-type]").forEach((input) => {
    input.addEventListener("change", () => {
      const type = input.dataset.relationType;
      if (input.checked) state.visibleRelationTypes.add(type);
      else state.visibleRelationTypes.delete(type);
      renderModalTimeline();
    });
  });
  const toggleDeleted = toolbar.querySelector("[data-toggle-deleted]");
  if (toggleDeleted) {
    toggleDeleted.addEventListener("click", () => {
      state.showDeletedRelations = !state.showDeletedRelations;
      renderModalTimeline();
    });
  }
}

function bindTimepointReviewEvents() {
  $("modalTimeline").querySelectorAll("input[data-review-tp-id]").forEach((input) => {
    input.addEventListener("change", () => {
      const tpId = input.dataset.reviewTpId;
      if (input.checked) state.reviewedTimepointIds.add(tpId);
      else state.reviewedTimepointIds.delete(tpId);
      saveReviewedTimepoints();
      $("modalTimeline").querySelectorAll(".timepoint[data-tp-id]").forEach((row) => {
        if (row.dataset.tpId !== tpId) return;
        row.classList.toggle("timepoint-reviewed", input.checked);
        const checkbox = row.querySelector("input[data-review-tp-id]");
        if (checkbox) checkbox.checked = input.checked;
      });
      renderModalToolbar();
    });
  });
}

function bindRelationshipReviewEvents() {
  $("modalTimeline").querySelectorAll("input[data-review-rel-id]").forEach((input) => {
    input.addEventListener("change", () => {
      const relId = input.dataset.reviewRelId;
      if (input.checked) state.reviewedRelationshipIds.add(relId);
      else state.reviewedRelationshipIds.delete(relId);
      saveReviewedRelationships();
      $("modalTimeline").querySelectorAll(".relation[data-rel-id]").forEach((row) => {
        if (row.dataset.relId !== relId) return;
        row.classList.toggle("relation-reviewed", input.checked);
        const checkbox = row.querySelector("input[data-review-rel-id]");
        if (checkbox) checkbox.checked = input.checked;
      });
      renderModalToolbar();
    });
  });
}

/** 关系软删除：按钮代理在容器上，重绘后无需重新绑定。 */
function bindRelationEditEvents() {
  const root = $("modalTimeline");
  if (!root || root.dataset.relEditBound === "1") return;
  root.dataset.relEditBound = "1";
  root.addEventListener("click", (ev) => {
    const del = ev.target.closest("[data-rel-delete]");
    const restore = ev.target.closest("[data-rel-restore]");
    if (!del && !restore) return;
    ev.preventDefault();
    ev.stopPropagation();
    const button = del || restore;
    const relId = Number(button.dataset.relDelete || button.dataset.relRestore);
    const rel = uniqueModalRelationships().find((item) => item.id === relId);
    const summary = rel ? relationSummaryText(rel) : "关系";
    if (del) deleteRelationship(relId, summary);
    else restoreRelationship(relId, summary);
  });
}

function renderModalTimeline() {
  const e = state.currentEntityModalData;
  if (!e) return;
  $("modalTimeline").innerHTML =
    (e.chain_problems.length
      ? `<div class="chain-problems">⚠ ${e.chain_problems.map(escapeHtml).join("；")}</div>`
      : "") +
    e.timepoints
      .map((tp) =>
        renderTimepoint(tp, null, {
          relationFilter: state.visibleRelationTypes,
          reviewableTimepoint: true,
          reviewableRelations: true,
          allowRelationEdits: true,
        })
      )
      .join("");
  bindCitationEvents($("modalTimeline"), $("modalEntries"));
  bindTimepointReviewEvents();
  bindRelationshipReviewEvents();
  bindRelationEditEvents();
  renderModalToolbar();
}

function renderTimepoint(tp, currentEntryId, options = {}) {
  const attrs = [];
  if (tp.attr_category) attrs.push(`类别：${escapeHtml(tp.attr_category)}`);
  if (tp.attr_officer_type) attrs.push(`官职分类：${escapeHtml(tp.attr_officer_type)}`);
  if (tp.attr_grade) attrs.push(`品阶：${escapeHtml(tp.attr_grade)}`);
  const noCite = !tp.citations.length && !tp.is_placeholder;
  const relationships = (tp.relationships || [])
    .filter(
      (rel) => !options.relationFilter || options.relationFilter.has(rel.relation_type || "关系")
    )
    // 软删除的关系默认隐藏，避免继续参与阅读；需要时可从工具栏显式展开恢复。
    .filter((rel) => !rel.deleted || state.showDeletedRelations);
  const canEdit = options.allowRelationEdits && relationEditsEnabled();
  const reviewedTimepoint =
    options.reviewableTimepoint && tp.id != null && state.reviewedTimepointIds.has(String(tp.id));
  return `
    <div class="timepoint ${tp.is_placeholder ? "tp-placeholder" : ""} ${noCite ? "tp-warn" : ""} ${
      reviewedTimepoint ? "timepoint-reviewed" : ""
    }" ${options.reviewableTimepoint && tp.id != null ? `data-tp-id="${escapeHtml(tp.id)}"` : ""}>
      <div class="tp-head">
        <span class="tp-time">${escapeHtml(tp.time || "—")}${
          tp.normalized_year_label
            ? `<span class="tp-normalized-year">（${escapeHtml(tp.normalized_year_label)}）</span>`
            : ""
        }</span>
        <span class="tp-event">${escapeHtml(tp.event || "")}</span>
        <span class="tp-id">#${tp.id}</span>
        ${tp.is_placeholder ? `<span class="tag tag-red">占位残留</span>` : ""}
        ${noCite ? `<span class="tag tag-orange">无引用</span>` : ""}
        ${
          options.reviewableTimepoint && tp.id != null
            ? `<label class="timepoint-review" title="勾选表示这个时间点已经人工核对确认"><input type="checkbox" data-review-tp-id="${escapeHtml(
                tp.id
              )}" ${reviewedTimepoint ? "checked" : ""}> 已确认</label>`
            : ""
        }
      </div>
      ${attrs.length ? `<div class="tp-attrs">${attrs.join(" ｜ ")}</div>` : ""}
      ${renderBuildRecords(tp.build_records)}
      ${tp.citations.map((c) => renderCitation(c, currentEntryId)).join("")}
      ${relationships
        .map(
          (rel) => {
            const reviewed = rel.id != null && state.reviewedRelationshipIds.has(String(rel.id));
            return `
        <div class="relation ${rel.citations.length ? "" : "rel-warn"} ${
              reviewed ? "relation-reviewed" : ""
            } ${rel.deleted ? "rel-deleted" : ""}" ${rel.id != null ? `data-rel-id="${escapeHtml(rel.id)}"` : ""}>
          <div class="rel-head"><span class="rel-summary">${relationText(rel)}
            ${rel.citations.length ? "" : `<span class="tag tag-orange">无引用</span>`}
            ${rel.deleted ? `<span class="tag tag-red">已删除</span>` : ""}</span>
            <span class="rel-actions">
            ${
              canEdit && rel.id != null && !rel.deleted
                ? `<button type="button" class="rel-edit-btn rel-delete-btn" data-rel-delete="${escapeHtml(
                    rel.id
                  )}" title="软删除该关系：保留引用与构建记录，可恢复">删除</button>`
                : ""
            }
            ${
              canEdit && rel.id != null && rel.deleted
                ? `<button type="button" class="rel-edit-btn rel-restore-btn" data-rel-restore="${escapeHtml(
                    rel.id
                  )}" title="恢复该关系到视图中">恢复</button>`
                : ""
            }
            ${
              options.reviewableRelations && rel.id != null && !rel.deleted
                ? `<label class="relation-review" title="勾选表示这条关系已经人工核对确认"><input type="checkbox" data-review-rel-id="${escapeHtml(
                    rel.id
                  )}" ${reviewed ? "checked" : ""}> 已确认</label>`
                : ""
            }
            </span>
          </div>
          ${
            rel.deleted && rel.deletion
              ? `<div class="rel-deletion-note">${escapeHtml(rel.deletion.created_at || "")}${
                  rel.deletion.actor ? ` · ${escapeHtml(rel.deletion.actor)}` : ""
                } 删除：${escapeHtml(rel.deletion.reason || "")}</div>`
              : ""
          }
          ${renderBuildRecords(rel.build_records)}
          ${rel.citations.map((c) => renderCitation(c, currentEntryId)).join("")}
        </div>`;
          }
        )
        .join("")}
    </div>`;
}

function renderEntityCard(entity, currentEntryId) {
  return `
    <section class="entity-card" data-eid="${entity.id}">
      <header class="entity-head">
        <span class="entity-type ${entity.type === "机构" ? "type-org" : "type-officer"}">${escapeHtml(entity.type || "?")}</span>
        <h3>${escapeHtml(entity.title)}</h3>
        <span class="entity-id">#${entity.id}</span>
        <button class="entity-full" data-eid="${entity.id}">完整实体 →</button>
      </header>
      ${entity.chain_problems.length
        ? `<div class="chain-problems">⚠ ${entity.chain_problems.map(escapeHtml).join("；")}</div>`
        : ""}
      ${renderBuildRecords(entity.build_records)}
      <div class="timeline">
        ${entity.timepoints.map((tp) => renderTimepoint(tp, currentEntryId)).join("")}
      </div>
    </section>`;
}

function bindCitationEvents(container, textRoot) {
  container.querySelectorAll(".citation").forEach((el) => {
    el.addEventListener("mouseenter", () => focusHighlight(el.dataset.cid, textRoot));
    el.addEventListener("click", () => focusHighlight(el.dataset.cid, textRoot));
  });
  container.querySelectorAll(".entity-full").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openEntityModal(Number(el.dataset.eid));
    });
  });
}

/* ---------------- 条目选择 ---------------- */

function scrollSelectedIntoView() {
  const el = document.querySelector(".entry-item.selected");
  if (el && typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "nearest", behavior: "auto" });
  }
}

function readEntryFromHash() {
  const m = /^#entry=(unlinked|\d+)$/.exec(location.hash || "");
  return m ? m[1] : null;
}

function readEntityFromHash() {
  const m = /^#entity=(\d+)$/.exec(location.hash || "");
  return m ? Number(m[1]) : null;
}

async function selectEntry(id) {
  state.currentEntryId = id === "unlinked" ? "unlinked" : Number(id);
  const hashValue = id === "unlinked" ? "unlinked" : String(state.currentEntryId);
  if (location.hash !== `#entry=${hashValue}`) {
    history.replaceState(null, "", `#entry=${hashValue}`);
  }
  renderEntryList();
  scrollSelectedIntoView();
  const data = await fetchJson(id === "unlinked" ? "/api/entry/unlinked" : `/api/entry/${id}`);

  if (data.entry) {
    const meta = state.entries.find((row) => row.id === data.entry.id);
    const noPrefix = meta ? `#${meta.record_no} ` : "";
    $("entryTitle").textContent = `${noPrefix}${data.entry.title} （第 ${data.entry.page} 页）`;
    $("entryText").innerHTML = renderTextWithHighlights(data.entry.text, data.highlights);
    bindHighlightEvents($("entryText"));
  } else {
    $("entryTitle").textContent = "未关联条目的实体 / 问题";
    $("entryText").innerHTML = `<p class="placeholder-tip">这些实体的引用都没有成功解析到辞典条目，无法对照原文。\n请根据右侧引用出处文本人工核查。</p>`;
  }

  const refs = data.referenced_entities || [];
  $("entityCount").textContent =
    `${data.entities.length} 个实体` + (refs.length ? ` ・ ${refs.length} 个借引用` : "");
  $("entryIssues").innerHTML = data.issues.length
    ? `<details class="issue-box" open>
         <summary>本条目相关问题（${data.issues.length}）</summary>
         <ul>${data.issues
           .map(
             (i) =>
               `<li><span class="tag tag-red">${escapeHtml(i.label)}</span> ${escapeHtml(i.message)}</li>`
           )
           .join("")}</ul>
       </details>`
    : "";
  const currentEntryId = data.entry ? data.entry.id : null;
  const primaryHtml = data.entities.length
    ? data.entities.map((e) => renderEntityCard(e, currentEntryId)).join("")
    : `<p class="placeholder-tip">该条目没有主属实体（本身可能未产出实体，或仅被其他词条的实体引用）</p>`;
  const refHtml = refs.length
    ? `<details class="referenced-box">
         <summary>在本词条留有引用的其他实体（${refs.length}）—— 主属其他词条</summary>
         <div class="referenced-cards">${refs
           .map((e) => renderEntityCard(e, currentEntryId))
           .join("")}</div>
       </details>`
    : "";
  $("entityCards").innerHTML = primaryHtml + refHtml;
  bindCitationEvents($("entityCards"), $("entryText"));
}

/* ---------------- 实体全量弹窗 ---------------- */

async function openEntityModal(entityId) {
  const data = await fetchJson(`/api/entity/${entityId}`);
  const e = data.entity;
  // 换成另一个实体时清掉上一条操作提示；同一实体的重绘要保留它。
  if (state.currentEntityModalId !== e.id) state.relationEditStatus = null;
  state.currentEntityModalId = e.id;
  state.currentEntityModalData = e;
  modalRelationTypes().forEach((type) => {
    if (!RELATION_TYPE_ORDER.includes(type)) state.visibleRelationTypes.add(type);
  });
  if (location.hash !== `#entity=${e.id}`) {
    history.replaceState(null, "", `#entity=${e.id}`);
  }
  $("modalTitle").textContent = `${e.title} （${e.type || "?"} #${e.id}）— 跨条目完整时间线`;
  $("modalEntries").innerHTML = data.entries.length
    ? data.entries
        .map(
          (entry) => `
        <details class="modal-entry" open>
          <summary>${escapeHtml(entry.title)} （第 ${escapeHtml(entry.page)} 页）</summary>
          <article class="entry-text">${renderTextWithHighlights(entry.text, entry.highlights)}</article>
        </details>`
        )
        .join("")
    : `<p class="placeholder-tip">该实体没有关联到任何辞典条目</p>`;
  renderModalTimeline();
  $("entityModal").classList.remove("hidden");
  if (entityEmbedMode && window.parent !== window) {
    window.parent.postMessage(
      { type: "song-bureaucracy:annotation-ready", entityId: e.id },
      "*"
    );
  }
}

function closeEntityModal({ syncHash = true } = {}) {
  if (state.currentEntityModalId === null) return;
  $("entityModal").classList.add("hidden");
  state.currentEntityModalId = null;
  state.currentEntityModalData = null;
  if (!syncHash || state.currentEntryId === null) return;
  const entryId = state.currentEntryId === "unlinked" ? "unlinked" : String(state.currentEntryId);
  history.replaceState(null, "", `#entry=${entryId}`);
}

/* ---------------- 启动 ---------------- */

async function init() {
  [state.meta, state.entries, state.entities] = await Promise.all([
    fetchJson("/api/meta"),
    fetchJson("/api/entries"),
    fetchJson("/api/entities"),
  ]);
  loadReviewedTimepoints();
  loadReviewedRelationships();
  renderMeta();
  renderEntryList();
  renderRecordToggle();

  $("entrySearch").addEventListener("input", (ev) => {
    state.filterText = ev.target.value;
    renderEntryList();
  });
  $("entrySearch").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    const entity = matchingEntities()[0];
    if (entity) {
      ev.preventDefault();
      selectSearchedEntity(entity);
      return;
    }
    const entry = state.entries.find(entryVisible);
    if (entry) {
      ev.preventDefault();
      selectEntry(entry.id);
    }
  });
  $("onlyIssues").addEventListener("change", (ev) => {
    state.onlyIssues = ev.target.checked;
    renderEntryList();
  });
  $("toggleRecords").addEventListener("click", () => {
    state.showRecords = !state.showRecords;
    refreshCurrentView();
  });
  $("modalClose").addEventListener("click", () => closeEntityModal());
  $("entityModal").addEventListener("click", (ev) => {
    if (ev.target === $("entityModal")) closeEntityModal();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeEntityModal();
  });

  const initialEntityId = readEntityFromHash();
  const initialEntity = state.entities.find((entity) => entity.id === initialEntityId);
  if (initialEntity) {
    await selectSearchedEntity(initialEntity);
  } else {
    const initialEntry = readEntryFromHash();
    if (initialEntry !== null) {
      const exists =
        initialEntry === "unlinked" ||
        state.entries.some((e) => String(e.id) === initialEntry);
      if (exists) {
        await selectEntry(initialEntry);
      }
    }
  }

  window.addEventListener("hashchange", () => {
    const entityId = readEntityFromHash();
    if (entityId !== null) {
      if (entityId === state.currentEntityModalId) return;
      const entity = state.entities.find((item) => item.id === entityId);
      if (entity) selectSearchedEntity(entity);
      return;
    }
    const id = readEntryFromHash();
    if (id === null) return;
    if (state.currentEntityModalId !== null) closeEntityModal({ syncHash: false });
    const sameAsCurrent =
      (id === "unlinked" && state.currentEntryId === "unlinked") ||
      (id !== "unlinked" && Number(id) === state.currentEntryId);
    if (!sameAsCurrent) selectEntry(id);
  });
}

init().catch((err) => {
  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div class="fatal">加载失败：${escapeHtml(err.message)}（请确认 server.py 正在运行）</div>`
  );
});
