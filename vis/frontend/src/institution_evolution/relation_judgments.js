import reviews from './relation_judgment_reviews.json' with { type: 'json' };
import {
  CHANGE_EVENT_LABELS,
  CHANGE_GROUPS,
  CHANGE_GROUP_ORDER,
  CHANGE_RELATION_TYPES,
  REVIEW_STATES,
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
} from '../../../shared/change_taxonomy.js';

const SUBTYPE_ORDER = new Map(
  CHANGE_GROUPS.flatMap(group => group.subtypes).map((subtype, index) => [subtype, index]),
);

/** 返回指定大类（或全部大类）下实际出现的细类列表，按标准分类顺序排列。 */
export function availableSubtypesForGroup(changes, selectedGroup = '') {
  const scoped = selectedGroup ? changes.filter(change => change.group === selectedGroup) : changes;
  const seen = new Set(scoped.map(change => change.type));
  return [...seen].sort((a, b) => {
    const rankA = SUBTYPE_ORDER.has(a) ? SUBTYPE_ORDER.get(a) : Infinity;
    const rankB = SUBTYPE_ORDER.has(b) ? SUBTYPE_ORDER.get(b) : Infinity;
    return rankA - rankB;
  });
}

function uniqueQuotes(quotes) {
  const key = quote => JSON.stringify([quote.text, quote.source]);
  return [...new Map(quotes.filter(quote => quote.text).map(quote => [key(quote), quote])).values()];
}

function databaseQuotes(rows = []) {
  return rows.map(row => ({ text: row.quotation, source: row.citation }));
}

function modelQuotes(rows = []) {
  return rows.map(row => ({
    text: row.text,
    source: `《宋代官制辞典》第${row.page}页「${row.entry}」条`,
  }));
}

