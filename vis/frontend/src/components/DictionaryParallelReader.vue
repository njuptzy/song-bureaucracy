<template>
  <section class="dict-reader" :aria-label="t('vue.dictionaryParallelReader.dictionaryCrossReference')">
    <!-- 与「模型调用 / 制度信息 / 关系 / 古籍原文」一致的签名栏头 -->
    <header class="reader-heading">
      <h2>{{ t('vue.dictionaryParallelReader.dictionaryCrossReference') }}</h2>
      <svg class="reader-title-rule" width="190" height="57" viewBox="0 0 190 57" aria-hidden="true">
        <line x1="1.65" x2="174.4" y1="48.81" y2="48.81" />
      </svg>
    </header>

    <!-- 顶部栏：有选中事件时严格只保留命中词条（同一词条跨页自动合并为一项） -->
    <div class="reader-controls">
      <div v-if="payload && !readerView.focusFiltered" class="reader-filters">
        <label class="reader-filter">
          <span>{{ t('vue.dictionaryParallelReader.scope') }}</span>
          <select v-model="scopeFilter" :aria-label="t('vue.dictionaryParallelReader.filterDictionaryEntriesByScope')">
            <option value="core">{{ t('vue.dictionaryParallelReader.directlyRelevant', { value1: coreDocCount }) }}</option>
            <option value="all">{{ t('vue.dictionaryParallelReader.allMentions', { value1: allDocCount }) }}</option>
          </select>
        </label>
      </div>

      <h3 class="reader-entity-title">
        {{ displayTitle }}<span v-if="payload?.summary" class="entity-count">
          <template v-if="readerView.focusFiltered">
            {{ t('vue.dictionaryParallelReader.matchingSourceEntries', { value1: readerView.documents.length }) }}
          </template>
          <template v-else>
            {{ t('vue.dictionaryParallelReader.relatedDictionaryEntries', { value1: readerView.documents.length }) }}
          </template>
        </span>
      </h3>

      <p v-if="readerView.focusFiltered" class="focus-line">
        <span>{{ t('vue.dictionaryParallelReader.sourcesForThisEvent') }}</span>
        <button
          v-if="readerView.totalDocCount > 0"
          type="button"
          class="inline-action focus-switch"
          @click="showAllDocs = true"
        >
          {{ t('vue.dictionaryParallelReader.viewAllEntriesForThisInstitution', { value1: readerView.totalDocCount }) }}
        </button>
      </p>
      <p v-else-if="hasActiveFocus && matchedContext.activeDocIds.size > 0" class="focus-line is-muted">
        <span>{{ t('vue.dictionaryParallelReader.showingAllDictionaryEntriesForThisInstitution') }}</span>
        <button type="button" class="inline-action focus-switch" @click="showAllDocs = false">
          {{ t('vue.dictionaryParallelReader.showOnlySourcesForThisEvent') }}
        </button>
      </p>

      <!-- 按词条切换（仅当有多个词条时出现；同一词条跨多页合并为一项，不再拆页） -->
      <nav
        v-if="payload && readerView.documents.length > 1"
        class="doc-picker"
        :aria-label="t('vue.dictionaryParallelReader.switchDictionaryEntry')"
      >
        <button
          v-for="doc in readerView.documents"
          :key="doc.docId"
          type="button"
          class="doc-pick-btn"
          :class="{ active: currentDoc?.docId === doc.docId }"
          :aria-pressed="currentDoc?.docId === doc.docId"
          @click="selectDoc(doc.docId)"
        >
          <span class="pick-title">{{ doc.title }}</span>
          <span class="pick-pages">{{ formatDocPageSpan(doc) }}</span>
        </button>
      </nav>
    </div>

    <!-- 单词条阅读区：该词条的跨页扫描图上下无缝连读，不混入其他无关词条 -->
    <div ref="scrollBodyRef" class="reader-body" :aria-busy="loading">
      <p v-if="!entityId" class="reader-empty">{{ t('vue.dictionaryParallelReader.selectAnInstitutionOrOfficeInTheHierarchy') }}</p>
      <p v-else-if="loading && !payload" class="reader-empty" role="status">{{ t('vue.dictionaryParallelReader.loadingDictionaryScansFor', { value1: displayTitle }) }}</p>
      <div v-else-if="error" class="reader-empty" role="alert">
        <p class="reader-error">{{ error }}</p>
        <button type="button" class="hairline-btn" @click="load(entityId)">{{ t('vue.dictionaryParallelReader.reload') }}</button>
      </div>
      <div v-else-if="payload && readerView.focusFiltered && !readerView.documents.length" class="reader-empty">
        <p>{{ t('vue.dictionaryParallelReader.thisChangeHasNoVerifiedLinkToA') }}</p>
        <button v-if="readerView.totalDocCount > 0" type="button" class="hairline-btn" @click="showAllDocs = true">
          {{ t('vue.dictionaryParallelReader.viewAllEntriesFor', { value1: displayTitle, value2: readerView.totalDocCount }) }}
        </button>
      </div>
      <p v-else-if="payload && !readerView.documents.length" class="reader-empty">
        {{ t('vue.dictionaryParallelReader.thisScopeContainsNoEntriesSwitchToAll') }}
      </p>

      <!-- 当前选中的 1 个词条（跨页自动连续合并展示） -->
      <article v-else-if="currentDoc" class="single-doc-view">
        <header class="doc-head">
          <div class="doc-title-line">
            <strong class="doc-name">{{ currentDoc.title }}</strong>
            <span class="doc-meta">{{ currentDoc.tierLabel }} · {{ formatDocPageSpan(currentDoc) }}</span>
            <span v-if="currentDocPages.length" class="doc-nav-links">
              <button
                type="button"
                class="inline-action"
                :disabled="!canPrependPage"
                :title="t('vue.dictionaryParallelReader.includeOneEarlierPage')"
                @click="prependNeighborPage"
              >
                {{ t('vue.dictionaryParallelReader.earlierPage') }}
              </button>
              <button
                type="button"
                class="inline-action"
                :disabled="!canAppendPage"
                :title="t('vue.dictionaryParallelReader.includeOneLaterPage')"
                @click="appendNeighborPage"
              >
                {{ t('vue.dictionaryParallelReader.laterPage') }}
              </button>
            </span>
          </div>
        </header>

        <!-- 连贯整段文字版：默认收起，与「关系」栏 ▶ 引文与出处 同款 -->
        <details class="doc-text-details">
          <summary>{{ t('vue.dictionaryParallelReader.transcription') }}</summary>
          <div class="doc-text-body">
            <p
              v-for="(para, pIdx) in paragraphsForDoc(currentDoc)"
              :key="pIdx"
              class="prose-paragraph"
            >
              <span v-if="para.section && para.section !== '正文'" class="prose-sec">{{ label(para.section) }}</span><template v-for="(span, sIdx) in para.spans" :key="sIdx"><mark v-if="span.isActiveMatch" class="hl-active">{{ span.text }}</mark><span v-else-if="span.unlinkedMention" class="hl-unlinked" :title="t('vue.dictionaryParallelReader.thisPassageMentionsTheEntityButHasNo')">{{ span.text }}</span><template v-else>{{ span.text }}</template></template>
            </p>
          </div>
        </details>

        <p v-if="!currentDocPages.length" class="reader-empty">{{ t('vue.dictionaryParallelReader.noScanIsIndexedForThisEntryOpen') }}</p>
        <div v-else class="scan-stack">
          <figure v-for="pg in currentDocPages" :key="pg" class="scan-figure" :data-scan-page="pg">
            <figcaption v-if="currentDocPages.length > 1 || !currentDoc.imagePages.includes(pg)" class="scan-caption">
              <span>{{ t('vue.dictionaryPageButtons.page', { value1: pg }) }}<template v-if="!currentDoc.imagePages.includes(pg)">{{ t('vue.dictionaryParallelReader.adjacentPage') }}</template></span>
            </figcaption>
            <div class="scan-frame">
              <img
                class="scan-image"
                :src="`/api/dictionary-page/${pg}.png`"
                :alt="t('vue.dictionaryParallelReader.dictionaryOfSongBureaucracyPage', { value1: currentDoc.title, value2: pg })"
                decoding="async"
                :title="t('vue.dictionaryParallelReader.clickToEnlargeTheScannedPage')"
                @load="onScanImageLoad(pg)"
                @click="openLightbox(currentDoc, pg)"
              />
              <div v-if="(pageHighlights[pg] || []).length" class="scan-hl-layer" aria-hidden="true">
                <span
                  v-for="(box, bIdx) in pageHighlights[pg]"
                  :key="`${pg}-${bIdx}`"
                  class="scan-hl-box"
                  :class="box.kind === 'paragraph' ? 'is-paragraph' : 'is-line'"
                  :style="highlightBoxStyle(box)"
                />
              </div>
            </div>
          </figure>
        </div>
      </article>
    </div>

    <!-- 点击扫描页图时按需打开高清放大框（样式与 DictionaryPageButtons 一致，同步保留原书引文划线） -->
    <Teleport to="body">
      <dialog
        ref="lightboxRef"
        class="scan-lightbox"
        :aria-label="t('vue.dictionaryPageButtons.dictionaryScans')"
        @click.self="closeLightbox"
        @keydown.esc.stop.prevent="closeLightbox"
        @close="lightboxState = null"
      >
        <div v-if="lightboxState" class="lightbox-frame">
          <header class="lightbox-bar">
            <span class="lightbox-source">
              <b>{{ lightboxState.title }}</b>
              <span>{{ t('vue.dictionaryPageButtons.page', { value1: lightboxState.page }) }}</span>
            </span>
            <nav class="lightbox-nav">
              <button type="button" :disabled="lightboxState.page <= minPage" @click="stepLightbox(-1)">{{ t('vue.dictionaryParallelReader.previousPage') }}</button>
              <button type="button" :disabled="lightboxState.page >= maxPage" @click="stepLightbox(1)">{{ t('vue.dictionaryParallelReader.nextPage') }}</button>
              <button type="button" @click="closeLightbox">{{ t('vue.dictionaryParallelReader.close') }}</button>
            </nav>
          </header>
          <div ref="lightboxBodyRef" class="lightbox-body">
            <div class="lightbox-scan-frame">
              <img
                :src="`/api/dictionary-page/${lightboxState.page}.png`"
                :alt="t('vue.dictionaryParallelReader.page', { value1: lightboxState.title, value2: lightboxState.page })"
                @load="scrollLightboxToHighlight"
              />
              <div v-if="(pageHighlights[lightboxState.page] || []).length" class="scan-hl-layer" aria-hidden="true">
                <span
                  v-for="(box, bIdx) in pageHighlights[lightboxState.page]"
                  :key="`lb-${lightboxState.page}-${bIdx}`"
                  class="scan-hl-box"
                  :class="box.kind === 'paragraph' ? 'is-paragraph' : 'is-line'"
                  :style="highlightBoxStyle(box)"
                />
              </div>
            </div>
          </div>
        </div>
      </dialog>
    </Teleport>
  </section>
