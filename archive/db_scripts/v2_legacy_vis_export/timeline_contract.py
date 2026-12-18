"""Canonical independent timeline events. Source tables remain unchanged."""
import json
import re
from collections import defaultdict
try:
    from .normalize_times import normalize_time
except ImportError:
    from normalize_times import normalize_time

LANES = {'evolution', 'affiliation', 'staff', 'duty'}
LIFECYCLE = {'establish', 'restore', 'abolish', 'rename', 'reorganize', 'merge', 'incorporate', 'split'}
EVENT_TYPES = LIFECYCLE | {'affiliation_start', 'affiliation_end', 'affiliation_change', 'staffing_change', 'duty_change', 'duty_transfer', 'observed', 'unclassified'}
STAFF_TYPES = {'assignment', 'functional', 'rank', 'clerk', 'unknown'}
EDIT_FIELDS = {'lane', 'event_type', 'time_type', 'event_time', 'entity_id', 'source_entity_id', 'target_entity_id', 'relation_type', 'staff_type', 'staff_quota', 'review_status'}
JSON_FIELDS = ('source_record_ids', 'event_evidence_ids', 'field_overrides')

SCHEMA = '''CREATE TABLE IF NOT EXISTS TimelineEvents (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 source_key TEXT NOT NULL UNIQUE,
 entity_id INTEGER NOT NULL REFERENCES Entities(id),
 source_entity_id INTEGER REFERENCES Entities(id),
 target_entity_id INTEGER REFERENCES Entities(id),
 relation_type TEXT,
 lane TEXT CHECK(lane IS NULL OR lane IN ('evolution','affiliation','staff','duty')),
 event_type TEXT NOT NULL,
 time_type TEXT NOT NULL CHECK(time_type IN ('exact','range','unknown')),
 event_time TEXT,
 staff_type TEXT CHECK(staff_type IS NULL OR staff_type IN ('assignment','functional','rank','clerk','unknown')),
 staff_quota INTEGER CHECK(staff_quota IS NULL OR (typeof(staff_quota)='integer' AND staff_quota>=0)),
 review_status TEXT NOT NULL CHECK(review_status IN ('pending','confirmed')),
 source_record_ids TEXT NOT NULL,
 event_evidence_ids TEXT NOT NULL,
 field_overrides TEXT NOT NULL DEFAULT '{}',
 description TEXT NOT NULL DEFAULT '',
 raw_time TEXT NOT NULL DEFAULT '',
 mapping_reason TEXT NOT NULL DEFAULT '',
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);'''

def encode(value):
    """将对象序列化为键序固定的紧凑 UTF-8 JSON 字符串。

    Args:
        value: 待序列化的 Python 值。

    Returns:
        键排序后的 JSON 字符串。
    """
    return json.dumps(value, ensure_ascii=False, sort_keys=True)

def decode_event(row):
    """将数据库 `TimelineEvents` 行转换为字典，反序列化 JSON 列并将 `exact` 年份转为整数。

    Args:
        row: SQLite 查询行或映射对象。

    Returns:
        解码后的时间线事件字典。
    """
    result = dict(row)
    for key in JSON_FIELDS:
        if isinstance(result.get(key), str):
            result[key] = json.loads(result[key])
    if result['time_type'] == 'exact' and result['event_time'] is not None:
        result['event_time'] = int(result['event_time'])
    return result

def event_time(raw):
    """将原始时间文本映射为 `TimelineEvents` 契约规定的 `(time_type, event_time)` 二元组。

    Args:
        raw: 原始纪年字符串。

    Returns:
        二元组 `(time_type, event_time)`，其中 `time_type` 为 `'exact'`、`'range'` 或 `'unknown'`。
    """
    n = normalize_time(raw or '')
    a, b = n.year_start, n.year_end
    if n.time_type in {'exact', 'pre_song'} and a is not None and a == b:
        return 'exact', str(a)
    if n.time_type == 'range' and a is not None and b is not None and a <= b:
        return ('exact', str(a)) if a == b else ('range', f'{a}—{b}')
    return 'unknown', None

def staff_type(value):
    """将中文编制人员类别名称映射为契约枚举标识（如 `'assignment'`、`'functional'`、`'clerk'`）。

    Args:
        value: 原始人员类别字符串。

    Returns:
        标准人员类型枚举字符串；未命中时返回 `'unknown'`。
    """
    return {'差遣':'assignment','差遣官':'assignment','职事官':'functional','阶官':'rank','吏':'clerk','公吏':'clerk','人吏':'clerk'}.get(value, value if value in STAFF_TYPES else 'unknown')