/** 识别清单与画布分别读取原始数据。显示区间和绘图支持情况不决定变化是否进入清单。 */
export function recognizeInstitutionChanges(data, relationCatalog = [], timepointCatalog = {}, batch = {}) {
  const orgs = data.allOrgs || data.orgs || [];
  const root = orgs.find(org => org.scopeRole === 'root') ?? orgs[0];
  const timepoints = new Map();
  const rows = new Map();
  for (const org of orgs) {
    for (const event of [...org.events || [], ...org.undatedEvents || [], ...org.outsideRangeEvents || []]) {
      timepoints.set(Number(event.id), event);
      if (!Object.hasOwn(CHANGE_EVENT_LABELS, event.type)) continue;
      const result = [batch.timepoints?.[event.id], timepointCatalog[event.id]].find(stored =>
        stored?.time === event.time && stored.summary === event.event && stored.kind === event.type);
      rows.set(`T${event.id}`, {
        ref: `T${event.id}`, title: org.title, time: event.time, moment: event.moment, date: event.sourceTime,
        entityIds: [Number(org.id)],
        eventType: event.type,
        originalType: CHANGE_EVENT_LABELS[event.type], summary: event.event,
        status: !result?.actions?.length ? '未判定' : actionDisposition(result.actions) === null ? '待核' : '模型建议',
        modelReview: result?.actions?.length ? 'available' : 'missing',
        modelCategoryConflict: Boolean(result?.modelCategoryConflict),
        modelDetailConflict: Boolean(result?.modelDetailConflict),
        modelResponses: result?.modelCategoryConflict || result?.modelDetailConflict ? result.modelResponses : [],
        actions: result?.actions || [],
        requiresVisualization: actionDisposition(result?.actions),
        quotes: uniqueQuotes([...modelQuotes(result?.quotes), ...databaseQuotes(event.quotes || event.citations)]),
      });
    }
  }

  const byId = new Map(relationCatalog.map(row => [Number(row.id), row]));
  const batchRelations = new Map((batch.relations || []).map(row => [Number(row.id), row]));
  for (const evidence of Object.values(data.relationEvidence || {})) {
    const id = Number(evidence.id);
    const sourcePoint = evidence.sourcePoint || {};
    const targetPoint = evidence.targetPoint || {};
    const matches = candidate => candidate && (candidate.relationType || '前后演变') === evidence.relationType
      && candidate.source === Number(evidence.source) && candidate.target === Number(evidence.target)
      && candidate.sourcePoint === Number(evidence.subjectTimepointId) && candidate.targetPoint === Number(evidence.objectTimepointId)
      && candidate.sourceTime === sourcePoint.time && candidate.targetTime === targetPoint.time;
    const model = [batchRelations.get(id), byId.get(id)].find(matches);
    if (!model && !CHANGE_RELATION_TYPES.has(evidence.relationType)) continue;
    const actions = model?.actions;
    const batchDisposition = actionDisposition(actions);
    const review = model && !actions && reviews[id];
    const reviewed = review && review.sourcePoint === model.sourcePoint && review.targetPoint === model.targetPoint
      && review.sourceTime === model.sourceTime && review.targetTime === model.targetTime ? review : null;
    const verdict = reviewed?.status || model?.status;
    const failed = model?.status === '请求或校验失败';
    const classified = Boolean(model?.subtype && !model.conflict && !model.flags?.length && !reviewed && !failed);
    const outOfScope = verdict === '非变化' || verdict === '类外';
    const identified = classified || verdict === '改隶';
    const status = identified || outOfScope || (actions?.length && batchDisposition !== null)
      ? '模型建议' : model ? '待核' : '未判定';
    const participants = [evidence.sourceTitle, evidence.targetTitle].filter(Boolean);
    let type = classified ? (model.refinedVerdict || model.verdict || model.subtype) : verdict;
    if (classified && type === '职事移交') {
      if (root && Number(root.id) === Number(evidence.source)) type = '职事转出';
      else if (root && Number(root.id) === Number(evidence.target)) type = '职事转入';
    }
    const legacyAction = { type, participants, reason: reviewed?.note || model?.reason };
    if (classified && type === '分拆') {
      legacyAction.uncertain = { 类别: '分拆已识别，具体形式待核。' };
    }
    const judgments = failed ? [] : actions?.length ? actions : type ? [legacyAction] : [];
    const time = [...new Set([sourcePoint.time, targetPoint.time].filter(Boolean))].join(' → ');
    const date = targetPoint.time ? evidence.targetTime : evidence.sourceTime;
    rows.set(`R${id}`, {
      ref: `R${id}`, title: participants.join(' → '), time,
      timelineTime: targetPoint.time || sourcePoint.time,
      date, isRelation: true,
      relationType: evidence.relationType,
      relationSubtype: evidence.relationSubtype || '',
      entityIds: [Number(evidence.source), Number(evidence.target)],
      moment: targetPoint.time
        ? timepoints.get(Number(evidence.objectTimepointId))?.moment ?? date?.year_start
        : timepoints.get(Number(evidence.subjectTimepointId))?.moment ?? date?.year_start,
      status, originalType: [evidence.relationType, evidence.relationSubtype].filter(Boolean).join(' · '),
      modelReview: failed ? 'failed' : judgments.length ? 'available' : 'missing',
      reviewOverride: Boolean(reviewed),
      modelCategoryConflict: Boolean(model?.modelCategoryConflict),
      modelDetailConflict: Boolean(model?.modelDetailConflict),
      modelResponses: model?.modelCategoryConflict || model?.modelDetailConflict ? model.modelResponses : [],
      requiresVisualization: actions ? batchDisposition : identified ? true : outOfScope ? false : null,
      actions: judgments,
      notes: model ? [...model.flags || [], ...(model.conflict ? [typeof model.conflict === 'string' ? model.conflict : JSON.stringify(model.conflict)] : [])] : [],
      quotes: uniqueQuotes([...modelQuotes(model?.quotes), ...databaseQuotes(evidence.citations)]),
    });
  }
  return [...rows.values()].sort((a, b) => (a.moment ?? Infinity) - (b.moment ?? Infinity) || a.ref.localeCompare(b.ref, 'en', { numeric: true }));
}

function actionDisposition(actions = []) {
  if (actions.some(action => {
    const { group } = normalizeChangeType(action.type);
    return group !== '待核' && group !== '非变化';
  })) return true;
  if (actions.length && actions.every(action => normalizeChangeType(action.type).group === '非变化')) return false;
  return null;
}

function uncertaintyDetails(action) {
  const value = action.uncertain;
  if (value === true) return [{ label: '细节待核' }];
  if (typeof value === 'string' && value.trim()) return [{ label: '细节待核', detail: value }];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).filter(([, detail]) => detail).map(([field, detail]) => {
    const label = { date: '纪年待核', participants: '机构对应待核', '合并后的一库名称': '库名未载' }[field] || `${field}待核`;
    return { label, detail: typeof detail === 'string' && detail !== '待核' ? detail : '' };
  });
}

