import { t, label as localizeLabel } from "../text/dict.js";
import {
  CHANGE_EVENT_LABELS,
  CHANGE_GROUP_ORDER,
  CHANGE_RELATION_TYPES,
  REVIEW_STATES,
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
} from '../../../shared/change_taxonomy.js';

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

function splitDbChangeTypes(rawChangeType = '') {
  return String(rawChangeType || '')
    .split(/[、，,;；]/)
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * 以正式库 `change_type` / `change_review_status` 为类别权威源；
 * `batch_change_judgments.json` 仅作为可选的判定理由、涉及机构与疑点文本附注。
 */
function resolveAuthoritativeActions({ dbChangeType, dbReviewStatus, modelActions = [], fallbackParticipants = [] }) {
  const tokens = splitDbChangeTypes(dbChangeType);
  const reviewStatus = String(dbReviewStatus || '').trim();
  const hasDbNonChange = reviewStatus === '非变化'
    || (tokens.length > 0 && tokens.every(token => normalizeChangeType(token).group === '非变化'));
  if (hasDbNonChange) {
    const matched = modelActions.find(action => normalizeChangeType(action.type).group === '非变化');
    return {
      dbAuthoritative: true,
      actions: [{
        type: '非变化',
        participants: matched?.participants?.length ? matched.participants : fallbackParticipants,
        reason: matched?.reason || '',
        uncertain: matched?.uncertain || null,
        participantDetails: matched?.participantDetails || [],
        quotes: matched?.quotes || [],
        fromDatabase: true,
        hasModelNote: Boolean(matched),
      }],
    };
  }

  const specificTokens = tokens.filter(token => token !== '未细分' && token !== '未判定');
  if (!specificTokens.length) {
    return { dbAuthoritative: false, actions: modelActions };
  }

  const used = new Set();
  const actions = specificTokens.map(token => {
    const norm = normalizeChangeType(token);
    let idx = modelActions.findIndex((action, i) => !used.has(i) && normalizeChangeType(action.type).type === norm.type);
    if (idx < 0 && norm.coarse) {
      idx = modelActions.findIndex((action, i) => !used.has(i) && normalizeChangeType(action.type).group === norm.group);
    }
    if (idx >= 0) {
      used.add(idx);
      const matched = modelActions[idx];
      return {
        ...matched,
        type: norm.type,
        participants: matched.participants?.length ? matched.participants : fallbackParticipants,
        fromDatabase: true,
        hasModelNote: true,
      };
    }
    return {
      type: norm.type,
      participants: fallbackParticipants,
      reason: '',
      uncertain: null,
      participantDetails: [],
      quotes: [],
      fromDatabase: true,
      hasModelNote: false,
    };
  });
  return { dbAuthoritative: true, actions };
}

/** 识别清单与画布分别读取原始数据。显示区间和绘图支持情况不决定变化是否进入清单。 */
export function recognizeInstitutionChanges(data, batch = {}) {
  const orgs = data.allOrgs || data.orgs || [];
  const timepoints = new Map();
  const rows = new Map();
  for (const org of orgs) {
    for (const event of [...org.events || [], ...org.undatedEvents || [], ...org.outsideRangeEvents || []]) {
      timepoints.set(Number(event.id), event);
      const dbChangeGroup = String(event.changeGroup ?? event.change_group ?? '').trim();
      const dbChangeType = String(event.changeType ?? event.change_type ?? '').trim();
      const dbReviewStatus = String(event.changeReviewStatus ?? event.change_review_status ?? '').trim();
      const hasExplicitDbChange = Boolean(dbChangeType && dbChangeType !== '非变化' && dbReviewStatus !== '非变化');
      if (!Object.hasOwn(CHANGE_EVENT_LABELS, event.type) && !hasExplicitDbChange) continue;
      const candidate = batch.timepoints?.[event.id];
      const result = candidate && candidate.time === event.time
        && candidate.summary === event.event && candidate.kind === event.type ? candidate : null;
      const { actions, dbAuthoritative } = resolveAuthoritativeActions({
        dbChangeType,
        dbReviewStatus,
        modelActions: result?.actions || [],
        fallbackParticipants: org.title ? [org.title] : [],
      });
      const disp = actionDisposition(actions);
      const status = dbAuthoritative
        ? (REVIEW_STATES.includes(dbReviewStatus) ? dbReviewStatus : disp === false ? '非变化' : disp === null ? '待核' : '已归类')
        : (!actions.length ? '未判定' : disp === null ? '待核' : '模型建议');
      rows.set(`T${event.id}`, {
        ref: `T${event.id}`, title: org.title, time: event.time, moment: event.moment, date: event.sourceTime,
        entityIds: [Number(org.id)],
        eventType: event.type,
        dbChangeGroup,
        dbChangeType,
        dbReviewStatus,
        dbAuthoritative,
        originalType: CHANGE_EVENT_LABELS[event.type], summary: event.event,
        status,
        modelReview: result?.actions?.length ? 'available' : 'missing',
        modelCategoryConflict: Boolean(result?.modelCategoryConflict),
        modelDetailConflict: Boolean(result?.modelDetailConflict),
        modelResponses: result?.modelCategoryConflict || result?.modelDetailConflict ? result.modelResponses : [],
        actions,
        requiresVisualization: disp,
        quotes: uniqueQuotes([...modelQuotes(result?.quotes), ...databaseQuotes(event.quotes || event.citations)]),
      });
    }
  }

  const batchRelations = new Map((batch.relations || []).map(row => [Number(row.id), row]));
  for (const evidence of Object.values(data.relationEvidence || {})) {
    const id = Number(evidence.id);
    const sourcePoint = evidence.sourcePoint || {};
    const targetPoint = evidence.targetPoint || {};
    const candidate = batchRelations.get(id);
    const model = candidate && (candidate.relationType || '前后演变') === evidence.relationType
      && candidate.source === Number(evidence.source) && candidate.target === Number(evidence.target)
      && candidate.sourcePoint === Number(evidence.subjectTimepointId) && candidate.targetPoint === Number(evidence.objectTimepointId)
      && candidate.sourceTime === sourcePoint.time && candidate.targetTime === targetPoint.time ? candidate : null;
    const dbChangeGroup = String(evidence.changeGroup ?? evidence.change_group ?? '').trim();
    const dbChangeType = String(evidence.changeType ?? evidence.change_type ?? '').trim();
    const dbReviewStatus = String(evidence.changeReviewStatus ?? evidence.change_review_status ?? '').trim();
    const hasExplicitDbChange = dbReviewStatus !== '非变化' && splitDbChangeTypes(dbChangeType).some(token => {
      const { group } = normalizeChangeType(token);
      return group !== '非变化' && group !== '待核';
    });
    if (!model && !hasExplicitDbChange && !CHANGE_RELATION_TYPES.has(evidence.relationType)) continue;
    const participants = [evidence.sourceTitle, evidence.targetTitle].filter(Boolean);
    const { actions, dbAuthoritative } = resolveAuthoritativeActions({
      dbChangeType,
      dbReviewStatus,
      modelActions: model?.actions || [],
      fallbackParticipants: participants,
    });
    const batchDisposition = actionDisposition(actions);
    const status = dbAuthoritative
      ? (REVIEW_STATES.includes(dbReviewStatus) ? dbReviewStatus : batchDisposition === false ? '非变化' : batchDisposition === null ? '待核' : '已归类')
      : (actions.length && batchDisposition !== null ? '模型建议' : model ? '待核' : '未判定');
    const time = [...new Set([sourcePoint.time, targetPoint.time].filter(Boolean))].join(' → ');
    const date = targetPoint.time ? evidence.targetTime : evidence.sourceTime;
    const endpointTimepointIds = [Number(evidence.subjectTimepointId), Number(evidence.objectTimepointId)].filter(Number.isFinite);
    rows.set(`R${id}`, {
      ref: `R${id}`, title: participants.join(' → '), time,
      timelineTime: targetPoint.time || sourcePoint.time,
      date, isRelation: true,
      relationType: evidence.relationType,
      relationSubtype: evidence.relationSubtype || '',
      dbChangeGroup,
      dbChangeType,
      dbReviewStatus,
      dbAuthoritative,
      endpointTimepointIds,
      entityIds: [Number(evidence.source), Number(evidence.target)],
      moment: targetPoint.time
        ? timepoints.get(Number(evidence.objectTimepointId))?.moment ?? date?.year_start
        : timepoints.get(Number(evidence.subjectTimepointId))?.moment ?? date?.year_start,
      status, originalType: [evidence.relationType, evidence.relationSubtype].filter(Boolean).join(' · '),
      modelReview: model?.actions?.length ? 'available' : 'missing',
      modelCategoryConflict: Boolean(model?.modelCategoryConflict),
      modelDetailConflict: Boolean(model?.modelDetailConflict),
      modelResponses: model?.modelCategoryConflict || model?.modelDetailConflict ? model.modelResponses : [],
      requiresVisualization: batchDisposition,
      actions,
      notes: model?.flags ? [...model.flags] : [],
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

function isOrgDetailRole(role = '') {
  return /(所属机构|原属机构|接收机构|统辖机构|改隶机构|原隶机构|新隶机构|母体|机构之一|的机构|新上级|原上级|机构$)/.test(role);
}

function isPositionDetailRole(role = '') {
  return !isOrgDetailRole(role) && /(职位|属官|差遣官|官名|监官|僚佐|长官|兼领官|官职)/.test(role);
}

function changeDescription(type, participants, details, fallback, summary = '') {
  const list = Array.isArray(participants) ? participants.filter(Boolean) : [];
  const dets = Array.isArray(details) ? details.filter(d => d?.name) : [];
  const namesOf = pred => [...new Set(dets.filter(d => pred(d.role || '', d)).map(d => d.name))];

  if (type === '罢废' && list.length) return `${list.join('、')}罢废`;
  if (['始置', '复置', '名存实废', '职掌扩大', '职掌收窄'].includes(type) && list.length === 1) {
    return `${list[0]}${type}`;
  }

  if (['增置职位', '省罢职位', '裁撤职位'].includes(type)) {
    const verb = type === '增置职位' ? '增置' : '省罢';
    const orgs = namesOf(isOrgDetailRole);
    const positions = namesOf(isPositionDetailRole);
    if (orgs.length && positions.length) return `${orgs.join('、')}${verb}${positions.join('、')}`;
    if (positions.length && !orgs.length) return `${verb}${positions.join('、')}`;
    if (summary) {
      const host = orgs[0] || list[0] || '';
      return host && !summary.includes(host) ? `${host}：${summary}` : summary;
    }
    if (!dets.length && list.length === 2) return `${list[0]}${verb}${list[1]}`;
  }

  if (type === '员额增减') {
    const orgs = namesOf(isOrgDetailRole);
    const positions = namesOf(isPositionDetailRole);
    if (summary) {
      const host = orgs[0] || list[0] || '';
      return host && !summary.includes(host) ? `${host}：${summary}` : summary;
    }
    if (orgs.length && positions.length) return `${orgs.join('、')}${positions.join('、')}员额变动`;
    if (positions.length) return `${positions.join('、')}员额变动`;
  }

  if (type === '改名' || type === '更名') {
    const oldNames = namesOf(role => /原称|原名|改名前|更名前|旧名|旧称/.test(role));
    const newNames = namesOf(role => /改称|新名|新称|改名后|更名后/.test(role));
    if (oldNames.length && newNames.length) return `${oldNames.join('、')}改称${newNames.join('、')}`;
    if (list.length === 2) return `${list[0]}改称${list[1]}`;
  }

  if (['并入既有机构', '部分并入', '归并'].includes(type)) {
    const verb = type === '部分并入' ? '部分并入' : '并入';
    const incoming = namesOf(role => /并入方|并出方|被并|合并来源|合并前|送出方/.test(role));
    const target = namesOf(role => /接收|并入后|存续/.test(role) && !/并入方|并出方|合并来源/.test(role));
    if (incoming.length && target.length) return `${incoming.join('、')}${verb}${target.join('、')}`;
    if (list.length === 2) return `${list[0]}${verb}${list[1]}`;
  }

  if (type === '改置') {
    const oldOrgs = namesOf(role => /被改置|原机构|改置前/.test(role));
    const newOrgs = namesOf(role => /改置后|新机构/.test(role));
    if (oldOrgs.length && newOrgs.length) return `${oldOrgs.join('、')}改置为${newOrgs.join('、')}`;
    if (list.length === 2) return `${list[0]}改置为${list[1]}`;
  }

  if (type === '改隶') {
    const subject = namesOf(role => /改隶机构|被改隶|隶属变更/.test(role));
    const newParents = namesOf(role => /新隶|新上级|新统辖/.test(role));
    if (subject.length && newParents.length) return `${subject.join('、')}改隶${newParents.join('、')}`;
    if (!dets.length && list.length === 2) return `${list[0]}改隶${list[1]}`;
  }

  if (type === '划为下属') {
    const child = namesOf(role => /被划归|下属/.test(role));
    const parent = namesOf(role => /上级|统辖|接收/.test(role) && !/被划归/.test(role));
    if (child.length && parent.length) return `${child.join('、')}划归${parent.join('、')}`;
    if (list.length === 2) return `${list[0]}划归${list[1]}`;
  }

  if (type === '转为独立') {
    const child = namesOf(role => /转为独立|独立/.test(role));
    const oldParent = namesOf(role => /原上级|母体/.test(role));
    if (child.length) return `${child.join('、')}${oldParent.length ? `由${oldParent.join('、')}` : ''}转为独立`;
  }

  if (['职事转入', '职事转出'].includes(type)) {
    const sender = namesOf(role => /移出|转出|送出/.test(role));
    const receiver = namesOf(role => /承接|接收|转入/.test(role) && !/移出|转出/.test(role));
    if (sender.length && receiver.length) return `${sender.join('、')}将职事移交${receiver.join('、')}`;
    if (!dets.length && list.length === 2) return `${list[0]}将职事移交${list[1]}`;
  }

  const parent = dets.find(({ role }) => /^(母体|分出方|分拆母体|拆分前母体|被分机构)/.test(role || ''));
  if (parent && ['分出独立机构', '分设下属机构', '分拆', '整体拆分为新机构'].includes(type)) {
    const others = list.filter(name => name !== parent.name);
    if (others.length) {
      const verb = type === '分设下属机构' ? '下设' : type === '分出独立机构' ? '分出' : '分为';
      return `${parent.name}${verb}${others.join('、')}`;
    }
  }
  if (type === '合成新机构' && dets.length) {
    const incoming = dets.filter(({ role }) => /合并来源|合并前|送出方/.test(role || ''));
    const result = dets.find(({ role }) => /合并结果|合并形成|新合成|合成的接收建制/.test(role || ''));
    if (incoming.length && result) return `${incoming.map(({ name }) => name).join('、')}合为${result.name.replace(/^合并后的/, '')}`;
  }
  if (summary && list.length) {
    const host = namesOf(isOrgDetailRole)[0] || list[0];
    return host && !summary.includes(host) ? `${host}：${summary}` : summary;
  }
  return list.join('、') || fallback;
}

function subjectLabel(row, action, type, root, lowerNames) {
  const names = action.participants || [];
  const rootRole = action.participantDetails?.find(participant => participant.name === root.title)?.role || '';
  const isStaffing = /员额|职位|编制|兼领/.test(type);
  const rootActs = names.includes(root.title) && (
    isStaffing || (type === '改隶' ? names[0] === root.title
      : !/所属机构|存续的母体|接收方|仍分/.test(rootRole))
  );
  if (rootActs || (!names.length && row.entityIds.includes(Number(root.id)))) return '本机构';

  const isLower = name => lowerNames.has(name) || name.split('、').some(part => lowerNames.has(part));
  if (names.some(isLower) || isLower(row.title)) return '下属机构';
  if (!names.length && row.entityIds.length > 1) return '归属待核';
  return '关联机构';
}

function formatSubjectText(subject, participants, details, row, root) {
  if (subject !== '关联机构') return subject;
  const positionNames = new Set(
    (details || []).filter(d => isPositionDetailRole(d?.role || '')).map(d => d.name)
  );
  const filtered = (participants || []).filter(name => name && name !== root.title && !positionNames.has(name));
  const names = [...new Set(filtered.length ? filtered : (participants || []).filter(name => name && name !== root.title))];
  if (!names.length && !row.isRelation && row.title && row.title !== root.title) names.push(row.title);
  return names.length ? names.join('、') : subject;
}

function computeReviewState({ group, coarse, categoryConflict, detailConflict, issues, dbPending }) {
  if (group === '非变化') return '非变化';
  if (dbPending || group === '待核' || coarse || categoryConflict || detailConflict || issues.length > 0) return '待核';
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
    const dbPending = row.dbReviewStatus === '待核';
    if (!row.actions.length) {
      if (row.isRelation) {
        const canonical = normalizeRelationType(row.relationType, row.relationSubtype);
        const direct = !canonical.coarse;
        const participants = row.title ? row.title.split(' → ').filter(Boolean) : [];
        const subject = subjectLabel(row, { participants }, canonical.type, root, lowerNames);
        entries.push({
          time: row.timelineTime || row.time, year: calendarYear(row.date), moment: row.moment,
          group: canonical.group,
          type: canonical.type,
          coarse: canonical.coarse,
          subject,
          subjectText: formatSubjectText(subject, participants, null, row, root),
          participants,
          description: row.title,
          title: row.title,
          quotes: row.quotes,
          snippets: [],
          issues: [],
          refs: new Set([row.ref]),
          source: direct ? '直接迁移' : '数据库原字段',
          reviewState: dbPending ? '待核' : direct ? '已归类' : '未判定',
        });
      } else {
        if (row.date?.time_type === 'pre_song') continue;
        const canonical = normalizeEventType(row.eventType);
        const direct = !canonical.coarse;
        const participants = row.title ? [row.title] : [];
        const subject = subjectLabel(row, { participants }, canonical.type, root, lowerNames);
        entries.push({
          time: row.time, year: calendarYear(row.date), moment: row.moment,
          group: canonical.group,
          type: canonical.type,
          coarse: canonical.coarse,
          subject,
          subjectText: formatSubjectText(subject, participants, null, row, root),
          participants,
          description: row.summary || row.title,
          title: row.title,
          quotes: row.quotes,
          snippets: [],
          issues: [],
          refs: new Set([row.ref]),
          source: direct ? '直接迁移' : '数据库原字段',
          reviewState: dbPending ? '待核' : direct ? '已归类' : '未判定',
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
        : action.quotes?.length
          ? modelQuotes(action.quotes)
          : (row.actions.length === 1 || action.fromDatabase) ? row.quotes : [];
      const snippets = quotes.map(quote => normalizedQuote(quote.text)).filter(quote => quote.length >= 12);
      const participants = action.participants || [];
      const subject = stateOnly ? '' : subjectLabel(row, action, type, root, lowerNames);
      const subjectText = stateOnly ? '' : formatSubjectText(subject, participants, action.participantDetails, row, root);
      const source = action.fromDatabase ? '数据库归类' : '模型判断';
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
        dbPending,
      });
      const groupType = type === '整体拆分为新机构' ? '分拆' : type;
      const key = !stateOnly && !row.modelCategoryConflict && Number.isFinite(row.moment)
        ? JSON.stringify([Math.floor(row.moment), groupType]) : null;
      const previous = key === null ? [] : byMomentAndType.get(key) || [];
      const rowTpIds = row.endpointTimepointIds || [];
      const same = previous.find(entry => {
        const sameMoment = Number.isFinite(entry.moment) && Math.abs(row.moment - entry.moment) < 1e-6;
        const linkedToEndpoint = (row.isRelation && rowTpIds.some(tid => entry.refs.has(`T${tid}`)))
          || (!row.isRelation && entry.endpointTimepointIds?.has(Number(row.ref.slice(1))));
        if (!sameMoment && !linkedToEndpoint) return false;
        const sameParticipants = participants.length > 0 && participants.length === entry.participants.length
          && participants.every(name => entry.participants.includes(name));
        const sameSnippet = snippets.some(quote => entry.snippets.some(other => other.includes(quote) || quote.includes(other)));
        return sameParticipants || sameSnippet;
      });
      if (same) {
        same.refs.add(row.ref);
        for (const tid of rowTpIds) same.endpointTimepointIds.add(tid);
        same.quotes = uniqueQuotes([...same.quotes, ...quotes]);
        same.issues.push(...issues);
        if (!same.reason && action.reason) same.reason = action.reason;
        if (same.type === '分拆' && type === '整体拆分为新机构') {
          same.type = type;
          same.coarse = false;
          same.issues = same.issues.filter(item => item.label !== '类别待核' && item.label !== '类别待细分');
        }
        same.dbPending ||= dbPending;
        same.categoryConflict ||= row.modelCategoryConflict;
        same.detailConflict ||= row.modelDetailConflict;
        same.reviewState = computeReviewState(same);
        if (same.subject === '关联机构' && subject !== same.subject) {
          Object.assign(same, { subject, subjectText, participants, title: row.title, reason: action.reason || same.reason,
            description: changeDescription(type, participants, action.participantDetails, row.title, row.summary) });
        }
        continue;
      }
      const entry = {
        time: row.timelineTime || row.time, year: calendarYear(row.date), moment: row.moment,
        group, type, coarse, subject, subjectText, participants,
        description: changeDescription(type, participants, action.participantDetails, row.title, row.summary),
        title: row.title, reason: action.reason, quotes, snippets, source,
        reviewState, dbPending,
        categoryConflict: row.modelCategoryConflict,
        detailConflict: row.modelDetailConflict,
        refs: new Set([row.ref]),
        endpointTimepointIds: new Set(rowTpIds),
        issues,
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
    decided.dbPending ||= entry.dbPending;
    decided.reviewState = computeReviewState(decided);
    decided.quotes = uniqueQuotes([...decided.quotes, ...entry.quotes]);
    return false;
  });
}

export function serializeChronologicalChanges(records, data = {}) {
  const changes = buildChronologicalChanges(data, records);
  const rowsByRef = new Map(records.map(row => [row.ref, row]));
  const evolutionRelations = records.filter(row => row.isRelation && row.relationType === '前后演变');
  const reviewedRelations = evolutionRelations.filter(row => row.modelReview === 'available').length;
  const items = changes.map((change, index) => {
    const refs = [...(change.refs || [])];
    const timepointIds = [];
    const relationIds = [];
    const entityIds = [];
    const rawDetails = [];
    const pushUnique = (arr, value) => {
      const n = Number(value);
      if (Number.isSafeInteger(n) && n > 0 && !arr.includes(n)) arr.push(n);
    };
    for (const ref of refs) {
      if (ref.startsWith('T')) pushUnique(timepointIds, ref.slice(1));
      else if (ref.startsWith('R')) pushUnique(relationIds, ref.slice(1));
      const row = rowsByRef.get(ref);
      if (!row) continue;
      for (const eid of row.entityIds || []) pushUnique(entityIds, eid);
      if (row.isRelation) {
        const judgment = row.dbAuthoritative && row.actions.length
          ? `数据库归类：${row.actions.map(changeCategory).join('、')}`
          : row.actions.length
            ? `模型判断：${row.actions.map(changeCategory).join('、')}`
            : '尚未经过模型复核';
        rawDetails.push(`${row.title} · 数据库原字段：${row.originalType} · ${judgment}`);
        if (row.time && row.time !== change.time) rawDetails.push(`两端纪年：${row.time}`);
        for (const note of row.notes || []) rawDetails.push(note);
      } else if (change.source === '直接迁移') {
        rawDetails.push(`${row.title} · 数据库原字段：${row.originalType} · 直接迁移`);
      } else if (change.source === '数据库归类') {
        rawDetails.push(`${row.title} · 数据库归类：${row.dbChangeType || change.type}`);
      } else if (change.source === '数据库原字段') {
        rawDetails.push(`${row.title} · 数据库原字段：${row.originalType} · 待模型细分`);
      }
      for (const response of row.modelResponses || []) {
        for (const action of response.actions || []) {
          const parties = (action.participants || []).map(participant => {
            const state = participant.continues == null ? '' : participant.continues ? '，存续' : '，终止';
            return `${participant.name}（${participant.role}${state}）`;
          }).join('、');
          rawDetails.push(
            [`第 ${response.attempt} 次模型回复 ${changeCategory(action)}`, action.time, parties, action.reason]
              .filter(Boolean).join(' · ')
          );
        }
      }
    }
    const issues = [...new Set(
      (change.issues || []).map(({ label, detail }) => (detail ? `${label} · ${detail}` : label))
    )];
    // The canvas encodes months and days as fractions of the recorded calendar year.
    const year = Number.isFinite(change.moment) ? Math.floor(change.moment) : null;
    return {
      id: `${refs.join('+') || 'item'}#${index}`,
      refs,
      timepointIds,
      relationIds,
      entityIds,
      year,
      yearText: change.year || '',
      time: change.time || '',
      moment: Number.isFinite(change.moment) ? change.moment : null,
      group: change.group || '',
      type: change.type || '',
      coarse: Boolean(change.coarse),
      subject: change.subject || '',
      subjectText: change.subjectText || '',
      participants: [...(change.participants || [])],
      description: change.description || change.title || '',
      title: change.title || '',
      reason: change.reason || '',
      source: change.source || '',
      reviewState: change.reviewState || '',
      categoryConflict: Boolean(change.categoryConflict),
      detailConflict: Boolean(change.detailConflict),
      issues,
      rawDetails,
      quotes: (change.quotes || []).map(q => ({ text: q.text || '', source: q.source || '' })),
    };
  });
  return {
    items,
    reviewedRelations,
    totalEvolutionRelations: evolutionRelations.length,
  };
}

export function showInstitutionChanges(records, data = {}, { embedded = false } = {}) {
  const panel = document.getElementById('relation-judgments');
  if (embedded) {
    if (panel) panel.hidden = true;
    return serializeChronologicalChanges(records, data);
  }
  if (!panel) return serializeChronologicalChanges(records, data);
  const changes = buildChronologicalChanges(data, records);
  const rowsByRef = new Map(records.map(row => [row.ref, row]));
  const evolutionRelations = records.filter(row => row.isRelation && row.relationType === '前后演变');
  const directMigratedCount = changes.filter(change => change.source === '直接迁移').length;
  const unresolvedCount = changes.filter(change => change.reviewState === '未判定').length;
  panel.hidden = !changes.length;
  if (panel.hidden) return;
  panel.querySelector('summary').textContent = t('evolution.change.heading');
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
    t("evolution.change.count", { count: changes.length }),
    t("evolution.change.classifiedCount", { count: counts.已归类 }),
    t("evolution.change.reviewCount", { count: counts.待核 }),
    t("evolution.change.unclassifiedCount", { count: counts.未判定 }),
  ];
  if (counts.非变化) summaryParts.push(t("evolution.change.nonChangeCount", { count: counts.非变化 }));
  const summaryBar = add(content, 'p', summaryParts.join(' · '));
  summaryBar.className = 'change-record-summary';

  const filters = add(content, 'div', '');
  filters.className = 'change-record-filters';
  const filter = (label, values) => {
    const field = add(filters, 'label', label);
    const select = add(field, 'select', '');
    add(select, 'option', t("evolution.change.all")).value = '';
    for (const value of values) {
      add(select, 'option', localizeLabel(value)).value = value;
    }
    return select;
  };
  const groupSet = new Set(changes.map(change => change.group));
  const orderedGroups = [
    ...CHANGE_GROUP_ORDER.filter(group => groupSet.has(group)),
    ...[...groupSet].filter(group => !CHANGE_GROUP_ORDER.includes(group)),
  ];
  const groupFilter = filter(t("evolution.change.group"), orderedGroups);
  const categoryFilter = filter(t("evolution.change.type"), [...new Set(changes.map(change => change.type))]);
  const stateSet = new Set(changes.map(change => change.reviewState));
  const stateFilter = filter(t("evolution.change.status"), REVIEW_STATES.filter(state => stateSet.has(state)));

  const list = add(content, 'div', '');
  list.className = 'change-record-list';
  const items = [];
  for (const change of changes) {
    const entry = add(list, 'details', '');
    items.push({ change, entry });
    const summary = add(entry, 'summary', '');
    const heading = add(summary, 'span', '');
    heading.className = 'change-record-heading';
    const date = add(heading, 'span', change.year || change.time || t("evolution.change.unknownTime"));
    date.className = 'change-record-date';
    const originalTime = change.year && change.time && change.time !== change.year ? change.time : '';
    if (originalTime) add(heading, 'span', originalTime).className = 'change-record-time';
    const labels = add(summary, 'span', '');
    labels.className = 'change-record-labels';
    if (change.subject) {
      const label = add(labels, 'span', change.subject === '关联机构' && change.subjectText !== change.subject
        ? change.subjectText : localizeLabel(change.subjectText));
      label.className = 'change-badge';
      label.dataset.tone = change.subject === '本机构' ? 'identity'
        : change.subject === '下属机构' ? 'structure' : 'source';
    }
    const categoryText = change.group && change.group !== change.type
      ? `${localizeLabel(change.group)} · ${localizeLabel(change.type)}` : localizeLabel(change.type);
    add(labels, 'span', categoryText).className = 'change-action-type';
    const stateBadge = add(labels, 'span', localizeLabel(change.reviewState));
    stateBadge.className = 'change-badge';
    stateBadge.dataset.tone = change.reviewState === '已归类' ? 'merge'
      : change.reviewState === '待核' ? 'uncertain' : 'source';
    if (change.source !== '数据库原字段' || change.reviewState === '待核') {
      const source = add(labels, 'span', localizeLabel(change.source));
      source.className = 'change-badge';
      source.dataset.tone = 'source';
    }
    add(summary, 'span', change.description).className = 'change-record-title';
    if (change.reason) add(entry, 'p', change.reason);
    for (const ref of change.refs) {
      const row = rowsByRef.get(ref);
      if (!row) continue;
      if (row.isRelation) {
        const judgment = row.dbAuthoritative && row.actions.length
          ? `数据库归类：${row.actions.map(changeCategory).join('、')}`
          : row.actions.length
            ? `模型判断：${row.actions.map(changeCategory).join('、')}`
            : '尚未经过模型复核';
        add(entry, 'p', `${row.title} · 数据库原字段：${row.originalType} · ${judgment}`);
        if (row.time && row.time !== change.time) add(entry, 'p', `两端纪年：${row.time}`);
        for (const note of row.notes) add(entry, 'p', note);
      } else if (change.source === '直接迁移') {
        add(entry, 'p', `${row.title} · 数据库原字段：${row.originalType} · 直接迁移`);
      } else if (change.source === '数据库归类') {
        add(entry, 'p', `${row.title} · 数据库归类：${row.dbChangeType || change.type}`);
      } else if (change.source === '数据库原字段') {
        add(entry, 'p', `${row.title} · 数据库原字段：${row.originalType} · 待模型细分`);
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
  const empty = add(content, 'p', t("evolution.change.noMatch"));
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
  groupFilter.addEventListener('change', applyFilters);
  categoryFilter.addEventListener('change', applyFilters);
  stateFilter.addEventListener('change', applyFilters);
  if (evolutionRelations.length) {
    const reviewedRelations = evolutionRelations.filter(row => row.modelReview === 'available').length;
    add(content, 'p', t("evolution.change.relationResults", { reviewed: reviewedRelations, total: evolutionRelations.length }));
  }
  if (directMigratedCount) {
    add(content, 'p', t("evolution.change.migratedCount", { count: directMigratedCount }));
  }
  if (unresolvedCount) {
    add(content, 'p', t("evolution.change.unresolvedCount", { count: unresolvedCount }));
  }
}
