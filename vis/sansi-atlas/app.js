import { makeTimelineModel, staffQuotaWithoutDate, SONG_START, SONG_END } from './timeline.js';
import { formatChineseRegnalYear, formatTimelineEmperor, formatTimelineHeader } from '../ch1t12-design-vis/src/utils/timeline_data.js';

const $ = (id) => document.getElementById(id);
const state = { data: null, selectedId: 406, kind: 'institution', query: '', depth: 'all', staffKind: 'all', period: 'all', year: 980, axisEnd: 1127, onlyCurrent: false, sourcesOpen: false, eraTableOpen: false, eraQuery: '', timeQuery: '', timeResult: null, evidenceTab: 'records', selectedRecord: null, showAllEvents: false, showAllPoints: false, reviewed: new Set() };
const eventTypeNames = { establish: '设置', restore: '复置', abolish: '罢废', rename: '改名', reorganize: '改制', merge: '合并', split: '分拆', incorporate: '并入', affiliation_start: '隶属开始', affiliation_end: '隶属结束', affiliation_change: '隶属变化', staffing_change: '编制变化', duty_change: '职掌变化', duty_transfer: '职掌移交', observed: '见存', unclassified: '待归类' };
const laneNames = { evolution: '机构演变', affiliation: '隶属关系', staff: '官吏编制', duty: '职责变化' };
let index = null;
let timeline = null;
const pendingReviews = new Set();

function element(tag, className = '', text = '') {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== '') item.textContent = String(text);
  return item;
}
function add(parent, ...children) { children.filter(Boolean).forEach(child => parent.append(child)); return parent; }
function replace(parent, ...children) { parent.replaceChildren(...children.filter(Boolean)); }
function button(text, className, action) { const item = element('button', className, text); item.type = 'button'; item.addEventListener('click', action); return item; }
function entity(id) { return index.entities.get(Number(id)); }
function title(id) { return entity(id)?.title || `实体 #${id}`; }
function contextTitle(id) { return entity(id)?.title || state.data?.snapshot_context?.entities?.find(item => item.id === Number(id))?.title || `实体 #${id}`; }
function nameSort(a, b) { return title(a).localeCompare(title(b), 'zh-CN'); }
function recordKey(table, id) { return `${table}:${id}`; }
function dateLabel(date) { return date?.raw || '时间未定'; }
function shortText(value, length = 76) { const text = String(value || ''); return text.length > length ? `${text.slice(0, length)}…` : text; }
function knownYear(date) { return date?.type === 'exact' && date.start != null && date.start === date.end ? date.start : null; }
function syncReviewUI(key, checked) {
  document.querySelectorAll(`[data-review-key="${key}"]`).forEach(input => { input.checked = checked; });
  document.querySelectorAll('[data-active-keys]').forEach(section => {
    const keys = section.dataset.activeKeys ? section.dataset.activeKeys.split(',') : [];
    const counter = section.querySelector('.review-progress');
    if (counter) counter.textContent = `${keys.filter(item => state.reviewed.has(item)).length}/${keys.length} 已看`;
  });
}
async function saveReviewed(key, checked) {
  if (pendingReviews.has(key)) return;
  pendingReviews.add(key);
  const old = state.reviewed.has(key);
  if (checked) state.reviewed.add(key); else state.reviewed.delete(key);
  syncReviewUI(key, checked);
  document.querySelectorAll(`[data-review-key="${key}"]`).forEach(input => { input.disabled = true; });
  try {
    const response = await fetch('/api/reviewed', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, checked }),
    });
    if (!response.ok) throw new Error(`服务返回 ${response.status}`);
    $('summary-note').textContent = '勾选只表示已阅读原始记录，不代表史料核验通过。';
  } catch (error) {
    if (old) state.reviewed.add(key); else state.reviewed.delete(key);
    syncReviewUI(key, old);
    $('summary-note').textContent = `“${key}”的勾选未保存：${error.message}。请重试。`;
  } finally {
    pendingReviews.delete(key);
    document.querySelectorAll(`[data-review-key="${key}"]`).forEach(input => { input.disabled = false; });
  }
}
function reviewCheck(key) {
  const label = element('label', 'review-toggle');
  const input = element('input');
  input.type = 'checkbox'; input.dataset.reviewKey = key;
  input.checked = state.reviewed.has(key); input.disabled = pendingReviews.has(key);
  input.setAttribute('aria-label', `${key} 已看过`);
  input.addEventListener('change', () => saveReviewed(key, input.checked));
  add(label, input, element('span', '', '看过'));
  return label;
}
function inPeriod(date) {
  if (state.period === 'all') return true;
  const year = knownYear(date);
  if (state.period === 'unknown') return year == null;
  if (year == null) return false;
  return { early: year < 1000, middle: year >= 1000 && year < 1060, reform: year >= 1060 && year < 1128, south: year >= 1128 }[state.period];
}
function citationsFor(table, id) { return index.citations.get(recordKey(table, id)) || []; }
function recordsFor(id) {
  return [
    ...(index.events.get(id) || []).map(item => ({ table: 'TimelineEvents', item })),
    ...(index.points.get(id) || []).map(item => ({ table: 'Timepoints', item })),
    ...(index.hierarchyByEntity.get(id) || []).map(item => ({ table: 'Relationships', item })),
    ...(index.staffByEntity.get(id) || []).map(item => ({ table: 'Relationships', item })),
  ];
}

function makeIndex(data) {
  const result = { entities: new Map(data.entities.map(item => [item.id, item])), points: new Map(), events: new Map(), citations: new Map(), citationsById: new Map(), hierarchyByEntity: new Map(), staffByEntity: new Map(), children: new Map(), parents: new Map(), staffOf: new Map(), postsOf: new Map() };
  const push = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };
  for (const point of data.timepoints) push(result.points, point.entity_id, point);
  for (const event of data.events || []) for (const id of new Set([event.entity_id, event.source_entity_id, event.target_entity_id].filter(id => id != null))) push(result.events, id, event);
  for (const citation of data.citations) { push(result.citations, recordKey(citation.target_table, citation.target_id), citation); result.citationsById.set(citation.id, citation); }
  for (const relation of data.hierarchy) {
    push(result.hierarchyByEntity, relation.source_entity_id, relation);
    push(result.hierarchyByEntity, relation.target_entity_id, relation);
    push(result.children, relation.source_entity_id, relation);
    push(result.parents, relation.target_entity_id, relation);
  }
  for (const relation of data.staffing) {
    push(result.staffByEntity, relation.source_entity_id, relation);
    push(result.staffByEntity, relation.target_entity_id, relation);
    push(result.postsOf, relation.source_entity_id, relation);
    push(result.staffOf, relation.target_entity_id, relation);
  }
  return result;
}

