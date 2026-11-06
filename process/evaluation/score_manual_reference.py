"""Read-only, strict reference agreement audit. No fuzzy match counts as a hit."""
import argparse
import collections
import csv
import hashlib
import json
import re
import sqlite3
import tempfile
from pathlib import Path

from prepare_manual_reference import BASE_SHEETS, split_names


ERAS = '建隆 乾德 开宝 太平兴国 雍熙 端拱 淳化 至道 咸平 景德 大中祥符 天禧 乾兴 天圣 明道 景祐 宝元 康定 庆历 皇祐 至和 嘉祐 治平 熙宁 元丰 元祐 绍圣 元符 建中靖国 崇宁 大观 政和 重和 宣和 靖康 建炎 绍兴 隆兴 乾道 淳熙 绍熙 庆元 嘉泰 开禧 嘉定 宝庆 绍定 端平 嘉熙 淳祐 宝祐 开庆 景定 咸淳 德祐 景炎 祥兴'.split()
NUM = '[元一二三四五六七八九十百廿卅零〇两0-9]+'


def number(text):
    if text is None:
        return None
    if text.isdigit():
        return int(text)
    text = text.replace('元', '一').replace('廿', '二十').replace('卅', '三十').replace('初', '')
    digits = dict(zip('零〇一二三四五六七八九两', [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 2]))
    if '十' in text:
        a, b = text.split('十')
        return (digits[a] if a else 1)*10 + (digits[b] if b else 0)
    if len(text) == 1:
        return digits.get(text)
    return None


def time_key(text):
    """Independent era/month/day transcription; no project time-normalizer or anchors."""
    text = str(text or '').strip()
    pattern = '('+'|'.join(ERAS)+')('+NUM+')年'
    dates = list(re.finditer(pattern, text))
    qualifiers = re.sub('|'.join(ERAS), '', text)
    if len(dates) != 1 or re.search(r'前|后|至|迄|期间|时期|年间|年初|年末|月末|[—–~～，,；;]|月初(?!'+NUM+r'日)', qualifiers):
        return None
    m = dates[0]
    tail = re.sub(r'[（(][0-9]{3,4}[）)]', '', text[m.end():])
    mm = re.search(r'(闰)?('+NUM+'|正|冬|腊)月', tail)
    dd = re.search('('+NUM+'|初'+NUM+')日', tail)
    month = ({'正': 1, '冬': 11, '腊': 12}.get(mm[2]) or number(mm[2])) if mm else None
    day = number(dd[1]) if dd else None
    return (m[1], number(m[2]), month, bool(mm and mm[1]), day)


def time_support(gold, candidate):
    if not gold or not candidate or gold[:2] != candidate[:2]:
        return False
    if gold[2] is not None and (gold[2:4] != candidate[2:4]):
        return False
    return gold[4] is None or gold[4] == candidate[4]


def canonical(value):
    return re.sub(r'\s+', '', str(value or ''))


def fields(row):
    return {c['header']: c['value'].strip() if isinstance(c['value'], str) else c['value']
            for c in row['cells'] if c['header']}