function normalizedQuote(text) {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
}

function changeCategory(action) {
  return normalizeChangeType(action.type).type;
}

function calendarYear(date) {
  if (!date || !Number.isInteger(date.year_start)) return '';
  const { year_start: start, year_end: end, raw_time: rawTime = '', parse_note: note = '' } = date;
  if (Number.isInteger(end) && end !== start) {
    return `${date.time_type === 'bounded' ? '约' : ''}${start}—${end}年`;
  }
  if (/锚定|锚点/.test(note) || date.time_type === 'bounded') return `${start}年（时间参照）`;
  const qualifier = rawTime.match(/[前后]\s*$/)?.[0].trim() ?? '';
  return `${start}年${qualifier}`;
}

function changeDescription(type, participants, details, fallback) {
  if (type === '罢废' && participants.length) return `${participants.join('、')}罢废`;
  if (['职事转入', '职事转出'].includes(type) && !details?.length && participants.length === 2) {
    return `${participants[0]}将职事移交${participants[1]}`;
  }
  const parent = details?.find(({ role }) => /^(母体|分出方|分拆母体)/.test(role));
  if (parent && ['分出独立机构', '分设下属机构', '分拆', '整体拆分为新机构'].includes(type)) {
    const others = participants.filter(name => name !== parent.name);
    if (others.length) {
      const verb = type === '分设下属机构' ? '下设' : type === '分出独立机构' ? '分出' : '分为';
      return `${parent.name}${verb}${others.join('、')}`;
    }
  }
  if (type === '合成新机构' && details?.length) {
    const incoming = details.filter(({ role }) => /合并来源|合并前|送出方/.test(role));
    const result = details.find(({ role }) => /合并结果|合并形成|新合成|合成的接收建制/.test(role));
    if (incoming.length && result) return `${incoming.map(({ name }) => name).join('、')}合为${result.name.replace(/^合并后的/, '')}`;
  }
  return participants.join('、') || fallback;
}

function subjectLabel(row, action, type, root, lowerNames) {
  const names = action.participants || [];
  const rootRole = action.participantDetails?.find(participant => participant.name === root.title)?.role || '';
  const isStaffing = /员额|职位|编制|兼领/.test(type);
  const rootActs = names.includes(root.title) && (
    isStaffing || (type === '改隶' ? names[0] === root.title
      : !/所属机构|存续的母体|接收方|仍分/.test(rootRole))
  );
  if (rootActs || (!names.length && row.entityIds.includes(Number(root.id)))) return '母体变化';

  const isLower = name => lowerNames.has(name) || name.split('、').some(part => lowerNames.has(part));
  if (names.some(isLower) || isLower(row.title)) return '下级变化';
  if (!names.length && row.entityIds.length > 1) return '归属待核';
  return '关联机构变化';
}

function formatSubjectText(subject, participants, row, root) {
  if (subject !== '关联机构变化') return subject;
  const names = [...new Set(participants.filter(name => name && name !== root.title))];
  if (!names.length && !row.isRelation && row.title && row.title !== root.title) names.push(row.title);
  return names.length ? `${names.join('、')}变化` : subject;
}

function computeReviewState({ group, coarse, categoryConflict, detailConflict, issues }) {
  if (group === '非变化') return '非变化';
  if (group === '待核' || coarse || categoryConflict || detailConflict || issues.length > 0) return '待核';
  return '已归类';
}