def quota(value):
    """将纯数字员额值安全解析为非负整数。

    Args:
        value: 原始员额字段值。

    Returns:
        十进制非负整数；空值或非纯数字文本返回 None。
    """
    return int(str(value)) if value is not None and re.fullmatch(r'\d+', str(value).strip()) else None

def validate_event(row, entity_ids=None):
    """校验单条 `TimelineEvents` 记录的泳道、事件类型、时间格式、员额、核验状态与关联实体完整性。

    Args:
        row: 待校验的时间线事件字典。
        entity_ids: 可选合法实体 ID 集合，用于校验外键存在性。

    Returns:
        中文校验错误列表；全部合法时返回空列表。
    """
    errors = []
    if row.get('lane') not in LANES | {None}: errors.append('泳道无效')
    if row.get('event_type') not in EVENT_TYPES: errors.append('事件类型无效')
    kind, value = row.get('time_type'), row.get('event_time')
    if kind == 'exact':
        if isinstance(value, bool) or not re.fullmatch(r'-?\d{1,4}', str(value)): errors.append('明确年份必须填写整数年份')
    elif kind == 'range':
        match = re.fullmatch(r'(-?\d{1,4})—(-?\d{1,4})', str(value))
        if not match or int(match[1]) >= int(match[2]): errors.append('时间段须为起年—止年，且起年小于止年')
    elif kind != 'unknown' or value is not None: errors.append('未定时间须为 unknown 和 null')
    if row.get('staff_type') not in STAFF_TYPES | {None}: errors.append('人员类型无效')
    n = row.get('staff_quota')
    if n is not None and (type(n) is not int or n < 0): errors.append('员额须为非负整数或 null')
    if row.get('review_status') not in {'pending','confirmed'}: errors.append('核验状态无效')
    if row.get('relation_type') and (row.get('source_entity_id') is None or row.get('target_entity_id') is None): errors.append('关系事件须有来源和目标实体')
    if row.get('event_type') in {'affiliation_start','affiliation_end'} and row.get('relation_type') not in {'上下级机构','编制隶属'}: errors.append('隶属起止须明确隶属关系类型')
    if entity_ids is not None:
        for key in ('entity_id','source_entity_id','target_entity_id'):
            if row.get(key) is not None and str(row[key]) not in entity_ids: errors.append(f'{key} 指向不存在实体')
    return errors

def direct_evidence_sources(source_key, sources):
    """筛选时间线事件用于直接证据核验的来源表与主键对（区分溯源记录与当前事件自身的直接引文来源）。

    Args:
        source_key: `TimelineEvents.source_key` 标识（如 `'T12'`、`'R34'`、`'X:...'`）。
        sources: `(table, id)` 原始来源记录列表。

    Returns:
        可直接作为本事件核验依据的 `(table, id)` 列表。
    """
    if re.fullmatch(r'R\d+', source_key):
        return [('Relationships', int(source_key[1:]))]
    if source_key.startswith('X:'):
        match = re.search(r':T(\d+):end$', source_key)
        return [ref for ref in sources if ref[0] == 'Relationships'] + ([('Timepoints', int(match[1]))] if match else [])
    return sources

