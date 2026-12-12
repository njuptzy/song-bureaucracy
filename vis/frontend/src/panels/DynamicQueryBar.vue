<template>
  <section
    v-if="visible"
    ref="cardRef"
    class="dynamic-query-card"
    :class="{ 'is-collapsed': collapsed, 'is-audit': auditActive, 'is-compare': compareEnabled }"
    :style="cardStyle"
    role="region"
    :aria-label="t('vue.dynamicQuery.barAriaLabel')"
    @wheel.stop
    @pointerdown.stop
    @mousedown.stop
    @click.stop
    @dblclick.stop
    @keydown.stop
  >
    <!-- 第 1 行：查询名 + [仅命中|高亮] + 清除 -->
    <div class="dq-row dq-head-row">
      <span v-if="loading" class="dq-status-text">{{ t('vue.dynamicQuery.compiling') }}</span>
      <span v-else-if="error" class="dq-error-text" role="alert">{{ error }}</span>
      <span v-else class="dq-title" :title="spec?.rawQuery || spec?.label || ''">
        {{ headerTitle }}
      </span>

      <div class="dq-right">
        <div
          v-if="spec && !loading"
          class="dq-mode-switch"
          role="group"
          :aria-label="t('vue.dynamicQuery.displayModeAria')"
        >
          <button
            type="button"
            class="dq-mode-btn"
            :aria-pressed="displayMode === 'filter'"
            @click="$emit('update:displayMode', 'filter')"
          >{{ t('vue.dynamicQuery.modeFilterShort') }}</button>
          <button
            type="button"
            class="dq-mode-btn"
            :aria-pressed="displayMode === 'highlight'"
            @click="$emit('update:displayMode', 'highlight')"
          >{{ t('vue.dynamicQuery.modeHighlightShort') }}</button>
        </div>

        <button
          type="button"
          class="dq-icon-btn"
          :aria-label="t('vue.dynamicQuery.clearQuery')"
          :title="t('vue.dynamicQuery.clearQuery')"
          @click="$emit('clear')"
        >×</button>
      </div>
    </div>

    <!-- 第 2 行：命中数 + 步进 + 双年对照切换 + 按需解析 + 收起 -->
    <div v-if="spec && evaluation && !loading" class="dq-row dq-meta-row">
      <span class="dq-stats" :title="yearHitSummaryTitle">{{ compactHitSummary }}</span>
      <span
        v-if="evaluation.stats.excludedByEpistemic > 0"
        class="dq-epistemic-delta"
        :title="t('vue.dynamicQuery.epistemicDeltaTip')"
      >-{{ evaluation.stats.excludedByEpistemic }}</span>
      <button
        v-if="!compareEnabled && evaluation.stats.currentCategoryEntities === 0 && primaryPeakYear != null"
        type="button"
        class="dq-link-btn"
        @click="$emit('jump-year', primaryPeakYear)"
      >{{ t('vue.dynamicQuery.jumpYearShort', { year: primaryPeakYear }) }}</button>

      <div class="dq-right">
        <div
          v-if="activeQueueItems.length"
          class="dq-stepper"
          role="group"
          :aria-label="t('vue.dynamicQuery.queueAria')"
        >
          <button
            type="button"
            class="dq-step-btn"
            :aria-label="t('vue.dynamicQuery.prevItem')"
            @click="$emit('step-queue', -1)"
          >◀</button>
          <button
            type="button"
            class="dq-step-readout"
            :title="currentQueueItem ? `${currentQueueItem.title} · ${currentQueueItem.summary}` : ''"
            @click="$emit('step-queue', 0)"
          >{{ queueDisplayIndex }}/{{ activeQueueItems.length }}</button>
          <button
            type="button"
            class="dq-step-btn"
            :aria-label="t('vue.dynamicQuery.nextItem')"
            @click="$emit('step-queue', 1)"
          >▶</button>
        </div>

        <button
          type="button"
          class="dq-link-btn"
          :class="{ 'is-compare-on': compareEnabled }"
          :title="compareEnabled ? t('vue.dynamicQuery.exitCompareTip') : t('vue.dynamicQuery.enterCompareTip')"
          @click="toggleCompareMode"
        >{{ compareEnabled ? t('vue.dynamicQuery.exitCompareShort') : t('vue.dynamicQuery.compareShort') }}</button>

        <button
          v-if="canInspectPlan"
          type="button"
          class="dq-link-btn"
          :aria-expanded="inspectorOpen"
          @click="toggleInspector"
        >{{ t('vue.dynamicQuery.inspectShort') }}</button>

        <button
          type="button"
          class="dq-link-btn"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >{{ collapsed ? t('vue.dynamicQuery.expand') : t('vue.dynamicQuery.collapse') }}</button>
      </div>
    </div>

    <!-- 模式 A：双年对照动态控件（连续双滑块 + ±1微调 + 互换 + 实时计数集合差集 + 口径） -->
    <div v-if="spec && compareEnabled && !collapsed && !loading" class="dq-body dq-compare-body">
      <div class="dq-slider-row">
        <span class="dq-slider-tag is-base">{{ t('vue.dynamicQuery.compareBaseLabel') }}</span>
        <button
          type="button"
          class="dq-nudge-btn"
          :aria-label="t('vue.dynamicQuery.prevYear')"
          @click="setBaseYear(compareBaseYear - 1)"
        >◀</button>
        <span class="dq-year-num is-base">{{ compareBaseYear }}</span>
        <button
          type="button"
          class="dq-nudge-btn"
          :aria-label="t('vue.dynamicQuery.nextYear')"
          @click="setBaseYear(compareBaseYear + 1)"
        >▶</button>
        <input
          type="range"
          class="dq-range-slider is-base"
          min="960"
          max="1279"
          :value="compareBaseYear"
          :aria-label="t('vue.dynamicQuery.compareBaseSliderAria')"
          @input="onBaseSliderInput"
        />
      </div>

      <div class="dq-slider-row">
        <span class="dq-slider-tag is-target">{{ t('vue.dynamicQuery.compareTargetLabel') }}</span>
        <button
          type="button"
          class="dq-nudge-btn"
          :aria-label="t('vue.dynamicQuery.prevYear')"
          @click="setTargetYear(compareTargetYear - 1)"
        >◀</button>
        <span class="dq-year-num is-target">{{ compareTargetYear }}</span>
        <button
          type="button"
          class="dq-nudge-btn"
          :aria-label="t('vue.dynamicQuery.nextYear')"
          @click="setTargetYear(compareTargetYear + 1)"
        >▶</button>
        <input
          type="range"
          class="dq-range-slider is-target"
          min="960"
          max="1279"
          :value="compareTargetYear"
          :aria-label="t('vue.dynamicQuery.compareTargetSliderAria')"
          @input="onTargetSliderInput"
        />
        <button
          type="button"
          class="dq-swap-btn"
          :title="t('vue.dynamicQuery.compareSwapTip')"
          :aria-label="t('vue.dynamicQuery.compareSwapTip')"
          @click="swapCompareYears"
        >⇄</button>
      </div>

      <!-- 集合差集运算切换（实时显示当前大类精确计数） -->
      <div class="dq-diff-modes" role="group" :aria-label="t('vue.dynamicQuery.compareDiffModesAria')">
        <button
          v-for="item in compareModeOptions"
          :key="item.id"
          type="button"
          class="dq-chip dq-diff-btn"
          :class="`is-diff-${item.id}`"
          :aria-pressed="compareMode === item.id"
          @click="setCompareMode(item.id)"
        >
          <span>{{ t(item.labelKey) }}</span>
          <span class="dq-diff-count">{{ compareCounts[item.id] ?? 0 }}</span>
        </button>
      </div>

      <!-- 口径行：直接驱动双年差集重算 -->
      <div class="dq-filter-line dq-epistemic-line">
        <span class="dq-label">{{ t('vue.dynamicQuery.axisEpistemic') }}</span>
        <div class="dq-chips-wrap">
          <button
            v-for="item in existenceOptions"
            :key="`ex:${item.id}`"
            type="button"
            class="dq-chip"
            :aria-pressed="spec.epistemic.existenceStates.includes(item.id)"
            @click="toggleExistence(item.id)"
          >{{ t(item.labelKey) }}</button>
        </div>
      </div>
    </div>

    <!-- 模式 B：常规单年条件筛选体（仅展示已激活条件 + 1 行存续口径） -->
    <div v-else-if="spec && !collapsed && !loading" class="dq-body">
      <div class="dq-filter-line">
        <span class="dq-label">{{ t('vue.dynamicQuery.conditionsLabel') }}</span>
        <div class="dq-chips-wrap">
          <button
            v-for="chip in activeConditionChips"
            :key="chip.key"
            type="button"
            class="dq-chip is-active"
            :class="chip.cls"
            :title="chip.tip || ''"
            @click="chip.remove()"
          >{{ chip.text }} ×</button>

          <button
            type="button"
            class="dq-chip dq-add-btn"
            :aria-expanded="pickerOpen"
            @click="togglePicker"
          >{{ t('vue.dynamicQuery.addConditionShort') }}</button>
        </div>
      </div>

      <div class="dq-filter-line dq-epistemic-line">
        <span class="dq-label">{{ t('vue.dynamicQuery.axisEpistemic') }}</span>
        <div class="dq-chips-wrap">
          <button
            v-for="item in existenceOptions"
            :key="`ex:${item.id}`"
            type="button"
            class="dq-chip"
            :aria-pressed="spec.epistemic.existenceStates.includes(item.id)"
            @click="toggleExistence(item.id)"
          >{{ t(item.labelKey) }}</button>
          <button
            type="button"
            class="dq-chip"
            :aria-pressed="spec.epistemic.includeBounded"
            @click="patchSpec((next) => { next.epistemic.includeBounded = !next.epistemic.includeBounded; })"
          >{{ t('vue.dynamicQuery.includeBoundedShort') }}</button>
        </div>
      </div>
    </div>

    <!-- 「+ 筛选」轻量弹层：严格按 change_taxonomy 的 7 大类 × 25 小类分组选择，另附审校状态与语义词 -->
    <div v-if="pickerOpen && spec && !compareEnabled" class="dq-popover dq-filter-popover" role="dialog" :aria-label="t('vue.dynamicQuery.addConditionShort')">
      <div class="dq-popover-head">
        <span>{{ t('vue.dynamicQuery.filterPickerTitle') }}</span>
        <button type="button" class="dq-icon-btn" @click="pickerOpen = false">×</button>
      </div>
      <div class="dq-taxonomy-groups">
        <div
          v-for="group in changeGroups"
          :key="`tax:${group.id}`"
          class="dq-tax-group"
        >
          <button
            type="button"
            class="dq-tax-group-btn"
            :aria-pressed="spec.taxonomy.groups.includes(group.label)"
            @click="toggleGroup(group.label)"
          >{{ label(group.label) }}</button>
          <div class="dq-tax-subtypes">
            <button
              v-for="sub in group.subtypes"
              :key="`sub:${sub}`"
              type="button"
              class="dq-chip"
              :class="{ 'is-covered': !spec.taxonomy.subtypes.includes(sub) && spec.taxonomy.groups.includes(group.label) }"
              :aria-pressed="spec.taxonomy.subtypes.includes(sub)"
              @click="toggleSubtypeWithGroup(group.label, sub)"
            >{{ label(sub) }}</button>
          </div>
        </div>
      </div>
      <div class="dq-popover-divider"></div>
      <div class="dq-popover-group">
        <div class="dq-popover-label">{{ t('vue.dynamicQuery.axisAudit') }}</div>
        <div class="dq-chips-wrap">
          <button
            type="button"
            class="dq-chip is-audit-chip"
            :aria-pressed="spec.epistemic.onlyPendingReview"
            @click="patchSpec((next) => { next.epistemic.onlyPendingReview = !next.epistemic.onlyPendingReview; })"
          >{{ t('vue.dynamicQuery.onlyPending') }}</button>
          <button
            type="button"
            class="dq-chip is-audit-chip"
            :aria-pressed="spec.epistemic.onlyBounded"
            @click="patchSpec((next) => { next.epistemic.onlyBounded = !next.epistemic.onlyBounded; })"
          >{{ t('vue.dynamicQuery.onlyBounded') }}</button>
          <button
            type="button"
            class="dq-chip is-audit-chip"
            :aria-pressed="spec.epistemic.onlyUnclassified"
            @click="patchSpec((next) => { next.epistemic.onlyUnclassified = !next.epistemic.onlyUnclassified; })"
          >{{ t('vue.dynamicQuery.onlyUnclassified') }}</button>
        </div>
      </div>
      <div class="dq-popover-group">
        <div class="dq-popover-label">{{ t('vue.dynamicQuery.axisSemantic') }}</div>
        <input
          v-model="keywordDraft"
          class="dq-keyword-input"
          type="text"
          :placeholder="t('vue.dynamicQuery.addKeywordPlaceholder')"
          :aria-label="t('vue.dynamicQuery.addKeywordPlaceholder')"
          @keydown.enter.prevent="addKeyword"
        />
      </div>
    </div>

    <!-- AI / 规则解析核查弹层（仅在自然语言解析时按需展开） -->
    <div v-if="inspectorOpen && spec" class="dq-popover dq-inspector" role="dialog" :aria-label="t('vue.dynamicQuery.inspectPlan')">
      <div class="dq-popover-head">
        <span>{{ sourceBadgeText }}<template v-if="planMeta?.model"> · {{ planMeta.model }}</template></span>
        <button type="button" class="dq-icon-btn" @click="inspectorOpen = false">×</button>
      </div>
      <p v-if="planMeta?.explanation" class="dq-inspector-note">{{ planMeta.explanation }}</p>
      <ul v-if="planMeta?.warnings?.length" class="dq-inspector-warnings">
        <li v-for="(warning, idx) in planMeta.warnings" :key="idx">{{ warning }}</li>
      </ul>
      <details open>
        <summary>{{ t('vue.dynamicQuery.inspectorSpec') }}</summary>
        <pre class="dq-inspector-pre">{{ JSON.stringify(spec, null, 2) }}</pre>
      </details>
      <details v-if="planMeta?.audit?.messages?.length">
        <summary>{{ t('vue.dynamicQuery.inspectorPrompt') }}</summary>
        <pre class="dq-inspector-pre">{{ JSON.stringify(planMeta.audit.messages, null, 2) }}</pre>
      </details>
      <details v-if="planMeta?.audit?.rawResponse">
        <summary>{{ t('vue.dynamicQuery.inspectorRaw') }}</summary>
        <pre class="dq-inspector-pre">{{ planMeta.audit.rawResponse }}</pre>
      </details>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { t, label } from "../text/dict.js";
