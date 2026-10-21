"""三司吏人与判官员额落到三部；不加 --apply 时只在临时副本上演练。

1. 吏人：第141页“三司孔目官”“三司都勾押官”“三司勾覆官”三条都写“三司三部各置”，抽取时合并挂在三司下
   （R1022 未载、R1023 3、R1024 3）。改为盐铁、度支、户部各录一条：孔目官员额未载，都勾押官、勾覆官各 1；
   删去三司下的三条合计，避免重复计数。机构端用各部宋初节点，官职端沿用原时间点。
2. 度支判官：第133页“三司度支判官”条编制“参‘三司盐铁判官’条”（大中祥符七年置三人，R756），第134页
   “三司度支诸案”条载大中祥符七年后八案由三员判官分领。补度支 → 三司度支判官 3 员（大中祥符七年）。
3. 户部判官：R853 原挂在“三司户部诸案”下；判官编制属户部，改挂户部大中祥符七年以后节点 T1041。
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

BU_SONGCHU = {'盐铁': 855, '度支': 857, '户部': 859}
CLERKS = [  # 原关系, 官职时间点, 每部员额, 词条
    (1022, 1267, None, '三司孔目官'),
    (1023, 1268, 1, '三司都勾押官'),
    (1024, 1269, 1, '三司勾覆官'),
]
DUZHI_1014, DUZHI_PANGUAN, PANGUAN_PREV, PANGUAN_NEXT = 1037, 465, 921, 955
HUBU_1014, R853 = 1041, 853
GROUP = 'sansi-bu-staff-20261021'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    row = lambda table, id_: (lambda r: dict(r) if r else None)(db.execute(f'SELECT * FROM {table} WHERE id=?', (id_,)).fetchone())
    operations = []

    def op(action, table, target, before, after, reason, automatic=False):
        operations.append(dict(group_id=GROUP, action=action, target_table=table, target_id=str(target),
                               before=before, after=after, automatic=automatic, reason=reason))

    # 1. 吏人按部
    for relation_id, official_point, quota, title in CLERKS:
        old = row('Relationships', relation_id)
        if old is None:
            continue  # 已处理
        reason = f'第141页“{title}”条言三司三部各置，原合计挂三司；改为三部各录，删三司合计。'
        citation = dict(db.execute("SELECT * FROM Citations WHERE target_table='Relationships' AND target_id=?",
                                   (relation_id,)).fetchone())
        for bu, point in BU_SONGCHU.items():
            temp = f'tmp:{GROUP}-{relation_id}-{point}'
            op('insert', 'Relationships', temp, None, dict(subject_id=point, object_id=official_point, relation_type='编制隶属',
                                                          staff_quota=quota, staff_type='吏', quotation=old['quotation']), reason)
            op('insert', 'Citations', f'{temp}-citation', None,
               dict(target_table='Relationships', target_id=temp, citation=citation['citation'], quotation=citation['quotation'],
                    note=f'原文三司三部各置，此为{bu}一部' + ('，员额未载。' if quota is None else f'{quota}人。'), conflict_flag=0),
               reason, True)
        for cite in db.execute("SELECT * FROM Citations WHERE target_table='Relationships' AND target_id=?", (relation_id,)):
            op('delete', 'Citations', cite['id'], dict(cite), None, reason, True)
        op('delete', 'Relationships', relation_id, old, None, reason)

    # 2. 度支判官大中祥符七年三员
    exists = db.execute("""SELECT 1 FROM Relationships r JOIN Timepoints o ON o.id=r.object_id
                           WHERE r.subject_id=? AND o.entity_id=? AND r.relation_type='编制隶属'""",
                        (DUZHI_1014, DUZHI_PANGUAN)).fetchone()
    if not exists:
        reason = '第133页度支判官编制参盐铁判官条（大中祥符七年置三人），第134页度支诸案条载八案由三员判官分领。'
        prev, nxt = row('Timepoints', PANGUAN_PREV), row('Timepoints', PANGUAN_NEXT)
        assert prev['succ_id'] == PANGUAN_NEXT and nxt['prev_id'] == PANGUAN_PREV, '度支判官时间链已变化，请人工核对'
        quote = '大中祥符七年后定为八案：赏给案、钱帛案，一员判官通领；发运案、斛斗案、百官案，一员判官通领；粮料院、常平案、骑案，一员判官通领（《分纪》卷13《三司》）。'
        point = f'tmp:{GROUP}-duzhi-panguan-point'
        op('insert', 'Timepoints', point, None, dict(entity_id=DUZHI_PANGUAN, time='北宋大中祥符七年', event='置度支判官三人，分领度支八案',
                                                    event_type='staffing_change', lifecycle_effect='preserve', quotation=quote,
                                                    prev_id=PANGUAN_PREV, succ_id=PANGUAN_NEXT), reason)
        op('update', 'Timepoints', PANGUAN_PREV, prev, {**prev, 'succ_id': point}, reason)
        op('update', 'Timepoints', PANGUAN_NEXT, nxt, {**nxt, 'prev_id': point}, reason)
        op('insert', 'NormalizedTimes', point, None, store._normalized_row(point, '北宋大中祥符七年'), reason, True)
        relation = f'tmp:{GROUP}-duzhi-panguan-relation'
        op('insert', 'Relationships', relation, None, dict(subject_id=DUZHI_1014, object_id=point, relation_type='编制隶属',
                                                          staff_quota=3, staff_type='官', quotation=quote), reason)
        for table, target in [('Timepoints', point), ('Relationships', relation)]:
            op('insert', 'Citations', f'{target}-citation', None,
               dict(target_table=table, target_id=target, citation='《宋代官制辞典》第134页“三司度支诸案”条', quotation=quote,
                    note='三员判官各通领一组案（见各案大中祥符七年事件）；第133页度支判官条编制参盐铁判官条，盐铁同年置三人（R756）。',
                    conflict_flag=0), reason, True)

    # 3. 户部判官三员改挂户部
    r853 = row('Relationships', R853)
    if r853 and r853['subject_id'] != HUBU_1014:
        op('update', 'Relationships', R853, r853, {**r853, 'subject_id': HUBU_1014},
           '判官编制属户部而非户部诸案（诸案为吏人办事机构），R853 改挂户部大中祥符七年以后节点。')
    db.close()
    if not operations:
        return {'unchanged': True}
    result = store.commit('三司吏人与度支、户部判官员额落到三部（孔目官、都勾押官、勾覆官按部各录；度支判官三员；户部判官改挂户部）',
                          operations=operations, origin='manual')
    return {'revision': result['commit']['hash'], 'operations': len(operations)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='sansi-bu-check-')) / source.name
    if not args.apply:
        for src, dst in [(source, target), (source.with_suffix('.revisions.db'), target.with_suffix('.revisions.db'))]:
            if src.exists():
                with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as a, sqlite3.connect(dst) as b:
                    a.backup(b)
    print(json.dumps({'database': str(target), **repair(target)}, ensure_ascii=False))
    if not args.apply:
        print('idempotence:', repair(target))