def main(reference, db_path, output):
    reference, db_path, out = Path(reference), Path(db_path).resolve(), Path(output)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        snapshot = Path(td)/'snapshot.db'
        source = sqlite3.connect(db_path.as_uri()+'?mode=ro', uri=True)
        target = sqlite3.connect(snapshot)
        source.backup(target); source.close(); target.close()
        snapshot_hash = hashlib.sha256(snapshot.read_bytes()).hexdigest()
        db = sqlite3.connect(snapshot); db.row_factory = sqlite3.Row
        entities = [dict(r) for r in db.execute('select id,title,type from Entities')]
        points = [dict(r) for r in db.execute('select id,entity_id,time,event,event_type,lifecycle_effect,attr_category,attr_officer_type,attr_grade from Timepoints')]
        relations = [dict(r) for r in db.execute('select id,subject_id,object_id,relation_type,staff_quota,staff_type from Relationships')]
        db.close()
    by_name = collections.defaultdict(list)
    by_id = {e['id']: e for e in entities}
    for e in entities:
        by_name[(e['type'], canonical(e['title']))].append(e['id'])
    by_entity = collections.defaultdict(list)
    point_by_id = {p['id']: p for p in points}
    for p in points:
        by_entity[p['entity_id']].append(p)

    def identity(typ, name):
        ids = by_name.get((typ, canonical(name)), [])
        return ids[0] if len(ids) == 1 else None

    rows = json.loads((reference/'source_rows.json').read_text())
    changes = json.loads((reference/'change_records.json').read_text())
    candidates = collections.defaultdict(list)
    manual_edges = collections.defaultdict(list)
    attributes = collections.defaultdict(list)
    quotas = collections.defaultdict(list)
    holds = []
    for row in rows:
        if row['sheet'] not in BASE_SHEETS:
            continue
        f = fields(row); name = f.get('条目名'); typ = '机构' if f.get('类别') == '机构' else '官职'
        if not name:
            continue
        candidates[(typ, name)].append(row['source_id'])
        for col, rt, reverse in ([('上级机构', '上下级机构', True), ('下级机构', '上下级机构', False)]
                                 if typ == '机构' else [('隶属机构', '编制隶属', True)]):
            for other in split_names(f.get(col)):
                other_type = '机构'
                if any(ch in other for ch in ['、', '/', '／']) and identity(other_type, other) is None:
                    holds.append({'source': row['source_id'], 'reason': '含顿号的复合名称待拆分', 'value': other})
                    continue
                a, b = (other, name) if reverse else (name, other)
                manual_edges[(rt, a, b)].append(row['source_id']+':'+col)
        if typ == '官职':
            for col in ['官额', '吏额']:
                value = f.get(col)
                if isinstance(value, (int, float)):
                    quotas[(name, str(f.get('隶属机构') or ''), str(f.get('始置时间') or ''), col, value)].append(row['source_id'])
    for row in changes:
        f = row['fields']; typ = row['entity_type']; name = f.get('现'+typ) or f.get('原'+typ)
        if not name:
            continue
        for col, dbcol in [('类别', 'attr_officer_type'), ('官品', 'attr_grade')]:
            value = f.get(col)
            if value:
                attributes[(typ, name, f.get('开始-时间', ''), dbcol, str(value))].extend(row['source_ids'])

    results = []

    def record(metric, key, status, sources, dbids=(), detail=''):
        results.append({'metric': metric, 'manual': key, 'status': status,
                        'sources': sources, 'db_ids': list(dbids), 'detail': detail})

    for (typ, name), src in candidates.items():
        eid = identity(typ, name)
        record('entity_'+typ, [typ, name], 'matched' if eid else 'name_unmatched', src,
               [eid] if eid else [])

    db_edges = collections.defaultdict(list)
    for r in relations:
        a, b = point_by_id.get(r['subject_id']), point_by_id.get(r['object_id'])
        if a and b:
            db_edges[(r['relation_type'], a['entity_id'], b['entity_id'])].append(r)
    mapped_edges = collections.defaultdict(set)
    for (rt, a, b), src in manual_edges.items():
        aid, bid = identity('机构', a), identity('官职' if rt == '编制隶属' else '机构', b)
        matches = db_edges.get((rt, aid, bid), []) if aid and bid else []
        status = 'matched' if matches else 'edge_unmatched' if aid and bid else 'endpoint_unmatched'
        record('structure_'+rt, [a, rt, b], status, src, [r['id'] for r in matches],
               '忽略时间，只比较关系方向与类型；不证明任一年有效')
        if aid and bid:
            mapped_edges[rt].add((aid, bid))

    for row in changes:
        f = row['fields']; typ = row['entity_type']; name = f.get('现'+typ) or f.get('原'+typ)
        if name == '皇帝':
            continue
        tk = time_key(f.get('开始-时间'))
        eid = identity(typ, name)
        matches = [p for p in by_entity[eid] if time_support(tk, time_key(p['time']))] if eid and tk else []
        status = 'matched' if matches else 'name_unmatched' if not eid else 'coarse_time_unscored' if not tk else 'time_unmatched'
        record('dated_record', [typ, name, f.get('开始-时间')], status, row['source_ids'], [p['id'] for p in matches],
               '同对象的纪年覆盖；不代表事件含义一致。人工年粒度允许库内更细月日。')
        expected = {'取消': 'abolish', '重启': 'restore'}.get(f.get('变更类型'))
        if expected:
            event_matches = [p for p in matches if p['event_type'] == expected]
            es = 'matched' if event_matches else status if status != 'matched' else 'event_type_unmatched'
            record('explicit_lifecycle_event', [typ, name, f.get('开始-时间'), expected], es,
                   row['source_ids'], [p['id'] for p in event_matches])

    for (typ, name, time, field, value), src in attributes.items():
        eid, tk = identity(typ, name), time_key(time)
        points_for_name = by_entity.get(eid, [])
        # Legacy extraction stores office class in either column; both are explicit stored values.
        columns = ['attr_category', 'attr_officer_type'] if field == 'attr_officer_type' else [field]
        matches = [p for p in points_for_name if any(canonical(p[c]) == canonical(value) for c in columns)]
        prefix = 'officer_class' if field == 'attr_officer_type' else 'grade'
        record(prefix+'_untimed', [typ, name, field, value, time],
               'matched' if matches else 'value_unmatched' if eid else 'name_unmatched', src,
               [p['id'] for p in matches], '只判断该对象是否有该值，尚未验证所在时期')
        # Sparse state records may persist. Exact-date co-occurrence is not attribute validity.

    for (name, parent, time, field, value), src in quotas.items():
        eid, tk = identity('官职', name), time_key(time)
        parent_id = identity('机构', parent)
        if not parent_id:
            record('office_quota_untimed', [parent, name, field, value, time], 'parent_unscored', src,
                   detail='机构端缺失或不能精确对齐，不能用全库同名官职代替')
            continue
        matches = [r for r in relations if r['relation_type'] == '编制隶属'
                   and point_by_id.get(r['object_id'], {}).get('entity_id') == eid
                   and point_by_id.get(r['subject_id'], {}).get('entity_id') == parent_id
                   and r['staff_quota'] == value and r['staff_type'] == ('官' if field == '官额' else '吏')]
        record('office_quota_untimed', [parent, name, field, value, time],
               'matched' if matches else 'name_unmatched' if not eid else 'value_unmatched', src,
               [r['id'] for r in matches], '同机构同官职数值字段一致性；原表含各一共四等单位矛盾，未裁决且未判有效时期')

    # Set agreement on IDENTICAL endpoints only; incomplete human reference means NOT true precision.
    graph_scores = {}
    for rt, human in mapped_edges.items():
        subjects, objects = {a for a, b in human}, {b for a, b in human}
        system = {(a, b) for kind, a, b in db_edges if kind == rt and a in subjects and b in objects}
        intersection = human & system
        graph_scores[rt] = {'manual_edges': len(human), 'database_edges': len(system),
                           'intersection': len(intersection), 'dice_f1': 2*len(intersection)/(len(human)+len(system)) if human or system else None,
                           'manual_side_coverage': len(intersection)/len(human) if human else None,
                           'db_side_overlap': len(intersection)/len(system) if system else None,
                           'manual_only': sorted(human-system), 'database_only': sorted(system-human),
                           'warning': '已对齐端点内、忽略时间的结构集合相似度；人工范围未完整审定，不称提取精确率/F1'}

    summaries = {}
    for metric in sorted({r['metric'] for r in results}):
        rr = [r for r in results if r['metric'] == metric]
        c = collections.Counter(r['status'] for r in rr)
        eligible = [r for r in rr if not r['status'].endswith('_unscored')]
        # A coarse time with an unmatched name is also outside exact-date evaluation.
        if metric in ['dated_record', 'explicit_lifecycle_event']:
            index = 2
            eligible = [r for r in rr if time_key(r['manual'][index])]
        hits = sum(r['status'] == 'matched' for r in eligible)
        summaries[metric] = {'input_candidates': len(rr), 'scored_candidates': len(eligible),
                             'matched': hits, 'coverage': hits/len(eligible) if eligible else None,
                             'status_counts': dict(c)}
    meta = {'database': str(db_path), 'sqlite_online_snapshot_sha256': snapshot_hash,
            'source_workbook_sha256': json.loads((reference/'manifest.json').read_text())['source_sha256'],
            'entity_count': len(entities), 'timepoint_count': len(points), 'relation_count': len(relations),
            'metrics': summaries, 'graph_set_agreement': graph_scores,
            'extraction_quality_f1': None, 'reason': '人工范围和语义尚未完整裁决；当前计算严格字段对应与结构相似度'}

    def write(name, obj):
        (out/name).write_text(json.dumps(obj, ensure_ascii=False, indent=2)+'\n')
    write('scores.json', meta); write('matches.json', results); write('held_compound_names.json', holds)
    write('database_evidence_snapshot.json', {'entities': entities, 'timepoints': points, 'relations': relations})
    with (out/'逐项对照.csv').open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=['metric', 'manual', 'status', 'sources', 'db_ids', 'detail'])
        writer.writeheader()
        for r in results:
            writer.writerow({k: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v for k,v in r.items()})
    labels = {'entity_机构': '机构名称', 'entity_官职': '官职名称',
              'structure_上下级机构': '机构隶属（不计时间）', 'structure_编制隶属': '编制归属（不计时间）',
              'dated_record': '明确纪年记录覆盖', 'explicit_lifecycle_event': '明确纪年的取消/重启事件',
              'grade_untimed': '官品值（不计时间）', 'grade_timed': '官品值+明确纪年',
              'officer_class_untimed': '官职类别值（不计时间）', 'officer_class_timed': '官职类别值+明确纪年',
              'office_quota_untimed': '同机构官职员额数值（不计时间，单位待裁决）',
              'office_quota_endpoint_date': '关系两端同纪年直接记录（仅诊断，不代表有效期）'}
    table = '\n'.join(f"| {labels.get(k,k)} | {v['scored_candidates']} | {v['matched']} | {v['coverage']:.2%} |" for k,v in summaries.items() if v['coverage'] is not None)
    graphs = '\n'.join(f"| {k} | {v['manual_edges']} | {v['database_edges']} | {v['intersection']} | {v['dice_f1']:.2%} |" for k,v in graph_scores.items())
    (out/'计算结果.md').write_text(f'''# 人工参考集与当前正式数据库：第一轮计算

正式库：`{db_path}`。只读在线一致性快照；未修改正式库和手工表。
当前规模：{len(entities)}实体、{len(points)}时间点、{len(relations)}关系。
数据快照SHA256：`{snapshot_hash}`。手工来源及独立性沿用reference manifest。

## 严格对应覆盖率

| 指标 | 分母 | 匹配 | 覆盖率 |
|---|---:|---:|---:|
{table}

entity：原七总表类型+精确名称；structure：原七总表明确方向关系，去重且不计时间。
dated_record：动态表中的明确年号纪年，同对象同纪年存在记录，不证明事件相同。
explicit_lifecycle_event：只检验取消/重启与abolish/restore；新增等展示语义不直接评分。
grade/officer_class：动态表官品和类别；untimed不验证时期。类别兼容attr_category/attr_officer_type任一字段精确相同，不自动推断同义类别。两边类别体系不同，字面不一致不等于事实错误。
office_quota：原总表官职行的数值官额/吏额；要求机构和官职端同时匹配，不含机构总额。只作数值字段一致率，存在“各一，共四”填为每职四人的单位问题，不能当历史正确率。
日期指标只含原文明确单个年号纪年的候选；模糊时间、时间区间不拿人工锚点冒充确切日期。
无精确名称匹配仍保留在分母，但表示对齐失败，不能径称漏提。

## 同端点范围内的结构集合相似度

| 关系 | 人工边 | 数据库边 | 交集 | Dice/F1形式相似度 |
|---|---:|---:|---:|---:|
{graphs}

此处两边均限制为人工关系中成功精确对齐的上级/下级端点范围，方向和类型一致，忽略时间。
公式2×交集/(人工边+数据库边)。这只是描述性集合相似度，**不等于已验证的提取F1**。
手工未标完、名称粒度不同、统称中间节点或间接隶属都会影响结果。未匹配端点排除数量见scores.json的structure状态。

## 不能误读

- 这是对独立人工参考的实际计算，不是随机示例；未使用模糊名称、语义向量或模型判定充当正确匹配。
- 低分可由漏提、别名、粒度、历史时期或标注矛盾造成；逐项裁决后才能归因为抽取错误。
- 机构总额不能简单求和staff_quota：关系两端的时间及汇总范围不同。
- 手工吏部官额1与同一行“判吏部事二人”存在矛盾候选，不能把人工值无条件视为真值。
- 四选郎中行官额4与文本“各一员，共四员”有单位歧义；官职员额数值未匹配不直接判库错误。
- 不用“始置时间”强求员额关系两端同日；行状态边界不等于编制记载日，也不把属性未在每个时间点重复存储当丢失。
- 不把不同指标加权凑成总正确率；实体/关系/事件/属性分母不同且互有依赖。
- `逐项对照.csv` 含每条原表坐标、匹配状态和数据库ID；`database_evidence_snapshot.json` 固定本轮比较所用字段以便复现。
''')
    print(json.dumps(meta, ensure_ascii=False, indent=2)[:13000])


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--reference', required=True); p.add_argument('--database', required=True); p.add_argument('--output', required=True)
    a = p.parse_args(); main(a.reference, a.database, a.output)