import { CHANGE_GROUPS } from "../../../shared/change_taxonomy.js";
import { DEFAULT_EXISTENCE_STATES } from "../domain/dynamic_query.js";

const props = defineProps({
  bounds: { type: Object, default: null },
  spec: { type: Object, default: null },
  evaluation: { type: Object, default: null },
  planMeta: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: "" },
  displayMode: { type: String, default: "filter" },
  currentYear: { type: Number, default: null },
  queueIndex: { type: Number, default: 0 },
  fontFamily: { type: String, default: "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif" },
});

const emit = defineEmits([
  "update:spec",
  "update:displayMode",
  "jump-year",
  "clear",
  "step-queue",
  "collapse-change",
  "height-change",
]);

const cardRef = ref(null);
const collapsed = ref(false);
const pickerOpen = ref(false);
const inspectorOpen = ref(false);
const keywordDraft = ref("");
let lastMeasuredHeight = 0;
let resizeObserver = null;
let sliderRafId = null;
let pendingSliderUpdate = null;

function cancelPendingSlider() {
  if (sliderRafId != null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(sliderRafId);
  }
  sliderRafId = null;
  pendingSliderUpdate = null;
}

function flushSliderUpdate() {
  sliderRafId = null;
  const task = pendingSliderUpdate;
  pendingSliderUpdate = null;
  if (!task) return;
  if (task.kind === "base") setBaseYear(task.year);
  else if (task.kind === "target") setTargetYear(task.year);
}