/** Merge records of the same dated action while retaining the original references. */
export function buildChronologicalChanges(data, records) {
  const organizations = data.allOrgs || data.orgs || [];
  const root = organizations.find(org => org.scopeRole === 'root') ?? organizations[0];
  if (!root) return [];
  const lowerNames = new Set(organizations.filter(org => org.scopeRole === 'descendant').map(org => org.title));
  const entries = [];
  const byMomentAndType = new Map();
  const ordered = [...records].sort((a, b) =>
    (a.moment ?? Infinity) - (b.moment ?? Infinity) || Number(b.ref.startsWith('T')) - Number(a.ref.startsWith('T')));
  for (const row of ordered) {
    if (!row.actions.length) {
      if (row.isRelation) {
        const canonical = normalizeRelationType(row.relationType, row.relationSubtype);
        const failed = row.modelReview === 'failed';
        const participants = row.title ? row.title.split(' → ').filter(Boolean) : [];
        const subject = subjectLabel(row, { participants }, canonical.type, root, lowerNames);
        const issues = failed ? [{ label: '模型调用或校验失败' }] : [];
        entries.push({
          time: row.timelineTime || row.time, year: calendarYear(row.date), moment: row.moment,
          group: failed ? '待核' : canonical.group,
          type: failed ? '待核' : canonical.type,
          coarse: canonical.coarse,
          subject,
          subjectText: formatSubjectText(subject, participants, row, root),
          participants,
          description: row.title,
          title: row.title,
          quotes: row.quotes,
          snippets: [],
          issues,
          refs: new Set([row.ref]),
          source: '数据库原字段',
          reviewState: failed ? '待核' : '未判定',
        });
      } else {
        const canonical = normalizeEventType(row.eventType);
        const participants = row.title ? [row.title] : [];
        const subject = subjectLabel(row, { participants }, canonical.type, root, lowerNames);
        entries.push({
          time: row.time, year: calendarYear(row.date), moment: row.moment,
          group: canonical.group,
          type: canonical.type,
          coarse: canonical.coarse,
          subject,
          subjectText: formatSubjectText(subject, participants, row, root),
          participants,
          description: row.summary || row.title,
          title: row.title,
          quotes: row.quotes,
          snippets: [],
          issues: [],
          refs: new Set([row.ref]),
          source: '数据库原字段',
          reviewState: '未判定',
        });
      }
      continue;
    }
    for (const action of row.actions) {
      const canonical = normalizeChangeType(action.type);
      const { group, type, coarse } = canonical;
      const stateOnly = group === '非变化';
      if (stateOnly && !row.isRelation) continue;
      const quotes = row.modelResponses?.length
        ? uniqueQuotes([...modelQuotes(action.quotes), ...row.quotes])
        : action.quotes?.length ? modelQuotes(action.quotes) : row.actions.length === 1 ? row.quotes : [];
      const snippets = quotes.map(quote => normalizedQuote(quote.text)).filter(quote => quote.length >= 12);
      const participants = action.participants || [];
      const subject = stateOnly ? '' : subjectLabel(row, action, type, root, lowerNames);
      const subjectText = stateOnly ? '' : formatSubjectText(subject, participants, row, root);
      const source = row.reviewOverride ? '补充复核' : '模型判断';
      const issues = uncertaintyDetails(action);
      if (coarse && group !== '待核' && group !== '非变化' && !issues.some(item => /类别/.test(item.label))) {
        issues.push({ label: '类别待细分', detail: '当前仅识别到大类，具体形态待核。' });
      }
      if (row.modelCategoryConflict) issues.push({ label: '双模型类别分歧' });
      if (row.modelDetailConflict) issues.push({ label: '双模型细节分歧' });
      const reviewState = computeReviewState({
        group,
        coarse,
        categoryConflict: row.modelCategoryConflict,
        detailConflict: row.modelDetailConflict,
        issues,
      });
      const groupType = type === '整体拆分为新机构' ? '分拆' : type;
      const key = !stateOnly && !row.modelCategoryConflict && Number.isFinite(row.moment)
        ? JSON.stringify([row.moment, groupType, source]) : null;
      const previous = key === null ? [] : byMomentAndType.get(key) || [];
      const same = previous.find(entry =>
        (participants.length > 0 && participants.length === entry.participants.length
          && participants.every(name => entry.participants.includes(name)))
        || snippets.some(quote => entry.snippets.some(other => other.includes(quote) || quote.includes(other))));
      if (same) {
        same.refs.add(row.ref);
        same.quotes = uniqueQuotes([...same.quotes, ...quotes]);
        same.issues.push(...issues);
        if (same.type === '分拆' && type === '整体拆分为新机构') {
          same.type = type;
          same.coarse = false;
          same.issues = same.issues.filter(item => item.label !== '类别待核' && item.label !== '类别待细分');
        }
        same.reviewState = computeReviewState({
          group: same.group,
          coarse: same.coarse,
          categoryConflict: same.categoryConflict || row.modelCategoryConflict,
          detailConflict: same.detailConflict || row.modelDetailConflict,
          issues: same.issues,
        });
        if (same.subject === '关联机构变化' && subject !== same.subject) {
          Object.assign(same, { subject, subjectText, participants, title: row.title, reason: action.reason,
            description: changeDescription(type, participants, action.participantDetails, row.title) });
        }
        continue;
      }
      const entry = {
        time: row.timelineTime || row.time, year: calendarYear(row.date), moment: row.moment,
        group, type, coarse, subject, subjectText, participants,
        description: changeDescription(type, participants, action.participantDetails, row.title),
        title: row.title, reason: action.reason, quotes, snippets, source,
        reviewState,
        categoryConflict: row.modelCategoryConflict,
        detailConflict: row.modelDetailConflict,
        refs: new Set([row.ref]), issues,
      };
      entries.push(entry);
      if (key !== null) byMomentAndType.set(key, [...previous, entry]);
    }
  }
  return entries.filter(entry => {
    if (entry.categoryConflict || entry.source === '数据库原字段' || !Number.isFinite(entry.moment) || ![...entry.refs].every(ref => ref.startsWith('R'))
        || !/待核/.test(entry.type)) return true;
    const decided = entries.find(other => other.moment === entry.moment && other.type === '改名'
      && entry.participants.length > 0
      && entry.participants.every(name => other.participants.some(participant => participant.split('、').includes(name))));
    if (!decided) return true;
    for (const ref of entry.refs) decided.refs.add(ref);
    if (entry.reason) decided.issues.push({ label: '对应关系待核', detail: entry.reason });
    decided.reviewState = computeReviewState({
      group: decided.group,
      coarse: decided.coarse,
      categoryConflict: decided.categoryConflict,
      detailConflict: decided.detailConflict,
      issues: decided.issues,
    });
    decided.quotes = uniqueQuotes([...decided.quotes, ...entry.quotes]);
    return false;
  });
}

