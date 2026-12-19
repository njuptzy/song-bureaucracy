import { label as translateLabel, t } from "../text/dict.js";
/**
 * 左栏时间线「变化识别」融合模块：
 * 1. 为单实体时间线记载（本机构）提供新变化细类展示、待核标记与按需展开的模型判定依据；
 * 2. 在机构沿革视图下，为左栏「全案变化」视图提供大类/状态筛选、清单绘制与图谱/辞典联动。
 */
import { CHANGE_GROUP_ORDER, REVIEW_STATES } from '../../../shared/change_taxonomy.js';

const INK = '#563905';
const MUTED = '#918069';
const TAUPE = '#756156';
const WARN = '#9a493b';

/**
 * 计算单条时间点记载的展示标签与核查状态标记（优先使用库中细化后的 `change_type`）。
 * @param {object} item 时间点记录
 * @param {Record<string, string>} [fallbackLabels={}] 旧 event_type 标签表
 * @returns {{ badge: string, status: string, isPending: boolean, isNonChange: boolean }}
 */
export function displayEventClassification(item = {}, fallbackLabels = {}) {
  const changeType = String(item?.change_type || '').trim();
  const status = String(item?.change_review_status || '').trim();
  const fallback = fallbackLabels[item?.event_type || 'record'] || '一般记载';
  const useChangeType = Boolean(changeType && changeType !== '待核' && changeType !== '非变化');
  return {
    badge: useChangeType ? changeType : fallback,
    status,
    isPending: status === '待核',
    isNonChange: status === '非变化',
  };
}

/**
 * 判断一条时间线记载（或其挂接的关系子行）是否处于「待核」状态。
 * @param {object} event 时间线事件对象 `{ id, item }`
 * @param {Map<number|string, Array<object>>} [relationsByTimepoint]
 * @returns {boolean}
 */
export function isTimelineEventPending(event, relationsByTimepoint = null) {
  if (event?.item?.change_review_status === '待核') return true;
  const rels = relationsByTimepoint?.get?.(event?.id) || [];
  return rels.some((entry) => entry?.relation?.change_review_status === '待核');
}

const AXIS_LABELS = {
  A: 'A轴·存在/拓扑',
  B: 'B轴·隶属',
  C: 'C轴·编制/职事',
  D: 'D轴·名称/属性',
};

/**
 * 将单条 4 轴原子算子格式化为可读单行摘要（用于时间线 `▸ 判定依据` 折叠区）。
 * @param {object} op
 * @returns {string}
 */
export function formatAtomicOpLine(op = {}) {
  const axisLabel = AXIS_LABELS[op.axis] || (op.axis ? `${op.axis}轴` : '');
  const codeTag = op.subtypeCode != null ? `#${op.subtypeCode}` : '';
  const edgeTag = op.edgeKind ? `[${op.edgeKind}]` : '';
  const head = [axisLabel, op.subtypeLabel, codeTag, op.op, edgeTag].filter(Boolean).join(' ');
  const srcs = (op.sources || []).filter(Boolean).join('、');
  const tgts = (op.targets || []).filter(Boolean).join('、');
  const detail = srcs && tgts ? `${srcs} → ${tgts}` : (srcs || tgts);
  return detail ? `${head}：${detail}` : head;
}

/**
 * 清洗单条来自 `/api/change-judgments/entity/<id>` 的离线模型判定对象（含 4 轴原子算子），供行内 `▸ 判定依据` 展开展示。
 * @param {object|null} judgment
 * @returns {{ hasContent: boolean, atomicLines: string[], reasons: string[], issues: string[], responses: string[], quotes: Array<{ text: string, source: string }> }}
 */