function scheduleSliderUpdate(kind, year) {
  pendingSliderUpdate = { kind, year };
  if (typeof requestAnimationFrame !== "function") {
    flushSliderUpdate();
    return;
  }
  if (sliderRafId == null) {
    sliderRafId = requestAnimationFrame(flushSliderUpdate);
  }
}

function reportHeight() {
  const height = cardRef.value ? Math.ceil(cardRef.value.offsetHeight) : 0;
  if (height === lastMeasuredHeight) return;
  lastMeasuredHeight = height;
  emit("height-change", height);
}

function attachObserver(el) {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (el && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => reportHeight());
    resizeObserver.observe(el);
  }
}

watch(cardRef, (el) => {
  attachObserver(el);
  nextTick(reportHeight);
}, { flush: "post" });

onMounted(() => {
  attachObserver(cardRef.value);
  nextTick(reportHeight);
});

onBeforeUnmount(() => {
  cancelPendingSlider();
  resizeObserver?.disconnect();
  resizeObserver = null;
});

watch(collapsed, (val) => {
  if (val) {
    pickerOpen.value = false;
    inspectorOpen.value = false;
  }
  emit("collapse-change", val);
  nextTick(reportHeight);
});
watch(() => [props.spec, props.loading, props.error, props.bounds?.width], () => {
  if (!props.spec) {
    cancelPendingSlider();
    pickerOpen.value = false;
    inspectorOpen.value = false;
  }
  nextTick(reportHeight);
});