export function showInstitutionChanges(records, data = {}) {
  const panel = document.getElementById('relation-judgments');
  if (!panel) return;
  const changes = buildChronologicalChanges(data, records);
  const rowsByRef = new Map(records.map(row => [row.ref, row]));
  const evolutionRelations = records.filter(row => row.isRelation && row.relationType === '前后演变');
  const pendingTimepoints = records.filter(row => !row.isRelation && row.modelReview !== 'available').length;
  panel.hidden = !changes.length;
  if (panel.hidden) return;
  panel.querySelector('summary').textContent = '变化识别';
  const content = panel.querySelector('.help-content');
  const add = (parent, tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };
  content.replaceChildren();

  const counts = { 已归类: 0, 待核: 0, 未判定: 0, 非变化: 0 };
  for (const change of changes) {
    if (Object.hasOwn(counts, change.reviewState)) counts[change.reviewState] += 1;
  }
  const summaryParts = [
    `共 ${changes.length} 条`,
    `已归类 ${counts.已归类}`,
    `待核 ${counts.待核}`,
    `未判定 ${counts.未判定}`,
  ];
  if (counts.非变化) summaryParts.push(`非变化 ${counts.非变化}`);
  const summaryBar = add(content, 'p', summaryParts.join(' · '));
  summaryBar.className = 'change-record-summary';

  const filters = add(content, 'div', '');
  filters.className = 'change-record-filters';
  const populateSelect = (select, values) => {
    const previous = select.value;
    select.replaceChildren();
    add(select, 'option', '全部').value = '';
    for (const value of values) {
      add(select, 'option', value).value = value;
    }
    select.value = values.includes(previous) ? previous : '';
  };
  const filter = (label, values) => {
    const field = add(filters, 'label', label);
    const select = add(field, 'select', '');
    populateSelect(select, values);
    return select;
  };
  const groupSet = new Set(changes.map(change => change.group));
  const orderedGroups = [
    ...CHANGE_GROUP_ORDER.filter(group => groupSet.has(group)),
    ...[...groupSet].filter(group => !CHANGE_GROUP_ORDER.includes(group)),
  ];
  const groupFilter = filter('大类', orderedGroups);
  const categoryFilter = filter('细类', availableSubtypesForGroup(changes, ''));
  const stateSet = new Set(changes.map(change => change.reviewState));
  const stateFilter = filter('状态', REVIEW_STATES.filter(state => stateSet.has(state)));

  const list = add(content, 'div', '');
  list.className = 'change-record-list';
  const items = [];
  for (const change of changes) {
    const entry = add(list, 'details', '');
    items.push({ change, entry });
    const summary = add(entry, 'summary', '');
    const heading = add(summary, 'span', '');
    heading.className = 'change-record-heading';
    const date = add(heading, 'span', change.year || change.time || '时间未载');
    date.className = 'change-record-date';
    const originalTime = change.year && change.time && change.time !== change.year ? change.time : '';
    if (originalTime) add(heading, 'span', originalTime).className = 'change-record-time';
    const labels = add(summary, 'span', '');
    labels.className = 'change-record-labels';
    if (change.subject) {
      const label = add(labels, 'span', change.subjectText);
      label.className = 'change-badge';
      label.dataset.tone = change.subject === '母体变化' ? 'identity'
        : change.subject === '下级变化' ? 'structure' : 'source';
    }
    const categoryText = change.group && change.group !== change.type
      ? `${change.group} · ${change.type}` : change.type;
    add(labels, 'span', categoryText).className = 'change-action-type';
    const stateBadge = add(labels, 'span', change.reviewState);
    stateBadge.className = 'change-badge';
    stateBadge.dataset.tone = change.reviewState === '已归类' ? 'merge'
      : change.reviewState === '待核' ? 'uncertain' : 'source';
    if (change.source !== '数据库原字段' || change.reviewState === '待核') {
      const source = add(labels, 'span', change.source);
      source.className = 'change-badge';
      source.dataset.tone = 'source';
    }
    add(summary, 'span', change.description).className = 'change-record-title';
    if (change.reason) add(entry, 'p', change.reason);
    for (const ref of change.refs) {
      const row = rowsByRef.get(ref);
      if (!row) continue;
      if (row.isRelation) {
        const judgment = row.actions.length
          ? `${row.reviewOverride ? '补充复核' : '模型判断'}：${row.actions.map(changeCategory).join('、')}`
          : row.modelReview === 'failed' ? '模型调用或校验失败' : '尚未经过模型复核';
        add(entry, 'p', `${row.title} · 数据库原字段：${row.originalType} · ${judgment}`);
        if (row.time && row.time !== change.time) add(entry, 'p', `两端纪年：${row.time}`);
        for (const note of row.notes) add(entry, 'p', note);
      } else if (change.source === '数据库原字段') {
        add(entry, 'p', `${row.title} · 数据库原字段：${row.originalType} · 尚未经过模型复核`);
      }
      for (const response of row.modelResponses || []) {
        for (const action of response.actions) {
          const parties = action.participants.map(participant => {
            const state = participant.continues == null ? '' : participant.continues ? '，存续' : '，终止';
            return `${participant.name}（${participant.role}${state}）`;
          }).join('、');
          add(entry, 'p', [`第 ${response.attempt} 次模型回复 ${changeCategory(action)}`, action.time, parties, action.reason]
            .filter(Boolean).join(' · '));
        }
      }
    }
    for (const issue of new Set(change.issues.map(({ label, detail }) => detail ? `${label} · ${detail}` : label))) {
      add(entry, 'p', issue);
    }
    for (const quote of change.quotes) {
      add(entry, 'blockquote', quote.text);
      if (quote.source) add(entry, 'p', quote.source);
    }
  }
  const empty = add(content, 'p', '没有符合筛选条件的记录');
  empty.hidden = true;
  const applyFilters = () => {
    let visible = 0;
    for (const { change, entry } of items) {
      entry.hidden = Boolean(
        (groupFilter.value && change.group !== groupFilter.value)
        || (categoryFilter.value && change.type !== categoryFilter.value)
        || (stateFilter.value && change.reviewState !== stateFilter.value)
      );
      if (!entry.hidden) visible += 1;
    }
    empty.hidden = visible > 0;
  };
  groupFilter.addEventListener('change', () => {
    populateSelect(categoryFilter, availableSubtypesForGroup(changes, groupFilter.value));
    applyFilters();
  });
  categoryFilter.addEventListener('change', applyFilters);
  stateFilter.addEventListener('change', applyFilters);
  if (evolutionRelations.length) {
    const reviewedRelations = evolutionRelations.filter(row => row.modelReview === 'available').length;
    add(content, 'p', `前后演变关系有模型结果 ${reviewedRelations} / ${evolutionRelations.length} 条。`);
  }
  if (pendingTimepoints) {
    add(content, 'p', `其中 ${pendingTimepoints} 条时间点记录暂按数据库原字段展示，待批量模型复核。`);
  }
}