export function formatJudgmentDetails(judgment = null) {
  if (!judgment || typeof judgment !== 'object') {
    return { hasContent: false, atomicLines: [], reasons: [], issues: [], responses: [], quotes: [] };
  }
  const atomicLines = [];
  const reasons = [];
  const issues = [];
  const quotes = [];
  const pushUnique = (list, text) => {
    const clean = String(text || '').trim();
    if (clean && !list.includes(clean)) list.push(clean);
  };
  for (const op of judgment.atomicOps || []) {
    if (op && typeof op === 'object') pushUnique(atomicLines, formatAtomicOpLine(op));
  }
  for (const act of judgment.actions || []) {
    if (act.reason) pushUnique(reasons, act.reason);
    const unc = act.uncertain;
    if (unc === true) {
      pushUnique(issues, '细节待核');
    } else if (typeof unc === 'string' && unc.trim()) {
      pushUnique(issues, `细节待核：${unc.trim()}`);
    } else if (Array.isArray(unc)) {
      for (const u of unc) pushUnique(issues, u);
    } else if (unc && typeof unc === 'object') {
      const labelMap = { date: '纪年待核', participants: '机构对应待核', '合并后的一库名称': '库名未载' };
      for (const [k, v] of Object.entries(unc)) {
        if (!v) continue;
        const head = labelMap[k] || `${k}待核`;
        pushUnique(issues, typeof v === 'string' && v !== '待核' ? `${head}：${v}` : head);
      }
    }
    for (const q of act.quotes || []) {
      if (q?.text) {
        quotes.push({
          text: q.text,
          source: q.entry ? `《宋代官制辞典》第${q.page || '?'}页「${q.entry}」条` : '',
        });
      }
    }
  }
  if (judgment.modelCategoryConflict) pushUnique(issues, '双模型类别分歧');
  if (judgment.modelDetailConflict) pushUnique(issues, '双模型细节分歧');
  for (const flag of judgment.flags || []) pushUnique(issues, flag);

  const responses = [];
  for (const resp of judgment.modelResponses || []) {
    for (const act of resp.actions || []) {
      const line = [
        resp.attempt != null ? `第 ${resp.attempt} 次模型` : '模型回复',
        act.type,
        act.time,
        act.reason,
      ].filter(Boolean).join(' · ');
      pushUnique(responses, line);
    }
  }
  const seenQuotes = new Set();
  const uniqueQuotes = quotes.filter((q) => {
    const key = `${q.text}|${q.source}`;
    if (seenQuotes.has(key)) return false;
    seenQuotes.add(key);
    return true;
  });
  return {
    hasContent: Boolean(atomicLines.length || reasons.length || issues.length || responses.length),
    atomicLines,
    reasons,
    issues,
    responses,
    quotes: uniqueQuotes,
  };
}

/**
 * 统计全案变化清单中实际出现的大类与核查状态选项。
 * @param {Array<object>} items 序列化后的全案变化条目
 * @returns {{ groups: Array<{ value: string, count: number }>, states: Array<{ value: string, count: number }>, pendingCount: number }}
 */
export function caseChangeFilterOptions(items = []) {
  const groupCounts = new Map();
  const stateCounts = new Map();
  for (const item of items) {
    if (item.group) groupCounts.set(item.group, (groupCounts.get(item.group) || 0) + 1);
    if (item.reviewState) stateCounts.set(item.reviewState, (stateCounts.get(item.reviewState) || 0) + 1);
  }
  const orderedGroups = [
    ...CHANGE_GROUP_ORDER.filter((g) => groupCounts.has(g)),
    ...[...groupCounts.keys()].filter((g) => !CHANGE_GROUP_ORDER.includes(g)),
  ].map((value) => ({ value, count: groupCounts.get(value) }));
  const orderedStates = [
    ...REVIEW_STATES.filter((s) => stateCounts.has(s)),
    ...[...stateCounts.keys()].filter((s) => !REVIEW_STATES.includes(s)),
  ].map((value) => ({ value, count: stateCounts.get(value) }));
  return {
    groups: orderedGroups,
    states: orderedStates,
    pendingCount: stateCounts.get('待核') || 0,
  };
}

/**
 * 按选中的隐藏状态/大类/仅看待核过滤全案变化条目。
 * @param {Array<object>} items
 * @param {{ hiddenGroups?: Set<string>, hiddenStates?: Set<string>, onlyPending?: boolean }} [filter]
 * @returns {Array<object>}
 */