const visible = computed(() => Boolean(props.bounds && (props.spec || props.loading || props.error)));

const cardStyle = computed(() => ({
  left: `${props.bounds?.x ?? 0}px`,
  top: `${props.bounds?.y ?? 0}px`,
  width: `${props.bounds?.width ?? 0}px`,
  fontFamily: props.fontFamily,
}));

const compareEnabled = computed(() => Boolean(props.spec?.compare?.enabled));
const compareBaseYear = computed(() => props.evaluation?.compare?.baseYear ?? props.spec?.compare?.baseYear ?? 1080);
const compareTargetYear = computed(() => props.currentYear ?? props.evaluation?.compare?.targetYear ?? props.spec?.compare?.targetYear ?? 1082);
const compareMode = computed(() => props.evaluation?.compare?.mode ?? props.spec?.compare?.mode ?? "changed");
const compareCounts = computed(() => props.evaluation?.compare?.counts || { changed: 0, added: 0, removed: 0, reparented: 0, persisted: 0 });

const headerTitle = computed(() => {
  if (compareEnabled.value) {
    return t("vue.dynamicQuery.compareTitle", {
      base: compareBaseYear.value,
      target: compareTargetYear.value,
    });
  }
  return props.spec?.label || props.spec?.rawQuery || t("vue.dynamicQuery.defaultTitle");
});

const sourceKind = computed(() => props.planMeta?.source || "preset");
const canInspectPlan = computed(() => sourceKind.value === "llm" || sourceKind.value === "rule_fallback");
const sourceBadgeText = computed(() => {
  if (sourceKind.value === "llm") return t("vue.dynamicQuery.sourceLlm");
  if (sourceKind.value === "rule_fallback") return t("vue.dynamicQuery.sourceRule");
  return t("vue.dynamicQuery.sourcePreset");
});

const auditActive = computed(() => Boolean(
  !compareEnabled.value
  && (props.spec?.epistemic?.onlyPendingReview
    || props.spec?.epistemic?.onlyBounded
    || props.spec?.epistemic?.onlyUnclassified),
));

const activeQueueItems = computed(() => {
  const inYear = props.evaluation?.currentYearQueueItems || [];
  return inYear.length ? inYear : (props.evaluation?.queueItems || []);
});

const currentQueueItem = computed(() => {
  const items = activeQueueItems.value;
  if (!items.length) return null;
  const idx = Math.max(0, Math.min(items.length - 1, props.queueIndex));
  return items[idx] || null;
});

