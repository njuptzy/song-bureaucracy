"""Source-grounded input for phase summaries; never infers dates or historical facts."""
import hashlib
import json
import math

CHANGE_TYPES = frozenset(('establish', 'restore', 'abolish', 'rename', 'reorganize',
                          'merge', 'split', 'incorporate', 'duty_transfer',
                          'affiliation_change', 'staffing_change'))


def _canonical(value):
    """将 Python 对象序列化为禁止 NaN、键排序且无多余空白的规范化 JSON 字符串。

    Args:
        value: 待序列化的对象。

    Returns:
        确定性的紧凑 JSON 字符串。
    """
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _hash(value):
    """计算任意可 JSON 序列化对象的确定性 SHA-256 十六进制哈希值。

    Args:
        value: 待哈希的 Python 对象。

    Returns:
        64 位十六进制 SHA-256 字符串。
    """
    return hashlib.sha256(_canonical(value).encode()).hexdigest()


def phase_evidence_fingerprint(package):
    """基于单个机构沿革证据包内容计算独立于整库文件身份的确定性指纹（排除 `fingerprint` 与 `sourceVersion` 自身以便复核）。

    Args:
        package: 机构阶段分析证据包字典。

    Returns:
        64 位十六进制内容指纹字符串。
    """
    return _hash({key: value for key, value in package.items()
                  if key not in ('fingerprint', 'sourceVersion')})


def _clean(value):
    """递归剥离导出对象中的生成时间戳字段（如 `generatedAt`、`exportedAt`），保证内容指纹幂等稳定。

    Args:
        value: 任意嵌套字典、列表或标量值。

    Returns:
        移除易变时间戳键后的副本对象。
    """
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()
                if k not in ('generatedAt', 'generated_at', 'exportedAt', 'exported_at')}
    if isinstance(value, list):
        return [_clean(v) for v in value]
    return value


