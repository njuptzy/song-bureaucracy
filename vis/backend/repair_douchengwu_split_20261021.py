"""拆开误合的“斗秤务”，订正在京斗秤务南宋初事件类型；不加 --apply 时只在临时副本上演练。

第369页“在京斗秤务”（宋初已置，分隶太府寺与三司；简称“斗秤”，引《宋会要·仪制》3之38“户部户税案辖斗秤务”）
与“斗秤务”（元丰元年六月诸路转运司治所州各置，各隶所在路）是两个机构。第135页“两税案”条“所辖司局有斗秤务”
出处同为《宋会要·仪制》3之38，指在京斗秤务。库中实体540“斗秤务”把两者混在一起：
1. T1048（为两税案所辖司局，挂 R855 两税案→斗秤务）改属在京斗秤务（3273），接在其宋前期节点之后；
2. 实体540只留 T6577（元丰元年诸路各置），改为始置，作为路级斗秤务独立存续；
3. 在京斗秤务 T6572“少府监罢后由提辖官领”是改由提辖官管领而非罢废，改为隶属变更；
   提辖在京斗秤务 T6575“少府监罢后领在京斗秤务”是该职设置，改为始置。
在京斗秤务宋前期挂三司（R5598）、太府寺（R5599）两条保留：两税案一条自大中祥符七年以后起作为三司内更具体的上级。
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

LU, JINGSHI = 540, 3273
MOVE, LU_POINT = 1048, 6577
JS_HEAD, JS_NEXT = 6568, 6570
GROUP = 'douchengwu-split-20261021'
REASON = '据第369页“在京斗秤务”“斗秤务”两条及第135页“两税案”条，拆开误合的在京斗秤务与元丰路级斗秤务，并订正南宋初事件类型。'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    tp = lambda id_: dict(db.execute('SELECT * FROM Timepoints WHERE id=?', (id_,)).fetchone())
    operations = []

    def op(target, before, after):
        if before != after:
            operations.append(dict(group_id=GROUP, action='update', target_table='Timepoints', target_id=str(target),
                                   before=before, after=after, automatic=False, reason=REASON))

    move, lu, head, nxt = tp(MOVE), tp(LU_POINT), tp(JS_HEAD), tp(JS_NEXT)
    if move['entity_id'] == LU:
        assert move['succ_id'] == LU_POINT and lu['prev_id'] == MOVE, '斗秤务时间链已变化，请人工核对'
        assert head['succ_id'] == JS_NEXT and nxt['prev_id'] == JS_HEAD, '在京斗秤务时间链已变化，请人工核对'
        op(MOVE, move, {**move, 'entity_id': JINGSHI, 'prev_id': JS_HEAD, 'succ_id': JS_NEXT,
                        'event': '为两税案（户税案）所辖司局'})
        op(JS_HEAD, head, {**head, 'succ_id': MOVE})
        op(JS_NEXT, nxt, {**nxt, 'prev_id': MOVE})
        lu = {**lu, 'prev_id': None}
    op(LU_POINT, tp(LU_POINT), {**lu, 'event_type': 'establish', 'lifecycle_effect': 'activate'})
    for point, event_type, effect in [(6572, 'affiliation_change', 'preserve'), (6575, 'establish', 'activate')]:
        row = tp(point)
        op(point, row, {**row, 'event_type': event_type, 'lifecycle_effect': effect})
    db.close()
    if not operations:
        return {'unchanged': True}
    result = store.commit('拆开在京斗秤务与元丰路级斗秤务；订正在京斗秤务南宋初改由提辖官领的事件类型',
                          operations=operations, origin='manual')
    return {'revision': result['commit']['hash'], 'operations': len(operations)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--payload', help='演练时把演练库的首屏数据写到此路径')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='douchengwu-check-')) / source.name
    if not args.apply:
        for src, dst in [(source, target), (source.with_suffix('.revisions.db'), target.with_suffix('.revisions.db'))]:
            if src.exists():
                with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as a, sqlite3.connect(dst) as b:
                    a.backup(b)
    print(json.dumps({'database': str(target), **repair(target)}, ensure_ascii=False))
    if not args.apply:
        print('idempotence:', repair(target))
        if args.payload:
            server.ENTRIES_DB = target
            Path(args.payload).write_text(json.dumps(server.build_payload(include_details=False), ensure_ascii=False))