export function filterCaseChanges(items = [], { hiddenGroups = new Set(), hiddenStates = new Set(), onlyPending = false } = {}) {
  if (!onlyPending && !hiddenGroups.size && !hiddenStates.size) return items;
  return items.filter((item) => {
    if (onlyPending && item.reviewState !== '待核') return false;
    if (hiddenGroups.size && hiddenGroups.has(item.group)) return false;
    if (hiddenStates.size && hiddenStates.has(item.reviewState)) return false;
    return true;
  });
}

/**
 * 为单条时间线记载绘制折叠的 `▸ 判定依据` 区块（点击不冒泡触发跳年）。
 * @param {Document} document
 * @param {{ reasons: string[], issues: string[], responses: string[], quotes: Array<{ text: string, source: string }> }} details
 * @param {string} [summaryText=t('host.case.assessment')]
 * @returns {HTMLElement|null}
 */
export function renderJudgmentDisclosure(document, details, summaryText = t('host.case.assessment')) {
  if (!details?.hasContent) return null;
  const el = document.createElement('details');
  el.className = 'timeline-judgment-details';
  el.setAttribute('style', 'margin:3px 0 0 14px;font-size:11.5px;line-height:1.55;color:#756156;');
  for (const type of ['click', 'pointerdown', 'mousedown', 'dblclick']) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  const summary = document.createElement('summary');
  summary.textContent = summaryText;
  summary.setAttribute('style', `cursor:pointer;color:${MUTED};user-select:none;`);
  el.appendChild(summary);

  const box = document.createElement('div');
  box.setAttribute('style', 'margin-top:3px;padding:3px 0 2px 7px;border-left:1.5px solid #91806966;display:flex;flex-direction:column;gap:3px;');
  for (const line of details.atomicLines || []) {
    const p = document.createElement('p');
    p.setAttribute('style', `margin:0;color:${INK};font-size:11px;background:#e6dcd455;padding:1px 5px;border-radius:2px;`);
    p.textContent = line;
    box.appendChild(p);
  }
  for (const issue of details.issues) {
    const p = document.createElement('p');
    p.setAttribute('style', `margin:0;color:${WARN};`);
    p.textContent = translateLabel(issue);
    box.appendChild(p);
  }
  for (const reason of details.reasons) {
    const p = document.createElement('p');
    p.setAttribute('style', `margin:0;color:${INK};`);
    p.textContent = reason;
    box.appendChild(p);
  }
  for (const line of details.responses) {
    const p = document.createElement('p');
    p.setAttribute('style', `margin:0;color:${TAUPE};font-size:11px;`);
    p.textContent = line;
    box.appendChild(p);
  }
  for (const quote of details.quotes.slice(0, 2)) {
    const bq = document.createElement('blockquote');
    bq.setAttribute('style', 'margin:2px 0 0;padding-left:6px;border-left:1px dotted #91806980;color:#563905;');
    bq.textContent = quote.text;
    box.appendChild(bq);
    if (quote.source) {
      const src = document.createElement('p');
      src.setAttribute('style', `margin:0;font-size:11px;color:${MUTED};`);
      src.textContent = quote.source;
      box.appendChild(src);
    }
  }
  el.appendChild(box);
  return el;
}

/**
 * 绘制全案变化筛选条（位于时间线标题行右端，沿用 `timeline-kind-filter-panel` 同款纸纹细框样式）。
 */