</template>

<script setup>
import { t, label } from '../text/dict.js';
/**
 * 嵌入右侧栏的《宋代官制辞典》单词条聚焦对读面板：
 * - 点击具体时间点、关系或全案变化时，严格只保留支撑该条的辞典词条；
 * - 同一词条跨多页（如第 299–300 页）自动合并为一项、上下无缝连读，不把同一官职/机构拆成两页；
 * - 每次仅展示当前选中的 1 个词条的原书扫描页，避免不同词条的 PDF 混堆。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import {
  collectActiveQuotes,
  formatDocPageSpan,
  groupDocumentParagraphs,
  matchActiveContext,
  selectReaderPages,
} from "../dictionary_verify/verify_model.js";

const props = defineProps({
  entityId: { type: [Number, String], default: null },
  entityTitle: { type: String, default: "" },
  revisionKey: { type: String, default: "" },
  activeFocus: { type: Object, default: null },
});

const emit = defineEmits(["summary-change"]);

const payload = shallowRef(null);
const loading = ref(false);
const error = ref("");
const scopeFilter = ref("core");
const showAllDocs = ref(false);
const selectedDocId = ref(null);
const extraPagesByDoc = reactive({});

const scrollBodyRef = ref(null);
const lightboxRef = ref(null);
const lightboxBodyRef = ref(null);
const lightboxState = ref(null);
const pageHighlights = reactive({});

let abortController = null;
let highlightAbortController = null;
let requestVersion = 0;
let highlightVersion = 0;
let pendingAutoScrollKey = "";
const cache = new Map();
const highlightCache = new Map();

const displayTitle = computed(
  () => payload.value?.entity?.title || props.entityTitle || (props.entityId ? t('vue.dictionaryParallelReader.entityWithId', { id: props.entityId }) : t('vue.dictionaryParallelReader.nothingSelected')),
);

const minPage = computed(() => payload.value?.pageBounds?.min ?? 1);
const maxPage = computed(() => payload.value?.pageBounds?.max ?? 9999);

const hasActiveFocus = computed(() =>
  Boolean(
    props.activeFocus &&
      ((props.activeFocus.timepointIds || []).length ||
        (props.activeFocus.relationIds || []).length ||
        (props.activeFocus.dutyAssignmentIds || []).length ||
        (props.activeFocus.dictEntryIds || []).length ||
        props.activeFocus.fromFactInspect ||
        props.activeFocus.fromCaseChange),
  ),
);

const matchedContext = computed(() =>
  matchActiveContext(payload.value?.claims || [], props.activeFocus, payload.value?.documents || []),
);

const coreDocCount = computed(() =>
  (payload.value?.documents || []).filter((d) => ["primary", "evidence", "cross_ref"].includes(d.tier)).length,
);
const allDocCount = computed(() => (payload.value?.documents || []).length);

const readerView = computed(() =>
  selectReaderPages(payload.value?.documents || [], {
    activeDocIds: matchedContext.value.activeDocIds,
    hasActiveFocus: hasActiveFocus.value,
    showAll: showAllDocs.value,
    scope: scopeFilter.value,
  }),
);

const currentDoc = computed(() => {
  const docs = readerView.value.documents;
  if (!docs.length) return null;
  if (selectedDocId.value) {
    const found = docs.find((d) => d.docId === selectedDocId.value);
    if (found) return found;
  }
  return docs[0];
});

const currentDocPages = computed(() => {
  const doc = currentDoc.value;
  if (!doc) return [];
  const base = Array.isArray(doc.imagePages) ? doc.imagePages.map(Number).filter(Number.isFinite) : [];
  const extra = extraPagesByDoc[doc.docId] || { before: [], after: [] };
  return [...new Set([...extra.before, ...base, ...extra.after])].sort((a, b) => a - b);
});

const canPrependPage = computed(
  () => currentDocPages.value.length > 0 && currentDocPages.value[0] > minPage.value,
);
const canAppendPage = computed(
  () =>
    currentDocPages.value.length > 0 &&
    currentDocPages.value[currentDocPages.value.length - 1] < maxPage.value,
);

function selectDoc(docId) {
  selectedDocId.value = docId;
  nextTick(() => {
    if (scrollBodyRef.value) scrollBodyRef.value.scrollTop = 0;
  });
}

function prependNeighborPage() {
  const doc = currentDoc.value;
  const pages = currentDocPages.value;
  if (!doc || !pages.length || pages[0] <= minPage.value) return;
  const entry = extraPagesByDoc[doc.docId] || { before: [], after: [] };
  extraPagesByDoc[doc.docId] = { ...entry, before: [pages[0] - 1, ...entry.before] };
}

function appendNeighborPage() {
  const doc = currentDoc.value;
  const pages = currentDocPages.value;
  if (!doc || !pages.length || pages[pages.length - 1] >= maxPage.value) return;
  const entry = extraPagesByDoc[doc.docId] || { before: [], after: [] };
  extraPagesByDoc[doc.docId] = { ...entry, after: [...entry.after, pages[pages.length - 1] + 1] };
}

const activeHighlightQuotes = computed(() => {
  if (!hasActiveFocus.value) return [];
  return collectActiveQuotes(
    matchedContext.value.matchedClaims,
    props.activeFocus,
    currentDoc.value,
    matchedContext.value.activeClaimIds,
  );
});

function highlightBoxStyle(box) {
  const x = Math.max(0, Math.min(1, Number(box?.x) || 0)) * 100;
  const y = Math.max(0, Math.min(1, Number(box?.y) || 0)) * 100;
  const w = Math.max(0, Math.min(1, Number(box?.w) || 0)) * 100;
  const h = Math.max(0, Math.min(1, Number(box?.h) || 0)) * 100;
  if (box?.kind === "paragraph") {
    return {
      left: `calc(${x.toFixed(3)}% - 3px)`,
      top: `calc(${y.toFixed(3)}% - 2px)`,
      width: `calc(${w.toFixed(3)}% + 6px)`,
      height: `calc(${h.toFixed(3)}% + 4px)`,
    };
  }
  return {
    left: `calc(${x.toFixed(3)}% - 2px)`,
    top: `calc(${y.toFixed(3)}% - 1px)`,
    width: `calc(${w.toFixed(3)}% + 4px)`,
    height: `calc(${h.toFixed(3)}% + 3px)`,
  };
}

function scrollReaderToFirstHighlight(scrollKey) {
  if (!scrollKey || pendingAutoScrollKey !== scrollKey) return;
  nextTick(() => {
    if (pendingAutoScrollKey !== scrollKey) return;
    const container = scrollBodyRef.value;
    if (!container) return;
    const firstBox = container.querySelector(".scan-hl-box");
    if (!firstBox) return;
    const figure = firstBox.closest(".scan-figure");
    const img = figure?.querySelector("img.scan-image");
    if (img && (!img.complete || img.clientHeight < 40)) return;
    const cRect = container.getBoundingClientRect();
    const bRect = firstBox.getBoundingClientRect();
    if (!cRect.height || !bRect.height) return;
    const targetTop = container.scrollTop + (bRect.top - cRect.top) - Math.min(96, cRect.height * 0.28);
    container.scrollTop = Math.max(0, targetTop);
    pendingAutoScrollKey = "";
  });
}

function onScanImageLoad(pg) {
  if (pendingAutoScrollKey && (pageHighlights[pg] || []).length) {
    scrollReaderToFirstHighlight(pendingAutoScrollKey);
  }
}

function scrollLightboxToHighlight() {
  nextTick(() => {
    const body = lightboxBodyRef.value;
    if (!body) return;
    const firstBox = body.querySelector(".scan-hl-box");
    if (!firstBox) return;
    const cRect = body.getBoundingClientRect();
    const bRect = firstBox.getBoundingClientRect();
    if (!cRect.height || !bRect.height) return;
    const targetTop = body.scrollTop + (bRect.top - cRect.top) - Math.min(120, cRect.height * 0.28);
    body.scrollTop = Math.max(0, targetTop);
  });
}

async function fetchHighlightsForPages(pages, quotes, entryTitle, scrollKey) {
  highlightAbortController?.abort();
  const version = ++highlightVersion;
  if (!pages.length || !quotes.length) {
    for (const key of Object.keys(pageHighlights)) delete pageHighlights[key];
    pendingAutoScrollKey = "";
    return;
  }
  for (const key of Object.keys(pageHighlights)) delete pageHighlights[key];
  const controller = new AbortController();
  highlightAbortController = controller;
  pendingAutoScrollKey = scrollKey;

  const sig = `${entryTitle}|${quotes.join("\u0001")}`;
  let anyMatched = false;
  await Promise.all(
    pages.map(async (pg) => {
      const cacheKey = `${pg}|${sig}`;
      if (highlightCache.has(cacheKey)) {
        const cachedBoxes = highlightCache.get(cacheKey);
        if (version !== highlightVersion) return;
        pageHighlights[pg] = cachedBoxes;
        if (cachedBoxes.length) anyMatched = true;
        return;
      }
      try {
        const resp = await fetch(`/api/dictionary-page/${encodeURIComponent(pg)}/highlights`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ quotes, entryTitle }),
          signal: controller.signal,
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (version !== highlightVersion) return;
        const boxes = Array.isArray(data?.boxes) ? data.boxes : [];
        if (highlightCache.size > 160) {
          const oldest = highlightCache.keys().next().value;
          highlightCache.delete(oldest);
        }
        highlightCache.set(cacheKey, boxes);
        pageHighlights[pg] = boxes;
        if (boxes.length) anyMatched = true;
      } catch (err) {
        if (err?.name !== "AbortError" && version === highlightVersion) {
          pageHighlights[pg] = [];
        }
      }
    }),
  );
  if (version === highlightVersion && anyMatched) {
    scrollReaderToFirstHighlight(scrollKey);
  }
}

function paragraphsForDoc(doc) {
  return groupDocumentParagraphs(doc.segments || [], {
    activeClaimIds: matchedContext.value.activeClaimIds,
  });
}

function openLightbox(doc, page) {
  lightboxState.value = { title: doc.title, page };
  nextTick(() => {
    if (lightboxRef.value && !lightboxRef.value.open) lightboxRef.value.showModal();
    scrollLightboxToHighlight();
  });
}

function closeLightbox() {
  if (lightboxRef.value?.open) lightboxRef.value.close();
  lightboxState.value = null;
}

function stepLightbox(delta) {
  if (!lightboxState.value) return;
  const next = lightboxState.value.page + delta;
  if (next < minPage.value || next > maxPage.value) return;
  lightboxState.value = { ...lightboxState.value, page: next };
  nextTick(() => scrollLightboxToHighlight());
}

function ensureDefaultScope(data) {
  const docs = data?.documents || [];
  const hasCore = docs.some((d) => ["primary", "evidence", "cross_ref"].includes(d.tier));
  scopeFilter.value = hasCore ? "core" : "all";
}

function syncFirstVisibleDoc() {
  selectedDocId.value = readerView.value.documents[0]?.docId ?? null;
  nextTick(() => {
    if (scrollBodyRef.value && !pendingAutoScrollKey && !activeHighlightQuotes.value.length) {
      scrollBodyRef.value.scrollTop = 0;
    }
  });
}

async function load(id) {
  const cleanId = id != null && id !== "" ? String(id) : "";
  abortController?.abort();
  const version = ++requestVersion;
  const cacheKey = JSON.stringify([cleanId, props.revisionKey]);
  error.value = "";
  if (!cleanId) {
    payload.value = null;
    selectedDocId.value = null;
    loading.value = false;
    emit("summary-change", null);
    return;
  }

  if (cache.has(cacheKey)) {
    const cached = cache.get(cacheKey);
    payload.value = cached;
    loading.value = false;
    ensureDefaultScope(cached);
    emit("summary-change", cached.summary || null);
    syncFirstVisibleDoc();
    return;
  }

  const controller = new AbortController();
  abortController = controller;
  payload.value = null;
  emit("summary-change", null);
  loading.value = true;

  try {
    const resp = await fetch(
      `/api/dictionary/verify/${encodeURIComponent(cleanId)}?include_mentions=1&max_mentions=16`,
      { signal: controller.signal },
    );
    if (!resp.ok) {
      let detail = t('vue.sourceEvidencePanel.requestFailure', { status: resp.status });
      try {
        const body = await resp.json();
        if (body?.error) detail = body.error;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    const result = await resp.json();
    if (version !== requestVersion) return;
    if (cache.size > 30) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
    cache.set(cacheKey, result);
    payload.value = result;
    ensureDefaultScope(result);
    emit("summary-change", result.summary || null);
    syncFirstVisibleDoc();
  } catch (err) {
    if (version === requestVersion && err.name !== "AbortError") {
      error.value = err.message || t('vue.dictionaryParallelReader.serviceUnavailable');
      payload.value = null;
      selectedDocId.value = null;
      emit("summary-change", null);
    }
  } finally {
    if (version === requestVersion) loading.value = false;
  }
}

watch(
  [() => props.entityId, () => props.revisionKey],
  ([nextId]) => {
    selectedDocId.value = null;
    for (const key of Object.keys(extraPagesByDoc)) delete extraPagesByDoc[key];
    void load(nextId);
  },
  { immediate: true },
);

watch(
  () => props.activeFocus,
  () => {
    showAllDocs.value = false;
    syncFirstVisibleDoc();
  },
);

watch(
  () => [scopeFilter.value, showAllDocs.value],
  () => {
    const docs = readerView.value.documents;
    if (!docs.some((d) => d.docId === selectedDocId.value)) {
      syncFirstVisibleDoc();
    }
  },
);

watch(
  () => [
    currentDoc.value?.docId ?? "",
    currentDoc.value?.title ?? "",
    currentDocPages.value.join(","),
    activeHighlightQuotes.value.join("\u0001"),
  ],
  ([docId, entryTitle, pagesKey, quotesKey]) => {
    const pages = currentDocPages.value;
    const quotes = activeHighlightQuotes.value;
    const scrollKey = quotes.length ? `${docId}|${pagesKey}|${quotesKey}` : "";
    void fetchHighlightsForPages(pages, quotes, entryTitle, scrollKey);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  abortController?.abort();
  highlightAbortController?.abort();
  closeLightbox();
});
</script>

<style scoped>
.dict-reader {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  color: var(--ink, #402b1d);
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, "Songti SC", serif;
}

.reader-heading {
  position: relative;
  flex: none;
  margin: 0 7.27px;
  display: flex;
  align-items: flex-start;
  height: 57px;
}

h2 {
  margin: 13px 0 0;
  color: #563905;
  font: 400 20.049px/26px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif;
}

.reader-title-rule {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: none;
}

.reader-title-rule line {
  stroke: #351704;
  stroke-width: 0.82;
}

.reader-controls {
  flex: none;
  padding: 0 12px 7px;
  border-bottom: 1px solid rgb(145 128 105 / 35%);
}

.reader-filters {
  display: flex;
  padding-bottom: 6px;
}

.reader-filter {
  display: flex;
  flex: 1 1 0;
  min-width: 0;
  white-space: nowrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #786657;
}

.reader-filter select {
  flex: 1 1 0;
  width: 0;
  min-width: 0;
  padding: 2px 20px 2px 5px;
  border: 1px solid #91806966;
  border-radius: 2px;
  background: transparent;
  color: #563905;
  font: inherit;
}

.reader-filter select:focus-visible,
button:focus-visible,
summary:focus-visible {
  outline: 1px solid #896137;
  outline-offset: 1px;
}

.reader-entity-title {
  margin: 0;
  color: #563905;
  font: 400 16px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif;
  overflow-wrap: anywhere;
}

.entity-count {
  margin-left: 6px;
  font-size: 12px;
  color: #918069;
  white-space: nowrap;
}

.focus-line {
  margin: 4px 0 0;
  padding-left: 6px;
  border-left: 2px solid #896137;
  font-size: 12px;
  line-height: 1.55;
  color: #563905;
}

.focus-line.is-muted {
  color: #918069;
  border-left-color: #91806966;
}

.focus-switch {
  margin-left: 6px;
}

.doc-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dotted rgb(145 128 105 / 35%);
}

.doc-pick-btn {
  cursor: pointer;
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 1px 0 2px;
  border: 0;
  border-bottom: 1.5px solid transparent;
  background: transparent;
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  color: #918069;
  text-align: left;
}

.doc-pick-btn:hover {
  color: #351704;
}

.doc-pick-btn.active {
  color: #563905;
  border-bottom-color: #563905;
}

.pick-pages {
  font-size: 11.5px;
  opacity: 0.85;
}

.reader-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 12px 18px;
  scrollbar-width: thin;
  scrollbar-color: #cdbda8 transparent;
  overflow-wrap: anywhere;
}

.reader-empty {
  margin: 8px 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: #786657;
}

.reader-empty p {
  margin: 0 0 8px;
}

.reader-error {
  margin: 0 0 8px;
  color: #943e30;
}

.hairline-btn {
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  color: #786657;
  background: transparent;
  border: 1px solid #91806966;
  border-radius: 2px;
  padding: 2px 7px;
}

.hairline-btn:hover {
  color: #351704;
  background: #eae4d8;
}

.single-doc-view {
  min-width: 0;
}

.doc-head {
  margin-bottom: 5px;
}

.doc-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
}

.doc-name {
  font: 400 15px/1.45 FZQINGKBYSS-M--GB1-0, "Songti SC", serif;
  color: #563905;
}

.doc-meta {
  font-size: 12px;
  color: #918069;
}

.doc-nav-links {
  margin-left: auto;
  display: inline-flex;
  gap: 10px;
}

.inline-action {
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  color: #918069;
  background: transparent;
  border: 0;
  border-bottom: 1px dotted #918069;
  padding: 0;
}

.inline-action:hover:not(:disabled) {
  color: #351704;
  border-bottom-style: solid;
}

.inline-action:disabled {
  opacity: 0.4;
  cursor: default;
  border-bottom-color: transparent;
}

.doc-text-details {
  margin: 2px 0 8px;
}

.doc-text-details summary {
  cursor: pointer;
  font-size: 13px;
  line-height: 1.5;
  color: var(--taupe, #786657);
  user-select: none;
}

.doc-text-details summary:hover {
  color: #351704;
}

.doc-text-body {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px dotted rgb(145 128 105 / 35%);
}

.prose-paragraph {
  margin: 0 0 5px;
  font-family: inherit;
  font-weight: 400;
  font-size: 13px;
  line-height: 1.75;
  color: var(--ink, #402b1d);
}

.prose-paragraph:last-child {
  margin-bottom: 0;
}

.prose-sec {
  margin-right: 6px;
  font-family: inherit;
  font-size: 12px;
  color: #918069;
}

.hl-active {
  color: inherit;
  background: rgb(225 204 148 / 55%);
  padding: 1px 0;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.hl-unlinked {
  text-decoration: underline dotted #9a493b;
  text-underline-offset: 3px;
}

.scan-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scan-figure {
  margin: 0;
}

.scan-caption {
  margin-bottom: 3px;
  font-size: 12px;
  color: #918069;
}

.scan-frame {
  position: relative;
  display: block;
}

.scan-image {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid rgb(145 128 105 / 40%);
  cursor: zoom-in;
}

.scan-hl-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}

/* 样式 A：淡金半透明底色 + 细朱红底线（multiply 混合保持原书墨迹锐利） */
.scan-hl-box.is-line {
  position: absolute;
  box-sizing: border-box;
  background: rgb(214 168 80 / 38%);
  border-bottom: 2px solid rgb(160 67 46 / 88%);
  border-radius: 2px;
  mix-blend-mode: multiply;
}