const queueDisplayIndex = computed(() => {
  const len = activeQueueItems.value.length;
  if (!len) return 0;
  return Math.max(0, Math.min(len - 1, props.queueIndex)) + 1;
});

const primaryPeakYear = computed(() => (
  props.evaluation?.windowPeakYears?.[0] ?? props.evaluation?.peakYears?.[0] ?? null
));

const compactHitSummary = computed(() => {
  const ev = props.evaluation;
  if (!ev) return "";
  if (ev.compare?.active) {
    const modeKey = `vue.dynamicQuery.compareMode_${ev.compare.mode}`;
    return t("vue.dynamicQuery.compareCompactHit", {
      mode: t(modeKey),
      count: ev.stats?.currentCategoryEntities ?? 0,
    });
  }
  const year = props.currentYear ?? ev.activeYear ?? "";
  const catCount = ev.stats?.currentCategoryEntities ?? ev.stats?.currentYearEntities ?? 0;
  const totalCount = ev.stats?.currentYearEntities ?? catCount;
  if (ev.selectedCategory && totalCount > catCount) {
    return t("vue.dynamicQuery.compactHitWithTotal", { year, count: catCount, total: totalCount });
  }
  return t("vue.dynamicQuery.compactHit", { year, count: catCount });
});

const yearHitSummaryTitle = computed(() => {
  const ev = props.evaluation;
  if (!ev) return "";
  const category = ev.selectedCategory ? label(ev.selectedCategory) : t("vue.dynamicQuery.allCategories");
  if (ev.compare?.active) {
    const c = ev.compare.counts;
    return t("vue.dynamicQuery.compareSummaryTip", {
      base: ev.compare.baseYear,
      target: ev.compare.targetYear,
      category,
      added: c.added,
      removed: c.removed,
      reparented: c.reparented,
      persisted: c.persisted,
    });
  }
  const year = props.currentYear ?? ev.activeYear ?? "";
  const catCount = ev.stats?.currentCategoryEntities ?? ev.stats?.currentYearEntities ?? 0;
  return t("vue.dynamicQuery.yearHitSummary", {
    year,
    category,
    count: catCount,
    years: ev.stats?.activeYears ?? 0,
  });
});

const compareModeOptions = [
  { id: "changed", labelKey: "vue.dynamicQuery.compareMode_changed" },
  { id: "added", labelKey: "vue.dynamicQuery.compareMode_added" },
  { id: "removed", labelKey: "vue.dynamicQuery.compareMode_removed" },
  { id: "reparented", labelKey: "vue.dynamicQuery.compareMode_reparented" },
  { id: "persisted", labelKey: "vue.dynamicQuery.compareMode_persisted" },
];

const changeGroups = CHANGE_GROUPS;
const groupSubtypesMap = new Map(CHANGE_GROUPS.map((g) => [g.label, new Set(g.subtypes)]));
const existenceOptions = [
  { id: "certain", labelKey: "vue.dynamicQuery.stateCertain" },
  { id: "possible", labelKey: "vue.dynamicQuery.statePossible" },
  { id: "presumed", labelKey: "vue.dynamicQuery.statePresumed" },
  { id: "weak", labelKey: "vue.dynamicQuery.stateWeak" },
];

const activeConditionChips = computed(() => {
  const spec = props.spec;
  if (!spec) return [];
  const chips = [];
  for (const sub of spec.taxonomy.subtypes || []) {
    chips.push({ key: `s:${sub}`, text: label(sub), cls: "", remove: () => toggleSubtype(sub) });
  }
  for (const group of spec.taxonomy.groups || []) {
    chips.push({ key: `g:${group}`, text: label(group), cls: "", remove: () => toggleGroup(group) });
  }
  if (spec.taxonomy.temporalPattern === "abolish_then_restore") {
    chips.push({
      key: "pat:restore",
      text: t("vue.dynamicQuery.patternAbolishThenRestore"),
      cls: "",
      remove: () => togglePattern("abolish_then_restore"),
    });
  } else if (spec.taxonomy.temporalPattern === "multi_reparent") {
    chips.push({
      key: "pat:reparent",
      text: t("vue.dynamicQuery.patternMultiReparent"),
      cls: "",
      remove: () => togglePattern("multi_reparent"),
    });
  }
  for (const name of spec.topology.ancestorNames || []) {
    chips.push({
      key: `anc:${name}`,
      text: t("vue.dynamicQuery.underEntity", { name }),
      cls: "is-entity",
      remove: () => removeEntityRef("ancestor", name),
    });
  }
  for (const name of spec.topology.relatedEntityNames || []) {
    chips.push({
      key: `rel:${name}`,
      text: t("vue.dynamicQuery.relatedEntity", { name }),
      cls: "is-entity",
      remove: () => removeEntityRef("related", name),
    });
  }
  for (const kw of spec.semantic.keywords || []) {
    chips.push({
      key: `kw:${kw}`,
      text: kw,
      cls: "is-semantic",
      tip: t("vue.dynamicQuery.semanticChipTip"),
      remove: () => removeKeyword(kw),
    });
  }
  if (spec.epistemic.onlyPendingReview) {
    chips.push({
      key: "aud:pending",
      text: t("vue.dynamicQuery.onlyPending"),
      cls: "is-audit-chip",
      remove: () => patchSpec((next) => { next.epistemic.onlyPendingReview = false; }),
    });
  }
  if (spec.epistemic.onlyBounded) {
    chips.push({
      key: "aud:bounded",
      text: t("vue.dynamicQuery.onlyBounded"),
      cls: "is-audit-chip",
      remove: () => patchSpec((next) => { next.epistemic.onlyBounded = false; }),
    });
  }
  if (spec.epistemic.onlyUnclassified) {
    chips.push({
      key: "aud:unclassified",
      text: t("vue.dynamicQuery.onlyUnclassified"),
      cls: "is-audit-chip",
      remove: () => patchSpec((next) => { next.epistemic.onlyUnclassified = false; }),
    });
  }
  return chips;
});

