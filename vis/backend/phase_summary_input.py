"""Deterministic, compact event outline for one phase-summary model request.

This is not evidence validation. Excerpts are contiguous source text selected by
lexical overlap; the complete original stays in the phase-evidence endpoint.
"""
import math
import re
from collections import Counter, defaultdict

EVENT_FIELDS = ['evidenceIds', 'entityIds', 'event', 'eventType', 'lifecycleEffect', 'time']


def _variants(record):
    """展开证据记录中的多表征变体列表（无 `representations` 字段时退回单元素列表 `[record]`）。

    Args:
        record: 阶段证据包中的单条证据记录字典。

    Returns:
        表征记录字典列表。
    """
    if not isinstance(record, dict):
        return []
    return record.get('representations', [record])


def _raw_time(record):
    """从时间点或关系证据记录中提取可读原始纪年字符串。

    Args:
        record: 单条证据或表征字典。

    Returns:
        原始纪年字符串；缺失时返回空字符串。
    """
    value = record.get('time') or record.get('raw_time')
    if isinstance(value, str):
        return value
    for field in ('sourceTime', 'targetTime'):
        value = record.get(field)
        if isinstance(value, str):
            return value
        if isinstance(value, dict) and value.get('raw_time'):
            return value['raw_time']
    return ''


def _lexical_excerpt(text, query, limit=100):
    """从辞典词条原文中按双字词与数字词法重合度截取一段连续逐字摘录（绝不改写或拼接不相邻片段）。

    Args:
        text: 辞典词条完整原文。
        query: 当前机构候选事件组成的检索词串。
        limit: 单段逐字摘录最大字符数（默认 100）。

    Returns:
        连续逐字原文片段字符串；输入为空时返回 None。
    """
    if not isinstance(text, str) or not text.strip():
        return None
    chunks = list(re.finditer(r'[^。；！？\n]+[。；！？]?|\n', text))
    tokens = {query[i:i + 2] for i in range(len(query) - 1)
              if re.fullmatch(r'[\u3400-\u9fff]{2}', query[i:i + 2])}
    tokens.update(re.findall(r'\d+', query))
    candidates = []
    for match in chunks:
        sentence = match.group()
        if not sentence.strip():
            continue
        score = sum(len(token) for token in tokens if token in sentence)
        start = match.start()
        if len(sentence) > limit:
            # Centre a bounded contiguous span near a lexical hit, not at a fixed entity/date.
            hits = [sentence.find(token) for token in tokens if token in sentence]
            offset = max(0, min(hits, default=0) - 20)
            start += min(offset, max(0, len(sentence) - limit))
        end = min(match.end(), start + limit)
        candidates.append((score, -start, start, end))
    if not candidates:
        return None
    score, _, start, end = max(candidates)
    return {'text': text[start:end], 'start': start, 'end': end,
            'isExcerpt': True, 'selection': 'lexical' if score else 'fallback_start'}


