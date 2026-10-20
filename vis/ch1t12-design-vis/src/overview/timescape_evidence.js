// Pure HTML adapters for the existing entity/relation detail API contracts.
// Relation sources carry originalText; their other section fields may be clipped.
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

const SECTIONS = [
  ['text', '释义'], ['origin', '职源与沿革'], ['duty', '职掌'],
  ['rank', '品位'], ['composition', '编制'], ['aliases', '简称与别名'],
  ['children', '下级机构'], ['office', '衙署'],
];
const hasText = (value) => value != null && String(value).trim() !== '';
const pageLabel = (page) => hasText(page) ? `第 ${escape(page)} 页` : '页码未标';

function dictionaryBody(entry) {
  // Do not replace the complete source with the API's abbreviated section fields.
  if (hasText(entry.originalText)) return `<blockquote>${escape(entry.originalText)}</blockquote>`;
  const sections = SECTIONS.filter(([key]) => hasText(entry[key]) && !entry.mergedSections?.[key]);
  const body = sections.map(([key, label]) => {
    const mergedLabels = SECTIONS.filter(([other]) => entry.mergedSections?.[other]?.with === key).map(([, name]) => name);
    return `<h3>${[label, ...mergedLabels].join('、')}</h3><blockquote>${escape(entry[key])}</blockquote>`;
  }).join('');
  const extras = (entry.extraSections || []).filter((pair) => Array.isArray(pair) && hasText(pair[1]))
    .map(([label, text]) => `<h3>${escape(label)}</h3><blockquote>${escape(text)}</blockquote>`).join('');
  return body + extras || '<p class="ov-muted">此来源没有返回可读取的完整原文。</p>';
}

function collectDictionarySources(results, { relationIds = null, entityIds = null } = {}) {
  const entries = new Map();
  const unmatched = new Map();
  function add(entry, fallbackTitle, role, record = null) {
    const title = String(entry.title || fallbackTitle || '未题名词条');
    const page = entry.page ?? record?.sourcePage ?? '';
    // IDs in different API tables cannot identify the same dictionary entry.
    const key = JSON.stringify([title, String(page)]);
    let group = entries.get(key);
    if (!group) {
      group = { title, page, entry: { ...entry, title, page }, roles: new Set(), decisions: new Set() };
      entries.set(key, group);
    } else {
      const complete = hasText(entry.originalText) ? entry.originalText : group.entry.originalText;
      group.entry = { ...group.entry, ...Object.fromEntries(Object.entries(entry).filter(([, value]) => hasText(value))) };
      if (hasText(complete)) group.entry.originalText = complete;
    }
    group.roles.add(role);
    if (hasText(record?.decision)) group.decisions.add(record.decision);
  }
  function addRecords(records, role) {
    for (const record of records || []) {
      if (record.entries?.length) record.entries.forEach((entry) => add(entry, record.sourceEntry, role, record));
      else {
        const key = JSON.stringify([record.sourceEntry, record.sourcePage, record.decision]);
        unmatched.set(key, { ...record, role });
      }
    }
  }
  for (const data of results || []) {
    if (!data) continue;
    for (const [title, entry] of Object.entries(data.dictionary || {})) if (entry) add(entry, title, '对象词条');
    for (const [id, records] of Object.entries(data.entityDictionarySources || {})) {
      if (entityIds && !entityIds.has(String(id))) continue;
      addRecords(records, '实体来源');
    }
    for (const [id, records] of Object.entries(data.relationshipSources || {})) {
      if (relationIds && !relationIds.has(String(id))) continue;
      addRecords(records, '关系来源');
    }
  }
  return { entries: [...entries.values()], unmatched: [...unmatched.values()] };
}