function selectEntity(id) {
  if (!entity(id)) return;
  state.selectedId = Number(id);
  state.selectedRecord = null;
  state.showAllEvents = false;
  state.showAllPoints = false;
  state.kind = entity(id).type === '机构' ? 'institution' : 'staff';
  state.query = '';
  $('search').value = '';
  state.depth = 'all';
  state.staffKind = 'all';
  const url = new URL(location.href);
  url.searchParams.set('entity', String(id));
  history.replaceState(null, '', url);
  render();
}
function selectRecord(table, item, group = null) {
  state.selectedRecord = { table, item, group };
  state.evidenceTab = 'records';
  renderEvidence();
  renderTabs();
}
function groupRelations(rows, key) {
  const groups = new Map();
  for (const row of rows.filter(item => inPeriod(item.date))) {
    const id = row[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups.entries()].sort((a, b) => nameSort(a[0], b[0]));
}
function pathTo(id) {
  let current = id;
  if (entity(id)?.type === '官职') current = (index.staffOf.get(id) || [])[0]?.source_entity_id;
  if (current == null) return [id];
  const path = [current], seen = new Set(path);
  while (current !== state.data.focus_id) {
    const parent = [...(index.parents.get(current) || [])]
      .filter(row => (entity(row.source_entity_id)?.depth ?? 99) < (entity(current)?.depth ?? 99))
      .sort((a, b) => (entity(a.source_entity_id)?.depth ?? 99) - (entity(b.source_entity_id)?.depth ?? 99))[0]?.source_entity_id;
    if (parent == null || seen.has(parent)) break;
    path.unshift(parent); seen.add(parent); current = parent;
  }
  if (id !== path.at(-1)) path.push(id);
  return path;
}

function renderSummary() {
  const s = state.data.summary;
  $('summary-title').textContent = `从三司出发，核对 ${s.hierarchy_records} 条机构关系、${s.staffing_records} 条编制关系与 ${s.mapped_events} 条事件判断`;
  const stats = [['直接下属', s.direct_institutions], ['下属机构', s.descendant_institutions], ['相关职官', s.staff_entities]];
  replace($('summary-stats'), ...stats.map(([label, value]) => add(element('span'), element('b', '', value), element('em', '', label))));
}
function renderTabs() {
  for (const [id, active] of [['tab-institutions', state.kind === 'institution'], ['tab-staff', state.kind === 'staff'], ['tab-records', state.evidenceTab === 'records'], ['tab-original', state.evidenceTab === 'original']]) {
    $(id).classList.toggle('active', active);
    $(id).setAttribute('aria-selected', String(active));
  }
}
function renderDirectory() {
  const options = $('directory-options');
  const list = $('directory-list');
  const items = state.data.entities.filter(item => state.kind === 'institution' ? item.type === '机构' : item.type === '官职');
  const filters = state.kind === 'institution'
    ? [['all', '全部层级'], ['1', '直接下属'], ['2', '第二层'], ['3', '第三层']]
    : [['all', '全部'], ['官', '官'], ['吏', '吏'], ['other', '其他或未标']];
  replace(options, ...filters.map(([value, label]) => button(label, `chip ${(state.kind === 'institution' ? state.depth : state.staffKind) === value ? 'active' : ''}`, () => {
    if (state.kind === 'institution') state.depth = value; else state.staffKind = value;
    renderDirectory();
  })));
  const term = state.query.trim().toLowerCase();
  const visible = items.filter(item => {
    if (term && !`${item.title} ${item.id}`.toLowerCase().includes(term)) return false;
    if (state.kind === 'institution') return state.depth === 'all' || item.depth === Number(state.depth);
    if (state.staffKind === 'all') return true;
    const types = new Set((index.staffOf.get(item.id) || []).map(row => row.staff_type).filter(Boolean));
    if (state.staffKind === 'other') return !types.has('官') && !types.has('吏');
    return types.has(state.staffKind);
  }).sort((a, b) => state.kind === 'institution' ? (a.depth ?? 99) - (b.depth ?? 99) || nameSort(a.id, b.id) : nameSort(a.id, b.id));
  $('directory-count').textContent = `${visible.length} 个实体`;
  if (!visible.length) return replace(list, element('p', 'directory-empty', '没有匹配的实体。可清空检索或调整筛选。'));
  replace(list, ...visible.map(item => {
    const row = button('', `directory-entry ${item.id === state.selectedId ? 'active' : ''} depth-${item.depth ?? 0}`, () => selectEntity(item.id));
    row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(item.id === state.selectedId));
    row.title = `${item.title} · #${item.id}`;
    add(row, element('span', `branch ${item.depth === 0 ? 'root-branch' : ''}`), element('span', 'entry-name', item.title), element('small', '', `#${item.id}`));
    return row;
  }));
}

function relationshipSection(label, rows, key, emptyText) {
  const section = element('section', 'section');
  const groups = groupRelations(rows, key);
  add(section, add(element('div', 'section-heading'), element('h3', '', label), element('span', '', `${groups.length} 个实体 · ${rows.filter(row => inPeriod(row.date)).length} 条记录`)));
  if (!groups.length) return add(section, element('p', 'empty-note', emptyText));
  const list = element('div', 'relationship-list');
  for (const [id, records] of groups) {
    const row = element('div', 'relationship-row');
    const identity = button('', 'relation-main', () => selectEntity(id));
    const names = element('span');
    const known = records.map(record => knownYear(record.date)).filter(year => year != null);
    add(names, element('strong', '', title(id)), element('small', '', known.length ? `记载于 ${[...new Set(known)].sort((a, b) => a - b).join('、')} 年` : '记载时间未定'));
    add(identity, element('span', 'relation-symbol', entity(id)?.type === '机构' ? '机' : '职'), names);
    const evidence = button(`${records.length} 条记录`, 'relation-proof', () => selectRecord('Relationships', records[0], records));
    evidence.title = `查看 ${title(id)} 的全部 ${records.length} 条关系记录`;
    add(row, identity, evidence); list.append(row);
  }
  return add(section, list);
}

