"""Read-only, source-table-first annual text export. Never synchronizes the DB."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from vis.backend.normalize_times import ERA_YEARS, normalize_time

LABELS = {'establish':'设置','restore':'恢复','abolish':'废止','rename':'改名',
          'reorganize':'改置','merge':'合并','split':'分拆','incorporate':'并入',
          'duty_transfer':'职掌移交','duty_change':'职责变化',
          'affiliation_change':'改隶','staffing_change':'编制变化',
          'affiliation_start':'隶属开始（待核）','affiliation_end':'隶属结束（待核）',
          'record':'一般记载','unclassified':'待分类','observed':'关系记载'}
CHANGE_HINT = re.compile(r'改为|改称|改名|更名|增设|复置|罢置|罢去|罢[左右本其该]|省去|废止|废罢|合并|并入|分置|移隶|改隶|增置|裁减|减员|改.{0,12}为|始置')
REIGN_NAMES = re.compile('|'.join(re.escape(k) for k in sorted(ERA_YEARS,key=len,reverse=True)))


def uncertain_time_reason(raw, normalized):
    """Guard incomplete parser matches without changing the shared normalizer.

    Boundaries remain uncertain even when a named year is recognizable. A
    bare 前/后 must follow a date, so names such as 中书后省 and 后唐 do not
    invalidate dates. Known reign names are masked before detecting connectors.
    """
    text = raw or ''
    boundary = re.search(
        r'(?:以前|以后|以後|之前|之后|之後|前后|前後|稍后|稍後|稍前|后不久|後不久|及其后|及其後)'
        r'|(?:年|月|日|[0-9][）)])(?:数月|數月|改制|改称|改稱|案结|案結)?[前后後]', text)
    if boundary:
        return '原始纪年含前后边界，所识别年份只是参照，不作为事件确切发生年'
    if normalized.time_type != 'range' and re.search(r'至|到|迄|[—–~～]',REIGN_NAMES.sub('纪年',text)):
        return '原始纪年含未完整解析的时间范围，不将其中一个端点当作发生年'
    explicit_years = [(-1 if prefix in {'前','公元前','-'} else 1)*int(v)
                      for prefix,v in re.findall(r'(?<!\d)(公元前|前|-)?(\d{3,4})(?!\d)',text)]
    if normalized.time_type in {'exact','pre_song'} and normalized.year_start == normalized.year_end:
        if any(y != normalized.year_start for y in explicit_years):
            return '原文明示年份与纪年解析结果不一致，保留待核，不使用解析年归档'
    return None


def normalized_date(raw):
    n = normalize_time(raw or '')
    year, end = n.year_start, n.year_end
    if n.time_type == 'exact' and year is not None and year == end:
        kind = 'exact' if 960 <= year <= 1279 else 'outside'
    elif n.time_type == 'range' and year is not None:
        kind = 'range'
    elif n.time_type == 'pre_song':
        kind = 'outside'
    elif n.time_type == 'bounded':
        kind = 'uncertain'
    else:
        kind = 'undated'
    guard_reason = uncertain_time_reason(raw,n)
    if guard_reason:
        kind = 'uncertain'
    return {'timeKind':kind, 'year':year if kind in {'exact','range','outside'} else None,
            'endYear':end if kind in {'exact','range','outside'} else None,
            'sort':[year or 99999, (n.month or 0)*2+n.is_leap_month, n.day or 0],
            'timeNote':guard_reason or n.parse_note or '', 'normalizedType':n.time_type,
            'candidateYear':year, 'candidateEndYear':end}


def apply_date_override(date, overrides):
    if 'event_time' not in overrides and 'time_type' not in overrides:
        return date
    kind, value = overrides.get('time_type'), overrides.get('event_time')
    # Explicit dates may be edited without a simultaneous type edit.
    if kind == 'exact' or (kind is None and re.fullmatch(r'-?\d{1,4}', str(value))):
        if re.fullmatch(r'-?\d{1,4}', str(value)):
            year = int(value)
            return {**date,'timeKind':'exact' if 960<=year<=1279 else 'outside',
                    'year':year,'endYear':year,'sort':[year,0,0],
                    'timeNote':'使用事件人工覆盖年份；原始纪年保留供核对','normalizedType':'manual_exact'}
    if kind == 'range':
        m = re.fullmatch(r'(-?\d{1,4})[—–-](-?\d{1,4})', str(value))
        if m and int(m[1])<=int(m[2]):
            return {**date,'timeKind':'range','year':int(m[1]),'endYear':int(m[2]),
                    'sort':[int(m[1]),0,0],'timeNote':'人工覆盖的时间范围，不展开成逐年发生',
                    'normalizedType':'manual_range'}
    return {**date,'timeKind':'uncertain','year':None,'endYear':None,
            'timeNote':'事件人工覆盖时间未定或不完整，未强行归年'}


def relation_date(a, b):
    da, db = normalized_date(a.get('time')), normalized_date(b.get('time'))
    if da['timeKind']=='exact' and db['timeKind']=='exact' and da['year']==db['year']:
        return {**da,'sort':[da['year'],0,0],
                'timeNote':'按两端同年记载归档，不代表关系始年'}
    return {'timeKind':'uncertain','year':None,'endYear':None,'sort':[99999,0,0],
            'timeNote':'两端纪年不同或不确切，不推定关系发生年或持续区间',
            'normalizedType':'relation_uncertain'}


def table_rows(conn, name):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone():
        return []
    return [dict(r) for r in conn.execute(f'SELECT * FROM "{name}" ORDER BY id')]


def build_export(db_path):
    db_path = Path(db_path).resolve()
    conn = sqlite3.connect(db_path.as_uri()+'?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('BEGIN')
        tables = {name:table_rows(conn,name) for name in
                  ['Entities','Timepoints','Relationships','Citations','TimelineEvents','RelationshipDeletions']}
    finally:
        conn.close()
    entities = {r['id']:r for r in tables['Entities']}
    points = {r['id']:r for r in tables['Timepoints']}
    contracts = {r['source_key']:r for r in tables['TimelineEvents'] if r.get('active',1)}
    latest_deletions = {r['relationship_id']:r for r in tables['RelationshipDeletions']}
    deleted = {i for i,r in latest_deletions.items() if r['action']=='delete'}
    relations = [r for r in tables['Relationships'] if r['id'] not in deleted]
    citation_map = defaultdict(list)
    for c in tables['Citations']:
        citation_map[(c['target_table'],c['target_id'])].append(c)
    records, evidence = [], {}

    def assemble(kind, source):
        prefix, table = ('T','Timepoints') if kind=='event' else ('R','Relationships')
        key = prefix+str(source['id'])
        contract = contracts.get(key, {})
        try:
            overrides = json.loads(contract.get('field_overrides') or '{}')
        except (ValueError, TypeError):
            overrides = {}
        overrides = overrides if isinstance(overrides,dict) else {}
        sources = [{'table':table, **source}]
        if kind=='event':
            entity_id = overrides.get('entity_id',source['entity_id'])
            entity = entities.get(entity_id, {'title':f'实体 #{entity_id}','type':'未知'})
            ids = [entity_id]
            title, entity_type = entity['title'], entity['type']
            desc, raw = source.get('event') or '', source.get('time') or ''
            typ = overrides.get('event_type',source.get('event_type') or 'record')
            date = normalized_date(raw)
            placeholder = desc=='占位' or source.get('lifecycle_effect')=='ignore'
            status = 'observed' if placeholder else ('unclassified' if typ in {'record','unclassified'} else 'change')
            amount = None
            personnel = source.get('attr_officer_type')
            label = LABELS.get(typ,typ)
        else:
            a, b = points.get(source['subject_id'],{}),points.get(source['object_id'],{})
            aid,bid = overrides.get('source_entity_id',a.get('entity_id')),overrides.get('target_entity_id',b.get('entity_id'))
            ae,be = entities.get(aid,{}),entities.get(bid,{})
            ids = list(dict.fromkeys(i for i in [aid,bid] if i is not None))
            title = f"{ae.get('title','端点缺失')} → {be.get('title','端点缺失')}"
            types = {e.get('type') for e in [ae,be]}- {None}
            entity_type = next(iter(types)) if len(types)==1 else '机构与官职'
            desc = source.get('quotation') or '关系未附原文引文'
            raw = f"{a.get('time') or '未载'} → {b.get('time') or '未载'}"
            date = relation_date(a,b)
            typ = overrides.get('event_type','observed')
            status = 'change' if typ not in {'observed','unclassified','record'} else 'relation'
            amount,personnel = source.get('staff_quota'),source.get('staff_type')
            label = LABELS.get(typ,typ) if status=='change' else source.get('relation_type') or '关系记载'
            sources.extend({'table':'Timepoints',**p} for p in [a,b] if p)
        date = apply_date_override(date,overrides)
        citations = citation_map[(table,source['id'])] + citation_map[('TimelineEvents',contract.get('id'))]
        # Evidence links are source-scoped; relation endpoint quotations remain context only.
        quotations = list(dict.fromkeys(q for q in [source.get('quotation'),*(c.get('quotation') for c in citations)] if q))
        record = {'id':key,'kind':kind,'entityType':entity_type,'title':title,
                  'description':desc,'eventType':typ,'label':label,'status':status,
                  'rawTime':raw,**date,'sourceIds':[{'table':table,'id':source['id']}],
                  'entityIds':ids,'staffQuota':overrides.get('staff_quota',amount),
                  'staffType':overrides.get('staff_type',personnel),
                  'reviewStatus':overrides.get('review_status',contract.get('review_status','pending')),
                  'hasEvidence':bool(quotations or citations),'manualOverrides':overrides,
                  'changeHint':bool(status=='unclassified' and (source.get('lifecycle_effect') in {'activate','deactivate'} or CHANGE_HINT.search(desc))),
                  'lifecycleEffect':source.get('lifecycle_effect'),
                  'grade':source.get('attr_grade'),
                  'relationType':overrides.get('relation_type',source.get('relation_type'))}
        records.append(record)
        evidence[key] = {'quotations':quotations,'citations':citations,'sources':sources,
                         'manualOverrides':overrides}

    for p in tables['Timepoints']:
        assemble('event',p)
    for r in relations:
        assemble('relation',r)
    # Within a year, first read entity events, then relation context. Keep
    # original lunar month/day order within each section, never edit dates.
    records.sort(key=lambda r:(r['sort'][0],0 if r['kind']=='event' else 1,
                               r['sort'][1:],int(r['id'][1:])))
    years = []
    yearly = defaultdict(Counter)
    for r in records:
        if r['timeKind']=='exact':
            yearly[r['year']][r['status']]+=1
            yearly[r['year']]['total']+=1
            yearly[r['year']]['changeHints']+=int(r['changeHint'])
    for y in range(960,1280):
        years.append({'year':y,**{k:yearly[y][k] for k in ['total','change','unclassified','observed','relation','changeHints']}})
    try:
        baseline = subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    except (OSError,subprocess.SubprocessError):
        baseline = None
    existing_keys = {'T'+str(i) for i in points}|{'R'+str(r['id']) for r in relations}
    stale = [r for r in tables['TimelineEvents'] if r.get('active',1) and re.fullmatch('[TR]\\d+',r['source_key']) and r['source_key'] not in existing_keys]
    meta = {'generatedAt':datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(),
            'sourceDatabase':str(db_path),'gitBaseline':baseline,
            'sourceFingerprint':hashlib.sha256(json.dumps(tables,ensure_ascii=False,sort_keys=True).encode()).hexdigest(),
            'fingerprintMethod':'SHA256 of logical rows read in one read-only SQLite transaction',
            'counts':{'timepoints':len(points),'relationships':len(relations),'excludedDeletedRelationships':len(deleted),
                      'records':len(records),'missingTimelineTimepoints':sum('T'+str(i) not in contracts for i in points),
                      'missingTimelineRelationships':sum('R'+str(r['id']) not in contracts for r in relations),
                      'orphanActiveTimelineRecords':len(stale),'manualOverrideRecords':sum(bool(r['manualOverrides']) for r in records)},
            'byTimeKind':dict(Counter(r['timeKind'] for r in records)),
            'byStatus':dict(Counter(r['status'] for r in records)),
            'notes':['一条现存时间点或关系对应一张记录卡，不等于一项独立历史变化。',
                     '同一年先展示时间点事件，再展示关系背景；各类内按原始月日、数字记录号排序，仅调整呈现顺序。',
                     '以现存源表为准，只采用明确人工覆盖；忽略旧派生事件自动值及额外存废、终止投影。',
                     '模糊时间、区间和纪年冲突不铺到每一年；关系同年归档也不代表始年。',
                     '待分类记录可能包含实际变化；文字线索只供筛选，不修改数据库分类。']}
    return {'meta':meta,'records':records,'years':years},evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db',type=Path,default=ROOT/'data/database/song_bureaucracy_entries_ch1t12.db')
    parser.add_argument('--output-dir',type=Path,default=Path(__file__).parent/'snapshot')
    args=parser.parse_args()
    if args.db.resolve() in {(args.output_dir/name).resolve() for name in ('data.json','evidence.json')}:
        parser.error('输出路径不能覆盖源数据库')
    data,evidence=build_export(args.db)
    args.output_dir.mkdir(parents=True,exist_ok=True)
    for filename,payload in [('data.json',data),('evidence.json',evidence)]:
        (args.output_dir/filename).write_text(json.dumps(payload,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
    print(json.dumps(data['meta'],ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