/* 兜底回退（无行级命中时轻框所在栏目段） */
.scan-hl-box.is-paragraph {
  position: absolute;
  box-sizing: border-box;
  background: rgb(214 168 80 / 15%);
  border-left: 2.5px solid rgb(160 67 46 / 82%);
  border-radius: 2px;
  mix-blend-mode: multiply;
}

.scan-lightbox {
  padding: 0;
  border: 1px solid #756156;
  border-radius: 0;
  background: #f5f3ec url('../assets/timeline/paper.png') center/cover;
  color: #563905;
  width: min(880px, 92vw);
  height: min(92vh, 1040px);
  max-width: none;
  max-height: none;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, "Songti SC", serif;
}

.scan-lightbox::backdrop {
  background: rgb(53 23 4 / 38%);
}

.lightbox-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.lightbox-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 12px;
  border-bottom: 1px solid #91806960;
}

.lightbox-source {
  display: flex;
  align-items: baseline;
  gap: 14px;
  font-size: 14px;
  color: #756156;
}

.lightbox-source b {
  font-size: 16px;
  font-weight: 400;
  color: #563905;
}

.lightbox-nav {
  display: inline-flex;
  gap: 6px;
}

.lightbox-nav button {
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  color: #563905;
  background: transparent;
  border: 1px solid #91806970;
  padding: 2px 9px;
}

.lightbox-nav button:hover:not(:disabled) {
  background: #d9d1bb;
}

.lightbox-nav button:disabled {
  opacity: 0.4;
  cursor: default;
}

.lightbox-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
}

.lightbox-scan-frame {
  position: relative;
  width: min(100%, 800px);
  margin: 0 auto;
}

.lightbox-scan-frame img {
  display: block;
  width: 100%;
  height: auto;
}
</style>