function timepointSection(id) {
  const section = element('section', 'section');
  const all = [...(index.points.get(id) || [])].filter(point => point.event && point.event !== '占位' && inPeriod(point.date));
  all.sort((a, b) => (knownYear(a.date) ?? 9999) - (knownYear(b.date) ?? 9999) || a.id - b.id);
  add(section, add(element('div', 'section-heading'), element('h3', '', '原始时间点'), element('span', '', `${all.length} 条`)));
  if (!all.length) return add(section, element('p', 'empty-note', '该筛选范围内没有可展示的时间点。'));
  const list = element('div', 'timeline-list');
  const shown = state.showAllPoints ? all : all.slice(0, 8);
  for (const point of shown) {
    const row = button('', 'timeline-entry', () => selectRecord('Timepoints', point));
    add(row, element('time', '', dateLabel(point.date)), element('span', 'event-name', shortText(point.event)), element('small', '', `T${point.id} · ${point.event_type || '类型未载'} · ${point.lifecycle_effect || '状态未载'}`));
    list.append(row);
  }
  section.append(list);
  if (all.length > 8) section.append(button(state.showAllPoints ? '收起时间记录' : `展开全部 ${all.length} 条时间记录`, 'all-records', () => { state.showAllPoints = !state.showAllPoints; renderExploration(); }));
  return section;
}

function eventSection(id) {
  const section = element('section', 'section');
  const all = [...(index.events.get(id) || [])].filter(event => inPeriod(event.date));
  all.sort((a, b) => (knownYear(a.date) ?? 9999) - (knownYear(b.date) ?? 9999) || a.id - b.id);
  add(section, add(element('div', 'section-heading'), element('h3', '', '已判读事件'), element('span', '', `${all.length} 条`)));
  add(section, element('p', 'guide', '这是从原始时间点和关系生成、之后可校订的事件字段。类型和泳道标为待核时，请回看右侧引文。'));
  if (!all.length) return add(section, element('p', 'empty-note', '该筛选范围内没有已判读事件。'));
  const list = element('div', 'timeline-list');
  const shown = state.showAllEvents ? all : all.slice(0, 8);
  for (const event of shown) {
    const row = button('', 'timeline-entry', () => selectRecord('TimelineEvents', event));
    add(row, element('time', '', event.date.type === 'exact' ? `${event.date.start} 年 · ${dateLabel(event.date)}` : dateLabel(event.date)),
      element('span', 'event-name', shortText(event.description || '事件文字未载')),
      element('small', '', `V${event.id} · ${laneNames[event.lane] || '待归类'} · ${eventTypeNames[event.event_type] || event.event_type || '类型未载'}${Object.keys(event.field_overrides || {}).length ? ' · 人工修订' : ''}`));
    list.append(row);
  }
  section.append(list);
  if (all.length > 8) section.append(button(state.showAllEvents ? '收起事件判断' : `展开全部 ${all.length} 条事件判断`, 'all-records', () => { state.showAllEvents = !state.showAllEvents; renderExploration(); }));
  return section;
}

function changeYear(year) {
  state.year = Math.max(SONG_START, Math.min(state.axisEnd, Math.round(Number(year))));
  renderExploration();
  if (!state.selectedRecord) renderEvidence();
}

function jumpToYear(year) {
  if (!Number.isInteger(year) || year < SONG_START || year > SONG_END) return;
  if (year > state.axisEnd) state.axisEnd = SONG_END;
  changeYear(year);
}

