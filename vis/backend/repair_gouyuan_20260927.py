"""Source-grounded gouyuan repair; dry-run on a copy unless --apply is given.

Uses the application's reversible revision history. Never overwrites R896-898.
The date of the redivision between 1003 and 1074 remains unknown.
"""
import argparse
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'vis/ch1t12-design-vis'))
import server
from revision_store import RevisionStore


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    state = store.state()
    if state['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    operations = []
    reason = '据《宋代官制辞典》第135—137页勾院系列词条校正分合存废、直属层级与员额；保留原始纪年及用户R896—898修改。'

    def op(table, target, before, after, automatic=False):
        operations.append(dict(group_id='gouyuan-20260927', action='insert' if before is None else 'update',
            target_table=table, target_id=str(target), before=before, after=after,
            automatic=automatic, reason=reason))

    def update(table, target, **values):
        row = dict(db.execute(f'SELECT * FROM {table} WHERE id=?', (target,)).fetchone())
        after = {**row, **values}
        if row != after:
            op(table, target, row, after)

    deactivate = [1054,1078,1055,1067,1079,1057,1069,1081,1059,1071,1083,
                  1061,1073,1085,1063,1075,1087,1064,1076,1088,1090,1099,1101]
    activate = [1053,1065,1077,1056,1068,1080,1058,1070,1082,1060,1072,1084,
                1062,1074,1086,1089,1093,1098,1100,1092,1095,1097]
    for target in deactivate:
        update('Timepoints', target, lifecycle_effect='deactivate')
    for target in activate:
        update('Timepoints', target, lifecycle_effect='activate')
    for target in [1053,1065,1077]:
        update('Timepoints', target, event_type='establish', lifecycle_effect='activate')
    for target in [1055,1067,1079,1057,1069,1081,1061,1073,1085]:
        update('Timepoints', target, event_type='merge', lifecycle_effect='deactivate')
    for target in [1059,1071,1083]:
        update('Timepoints', target, event_type='reorganize', lifecycle_effect='deactivate')
    update('Timepoints', 809, event_type='merge')
    update('Timepoints', 1095, event_type='merge', lifecycle_effect='activate')
    update('Timepoints', 1066, event_type='record')  # 度支没有参与972合并
    update('Timepoints', 1126, event_type='staffing_change')
    for relation, parent in [(902,826),(903,827)]:
        update('Relationships', relation, subject_id=parent)
        source = '《宋代官制辞典》第137页“左、右计勾院”条'
        if not db.execute("SELECT 1 FROM Citations WHERE target_table='Relationships' AND target_id=? AND citation=?", (relation,source)).fetchone():
            op('Citations', f'tmp:left-right-{relation}', None, dict(target_table='Relationships',
                target_id=relation, citation=source,
                quotation='淳化四年十月，易三司为总计司，下分左、右计，各置勾院。淳化五年十二月罢（《分纪》卷13《勾院》）。',
                note='按“下分左、右计，各置勾院”订正直属上级；保留第135页沿革引用。', conflict_flag=0), True)

    quote = '②吏额：勾覆官三员，熙宁七年复置三司都勾院，于八年减去勾覆官二员只存一员（《宋会要·食货》56之1）。'
    existing = db.execute("SELECT id FROM Timepoints WHERE entity_id=556 AND time='北宋熙宁八年'").fetchone()
    if not existing:
        point = 'tmp:gouyuan-quota-point'
        op('Timepoints', point, None, dict(entity_id=556, time='北宋熙宁八年',
            event='三司都勾院减勾覆官二员，只存一员', event_type='staffing_change',
            lifecycle_effect='preserve', quotation=quote, prev_id=1125, succ_id=None))
        update('Timepoints', 1125, succ_id=point)
        op('NormalizedTimes', point, None, store._normalized_row(point, '北宋熙宁八年'), True)
        relation = 'tmp:gouyuan-quota-relation'
        op('Relationships', relation, None, dict(subject_id=1126, object_id=point,
            relation_type='编制隶属', staff_quota=1, staff_type='吏', quotation=quote))
        for table, target in [('Timepoints',point),('Relationships',relation)]:
            op('Citations', 'tmp:citation-'+table, None, dict(target_table=table,target_id=target,
                citation='《宋代官制辞典》第136页“三司都勾院”条（编制）',quotation=quote,
                note='据熙宁八年明确员额变化补录；保留早期三员记录。',conflict_flag=0), True)
    db.close()
    # Combine updates of the same row, preserving one exact preimage for rollback.
    merged = {}
    for item in operations:
        key = (item['target_table'],item['target_id'])
        if key in merged:
            previous = merged[key]
            delta = {k:v for k,v in item['after'].items() if item['before'].get(k) != v}
            previous['after'].update(delta)
        else:
            merged[key] = item
    if not merged:
        return {'unchanged': True}
    result = store.commit('校订三司勾院：分合存废、左右计归属及熙宁八年员额（1003年名称沿用既有归并，复分日期仍待考）',
                          operations=list(merged.values()), origin='manual')
    return {'revision':result['commit']['hash'],'operations':len(merged)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='gouyuan-check-')) / source.name
    if not args.apply:
        for src,dst in [(source,target),(source.with_suffix('.revisions.db'),target.with_suffix('.revisions.db'))]:
            with sqlite3.connect(f'file:{src}?mode=ro',uri=True) as a, sqlite3.connect(dst) as b:
                a.backup(b)
    print(json.dumps({'database':str(target),**repair(target)},ensure_ascii=False))
    if not args.apply:
        server.ENTRIES_DB = target
        payload = target.parent / 'payload.json'
        payload.write_text(json.dumps(server.build_payload(),ensure_ascii=False))
        print('payload:', payload)
        print('idempotence:', repair(target))
