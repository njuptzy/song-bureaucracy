"""度支八案各记一条“判官通领”事件；不加 --apply 时只在临时副本上演练。

《宋代官制辞典》第134页“三司度支诸案”条：大中祥符七年后八案分三组，各由一员判官通领——
赏给案、钱帛案；发运案、斛斗案、百官案；粮料院、常平案、骑案。
判官的编制在度支（R759），“通领”是兼管而非各案编制，故不建编制隶属，只在每个案的时间链上
补一个北宋大中祥符七年节点写明同组与通领。节点接在该案 1014 年及以前的最后一个节点之后。
原文“粮料院”在库中归为“粮料案”（R837）。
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

TIME = '北宋大中祥符七年'
YEAR = 1014
GROUPS = [
    ('赏给案、钱帛案，一员判官通领', [(512, '赏给案'), (536, '钱帛案')]),
    ('发运案、斛斗案、百官案，一员判官通领', [(514, '发运案'), (537, '斛斗案'), (515, '百官案')]),
    ('粮料院、常平案、骑案，一员判官通领', [(517, '粮料案'), (530, '常平案'), (518, '骑案')]),
]
QUOTE_HEAD = '大中祥符七年后定为八案：'
QUOTE_TAIL = '（《分纪》卷13《三司》）。'
CITATION = '《宋代官制辞典》第134页“三司度支诸案”条'


def event_text(title, others):
    return f'与{"、".join(others)}同由一员度支判官通领' if others else '由一员度支判官通领'


def repair(path):
    store = RevisionStore(path, server._normalized_time_payload)
    if store.state()['draft']['total_group_count']:
        raise RuntimeError('存在用户草稿，拒绝覆盖')
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    reason = '据《宋代官制辞典》第134页“三司度支诸案”条，逐案记大中祥符七年后由度支判官分组通领（判官编制仍在度支）。'
    operations = []
    for clause, cases in GROUPS:
        quote = QUOTE_HEAD + clause + QUOTE_TAIL
        for entity_id, title in cases:
            others = [name for _, name in cases if name != title]
            event = event_text(title, ['粮料院' if name == '粮料案' else name for name in others])
            if db.execute('SELECT 1 FROM Timepoints WHERE entity_id=? AND event=?', (entity_id, event)).fetchone():
                continue
            chain = [dict(row) for row in db.execute(
                """SELECT t.*, n.year_start AS _year FROM Timepoints t
                   LEFT JOIN NormalizedTimes n ON n.timepoint_id = t.id WHERE t.entity_id = ?""", (entity_id,))]
            earlier = [row for row in chain if row['_year'] is not None and row['_year'] <= YEAR]
            assert earlier, f'{title} 没有 {YEAR} 年及以前的节点'
            # 同年多点时取链上靠后的（无后继或后继年份晚于 1014）
            prev = max(earlier, key=lambda row: (row['_year'], row['succ_id'] is None
                                                 or next((r['_year'] for r in chain if r['id'] == row['succ_id']), 0) > YEAR))
            succ = next((row for row in chain if row['id'] == prev['succ_id']), None)
            point = f'tmp:duzhi-case-panguan-{entity_id}'
            note = f'{title}与{"、".join(others)}同组，大中祥符七年后共由一员判官通领；判官编制在度支（R759），不作本案编制。'
            if title == '粮料案':
                note += '原文作“粮料院”，库中归为粮料案（R837）。'
            operations.append(dict(action='insert', target_table='Timepoints', target_id=point, before=None, automatic=False,
                                   after=dict(entity_id=entity_id, time=TIME, event=event, event_type='record',
                                              lifecycle_effect='preserve', quotation=quote,
                                              prev_id=prev['id'], succ_id=succ['id'] if succ else None)))
            prev_row = {k: v for k, v in prev.items() if k != '_year'}
            operations.append(dict(action='update', target_table='Timepoints', target_id=str(prev['id']), before=prev_row,
                                   after={**prev_row, 'succ_id': point}, automatic=False))
            if succ:
                succ_row = {k: v for k, v in succ.items() if k != '_year'}
                operations.append(dict(action='update', target_table='Timepoints', target_id=str(succ['id']),
                                       before=succ_row, after={**succ_row, 'prev_id': point}, automatic=False))
            operations.append(dict(action='insert', target_table='NormalizedTimes', target_id=point, before=None,
                                   after=store._normalized_row(point, TIME), automatic=True))
            operations.append(dict(action='insert', target_table='Citations', target_id=f'tmp:duzhi-case-panguan-citation-{entity_id}',
                                   before=None, automatic=True,
                                   after=dict(target_table='Timepoints', target_id=point, citation=CITATION,
                                              quotation=quote, note=note, conflict_flag=0)))
    db.close()
    if not operations:
        return {'unchanged': True}
    for operation in operations:
        operation.update(group_id='duzhi-case-panguan-events-20261021', reason=reason)
    result = store.commit('度支八案各记大中祥符七年后由一员度支判官分组通领（不作编制）',
                          operations=operations, origin='manual')
    return {'revision': result['commit']['hash'], 'operations': len(operations)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
    target = source if args.apply else Path(tempfile.mkdtemp(prefix='duzhi-events-check-')) / source.name
    if not args.apply:
        for src, dst in [(source, target), (source.with_suffix('.revisions.db'), target.with_suffix('.revisions.db'))]:
            if src.exists():
                with sqlite3.connect(f'file:{src}?mode=ro', uri=True) as a, sqlite3.connect(dst) as b:
                    a.backup(b)
    print(json.dumps({'database': str(target), **repair(target)}, ensure_ascii=False))
    if not args.apply:
        print('idempotence:', repair(target))