async function lookupTime(phrase, jump = false) {
  state.timeQuery = String(phrase || '').trim();
  if (!state.timeQuery) { state.timeResult = { error: '请输入词条中的年号日期或公元年份。' }; renderExploration(); return; }
  try {
    const response = await fetch(`/api/convert-time?text=${encodeURIComponent(state.timeQuery)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `服务返回 ${response.status}`);
    state.timeResult = result;
    if (jump && result.type === 'exact') jumpToYear(result.start);
    else renderExploration();
    if (jump) $('exploration').scrollTop = 0;
  } catch (error) {
    state.timeResult = { error: error.message };
    renderExploration();
  }
}

function renderEraReference() {
  const calendar = state.data.calendar || { eras: [], reigns: [] };
  const eraLabels = year => calendar.eras
    .filter(era => year >= era.start && year <= era.end)
    .map(era => `${era.name}${formatChineseRegnalYear(year - era.start + 1)}`)
    .join('、') || '年号未明';
  const section = element('section', 'era-reference');
  const heading = element('div', 'era-reference-heading');
  add(heading, element('strong', '', '纪年对照'), element('span', '', `年末：${formatTimelineHeader(state.year, calendar.eras, calendar.reigns)}`));
  const form = element('form', 'era-lookup');
  const input = element('input');
  input.type = 'search'; input.value = state.timeQuery;
  input.placeholder = '输入词条纪年，如“淳化四年五月二十一日”';
  input.setAttribute('aria-label', '查询词条纪年');
  input.addEventListener('input', () => { state.timeQuery = input.value; });
  const submit = element('button', '', '换算并定位'); submit.type = 'submit';
  form.addEventListener('submit', event => { event.preventDefault(); lookupTime(input.value, true); });
  add(form, input, submit);
  add(section, heading, form);
  if (state.timeResult) {
    const result = state.timeResult;
    const box = element('div', `era-result ${result.error || result.type !== 'exact' ? 'uncertain' : ''}`);
    if (result.error) box.textContent = result.error;
    else {
      const range = result.start == null ? '年份未能确定' : result.start === result.end ? `公元 ${result.start} 年` : `公元 ${result.start}—${result.end} 年`;
      const originalDay = [result.month_text, result.day_text].filter(Boolean).join('');
      add(box, element('strong', '', `${result.query} → ${range}${originalDay ? ` · 原文${originalDay}` : ''}`), element('span', '', result.message || ''));
      if (result.note) box.append(element('small', '', result.note));
      if (result.type === 'exact' && result.start >= SONG_START && result.start <= SONG_END) {
        box.append(button('定位此年 →', 'era-result-jump', () => jumpToYear(result.start)));
      }
    }
    section.append(box);
  }
  const toggle = button(state.eraTableOpen ? '收起完整对照表' : '展开公元年／年号对照表', 'era-table-toggle', () => {
    state.eraTableOpen = !state.eraTableOpen; renderExploration();
  });
  section.append(toggle);
  if (state.eraTableOpen) {
    const search = element('input', 'era-table-search');
    search.type = 'search'; search.placeholder = '筛选公元年、帝王或年号'; search.value = state.eraQuery;
    search.setAttribute('aria-label', '筛选年号对照表');
    const wrap = element('div', 'era-table-wrap');
    const table = element('table', 'era-table');
    const head = element('thead');
    const row = element('tr');
    for (const label of ['公元年', '帝王', '年号年次']) row.append(element('th', '', label));
    head.append(row); table.append(head);
    const body = element('tbody'); table.append(body);
    const fill = () => {
      const term = search.value.trim().toLowerCase();
      state.eraQuery = search.value;
      const rows = [];
      for (let year = SONG_START; year <= SONG_END; year++) {
        const emperor = formatTimelineEmperor(year, calendar.reigns);
        const regnal = eraLabels(year);
        if (term && !`${year} ${emperor} ${regnal}`.toLowerCase().includes(term)) continue;
        const tr = element('tr', year === state.year ? 'selected' : '');
        const yearCell = element('td'); yearCell.append(button(String(year), 'era-year-link', () => jumpToYear(year)));
        add(tr, yearCell, element('td', '', emperor), element('td', '', regnal));
        rows.push(tr);
      }
      replace(body, ...rows);
      if (!rows.length) body.append(add(element('tr'), element('td', 'era-no-match', '没有匹配的年份。请尝试完整年号或公元数字。')));
    };
    search.addEventListener('input', fill); fill();
    add(wrap, table);
    add(section, search, wrap, element('p', 'era-reference-note', '同一年更换年号时，表中列出所有相关年号；上方年度快照按年末显示。词条日期可点击换算，月日不折算公历。'));
  }
  return section;
}

function milestoneYears(id) {
  return [...new Set((index.events.get(id) || [])
    .map(event => knownYear(event.date))
    .filter(year => year != null && year >= SONG_START && year <= state.axisEnd))].sort((a, b) => a - b);
}

function yearAxis(id) {
  const start = SONG_START, end = state.axisEnd, span = end - start + 1;
  const axis = element('div', 'year-axis');
  const marks = element('div', 'year-axis-marks');
  for (let year = start; year <= end; year += 20) {
    const tick = button(String(year), 'year-tick', () => changeYear(year));
    tick.style.left = `${((year - start + .5) / span) * 100}%`;
    marks.append(tick);
  }
  if ((end - start) % 20 !== 0) {
    const tick = button(String(end), 'year-tick year-tick-last', () => changeYear(end));
    tick.style.left = `${((end - start + .5) / span) * 100}%`;
    marks.append(tick);
  }
  const events = element('div', 'year-event-marks');
  for (const year of milestoneYears(id)) {
    const mark = button('', `year-event-mark ${year === state.year ? 'active' : ''}`, () => changeYear(year));
    mark.style.left = `${((year - start + .5) / span) * 100}%`;
    mark.title = `${year} 年 · 查看相关事件`;
    mark.setAttribute('aria-label', `${year} 年相关事件`);
    events.append(mark);
  }
  const cursor = element('div', 'year-cursor');
  cursor.style.left = `${((state.year - start + .5) / span) * 100}%`;
  add(axis, marks, events, cursor);
  const input = element('input', 'year-slider');
  input.type = 'range'; input.min = start; input.max = end; input.step = 1; input.value = state.year;
  input.setAttribute('aria-label', '选择年度快照');
  input.addEventListener('input', () => {
    // Keep the native range control mounted while dragging; replacing it here
    // would cancel pointer capture after the first year of a drag.
    const preview = Number(input.value);
    const left = `${((preview - start + .5) / span) * 100}%`;
    const readout = $('exploration').querySelector('.year-readout');
    if (readout) readout.textContent = String(preview);
    cursor.style.left = left;
    $('exploration').querySelectorAll('.year-row-cursor').forEach(item => { item.style.left = left; });
  });
  input.addEventListener('change', () => changeYear(input.value));
  return add(element('div', 'year-axis-wrap'), axis, input);
}

function relationYears(records) {
  return [...new Set(records.filter(row => !staffQuotaWithoutDate(row)).map(row => knownYear(row.date)).filter(year => year != null))].sort((a, b) => a - b);
}

function yearChart(id, kind, label, records) {
  const section = element('section', 'year-chart');
  const grouped = new Map();
  for (const record of records) {
    const target = record.target_entity_id;
    if (!grouped.has(target)) grouped.set(target, []);
    grouped.get(target).push(record);
  }
  const rows = [...grouped.entries()].map(([targetId, group]) => ({
    targetId, group, active: timeline.edgeFor(kind, id, targetId, state.year),
  })).filter(row => !state.onlyCurrent || row.active)
    .sort((a, b) => nameSort(a.targetId, b.targetId));
  const activeKeys = [...grouped.keys()].map(targetId => timeline.edgeFor(kind, id, targetId, state.year))
    .filter(Boolean).map(edge => `R${edge.id}`);
  const activeCount = activeKeys.length;
  section.dataset.activeKeys = activeKeys.join(',');
  add(section, add(element('div', 'year-chart-heading'), element('h4', '', label),
    add(element('span', 'year-chart-stats'), element('span', '', `${activeCount} 个当年推定关联 · ${grouped.size} 个历史相关`),
      element('b', 'review-progress', `${activeKeys.filter(key => state.reviewed.has(key)).length}/${activeCount} 已看`))));
  section.append(element('p', 'year-chart-caution', '斜纹表示按时间点、存废和最新关系逐年推演的状态，并非词条直接记载的起讫。竖线只标数据库关系两端的同年时间点。'));
  if (!rows.length) return add(section, element('p', 'empty-note', '该年度没有可显示的关系；可关闭“仅看当年关联”查看其他年份的记录。'));
  const span = state.axisEnd - SONG_START + 1;
  const list = element('div', 'year-chart-list');
  for (const { targetId, group, active } of rows) {
    const line = element('div', `year-chart-row ${active ? 'current' : ''}`);
    const name = button(title(targetId), 'year-row-name', () => selectEntity(targetId));
    name.title = `查看${title(targetId)}的下属和官职`;
    const track = element('div', 'year-row-track');
    track.title = '斜纹是按字段推演的年度状态，不是原文给出的存续起讫；点击选择年份，点“依据”核对计算过程';
    track.addEventListener('click', event => {
      const rect = track.getBoundingClientRect();
      if (rect.width) changeYear(SONG_START + Math.floor((event.clientX - rect.left) / rect.width * span));
    });
    for (const segment of timeline.segments(kind, id, targetId, SONG_START, state.axisEnd)) {
      const band = element('span', 'year-band');
      band.style.left = `${((segment.start - SONG_START) / span) * 100}%`;
      band.style.width = `${((segment.end - segment.start + 1) / span) * 100}%`;
      band.title = `${segment.start}—${segment.end} 年：按结构化字段推演，非原文直接记载的存续时间段`;
      track.append(band);
    }
    for (const year of relationYears(group)) {
      if (year < SONG_START || year > state.axisEnd) continue;
      const dot = element('span', 'year-evidence-dot');
      dot.style.left = `${((year - SONG_START + .5) / span) * 100}%`;
      dot.title = `${year} 年：关系两端时间点同年；原文是否记载该关系始于此年仍需核对`;
      track.append(dot);
    }
    const cursor = element('span', 'year-row-cursor');
    cursor.style.left = `${((state.year - SONG_START + .5) / span) * 100}%`;
    track.append(cursor);
    const status = element('span', `year-row-status ${active ? 'active' : ''}`,
      active ? (kind === 'hierarchy' ? '推定下属' : '推定在编')
        : group.every(staffQuotaWithoutDate) ? '原文未定年'
          : timeline.ownSnapshot(state.year).entityIds.has(targetId) ? '另属或未定' : '未确认存续');
    const proof = button('依据', 'year-row-proof', () => selectRecord('Relationships', group[0], group));
    proof.title = `查看 ${group.length} 条关系记录与词条引文`;
    add(line, name, track, status, active ? reviewCheck(`R${active.id}`) : element('span', 'review-spacer'), proof);
    list.append(line);
  }
  return add(section, list);
}

function yearEventSection(id) {
  const events = (index.events.get(id) || []).filter(item => knownYear(item.date) === state.year);
  const section = element('section', 'year-events');
  add(section, add(element('div', 'year-chart-heading'), element('h4', '', `${state.year} 年相关事件`), element('span', '', `${events.length} 条`)));
  if (!events.length) return add(section, element('p', 'empty-note', '当前实体在这一年没有精确到年的事件字段。'));
  for (const event of events.slice(0, 8)) {
    const item = element('div', 'year-event-item');
    const row = button('', 'year-event-row', () => selectRecord('TimelineEvents', event));
    add(row, element('span', 'year-event-type', eventTypeNames[event.event_type] || event.event_type || '待核'),
      element('span', '', shortText(event.description, 70)), element('small', '', `V${event.id}`));
    add(item, row, reviewCheck(`V${event.id}`));
    section.append(item);
  }
  if (events.length > 8) section.append(element('p', 'empty-note', `另有 ${events.length - 8} 条；可在下方原始记录中展开查看。`));
  return section;
}

function renderYearOverview(id) {
  const panel = element('section', 'year-overview');
  const header = element('div', 'year-overview-head');
  const titleBlock = element('div');
  add(titleBlock, element('span', 'eyebrow', 'ANNUAL STRUCTURE · 年度结构'), element('h3', '', `${state.year} 年的${title(id)}结构`));
  const milestones = milestoneYears(id);
  const controls = element('div', 'year-controls');
  const previous = [...milestones].reverse().find(year => year < state.year);
  const next = milestones.find(year => year > state.year);
  const prevButton = button('‹ 上一变化', 'year-step', () => changeYear(previous)); prevButton.disabled = previous == null;
  const nextButton = button('下一变化 ›', 'year-step', () => changeYear(next)); nextButton.disabled = next == null;
  add(controls, prevButton, element('strong', 'year-readout', state.year), nextButton);
  add(header, titleBlock, controls);
  const actions = element('div', 'year-view-options');
  add(actions,
    button(state.axisEnd === 1127 ? '查看全宋 960—1279' : '聚焦北宋 960—1127', 'chip', () => {
      state.axisEnd = state.axisEnd === 1127 ? SONG_END : 1127;
      if (state.year > state.axisEnd) state.year = state.axisEnd;
      renderExploration();
    }),
    button(state.onlyCurrent ? '显示全部历史关联' : '仅看当年关联', 'chip', () => {
      state.onlyCurrent = !state.onlyCurrent; renderExploration();
    }));
  const ownSnapshot = timeline.ownSnapshot(state.year);
  const staffRecords = index.staffOf.get(id) || [];
  const uncertainOwnYear = entity(id).type === '官职' && staffRecords.length > 0 && staffRecords.every(staffQuotaWithoutDate);
  const ownState = element('p', `year-entity-state ${ownSnapshot.entityIds.has(id) && !uncertainOwnYear ? 'present' : 'absent'}`,
    uncertainOwnYear ? '原文未给该编制的起年；实体时间点的年份是挂载值，年度状态待核'
      : ownSnapshot.entityIds.has(id) ? '按本实体时间点推演：该年见存' : '本实体时间点未能确认该年存续');
  add(panel, header, renderEraReference(), yearAxis(id), actions, ownState);
  if (entity(id).type === '机构') {
    add(panel,
      yearChart(id, 'hierarchy', '下属机构', index.children.get(id) || []),
      yearChart(id, 'staffing', '职官与吏', index.postsOf.get(id) || []));
  } else {
    add(panel, element('p', 'guide', '官职的年度存续状态见上方；所属机构及关系依据可在下方原始记录中核对。'));
  }
  add(panel, yearEventSection(id), element('p', 'year-method',
    '斜纹色带是年度快照推演，小竖线是数据库关系端点同年的位置；两者都不能单独证明原文记载了完整起讫。空白不等于历史上绝对不存在。'));
  return panel;
}

function exportCurrent() {
  const id = state.selectedId;
  const records = recordsFor(id);
  const citationKeys = new Set(records.map(({ table, item }) => recordKey(table, item.id)));
  const evidenceIds = new Set((index.events.get(id) || []).flatMap(event => event.event_evidence_ids || []).map(Number));
  const payload = {
    entity: entity(id),
    timepoints: index.points.get(id) || [],
    events: index.events.get(id) || [],
    hierarchy: index.hierarchyByEntity.get(id) || [],
    staffing: index.staffByEntity.get(id) || [],
    citations: state.data.citations.filter(row => citationKeys.has(recordKey(row.target_table, row.target_id)) || evidenceIds.has(row.id)),
    note: state.data.disclaimer,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = element('a'); link.href = url; link.download = `${entity(id)?.title || id}-结构化记录.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderExploration() {
  const id = state.selectedId, current = entity(id), main = $('exploration');
  if (!current) return replace(main, element('p', 'empty-note', '找不到这个实体。'));
  const path = element('nav', 'path'); path.setAttribute('aria-label', '结构路径');
  pathTo(id).forEach((entryId, number) => {
    if (number) path.append(element('span', '', '／'));
    path.append(button(title(entryId), '', () => selectEntity(entryId)));
  });
  const header = element('div', 'entity-header');
  const headText = element('div');
  add(headText, element('h2', '', current.title), element('p', '', `实体 #${id} · ${current.type}${current.depth == null ? '' : ` · 距三司 ${current.depth} 层`}`));
  add(header, headText, element('span', 'entity-kind', current.type));
  const tools = element('div', 'filter-bar');
  add(tools, element('span', '', '按记录时间'), (() => {
    const select = element('select'); select.setAttribute('aria-label', '按记录时间筛选');
    [['all', '全部时间'], ['early', '960—999 年'], ['middle', '1000—1059 年'], ['reform', '1060—1127 年'], ['south', '1128 年以后'], ['unknown', '时间段或未定']].forEach(([value, label]) => {
      const option = element('option', '', label); option.value = value; option.selected = state.period === value; select.append(option);
    });
    select.addEventListener('change', () => { state.period = select.value; renderExploration(); });
    return select;
  })(), button('导出此实体数据', 'chip', exportCurrent));
  const lead = element('p', 'guide', `${state.data.disclaimer} 上方路径用于导航；若有多条上级或编制关系，以下方逐条记录为准。`);
  const sections = [];
  if (current.type === '机构') {
    sections.push(relationshipSection('直接下属机构', index.children.get(id) || [], 'target_entity_id', '该筛选范围内没有下属机构关系记录。'));
    sections.push(relationshipSection('所属职官与吏', index.postsOf.get(id) || [], 'target_entity_id', '该筛选范围内没有编制隶属记录。'));
    if (id !== state.data.focus_id) sections.push(relationshipSection('上级机构', index.parents.get(id) || [], 'source_entity_id', '该筛选范围内没有上级机构记录。'));
  } else {
    sections.push(relationshipSection('编制所属机构', index.staffOf.get(id) || [], 'source_entity_id', '该筛选范围内没有编制隶属记录。'));
  }
  sections.push(eventSection(id), timepointSection(id));
  const sources = element('details', 'source-details');
  sources.open = state.sourcesOpen;
  sources.addEventListener('toggle', () => { state.sourcesOpen = sources.open; });
  add(sources, element('summary', '', '展开逐条记录与原始时间点'), tools, lead, ...sections);
  replace(main, path, header, renderYearOverview(id), sources);
}

function recordDescription(table, item) {
  if (table === 'Timepoints') return item.event || '时间点记载';
  if (table === 'TimelineEvents') return item.description || '事件文字未载';
  return `${title(item.source_entity_id)} → ${title(item.target_entity_id)}`;
}
function recordArticle(table, item) {
  const block = element('article', 'record-block');
  const prefix = table === 'Timepoints' ? 'T' : table === 'TimelineEvents' ? 'V' : 'R';
  add(block, add(element('div', 'record-title-row'),
    element('h3', '', recordDescription(table, item)), reviewCheck(`${prefix}${item.id}`)));
  const meta = element('div', 'record-meta');
  add(meta, element('span', '', `${prefix}${item.id}`), element('span', '', table === 'Timepoints' ? '原始时间点' : table === 'TimelineEvents' ? '事件判断' : item.relation_type),
    element('span', '', table !== 'Relationships' ? dateLabel(item.date) : item.date ? `两端同纪年：${dateLabel(item.date)}` : '两端纪年未能确认同一年'));
  block.append(meta);
  if (table === 'TimelineEvents') {
    add(block, element('p', '', `泳道：${laneNames[item.lane] || '待归类'}；事件类型：${eventTypeNames[item.event_type] || item.event_type || '未载'}；时间类型：${item.time_type || '未载'}${item.event_time == null ? '' : `；时间值：${item.event_time}`}`));
    add(block, element('p', '', `核验状态：${item.review_status === 'confirmed' ? '已核' : '待核'}${Object.keys(item.field_overrides || {}).length ? '；含人工修订字段' : ''}`));
    const refs = (item.source_record_ids || []).map(source => `${source.table === 'Timepoints' ? 'T' : 'R'}${source.id}`);
    add(block, element('p', '', `来源记录：${refs.length ? refs.join('、') : '未载'}`));
    if (item.mapping_reason) add(block, element('p', '', `映射依据：${item.mapping_reason}`));
  } else if (table === 'Relationships') {
    add(block, element('p', '', `来源：${dateLabel(item.source_date)}；目标：${dateLabel(item.target_date)}`));
    if (item.staff_type || item.staff_quota != null) add(block, element('p', '', `人员类型：${item.staff_type || '未载'}；员额：${item.staff_quota ?? '未载'}`));
  } else {
    add(block, element('p', '', `事件类型：${item.event_type || '未载'}；存续影响：${item.lifecycle_effect || '未载'}`));
  }
  if (item.quotation) add(block, element('p', 'quotation', item.quotation));
  const citations = table === 'TimelineEvents'
    ? [...new Set(item.event_evidence_ids || [])].map(id => index.citationsById.get(Number(id))).filter(Boolean)
    : citationsFor(table, item.id);
  if (citations.length) {
    for (const citation of citations) {
      const cite = element('div', 'citation');
      add(cite, element('cite', '', citation.citation || '出处未载'), element('p', '', citation.quotation || '引文未载'));
      if (citation.note) add(cite, element('p', '', `校勘说明：${citation.note}`));
      block.append(cite);
    }
  } else add(block, element('p', 'empty-note', '此记录暂无独立引用行；上方显示的是记录自带引文。'));
  return block;
}

function relationQuotes(records) {
  const quotes = new Set();
  for (const record of records) {
    if (record.quotation?.trim()) quotes.add(record.quotation.trim());
    for (const citation of citationsFor('Relationships', record.id)) {
      if (citation.quotation?.trim()) quotes.add(citation.quotation.trim());
    }
  }
  return [...quotes];
}

function quoteRanges(text, quotes) {
  const ranges = [];
  for (const quote of quotes) {
    const fragments = text.includes(quote) ? [quote] : quote.match(/[^。；！？]+[。；！？]?/g) || [];
    for (const fragment of fragments) {
      const piece = fragment.trim();
      if (piece.length < 8) continue;
      let from = 0;
      while ((from = text.indexOf(piece, from)) !== -1) {
        ranges.push([from, from + piece.length]);
        from += piece.length;
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

function appendLinkedDates(parent, text) {
  const eras = state.data?.calendar?.eras || [];
  const names = [...new Set(eras.map(era => era.name))].sort((a, b) => b.length - a.length);
  if (!names.length) { parent.append(document.createTextNode(text)); return; }
  const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const pattern = new RegExp(`(?:北宋|南宋)?(?:${escaped})(?:元|[一二三四五六七八九十廿卅〇零两\\d]+)年(?:闰?[正一二三四五六七八九十冬腊\\d]+月)?(?:[初一二三四五六七八九十廿卅\\d]+日)?`, 'g');
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > from) parent.append(document.createTextNode(text.slice(from, start)));
    const link = button(match[0], 'source-date-link', () => lookupTime(match[0], true));
    link.title = `换算「${match[0]}」并定位到时间线`;
    parent.append(link);
    from = start + match[0].length;
  }
  if (from < text.length) parent.append(document.createTextNode(text.slice(from)));
}

function highlightedText(text, quotes) {
  const content = element('p');
  const ranges = quoteRanges(String(text), quotes);
  let from = 0;
  for (const [start, end] of ranges) {
    appendLinkedDates(content, text.slice(from, start));
    const marked = element('mark', 'evidence-mark');
    appendLinkedDates(marked, text.slice(start, end));
    content.append(marked);
    from = end;
  }
  appendLinkedDates(content, text.slice(from));
  return { content, matched: ranges.length > 0 };
}

function dictionaryComparison(entry, label, quotes) {
  const section = element('section', 'dictionary-comparison');
  add(section, element('span', 'dictionary-role', label), element('h4', '', entry.title),
    element('p', 'dictionary-page', `《宋代官制辞典》第 ${entry.page || '未载'} 页 · 词条 #${entry.id}`));
  let matched = false;
  for (const [name, value] of [['词条正文', entry.text], ...Object.entries(entry.fields || {})]) {
    if (!value) continue;
    const field = element('div', 'dictionary-field');
    const marked = highlightedText(String(value), quotes);
    matched ||= marked.matched;
    add(field, element('h5', '', name), marked.content);
    section.append(field);
  }
  section.classList.toggle('has-match', matched);
  add(section, element('p', `dictionary-match ${matched ? 'found' : ''}`,
    matched ? '已高亮原文中可逐字匹配的引文片段' : '本组引文未在此词条中逐字匹配'));
  return section;
}

function formatSegments(segments) {
  if (!segments.length) return '没有可定位的年度推演段';
  return segments.map(({ start, end }) => start === end ? `${start} 年` : `${start}—${end} 年`).join('、');
}

function relationTimeAudit(records) {
  const first = records[0];
  const kind = first.relation_type === '上下级机构' ? 'hierarchy' : 'staffing';
  const sourceId = first.source_entity_id;
  const targetId = first.target_entity_id;
  const relationSegments = timeline.segments(kind, sourceId, targetId, SONG_START, state.axisEnd);
  const entitySegments = timeline.presenceSegments(targetId, SONG_START, state.axisEnd);
  const undatedQuota = kind === 'staffing' && records.every(staffQuotaWithoutDate);
  const card = element('section', 'time-audit');
  add(card, element('h4', '', '这条时间段怎样算出'),
    element('p', '', undatedQuota
      ? `${title(targetId)}的时间点虽然挂有年份，但编制原文未给起年，本页不据此确定其年度在编状态。`
      : `${title(targetId)}自身时间点的存续推演：${formatSegments(entitySegments)}。`),
    element('p', '', `${title(sourceId)} → ${title(targetId)}的年度关系推演：${formatSegments(relationSegments)}。`));
  for (const record of records) {
    card.append(element('p', 'time-audit-record', `R${record.id} 的端点纪年：${dateLabel(record.source_date)} → ${dateLabel(record.target_date)}。`));
    if (staffQuotaWithoutDate(record)) card.append(element('p', 'time-audit-gap',
      `R${record.id} 原文中“${record.staff_type}${record.staff_quota}人”的编制句没有纪年；端点年份不能当成该编制的设置年份，因此本页不为它绘制年度编制段。`));
  }
  for (let i = 0; i < relationSegments.length - 1; i++) {
    const gapStart = relationSegments[i].end + 1;
    const gapEnd = relationSegments[i + 1].start - 1;
    const snapshot = timeline.snapshot(gapStart);
    const reason = !snapshot.entityIds.has(sourceId) ? `${title(sourceId)}在该段未被年度快照判为存续`
      : !snapshot.entityIds.has(targetId) ? `${title(targetId)}在该段未被年度快照判为存续`
        : '该段最新关系并非这一对实体';
    card.append(element('p', 'time-audit-gap', `中断 ${gapStart}—${gapEnd} 年：${reason}；不表示${title(targetId)}在史实中停办。`));
  }
  const competing = [...(state.data.hierarchy || []), ...(state.data.snapshot_context?.hierarchy || []),
    ...(state.data.staffing || []), ...(state.data.snapshot_context?.staffing || [])]
    .filter(row => row.target_entity_id === targetId && row.source_entity_id !== sourceId && row.relation_type === first.relation_type);
  if (competing.length) card.append(element('p', '', `其他记录中的所属：${[...new Set(competing.map(row => `${contextTitle(row.source_entity_id)}（R${row.id}，${row.target_time || '时间未载'}）`))].join('、')}。`));
  card.append(element('p', 'time-audit-warning', '这里的长条不是史料直接写出的存续区间：程序把关系端点时间当作候选生效年，延续到下一次结构变化，并受两端实体存废影响。端点时间是否真正属于关系句，需要对照下方原文。'));
  return card;
}

function relationComparison(records) {
  const section = element('section', 'comparison');
  add(section, element('h3', '', '关系词条对照'), element('p', 'evidence-lead',
    '先看下属机构词条，再核对引文出处。高亮只表示文字匹配，不自动证明关系判断正确。'));
  section.append(relationTimeAudit(records));
  const quotes = relationQuotes(records);
  const isStaffing = records.some(record => record.relation_type === '编制隶属');
  const targets = new Set(records.map(record => record.target_entity_id));
  const sources = new Set(records.map(record => record.source_entity_id));
  const seen = new Set();
  const entries = [];
  const appendEntity = (ids, label) => {
    for (const id of ids) {
      const current = entity(id);
      if (!current) continue;
      if (!current.dictionary?.length) {
        entries.push(element('p', 'empty-note', `${label}「${current.title}」暂无同名辞典词条。`));
      }
      for (const entry of current.dictionary || []) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        entries.push(dictionaryComparison(entry, label, quotes));
      }
    }
  };
  appendEntity(targets, isStaffing ? '职官词条' : '下属机构词条');
  appendEntity(sources, isStaffing ? '所属机构词条' : '上级机构词条');
  for (const record of records) {
    for (const citation of citationsFor('Relationships', record.id)) {
      for (const entry of state.data.cited_entries?.[citation.id] || []) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        entries.push(dictionaryComparison(entry, '引文出处词条', quotes));
      }
    }
  }
  return add(section, ...entries);
}

function renderEvidence() {
  const current = entity(state.selectedId), content = $('evidence-content');
  $('evidence-context').textContent = current?.title || '';
  if (state.evidenceTab === 'original') {
    const entries = current?.dictionary || [];
    if (!entries.length) return replace(content, element('p', 'empty-note', '辞典库中没有找到与此实体名称完全相同的词条。'));
    const parts = [];
    for (const entry of entries) {
      const header = element('div');
      add(header, element('h3', 'original-title', entry.title), element('div', 'original-page', `《宋代官制辞典》第 ${entry.page || '未载'} 页 · 词条 #${entry.id}`));
      if (entry.text) {
        const paragraph = element('p'); appendLinkedDates(paragraph, String(entry.text));
        add(header, add(element('div', 'original-field'), element('h4', '', '词条正文'), paragraph));
      }
      for (const [name, value] of Object.entries(entry.fields || {})) if (value) {
        const paragraph = element('p'); appendLinkedDates(paragraph, String(value));
        add(header, add(element('div', 'original-field'), element('h4', '', name), paragraph));
      }
      parts.push(header);
    }
    return replace(content, element('p', 'evidence-lead', '下列内容来自同名辞典词条。点击原文中的年号日期，可换算公元年并定位时间线。'), ...parts);
  }
  if (state.selectedRecord) {
    const { table, item, group } = state.selectedRecord;
    const records = group || [item];
    replace(content, element('p', 'evidence-lead', group ? `同一对象共有 ${group.length} 条独立关系记录，按原始编号逐条保留。` : '所选记录的字段、纪年和引文如下。'),
      table === 'Relationships' ? relationComparison(records) : null,
      ...records.map(record => recordArticle(table, record)));
    content.scrollTop = 0;
    return;
  }
  const events = index.events.get(state.selectedId) || [];
  const intro = element('p', 'evidence-lead', `该实体关联 ${events.length} 条事件判断、${(index.points.get(state.selectedId) || []).length} 条原始时间点、${(index.hierarchyByEntity.get(state.selectedId) || []).length} 条机构关系、${(index.staffByEntity.get(state.selectedId) || []).length} 条编制关系。点击中间的具体记录核对引文。`);
  replace(content, intro, ...events.slice(0, 10).map(event => recordArticle('TimelineEvents', event)));
}
function render() { if (!state.data) return; renderSummary(); renderTabs(); renderDirectory(); renderExploration(); renderEvidence(); }

async function load() {
  $('summary-title').textContent = '正在读取三司资料…';
  try {
    const response = await fetch('/api/data', { cache: 'no-store' });
    if (!response.ok) throw new Error(`服务返回 ${response.status}`);
    state.data = await response.json(); index = makeIndex(state.data);
    timeline = makeTimelineModel(state.data);
    try {
      const reviewedResponse = await fetch('/api/reviewed', { cache: 'no-store' });
      if (!reviewedResponse.ok) throw new Error(`服务返回 ${reviewedResponse.status}`);
      const reviewed = await reviewedResponse.json();
      state.reviewed = new Set(reviewed.keys || []);
      $('summary-note').textContent = '勾选只表示已阅读原始记录，不代表史料核验通过。';
    } catch (error) {
      $('summary-note').textContent = `已看状态未能读取：${error.message}。页面仍可浏览，勾选前请重新读取数据。`;
    }
    const requested = Number(new URLSearchParams(location.search).get('entity'));
    if (entity(requested)) state.selectedId = requested;
    render();
  } catch (error) {
    $('summary-title').textContent = '资料读取失败';
    replace($('exploration'), element('p', 'error', `${error.message}。请确认本页面的独立数据服务正在运行，然后点击“重新读取数据”。`));
  }
}

$('reload').addEventListener('click', load);
$('search').addEventListener('input', event => { state.query = event.target.value; renderDirectory(); });
$('tab-institutions').addEventListener('click', () => { state.kind = 'institution'; renderTabs(); renderDirectory(); });
$('tab-staff').addEventListener('click', () => { state.kind = 'staff'; renderTabs(); renderDirectory(); });
$('tab-records').addEventListener('click', () => { state.evidenceTab = 'records'; renderTabs(); renderEvidence(); });
$('tab-original').addEventListener('click', () => { state.evidenceTab = 'original'; renderTabs(); renderEvidence(); });
load();
