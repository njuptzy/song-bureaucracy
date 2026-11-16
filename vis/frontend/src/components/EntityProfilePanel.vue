<template>
  <section v-if="groups.length" class="profile-panel" aria-label="制度信息">
    <header class="profile-heading">
      <h2>制度信息</h2>
      <svg class="profile-title-rule" width="190" height="57" viewBox="0 0 190 57" aria-hidden="true"><line x1="1.65" x2="174.4" y1="48.81" y2="48.81" /></svg>
      <button class="profile-fold" type="button" :aria-expanded="!folded" :title="folded ? '展开制度信息' : '收起制度信息'" @click="folded = !folded">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path :d="folded ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
      </button>
    </header>
    <div v-show="!folded" class="profile-body">
      <article v-for="group in groups" :key="group.id" class="profile-entity">
        <h3 v-if="groups.length > 1">{{ group.title }}</h3>
        <section v-if="group.rows.aliases.length" class="profile-block">
          <h4>别称</h4>
          <p class="profile-aliases">
            <span v-for="alias in group.rows.aliases" :key="alias.id" class="profile-alias" :title="evidenceTitle(alias)">{{ alias.alias }}<small>{{ alias.kind }}{{ alias.period ? ` · ${alias.period}` : '' }}</small></span>
          </p>
        </section>
        <section v-if="group.rows.classes.length" class="profile-block">
          <h4>官职类别与品级</h4>
          <p v-for="row in group.rows.classes" :key="row.id" class="profile-line" :title="evidenceTitle(row)">
            <span class="profile-time">{{ row.time }}</span>
            <span>{{ [row.nature, row.system, row.grade].filter(Boolean).join(' · ') }}</span>
          </p>
        </section>
        <section v-if="group.rows.duties.length" class="profile-block">
          <h4>职掌</h4>
          <p v-for="fact in group.rows.duties" :key="fact.id" class="profile-line" :title="evidenceTitle(fact)">
            <span class="profile-time">{{ fact.time }}</span>
            <span>{{ fact.content }}<template v-if="fact.ref_title">（兼管 {{ fact.ref_title }}）</template></span>
          </p>
        </section>
        <section v-if="group.rows.appointments.length" class="profile-block">
          <h4>任职形态</h4>
          <p v-for="fact in group.rows.appointments" :key="fact.id" class="profile-line" :title="evidenceTitle(fact)">
            <span class="profile-time">{{ fact.time }}</span>
            <span>{{ fact.content || fact.holder }}</span>
          </p>
        </section>
      </article>
    </div>
  </section>
</template>

<script setup>
/**
 * 右栏实体制度信息面板：按实体聚合展示品秩、员额、职掌、治所等制度属性时间线及其引文悬停提示。
 */
import { computed, ref, toRaw } from 'vue';
import { entityProfileRows, hasProfileContent } from '../domain/entity_profile.js';

const props = defineProps({ data: { type: Object, default: () => ({}) }, entityIds: { type: Array, default: () => [] } });
const folded = ref(false);
const groups = computed(() => {
  const data = toRaw(props.data);
  const titles = new Map((data?.entities || []).map(entity => [String(entity.id), entity.title]));
  return [...new Set(props.entityIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
    .map(id => ({ id, title: titles.get(String(id)) || '实体名称未载', rows: entityProfileRows(data, id) }))
    .filter(group => hasProfileContent(group.rows));
});
// 悬停显示原文与出处，不另占版面
/**
 * 汇总单条制度属性记录的逐字引文与文献出处，生成原生悬停提示文本。
 * @param {object} item 制度属性条目
 * @returns {string} 引文与出处多行提示字符串
 */
function evidenceTitle(item) {
  const quotes = [item.quotation, ...(item.citations || []).map(c => c.quotation)].filter(Boolean);
  const sources = (item.citations || []).map(c => c.citation).filter(Boolean);
  return [...new Set(quotes)].join('\n') + (sources.length ? `\n出处：${[...new Set(sources)].join('；')}` : '');
}
</script>

<style scoped>
.profile-panel { flex: none; display: flex; flex-direction: column; min-height: 0; }
.profile-heading { position: relative; flex: none; margin: 0 7.27px; display: flex; align-items: flex-start; gap: 10px; height: 57px; }
h2 { margin: 13px 0 0; color: #563905; font: 400 20.049px/26px FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif; }
.profile-title-rule { position: absolute; left: 0; top: 0; pointer-events: none; }
.profile-title-rule line { stroke: #351704; stroke-width: 0.82; }
.profile-fold { flex: none; margin-top: 22px; width: 18px; height: 18px; padding: 0; display: flex; align-items: center; justify-content: center; color: #918069; background: transparent; border: 0; cursor: pointer; }
.profile-fold:hover { color: #351704; }
.profile-fold:focus-visible { outline: 1px solid #896137; outline-offset: 1px; }
.profile-body { overflow: auto; max-height: 300px; min-height: 0; padding: 0 12px 10px; font-family: FZQINGKBYSS-M--GB1-0, "Songti SC", serif; color: var(--ink, #402b1d); scrollbar-width: thin; scrollbar-color: #cdbda8 transparent; overflow-wrap: anywhere; }
.profile-entity + .profile-entity { border-top: 1px solid var(--line, #e3d9ca); padding-top: 4px; }
h3 { margin: 0 0 3px; font: 400 16px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
h4 { margin: 4px 0 2px; color: var(--taupe, #786657); font: 400 12px/1.5 FZQINGKBYSS-M--GB1-0, "Songti SC", serif; }
p { margin: 0; }
.profile-block + .profile-block { border-top: 1px dotted rgba(145, 128, 105, .35); }
.profile-line { display: grid; grid-template-columns: minmax(64px, 34%) 1fr; gap: 8px; font-size: 13px; line-height: 1.6; cursor: help; }
.profile-time { color: var(--taupe, #786657); font-size: 12px; }
.profile-aliases { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 13px; line-height: 1.6; }
.profile-alias { cursor: help; }
.profile-alias small { margin-left: 3px; color: #918069; font-size: 11px; }
</style>