function clampSongYear(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return 1082;
  return Math.max(960, Math.min(1279, num));
}

function toggleCompareMode() {
  cancelPendingSlider();
  pickerOpen.value = false;
  patchSpec((next) => {
    const currentlyOn = Boolean(next.compare?.enabled);
    if (currentlyOn) {
      next.compare = { enabled: false, baseYear: null, targetYear: null, mode: "changed" };
    } else {
      const target = clampSongYear(props.currentYear ?? 1082);
      const base = clampSongYear(target === 1082 ? 1080 : Math.max(960, target - 2));
      next.compare = { enabled: true, baseYear: base, targetYear: target, mode: "changed" };
    }
  });
}

function setBaseYear(year) {
  const nextYear = clampSongYear(year);
  if (nextYear === compareBaseYear.value) return;
  patchSpec((next) => {
    next.compare = {
      enabled: true,
      baseYear: nextYear,
      targetYear: compareTargetYear.value,
      mode: compareMode.value,
    };
  });
}

function setTargetYear(year) {
  const nextYear = clampSongYear(year);
  if (nextYear === compareTargetYear.value) return;
  patchSpec((next) => {
    next.compare = {
      enabled: true,
      baseYear: compareBaseYear.value,
      targetYear: nextYear,
      mode: compareMode.value,
    };
  });
}

function onBaseSliderInput(event) {
  scheduleSliderUpdate("base", event.target.value);
}

function onTargetSliderInput(event) {
  scheduleSliderUpdate("target", event.target.value);
}

function swapCompareYears() {
  cancelPendingSlider();
  const prevBase = compareBaseYear.value;
  const prevTarget = compareTargetYear.value;
  patchSpec((next) => {
    next.compare = {
      enabled: true,
      baseYear: prevTarget,
      targetYear: prevBase,
      mode: compareMode.value,
    };
  });
}

function setCompareMode(mode) {
  patchSpec((next) => {
    next.compare = {
      enabled: true,
      baseYear: compareBaseYear.value,
      targetYear: compareTargetYear.value,
      mode,
    };
  });
}

function togglePicker() {
  inspectorOpen.value = false;
  pickerOpen.value = !pickerOpen.value;
}

function toggleInspector() {
  pickerOpen.value = false;
  inspectorOpen.value = !inspectorOpen.value;
}

function cloneSpec() {
  return JSON.parse(JSON.stringify(props.spec));
}

function patchSpec(mutator) {
  if (!props.spec) return;
  const next = cloneSpec();
  mutator(next);
  emit("update:spec", next);
}

function toggleGroup(group) {
  patchSpec((next) => {
    const list = next.taxonomy.groups;
    const idx = list.indexOf(group);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push(group);
      const children = groupSubtypesMap.get(group);
      if (children) {
        next.taxonomy.subtypes = next.taxonomy.subtypes.filter((s) => !children.has(s));
      }
    }
  });
}

function toggleSubtype(sub) {
  patchSpec((next) => {
    const list = next.taxonomy.subtypes;
    const idx = list.indexOf(sub);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(sub);
  });
}

function toggleSubtypeWithGroup(groupLabel, sub) {
  patchSpec((next) => {
    const gIdx = next.taxonomy.groups.indexOf(groupLabel);
    if (gIdx >= 0) {
      next.taxonomy.groups.splice(gIdx, 1);
      if (!next.taxonomy.subtypes.includes(sub)) next.taxonomy.subtypes.push(sub);
      return;
    }
    const sIdx = next.taxonomy.subtypes.indexOf(sub);
    if (sIdx >= 0) next.taxonomy.subtypes.splice(sIdx, 1);
    else next.taxonomy.subtypes.push(sub);
  });
}

function togglePattern(pattern) {
  patchSpec((next) => {
    next.taxonomy.temporalPattern = next.taxonomy.temporalPattern === pattern ? "" : pattern;
  });
}

function removeEntityRef(kind, name) {
  patchSpec((next) => {
    if (kind === "ancestor") {
      const idx = next.topology.ancestorNames.indexOf(name);
      if (idx >= 0) {
        next.topology.ancestorNames.splice(idx, 1);
        next.topology.ancestorIds.splice(idx, 1);
      }
    } else {
      const idx = next.topology.relatedEntityNames.indexOf(name);
      if (idx >= 0) {
        next.topology.relatedEntityNames.splice(idx, 1);
        next.topology.relatedEntityIds.splice(idx, 1);
      }
    }
  });
}