def build_phase_evidence_package(data, entries, *, source_version=None):
    """索引机构沿革导出数据中的全部时间点、关系与辞典引文，按确定性数值时间点归并候选阶段分界点（仅作候选分界，不冒充模型或人工定论）。

    Args:
        data: `build_institution_evolution.mjs` 输出的沿革数据字典。
        entries: 按机构 ID 索引的辞典词条列表字典。
        source_version: 可选底层数据指纹或版本标识。

    Returns:
        含 `records`、`entities`、`boundaries`、`windowBoundaries`、`diagnostics` 与 `fingerprint` 的阶段证据包。
    """
    records, entities, diagnostics, boundary_map, unplaced = {}, {}, [], {}, set()
    moments = {}

    def diagnostic(code, key, message):
        item = {'code': code, 'evidenceId': key, 'message': message}
        if item not in diagnostics:
            diagnostics.append(item)

    def put(key, payload):
        payload = _clean(payload)
        if key not in records:
            records[key] = payload
        elif records[key] != payload:
            current = records[key]
            variants = current.get('representations', [current]) if current.get('recordType') == 'representations' else [current]
            if payload not in variants:
                records[key] = {'recordType': 'representations', 'representations': variants + [payload]}
        return key

    def citations(values):
        ids = []
        for c in values or []:
            if not isinstance(c, dict):
                continue
            key = 'C' + str(c['id']) if c.get('id') is not None else 'Csha256:' + _hash(c)
            if key in records and records[key] != _clean(c):
                diagnostic('citation_id_conflict', key, '同一引用 ID 的内容不同，保留全部版本。')
            put(key, c)
            if c.get('conflict_flag'):
                diagnostic('source_conflict', key, '原始引用标有冲突，阶段总结必须保留争议。')
            ids.append(key)
        return sorted(set(ids))

    def indexed(payload):
        result = _clean(dict(payload))
        refs = citations(result.pop('citations', []) + result.pop('quotes', []))
        result['citationIds'] = refs
        return result

    def remember_moment(point_id, moment):
        if point_id is not None and isinstance(moment, (int, float)) and not isinstance(moment, bool) and math.isfinite(moment):
            moments.setdefault(str(point_id), set()).add(moment)

    def candidate(key, moment, time_info, applicability):
        if not isinstance(moment, (int, float)) or isinstance(moment, bool) or not math.isfinite(moment):
            unplaced.add(key)
            return
        number = float(moment)
        boundary = boundary_map.setdefault(number, {
            'id': 'B' + _hash(number)[:16], 'moment': number,
            'kind': 'change_candidate', 'evidenceIds': [], 'timeTypes': [],
            'uncertain': False, 'applicability': []})
        time_type = (time_info or {}).get('time_type', 'unknown')
        for field, item in [('evidenceIds', key), ('timeTypes', time_type), ('applicability', applicability)]:
            if item not in boundary[field]:
                boundary[field].append(item)
        boundary['uncertain'] |= time_type != 'exact'

    def point(p, entity_key=None, applicability='institution'):
        if p.get('id') is None:
            diagnostic('missing_timepoint_id', entity_key, '时间点缺少 ID，不能作为可追溯阶段证据。')
            return None
        key = 'T' + str(p['id'])
        put(key, indexed(p))
        if not p.get('quotation') and not p.get('citations') and not p.get('quotes'):
            diagnostic('missing_evidence', key, '时间点没有引文或引用。')
        info = p.get('sourceTime') or p
        if info.get('time_type') in ('undated', 'unresolved') or (p.get('moment') is None and not moments.get(str(p['id'])) and info.get('year_start') is None):
            unplaced.add(key)
        if p.get('event') == '占位' or p.get('displayOnly'):
            diagnostic('display_only_placeholder', key, '占位不是历史事件，不用于阶段划分。')
        elif p.get('event_type', p.get('type')) in CHANGE_TYPES:
            values = moments.get(str(p['id']), set())
            if p.get('moment') is not None:
                values = values | {p['moment']}
            if not values:
                unplaced.add(key)
                diagnostic('missing_exported_moment', key, '保留原始纪年，但共享导出器未提供数值时刻，不另行推算。')
            for moment in values:
                candidate(key, moment, info, applicability)
        return key

    for org in data.get('orgs', []):
        for field in ('events', 'undatedEvents', 'outsideRangeEvents'):
            for event in org.get(field, []):
                remember_moment(event.get('id'), event.get('moment'))
    for link in data.get('links', []):
        for side in ('source', 'target'):
            remember_moment(link.get(side + '_timepoint_id'), link.get(side + 'Moment'))
    evidence = data.get('relationEvidence', {})
    for rel in evidence.values():
        basis = rel.get('timeBasis') or {}
        remember_moment(rel.get('subjectTimepointId'), basis.get('sourceMoment'))
        remember_moment(rel.get('objectTimepointId'), basis.get('targetMoment'))

    for org in data.get('orgs', []):
        key = 'E' + str(org['id'])
        entity = _clean(dict(org))
        entity['timepointIds'] = sorted(set(filter(None, [point(p, key) for field in ('events', 'undatedEvents', 'outsideRangeEvents') for p in entity.pop(field, [])])))
        entity['dictionaryIds'] = []
        entities[key] = entity
    for official in data.get('officialDetails', {}).values():
        key = 'E' + str(official['id'])
        entity = _clean(dict(official))
        entity['scopeRole'] = 'official'
        entity['scopeNote'] = '官职实体完整记载；每条变化是否适用于当前机构，必须结合当时的编制关系核对。'
        entity['timepointIds'] = sorted(set(filter(None, [point(p, key, 'official_scope_requires_staffing_evidence') for p in entity.pop('timepoints', [])])))
        entity['dictionaryIds'] = []
        entities[key] = entity

    for rel in evidence.values():
        r = indexed(rel)
        for side in ('sourcePoint', 'targetPoint'):
            p = r.pop(side, None)
            if p:
                r[side + 'Id'] = point(p, applicability='relation_endpoint_requires_scope_check')
        put('R' + str(rel['id']), r)
        if not rel.get('quotation') and not rel.get('citations'):
            diagnostic('missing_evidence', 'R' + str(rel['id']), '关系没有独立引文或引用。')
    for link in data.get('links', []):
        key = link.get('evidenceKey') or 'R' + str(link['id'])
        put(key, indexed(link))
        if link.get('semanticKind', link.get('kind')) in CHANGE_TYPES:
            candidate(key, link.get('moment'), link.get('sourceTime'), 'relation')
        if link.get('moment') is None:
            unplaced.add(key)

    attachments = {}
    for title, documents in (entries or {}).items():
        attachments[title] = []
        for doc in documents:
            payload = {k: v for k, v in doc.items() if k != 'own'}
            key = 'D' + _hash(payload)
            put(key, payload)
            attachments[title].append({'id': key, 'own': doc.get('own')})
        if not documents:
            diagnostic('missing_dictionary_entry', None, title + '：原文接口未返回词条。')
        for entity in entities.values():
            if entity.get('title') == title:
                entity['dictionaryIds'] = sorted(set(a['id'] for a in attachments[title]))

    meta = data.get('meta', {})
    case = meta.get('case', {})
    for item in data.get('relationDisplayDiagnostics', []):
        diagnostic('relation_display', None, item)
    for b in boundary_map.values():
        for field in ('evidenceIds', 'timeTypes', 'applicability'):
            b[field].sort()
    window_boundaries = [
        {'id': key, 'moment': case.get(field), 'kind': 'display_window',
         'isHistoricalEvent': False, 'isAbolitionEvidence': False}
        for key, field in [('window-start', 'start'), ('window-end', 'end')]
        if case.get(field) is not None
    ]
    for entity in entities.values():
        if not entity.get('dictionaryIds'):
            diagnostic('missing_dictionary_entry', 'E' + str(entity['id']),
                       entity.get('title', '') + '：没有可引用的完整辞典原文。')
    result = {
        'schemaVersion': 1,
        'sourceVersion': source_version or meta.get('sourceCoreSha256'),
        'sourceEvidenceSha256': (meta.get('semantics') or {}).get('sourceEvidenceSha256'),
        'root': {'entityIds': ['E' + str(i) for i in case.get('rootIds', data.get('roots', []))], 'title': case.get('rootTitle')},
        'scope': {'case': _clean(case), 'range': meta.get('range'),
                  'displayCutoff': {'moment': case.get('end'), 'isDisplayOnly': bool(meta.get('rangeEndIsDisplayCutoff')), 'isAbolitionEvidence': False}},
        'entities': entities, 'records': records,
        'staffing': _clean(data.get('staff', [])),
        'dictionaryAttachments': attachments,
        'boundaries': [boundary_map[m] for m in sorted(boundary_map)],
        'windowBoundaries': window_boundaries,
        'unplacedEvidenceIds': sorted(unplaced),
        'diagnostics': diagnostics,
        'rules': ['阶段边界只能从候选 ID 选择；候选不是已确认阶段。',
                  '显示跨度及窗口截止不是史实存续期或废止证据。',
                  '一般记载不是变化；官职完整记载不自动适用于本机构。',
                  '模糊纪年锚点保留不确定性；原文与引文不得改写。']}
    result['fingerprint'] = phase_evidence_fingerprint(result)
    return result
