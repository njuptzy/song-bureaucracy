"""补度支判官淳化五年十二月置二人；不加 --apply 时只在临时副本上演练。

第133页“三司度支判官”条编制“参‘三司盐铁判官’条”；盐铁判官条：“至淳化五年十二月，置二人
（《宋史·职官志》2《三部判官》）”，库中盐铁为 R755。仿 R755：机构端用度支淳化五年十二月二十四日再分置节点 T800，
官职端在度支判官链上补淳化五年十二月节点（接在 T921 与大中祥符七年 T15843 之间）。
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

DUZHI_994, OFFICIAL, PREV, NEXT = 800, 465, 921, 15843
TIME = '北宋淳化五年十二月'
GROUP = 'duzhi-panguan-994-20261021'
QUOTE = ('宋初沿五代之制，一人（《分纪》卷13《推官、巡官》）。太平兴国四年不置部判官。淳化四年分十道，置道判官。'
         '至淳化五年十二月，置二人（《宋史·职官志》2《三部判官》）。大中祥符七年置三人（《分纪》卷13《三司》）。')
CITATION = '《宋代官制辞典》第132页“三司盐铁判官”条（编制）'
NOTE = '第133页“三司度支判官”条编制作“参‘三司盐铁判官’条”，据此比照盐铁判官（R755）补度支同期置二人。'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    if db.execute("""SELECT 1 FROM Relationships r JOIN Timepoints o ON o.id=r.object_id
                     WHERE r.subject_id=? AND o.entity_id=? AND r.relation_type='编制隶属'""", (DUZHI_994, OFFICIAL)).fetchone():
        return {'unchanged': True}
    prev = dict(db.execute('SELECT * FROM Timepoints WHERE id=?', (PREV,)).fetchone())
    nxt = dict(db.execute('SELECT * FROM Timepoints WHERE id=?', (NEXT,)).fetchone())
    db.close()
    assert prev['succ_id'] == NEXT and nxt['prev_id'] == PREV, '度支判官时间链已变化，请人工核对'
    reason = '度支判官编制参盐铁判官条，比照 R755 补淳化五年十二月置二人。'
    operations = []

    def op(action, table, target, before, after, automatic=False):
        operations.append(dict(group_id=GROUP, action=action, target_table=table, target_id=str(target),
                               before=before, after=after, automatic=automatic, reason=reason))

    point = f'tmp:{GROUP}-point'
    op('insert', 'Timepoints', point, None, dict(entity_id=OFFICIAL, time=TIME, event='置度支判官二人', event_type='staffing_change',
                                                lifecycle_effect='preserve', quotation=QUOTE, prev_id=PREV, succ_id=NEXT))
    op('update', 'Timepoints', PREV, prev, {**prev, 'succ_id': point})
    op('update', 'Timepoints', NEXT, nxt, {**nxt, 'prev_id': point})
    op('insert', 'NormalizedTimes', point, None, store._normalized_row(point, TIME), True)
    relation = f'tmp:{GROUP}-relation'
    op('insert', 'Relationships', relation, None, dict(subject_id=DUZHI_994, object_id=point, relation_type='编制隶属',
                                                      staff_quota=2, staff_type='官', quotation=QUOTE))
    for table, target in [('Timepoints', point), ('Relationships', relation)]:
        op('insert', 'Citations', f'{target}-citation', None, dict(target_table=table, target_id=target, citation=CITATION,
                                                                  quotation=QUOTE, note=NOTE, conflict_flag=0), True)
    result = store.commit('补度支判官淳化五年十二月置二人（比照盐铁判官）', operations=operations, origin='manual')
    return {'revision': result['commit']['hash'], 'operations': len(operations)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='duzhi-994-check-')) / source.name
    if not args.apply:
        for src, dst in [(source, target), (source.with_suffix('.revisions.db'), target.with_suffix('.revisions.db'))]:
            if src.exists():
                with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as a, sqlite3.connect(dst) as b:
                    a.backup(b)
    print(json.dumps({'database': str(target), **repair(target)}, ensure_ascii=False))
    if not args.apply:
        print('idempotence:', repair(target))