function removeKeyword(kw) {
  patchSpec((next) => {
    next.semantic.keywords = next.semantic.keywords.filter((item) => item !== kw);
  });
}

function addKeyword() {
  const clean = keywordDraft.value.trim();
  if (!clean) return;
  keywordDraft.value = "";
  patchSpec((next) => {
    if (!next.semantic.keywords.includes(clean)) {
      next.semantic.keywords.push(clean);
    }
  });
}

function toggleExistence(stateId) {
  patchSpec((next) => {
    const set = new Set(next.epistemic.existenceStates || DEFAULT_EXISTENCE_STATES);
    if (set.has(stateId)) {
      if (set.size <= 1) return;
      set.delete(stateId);
    } else {
      set.add(stateId);
    }
    next.epistemic.existenceStates = DEFAULT_EXISTENCE_STATES.filter((id) => set.has(id));
  });
}
</script>

<style scoped>
.dynamic-query-card {
  position: absolute;
  z-index: 20;
  box-sizing: border-box;
  border: 0.8px solid #56390588;
  background: rgba(245, 243, 236, 0.96) url('../assets/timeline/paper.png') center/cover;
  color: #563905;
  padding: 5px 7px;
  pointer-events: auto;
  font-size: 11px;
  line-height: 1.35;
}
.dynamic-query-card.is-audit {
  border-color: #a23a26a6;
}
.dynamic-query-card.is-compare {
  border-color: #8c6d3fb8;
}
.dq-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 20px;
}
.dq-meta-row {
  margin-top: 3px;
}
.dq-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: #351704;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dq-status-text { flex: 1; color: #896137; font-size: 11px; }
.dq-error-text { flex: 1; color: #a23a26; font-size: 11px; }
.dq-stats {
  color: #563905;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dq-epistemic-delta {
  flex: none;
  padding: 0 3px;
  font-size: 10px;
  color: #a23a26;
  border: 0.7px dashed #a23a2680;
  white-space: nowrap;
}
.dq-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.dq-mode-switch {
  display: inline-flex;
  border: 0.7px solid #56390588;
  background: #fbf8f1;
}
.dq-mode-btn,
.dq-icon-btn,
.dq-link-btn,
.dq-step-btn,
.dq-step-readout,
.dq-chip,
.dq-nudge-btn,
.dq-swap-btn {
  font: inherit;
  color: inherit;
  background: transparent;
  border-radius: 0;
  cursor: pointer;
}
.dq-mode-btn {
  border: 0;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 17px;
  white-space: nowrap;
}
.dq-mode-btn + .dq-mode-btn {
  border-left: 0.6px solid #56390555;
}
.dq-mode-btn[aria-pressed="true"] {
  background: #563905;
  color: #f5f3ec;
}
.dq-icon-btn {
  border: 0;
  padding: 0 3px;
  font-size: 13px;
  line-height: 16px;
  color: #756156;
}
.dq-icon-btn:hover { color: #a23a26; }
.dq-link-btn {
  border: 0;
  padding: 0 2px;
  font-size: 10.5px;
  color: #756156;
  white-space: nowrap;
}
.dq-link-btn:hover { color: #351704; text-decoration: underline; }
.dq-link-btn.is-compare-on { color: #8c5a2b; }
.dq-stepper {
  display: inline-flex;
  align-items: center;
  border: 0.7px solid #56390580;
  background: #fbf8f1;
}
.dq-step-btn {
  border: 0;
  padding: 0 4px;
  font-size: 9px;
  line-height: 16px;
}
.dq-step-btn:hover { background: #a5a68d33; }
.dq-step-readout {
  border: 0;
  border-left: 0.6px solid #56390540;
  border-right: 0.6px solid #56390540;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 16px;
  white-space: nowrap;
}
.dq-body {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 0.6px solid #91806959;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dq-slider-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 19px;
}
.dq-slider-tag {
  flex: none;
  font-size: 10.5px;
  width: 24px;
  white-space: nowrap;
}
.dq-slider-tag.is-base { color: #a23a26; }
.dq-slider-tag.is-target { color: #351704; }
.dq-year-num {
  flex: none;
  width: 31px;
  text-align: center;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dq-year-num.is-base { color: #a23a26; }
.dq-year-num.is-target { color: #351704; }
.dq-nudge-btn {
  flex: none;
  border: 0.6px solid #91806980;
  padding: 0 3px;
  font-size: 8.5px;
  line-height: 15px;
  background: #fbf8f1;
  color: #756156;
}
.dq-nudge-btn:hover { background: #eae4d8; color: #351704; }
.dq-range-slider {
  flex: 1 1 auto;
  min-width: 60px;
  height: 14px;
  margin: 0;
  cursor: pointer;
}
.dq-range-slider.is-base { accent-color: #a23a26; }
.dq-range-slider.is-target { accent-color: #351704; }
.dq-swap-btn {
  flex: none;
  border: 0.7px solid #9180698c;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 16px;
  background: #fbf8f1;
  color: #563905;
}
.dq-swap-btn:hover { background: #eae4d8; border-color: #563905; }
.dq-diff-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}
.dq-diff-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.dq-diff-count {
  font-size: 10px;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}
.dq-diff-btn.is-diff-added { border-color: #496b5d88; color: #496b5d; }
.dq-diff-btn.is-diff-added[aria-pressed="true"] { border-color: #496b5d; background: #496b5d; color: #fbf8f1; }
.dq-diff-btn.is-diff-removed { border-color: #a23a2688; color: #a23a26; }
.dq-diff-btn.is-diff-removed[aria-pressed="true"] { border-color: #a23a26; background: #a23a26; color: #fbf8f1; }
.dq-diff-btn.is-diff-reparented { border-color: #9a631888; color: #9a6318; }
.dq-diff-btn.is-diff-reparented[aria-pressed="true"] { border-color: #9a6318; background: #9a6318; color: #fbf8f1; }
.dq-filter-line {
  display: flex;
  align-items: flex-start;
  gap: 5px;
}
.dq-label {
  flex: none;
  color: #918069;
  font-size: 10.5px;
  line-height: 19px;
  white-space: nowrap;
}
.dq-chips-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  max-height: 44px;
  overflow-y: auto;
}
.dq-epistemic-line .dq-chips-wrap {
  max-height: none;
  overflow: visible;
}
.dq-chip {
  border: 0.7px solid #9180698c;
  padding: 0 5px;
  font-size: 10.5px;
  line-height: 17px;
  background: #fbf8f1;
  color: #563905;
  white-space: nowrap;
}
.dq-chip:hover { background: #eae4d8; }
.dq-chip[aria-pressed="true"],
.dq-chip.is-active {
  border-color: #563905;
  background: #563905;
  color: #f5f3ec;
}
.dq-chip.is-audit-chip[aria-pressed="true"],
.dq-chip.is-audit-chip.is-active {
  border-color: #a23a26;
  background: #a23a26;
  color: #f5f3ec;
}
.dq-chip.is-semantic.is-active {
  border-style: dashed;
  border-color: #563905;
  background: #eae4d8;
  color: #351704;
}
.dq-chip.is-entity.is-active {
  border-color: #756156;
  background: #eae4d8;
  color: #351704;
}
.dq-add-btn {
  border-style: dashed;
  color: #756156;
}
.dq-popover {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 25;
  border: 0.8px solid #563905;
  background: #f5f3ec url('../assets/timeline/paper.png') center/cover;
  padding: 7px 8px;
  box-shadow: 0 4px 12px rgba(53, 23, 4, 0.14);
}
.dq-filter-popover {
  max-height: 360px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #91806988 transparent;
}
.dq-taxonomy-groups {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dq-tax-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dq-tax-group-btn {
  align-self: flex-start;
  border: 0;
  border-bottom: 0.7px dashed #91806999;
  padding: 0 2px;
  font: inherit;
  font-size: 10.5px;
  line-height: 16px;
  color: #756156;
  background: transparent;
  cursor: pointer;
}
.dq-tax-group-btn:hover {
  color: #351704;
  border-bottom-color: #563905;
}
.dq-tax-group-btn[aria-pressed="true"] {
  border: 0.7px solid #563905;
  padding: 0 5px;
  background: #563905;
  color: #f5f3ec;
}
.dq-tax-subtypes {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}
.dq-chip.is-covered {
  border-color: #56390588;
  background: #eae4d8;
  color: #351704;
}
.dq-popover-divider {
  margin: 7px 0 6px;
  border-top: 0.6px solid #91806966;
}
.dq-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #351704;
  padding-bottom: 4px;
  margin-bottom: 5px;
  border-bottom: 0.6px solid #91806966;
}
.dq-popover-group + .dq-popover-group {
  margin-top: 6px;
}
.dq-popover-label {
  font-size: 10px;
  color: #918069;
  margin-bottom: 3px;
}
.dq-popover .dq-chips-wrap {
  max-height: none;
  overflow: visible;
}
.dq-keyword-input {
  width: 100%;
  box-sizing: border-box;
  border: 0.7px dashed #918069;
  background: #fbf8f1;
  color: #563905;
  font: inherit;
  font-size: 11px;
  padding: 2px 6px;
  line-height: 17px;
  outline: none;
}
.dq-keyword-input:focus { border-style: solid; border-color: #563905; }
.dq-inspector {
  max-height: 300px;
  overflow-y: auto;
}
.dq-inspector-note {
  margin: 0 0 5px;
  color: #563905;
  font-size: 11px;
}
.dq-inspector-warnings {
  margin: 0 0 6px;
  padding-left: 14px;
  color: #a23a26;
  font-size: 10.5px;
}
.dq-inspector details { margin-top: 4px; }
.dq-inspector summary { cursor: pointer; color: #756156; font-size: 10.5px; }
.dq-inspector-pre {
  margin: 3px 0 0;
  padding: 5px;
  background: rgba(251, 248, 241, 0.92);
  border: 0.6px solid #91806955;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  line-height: 1.4;
  max-height: 130px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
