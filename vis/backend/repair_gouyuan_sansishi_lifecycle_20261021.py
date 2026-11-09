"""订正三部勾院、三司勾院、三司都勾院与三司使的存废判定；不加 --apply 时只在临时副本上演练。

依据（《宋代官制辞典》）：
- 第135页“勾院”条：宋初三部各置勾院；开宝五年盐铁、户部二勾院合并，度支仍为一院；太平兴国五年三部勾院合而为一
  （三司勾院）；雍熙三年复分；淳化三年合为三司都勾院；四年五月复分；四年十月改左、右计勾院；五年十二月复分；
  至道二年复并；三年复分；咸平六年合为一院；熙宁七年又合为三司都勾院。库中这些分合全记为“普通记载”，
  截面只能靠演变边，三院一经合并便不再出现（CBDB 980–1071 年三院均有连续任官）。
- 第126页“三司使”条：宋代沿五代后唐之制，“其间，或因三司分为三部而停置”，咸平六年后专设一使。库中缺宋初节点，
  三司使只从1003年起在场（CBDB 960–982 年有张美、李崇矩等九人）。
- 咸平六年合一院之后、熙宁七年再合之前的复分，辞典称“此前复分时间未载”。CBDB 任官记录显示合一后的院至乐黄目
  （1014–1015）止，三院自1016年（张怀宝、韩庶、梁固）同时重新有人任职，据此补“大中祥符九年前后复分”节点，
  并在引文中写明出自 CBDB。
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

GROUP = 'gouyuan-sansishi-lifecycle-20261021'
A, D, P = 'activate', 'deactivate', 'preserve'
# 盐铁、户部勾院：宋初置，972 二院合并，980 并入三司勾院，986 复分，992 合为都勾院，993.5 复分，993.10 改左右计，
# 994 复分，996 复并，997 复分，1003 合一院，1074 合为都勾院
SALT_HUBU = [A, D, D, A, D, A, D, A, D, A, D, D]
DUZHI = [A, P, D, A, D, A, D, A, D, A, D, D]  # 度支：972 仍为一院
EFFECTS = {}
for first, pattern in [(1053, SALT_HUBU), (1065, DUZHI), (1077, SALT_HUBU)]:
    for offset, effect in enumerate(pattern):
        EFFECTS[first + offset] = effect
EFFECTS.update({1089: A,             # 盐铁、户部勾院：开宝五年由二院合并
                809: A, 1092: A,     # 三司勾院：太平兴国五年、咸平六年合而为一
                1093: A, 1095: A, 1097: A,  # 三司都勾院：淳化三年、至道二年、熙宁七年合置
                829: A})             # 三司使：咸平六年专设一使
REORGANIZE = {1059, 1071, 1083}  # 淳化四年十月改为左、右计勾院
RESPLIT = {  # 实体: (咸平六年合一节点, 熙宁七年节点)
    '三司盐铁勾院': (1063, 1064), '三司度支勾院': (1075, 1076), '三司户部勾院': (1087, 1088),
}
CBDB_QUOTE = ('CBDB 任官记录：三司都勾院（合一之院）乐黄目1014–1015；三司盐铁勾院张怀宝1016、张绅1017–1018；'
              '三司度支勾院韩庶1016、任布1017；三司户部勾院梁固1016、梁楚1017。')
CBDB_CITATION = 'CBDB 中国历代人物传记资料库（2026-10-17 版）任官记录'
CBDB_NOTE = '辞典“勾院”条⑫只云熙宁七年“又合”，此前复分时间未载；据 CBDB 任官记录定在大中祥符九年前后，属旁证推定。'
SANSISHI_QUOTE = '宋代沿五代后唐之制。其间，或因三司分为三部而停置（《宋会要·食货》56之10）。咸平六年(1003)后，专设一使，于元丰五年五月罢（《长编》卷55）。'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    tp = lambda id_: dict(db.execute('SELECT * FROM Timepoints WHERE id=?', (id_,)).fetchone())
    entity_id = lambda title: db.execute("SELECT id FROM Entities WHERE title=? AND type='机构'", (title,)).fetchone()[0]
    operations = []

    def op(action, table, target, before, after, reason, automatic=False):
        operations.append(dict(group_id=GROUP, action=action, target_table=table, target_id=str(target),
                               before=before, after=after, automatic=automatic, reason=reason))

    reason = '据辞典“勾院”“三司使”条订正分合、停置的存废判定（原全记为普通记载）。'
    for point, effect in EFFECTS.items():
        row = tp(point)
        after = {**row, 'lifecycle_effect': effect}
        if point in REORGANIZE:
            after['event_type'] = 'reorganize'
        if after != row:
            op('update', 'Timepoints', point, row, after, reason)

    def insert_point(entity, time, event, event_type, effect, quotation, prev_id, next_id, citation, note, tag):
        prev, nxt = tp(prev_id), tp(next_id)
        assert prev['succ_id'] == next_id and nxt['prev_id'] == prev_id, f'{tag} 时间链已变化，请人工核对'
        point = f'tmp:{GROUP}-{tag}'
        op('insert', 'Timepoints', point, None, dict(entity_id=entity, time=time, event=event, event_type=event_type,
                                                    lifecycle_effect=effect, quotation=quotation, prev_id=prev_id, succ_id=next_id), reason)
        op('update', 'Timepoints', prev_id, prev, {**prev, 'succ_id': point}, reason)
        op('update', 'Timepoints', next_id, nxt, {**nxt, 'prev_id': point}, reason)
        op('insert', 'NormalizedTimes', point, None, store._normalized_row(point, time), reason, True)
        op('insert', 'Citations', f'{point}-citation', None, dict(target_table='Timepoints', target_id=point, citation=citation,
                                                                quotation=quotation, note=note, conflict_flag=0), reason, True)
        return point

    existing = {row['event'] for row in db.execute("SELECT event FROM Timepoints WHERE event LIKE '%大中祥符九年前后%'")}
    resplit_event = '三部勾院复分（复分时间辞典未载，据 CBDB 任官记录定在大中祥符九年前后）'
    if resplit_event not in existing:
        for title, (before_id, after_id) in RESPLIT.items():
            insert_point(entity_id(title), '北宋大中祥符九年', resplit_event, 'split', A, CBDB_QUOTE,
                         before_id, after_id, CBDB_CITATION, CBDB_NOTE, f'resplit-{before_id}')
        # 三司勾院（咸平六年合一之院）随复分结束
        gouyuan = entity_id('三司勾院')
        last = tp(1092)
        assert last['succ_id'] is None, '三司勾院时间链已变化'
        point = f'tmp:{GROUP}-gouyuan-end'
        op('insert', 'Timepoints', point, None, dict(entity_id=gouyuan, time='北宋大中祥符九年', event=resplit_event,
                                                    event_type='split', lifecycle_effect=D, quotation=CBDB_QUOTE,
                                                    prev_id=1092, succ_id=None), reason)
        op('update', 'Timepoints', 1092, last, {**last, 'succ_id': point}, reason)
        op('insert', 'NormalizedTimes', point, None, store._normalized_row(point, '北宋大中祥符九年'), reason, True)
        op('insert', 'Citations', f'{point}-citation', None, dict(target_table='Timepoints', target_id=point,
                                                                citation=CBDB_CITATION, quotation=CBDB_QUOTE,
                                                                note=CBDB_NOTE, conflict_flag=0), reason, True)
    need_960 = not db.execute("SELECT 1 FROM Timepoints WHERE entity_id=429 AND time='宋初'").fetchone()
    db.close()
    if not operations:
        return {'unchanged': True}
    # 同一行多次更新合并为一次（保留最早的 before）
    merged = {}
    for item in operations:
        key = (item['target_table'], item['target_id'])
        if key in merged and item['action'] == 'update':
            merged[key]['after'].update({k: v for k, v in item['after'].items() if item['before'].get(k) != v})
        else:
            merged[key] = item
    ordered = list(merged.values())
    # 新时间点先插入，引用其临时 id 的链更新、规范时间、引文在后
    ordered = ([item for item in ordered if item['action'] == 'insert' and item['target_table'] == 'Timepoints']
               + [item for item in ordered if not (item['action'] == 'insert' and item['target_table'] == 'Timepoints')])
    result = store.commit('订正三部勾院、三司勾院、三司都勾院分合与三司使停置的存废判定；补咸平六年后复分（据 CBDB）',
                          operations=ordered, origin='manual')
    out = {'revision': result['commit']['hash'], 'operations': len(merged)}
    out.update(add_sansishi_points(path, store) if need_960 else {})
    return out


def add_sansishi_points(path, store):
    """三司使补“宋初沿置”“太平兴国八年停置”两个节点：两点互相接链，分两次提交以便第二次引用第一次的正式 id。"""
    citation = '《宋代官制辞典》第126页“三司使”条'
    reason = '据辞典“三司使”条：宋代沿五代后唐之制，三司分为三部时停置，咸平六年后专设一使。'
    results = {}
    for time, event, event_type, effect, note in [
        ('宋初', '沿五代后唐之制置三司使', 'establish', A, ''),
        ('北宋太平兴国八年三月七日', '三司分为三部，三司使停置', 'abolish', D, '停置时间取三司分三部之日（太平兴国八年三月七日）。'),
    ]:
        db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
        db.row_factory = sqlite3.Row
        nxt = dict(db.execute('SELECT * FROM Timepoints WHERE id=829').fetchone())
        prev = dict(db.execute('SELECT * FROM Timepoints WHERE id=?', (nxt['prev_id'],)).fetchone())
        db.close()
        point = f'tmp:{GROUP}-sansishi-{event_type}'
        ops = [
            dict(action='insert', target_table='Timepoints', target_id=point, before=None, automatic=False,
                 after=dict(entity_id=429, time=time, event=event, event_type=event_type, lifecycle_effect=effect,
                            quotation=SANSISHI_QUOTE, prev_id=prev['id'], succ_id=829)),
            dict(action='update', target_table='Timepoints', target_id=str(prev['id']), before=prev,
                 after={**prev, 'succ_id': point}, automatic=False),
            dict(action='update', target_table='Timepoints', target_id='829', before=nxt,
                 after={**nxt, 'prev_id': point}, automatic=False),
            dict(action='insert', target_table='NormalizedTimes', target_id=point, before=None, automatic=True,
                 after=store._normalized_row(point, time)),
            dict(action='insert', target_table='Citations', target_id=f'{point}-citation', before=None, automatic=True,
                 after=dict(target_table='Timepoints', target_id=point, citation=citation, quotation=SANSISHI_QUOTE,
                            note=note, conflict_flag=0)),
        ]
        for item in ops:
            item.update(group_id=GROUP + '-sansishi', reason=reason)
        results[event_type] = store.commit(f'三司使补“{event}”节点', operations=ops, origin='manual')['commit']['hash']
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--payload', help='演练时把演练库的首屏数据写到此路径')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='gouyuan-life-check-')) / source.name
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