def build_summary_input(package):
    """将完整阶段证据包浓缩为单次大模型阶段划分所需的紧凑确定性输入（含窗口内候选分界、关联证据、实体概览与辞典逐字摘录）。

    Args:
        package: `build_phase_evidence_package` 生成的阶段证据包。

    Returns:
        供大模型读取并附带 `providedEvidenceIds` 核验范围的紧凑字典。
    """
    records = package.get('records', {})
    source_entities = package.get('entities', {})
    roots = set(package.get('root', {}).get('entityIds', []))
    owners = defaultdict(set)
    for entity_id, entity in source_entities.items():
        for point_id in entity.get('timepointIds', []):
            owners[point_id].add(entity_id)
    windows = package.get('windowBoundaries', [])
    bounds = {item['id']: item['moment'] for item in windows}
    lo, hi = bounds.get('window-start'), bounds.get('window-end')
    used_entities, provided = set(), set()
    output, outside, missing = [], 0, 0
    for boundary in package.get('boundaries', []):
        moment = boundary.get('moment')
        if (not isinstance(moment, (int, float)) or isinstance(moment, bool) or not math.isfinite(moment)
                or lo is None or hi is None or moment < lo or moment > hi):
            outside += 1
            continue
        groups = {}
        excerpt_options = []
        evidence_ids = []
        for evidence_id in boundary.get('evidenceIds', []):
            if evidence_id not in records:
                missing += 1
                continue
            evidence_ids.append(evidence_id)
            provided.add(evidence_id)
            variants = _variants(records[evidence_id])
            entity_ids = set(owners[evidence_id])
            for variant in variants:
                for field in ('entity_id', 'entityId', 'source', 'target'):
                    value = variant.get(field)
                    if isinstance(value, (str, int)) and not isinstance(value, bool):
                        entity_ids.add(str(value) if str(value).startswith('E') else 'E' + str(value))
            used_entities.update(entity_ids)
            # Preserve conflicting representations, deduplicating only identical event fields.
            for variant in variants:
                event = variant.get('event') or variant.get('note') or ''
                event_type = variant.get('event_type') or variant.get('type') or variant.get('relationType') or variant.get('kind') or ''
                if not event and variant.get('relationType'):
                    event = ' '.join(str(variant.get(k) or '') for k in ('sourceTitle', 'relationType', 'targetTitle')).strip()
                effect = variant.get('lifecycle_effect') or variant.get('effect') or ''
                time = _raw_time(variant)
                signature = (tuple(sorted(entity_ids)), str(event), str(event_type), str(effect), time)
                groups.setdefault(signature, set()).add(evidence_id)
                query = str(event) + time
                texts = [(evidence_id, variant.get('quotation'))]
                for citation_id in variant.get('citationIds', []):
                    for citation in _variants(records.get(citation_id)):
                        texts.append((citation_id, citation.get('quotation')))
                for source_id, text in texts:
                    excerpt = _lexical_excerpt(text, query)
                    if excerpt:
                        relevance = sum(query[i:i + 2] in excerpt['text'] for i in range(max(0, len(query) - 1)))
                        excerpt_options.append((relevance, evidence_id, source_id, excerpt))
        excerpts, seen_text = [], set()
        max_excerpts = 2 if len(groups) > 3 else 1
        # At most two distinct original snippets per boundary; all structured events remain.
        for _, evidence_id, source_id, excerpt in sorted(excerpt_options, key=lambda x: (-x[0], x[1], x[2], x[3]['start'])):
            if excerpt['text'] in seen_text:
                continue
            seen_text.add(excerpt['text'])
            provided.add(source_id)
            excerpts.append([evidence_id, source_id, excerpt['text']])
            if len(excerpts) == max_excerpts:
                break
        events = [[sorted(ids), list(key[0]), *key[1:]] for key, ids in groups.items()]
        output.append({'id': boundary['id'], 'moment': moment, 'uncertain': bool(boundary.get('uncertain')),
                       'evidenceIds': sorted(set(evidence_ids)), 'events': events, 'excerpts': excerpts})
    entities = {}
    for entity_id in sorted(used_entities | roots):
        entity = source_entities.get(entity_id, {})
        role = 'root' if entity_id in roots else entity.get('scopeRole', 'unknown')
        if role == 'descendant':
            role = 'subordinate'
        if entity.get('type') == '官职':
            role = 'official'
        entities[entity_id] = {'title': entity.get('title', ''), 'scopeRole': role}
    diagnostics = Counter(item.get('code', 'unknown') for item in package.get('diagnostics', []))
    return {'root': package.get('root', {}), 'windowBoundaries': windows, 'entities': entities,
            'eventFields': EVENT_FIELDS, 'excerptFields': ['evidenceId', 'sourceRecordId', 'text'],
            'excerptPolicy': {'isExcerpt': True, 'notFullQuotation': True, 'selection': 'lexical_overlap_or_source_start', 'maxChars': 100},
            'boundaries': output, 'providedEvidenceIds': sorted(provided),
            'diagnostics': {'counts': dict(diagnostics), 'unplacedEvidenceCount': len(package.get('unplacedEvidenceIds', [])),
                            'outsideWindowBoundaryCount': outside, 'missingCandidateRecordCount': missing},
            'inputDisclosure': '这是程序整理的事件提纲，不是模型核验结果。events每行按eventFields排列，excerpts按excerptFields排列；保留窗口内全部候选事件。原文仅给少量连续摘句，按词面相关性选择，未作语义核验；excerpt不是完整引文或全文。未定年记录仅计数，不补造年份。官职记录、下属与外部相关对象须区分，不能把所有变化都归因当前机构。完整原文与关系可在phase-evidence回溯；只需据此选阶段起点、命名、简述，不做逐条核验。'}
