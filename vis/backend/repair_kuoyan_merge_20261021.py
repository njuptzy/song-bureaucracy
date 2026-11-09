"""课盐案并入颗盐案，并注明各期异名；不加 --apply 时只在临时副本上演练。

第134页：宋初二十四案作“课盐案”（三司二十四案条），乾德五年八案作“盐”、真宗朝八案作“税盐”
（三司盐铁诸案条），另有“颗盐案”条（陕西池盐，与末盐案合为都盐案）。四者同为盐铁部“盐”这一案，
“课”“颗”同音。库中课盐案（509）只挂三司二十四案，截面上落到三司下，与盐铁下的颗盐案（533）重复。
1. 经修订系统的实体合并把 509 并入 533（时间点、引文、构建记录随之改属）；
2. 合并后把原课盐案宋初节点 T993 排到颗盐案链首（合并默认接在链尾，而颗盐案链尾是年代未载的并入都盐案），
   并在事件中注明原文作“课盐案”；
3. 在颗盐案实体上记两条异名引文。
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

SOURCE, INTO = 509, 533           # 课盐案 → 颗盐案
KUOYAN_POINT = 993                # 课盐案 · 宋初 · 三司二十四案之一
GROUP = 'kuoyan-merge-20261021'
Q24 = ('①宋初，为二十四案：兵刑案、胄案、铁案、商税案、茶案、课盐案、末盐案、设案、赏给案、钱案、发运案、百官案、'
       '斛米案、粮料案、骑案、夏税案、秋税案、东上供案、西上供案、修造案、竹木案、曲案、衣粮案、仓案（《宋会要·食货》56之9）')
QYT = ('① 太祖乾德五年八案为：兵刑、胄、铁、商税、茶、盐、末盐、设。②真宗朝所定八案为：兵刑、胄、铁三案，一员判官领；'
       '商税、茶二案，判官一员通领；税盐、末盐、设三案，一员判官领（《分纪》卷13《三司》）。')
REASON = '课盐案与颗盐案同为盐铁部“盐”案（课、颗同音；乾德作“盐”，真宗朝作“税盐”），合并重复实体。'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    merged = db.execute('SELECT 1 FROM Entities WHERE id=?', (SOURCE,)).fetchone() is None
    db.close()
    result = {}
    if not merged:
        store.add_group({
            'group_id': GROUP, 'label': '合并课盐案入颗盐案', 'reason': REASON,
            'operations': [{
                'action': 'merge', 'target_table': 'Entities', 'target_id': SOURCE, 'after': {'into': INTO},
                'evidence': [{'mode': 'new', 'citation': '《宋代官制辞典》第134页“三司二十四案”条', 'quotation': Q24,
                              'note': '宋初二十四案作“课盐案”，即盐铁部颗盐案（课、颗同音）。', 'conflict_flag': 0}],
            }],
        })
        result['merge'] = store.commit('课盐案并入颗盐案（同为盐铁部盐案，课、颗同音）', origin='manual')['commit']['hash']

    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    points = {row['id']: dict(row) for row in db.execute('SELECT * FROM Timepoints WHERE entity_id=?', (INTO,))}
    has_alias = db.execute("""SELECT 1 FROM Citations WHERE target_table='Entities' AND target_id=? AND note LIKE '%税盐%'""",
                           (INTO,)).fetchone()
    db.close()
    assert KUOYAN_POINT in points, '课盐案宋初节点未并入颗盐案'
    operations = []

    def op(action, table, target, before, after, automatic=False):
        operations.append(dict(group_id=GROUP + '-order', action=action, target_table=table, target_id=str(target),
                               before=before, after=after, automatic=automatic, reason=REASON))

    # 链：T993 → 颗盐案原链首 …（原链尾不再接 T993）
    head = points[KUOYAN_POINT]
    if head['prev_id'] is not None:
        others = [row for row in points.values() if row['id'] != KUOYAN_POINT]
        old_head = next(row for row in others if row['prev_id'] is None)
        tail = points[head['prev_id']]
        op('update', 'Timepoints', tail['id'], tail, {**tail, 'succ_id': head['succ_id']})
        if head['succ_id'] is not None:
            nxt = points[head['succ_id']]
            op('update', 'Timepoints', nxt['id'], nxt, {**nxt, 'prev_id': tail['id']})
        new_head = {**head, 'prev_id': None, 'succ_id': old_head['id']}
        if '课盐案' not in head['event']:
            new_head['event'] = head['event'] + '（原文作“课盐案”）'
        op('update', 'Timepoints', KUOYAN_POINT, head, new_head)
        op('update', 'Timepoints', old_head['id'], old_head, {**old_head, 'prev_id': KUOYAN_POINT})
    if not has_alias:
        op('insert', 'Citations', f'tmp:{GROUP}-alias', None,
           dict(target_table='Entities', target_id=INTO, citation='《宋代官制辞典》第134页“三司盐铁诸案”条', quotation=QYT,
                note='乾德五年八案作“盐”，真宗朝八案作“税盐”，均指盐铁部此案；宋初二十四案作“课盐案”。', conflict_flag=0),
           True)
    if operations:
        result['order'] = store.commit('颗盐案时间链以宋初课盐案节点为首，并记盐、税盐异名', operations=operations,
                                       origin='manual')['commit']['hash']
    return result or {'unchanged': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='kuoyan-check-')) / source.name
    if not args.apply:
        for src, dst in [(source, target), (source.with_suffix('.revisions.db'), target.with_suffix('.revisions.db'))]:
            if src.exists():
                with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as a, sqlite3.connect(dst) as b:
                    a.backup(b)
    print(json.dumps({'database': str(target), **repair(target)}, ensure_ascii=False))
    if not args.apply:
        print('idempotence:', repair(target))