def migrate(connection):
    """幂等同步 `Entities`、`Timepoints`、`Relationships`、`Citations` 到 `TimelineEvents` 表，已人工确认的字段级覆盖始终优先保留。

    Args:
        connection: 目标 SQLite 数据库连接。

    Returns:
        包含新增、更新、停用与当前有效事件数的同步统计字典。
    """
    if not connection.in_transaction: connection.execute("BEGIN")
    connection.execute(SCHEMA)
    connection.execute('CREATE INDEX IF NOT EXISTS timeline_events_entity ON TimelineEvents(entity_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS timeline_events_source ON TimelineEvents(source_entity_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS timeline_events_target ON TimelineEvents(target_entity_id)')
    connection.row_factory = __import__('sqlite3').Row
    entities = {r['id']: dict(r) for r in connection.execute('SELECT * FROM Entities')}
    points = {r['id']: dict(r) for r in connection.execute('SELECT * FROM Timepoints')}
    relations = [dict(r) for r in connection.execute('SELECT * FROM Relationships')]
    evidence = defaultdict(list)
    cited = defaultdict(list)
    for r in connection.execute('SELECT id,target_table,target_id,quotation FROM Citations ORDER BY id'):
        evidence[(r['target_table'],r['target_id'])].append(r['id'])
        if (r['quotation'] or '').strip(): cited[(r['target_table'],r['target_id'])].append(r['quotation'].strip())
    # 时间点、关系的原文一律取自出处表的逐字片段。
    point_quote = {i: '\n'.join(sorted(set(cited[('Timepoints',i)]))) for i in points}
    times = {i:event_time(p['time']) for i,p in points.items()}
    # The parent timeline may repeat a child's event to anchor a relation.
    # Flag this from the graph plus identical dated evidence, without parsing prose.
    children = defaultdict(set)
    for relation in relations:
        if relation['relation_type'] not in {'上下级机构','编制隶属'}: continue
        a,b=points.get(relation['subject_id']),points.get(relation['object_id'])
        if a and b and a['entity_id']!=b['entity_id']: children[a['entity_id']].add(b['entity_id'])
    dated_evidence = defaultdict(list)
    for point in points.values():
        if point_quote[point['id']] and times[point['id']][0]!='unknown':
            dated_evidence[(point.get('event_type'),times[point['id']],point_quote[point['id']])].append(point)
    contextual = {}
    for point in points.values():
        if point.get('event_type') not in LIFECYCLE or not point_quote[point['id']]: continue
        matches = dated_evidence[(point.get('event_type'),times[point['id']],point_quote[point['id']])]
        lower = [p for p in matches if p['entity_id'] in children[point['entity_id']] and (point.get('event_type') in {'establish','restore','abolish'} or p.get('lifecycle_effect') == point.get('lifecycle_effect'))]
        if lower: contextual[point['id']] = lower

    generated = []
    def add(key, entity, lane, typ, time, sources, description='', raw='', reason='', source=None, target=None, relation=None, personnel=None, amount=None):
        generated.append(dict(source_key=key, entity_id=entity, source_entity_id=source, target_entity_id=target,
            relation_type=relation, lane=lane, event_type=typ, time_type=time[0], event_time=time[1],
            staff_type=personnel, staff_quota=amount, review_status='pending',
            source_record_ids=[{'table':t,'id':i} for t,i in sources],
            event_evidence_ids=sorted({c for s in direct_evidence_sources(key, sources) for c in evidence[s]}), field_overrides={},
            description=description, raw_time=raw, mapping_reason=reason, active=1))
    for i,p in points.items():
        typ = p.get('event_type') if p.get('event_type') in EVENT_TYPES else 'unclassified'
        office = entities[p['entity_id']]['type'] == '官职'
        lane = ('staff' if office else 'evolution') if typ in LIFECYCLE else {'staffing_change':'staff','duty_transfer':'duty','duty_change':'duty'}.get(typ)
        if i in contextual: lane=None
        # Entity-level affiliation_change has no identified relationship: leave pending.
        add(f'T{i}',p['entity_id'],lane,typ,times[i],[('Timepoints',i)],p.get('event') or '',p.get('time') or '',
            ('同时间同类型同引文同时挂在下级实体，事件作用对象待核；不作为上级自身存废' if i in contextual else '沿用已有结构化类型，待核；不根据事件文字补分类'),personnel=staff_type(p.get('attr_officer_type')) if office else None)
    # 机构状态是独立字段：任何事件类型只要显式设为启用/罢废，都单独存一条状态记录，
    # 存续线的起止只看它，不看事件类型（分拆、一般记载、改名同样能带来起止）。
    for i,p in points.items():
        if i in contextual: continue
        effect = p.get('lifecycle_effect')
        if effect not in {'activate','deactivate'}: continue
        add(f'E:T{i}:{effect}',p['entity_id'],'staff' if entities[p['entity_id']]['type']=='官职' else 'evolution',
            'establish' if effect=='activate' else 'abolish',times[i],[('Timepoints',i)],
            p.get('event') or '',p.get('time') or '',
            '机构状态的独立记录：'+effect+'；与事件类型分开保存，存续起止只由它决定')
    for r in relations:
        a,b = points.get(r['subject_id']),points.get(r['object_id'])
        if not a or not b: continue
        kind = r['relation_type']
        ta,tb = times[a['id']], times[b['id']]
        time = ta if ta == tb or tb[0]=='unknown' else tb if ta[0]=='unknown' else ('unknown',None)
        lane = {'上下级机构':'affiliation','编制隶属':'staff'}.get(kind)
        typ = 'observed' if lane else 'unclassified'
        why = '关系类型明确存在该隶属；记载日期不自动表示起点'
        if lane and time[0]=='exact' and tb==time:
            if b.get('event_type') in {'establish','restore','affiliation_start'}:
                typ = 'affiliation_start'; why = '关系所连下级设置或明确开始事件与关系纪年一致；候选起点待核'
            elif b.get('event_type') in {'abolish','affiliation_end'}:
                typ = 'affiliation_end'; why = '关系所连下级结束事件与关系纪年一致；候选终点待核'
            elif b.get('event_type') == 'affiliation_change':
                typ = 'affiliation_change'; why = '隶属变化未明确开始或结束，不自动配对'
        if kind=='前后演变':
            candidates = {p.get('event_type') for p in (a,b) if times[p['id']]==time and p.get('event_type') in {'rename','reorganize','merge','split','incorporate','duty_transfer'}}
            if len(candidates)==1:
                typ=next(iter(candidates)); lane='duty' if typ=='duty_transfer' else ('evolution' if entities[a['entity_id']]['type']=='机构' else 'staff')
                why='演变关系连接的同纪年时间点给出唯一结构化类型，待核'
        add(f'R{r["id"]}',a['entity_id'],lane,typ,time,[('Relationships',r['id']),('Timepoints',a['id']),('Timepoints',b['id'])],
            (cited[('Relationships',r['id'])] or [''])[0] or f'{entities[a["entity_id"]]["title"]} → {entities[b["entity_id"]]["title"]}',
            f'{a["time"]} → {b["time"]}',why,a['entity_id'],b['entity_id'],kind,
            (staff_type(r.get('staff_type')) if staff_type(r.get('staff_type'))!='unknown' else staff_type(b.get('attr_officer_type'))) if kind=='编制隶属' else None,quota(r.get('staff_quota')) if kind=='编制隶属' else None)
    # Project a real endpoint abolition event onto the relation it terminates.
    # This is a separate relationship effect with its own evidence, never a
    # fabricated date or a persisted interval. Unknown lifecycle boundaries block it.
    by_entity = defaultdict(list)
    for event in generated:
        if not event['relation_type'] and event['lane'] and event['event_type'] in {'establish','restore','abolish'}:
            by_entity[event['entity_id']].append(event)
    endings = {}
    for opening in list(generated):
        if opening['event_type'] != 'affiliation_start' or opening['time_type'] != 'exact': continue
        endpoint_points = [p for eid in (opening['source_entity_id'],opening['target_entity_id']) for p in by_entity[eid]]
        if any(p['time_type']!='exact' for p in endpoint_points): continue
        stops = [p for p in endpoint_points if p['event_type']=='abolish' and p['time_type']=='exact' and int(p['event_time'])>int(opening['event_time'])]
        if not stops: continue
        stop = min(stops,key=lambda p:int(p['event_time']))
        stop_id = stop['source_record_ids'][0]['id']
        key = f"X:{opening['relation_type']}:{opening['source_entity_id']}:{opening['target_entity_id']}:T{stop_id}:end"
        sources = [(r['table'],r['id']) for r in opening['source_record_ids']] + [('Timepoints',stop_id)]
        if key in endings:
            existing=endings[key]
            all_sources={(r['table'],r['id']) for r in existing['source_record_ids']} | set(sources)
            existing['source_record_ids']=[{'table':t,'id':i} for t,i in sorted(all_sources)]
            existing['event_evidence_ids']=sorted({c for ref in direct_evidence_sources(key, all_sources) for c in evidence[ref]})
            continue
        add(key,opening['entity_id'],opening['lane'],'affiliation_end',(stop['time_type'],stop['event_time']),sources,
            stop['description'],stop['raw_time'],
            '将关系一端明确结束事件关联到本条隶属；结束依据来自该实体时间点，待核',
            opening['source_entity_id'],opening['target_entity_id'],opening['relation_type'],opening['staff_type'])
        endings[key]=generated[-1]

    old = {r['source_key']:dict(r) for r in connection.execute('SELECT * FROM TimelineEvents')}
    entity_ids={str(i) for i in entities}
    for row in generated:
        existing=old.get(row['source_key'])
        if existing:
            overrides=json.loads(existing['field_overrides'])
            for key,value in overrides.items():
                if key in EDIT_FIELDS: row[key]=value
            row['field_overrides']=overrides
        errors=validate_event(row,entity_ids)
        if errors: raise ValueError(f'{row["source_key"]}: {errors}')
        values={k:encode(v) if k in JSON_FIELDS else v for k,v in row.items()}
        columns=list(values)
        connection.execute(f'INSERT INTO TimelineEvents ({",".join(columns)}) VALUES ({",".join("?" for _ in columns)}) ON CONFLICT(source_key) DO UPDATE SET '+','.join(f'{c}=excluded.{c}' for c in columns if c!='source_key'),list(values.values()))
    keys={r['source_key'] for r in generated}
    for key in old.keys()-keys:
        connection.execute('UPDATE TimelineEvents SET active=0 WHERE source_key=?',(key,))
    return {'events':len(generated),'by_lane':dict(connection.execute("SELECT coalesce(lane,'pending'),count(*) FROM TimelineEvents WHERE active=1 GROUP BY lane")), 'by_time':dict(connection.execute('SELECT time_type,count(*) FROM TimelineEvents WHERE active=1 GROUP BY time_type'))}
