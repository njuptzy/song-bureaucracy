<template>
  <aside :class="['source-reader', { 'is-docked': docked }]" aria-labelledby="source-reader-title" @keydown.esc.stop="emit('close')">
    <header v-if="!docked" class="reader-header">
      <div class="reader-heading">
        <h2 id="source-reader-title">{{ t('vue.sourceEvidencePanel.originalSources') }}</h2>
        <p v-if="!data?.items?.length" class="reader-location">{{ request.label }}</p>
      </div>
      <button ref="closeButton" class="close-reader" :aria-label="t('vue.sourceEvidencePanel.closeOriginalSources')" @click="emit('close')">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        <span>{{ t('vue.dictionaryParallelReader.close') }}</span>
      </button>
    </header>
    <div ref="readerBody" class="source-reader-body" :aria-busy="loading">
      <p v-if="docked && !data?.items?.length" class="reader-location docked-location">{{ request.label }}</p>
      <div v-if="loading" class="reader-state" role="status">
        <h3>{{ t('vue.sourceEvidencePanel.loadingLinkedSourceText') }}</h3><p>{{ t('vue.sourceEvidencePanel.loadingTheSourcesLinkedToThisEntry') }}</p>
      </div>
      <div v-else-if="error" class="reader-state" role="alert"><h3>{{ t('vue.sourceEvidencePanel.sourceTextTemporarilyUnavailable') }}</h3><p>{{ error }}</p><button class="retry-reader" @click="load">{{ t('vue.dictionaryParallelReader.reload') }}</button></div>
      <div v-else-if="!data?.enabled" class="reader-state"><h3>{{ t('vue.sourceEvidencePanel.noSourceCorpusConfigured') }}</h3><p>{{ t('vue.sourceEvidencePanel.thisServerHasNoLinkedSourceCorpus') }}</p></div>
      <div v-else-if="!data.items?.length" class="reader-state"><h3>{{ t('vue.sourceEvidencePanel.noMatchingSourcesFound') }}</h3><p>{{ t('vue.sourceEvidencePanel.thisReferenceMayHaveChangedOrMayNot') }}</p></div>
      <template v-else>
        <p v-if="data.truncated" class="source-note result-limit">{{ t('vue.sourceEvidencePanel.showingTheFirstResults', { value1: data.items.length }) }}</p>
        <article v-for="item in data.items" :key="`${resultRevision}:${item.id}`" class="evidence-entry">
          <div class="entry-heading"><h3>{{ item.entry_title }}</h3></div>
          <section v-if="item.matching_text || item.quote_raw" class="dictionary-excerpt" :aria-label="t('vue.sourceEvidencePanel.matchingDictionaryPassage')">
            <h4 class="dictionary-reference">{{ item.locator_raw || request.label }}</h4>
            <blockquote>{{ item.matching_text || item.quote_raw }}</blockquote>
          </section>
          <div v-if="scoreSummary(item).total" class="relevance-filter">
            <label class="relevance-filter-label"><span>{{ t('vue.sourceEvidencePanel.filterStrictness') }}</span><input v-model.number="strictness" type="range" min="0" max="100" step="1" :aria-label="t('vue.sourceEvidencePanel.filterStrictness')" :aria-valuetext="t('vue.sourceEvidencePanel.passagesShown', { value1: strictness, value2: scoreSummary(item).visible })" /><output>{{ strictness }}%</output></label>
          </div>
          <p v-if="!item.candidates?.length" class="missing-source">{{ missingLabel(item.status) }}</p>
          <div v-if="scoreSummary(item).total" class="ranked-passages">
            <section v-for="paragraph in rankedResults(item)" :key="paragraph.key" class="ranked-passage">
              <p class="ranked-text"><span class="relevance-score" :aria-label="t('vue.sourceEvidencePanel.tfIdfSimilarity', { value1: paragraph.score.toFixed(3) })" :title="t('vue.sourceEvidencePanel.tfIdfCosineSimilarity')">{{ paragraph.score.toFixed(3) }}</span>{{ paragraph.text }}</p>
              <details class="source-context" @toggle="toggleContext($event, item, paragraph)">
                <summary>{{ t('vue.sourceEvidencePanel.viewContext') }}</summary>
                <p v-if="openContexts.has(contextKey(item, paragraph))" class="source-original"><template v-for="(segment, n) in evidenceSegments(paragraph.candidate.raw, [paragraph])" :key="n"><mark v-if="segment.highlighted">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></p>
                <div v-if="safeSourceUrl(paragraph.candidate.source)" class="source-provenance"><a :href="safeSourceUrl(paragraph.candidate.source)" target="_blank" rel="noopener noreferrer">{{ t('vue.sourceEvidencePanel.sourcePage') }}</a></div>
              </details>
            </section>
          </div>
          <template v-else>
            <details v-for="(candidate, index) in item.candidates || []" :key="candidate.candidate_id" class="source-candidate" :open="index === 0">
              <summary>{{ candidate.title }}</summary>
              <p class="source-original">{{ candidate.raw }}</p>
            </details>
          </template>
        </article>
      </template>
    </div>
  </aside>
