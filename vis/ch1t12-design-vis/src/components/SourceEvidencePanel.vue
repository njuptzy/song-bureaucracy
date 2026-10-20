<template>
  <aside :class="['source-reader', { 'is-docked': docked }]" aria-labelledby="source-reader-title" @keydown.esc.stop="emit('close')">
    <header v-if="!docked" class="reader-header">
      <div class="reader-heading">
        <h2 id="source-reader-title">古籍原文</h2>
        <p class="reader-location">{{ request.label }}</p>
      </div>
      <button ref="closeButton" class="close-reader" aria-label="关闭古籍原文" @click="emit('close')">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        <span>关闭</span>
      </button>
    </header>
    <div ref="readerBody" class="source-reader-body" :aria-busy="loading">
      <p v-if="docked" class="reader-location docked-location">{{ request.label }}</p>
      <div v-if="loading" class="reader-state" role="status">
        <h3>正在读取关联原文</h3><p>载入词条相关的古籍原文…</p>
      </div>
      <div v-else-if="error" class="reader-state" role="alert"><h3>原文暂时无法读取</h3><p>{{ error }}</p><button class="retry-reader" @click="load">重新加载</button></div>
      <div v-else-if="!data?.enabled" class="reader-state"><h3>尚未接入古籍原文</h3><p>当前服务未配置古籍关联库。</p></div>
      <div v-else-if="!data.items?.length" class="reader-state"><h3>暂未找到关联结果</h3><p>这处引用可能已修订，或尚未建立索引。</p></div>
      <template v-else>
        <p v-if="data.truncated" class="source-note result-limit">结果较多，仅显示前 {{ data.items.length }} 项。</p>
        <article v-for="item in data.items" :key="`${resultRevision}:${item.id}`" class="evidence-entry">
          <div class="entry-heading"><h3>{{ item.entry_title }}</h3><span class="entry-kind">辞典词条</span></div>
          <p class="entry-locator">{{ item.locator_raw }}</p>
          <section v-if="item.quote_raw" class="dictionary-excerpt" aria-label="辞典引文">
            <h4>辞典引文</h4>
            <blockquote>{{ item.quote_raw }}</blockquote>
          </section>
          <div class="match-description">
            <span class="source-status" :class="{ 'match-exact': hasRelatedSource(item) }">{{ statusLabel(item) }}</span>
            <span v-if="item.candidates?.some(candidate => highlightSpans(candidate, item).length)" class="highlight-key"><i aria-hidden="true"></i>相关原句</span>
          </div>
          <div v-if="scoreSummary(item).total" class="relevance-filter">
            <label class="relevance-filter-label"><span>筛选严格度</span><input v-model.number="strictness" type="range" min="0" max="100" step="1" aria-label="筛选严格度" :aria-valuetext="`${strictness}%，显示 ${scoreSummary(item).visible} 段`" /><output>{{ strictness }}%</output></label>
            <span class="relevance-filter-count">{{ scoreSummary(item).visible }} / {{ scoreSummary(item).total }} 段</span>
          </div>
          <p v-if="!item.candidates?.length" class="missing-source">{{ missingLabel(item.status) }}</p>
          <details v-for="(candidate, index) in item.candidates || []" :key="candidate.candidate_id" class="source-candidate" :open="index === 0">
            <summary>
              <svg class="candidate-chevron" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
              <span class="candidate-heading"><span class="candidate-rank">{{ candidate.locator_browse ? (candidate.topic_found ? '词条相关段落' : '所引卷正文') : (index === 0 ? '相关原文' : `相关原文 ${index + 1}`) }}</span><span class="candidate-title">{{ candidate.title }}</span></span>
              <span v-if="candidate.chapter_match === false" class="chapter-warning">卷次不符</span>
            </summary>
            <div class="candidate-content">
              <p v-if="candidate.locator_browse && !candidate.paragraph_scores && !relatedExcerpts(candidate, item).length" class="source-note">{{ candidate.topic_found ? '按所引卷次与词条名称找到相关段落。' : '展示所引卷正文，可在文中查阅相关内容。' }}</p>
              <section v-if="relatedExcerpts(candidate, item).length" class="related-excerpts" aria-label="相关原句">
                <h4>相关段落</h4>
                <p v-for="(excerpt, n) in relatedExcerpts(candidate, item)" :key="n"><span v-if="Number.isFinite(excerpt.score)" class="relevance-score" :aria-label="`TF-IDF 相似度 ${excerpt.score.toFixed(3)}`" title="字符与双字 TF-IDF 余弦相似度；不是正确概率">{{ excerpt.score.toFixed(3) }}</span>{{ excerpt.text }}</p>
              </section>
              <p v-if="candidate.paragraph_scores && !relatedExcerpts(candidate, item).length" class="source-note">没有达到当前阈值的段落</p>
              <details v-if="candidate.paragraph_scores || relatedExcerpts(candidate, item).length" class="source-context">
                <summary>查看上下文</summary>
                <p class="source-original"><template v-for="(segment, n) in evidenceSegments(candidate.raw, highlightSpans(candidate, item))" :key="n"><mark v-if="segment.highlighted">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></p>
              </details>
              <p v-else class="source-original"><template v-for="(segment, n) in evidenceSegments(candidate.raw, highlightSpans(candidate, item))" :key="n"><mark v-if="segment.highlighted">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></p>
              <div v-if="safeSourceUrl(candidate.source)" class="source-provenance">
                <a v-if="safeSourceUrl(candidate.source)" :href="safeSourceUrl(candidate.source)" target="_blank" rel="noopener noreferrer">来源网页<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M6 3h7v7M13 3 4 12M9 13H3V7" /></svg></a>
              </div>
            </div>
          </details>
        </article>
      </template>
    </div>
    <footer class="reader-footer"><p>网络录入本 · 相关原文供对照查阅</p><span>{{ docked ? "Esc 收起" : "Esc 关闭" }}</span></footer>
  </aside>
