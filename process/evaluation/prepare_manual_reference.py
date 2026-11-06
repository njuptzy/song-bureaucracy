"""Prepare a provenance-preserving reference draft; never read the system DB.

This is transcription/organization, not historical adjudication or scoring.
"""
import argparse
import collections
import csv
import hashlib
import json
import re
import subprocess
from pathlib import Path

import openpyxl

BASE_SHEETS = ['尚书省', '吏部', '户部', '礼部', '兵部', '刑部', '工部']
STATIC = {'机构静态表': '机构', '官职静态表': '官职'}
DYNAMIC = {'机构动态表2': '机构', '官职动态表2': '官职'}


def clean(value):
    return value.strip() if isinstance(value, str) else value


def nonempty(value):
    return value is not None and value != ''


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]


def time_value(raw, anchor=None):
    raw = clean(raw)
    # No calendar conversion shared with the extraction pipeline: avoid circular validation.
    if not raw:
        kind = 'unannotated'
    elif re.search(r'[元一二三四五六七八九十百廿卅零〇\d]+年', str(raw)):
        kind = 'explicit_calendar_expression'
    else:
        kind = 'coarse_or_unresolved'
    return {'raw': raw, 'manual_year_anchor': anchor, 'kind': kind,
            'anchor_verified': False, 'exact_year': None}


def split_names(raw):
    """Only split unequivocal list separators; keep internal 、 for review."""
    if not nonempty(raw):
        return []
    return [x.strip() for x in re.split(r'[，,；;\n]+', str(raw)) if x.strip()]