export function renderCaseChangeFilter({
  document,
  options,
  filterState,
  open,
  onOpenChange,
  onToggleGroup,
  onToggleState,
  onToggleOnlyPending,
  onReset,
  top = 0,
  right = 6,
}) {
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  const bar = html('div', `position:absolute;top:${top}px;right:${right}px;z-index:3;display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:16px;white-space:nowrap;`);
  bar.className = 'timeline-kind-filter';
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'keydown']) {
    bar.addEventListener(type, (event) => event.stopPropagation());
  }
  const activeFilterCount =
    (filterState.onlyPending ? 1 : 0) +
    options.groups.filter((g) => filterState.hiddenGroups.has(g.value)).length +
    options.states.filter((s) => filterState.hiddenStates.has(s.value)).length;
  if (filterState.onlyPending) {
    bar.appendChild(html('span', `color:${WARN};`, t('host.case.pending_only')));
  } else if (activeFilterCount > 0) {
    bar.appendChild(html('span', `color:${MUTED};`, t('host.case.active_filters', {count:activeFilterCount})));
  }
  const trigger = html(
    'button',
    `border:0;padding:0;background:none;font:inherit;cursor:pointer;color:${open || activeFilterCount ? INK : MUTED};border-bottom:1px dotted ${MUTED};`,
    t('host.case.filter_toggle', {arrow:open ? '▴' : '▾'}),
  );
  trigger.type = 'button';
  trigger.addEventListener('click', (event) => { event.stopPropagation(); onOpenChange(!open); });
  bar.appendChild(trigger);
  if (!open) return bar;

  const panel = html('div');
  panel.className = 'timeline-kind-filter-panel';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', t('host.case.filter_aria'));
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') onOpenChange(false); });

  const header = html('header');
  header.appendChild(html('span', '', t('host.case.filter_title')));
  if (activeFilterCount > 0) {
    const allBtn = html('button', '', t('host.case.reset'));
    allBtn.type = 'button';
    allBtn.className = 'kind-filter-all';
    allBtn.addEventListener('click', (e) => { e.stopPropagation(); onReset(); });
    header.appendChild(allBtn);
  }
  const closeBtn = html('button', '', '×');
  closeBtn.type = 'button';
  closeBtn.className = 'kind-filter-close';
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); onOpenChange(false); });
  header.appendChild(closeBtn);
  panel.appendChild(header);

  if (options.pendingCount > 0) {
    const quickRow = html('div', 'margin-top:6px;');
    const pendingBtn = html('button', 'height:18px;padding:0 6px;', t('host.filter.pending', {count:options.pendingCount}));
    pendingBtn.type = 'button';
    pendingBtn.setAttribute('aria-pressed', String(Boolean(filterState.onlyPending)));
    if (filterState.onlyPending) {
      pendingBtn.setAttribute('style', `height:18px;padding:0 6px;background:${WARN};border-color:${WARN};color:#f5f3ec;`);
    }
    pendingBtn.addEventListener('click', (e) => { e.stopPropagation(); onToggleOnlyPending(); });
    quickRow.appendChild(pendingBtn);
    panel.appendChild(quickRow);
  }

  if (options.states.length > 1) {
    panel.appendChild(html('div', `margin-top:6px;font-size:10.5px;color:${MUTED};`, translateLabel('核查状态')));
    const stateGrid = html('div');
    stateGrid.className = 'kind-filter-options';
    for (const opt of options.states) {
      const shown = !filterState.hiddenStates.has(opt.value);
      const btn = html('button', '', translateLabel(opt.value));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(shown));
      const cnt = html('span', '', String(opt.count));
      cnt.className = 'kind-filter-count';
      btn.appendChild(cnt);
      btn.addEventListener('click', (e) => { e.stopPropagation(); onToggleState(opt.value, !shown); });
      stateGrid.appendChild(btn);
    }
    panel.appendChild(stateGrid);
  }

  if (options.groups.length > 0) {
    panel.appendChild(html('div', `margin-top:6px;font-size:10.5px;color:${MUTED};`, t('host.case.group')));
    const groupGrid = html('div');
    groupGrid.className = 'kind-filter-options';
    for (const opt of options.groups) {
      const shown = !filterState.hiddenGroups.has(opt.value);
      const btn = html('button', '', translateLabel(opt.value));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(shown));
      const cnt = html('span', '', String(opt.count));
      cnt.className = 'kind-filter-count';
      btn.appendChild(cnt);
      btn.addEventListener('click', (e) => { e.stopPropagation(); onToggleGroup(opt.value, !shown); });
      groupGrid.appendChild(btn);
    }
    panel.appendChild(groupGrid);
  }

  bar.appendChild(panel);
  return bar;
}