</template>
<script setup>
import { t } from '../text/dict.js';
/**
 * 古籍原文检索与比对阅读器面板：调用 `source_linking` 接口检索《宋史》《续资治通鉴长编》《宋会要辑稿》等匹配段落并支持严格度过滤与上下文展开。
 */
import { nextTick, ref, shallowRef, computed, watch, onMounted, onUnmounted } from 'vue';
import { summarizeParagraphs, rankedParagraphs } from "../domain/dictionary.js";
import { evidenceSegments, safeSourceUrl } from "../utils/source_links.js";
const props = defineProps({ request: { type: Object, required: true }, docked: { type: Boolean, default: false } });
const emit = defineEmits(['close']);
const data = shallowRef(null), loading = ref(false), error = ref(''), closeButton = ref(null);
const readerBody = ref(null), resultRevision = ref(0);
const strictness = ref(50);
const rankedByItem = computed(() => new Map((data.value?.items || []).map(item => [item, rankedParagraphs(item)])));
const filteredByItem = computed(() => new Map([...rankedByItem.value].map(([item, paragraphs]) => {
  const summary = summarizeParagraphs(paragraphs, strictness.value);
  return [item, { summary, paragraphs: paragraphs.filter(p => p.score >= summary.threshold) }];
})));
/**
 * 获取指定检索条目在当前严格度阈值下的命中统计摘要。
 * @param {object} item 原文检索目标项
 * @returns {object} 命中段落统计摘要
 */
const scoreSummary = item => filteredByItem.value.get(item).summary;
/**
 * 获取指定检索条目经严格度过滤与相关性排序后的原文段落列表。
 * @param {object} item 原文检索目标项
 * @returns {Array<object>} 排序后的匹配段落数组
 */
const rankedResults = item => filteredByItem.value.get(item).paragraphs;
const openContexts = ref(new Set());
/**
 * 生成单个匹配段落前后文展开状态的唯一键。
 * @param {object} item 原文检索目标项
 * @param {object} paragraph 匹配段落对象
 * @returns {string} 唯一状态键
 */
const contextKey = (item, paragraph) => `${item.id}:${paragraph.key}`;
/**
 * 响应段落 `<details>` 折叠切换以记录前后文展开状态。
 * @param {Event} event 折叠切换事件
 * @param {object} item 原文检索目标项
 * @param {object} paragraph 匹配段落对象
 */
function toggleContext(event, item, paragraph) {
  const key = contextKey(item, paragraph);
  if (event.target.open) openContexts.value.add(key);
  else openContexts.value.delete(key);
}
let controller;
/**
 * 根据未命中状态码返回对应的缺文说明文案。
 * @param {string} status 检索返回状态标识
 * @returns {string} 缺文提示文本
 */
const missingLabel = status => status === 'corpus_missing' ? t('vue.sourceEvidencePanel.corpusMissing') : t('vue.sourceEvidencePanel.noPassage');
/**
 * 按当前请求参数向后端发起可中断的古籍原文关联检索。
 */