def main(source, out):
    source, out = Path(source).resolve(), Path(out).resolve()
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    wb = openpyxl.load_workbook(source, data_only=True)
    formulas = openpyxl.load_workbook(source, data_only=False)
    out.mkdir(parents=True, exist_ok=True)
    raw_rows, inventory, by_sheet = [], [], {}
    for sheet in wb:
        headers = [c.value for c in sheet[1]]
        records = []
        for row in sheet.iter_rows(min_row=2):
            if not any(nonempty(clean(c.value)) for c in row):
                continue
            cells = [{'cell': c.coordinate, 'header': headers[c.column-1], 'value': c.value,
                      'formula': formulas[sheet.title][c.coordinate].value
                      if formulas[sheet.title][c.coordinate].data_type == 'f' else None}
                     for c in row if c.value is not None or formulas[sheet.title][c.coordinate].data_type == 'f']
            rec = {'source_id': f'{sheet.title}!{row[0].row}', 'sheet': sheet.title,
                   'row': row[0].row, 'cells': cells}
            records.append(rec)
            raw_rows.append(rec)
        by_sheet[sheet.title] = records
        role = ('derived_entity' if sheet.title in STATIC else 'derived_change' if sheet.title in DYNAMIC
                else 'primary_manual' if sheet.title in BASE_SHEETS else 'archive_only')
        inventory.append({'sheet': sheet.title, 'role': role, 'nonempty_rows': len(records),
                          'headers': headers, 'merged_ranges': [str(r) for r in sheet.merged_cells.ranges]})

    def fields(rec):
        # Duplicate/unnamed headers remain losslessly available in raw_rows, not overwritten there.
        return {c['header']: clean(c['value']) for c in rec['cells'] if c['header']}

    facts, issues, duplicates, events = {}, [], [], {}
    identity_sources = {'primary': collections.defaultdict(list), 'derived': collections.defaultdict(list)}

    def issue(code, rec, detail):
        issues.append({'code': code, 'source_id': rec['source_id'], 'detail': detail,
                       'resolution': '', 'status': 'pending'})

    def add(kind, subject, predicate, value, temporal, rec, column, **extra):
        if not nonempty(subject) or not nonempty(value):
            return
        payload = {'kind': kind, 'subject': subject, 'predicate': predicate, 'value': value,
                   'time': temporal, **extra}
        key = digest(payload)
        cell_refs = [c['cell'] for c in rec['cells'] if c['header'] == column]
        provenance = {'source_id': rec['source_id'], 'column': column, 'cells': cell_refs}
        if key not in facts:
            facts[key] = {'id': 'F-' + key, **payload, 'status': 'transcribed_pending_review',
                          'gold_approved': False, 'provenance': []}
        if provenance not in facts[key]['provenance']:
            facts[key]['provenance'].append(provenance)

    # Identity labels are candidates, not automatic same-name entity resolution.
    for sheet, entity_type in STATIC.items():
        for rec in by_sheet[sheet]:
            f = fields(rec)
            name = f.get('机构名' if entity_type == '机构' else '官职名')
            identity_sources['derived'][(entity_type, name)].append(rec['source_id'])
            add('entity', name, 'entity_type', entity_type, None, rec,
                '机构名' if entity_type == '机构' else '官职名')
            for col in ['简称与别名', '参考文档页数', '职源与沿革文本', '出处']:
                add('evidence_text', name, col, f.get(col), None, rec, col)
            for parent in split_names(f.get('隶属机构')):
                add('relation', name, '编制隶属_机构到官职', parent, time_value(None), rec,
                    '隶属机构', direction='value_to_subject', entity_type=entity_type)

    for sheet, entity_type in DYNAMIC.items():
        for rec in by_sheet[sheet]:
            f = fields(rec)
            payload = {k: v for k, v in f.items() if nonempty(v)}
            key = digest({'entity_type': entity_type, 'fields': payload})
            if key in events:
                events[key]['source_ids'].append(rec['source_id'])
                duplicates.append({'canonical': events[key]['source_ids'][0], 'duplicate': rec['source_id'],
                                   'rule': 'exact_normalized_fields_within_entity_type'})
                # Keep processing so every duplicate's cell provenance is retained in facts.
            else:
                events[key] = {'id': 'R-' + key, 'entity_type': entity_type, 'fields': payload,
                               'source_ids': [rec['source_id']], 'gold_approved': False}
            old, new = f.get('原'+entity_type), f.get('现'+entity_type)
            subject = new or old
            t = time_value(f.get('开始-时间'), f.get('开始-公元年份'))
            event = {'raw_type': f.get('变更类型'), 'old': old, 'new': new,
                     'normalized_event_type': None}
            add('event', subject, 'change', event, t, rec, '变更类型', entity_type=entity_type)
            if t['kind'] != 'explicit_calendar_expression':
                issue('time_anchor_not_exact', rec, '数值年只保留为人工锚点；不能视为确切事件年')
            if f.get('变更类型') in ['新增', '变更', '移置', '打散']:
                issue('event_semantics', rec, '界面操作类别需要对照原文，不能直接映射历史事件类型')
            if subject == '皇帝':
                issue('context_node', rec, '层级根节点，不自动作为机构计入实体评分')
            if not subject:
                issue('missing_subject', rec, '无原/现对象')
            if any(len(split_names(x)) > 1 or '、' in str(x or '') for x in [old, new]):
                issue('compound_entity', rec, '复合名称/多参与者保留原值，需人工消歧')
            for col, pred, direction in [('新上级机构', '上下级机构', 'value_to_subject'),
                                          ('新下级机构', '上下级机构', 'subject_to_value')]:
                for name in split_names(f.get(col)):
                    add('relation', subject, pred, name, t, rec, col, direction=direction,
                        entity_type=entity_type)
                    if '、' in name:
                        issue('ambiguous_name_separator', rec, col+'：'+name)
            for col in ['类别', '官品']:
                add('attribute', subject, col, f.get(col), t, rec, col, entity_type=entity_type)
            for col in ['衙署', '下级官员', '平级官员']:
                add('structured_field', subject, col, f.get(col), t, rec, col, entity_type=entity_type)
            for col in ['编制文本', '官品文本', '职掌', '新职能']:
                add('evidence_text', subject, col, f.get(col), t, rec, col, entity_type=entity_type)

    # Preserve totals/attributes lost by derived dynamic sheets, without inventing event dates.
    for sheet in BASE_SHEETS:
        for rec in by_sheet[sheet]:
            f = fields(rec)
            subject = f.get('条目名')
            if not subject:
                continue
            typ = '机构' if f.get('类别') == '机构' else '官职'
            identity_sources['primary'][(typ, subject)].append(rec['source_id'])
            context = {'raw_start_label': f.get('始置时间'), 'raw_end_label': f.get('罢置时间'),
                       'interpretation': 'row_context_not_validated_lifespan'}
            add('entity', subject, 'entity_type', typ, None, rec, '条目名')
            for col in ['官额', '吏额']:
                val = f.get(col)
                add('staffing_total', subject, col, val, context, rec, col,
                    entity_type=typ, scope='row_total_not_individual_office_quota')
            for col in ['官品', '品级', '类别']:
                add('attribute_supplement', subject, col, f.get(col), context, rec, col, entity_type=typ)
            # These are evidence fragments, NOT scored atomic duty/staffing facts.
            for col in ['编制', '编制文本', '职掌', '职掌文本', '官品文本', '职源与沿革文本',
                        '出处', '参考文档页数', '上级机构', '下级机构', '隶属机构', '前身']:
                add('evidence_supplement', subject, col, f.get(col), context, rec, col, entity_type=typ)

    identity_differences = []
    for role, other in [('primary', 'derived'), ('derived', 'primary')]:
        for typ, name in sorted(identity_sources[role].keys() - identity_sources[other].keys()):
            identity_differences.append({'entity_type': typ, 'name': name, 'only_in': role,
                                         'source_ids': identity_sources[role][(typ, name)],
                                         'mapped_identity': '', 'status': 'pending_not_assumed_missing'})
    fact_list = list(facts.values())
    # Disagreement candidates: same labels/type/time/property but different values; no automatic resolution.
    buckets = collections.defaultdict(list)
    for fact in fact_list:
        if fact['kind'] not in ['attribute', 'staffing_total']:
            continue
        k = digest({x: fact.get(x) for x in ['kind', 'subject', 'predicate', 'time', 'entity_type']})
        buckets[k].append(fact)
    conflicts = [{'fact_ids': [f['id'] for f in group], 'status': 'pending',
                  'reason': 'same_context_different_values'} for group in buckets.values() if len(group) > 1]
    stats = {'worksheets': len(inventory), 'raw_nonempty_rows': len(raw_rows),
             'dynamic_input_rows': sum(len(by_sheet[n]) for n in DYNAMIC),
             'dynamic_unique_rows': len(events), 'duplicate_dynamic_rows': len(duplicates),
             'primary_manual_rows': sum(len(by_sheet[n]) for n in BASE_SHEETS),
             'primary_identity_candidates': len(identity_sources['primary']),
             'derived_identity_candidates': len(identity_sources['derived']),
             'identity_differences': len(identity_differences),
             'fact_candidates_by_kind': dict(collections.Counter(f['kind'] for f in fact_list)),
             'review_issues_by_code': dict(collections.Counter(i['code'] for i in issues)),
             'conflict_groups': len(conflicts), 'approved_gold_facts': 0}
    manifest = {'schema_version': 1, 'source': str(source), 'source_sha256': source_hash,
                'baseline_git_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
                'independence': '用户确认该Excel未用于修正当前数据库；本生成器不读取数据库',
                'scope_complete': False, 'gold_status': 'reference_draft_requires_adjudication',
                'counts': stats, 'sheet_inventory': inventory,
                'rules': ['空白不等于不存在', '不推断结束日期或跨年存续', '不从整数年份推断确切日期',
                          '同名仅为候选身份', '文本片段不计原子事实F1', '主表与补充表不直接叠加评分']}

    def write_json(name, data):
        (out / name).write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str)+'\n')

    write_json('manifest.json', manifest)
    write_json('source_rows.json', raw_rows)
    write_json('change_records.json', list(events.values()))
    write_json('fact_candidates.json', fact_list)
    write_json('duplicates.json', duplicates)
    write_json('conflicts.json', conflicts)
    write_json('identity_differences.json', identity_differences)
    with (out/'名称差异待映射.csv').open('w', encoding='utf-8-sig', newline='') as f:
        keys = ['entity_type', 'name', 'only_in', 'source_ids', 'mapped_identity', 'status']
        writer = csv.DictWriter(f, fieldnames=keys); writer.writeheader()
        for row in identity_differences:
            writer.writerow({**row, 'source_ids': '；'.join(row['source_ids'])})
    with (out/'待核对清单.csv').open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=['code', 'source_id', 'detail', 'resolution', 'status'])
        writer.writeheader(); writer.writerows(issues)
    with (out/'事实候选.csv').open('w', encoding='utf-8-sig', newline='') as f:
        keys = ['id', 'kind', 'subject', 'predicate', 'value', 'time', 'status', 'provenance']
        writer = csv.DictWriter(f, fieldnames=keys); writer.writeheader()
        for fact in fact_list:
            writer.writerow({k: json.dumps(fact[k], ensure_ascii=False) if isinstance(fact[k], (dict, list))
                             else fact[k] for k in keys})
    counts = '\n'.join(f'| {k} | {v} |' for k, v in stats['fact_candidates_by_kind'].items())
    report = f'''# 尚书省人工参考数据整理

来源：`{source}`。SHA256：`{source_hash}`。
用户确认未用此 Excel 修正当前数据库；本次不读数据库、不修改原Excel。
这是保留来源的参考集草稿，不是已通过史料复核的金标准，不计算F1。

## 整理结果

- 全部 {len(inventory)} 个工作表、{len(raw_rows)} 个非空数据行按真实Excel行号归档。
- 动态主表共 {stats['dynamic_input_rows']} 行；精确去重后 {len(events)} 行，重复行的全部来源保留。
- 七个原总表作为原始人工材料；静态表/动态表2作为辅助整理版本，不覆盖原总表。
- 原总表 {stats['primary_manual_rows']} 行，{stats['primary_identity_candidates']} 个类型+名称候选；静态表 {stats['derived_identity_candidates']} 个候选，两版 {len(identity_differences)} 个独有名称需映射，不自动判漏标。
- 其他拆分表、旧变更表、时间对照表、示例只归档，不重复累计事实。
- 仍需确认完整标注范围；原文也可能包含双方尚未提取的事实。

| 候选类型（非独立金标计数） | 数量 |
|---|---:|
{counts}

## 如何使用

1. `source_rows.json` 完整保留非空单元格、原表头、坐标和公式；没有填充合并格或继承空白。
2. `change_records.json` 是去重的原始变化记录；`duplicates.json` 记录重复来源。
3. `事实候选.csv` / `fact_candidates.json` 是规范字段候选。`evidence_*` 是待拆解的文本，不算原子事实。
4. `待核对清单.csv` 标记锚点时间、界面事件类别、复合名称等问题；`conflicts.json` 保留冲突候选。
   `名称差异待映射.csv` 保留简称、归并及官职身份粒度差异，不根据相似度自动合并。
5. 历史审核后才能把 `gold_approved` 改为真；应在另一个裁决文件中记录决定，避免覆盖原始文件。

## 关键语义

- “宋沿置/宋前期→960”“元丰改制→1082”只保留人工锚点，未验证确切年份。
- 动态表结束年月和编制人数均未填；不生成废止日期或零员额。
- “新增/变更/打散/移置”保留原类别，不自动转成设立/改名/分拆。
- 静态隶属无有效日期；不能扩展为全宋有效。皇帝作为背景节点待排除，不自动算机构。
- 官额/吏额是行内总额，不直接赋给某个官职。文字中的每项员额、职责与月日仍需逐项拆解核对。
- 名称中的顿号可能属于一个名称，不自动拆开；同名不代表身份已消歧。
- 对静态表与总表重名只形成候选，不用数据库结果反向修正手工参考。

## 下一步评价

冻结并复核参考范围后，只对同源同范围的已裁决事实做一对一匹配，报告P/R/F1。
不完整范围先报已标事实覆盖率，数据库额外事实列待核对；不能直接判为错误。
总体指标之外分列实体、隶属、编制、沿革、属性；证据文本与重复出处不增加分母。
'''
    (out/'整理说明.md').write_text(report)
    assert hashlib.sha256(source.read_bytes()).hexdigest() == source_hash
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    main(args.source, args.output)