</template>
<script setup>
import { nextTick, ref, watch, onMounted, onUnmounted } from 'vue';
import { relevanceSummary, filterParagraphs } from '../utils/source_relevance';
import { evidenceSegments, safeSourceUrl } from '../utils/source_links';
const props = defineProps({ request: { type: Object, required: true }, docked: { type: Boolean, default: false } });
const emit = defineEmits(['close']);
const data = ref(null), loading = ref(false), error = ref(''), closeButton = ref(null);
const readerBody = ref(null), resultRevision = ref(0);
const strictness = ref(50);
const scoreSummary = item => relevanceSummary(item, strictness.value);
let controller;
const labels = { corpus_missing: '所引卷次尚未收录', locator_only: '暂未找到相关段落', not_found_in_available_corpus: '已收录文本中暂未找到相关段落' };
const sentenceSpans = candidate => candidate.related_spans?.length ? candidate.related_spans : (candidate.alignment?.spans || []);
const highlightSpans = (candidate, item) => candidate.paragraph_scores ? filterParagraphs(candidate, scoreSummary(item).threshold) : (sentenceSpans(candidate).length ? sentenceSpans(candidate) : (candidate.topic_spans || []));
const relatedExcerpts = (candidate, item) => candidate.paragraph_scores ? filterParagraphs(candidate, scoreSummary(item).threshold) : candidate.scored_excerpts ?? evidenceSegments(candidate.raw, sentenceSpans(candidate)).filter(segment => segment.highlighted).map(segment => ({ text: segment.text }));
const hasRelatedSource = item => item.candidates?.some(candidate => candidate.topic_found || !candidate.locator_browse);
const statusLabel = item => {
  if (item.candidates?.some(candidate => candidate.topic_found)) return '已找到词条相关原文';
  if (hasRelatedSource(item)) return '相关原文';
  if (item.candidates?.some(candidate => candidate.locator_browse)) return '所引卷正文';
  return labels[item.status] || '暂未找到相关原文';
};
const missingLabel = status => status === 'corpus_missing' ? '需要补充该卷可检索的文字原文。' : '当前没有可展示的原文片段。';
async function load() {
  strictness.value = 50;
  controller?.abort();
  const active = new AbortController(); controller = active;
  resultRevision.value += 1;
  loading.value = true; error.value = ''; data.value = null;
  try {
    const params = new URLSearchParams({ text: props.request.text, book: props.request.book, locator: props.request.label });
    const response = await fetch(`/api/source-links?${params}`, { signal: active.signal });
    if (!response.ok) throw new Error(`读取失败（${response.status}）`);
    const result = await response.json();
    if (controller === active) data.value = result;
  } catch (err) { if (controller === active && err.name !== 'AbortError') error.value = err.message || '暂时无法读取，请重试。'; }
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
.entry-kind { color: var(--reader-muted); font-size: 12px; }
.entry-locator { margin-top: 6px; font-size: 13px; color: var(--reader-muted); line-height: 1.8; overflow-wrap: anywhere; }
.dictionary-excerpt { margin: 22px 0; padding: 18px 20px; background: #f4eee3; }
h4 { color: #73604d; font-size: 12px; font-weight: 500; margin-bottom: 10px; }
blockquote { margin: 0; font-family: "AdobeSongStd-Light", "Songti SC", "STSong", serif; font-size: 17px; line-height: 1.95; overflow-wrap: anywhere; }
.match-description { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 14px; font-size: 12px; line-height: 1.7; }
.source-status { color: #856022; }
.match-exact { color: #4e674f; }
.highlight-key { display: inline-flex; align-items: center; gap: 6px; color: var(--reader-muted); }
.highlight-key i { width: 13px; height: 10px; background: #efdcaa; }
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
.reader-footer { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 13px 32px; border-top: 1px solid var(--reader-rule); font-size: 11px; color: var(--reader-muted); line-height: 1.7; }
.reader-footer span { flex: none; }
@media (max-width: 700px) {
  .source-reader { inset: 8px; width: auto; border-radius: 5px; }
  .reader-header { padding: 20px; gap: 12px; }
  .source-reader-body { padding: 0 20px; }
  .reader-footer { padding: 12px 20px; }
  .reader-footer span { display: none; }
  .dictionary-excerpt { padding: 16px; }
  .source-original { font-size: 18px; }
  h2 { font-size: 25px; }
}
.source-reader.is-docked { position: relative; inset: auto; width: 100%; height: 100%; min-height: 0; border-radius: 0; box-shadow: none; background: transparent; z-index: auto; }
.source-reader.is-docked { --reader-ink: var(--ink); --reader-muted: var(--taupe); --reader-rule: var(--line); font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.is-docked .source-status, .is-docked .match-exact { color: var(--ink-2); }
.is-docked mark, .is-docked .highlight-key i { background: #d9d7a9; }
.is-docked .dictionary-excerpt { background: rgba(145,128,105,.10); }
.is-docked a { color: var(--ink-2); }
.is-docked .reader-footer { font-family: inherit; }
.is-docked .source-reader-body { padding: 0 12px; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
.is-docked .reader-footer { padding: 10px 12px; }
.is-docked .source-original { font-family: inherit; font-size: 17px; line-height: 1.8; }
.is-docked .evidence-entry { padding: 18px 0; }
.is-docked h3 { font-family: inherit; font-size: 18px; font-weight: 400; }
.is-docked .dictionary-excerpt { margin: 16px 0; padding: 12px; }
.is-docked blockquote { font-family: inherit; }
.docked-location { padding-top: 18px; margin: 0; }
@media (prefers-reduced-motion: reduce) { .candidate-chevron { transition: none; } }
</style>

<style scoped>
.relevance-filter { margin: 8px 0 12px; color: var(--reader-muted); font-size: 12px; }
.relevance-filter-label { display: flex; align-items: center; gap: 8px; }
.relevance-filter-label input { flex: 1; width: 0; min-width: 36px; accent-color: #806342; cursor: pointer; }
.relevance-filter-label output { min-width: 34px; text-align: right; font-variant-numeric: tabular-nums; color: var(--reader-ink); }
.relevance-filter-count { display: block; text-align: right; font-size: 11px; line-height: 1.4; }
.relevance-score { display: inline-block; vertical-align: 2px; margin-right: 7px; padding: 1px 5px; border: 1px solid #b6a58d; border-radius: 3px; background: #eee5d6; color: #624828; font-family: "Helvetica Neue", Arial, sans-serif; font-size: 12px; font-weight: 600; line-height: 17px; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