async function load() {
  strictness.value = 50;
  openContexts.value = new Set();
  controller?.abort();
  const active = new AbortController(); controller = active;
  resultRevision.value += 1;
  loading.value = true; error.value = ''; data.value = null;
  try {
    const params = new URLSearchParams({ text: props.request.text, book: props.request.book, locator: props.request.label });
    const response = await fetch(`/api/source-links?${params}`, { signal: active.signal });
    if (!response.ok) throw new Error(t('vue.sourceEvidencePanel.requestFailure', { status: response.status }));
    const result = await response.json();
    if (controller === active) data.value = result;
  } catch (err) { if (controller === active && err.name !== 'AbortError') error.value = err.message || t('vue.sourceEvidencePanel.loadFailure'); }
  finally {
    if (controller === active) {
      loading.value = false;
      await nextTick();
      if (controller === active && readerBody.value) readerBody.value.scrollTop = 0;
    }
  }
}
watch(() => props.request, load, { immediate: true });
onMounted(() => { if (!props.docked) closeButton.value?.focus(); });
onUnmounted(() => controller?.abort());
</script>
<style scoped>
.source-reader {
  --reader-ink: #402b1d;
  --reader-muted: #786657;
  --reader-rule: #e3d9ca;
  position: absolute;
  inset: 16px 16px 16px auto;
  width: min(660px, calc(100% - 32px));
  z-index: 40;
  display: flex;
  flex-direction: column;
  background: #fffcf6;
  color: var(--reader-ink);
  box-shadow: -8px 12px 48px #35170429;
  border-radius: 8px;
  overflow: hidden;
  text-align: left;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  font-size: 14px;
}
.reader-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; padding: 26px 32px 22px; border-bottom: 1px solid var(--reader-rule); }
.reader-heading { min-width: 0; }
h2, h3, h4, p { margin: 0; }
h2 { font-family: "FZQINGKBYSS-M--GB1-0", "Songti SC", serif; font-size: 28px; font-weight: 500; line-height: 1.3; }
.reader-location { margin-top: 10px; color: var(--reader-muted); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
button { font: inherit; color: var(--reader-ink); cursor: pointer; }
.close-reader { display: flex; align-items: center; gap: 6px; flex: none; min-height: 40px; margin-top: -4px; padding: 0 10px; background: transparent; border: 1px solid transparent; border-radius: 4px; }
.close-reader:hover { background: #eee6d9; }
.close-reader:active { background: #e5d9c7; }
button:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid #896137; outline-offset: 3px; }
.source-reader-body { overflow: auto; min-height: 0; flex: 1; padding: 0 32px; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; scrollbar-gutter: stable; }
.evidence-entry { padding: 28px 0 32px; }
.evidence-entry + .evidence-entry { border-top: 1px solid var(--reader-rule); }
.entry-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; }
h3 { font-family: "Songti SC", "STSong", serif; font-size: 23px; line-height: 1.5; font-weight: 600; overflow-wrap: anywhere; }
.dictionary-reference { font-size: 13px; line-height: 1.6; margin-bottom: 6px; overflow-wrap: anywhere; }
.dictionary-excerpt { margin: 22px 0; padding: 18px 20px; background: #f4eee3; }
h4 { color: #73604d; font-size: 12px; font-weight: 500; margin-bottom: 10px; }
blockquote { margin: 0; font-family: "AdobeSongStd-Light", "Songti SC", "STSong", serif; font-size: 17px; line-height: 1.95; overflow-wrap: anywhere; }
.source-candidate { border-top: 1px solid var(--reader-rule); }
summary { display: flex; align-items: baseline; gap: 10px; cursor: pointer; list-style: none; min-height: 48px; padding: 14px 0; box-sizing: border-box; }
summary::-webkit-details-marker { display: none; }
summary:hover .candidate-title { color: #956b38; }
.candidate-chevron { flex: none; align-self: flex-start; margin-top: 4px; transition: transform 160ms ease-out; }
details[open] .candidate-chevron { transform: rotate(90deg); }
.candidate-heading { min-width: 0; display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; line-height: 1.7; }
.candidate-rank { font-size: 12px; color: var(--reader-muted); flex: none; }
.candidate-title { font-size: 15px; overflow-wrap: anywhere; }
.chapter-warning { color: #943e2c; font-size: 12px; flex: none; }
.related-excerpts { margin: 8px 0 14px; padding: 10px 12px; border-left: 2px solid #918069; }
.related-excerpts h4 { font: inherit; font-size: 12px; color: var(--reader-muted); margin-bottom: 8px; }
.related-excerpts p { font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; font-size: 17px; line-height: 1.9; overflow-wrap: anywhere; }
.related-excerpts p + p { margin-top: 10px; }
.source-context > summary { font-size: 13px; color: var(--reader-muted); min-height: 32px; padding: 6px 0; list-style: disclosure-closed; display: list-item; margin-left: 14px; }
.source-context[open] > summary { list-style: disclosure-open; }
.source-original { white-space: pre-wrap; overflow-wrap: anywhere; font-family: "AdobeSongStd-Light", "Songti SC", "STSong", serif; font-size: 19px; line-height: 2.05; padding: 8px 0 24px; }
mark { color: inherit; background: #efdcaa; padding: 2px 0; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.source-provenance { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; padding: 12px 0 20px; font-size: 12px; color: var(--reader-muted); line-height: 1.7; }
a { display: inline-flex; align-items: center; gap: 5px; color: #80562d; text-underline-offset: 4px; }
a:hover { color: #4e2d10; }
.source-note, .missing-source { font-size: 14px; color: var(--reader-muted); line-height: 1.9; }
.missing-source { padding: 16px 0; border-top: 1px solid var(--reader-rule); }
.result-limit { padding-top: 18px; }
.reader-state { padding: 56px 4px; }
.reader-state h3 { font-size: 23px; margin-bottom: 12px; }
.reader-state p { line-height: 1.9; color: var(--reader-muted); max-width: 30em; }
.retry-reader { margin-top: 22px; padding: 10px 18px; background: #eee4d4; border: 1px solid #bda78a; border-radius: 4px; }
.retry-reader:hover { background: #e4d6c1; }
@media (max-width: 700px) {
  .source-reader { inset: 8px; width: auto; border-radius: 5px; }
  .reader-header { padding: 20px; gap: 12px; }
  .source-reader-body { padding: 0 20px; }
  .dictionary-excerpt { padding: 16px; }
  .source-original { font-size: 18px; }
  h2 { font-size: 25px; }
}
.source-reader.is-docked { position: relative; inset: auto; width: 100%; height: 100%; min-height: 0; border-radius: 0; box-shadow: none; background: transparent; z-index: auto; }
.source-reader.is-docked { --reader-ink: var(--ink); --reader-muted: var(--taupe); --reader-rule: var(--line); font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.is-docked mark { background: #d9d7a9; }
.is-docked .dictionary-excerpt { background: rgba(145,128,105,.10); }
.is-docked a { color: var(--ink-2); }
.is-docked .source-reader-body { padding: 0 12px; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.is-docked .source-original { font-family: inherit; font-size: 17px; line-height: 1.8; }
.is-docked .evidence-entry { padding: 8px 0 12px; }
.is-docked h3 { font-family: inherit; font-size: 18px; font-weight: 400; }
.is-docked .dictionary-excerpt { margin: 8px 0; padding: 8px 10px; }
.is-docked blockquote { font-family: inherit; }
.docked-location { padding-top: 4px; margin: 0; }
@media (prefers-reduced-motion: reduce) { .candidate-chevron { transition: none; } }
</style>

<style scoped>
.ranked-passage { padding: 10px 0; }
.ranked-passage:first-child { padding-top: 4px; }
.ranked-passage + .ranked-passage { border-top: 1px solid var(--reader-rule); }
.ranked-text { font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; font-size: 17px; line-height: 1.9; overflow-wrap: anywhere; }
.is-docked .ranked-text,
.is-docked blockquote,
.is-docked .source-original,
.is-docked .related-excerpts p {
  /* 清刻本悦宋简体字库缺少常用繁体字，整段使用完整繁体宋体以避免逐字回退混排。 */
  font-family: "Songti TC", "Adobe Song Std", "Noto Serif CJK TC", "Source Han Serif TC", serif;
  font-size: 17px;
  font-weight: 400;
  line-height: 1.9;
}
.relevance-filter { margin: 6px 0 2px; color: var(--reader-muted); font-size: 12px; }
.relevance-filter-label { display: flex; align-items: center; gap: 8px; }
.relevance-filter-label input { flex: 1; width: 0; min-width: 36px; accent-color: #806342; cursor: pointer; }
.relevance-filter-label output { min-width: 34px; text-align: right; font-variant-numeric: tabular-nums; color: var(--reader-ink); }
.relevance-score { display: inline-block; vertical-align: 2px; margin-right: 7px; padding: 1px 5px; border: 1px solid #b6a58d; border-radius: 3px; background: #eee5d6; color: #624828; font-family: "Helvetica Neue", Arial, sans-serif; font-size: 12px; font-weight: 600; line-height: 17px; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