/**
 * 在左栏时间线容器内绘制「全案变化」时间线列表，支持悬停高亮沿革图、点击联动图与辞典、以及跳转编辑。
 */
export function renderCaseChangesList({
  document,
  container,
  items = [],
  focusedCaseChangeId = null,
  focusedIds = new Set(),
  focusedRelationIds = new Set(),
  entityMap = null,
  onHover,
  onSelect,
  onSwitchEntity,
}) {
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  if (!items.length) {
    container.appendChild(html('div', `font-size:12px;color:${TAUPE};padding:4px 6px;`, t('host.case.empty')));
    return { list: null, focusRow: null };
  }

  const LINE_X = 6, ROW_INDENT = 20, DOT = 9, DOT_CENTER_Y = 11;
  const list = html('div', `position:relative;padding-left:${ROW_INDENT}px;`);
  container.appendChild(list);
  let focusRow = null;

  items.forEach((item, index) => {
    const first = index === 0;
    const last = index === items.length - 1;
    // 在列表里点选某一条时严格按唯一卡片 id 单独高亮，不因同一年或共享时间点把相邻变化合并点亮；
    // 仅当从沿革图画布反点（无 focusedCaseChangeId）时，按 timepointIds / relationIds 匹配。
    const isFocused = focusedCaseChangeId
      ? item.id === focusedCaseChangeId
      : ((item.timepointIds || []).some((id) => focusedIds.has(Number(id)))
        || (item.relationIds || []).some((id) => id != null && id !== '' && (focusedRelationIds.has(String(id)) || focusedRelationIds.has(Number(id)))));
    const row = html(
      'div',
      `position:relative;padding:4px 7px 7px;border-radius:3px;cursor:pointer;${
        isFocused ? 'background:#efe8d8;box-shadow:inset 2.5px 0 #563905,0 0 0 1px rgba(86,57,5,0.18);' : ''
      }`,
    );
    if (!(first && last)) {
      row.appendChild(html(
        'span',
        `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;width:1.5px;background:${MUTED};opacity:.55;`
        + (first ? `top:${DOT_CENTER_Y}px;bottom:0;` : last ? `top:0;height:${DOT_CENTER_Y}px;` : 'top:0;bottom:0;'),
      ));
    }
    const dotColor = isFocused ? INK : item.reviewState === '待核' ? WARN : MUTED;
    const dotHalo = isFocused ? 'box-shadow:0 0 0 2.5px rgba(86,57,5,0.18);' : '';
    row.appendChild(html(
      'span',
      `position:absolute;left:${LINE_X - ROW_INDENT - DOT / 2}px;top:${DOT_CENTER_Y - DOT / 2}px;`
      + `width:${DOT}px;height:${DOT}px;border-radius:50%;box-sizing:border-box;background:${dotColor};${dotHalo}`,
    ));

    // 首行：年份 + 原纪年 + 主体标注（母体/下级/关联）
    const dateRow = html('div', `display:flex;align-items:baseline;justify-content:space-between;gap:6px;font-size:12.5px;line-height:16px;color:${MUTED};`);
    const timeWrap = html('span', 'overflow-wrap:anywhere;');
    const yearLabel = translateLabel(item.yearText) || (item.year != null ? t('host.year', {year:item.year}) : t('host.case.undated'));
    timeWrap.appendChild(html('span', 'font-weight:700;', yearLabel));
    if (item.time && item.time !== yearLabel) {
      timeWrap.appendChild(html('span', 'margin-left:7px;', item.time));
    }
    dateRow.appendChild(timeWrap);
    if (item.subjectText) {
      dateRow.appendChild(html('span', `flex:none;font-size:11px;color:${item.subject === '本机构' ? INK : TAUPE};`, translateLabel(item.subjectText)));
    }
    row.appendChild(dateRow);

    // 正文行：变化细类 + 状态（仅待核/未判定/非变化作轻提示）+ 描述
    const body = html('div', `margin-top:3px;font-size:12.5px;line-height:1.6;color:${INK};`);
    const catLabel = item.coarse && item.group && item.group !== item.type
      ? `${translateLabel(item.group)}·${translateLabel(item.type)}`
      : (translateLabel(item.type || item.group) || t('host.case.change'));
    body.appendChild(html(
      'span',
      `display:inline-block;background:${INK};color:#fff;font-size:11px;line-height:17px;padding:0 4px;border-radius:2px;margin-right:6px;vertical-align:1px;`,
      catLabel,
    ));
    if (item.reviewState && item.reviewState !== '已归类') {
      const tone = item.reviewState === '待核' ? WARN : MUTED;
      body.appendChild(html('span', `font-size:11px;color:${tone};margin-right:5px;`, translateLabel(item.reviewState)));
    }
    body.appendChild(document.createTextNode(item.description || item.title || t('host.case.unrecorded')));
    row.appendChild(body);

    // 折叠「判定依据」（模型理由、原始库记录、双模型分歧、原引文、以及切到该实体编辑入口）
    const hasDetails = Boolean(item.reason || item.issues?.length || item.rawDetails?.length || item.quotes?.length || item.entityIds?.length);
    if (hasDetails) {
      const det = document.createElement('details');
      det.className = 'timeline-judgment-details';
      det.setAttribute('style', `margin:3px 0 0 14px;font-size:11.5px;line-height:1.55;color:${TAUPE};`);
      for (const type of ['click', 'pointerdown', 'mousedown', 'dblclick']) {
        det.addEventListener(type, (event) => event.stopPropagation());
      }
      const sum = document.createElement('summary');
      sum.textContent = item.issues?.length ? t('host.timeline.assessment_note', {issue:translateLabel(item.issues[0].split(' · ')[0])}) : t('host.case.assessment');
      sum.setAttribute('style', `cursor:pointer;color:${item.issues?.length ? WARN : MUTED};user-select:none;`);
      det.appendChild(sum);

      const box = html('div', 'margin-top:3px;padding:3px 0 2px 7px;border-left:1.5px solid #91806966;display:flex;flex-direction:column;gap:3px;');
      for (const issue of item.issues || []) {
        box.appendChild(html('p', `margin:0;color:${WARN};`, translateLabel(issue)));
      }
      if (item.reason) {
        box.appendChild(html('p', `margin:0;color:${INK};`, item.reason));
      }
      for (const line of item.rawDetails || []) {
        box.appendChild(html('p', `margin:0;color:${TAUPE};font-size:11px;`, line));
      }
      for (const quote of (item.quotes || []).slice(0, 2)) {
        if (quote.text) {
          box.appendChild(html('blockquote', `margin:2px 0 0;padding-left:6px;border-left:1px dotted #91806980;color:${INK};`, quote.text));
        }
        if (quote.source) {
          box.appendChild(html('p', `margin:0;font-size:11px;color:${MUTED};`, quote.source));
        }
      }
      if (onSwitchEntity && item.entityIds?.length) {
        const navLine = html('div', 'margin-top:3px;display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;');
        navLine.appendChild(html('span', `font-size:11px;color:${MUTED};`, t('host.case.locate_edit')));
        for (const eid of item.entityIds) {
          const title = entityMap?.get?.(eid)?.title || t('host.case.entity', {id:eid});
          const btn = html('button', `border:0;padding:0;background:none;font:inherit;font-size:11px;cursor:pointer;color:${INK};border-bottom:1px dotted ${MUTED};`, title);
          btn.type = 'button';
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            onSwitchEntity(eid, item);
          });
          navLine.appendChild(btn);
        }
        box.appendChild(navLine);
      }
      det.appendChild(box);
      row.appendChild(det);
    }

    row.addEventListener('mouseenter', () => {
      if (!isFocused) row.style.background = '#91806918';
      onHover?.(item, true);
    });
    row.addEventListener('mouseleave', () => {
      if (!isFocused) row.style.background = '';
      onHover?.(item, false);
    });
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      onSelect?.(item);
    });
    if (!focusRow && isFocused) focusRow = row;
    list.appendChild(row);
  });
  return { list, focusRow };
}