function renderSources(sources) {
  const entries = sources.entries.map(({ title, page, entry, roles, decisions }) =>
    `<details class="ov-source"><summary>《宋代官制辞典》“${escape(title)}” · ${pageLabel(page)} · ${[...roles].join('、')}</summary>${dictionaryBody(entry)}${decisions.size ? `<p class="ov-field-label">来源关联依据</p>${[...decisions].map((text) => `<p>${escape(text)}</p>`).join('')}` : ''}</details>`).join('');
  const unmatched = sources.unmatched.map((record) =>
    `<details class="ov-source"><summary>${escape(record.role)}：${escape(record.sourceEntry || '未题名来源')} · ${pageLabel(record.sourcePage)}</summary><p class="ov-muted">构建记录标注了此来源，但尚未匹配到可读取的完整辞典词条原文。</p>${hasText(record.decision) ? `<p>${escape(record.decision)}</p>` : ''}</details>`).join('');
  return entries + unmatched || '<p class="ov-muted">此记录暂未关联到可读取的词条原文。</p>';
}

/** Accept one entity or relation detail response and preserve its real sources. */
export function renderDictionaryHtml(data = {}) {
  return renderSources(collectDictionarySources([data]));
}

/**
 * results: entity/relation detail responses (not Promise.allSettled wrappers).
 * event: { timepointIds, relationIds, entityIds?, quotation? }.
 * Only citations and target quotations matching this event's T/R IDs are shown.
 * Callers must fetch entity details as well as relation details to obtain citations.
 */
export function renderEvidenceHtml(results = [], event = {}) {
  const timepointIds = new Set((event.timepointIds || []).map(String));
  const relationIds = new Set((event.relationIds || []).map(String));
  const entityIds = event.entityIds?.length ? new Set(event.entityIds.map(String)) : null;
  const keys = new Set([...timepointIds].map((id) => `T${id}`).concat([...relationIds].map((id) => `R${id}`)));
  const citations = new Map();
  const quotations = new Map();
  for (const data of results || []) {
    if (!data) continue;
    for (const [key, rows] of Object.entries(data.citations || {})) {
      if (!keys.has(key)) continue;
      for (const citation of rows || []) {
        const id = JSON.stringify([citation.citation || '', citation.quotation || '', citation.note || '']);
        const previous = citations.get(id);
        citations.set(id, { ...citation, conflict_flag: Boolean(previous?.conflict_flag || citation.conflict_flag) });
      }
    }
    for (const [id, quotation] of Object.entries(data.timepointQuotations || {})) {
      if (timepointIds.has(id) && hasText(quotation)) quotations.set(`T${id}`, quotation);
    }
    for (const [id, quotation] of Object.entries(data.relationQuotations || {})) {
      if (relationIds.has(id) && hasText(quotation)) quotations.set(`R${id}`, quotation);
    }
  }
  const cited = [...citations.values()].map((citation) =>
    `<div class="ov-source">${hasText(citation.quotation) ? `<blockquote>${escape(citation.quotation)}</blockquote>` : ''}${hasText(citation.citation) ? `<cite>${escape(citation.citation)}</cite>` : ''}${hasText(citation.note) ? `<p class="ov-muted">${escape(citation.note)}</p>` : ''}${citation.conflict_flag ? '<p class="ov-muted">此引文已有冲突标记，需结合原文核对。</p>' : ''}</div>`).join('');
  const seenQuotations = new Set([...citations.values()].map((citation) => citation.quotation));
  const uncited = [...quotations.values()].filter((text) => {
    if (seenQuotations.has(text)) return false;
    seenQuotations.add(text);
    return true;
  }).map((text) => `<div class="ov-source"><blockquote>${escape(text)}</blockquote><p class="ov-muted">记录中的原始引文。</p></div>`).join('');
  const evidence = cited + uncited || (hasText(event.quotation)
    ? `<blockquote>${escape(event.quotation)}</blockquote>`
    : '<p class="ov-muted">未读取到该事件的引文；请进入详细演变核对。</p>');
  const sources = collectDictionarySources(results, { relationIds, entityIds });
  return `<h3>事件引文与出处</h3>${evidence}<h3>来源词条原文</h3>${renderSources(sources)}`;
}
